#!/usr/bin/env node
/**
 * gen-tool-catalog.mjs — 生成 AIRI 的「工具目录」（不手写任何工具清单）。
 *
 * 数据来源（全部是运行时的真实工具定义）：
 *   1) oc-brain 的 MCP 配置：C:\tmp\oc-brain\ws\opencode.json 里的 mcp 段。
 *      local 服务：spawn 后走 MCP 握手（initialize → tools/list）；
 *      remote 服务：向 url 发 JSON-RPC（initialize → tools/list）。
 *   2) QQ 原生模块 src/main/services/airi/qq-onebot/index.ts 里的 `const TOOLS = [...]`
 *      字面量（QQ 回复链路真实注册的 OpenAI function 定义）。
 *
 * 产物：
 *   C:\tmp\airi-tools\README.md        人类可读总目录（brain 的提示词只指向它）
 *   C:\tmp\airi-tools\<tool>.md        每个工具一页：名字/用途/参数/风险/示例
 *   C:\tmp\airi-tools\index.json       机器可读索引（tool_index 的计数依据）
 *
 * 重生成：  cd apps\stage-tamagotchi && pnpm tools:catalog
 *          （或 node scripts/gen-tool-catalog.mjs）
 * 环境变量：AIRI_TOOLS_DIR 覆盖输出目录；OC_BRAIN_WS 覆盖 brain 工作区（读 opencode.json）；
 *          AIRI_QQ_ONEBOT_TS 覆盖 QQ 模块源码路径。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, '..')
const OUT_DIR = process.env.AIRI_TOOLS_DIR || 'C:\\tmp\\airi-tools'
const INDEX = path.join(OUT_DIR, 'index.json')
const BRAIN_WS = process.env.OC_BRAIN_WS || 'C:\\tmp\\oc-brain\\ws'
const OPENCODE_JSON = path.join(BRAIN_WS, 'opencode.json')
const QQ_TOOLS_TS = process.env.AIRI_QQ_ONEBOT_TS
  || path.join(APP_ROOT, 'src', 'main', 'services', 'airi', 'qq-onebot', 'index.ts')
const NODE = process.execPath
const SERVER_TIMEOUT_MS = Number(process.env.AIRI_TOOLS_TIMEOUT_MS || 20000)

const red = s => `\u001B[31m${s}\u001B[0m`
const yellow = s => `\u001B[33m${s}\u001B[0m`
const green = s => `\u001B[32m${s}\u001B[0m`
const warn = (...a) => console.warn(yellow('[warn]'), ...a)
const info = (...a) => console.log(green('[info]'), ...a)

// ---------------------------------------------------------------------------
// 1) QQ 原生工具：从源码里的 TOOLS 字面量求值（不手写，不含 TS 语法）
// ---------------------------------------------------------------------------
function readNativeQqTools() {
  let src
  try { src = fs.readFileSync(QQ_TOOLS_TS, 'utf8') }
  catch (err) { warn(`QQ 工具源码读不到：${QQ_TOOLS_TS} (${err.message})`); return [] }
  const start = src.indexOf('const TOOLS = [')
  if (start < 0) { warn('源码里找不到 `const TOOLS = [`，跳过 QQ 原生工具'); return [] }
  const open = src.indexOf('[', start)
  // 找到与之匹配的 `]`：这些描述全是单行字符串，按行找以 `]` 开头的行即可。
  const rest = src.slice(open)
  const close = rest.search(/\n\]\s*\n/)
  if (close < 0) { warn('TOOLS 字面量没找到结束 `]`'); return [] }
  const literal = rest.slice(0, close + 2)
  let tools
  try {
    // eslint-disable-next-line no-new-func
    tools = new Function(`return (${literal})`)()
  }
  catch (err) { warn('TOOLS 字面量求值失败：' + err.message); return [] }
  if (!Array.isArray(tools)) return []
  return tools.map((t) => ({
    name: String(t?.function?.name || ''),
    description: String(t?.function?.description || ''),
    inputSchema: t?.function?.parameters || { type: 'object', properties: {} },
    server: 'qq-onebot',
    source: 'native-qq',
    transport: 'qq-native',
  })).filter(t => t.name)
}

// ---------------------------------------------------------------------------
// 2) MCP 客户端（stdio / HTTP JSON-RPC，够用版）
// ---------------------------------------------------------------------------
function rpcLines(onMessage) {
  let buf = ''
  return {
    push(chunk) {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        try { onMessage(JSON.parse(line)) }
        catch { /* 非 JSON 行忽略（服务端日志） */ }
      }
    },
  }
}

