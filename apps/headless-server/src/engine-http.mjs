/**
 * 阶段 0「影子并行」的 http 引擎：跑真实 opencode server（opencode-server.mjs），
 * 经 HTTP + SSE 与它对话，而不是像 engine.mjs 那样在进程内用 SDK。
 *
 * 设计原则（见 docs 审计 recommendation.md / migration.md）：
 * - 对外接口与 engine.mjs 的 HeadlessEngine 同名同义，server.mjs 只需换构造来源；
 * - 事件**全量映射**成与现网完全一致的 SSE 契约：status/text/reasoning/tool.start/tool.end/
 *   usage/error/done，一一对应，不做任何补丁式修补；
 * - `done` 只来自 `session.execution.succeeded`（opencode 的服务端真实完成信号），
 *   **不使用** `waitForQuiet()` / `settleTurnText()` 这类"安静窗口/回读兜底"启发式；
 * - 初始化失败时自降级：内部持有一个 sdk 引擎（engine.mjs）转发全部调用，进程不挂。
 */
import { HeadlessEngine } from './engine.mjs'
import { BUILTIN_TOOLS } from './builtin-mcp.mjs'
import { readJsonSafe, writeJsonAtomic } from './memory-store.mjs'
import { startServer } from './opencode-server.mjs'

// 展示名与 engine.mjs 的 BUILTIN_TOOL_DISPLAY_NAMES 保持一致；阶段 0 先复制，
// 等 http 引擎转正时再抽成共享模块（改 engine.mjs 属于阶段 1，本阶段一行不动）。
const BUILTIN_TOOL_DISPLAY_NAMES = {
  memory_recall: '回忆记忆 memory_recall',
  memory_save: '保存记忆 memory_save',
  schedule_list: '查看定时任务 schedule_list',
  schedule_create: '创建定时任务 schedule_create',
  schedule_delete: '删除定时任务 schedule_delete',
  comm_agents: '查看协同总线 comm_agents',
  comm_send: '发送协同消息 comm_send',
  comm_read: '读取协同消息 comm_read',
  airi_runtime_status: '运行状态 airi_runtime_status',
  airi_install_live2d_core: '安装 Live2D Core airi_install_live2d_core',
  airi_install_opencode_engine: '安装 OpenCode 引擎 airi_install_opencode_engine',
  fs_read: '读取文件 fs_read',
  fs_write: '写入文件 fs_write',
  shell_exec: '执行命令 shell_exec',
  web_fetch: '抓取网页 web_fetch',
  screen_capture: '截屏 screen_capture',
  camera_look: '摄像头拍照 camera_look',
  browser_open: '打开浏览器 browser_open',
  qq_status: 'QQ 状态 qq_status',
  qq_read: '读取 QQ 消息 qq_read',
  qq_send: '发送 QQ 消息 qq_send',
}
const BUILTIN_TOOL_NAMES = new Set(BUILTIN_TOOLS.map(tool => tool.name))

const TURN_TIMEOUT_MS = Number(process.env.AIRI_OC_TURN_TIMEOUT_MS || 240_000)
const EVENT_RECONNECT_MS = 1000
// 工具进度（session.tool.progress）默认不转发：现网契约里没有 tool.progress，
// 阶段 0 只做"补齐"，不引入前端未知事件；需要可 AIRI_OC_TOOL_PROGRESS=1 打开。
const FORWARD_TOOL_PROGRESS = process.env.AIRI_OC_TOOL_PROGRESS === '1'
// 权限请求策略：auto-once（默认，等同现在 sdk 引擎的自动放行）/ reject。
const PERMISSION_POLICY = process.env.AIRI_OC_PERMISSION || 'auto-once'

function trim(text, max = 300) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 真实工具名 → { displayName, source }（与 engine.mjs 的 resolveToolInfo 等价，仅用作展示）。 */
function toolView(name) {
  const raw = String(name || '')
  if (!raw || raw === 'tool') return { displayName: raw || 'tool', source: 'opencode' }
  if (BUILTIN_TOOL_NAMES.has(raw)) {
    return { displayName: BUILTIN_TOOL_DISPLAY_NAMES[raw] || raw, source: 'builtin', builtinName: raw }
  }
  // MCP 客户端把工具暴露成 `<server>_<tool>`（airi_builtin_screen_capture）；
  // 也兼容 code mode 的 `await tools.airi_builtin.screen_capture({...})` 文本。
  const mcp = raw.match(/^airi_builtin[._]([a-z0-9_]+)$/i)
  if (mcp) {
    const inner = mcp[1].toLowerCase()
    if (BUILTIN_TOOL_NAMES.has(inner)) {
      return { displayName: BUILTIN_TOOL_DISPLAY_NAMES[inner] || inner, source: 'builtin', builtinName: inner }
    }
    return { displayName: inner, source: 'builtin', builtinName: inner }
  }
  return { displayName: raw, source: 'opencode', builtinName: '' }
}

