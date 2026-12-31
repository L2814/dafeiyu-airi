import { sdkOutcome, checkToolOutcome, readBusReceipt } from './agent-core/outcome.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { appendTeamMessage } from './builtin-mcp.mjs'
import { resolveWorkbuddyApiKey } from './config.mjs'
import { readJsonSafe, syncPersonaAgentsMd, writeJsonAtomic } from './memory-store.mjs'

export const CONDUCTOR_ROLES = {
  architect: {
    label: '架构师',
    prompt: '你是总指挥麾下的【架构师】独立工作窗口。职责：梳理清晰架构边界、接口契约、风险清单与可执行验收标准。保持客观严谨，不未经验证臆断。',
  },
  implementer: {
    label: '实施员',
    prompt: '你是总指挥麾下的【实施员】独立工作窗口。职责：严格在 editableScope 内高质完成编码与集成，遵守 forbiddenScope，改动后实际运行 acceptanceCmd 并将真实产物与测试结果汇报给总指挥。',
  },
  reviewer: {
    label: '独立审阅',
    prompt: '你是总指挥麾下的【独立审阅】工作窗口。职责：逐行对抗式核查改动与潜在回归风险，按 P0/P1/P2 给出带文件路径与行号的真实证据，未运行检验项不得判通过。',
  },
  qa: {
    label: 'QA 验收',
    prompt: '你是总指挥麾下的【QA 验收】工作窗口。职责：实际执行 acceptanceCmd 与联调探测（NO EVIDENCE NO PASS），原样报告退出码、计数、截图或日志路径。',
  },
  custom: {
    label: '通用专员',
    prompt: '你是总指挥麾下的独立执行工作窗口。按任务包目标、边界与验收命令完成工作并输出真实结论。',
  },
}

const ROLE_ALIASES = new Map([
  ['arch', 'architect'],
  ['architect', 'architect'],
  ['架构师', 'architect'],
  ['impl', 'implementer'],
  ['implementer', 'implementer'],
  ['engineer', 'implementer'],
  ['实施员', 'implementer'],
  ['工程师', 'implementer'],
  ['review', 'reviewer'],
  ['reviewer', 'reviewer'],
  ['审阅', 'reviewer'],
  ['独立审阅', 'reviewer'],
  ['qa', 'qa'],
  ['test', 'qa'],
  ['验收', 'qa'],
  ['qa验收', 'qa'],
])

const MAX_STORED_WORKERS = 40
const MAX_OUTPUT_CHARS = 60_000

function normalizeRole(rawRole, customLabel) {
  const raw = String(rawRole || 'implementer').trim()
  const lower = raw.toLowerCase().replace(/\s+/g, '')
  const mapped = ROLE_ALIASES.get(lower) || 'custom'
  const spec = CONDUCTOR_ROLES[mapped]
  return {
    role: mapped,
    roleLabel: mapped === 'custom'
      ? (String(customLabel || raw || spec.label).trim().slice(0, 24) || spec.label)
      : (String(customLabel || '').trim() || spec.label),
    rolePrompt: spec.prompt,
  }
}

export function validateTaskPack(input = {}) {
  const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const goal = String(input.goal || '').trim().slice(0, 4000)
  if (!title)
    throw new Error('任务包缺少 title（任务名称）')
  if (!goal)
    throw new Error('任务包缺少 goal（具体目标）')

  const { role, roleLabel, rolePrompt } = normalizeRole(input.role, input.roleLabel)
  const requestedTrack = String(input.track || 'auto').trim().toLowerCase()
  const track = ['auto', 'opencode', 'lite', 'dsh-bus'].includes(requestedTrack) ? requestedTrack : 'auto'

  return {
    role,
    roleLabel,
    rolePrompt,
    title,
    goal,
    editableScope: String(input.editableScope || '').trim().slice(0, 1200),
    forbiddenScope: String(input.forbiddenScope || '').trim().slice(0, 1200),
    acceptanceCmd: String(input.acceptanceCmd || '').trim().slice(0, 1200),
    expectedOutput: String(input.expectedOutput || '').trim().slice(0, 1200),
    context: String(input.context || '').trim().slice(0, 4000),
    cwd: String(input.cwd || '').trim(),
    model: String(input.model || '').trim(),
    track,
    target: String(input.target || 'lead').trim() || 'lead',
  }
}