async function listToolsFromStdio(entry, name) {
  const [cmd, ...args] = entry.command
  const env = { ...process.env, ...(entry.environment || {}) }
  const child = spawn(cmd, args, { cwd: BRAIN_WS, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr.on('data', d => { stderr += String(d) })
  const pending = new Map()
  const feed = rpcLines((msg) => {
    if (msg && msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  })
  child.stdout.on('data', d => feed.push(String(d)))
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n')
  const wait = (id, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${label} 超时`)) }, SERVER_TIMEOUT_MS)
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
  })
  try {
    const initP = wait(1, 'initialize')
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gen-tool-catalog', version: '1.0.0' } } })
    await initP
    send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
    const listP = wait(2, 'tools/list')
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    const res = await listP
    const tools = Array.isArray(res?.tools) ? res.tools : []
    return tools.map(t => ({
      name: String(t?.name || ''),
      description: String(t?.description || ''),
      inputSchema: t?.inputSchema || { type: 'object', properties: {} },
      server: name,
      source: 'mcp',
      transport: entry.type || 'local',
    })).filter(t => t.name)
  }
  finally {
    try { child.stdin.end() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
    if (stderr.trim()) warn(`[${name}] stderr: ${stderr.trim().split('\n').slice(-2).join(' | ')}`)
  }
}

function parseSseJson(text) {
  const out = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    const payload = t.slice(5).trim()
    if (!payload) continue
    try { out.push(JSON.parse(payload)) } catch { /* ignore */ }
  }
  return out
}

async function listToolsFromHttp(entry, name) {
  const url = entry.url
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(entry.headers || {}) }
  const post = async (body) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), SERVER_TIMEOUT_MS)
    try {
      const res = await fetch(url, { method: 'POST', headers: { ...headers, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) }, body: JSON.stringify(body), signal: ctrl.signal })
      const sid = res.headers.get('mcp-session-id')
      if (sid) sessionId = sid
      const text = await res.text()
      const ct = res.headers.get('content-type') || ''
      if (ct.includes('text/event-stream')) return parseSseJson(text).filter(m => m.id != null)
      try { return [JSON.parse(text)] } catch { return parseSseJson(text) }
    }
    finally { clearTimeout(timer) }
  }
  let sessionId = null
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gen-tool-catalog', version: '1.0.0' } } })
  if (!init.length) throw new Error('initialize 无响应')
  const initMsg = init.find(m => m.id === 1)
  if (initMsg?.error) throw new Error(initMsg.error.message || 'initialize error')
  await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }).catch(() => {})
  const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const listMsg = list.find(m => m.id === 2)
  if (!listMsg) throw new Error('tools/list 无响应')
  if (listMsg.error) throw new Error(listMsg.error.message || 'tools/list error')
  return (listMsg.result?.tools || []).map(t => ({
    name: String(t?.name || ''),
    description: String(t?.description || ''),
    inputSchema: t?.inputSchema || { type: 'object', properties: {} },
    server: name,
    source: 'mcp',
    transport: 'remote',
  })).filter(t => t.name)
}

function readMcpServers() {
  if (!fs.existsSync(OPENCODE_JSON)) {
    warn(`找不到 ${OPENCODE_JSON}（brain 还没启动过？）——只生成 QQ 原生工具部分`)
    return []
  }
  const cfg = JSON.parse(fs.readFileSync(OPENCODE_JSON, 'utf8'))
  const mcp = cfg.mcp || {}
  return Object.entries(mcp)
    .filter(([, e]) => e && e.enabled !== false)
    .map(([name, e]) => ({ name, entry: e }))
}

// ---------------------------------------------------------------------------
// 3) 风险等级 / 示例参数 / Markdown
// ---------------------------------------------------------------------------
function riskOf(tool) {
  const s = `${tool.name} ${tool.description}`.toLowerCase()
  if (/delete|remove|kill|shutdown|stop|game_down|reset|clear|drop|overwrite|exec|recall|rollback|uninstall/.test(s)) return '高'
  if (/send|write|save|create|schedule|start|game_up|poke|draw|report|run|press|click|type|collect|submit|set_|update|add/.test(s)) return '中'
  return '低'
}

function exampleOf(schema) {
  const props = schema?.properties || {}
  const required = Array.isArray(schema?.required) ? schema.required : Object.keys(props)
  const out = {}
  for (const key of required.slice(0, 4)) {
    const p = props[key] || {}
    const type = Array.isArray(p.type) ? p.type[0] : p.type
    if (p.examples?.length) out[key] = p.examples[0]
    else if (p.enum?.length) out[key] = p.enum[0]
    else if (type === 'number' || type === 'integer') out[key] = 0
    else if (type === 'boolean') out[key] = true
    else if (type === 'array') out[key] = []
    else if (type === 'object') out[key] = {}
    else out[key] = '<' + key + '>'
  }
  return out
}

function describeParams(schema) {
  const props = schema?.properties || {}
  const required = new Set(Array.isArray(schema?.required) ? schema.required : [])
  const rows = Object.entries(props).map(([key, p]) => {
    const type = Array.isArray(p?.type) ? p.type.join('|') : (p?.type || 'any')
    const desc = String(p?.description || '').replace(/\s+/g, ' ').slice(0, 160)
    return `| \`${key}\` | ${type} | ${required.has(key) ? '必填' : '可选'} | ${desc || '—'} |`
  })
  if (!rows.length) return '_无参数_'
  return ['| 参数 | 类型 | 必填 | 说明 |', '| --- | --- | --- | --- |', ...rows].join('\n')
}

function sanitizeFile(name) { return name.replace(/[^a-zA-Z0-9_.-]/g, '_') }

function buildMarkdown(tools) {
  const stats = {}
  for (const t of tools) stats[t.source] = (stats[t.source] || 0) + 1
  const failLines = tools.unavailable?.length
    ? `\n> ⚠️ 本次生成时连不上、且没有历史缓存的 MCP 服务（其工具本次未收录，可能是服务没启动）：${tools.unavailable.map(s => `\`${s.name}\``).join('、')}\n`
    : ''
  const cachedLines = tools.cached?.length
    ? `\n> 🗂️ 本次连不上、条目取自上次成功采集缓存的服务（重启对应 MCP 后重跑生成器可刷新）：${tools.cached.map(s => `\`${s.name}\`（${s.tools} 条）`).join('、')}\n`
    : ''
  const table = tools.map(t => `| [\`${t.name}\`](${t.docFile}) | ${t.server} | ${t.transport} | ${t.risk} | ${t.description.replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 110)} |`).join('\n')
  return `# AIRI 工具目录（自动生成，别手改）

> 本目录由 \`apps/stage-tamagotchi/scripts/gen-tool-catalog.mjs\` 从**真实工具定义**自动生成：
> oc-brain 的 MCP 服务（\`C:\\tmp\\oc-brain\\ws\\opencode.json\`，逐个 \`tools/list\`）+ QQ 原生模块注册的 OpenAI 工具（\`qq-onebot/index.ts\` 的 \`TOOLS\`）。
> 重生成：\`cd apps\\stage-tamagotchi && pnpm tools:catalog\`。生成时间：${new Date().toISOString()}
> 工具总数：**${tools.length}**（${Object.entries(stats).map(([k, v]) => `${k}: ${v}`).join('，')}）
${cachedLines}${failLines}
## 怎么用这个目录
1. 需要工具时**先在这里查**（或调 \`tools.airi_tools.tool_index({ query: "关键词" })\`），别凭记忆猜工具名。
2. 每个工具都有一页文档：用途、参数（JSON Schema）、风险等级、调用示例。
3. 调用方式：brain 里 \`tools.<server>.<tool>(args)\`（如 \`tools.airi_memory.memory_save({...})\`）；\`source=native-qq\` 的工具由 QQ 模块在每轮自动注入，不经 brain。
4. ⚠️ 风险「高」= 会删/停/改真实资源，调用前先跟主人确认；「中」= 会对外发送/落盘/启停；「低」= 只读。

## 工具索引（${tools.length} 个）

| 工具 | 来源 server | 通道 | 风险 | 用途 |
| --- | --- | --- | --- | --- |
${table || '| — | — | — | — | 本次没有采集到任何工具 |'}

## 按来源
${Object.entries(groupBy(tools, t => t.server)).map(([server, list]) => `- **${server}**（${list.length}）：${list.map(t => `\`${t.name}\``).join('、')}`).join('\n')}
`
}

