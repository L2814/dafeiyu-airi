#!/usr/bin/env node
// engineer-comm — a direct MCP communication channel between AIRI (the companion
// semi-agent) and the engineer Agent (DSH) who maintains her tools/mods.
//
// AIRI calls report_to_engineer to send a problem / suggestion / question; the
// engineer reads the inbox during monitoring rounds, fixes things, and writes
// replies to the outbox; AIRI reads them with read_engineer_messages.
//
// Transport: a tiny shared file bus (JSONL) so both processes — AIRI's MCP host
// and the engineer's shell — can read/write without a network service. Zero deps.
import fs from 'node:fs'
import path from 'node:path'

const VERSION = '0.1.0'
const BUS_DIR = process.env.ENGINEER_COMM_DIR || 'C:\\tmp\\engineer-comm'
const INBOX = path.join(BUS_DIR, 'inbox.jsonl')   // AIRI -> engineer
const OUTBOX = path.join(BUS_DIR, 'outbox.jsonl') // engineer -> AIRI
const META = path.join(BUS_DIR, 'meta.json')

const log = (...a) => process.stderr.write(`[engineer-comm] ${a.join(' ')}\n`)

function ensureBus() {
  fs.mkdirSync(BUS_DIR, { recursive: true })
  if (!fs.existsSync(INBOX)) fs.writeFileSync(INBOX, '')
  if (!fs.existsSync(OUTBOX)) fs.writeFileSync(OUTBOX, '')
  if (!fs.existsSync(META)) fs.writeFileSync(META, JSON.stringify({ inboxSeq: 0, outboxSeq: 0 }))
}
function readMeta() {
  try { return JSON.parse(fs.readFileSync(META, 'utf8')) } catch { return { inboxSeq: 0, outboxSeq: 0 } }
}
function writeMeta(m) { fs.writeFileSync(META, JSON.stringify(m)) }
function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map((l) => {
      try { return JSON.parse(l) } catch { return null }
    }).filter(Boolean)
  } catch { return [] }
}
function appendLine(file, obj) { fs.appendFileSync(file, `${JSON.stringify(obj)}\n`) }
const nowIso = () => new Date().toISOString()

// --- AIRI -> engineer -------------------------------------------------------
function handleReport(args) {
  const message = String(args?.message ?? '').trim()
  if (!message) return { isError: true, result: { ok: false, error: 'message 不能为空' } }
  ensureBus()
  const meta = readMeta()
  const id = ++meta.inboxSeq
  writeMeta(meta)
  const entry = {
    id,
    ts: nowIso(),
    from: 'airi',
    category: String(args?.category ?? 'problem').slice(0, 40),
    message: message.slice(0, 4000),
    context: args?.context ? String(args.context).slice(0, 2000) : '',
    read: false,
  }
  appendLine(INBOX, entry)
  log(`report #${id} [${entry.category}] ${message.slice(0, 80)}`)
  return { result: { ok: true, id, note: '已送达工程师。他会看到并处理；你可以稍后用 read_engineer_messages 查看他的回复。' } }
}

// --- engineer -> AIRI -------------------------------------------------------
function handleRead(args) {
  ensureBus()
  const sinceId = Number(args?.sinceId ?? 0)
  const all = readLines(OUTBOX)
  const messages = all.filter(m => m.id > sinceId)
  const lastId = all.length ? all[all.length - 1].id : 0
  return { result: { messages, lastId, count: messages.length } }
}

function handleHealth() {
  ensureBus()
  const inbox = readLines(INBOX)
  const outbox = readLines(OUTBOX)
  return { result: { ok: true, version: VERSION, busDir: BUS_DIR, inboxTotal: inbox.length, inboxUnread: inbox.filter(m => !m.read).length, outboxTotal: outbox.length } }
}

const TOOLS = [
  {
    name: 'report_to_engineer',
    description: '把你自己遇到的问题、卡住的地方、或「我觉得可以这样完善自己/工具」的建议，直接发给负责维护你的工程师 Agent。他会看到并去修。category 可选 problem(问题)/suggestion(完善建议)/question(疑问)/status(近况)。context 可附带你当时的处境。遇到反复失败、缺工具、或想到能让自己变得更好的点子时，主动调它。',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '要说给工程师的话：问题/建议/疑问，尽量具体（在哪卡住、报错是什么、想要什么工具）。' },
        category: { type: 'string', description: 'problem / suggestion / question / status' },
        context: { type: 'string', description: '可选：当时的处境/上下文。' },
      },
      required: ['message'],
    },
  },
  {
    name: 'read_engineer_messages',
    description: '读取工程师发给你的回复/指导（他修好了什么、给你的建议）。sinceId 传上次读到的 lastId 只取新消息；不传或 0 取全部。',
    inputSchema: { type: 'object', properties: { sinceId: { type: 'number', description: '上次读到的 lastId，只取比它新的。' } } },
  },
  { name: 'engineer_health', description: '通讯通道健康与消息计数。', inputSchema: { type: 'object', properties: {} } },
]

function dispatchTool(name, args) {
  switch (name) {
    case 'report_to_engineer': return handleReport(args)
    case 'read_engineer_messages': return handleRead(args)
    case 'engineer_health': return handleHealth()
    default: return { isError: true, result: { error: `unknown tool: ${name}` } }
  }
}

// --- MCP stdio JSON-RPC transport (newline-delimited) -----------------------
const send = msg => process.stdout.write(`${JSON.stringify(msg)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const respondError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })
function handleMessage(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') { respond(id, { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'airi-engineer-comm', version: VERSION } }); return }
  if (method === 'notifications/initialized' || method === 'initialized') return
  if (method === 'ping') { respond(id, {}); return }
  if (method === 'tools/list') { respond(id, { tools: TOOLS }); return }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      const { result, isError } = dispatchTool(name, args)
      respond(id, { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!isError })
    } catch (e) { respond(id, { content: [{ type: 'text', text: JSON.stringify({ error: String(e?.message || e) }) }], isError: true }) }
    return
  }
  if (id !== undefined) respondError(id, -32601, `method not found: ${method}`)
}
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line) continue
    try { handleMessage(JSON.parse(line)) } catch (e) { log('parse error', String(e)) }
  }
})
process.stdin.on('end', () => process.exit(0))
ensureBus()
log(`ready v${VERSION} bus=${BUS_DIR}`)