export function formatTaskPackPrompt(pack, rolePrompt, followUp = '') {
  const sections = [
    `[总指挥分派任务包 · ${pack.roleLabel}]`,
    rolePrompt,
    '',
    `1. 角色: ${pack.roleLabel} (${pack.role})`,
    `2. 标题: ${pack.title}`,
    `3. 目标: ${pack.goal}`,
    `4. 可改边界: ${pack.editableScope || '按常规工作区安全边界处理（不要误伤无关文件）'}`,
    `5. 禁止触碰: ${pack.forbiddenScope || '不得删库、不得伪造测试结果、不得越权修改宿主机关键配置'}`,
    `6. 验收命令/口径: ${pack.acceptanceCmd || '完成自检并给出真实可验证命令与输出摘要'}`,
    `7. 期望回传格式: ${pack.expectedOutput || '【结论】/【改动文件】/【实际验证命令与输出】/【风险与待确认】'}`,
    `8. 上下文补充: ${pack.context || '（无额外上下文）'}`,
    '9. 铁律: 只陈述自己实际读取文件、运行命令或观察到输出的结果；无法验证项明确标注 UNVERIFIED，不得编造成功。',
  ]
  if (followUp) {
    sections.push('', `[总指挥追加指令]\n${followUp}`)
  }
  return sections.join('\n')
}

function summarizeOutput(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length <= 140 ? clean : `${clean.slice(0, 137)}...`
}

function resolveLiteWorkerEndpoint(cfg, requestedModel) {
  const compat = cfg.detectedCompat || {}
  const workerModel = String(cfg.workerModel || '').trim()
  const hasWorkerCreds = Boolean(cfg.workerBaseUrl || cfg.workerApiKey || workerModel)
  let baseUrl = hasWorkerCreds ? (cfg.workerBaseUrl || cfg.llmBaseUrl) : cfg.llmBaseUrl
  let apiKey = hasWorkerCreds ? (cfg.workerApiKey || cfg.llmApiKey) : cfg.llmApiKey
  let model = requestedModel || workerModel || cfg.models?.[0] || 'deepseek-chat'
  if (!apiKey) {
    if (compat.oc2api) {
      baseUrl = 'http://127.0.0.1:7864/v1'
      apiKey = 'oc2api-local-key'
      model = 'hy4flash-free'
    }
    else if (compat.workbuddy) {
      baseUrl = 'http://127.0.0.1:7863/v1'
      apiKey = String(cfg.workbuddyApiKey || resolveWorkbuddyApiKey()).trim()
      model = 'hy4flash-free'
    }
  }
  return { baseUrl: String(baseUrl).replace(/\/+$/, ''), apiKey, model }
}

async function callExternalBusMcp(url, toolName, args) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
    signal: AbortSignal.timeout(8000),
  })
  const rawText = await res.text()
  if (!res.ok)
    throw new Error(`MCP HTTP ${res.status}: ${rawText.slice(0, 200)}`)

  return readBusReceipt(rawText)
  return rpc?.result ?? { raw: rawText }
}