function groupBy(list, fn) {
  const out = {}
  for (const item of list) {
    const k = fn(item)
    ;(out[k] ||= []).push(item)
  }
  return out
}

function safeToolIdentifier(name) {
  return String(name || '').replace(/[^a-zA-Z0-9_-]/g, '_')
}

function formatCodeModeCall(server, rawName) {
  const safeName = safeToolIdentifier(rawName)
  const access = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(safeName)
    ? `tools.${server}.${safeName}(args)`
    : `tools.${server}["${safeName}"](args)`
  return safeName === rawName
    ? `\`${access}\``
    : `\`${access}\`（MCP 原名 \`${rawName}\`，斜杠等字符在 Code Mode 里映射为下划线）`
}

function buildToolPage(t) {
  const staleNote = t.stale
    ? `\n> 🗂️ 本页来自上次成功采集的缓存（本次生成时该 MCP 服务连不上），工具定义可能已变化；服务恢复后重跑 \`pnpm tools:catalog\` 刷新。\n`
    : ''
  return `# ${t.name}
${staleNote}
- **来源**：${t.server}（${t.source}，${t.transport}）
- **风险等级**：${t.risk}${t.risk === '高' ? '（会删/停/改真实资源，先跟主人确认）' : t.risk === '中' ? '（会对外发送 / 落盘 / 启停）' : '（只读）'}
- **调用**：${t.source === 'native-qq' ? `QQ 模块每轮自动注入（OpenAI function \`${t.name}\`）` : formatCodeModeCall(t.server, t.name)}
- **用途**：${t.description.replace(/\s+/g, ' ').trim() || '（无描述）'}