/**
 * opencode 的 "code mode" 把内置工具统一塞进 `execute` 一个工具里，真正的调用写在 input.code：
 * `{ code: 'await tools.airi_builtin.screen_capture({})' }`。从工具输入里解析真实内置工具名，
 * 与 engine.mjs 的 resolveBuiltinToolName() 同规则，保证 tool.start.displayName 和现网一致。
 */
function builtinFromToolInput(input) {
  const raw = typeof input === 'string' ? input : (input == null ? '' : safeStringify(input))
  if (!raw) return ''
  const text = raw.replace(/\\"/g, '"').replace(/\\'/g, '\'')
  const patterns = [
    /tools\.airi_builtin\.([a-z0-9_]+)/i,
    /\bairi_builtin[._]([a-z0-9_]+)/i,
    /["']name["']\s*:\s*["']([a-z0-9_]+)["']/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match && BUILTIN_TOOL_NAMES.has(match[1].toLowerCase())) return match[1].toLowerCase()
  }
  return ''
}

function safeStringify(value) {
  try {
    return JSON.stringify(value)
  }
  catch {
    return ''
  }
}

/** 事件里的工具展示信息：code-mode 的 `execute` 会额外解析出内置工具名与中文展示名。 */
function resolveToolView(name, input) {
  const raw = String(name || '')
  if (raw === 'execute' || !raw) {
    const inner = builtinFromToolInput(input)
    if (inner) return { name: raw || 'execute', ...toolView(inner) }
    return { name: raw, displayName: raw || 'tool', source: 'opencode', builtinName: '' }
  }
  return { name: raw, ...toolView(raw) }
}

export class HttpEngine {
  constructor(cfg, { mcpHandler, broadcast } = {}) {
    this.cfg = cfg
    this.mcpHandler = mcpHandler
    this.broadcast = broadcast || (() => {})
    this.engineType = 'http'
    // 初始化失败后指向 sdk 引擎；非空时所有调用转发给它。
    this.fallback = null
    this.fallbackError = ''
    this.server = null
    this.baseURL = ''
    this.nodeVersion = process.versions.node
    this.activeModel = cfg.models?.[0] || 'deepseek-chat'
    this.currentSession = null
    this.livePort = cfg.port
    this.sessionAlias = new Map()
    this.sessionValidated = new Set()
    this.aborted = new Set()
    this.toolNames = new Map()
    this.toolDisplay = new Map()
    this.toolInput = new Map()
    this.toolStarted = new Set()
    this.sessionModel = new Map()
    this.lastUsage = new Map()
    this.turns = new Map()
    this.eventAbort = null
    this.eventLoop = null
    this.disposed = false
    this.reconnects = 0
  }

  modelFor(sessionID) {
    return this.sessionModel.get(String(sessionID)) || this.activeModel
  }

  // ---------------------------------------------------------------- 对外接口（与 engine.mjs 同名）
  getInfo() {
    if (this.fallback) {
      const info = this.fallback.getInfo()
      return { ...info, requestedMode: 'http', fallbackFrom: 'http', fallbackError: this.fallbackError }
    }
    return {
      engineType: this.engineType,
      requestedMode: 'http',
      activeModel: this.activeModel,
      models: this.cfg.models,
      // sdk 引擎信息字段保持同名，避免前端/诊断脚本读不到
      nodeVersion: this.nodeVersion,
      sdkVersion: '',
      sdkPresent: true,
      sdkError: this.fallbackError,
      ptyUsingFallback: false,
      serverHost: this.server?.hostname || '',
      serverPort: this.server?.port || 0,
      serverURL: this.baseURL,
      dbPath: this.server?.dbPath || '',
      ocVersion: this.server?.ocVersion || '',
      eventStream: Boolean(this.eventLoop),
    }
  }

  async init() {
    this.disposed = false
    this.writeWorkspaceConfig()
    try {
      const port = Number(process.env.AIRI_OC_SERVER_PORT || 0)
      this.server = await startServer({
        port: Number.isFinite(port) ? port : 0,
        dataDir: this.cfg.dataDir,
        workspaceDir: this.cfg.workspaceDir,
        appName: 'airi-headless',
        appVersion: 'headless-0.1.0',
      })
      this.baseURL = this.server.url
      this.nodeVersion = this.server.nodeVersion
      // 黑盒探活：带认证才能拿到 200，未认证是 401。
      const probe = await this.api('/api/session?limit=1')
      if (!probe.ok) throw new Error(`GET /api/session 探活失败 HTTP ${probe.status}: ${trim(probe.text)}`)
      this.engineType = 'http'
      this.fallback = null
      this.fallbackError = ''
      this.startEventPump()
      console.log(`[engine-http] opencode server 就绪 ${this.baseURL} node=${this.nodeVersion} oc=${this.server.ocVersion || '?'} db=${this.server.dbPath}`)
    }
    catch (err) {
      this.fallbackError = err instanceof Error ? err.message : String(err)
      console.warn(`[engine-http] http 引擎初始化失败，回落 sdk 引擎：${this.fallbackError}`)
      await this.stopServer()
      this.fallback = new HeadlessEngine(this.cfg, { mcpHandler: this.mcpHandler, broadcast: this.broadcast })
      try {
        await this.fallback.init()
      }
      catch (fallbackErr) {
        // 兜底引擎也起不来时只记录，不让 init() 抛出去挂掉整个 headless 进程。
        console.warn(`[engine-http] 回落 sdk 引擎初始化也失败：${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`)
      }
      this.engineType = this.fallback.engineType
      console.warn(`[engine-http] 已回落 engineType=${this.engineType}`)
      return this.getInfo()
    }
    return this.getInfo()
  }

  async dispose() {
    this.disposed = true
    this.stopEventPump()
    await this.stopServer()
    if (this.fallback) await this.fallback.dispose()
  }

  async reloadWithConfig(nextCfg) {
    if (this.fallback) return this.fallback.reloadWithConfig(nextCfg)
    this.cfg = nextCfg
    this.writeWorkspaceConfig()
    return this.getInfo()
  }

  setListenPort(port) {
    this.livePort = port
    if (this.fallback) return this.fallback.setListenPort(port)
    // airi_builtin MCP 的地址随端口变化，端口定下来后重写 workspace 配置
    try {
      this.writeWorkspaceConfig()
    }
    catch {}
  }

  isSessionVisibleTo(clientSessionID, eventSessionID) {
    if (this.fallback) return this.fallback.isSessionVisibleTo(clientSessionID, eventSessionID)
    if (!clientSessionID || !eventSessionID) return true
    if (String(clientSessionID) === String(eventSessionID)) return true
    return this.sessionAlias.get(String(clientSessionID)) === String(eventSessionID)
  }

  resolveSessionID(sessionID) {
    if (this.fallback) return this.fallback.resolveSessionID(sessionID)
    const id = sessionID ? String(sessionID) : this.currentSession
    if (!id) return id
    return this.sessionAlias.get(id) || id
  }

  readSessionsIndex() {
    if (this.fallback) return this.fallback.readSessionsIndex()
    const data = readJsonSafe(this.cfg.sessionsIndexFile, { sessions: [] })
    return Array.isArray(data?.sessions) ? data.sessions : []
  }

  recordSessionMeta(sessionID, patch = {}) {
    if (this.fallback) return this.fallback.recordSessionMeta(sessionID, patch)
    if (!sessionID) return
    const index = readJsonSafe(this.cfg.sessionsIndexFile, { sessions: [] })
    const sessions = Array.isArray(index?.sessions) ? index.sessions : []
    const id = String(sessionID)
    const existing = sessions.find(item => String(item.id) === id) || { id, title: 'AIRI 无头助手', turns: 0 }
    const now = new Date().toISOString()
    const { incTurn, ...rest } = patch
    const next = {
      ...existing,
      ...rest,
      id,
      createdAt: existing.createdAt || now,
      updatedAt: now,
      turns: Number(existing.turns || 0) + (incTurn ? 1 : 0),
    }
    const rest2 = sessions.filter(item => String(item.id) !== id)
    writeJsonAtomic(this.cfg.sessionsIndexFile, { sessions: [next, ...rest2].slice(0, 60) })
  }

  async ensureSession(title, requestedId = null, reset = false) {
    if (this.fallback) return this.fallback.ensureSession(title, requestedId, reset)
    if (reset) this.currentSession = null
    const requested = requestedId ? String(requestedId) : ''
    const candidate = requested ? (this.sessionAlias.get(requested) || requested) : this.currentSession
    if (candidate && await this.sessionExists(candidate)) {
      this.currentSession = candidate
      if (requested && requested !== candidate) this.sessionAlias.set(requested, candidate)
      this.recordSessionMeta(candidate, { title: title || 'AIRI 无头助手', model: this.activeModel })
      return { sessionID: candidate, model: this.activeModel }
    }
    if (candidate) {
      this.sessionAlias.delete(candidate)
      this.sessionValidated.delete(candidate)
    }
    const created = await this.createSession(title)
    if (!created) throw new Error('创建 opencode session 失败')
    this.currentSession = created
    this.sessionValidated.add(created)
    if (requested && requested !== created) this.sessionAlias.set(requested, created)
    const recent = this.readSessionsIndex()[0]?.id
    if (recent && String(recent) !== created) this.sessionAlias.set(String(recent), created)
    await this.switchSessionModel(created, this.activeModel)
    this.recordSessionMeta(created, { title: title || 'AIRI 无头助手', model: this.activeModel })
    return { sessionID: created, model: this.activeModel }
  }

  async switchModel(model) {
    if (this.fallback) return this.fallback.switchModel(model)
    const clean = String(model || '').includes('/') ? String(model).split('/').pop() : String(model || '')
    if (clean) this.activeModel = clean
    if (this.currentSession) await this.switchSessionModel(this.currentSession, this.activeModel)
    this.recordSessionMeta(this.currentSession, { model: this.activeModel })
    return { ok: true, model: this.activeModel, sessionID: this.currentSession }
  }

  async chat(text, requestedSessionId) {
    if (this.fallback) return this.fallback.chat(text, requestedSessionId)
    const { sessionID } = await this.ensureSession(null, requestedSessionId || null)
    this.aborted.delete(String(sessionID))
    this.recordSessionMeta(sessionID, { lastPreview: String(text).slice(0, 60), incTurn: true })
    void this.runTurn(sessionID, text)
    return { sessionID, model: this.activeModel, accepted: true, engine: this.engineType }
  }

  async abort(sessionID) {
    if (this.fallback) return this.fallback.abort(sessionID)
    const id = this.resolveSessionID(sessionID)
    if (!id) return { ok: true }
    this.aborted.add(String(id))
    try {
      await this.api(`/api/session/${encodeURIComponent(id)}/interrupt`, { method: 'POST', body: '{}' })
    }
    catch {}
    return { ok: true }
  }

  async getState(sessionID) {
    if (this.fallback) return this.fallback.getState(sessionID)
    const id = this.resolveSessionID(sessionID)
    if (!id) return { messages: [] }
    const res = await this.api(`/api/session/${encodeURIComponent(id)}/message?limit=200&order=asc`)
    if (!res.ok) return { messages: [], error: `HTTP ${res.status}` }
    const raw = Array.isArray(res.json?.data) ? res.json.data : []
    const messages = []
    for (const item of raw) {
      if (item?.type === 'user') {
        messages.push({ id: item.id, role: 'user', text: String(item.text ?? item.payload?.text ?? '') })
      }
      else if (item?.type === 'assistant') {
        const parts = Array.isArray(item.content) ? item.content : []
        const text2 = parts.filter(part => part?.type === 'text').map(part => String(part.text || '')).join('\n').trim()
        if (text2) messages.push({ id: item.id, role: 'assistant', text: text2 })
      }
    }
    return { messages }
  }

  async completeQqReply(systemPrompt, messages = [], options = {}) {
    if (this.fallback) return this.fallback.completeQqReply(systemPrompt, messages, options)
    const baseUrl = String(this.cfg.llmBaseUrl || '').replace(/\/+$/, '')
    const apiKey = String(this.cfg.llmApiKey || '')
    if (!baseUrl || !apiKey) throw new Error('QQ 直连回复缺少 llmBaseUrl/llmApiKey')
    const maxTokens = Math.max(240, Number(options.maxTokens) || 1024)
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: this.activeModel,
        messages: [{ role: 'system', content: systemPrompt }, ...messages.slice(-12)],
        max_tokens: maxTokens,
        temperature: 0.8,
        stream: false,
      }),
      signal: AbortSignal.timeout(25_000),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error?.message || `QQ LLM HTTP ${res.status}`)
    return String(data?.choices?.[0]?.message?.content || '').trim()
  }

  // ---------------------------------------------------------------- 会话/模型
  async sessionExists(sessionID) {
    if (!sessionID) return false
    const id = String(sessionID)
    if (this.sessionValidated.has(id)) return true
    const res = await this.api(`/api/session/${encodeURIComponent(id)}`)
    if (res.ok && res.json?.data?.id) {
      this.sessionValidated.add(id)
      return true
    }
    return false
  }

  async createSession(title) {
    const directory = this.cfg.workspaceDir || this.server?.workspaceDir || ''
    const payload = { title: title || 'AIRI 无头助手' }
    // location 让 session 落在 workspace 里（事件 location/项目上下文一致）；
    // 老版本 schema 不接受该字段时退回默认 location，不影响可用性。
    if (directory) payload.location = { directory }
    let res = await this.api('/api/session', { method: 'POST', body: JSON.stringify(payload) })
    if (!res.ok && res.status === 400 && payload.location) {
      delete payload.location
      res = await this.api('/api/session', { method: 'POST', body: JSON.stringify(payload) })
    }
    if (!res.ok) {
      console.warn(`[engine-http] POST /api/session 失败 HTTP ${res.status}: ${trim(res.text)}`)
      return ''
    }
    return String(res.json?.data?.id || '')
  }

  async switchSessionModel(sessionID, model) {
    if (!sessionID || !model) return
    try {
      await this.api(`/api/session/${encodeURIComponent(sessionID)}/model`, {
        method: 'POST',
        body: JSON.stringify({ model: { providerID: 'airi', id: model } }),
      })
    }
    catch {}
  }

  // ---------------------------------------------------------------- HTTP 基础
  async api(path, { method = 'GET', body = null } = {}) {
    if (!this.baseURL) throw new Error('opencode server 未启动')
    const headers = {
      authorization: this.server.authHeader,
      'x-opencode-directory': encodeURIComponent(this.cfg.workspaceDir || process.cwd()),
    }
    if (body) headers['content-type'] = 'application/json'
    const res = await fetch(this.baseURL + path, {
      method,
      headers,
      body: body ?? undefined,
      signal: AbortSignal.timeout(60_000),
    })
    const text = await res.text().catch(() => '')
    let json = null
    if (text) {
      try {
        json = JSON.parse(text)
      }
      catch {}
    }
    return { ok: res.ok, status: res.status, json, text }
  }

  /**
   * workspace/opencode.json 与 sdk 引擎**完全同一份**：复用 engine.mjs 的写配置逻辑
   * （provider/model/mcp 的判定含 detectedCompat、remoteMcps、vrcProxyUrl、本地模型池回退），
   * 避免两份实现漂移。engine.mjs 一行不改，这里只是调用它的公开路径。
   */
  writeWorkspaceConfig() {
    if (!this._configMirror) {
      this._configMirror = new HeadlessEngine(this.cfg, { mcpHandler: this.mcpHandler, broadcast: this.broadcast })
      this._configMirror.livePort = this.livePort
    }
    this._configMirror.cfg = this.cfg
    this._configMirror.activeModel = this.activeModel
    this._configMirror.livePort = this.livePort
    this._configMirror.writeOpenCodeWorkspaceConfig()
    // 本地模型池场景下 engine.mjs 会把 activeModel 换成免费模型，保持一致。
    if (this._configMirror.activeModel) this.activeModel = this._configMirror.activeModel
    return `${this.cfg.workspaceDir}/opencode.json`
  }

  async stopServer() {
    this.stopEventPump()
    if (!this.server) return
    const server = this.server
    this.server = null
    this.baseURL = ''
    try {
      await server.stop()
    }
    catch (err) {
      console.warn(`[engine-http] 关闭 opencode server 失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // ---------------------------------------------------------------- 事件流
  startEventPump() {
    if (this.eventLoop) return
    this.eventLoop = this.pumpEvents().catch(err => {
      console.warn(`[engine-http] 事件循环退出：${err instanceof Error ? err.message : String(err)}`)
    })
  }

  stopEventPump() {
    try {
      this.eventAbort?.abort()
    }
    catch {}
    this.eventAbort = null
    this.eventLoop = null
  }

  async pumpEvents() {
    while (!this.disposed) {
      try {
        this.eventAbort = new AbortController()
        const res = await fetch(`${this.baseURL}/api/event`, {
          headers: {
            authorization: this.server.authHeader,
            accept: 'text/event-stream',
            'x-opencode-directory': encodeURIComponent(this.cfg.workspaceDir || process.cwd()),
          },
          signal: this.eventAbort.signal,
        })
        if (!res.ok || !res.body) throw new Error(`GET /api/event HTTP ${res.status}`)
        this.reconnects = 0
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        const handleChunk = (raw) => {
          if (!raw) return
          // SSE: 事件之间空行分隔；opencode 不发 event: 字段，类型在 JSON 的 type 里。
          const blocks = raw.split(/\r?\n\r?\n/)
          for (const block of blocks) {
            const dataLines = block
              .split(/\r?\n/)
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trim())
            if (!dataLines.length) continue
            const text = dataLines.join('\n')
            if (!text || text === '[DONE]') continue
            let evt = null
            try {
              evt = JSON.parse(text)
            }
            catch {
              continue
            }
            this.handleEvent(evt)
          }
        }
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          if (buffer.length > 256 * 1024) {
            buffer = buffer.slice(-64 * 1024)
          }
          const cut = buffer.lastIndexOf('\n\n')
          if (cut < 0) continue
          const ready = buffer.slice(0, cut + 2)
          buffer = buffer.slice(cut + 2)
          handleChunk(ready)
        }
        if (this.disposed) return
        throw new Error('事件流被服务端关闭')
      }
      catch (err) {
        if (this.disposed) return
        this.reconnects += 1
        const waitMs = Math.min(30_000, EVENT_RECONNECT_MS * 2 ** Math.min(5, this.reconnects - 1))
        console.warn(`[engine-http] 事件流断开（第 ${this.reconnects} 次重连，${waitMs}ms 后）：${err instanceof Error ? err.message : String(err)}`)
        await new Promise(r => setTimeout(r, waitMs))
      }
    }
  }

  handleEvent(evt) {
    try {
      this.mapEvent(evt)
    }
    catch (err) {
      console.warn(`[engine-http] 事件映射异常 ${evt?.type}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * 12 条映射表（migration.md）。每条都只做"翻译"，不改语义、不合成、不等待。
   */
  mapEvent(evt) {
    const type = String(evt?.type || '')
    const d = evt?.data || {}
    const sessionID = d.sessionID ? String(d.sessionID) : ''
    if (!sessionID) return
    if (d.model?.id) this.sessionModel.set(sessionID, d.model.id)
    switch (type) {
      // 1. 执行开始 → status（让 UI 把「思考中…」点亮，模型名可用于气泡头像）
      case 'session.execution.started':
        this.broadcast(sessionID, { type: 'status', text: 'thinking', model: this.modelFor(sessionID) })
        break
      // 2. 文本增量 → text（唯一文本来源，不做 endsWith 去重）
      case 'session.text.delta': {
        const delta = d.delta ?? ''
        if (delta) this.broadcast(sessionID, { type: 'text', text: delta })
        break
      }
      // 3. 推理增量 → reasoning
      case 'session.reasoning.delta': {
        const delta = d.delta ?? ''
        if (delta) this.broadcast(sessionID, { type: 'reasoning', text: delta })
        break
      }
      // 4. 工具名先到：只记名字（called 事件不带 name）
      case 'session.tool.input.started': {
        const key = String(d.id || '')
        if (!key) break
        if (d.name) {
          this.toolNames.set(key, String(d.name))
          this.toolDisplay.set(key, toolView(d.name))
        }
        break
      }
      case 'session.tool.input.delta':
        break
      // 5. 工具输入完整文本后到（code mode 的真实调用就在这里），留作展示名解析
      case 'session.tool.input.ended': {
        const key = String(d.id || '')
        if (key && d.text) this.toolInput.set(key, String(d.text))
        break
      }
      // 6. 工具调用 → tool.start（真实工具名 + 展示名）
      case 'session.tool.called': {
        const key = String(d.id || '')
        if (!key) break
        const rawName = this.toolNames.get(key) || (d.name ? String(d.name) : '')
        const input = d.input ?? this.toolInput.get(key) ?? null
        const view = resolveToolView(rawName, input)
        if (rawName) this.toolNames.set(key, rawName)
        this.toolDisplay.set(key, view)
        this.toolStarted.add(key)
        this.broadcast(sessionID, {
          type: 'tool.start',
          id: key,
          name: rawName || 'tool',
          displayName: view.displayName || rawName || 'tool',
          source: view.source || 'opencode',
          input,
        })
        break
      }
      // 6. 工具执行进度（默认关闭转发，见 FORWARD_TOOL_PROGRESS）
      case 'session.tool.progress': {
        if (!FORWARD_TOOL_PROGRESS) break
        const key = String(d.id || '')
        const name = this.toolNames.get(key) || ''
        const view = this.toolDisplay.get(key) || toolView(name)
        this.broadcast(sessionID, {
          type: 'tool.progress',
          id: key,
          name,
          displayName: view.displayName || name,
          metadata: d.metadata ?? null,
        })
        break
      }
      // 9/10. 工具成功 / 失败 → tool.end（若 called 缺失则补一条 tool.start，保证前端有配对）
      case 'session.tool.success':
      case 'session.tool.failed': {
        const key = String(d.id || '')
        const rawName = this.toolNames.get(key) || (d.name ? String(d.name) : '') || 'tool'
        const input = d.input ?? this.toolInput.get(key) ?? null
        const view = resolveToolView(rawName, input)
        if (key && !this.toolStarted.has(key)) {
          this.toolStarted.add(key)
          this.broadcast(sessionID, {
            type: 'tool.start',
            id: key,
            name: rawName,
            displayName: view.displayName || rawName,
            source: view.source || 'opencode',
            input,
          })
        }
        if (key) this.toolStarted.delete(key)
        this.broadcast(sessionID, {
          type: 'tool.end',
          id: key,
          name: rawName,
          displayName: view.displayName || rawName,
          source: view.source || 'opencode',
          ok: type === 'session.tool.success',
          text: JSON.stringify(d.content ?? d.output ?? d.error ?? '').slice(0, 2000),
        })
        break
      }
      // 9. 单步结束 → usage（与 10 号事件同源数据，按去重只发一条）
      case 'session.step.ended': {
        const tokens = d.tokens
        if (!tokens) break
        this.emitUsage(sessionID, {
          source: 'engine',
          input: tokens.input,
          output: tokens.output,
          cacheRead: tokens.cache?.read ?? 0,
          cost: d.cost ?? 0,
        })
        break
      }
      // 10. 会话累计用量 → usage
      case 'session.usage.updated': {
        const tokens = d.tokens
        if (!tokens) break
        this.emitUsage(sessionID, {
          source: 'engine',
          input: tokens.input,
          output: tokens.output,
          cacheRead: tokens.cache?.read ?? 0,
          cost: d.cost ?? 0,
        })
        break
      }
      // 11. 权限请求 → permission（默认 auto-once 自动放行，等同现在 sdk 引擎）
      case 'permission.asked': {
        const requestID = String(d.id || d.requestID || '')
        this.broadcast(sessionID, {
          type: 'permission',
          id: requestID,
          action: d.action || d.permission || 'ask',
          resources: d.resources || d.paths || [],
          sessionID,
        })
        if (requestID) void this.replyPermission(sessionID, requestID)
        break
      }
      // 12. 执行成功 → done（服务端真实完成信号，turn 的唯一收尾）
      case 'session.execution.succeeded': {
        const resolved = this.finishTurn(sessionID, { ok: true })
        if (resolved) this.broadcast(sessionID, { type: 'done', model: this.modelFor(sessionID) })
        break
      }
      case 'session.execution.failed':
      case 'session.execution.interrupted': {
        const message = type.endsWith('interrupted')
          ? '已中止本轮'
          : trim(d.error?.message || d.error || d.message || '执行失败')
        this.broadcast(sessionID, { type: 'error', message, code: type })
        const resolved = this.finishTurn(sessionID, { ok: false, failed: true })
        if (resolved) this.broadcast(sessionID, { type: 'done', model: this.modelFor(sessionID) })
        break
      }
      default:
        break
    }
  }

  emitUsage(sessionID, usage) {
    const signature = `${usage.input}|${usage.output}|${usage.cacheRead}|${usage.cost}`
    const previous = this.lastUsage.get(sessionID)
    // step.ended 与 usage.updated 常常同值同轮，去重避免前端把用量算两遍。
    if (previous && previous.value === signature && Date.now() - previous.at < 5000) return
    this.lastUsage.set(sessionID, { value: signature, at: Date.now() })
    this.broadcast(sessionID, {
      type: 'usage',
      sessionID,
      model: this.modelFor(sessionID),
      source: usage.source,
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cost: usage.cost,
    })
  }

  async replyPermission(sessionID, requestID) {
    try {
      // Permission.Reply = "once" | "always" | "reject"（@opencode/schema/dist/permission.js）
      const body = PERMISSION_POLICY === 'reject' ? { decision: 'reject' } : { decision: 'once' }
      const res = await this.api(`/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      if (!res.ok) console.warn(`[engine-http] 权限回复失败 HTTP ${res.status}: ${trim(res.text)}`)
    }
    catch (err) {
      console.warn(`[engine-http] 权限回复异常：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // ---------------------------------------------------------------- turn 生命周期
  waitForTurn(sessionID) {
    const key = String(sessionID)
    const previous = this.turns.get(key)
    if (previous) {
      clearTimeout(previous.timer)
      previous.resolve({ ok: false, superseded: true })
      this.turns.delete(key)
    }
    const turn = { sessionID: key, resolve: null, timer: null }
    turn.promise = new Promise(resolve => {
      turn.resolve = resolve
    })
    turn.timer = setTimeout(() => this.finishTurn(key, { ok: false, timeout: true }), TURN_TIMEOUT_MS)
    this.turns.set(key, turn)
    return turn
  }

  /** 由 execution.succeeded/failed/interrupted 触发；返回 false 表示该事件不在本轮内（迟到/重复）。 */
  finishTurn(sessionID, outcome) {
    const key = String(sessionID)
    const turn = this.turns.get(key)
    if (!turn) return false
    this.turns.delete(key)
    clearTimeout(turn.timer)
    turn.resolve(outcome)
    return true
  }

  /** engine.mjs 里的实际名字是 runOpenCodeTurn，这里给同义别名，方便后续阶段平滑迁移。 */
  async runOpenCodeTurn(sessionID, text, options) {
    return this.runTurn(sessionID, text, options)
  }

  async runTurn(sessionID, text) {
    const key = String(sessionID)
    if (this.toolNames.size > 200) this.toolNames.clear()
    if (this.toolStarted.size > 200) this.toolStarted.clear()
    if (this.toolInput.size > 200) this.toolInput.clear()
    this.broadcast(key, { type: 'status', text: 'thinking', model: this.activeModel })
    const turn = this.waitForTurn(key)
    let res
    try {
      res = await this.api(`/api/session/${encodeURIComponent(key)}/prompt`, {
        method: 'POST',
        body: JSON.stringify({ text }),
      })
    }
    catch (err) {
      this.finishTurn(key, { ok: false })
      this.broadcast(key, { type: 'error', message: err instanceof Error ? err.message : String(err) })
      this.broadcast(key, { type: 'done', model: this.modelFor(key) })
      return
    }
    if (!res.ok) {
      this.finishTurn(key, { ok: false })
      const message = `prompt 失败 HTTP ${res.status}: ${trim(res.text)}`
      this.broadcast(key, { type: 'error', message })
      // 404 = 服务端不认识这个 session（被外部清理），重建一次让下一轮可用
      if (res.status === 404) {
        this.sessionValidated.delete(key)
        this.sessionAlias.delete(key)
        if (this.currentSession === key) this.currentSession = null
      }
      this.broadcast(key, { type: 'done', model: this.modelFor(key) })
      return
    }
    const outcome = await turn.promise
    if (outcome.superseded) return
    if (outcome.timeout) {
      this.broadcast(key, { type: 'error', message: `本轮 ${Math.round(TURN_TIMEOUT_MS / 1000)}s 未收到 execution.succeeded` })
      this.broadcast(key, { type: 'done', model: this.modelFor(key) })
    }
  }
}

export async function createHttpEngine(cfg, options) {
  return new HttpEngine(cfg, options)
}

export default HttpEngine