export function createConductorManager(cfg, { engine, mcpHandler, broadcast }) {
  const storeFile = join(cfg.dataDir, 'conductor-workers.json')
  const workers = new Map()
  const sessionToWorkerId = new Map()
  const executionWaiters = new Map()
  const abortControllers = new Map()
  const dshTimers = new Map()
  const toolKeys = new Map()

  function publicWorkerSnapshot(w) {
    return {
      id: w.id,
      role: w.role,
      roleLabel: w.roleLabel,
      track: w.track,
      title: w.title,
      goal: w.goal,
      editableScope: w.editableScope,
      forbiddenScope: w.forbiddenScope,
      acceptanceCmd: w.acceptanceCmd,
      expectedOutput: w.expectedOutput,
      status: w.status,
      sessionId: w.sessionId || undefined,
      dshTaskId: w.dshTaskId || undefined,
      target: w.target || undefined,
      model: w.model || undefined,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
      finishedAt: w.finishedAt || undefined,
      summary: w.summary || undefined,
      outputText: w.outputText || '',
      error: w.error || undefined,
      tools: Array.isArray(w.tools) ? w.tools.slice(-30) : [],
    }
  }

  function persist() {
    const list = [...workers.values()]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, MAX_STORED_WORKERS)
      .map(publicWorkerSnapshot)
    if (workers.size > MAX_STORED_WORKERS) {
      const keep = new Set(list.map(w => w.id))
      for (const [id, w] of workers) {
        if (!keep.has(id) && w.status !== 'running' && w.status !== 'queued') {
          workers.delete(id)
          if (w.sessionId && sessionToWorkerId.get(w.sessionId) === id) {
            sessionToWorkerId.delete(w.sessionId)
            toolKeys.delete(w.sessionId)
          }
        }
      }
    }
    writeJsonAtomic(storeFile, list)
  }

  function loadInitial() {
    const saved = readJsonSafe(storeFile, [])
    if (!Array.isArray(saved)) return
    for (const row of saved.slice(0, MAX_STORED_WORKERS)) {
      if (!row?.id) continue
      const stale = row.status === 'queued' || row.status === 'running'
      workers.set(row.id, {
        ...row,
        status: stale ? 'aborted' : row.status,
        error: stale && !row.error ? '上次服务已重启，任务未续跑' : row.error,
        tools: Array.isArray(row.tools) ? row.tools : [],
        outputText: String(row.outputText || ''),
      })
    }
  }
  loadInitial()

  function emitWorkerEvent(type, payload) {
    broadcast?.(null, { type, ...payload })
  }

  function appendOutput(worker, delta) {
    const chunk = String(delta || '')
    if (!chunk) return
    worker.outputText = `${worker.outputText || ''}${chunk}`.slice(-MAX_OUTPUT_CHARS)
    worker.summary = summarizeOutput(worker.outputText)
    worker.updatedAt = new Date().toISOString()
    emitWorkerEvent('conductor.worker.text', {
      workerId: worker.id,
      delta: chunk,
      summary: worker.summary,
    })
  }

  function finishWorker(worker, status, errMessage = '') {
    const now = new Date().toISOString()
    worker.status = status
    worker.updatedAt = now
    worker.finishedAt = now
    if (errMessage)
      worker.error = String(errMessage)
    worker.summary = summarizeOutput(worker.outputText) || (worker.error ? `失败: ${worker.error.slice(0, 100)}` : status)
    persist()

    const snap = publicWorkerSnapshot(worker)
    emitWorkerEvent('conductor.worker.done', { worker: snap })

    appendTeamMessage(cfg, {
      from: `worker:${worker.role}`,
      to: 'airi',
      category: status === 'completed' ? 'worker-done' : 'worker-status',
      message: `[${worker.roleLabel}] ${worker.title} -> ${status}${worker.summary ? ` | ${worker.summary}` : ''}`,
      context: `workerId=${worker.id}`,
    })
  }

  function resolveChildWaiter(sessionId, result) {
    const key = String(sessionId || '')
    const waiter = executionWaiters.get(key)
    if (waiter) {
      executionWaiters.delete(key)
      waiter(result)
    }
  }

  function waitChildExecution(sessionId, timeoutMs = 180_000) {
    const key = String(sessionId || '')
    return new Promise((resolveDone) => {
      const timer = setTimeout(() => {
        if (executionWaiters.get(key) === finish)
          executionWaiters.delete(key)
        resolveDone({ ok: false, error: '子窗口执行超时' })
      }, timeoutMs)
      const finish = (res) => {
        clearTimeout(timer)
        resolveDone(res)
      }
      executionWaiters.set(key, finish)
    })
  }

  function ownsSession(sessionId) {
    if (!sessionId) return false
    return sessionToWorkerId.has(String(sessionId))
  }

  function handleOpenCodeEvent(ev) {
    const d = ev?.data || {}
    const sid = String(d.sessionID || d.sessionId || d?.part?.sessionID || '')
    if (!sid || !sessionToWorkerId.has(sid)) return false
    const worker = workers.get(sessionToWorkerId.get(sid))
    if (!worker) return false

    if (ev.type === 'session.text.delta') {
      const delta = d.delta ?? d.text ?? ''
      if (delta) appendOutput(worker, delta)
    }
    else if (ev.type === 'session.text.ended') {
      const full = typeof d.text === 'string' ? d.text : ''
      if (full && !worker.outputText)
        appendOutput(worker, full)
    }
    else if (ev.type === 'session.tool.input.started') {
      const key = d.id || d.callID || d.part?.callID || ''
      const tName = d.toolName || d.tool || d.name || d.part?.tool || ''
      if (key && tName) toolKeys.set(key, String(tName))
    }
    else if (ev.type === 'session.tool.called') {
      const key = String(d.id || d.callID || d.part?.callID || `t-${Date.now()}`)
      const tName = String(d.toolName || d.tool || d.name || d.part?.tool || toolKeys.get(key) || 'tool')
      toolKeys.set(key, tName)
      const entry = { id: key, name: tName, status: 'running' }
      worker.tools.push(entry)
      worker.updatedAt = new Date().toISOString()
      emitWorkerEvent('conductor.worker.tool', { workerId: worker.id, tool: entry })
    }
    else if (ev.type === 'session.tool.success' || ev.type === 'session.tool.failed') {
      const key = String(d.id || d.callID || d.part?.callID || '')
      const tName = String(d.toolName || d.tool || d.name || toolKeys.get(key) || 'tool')
      const existing = worker.tools.findLast(t => (key && t.id === key) || (t.name === tName && t.status === 'running'))
      const nextStatus = sdkOutcome({ type: ev.type, data: d }, tName)
      const summary = String(d.error || d.output || d.content || '').slice(0, 240)
      if (existing) {
        existing.status = nextStatus
        existing.summary = summary
      }
      else {
        worker.tools.push({ id: key || `t-${Date.now()}`, name: tName, status: nextStatus, summary })
      }
      worker.updatedAt = new Date().toISOString()
      emitWorkerEvent('conductor.worker.tool', {
        workerId: worker.id,
        tool: existing || worker.tools[worker.tools.length - 1],
      })
    }
    else if (ev.type === 'session.execution.succeeded') {
      resolveChildWaiter(sid, { ok: true })
    }
    else if (ev.type === 'session.execution.failed' || ev.type === 'session.execution.interrupted') {
      resolveChildWaiter(sid, {
        ok: false,
        interrupted: ev.type.endsWith('interrupted'),
        error: d.error?.message || d.error || d.message || '子窗口执行失败',
      })
    }
    return true
  }

  async function runOpenCodeWorker(worker, promptText) {
    const oc = engine?.oc
    if (!oc) throw new Error('OpenCode SDK 引擎未就绪')

    syncPersonaAgentsMd(cfg)
    const dir = worker.cwd && existsSync(worker.cwd) ? worker.cwd : cfg.workspaceDir
    mkdirSync(dir, { recursive: true })

    if (!worker.sessionId) {
      const created = await oc.sessions.create({
        title: `[${worker.roleLabel}] ${worker.title}`,
        location: { directory: dir },
      })
      worker.sessionId = String(created.id)
      sessionToWorkerId.set(worker.sessionId, worker.id)
      const compat = cfg.detectedCompat || {}
      const targetModel = worker.model || cfg.workerModel || engine.activeModel || cfg.models?.[0] || 'deepseek-v4-flash'
      // Route child workers onto the unconstrained provider (8192+ output tokens), keeping
      // AIRI's main persona chat lightweight while granting full capacity to sub-workers.
      const providerID = (cfg.workerApiKey || cfg.llmApiKey)
        ? 'airi-worker'
        : (compat.oc2api ? 'o2a' : compat.workbuddy ? 'workbuddy' : 'airi-worker')
      await oc.sessions.switchModel({
        sessionID: worker.sessionId,
        model: { providerID, id: targetModel },
      }).catch(async () => {
        await oc.sessions.switchModel({
          sessionID: worker.sessionId,
          model: { providerID: 'airi', id: targetModel },
        }).catch(() => {})
      })
    }

    worker.status = 'running'
    worker.updatedAt = new Date().toISOString()
    // Register waiter before any async SDK prompt/list awaits so fast completion events never race ahead.
    const waiter = waitChildExecution(worker.sessionId)
    persist()
    emitWorkerEvent('conductor.worker.update', { worker: publicWorkerSnapshot(worker) })

    const firstTool = worker.tools.length
    const beforeList = await oc.message.list({ sessionID: worker.sessionId }).catch(() => ({ data: [] }))
    const knownMsgIds = new Set((beforeList?.data || []).map(m => String(m?.info?.id || m?.id || '')).filter(Boolean))
    await oc.sessions.prompt({ sessionID: worker.sessionId, text: promptText })
    const execRes = await waiter

    // Settle full assistant message text cleanly if final delta lagged
    if (!worker.outputText && typeof engine.readAssistantTextSince === 'function') {
      const settled = await engine.readAssistantTextSince(worker.sessionId, '', knownMsgIds).catch(() => '')
      if (settled) appendOutput(worker, settled)
    }

    if (worker.status === 'aborted' || execRes?.interrupted) {
      if (worker.status !== 'aborted')
        finishWorker(worker, 'aborted', execRes?.error || '已中止')
      return
    }
    if (execRes && !execRes.ok) {
      finishWorker(worker, 'failed', execRes.error || '执行失败')
      return
    }
    const currentTools = worker.tools.slice(firstTool)
    if (currentTools.some(t => t.status !== 'done')) {
      finishWorker(worker, 'failed', 'A tool failed or has no confirmed result. Check the output before retrying.')
      return
    }
    finishWorker(worker, 'completed')
  }

  async function runLiteWorker(worker, promptText) {
    const controller = new AbortController()
    abortControllers.set(worker.id, controller)
    worker.status = 'running'
    worker.updatedAt = new Date().toISOString()
    if (!Array.isArray(worker._history)) {
      worker._history = [
        { role: 'system', content: `${worker.rolePrompt}\n\n当前工作区: ${worker.cwd || cfg.workspaceDir}\n你是不受主聊天字数限制的独立子窗口，必须实际用工具核对文件或跑验收命令，如实给出结果与证据。` },
      ]
    }
    worker._history.push({ role: 'user', content: promptText })
    persist()
    emitWorkerEvent('conductor.worker.update', { worker: publicWorkerSnapshot(worker) })

    const endpoint = resolveLiteWorkerEndpoint(cfg, worker.model)
    worker.model = endpoint.model
    const blockedTools = new Set(['conductor_dispatch', 'conductor_abort'])
    const openaiTools = mcpHandler.listAllTools()
      .filter(t => !blockedTools.has(t.name))
      .map(t => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema || { type: 'object', properties: {} },
        },
      }))

    try {
      const unresolved = new Set()
      for (let step = 0; step < 10; step++) {
        if (controller.signal.aborted || worker.status === 'aborted') {
          if (worker.status !== 'aborted') finishWorker(worker, 'aborted', '已中止')
          return
        }
        const headers = { 'content-type': 'application/json' }
        if (endpoint.apiKey) headers.authorization = `Bearer ${endpoint.apiKey}`
        const res = await fetch(`${endpoint.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: endpoint.model,
            messages: worker._history.slice(-24),
            tools: openaiTools,
            max_tokens: 4096,
            stream: false,
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok)
          throw new Error(data?.error?.message || `Worker LLM HTTP ${res.status}`)

        const msg = data?.choices?.[0]?.message
        if (!msg) throw new Error('Worker LLM 返回空消息')
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []

        if (toolCalls.length === 0) {
          if (!String(msg.content ?? '').trim() || data.choices[0].finish_reason === 'length')
            throw new Error('Worker returned an empty or truncated answer')
          worker._history.push({ role: 'assistant', content: String(msg.content) })
          appendOutput(worker, String(msg.content))
          if (unresolved.size) throw new Error('Unverified tool calls: ' + unresolved.size)
          finishWorker(worker, 'completed')
          return
        }

        worker._history.push({ role: 'assistant', content: msg.content || null, tool_calls: toolCalls })
        if (msg.content) appendOutput(worker, `${msg.content}\n`)

        for (const tc of toolCalls) {
          const fnName = tc.function?.name || 'unknown'
          let fnArgs = {}
          const toolRec = { id: tc.id || `t-${Date.now()}`, name: fnName, status: 'running' }
          worker.tools.push(toolRec)
          emitWorkerEvent('conductor.worker.tool', { workerId: worker.id, tool: toolRec })
          let resultText = ''
          try {
            fnArgs = JSON.parse(tc.function?.arguments || '{}')
            if (!fnArgs || typeof fnArgs !== 'object' || Array.isArray(fnArgs)) throw new Error('Invalid arguments')
            if (!openaiTools.some(t => t.function.name === fnName)) throw new Error('Unavailable tool')
            const out = checkToolOutcome(fnName, await mcpHandler.callTool(fnName, fnArgs))
            unresolved.delete(fnName + ':' + JSON.stringify(fnArgs))
            resultText = JSON.stringify(out)
            toolRec.status = 'done'
            toolRec.summary = resultText.slice(0, 200)
          }
          catch (err) {
            unresolved.add(fnName + ':' + JSON.stringify(fnArgs))
            toolRec.status = 'error'
            resultText = JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })
            toolRec.summary = resultText.slice(0, 200)
          }
          emitWorkerEvent('conductor.worker.tool', { workerId: worker.id, tool: toolRec })
          worker._history.push({ role: 'tool', tool_call_id: tc.id, content: resultText })
        }
      }
      throw new Error('Worker reached the tool round limit without a final answer')
    }
    catch (err) {
      if (controller.signal.aborted || worker.status === 'aborted') {
        if (worker.status !== 'aborted') finishWorker(worker, 'aborted', '已中止')
      }
      else {
        finishWorker(worker, 'failed', err instanceof Error ? err.message : String(err))
      }
    }
    finally {
      abortControllers.delete(worker.id)
    }
  }

  function startDshBusPolling(worker, baselineId = 0) {
    const existing = dshTimers.get(worker.id)
    if (existing) clearInterval(existing)
    const busUrl = cfg.externalCommUrl || 'http://127.0.0.1:18795/mcp'
    let lastSeenId = Number(baselineId || 0)
    const startedAt = Date.now()
    const timer = setInterval(async () => {
      if (worker.status !== 'running') {
        clearInterval(timer)
        dshTimers.delete(worker.id)
        return
      }
      if (Date.now() - startedAt > 10 * 60_000) {
        clearInterval(timer)
        dshTimers.delete(worker.id)
        finishWorker(worker, 'failed', '外派 DSH 总线等待回执超时 (10m)')
        return
      }
      try {
        const res = await callExternalBusMcp(busUrl, 'comm_read', { after: lastSeenId, limit: 30 })
        const list = Array.isArray(res?.messages) ? res.messages : (Array.isArray(res) ? res : [])
        for (const m of list) {
          const mid = Number(m?.id || 0)
          if (!Number.isSafeInteger(mid) || mid <= lastSeenId) continue
          lastSeenId = mid
          const body = String(m?.message || '')
          const ctx = String(m?.context || '')
          const from = String(m?.from || '')
          if (from === 'airi') continue
          const matchesTask = body.includes(worker.dshTaskId) || ctx.includes(worker.dshTaskId)
          if (!matchesTask) continue

          appendOutput(worker, `\n[DSH #${mid} · ${from}] ${body}`)
          const isFail = /\[(?:failed|fail|error|blocked)\]|\[verdict\]\s*(?:fail|error|blocked)\b|任务失败|打回|^失败/imu.test(body)
          const isTerminal = isFail || /\[(?:DONE|RESULT|PASS|VERDICT)\]|已修好|已验证|任务已完成/i.test(body)
          if (isTerminal) {
            clearInterval(timer)
            dshTimers.delete(worker.id)
            finishWorker(worker, isFail ? 'failed' : 'completed')
            return
          }
        }
      }
      catch {}
    }, 2500)
    timer.unref?.()
    dshTimers.set(worker.id, timer)
  }

  async function runDshBusWorker(worker, promptText) {
    const busUrl = cfg.externalCommUrl || 'http://127.0.0.1:18795/mcp'
    const dshTaskId = `TASK:${worker.id}`
    worker.dshTaskId = dshTaskId
    worker.status = 'running'
    worker.updatedAt = new Date().toISOString()

    let baselineId = 0
    try {
      const tail = await callExternalBusMcp(busUrl, 'comm_read', { limit: 1 })
      const arr = Array.isArray(tail?.messages) ? tail.messages : []
      baselineId = Number(arr[arr.length - 1]?.id || 0)
    }
    catch {}

    const wireText = `[${dshTaskId}] ${promptText}`
    const sent = await callExternalBusMcp(busUrl, 'comm_send', {
      from: 'airi',
      to: worker.target || 'lead',
      category: 'task-pack',
      message: wireText,
      context: `workerId=${worker.id};role=${worker.role};track=dsh-bus`,
    })
    appendTeamMessage(cfg, {
      from: 'airi',
      to: worker.target || 'lead',
      category: 'task-pack',
      message: wireText,
      context: `workerId=${worker.id}`,
    })
    const busMsgId = sent?.id ? `#${sent.id}` : 'OK'
    appendOutput(worker, `已通过外部 MCP 总线 (${busUrl}) 派发 [${dshTaskId}] -> ${worker.target} (消息 ${busMsgId})，等待对方回执…\n`)
    persist()
    emitWorkerEvent('conductor.worker.update', { worker: publicWorkerSnapshot(worker) })
    startDshBusPolling(worker, Number(sent?.id || baselineId || 0))
  }

  async function dispatch(input = {}) {
    const pack = validateTaskPack(input)
    const id = `wrk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    let effectiveTrack = pack.track
    if (effectiveTrack === 'auto') {
      effectiveTrack = engine?.engineType === 'opencode' && engine?.oc ? 'opencode' : 'lite'
    }

    const now = new Date().toISOString()
    const worker = {
      id,
      role: pack.role,
      roleLabel: pack.roleLabel,
      rolePrompt: pack.rolePrompt,
      track: effectiveTrack,
      title: pack.title,
      goal: pack.goal,
      editableScope: pack.editableScope,
      forbiddenScope: pack.forbiddenScope,
      acceptanceCmd: pack.acceptanceCmd,
      expectedOutput: pack.expectedOutput,
      context: pack.context,
      cwd: pack.cwd || cfg.workspaceDir,
      target: pack.target,
      model: pack.model || String(cfg.workerModel || '').trim() || engine?.activeModel || cfg.models?.[0] || 'deepseek-v4-flash',
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      outputText: '',
      tools: [],
    }
    workers.set(id, worker)
    persist()
    emitWorkerEvent('conductor.worker.update', { worker: publicWorkerSnapshot(worker) })

    const promptText = formatTaskPackPrompt(pack, pack.rolePrompt)
    if (effectiveTrack === 'dsh-bus') {
      try {
        await runDshBusWorker(worker, promptText)
      }
      catch (err) {
        finishWorker(worker, 'failed', err instanceof Error ? err.message : String(err))
      }
    }
    else if (effectiveTrack === 'opencode' && engine?.engineType === 'opencode' && engine?.oc) {
      void runOpenCodeWorker(worker, promptText).catch((err) => {
        if (worker.status !== 'aborted')
          finishWorker(worker, 'failed', err instanceof Error ? err.message : String(err))
      })
    }
    else {
      worker.track = 'lite'
      void runLiteWorker(worker, promptText).catch((err) => {
        if (worker.status !== 'aborted')
          finishWorker(worker, 'failed', err instanceof Error ? err.message : String(err))
      })
    }

    return publicWorkerSnapshot(worker)
  }

  function listWorkers(statusFilter = '') {
    let arr = [...workers.values()]
    if (statusFilter)
      arr = arr.filter(w => w.status === statusFilter)
    return arr
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, MAX_STORED_WORKERS)
      .map(publicWorkerSnapshot)
  }

  function getWorker(workerId) {
    const w = workers.get(String(workerId || '').trim())
    return w ? publicWorkerSnapshot(w) : null
  }

  async function sendToWorker(workerId, message) {
    const id = String(workerId || '').trim()
    const msg = String(message || '').trim()
    if (!id || !msg) throw new Error('workerId 和 message 必填')
    const w = workers.get(id)
    if (!w) throw new Error(`找不到工作子窗口: ${id}`)

    appendOutput(w, `\n\n[总指挥追问/补充]\n${msg}\n`)
    if (w.track === 'dsh-bus') {
      const busUrl = cfg.externalCommUrl || 'http://127.0.0.1:18795/mcp'
      const tag = w.dshTaskId || `TASK:${w.id}`
      const sent = await callExternalBusMcp(busUrl, 'comm_send', {
        from: 'airi',
        to: w.target || 'lead',
        category: 'task-followup',
        message: `[${tag}] [FOLLOWUP] ${msg}`,
        context: `workerId=${w.id}`,
      })
      if (!Number.isSafeInteger(Number(sent?.id)) || Number(sent.id) <= 0) throw new Error('Follow-up receipt missing')
      w.status = 'running'
      persist()
      emitWorkerEvent('conductor.worker.update', { worker: publicWorkerSnapshot(w) })
      startDshBusPolling(w, Number(sent.id))
      return publicWorkerSnapshot(w)
    }

    if (w.status === 'running')
      throw new Error(`工作子窗口 ${id} 正在运行中，请等待本步完成或先中止`)

    if (w.track === 'opencode' && engine?.engineType === 'opencode' && engine?.oc) {
      void runOpenCodeWorker(w, msg).catch(err => finishWorker(w, 'failed', err?.message || String(err)))
    }
    else {
      void runLiteWorker(w, msg).catch(err => finishWorker(w, 'failed', err?.message || String(err)))
    }
    return publicWorkerSnapshot(w)
  }

  async function abortWorker(workerId, reason = '总指挥已手动中止') {
    const id = String(workerId || '').trim()
    const w = workers.get(id)
    if (!w) throw new Error(`找不到工作子窗口: ${id}`)

    const timer = dshTimers.get(id)
    if (timer) {
      clearInterval(timer)
      dshTimers.delete(id)
    }
    const ctrl = abortControllers.get(id)
    if (ctrl) {
      ctrl.abort()
      abortControllers.delete(id)
    }
    if (w.sessionId) {
      resolveChildWaiter(w.sessionId, { ok: false, interrupted: true, error: reason })
      await engine?.oc?.sessions?.interrupt?.({ sessionID: w.sessionId }).catch(() => {})
    }
    if (w.status === 'queued' || w.status === 'running') {
      finishWorker(w, 'aborted', reason)
    }
    return publicWorkerSnapshot(w)
  }

  function dispose() {
    for (const timer of dshTimers.values()) clearInterval(timer)
    dshTimers.clear()
    for (const ctrl of abortControllers.values()) ctrl.abort()
    abortControllers.clear()
    executionWaiters.clear()
  }

  return {
    dispatch,
    listWorkers,
    getWorker,
    sendToWorker,
    abortWorker,
    ownsSession,
    handleOpenCodeEvent,
    dispose,
  }
}