## 参数

${describeParams(t.inputSchema)}

## 示例

\`\`\`json
${JSON.stringify({ name: t.name, arguments: exampleOf(t.inputSchema) }, null, 2)}
\`\`\`
`
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  info(`输出目录：${OUT_DIR}`)
  info(`MCP 配置：${OPENCODE_JSON}`)
  info(`QQ 工具源码：${QQ_TOOLS_TS}`)

  const tools = []
  const unavailable = []
  const cachedServers = []
  let prevIndex = null
  try { if (fs.existsSync(INDEX)) prevIndex = JSON.parse(fs.readFileSync(INDEX, 'utf8')) } catch { prevIndex = null }

  const native = readNativeQqTools()
  info(`QQ 原生工具：${native.length}`)
  tools.push(...native)

  const servers = readMcpServers()
  info(`MCP 服务：${servers.length}`)
  for (const { name, entry } of servers) {
    try {
      const list = entry.type === 'remote' || entry.url
        ? await listToolsFromHttp(entry, name)
        : await listToolsFromStdio(entry, name)
      info(`  ${name}: ${list.length} 个工具`)
      tools.push(...list)
    }
    catch (err) {
      // 服务暂时不可达（如游戏桥没起）时，沿用上次成功采集的定义，保证目录稳定、tool_index 计数不抖。
      const fallback = (prevIndex?.tools || []).filter(t => t.server === name)
      if (fallback.length) {
        warn(`  ${name}: 采集失败（${err.message}），改用上次采集的 ${fallback.length} 条缓存定义`)
        cachedServers.push({ name, tools: fallback.length, generatedAt: prevIndex.generatedAt, error: err.message })
        for (const t of fallback) {
          tools.push({
            name: t.name,
            server: t.server,
            source: t.source,
            transport: t.transport,
            description: t.description || '',
            inputSchema: t.inputSchema || { type: 'object', properties: Object.fromEntries((t.params || []).map(p => [p, { type: 'string' }])) },
            stale: true,
          })
        }
      }
      else {
        warn(`  ${name}: 采集失败（${err.message}）`)
        unavailable.push({ name, error: err.message })
      }
    }
  }

  // 同名去重：跨来源重名时文件名带 server 前缀，正文里保留真实名字。
  const seen = new Map()
  for (const t of tools) {
    const key = t.name
    if (!seen.has(key)) seen.set(key, [])
    seen.get(key).push(t)
  }
  for (const t of tools) {
    const dup = seen.get(t.name)
    t.docFile = dup.length > 1 ? `${sanitizeFile(t.server)}__${sanitizeFile(t.name)}.md` : `${sanitizeFile(t.name)}.md`
    t.risk = riskOf(t)
  }

  const uniqServers = Object.keys(groupBy(tools, t => t.server))
  info(`工具总计：${tools.length}（来源：${uniqServers.join(', ')}）`)
  if (unavailable.length) warn(`连不上的服务：${unavailable.map(s => s.name).join(', ')}`)

  // --check：只对比现有 index.json 与本次真实工具定义，不写文件（CI / 验证用）。
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(INDEX)) { console.error(red('[check] 没有 index.json，先跑 pnpm tools:catalog')); process.exit(1) }
    const prev = JSON.parse(fs.readFileSync(INDEX, 'utf8'))
    const prevNames = new Set((prev.tools || []).map(t => `${t.server}:${t.name}`))
    const nowNames = new Set(tools.map(t => `${t.server}:${t.name}`))
    const missing = [...prevNames].filter(n => !nowNames.has(n))
    const added = [...nowNames].filter(n => !prevNames.has(n))
    const ok = prev.total === tools.length && !missing.length && !added.length
    console.log(JSON.stringify({ ok, indexed: prev.total, actual: tools.length, missing, added }, null, 2))
    process.exit(ok ? 0 : 1)
  }

  fs.mkdirSync(OUT_DIR, { recursive: true })
  // 清掉上一轮的页面（只清 .md，别碰其它东西）
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (f.toLowerCase().endsWith('.md')) fs.rmSync(path.join(OUT_DIR, f), { force: true })
  }

  // markdown 里需要 unavailable/cached 信息，塞进一个带属性的数组对象
  const mdList = tools.slice()
  mdList.unavailable = unavailable
  mdList.cached = cachedServers
  fs.writeFileSync(path.join(OUT_DIR, 'README.md'), buildMarkdown(mdList), 'utf8')
  for (const t of tools) fs.writeFileSync(path.join(OUT_DIR, t.docFile), buildToolPage(t), 'utf8')

  // 机器可读索引：tool_index 与验证脚本都以它为准
  const index = {
    generatedAt: new Date().toISOString(),
    total: tools.length,
    bySource: groupBy(tools, t => t.source) && Object.fromEntries(Object.entries(groupBy(tools, t => t.source)).map(([k, v]) => [k, v.length])),
    byServer: Object.fromEntries(Object.entries(groupBy(tools, t => t.server)).map(([k, v]) => [k, v.length])),
    unavailableServers: unavailable,
    cachedServers,
    tools: tools.map(t => ({
      name: t.name,
      server: t.server,
      source: t.source,
      transport: t.transport,
      risk: t.risk,
      stale: t.stale || undefined,
      description: t.description.replace(/\s+/g, ' ').trim(),
      params: Object.keys(t.inputSchema?.properties || {}),
      inputSchema: t.inputSchema,
      doc: t.docFile,
      example: exampleOf(t.inputSchema),
    })),
  }
  fs.writeFileSync(path.join(OUT_DIR, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf8')

  info(`已写：${path.join(OUT_DIR, 'README.md')} + ${tools.length} 个工具页 + index.json`)
  const expected = native.length + servers.reduce((n, s) => n + (index.byServer[s.name] || 0), 0)
  if (expected !== tools.length) warn(`计数异常：期望 ${expected}，实际 ${tools.length}`)
  console.log(JSON.stringify({ total: tools.length, byServer: index.byServer, unavailable: unavailable.map(s => s.name) }, null, 2))
}

main().catch((err) => { console.error(red('[error]'), err); process.exit(1) })
