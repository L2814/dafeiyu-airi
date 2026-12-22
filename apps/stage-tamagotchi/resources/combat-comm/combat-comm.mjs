#!/usr/bin/env node
// combat-comm — real-time MCP communication bus for mine combat coordination.
//
// Three parties share this bus:
//   1. the combat PREDICTOR DeepSeek (stardew-predict.mjs) — only active in the mine,
//      reads monster state and posts predicted danger tiles via post_danger.
//   2. the PLAYING DeepSeek (stardew-play.mjs) — reads get_danger before combat and
//      avoids the danger tiles, achieving no-damage kills.
//   3. AIRI 本体 / the engineer — can inspect combat_health and the latest prediction.
//
// Transport: a tiny shared file (danger.json = latest snapshot) so all processes
// read/write without a network service. Zero deps. Mine-only by convention: the
// predictor only posts while the player is in a MineShaft; stale data expires.
import fs from 'node:fs'
import path from 'node:path'

const VERSION = '0.1.0'
const BUS_DIR = process.env.COMBAT_COMM_DIR || 'C:\\tmp\\combat-comm'
const DANGER = path.join(BUS_DIR, 'danger.json')   // latest predictor snapshot
const HISTORY = path.join(BUS_DIR, 'history.jsonl') // rolling log of predictions
const META = path.join(BUS_DIR, 'meta.json')
const STALE_MS = Number(process.env.COMBAT_STALE_MS || 8000) // danger older than this is ignored

const log = (...a) => process.stderr.write(`[combat-comm] ${a.join(' ')}\n`)

function ensureBus() {
  fs.mkdirSync(BUS_DIR, { recursive: true })
  if (!fs.existsSync(DANGER)) fs.writeFileSync(DANGER, JSON.stringify({ ts: 0, tiles: [], monsters: [], reasoning: '', floor: 0, active: false }))
  if (!fs.existsSync(HISTORY)) fs.writeFileSync(HISTORY, '')
  if (!fs.existsSync(META)) fs.writeFileSync(META, JSON.stringify({ seq: 0 }))
}
function readDanger() {
  try { return JSON.parse(fs.readFileSync(DANGER, 'utf8')) } catch { return { ts: 0, tiles: [], monsters: [], reasoning: '', floor: 0, active: false } }
}
function readMeta() { try { return JSON.parse(fs.readFileSync(META, 'utf8')) } catch { return { seq: 0 } } }
const nowIso = () => new Date().toISOString()

// --- predictor -> bus -------------------------------------------------------
function handlePostDanger(args) {
  ensureBus()
  const tiles = Array.isArray(args?.tiles) ? args.tiles.slice(0, 60).map(t => ({ x: Number(t?.x ?? t?.[0]), y: Number(t?.y ?? t?.[1]) })).filter(t => Number.isFinite(t.x) && Number.isFinite(t.y)) : []
  const meta = readMeta()
  const seq = ++meta.seq
  fs.writeFileSync(META, JSON.stringify(meta))
  const snap = {
    seq,
    ts: Date.now(),
    iso: nowIso(),
    active: args?.active !== false,           // predictor sets false when leaving the mine
    floor: Number(args?.floor ?? 0),
    player: args?.player ? { x: Number(args.player.x), y: Number(args.player.y) } : null,
    tiles,
    monsters: Array.isArray(args?.monsters) ? args.monsters.slice(0, 16) : [],
    reasoning: String(args?.reasoning ?? '').slice(0, 1500),
  }
  fs.writeFileSync(DANGER, JSON.stringify(snap))
  fs.appendFileSync(HISTORY, `${JSON.stringify(snap)}\n`)
  log(`danger #${seq} floor=${snap.floor} tiles=${tiles.length} active=${snap.active}`)
  return { result: { ok: true, seq, tiles: tiles.length, note: '危险格已发布。正在玩的 DeepSeek 调 get_danger 会读到。' } }
}

// --- playing worker <- bus --------------------------------------------------
function handleGetDanger() {
  ensureBus()
  const snap = readDanger()
  const age = Date.now() - (snap.ts || 0)
  const fresh = snap.active && age <= STALE_MS && (snap.tiles?.length || 0) > 0
  return {
    result: {
      ok: true,
      fresh,                       // only act on fresh, active predictions
      ageMs: age,
      seq: snap.seq || 0,
      floor: snap.floor || 0,
      player: snap.player || null,
      dangerTiles: fresh ? snap.tiles : [],
      monsters: snap.monsters || [],
      reasoning: snap.reasoning || '',
      note: fresh ? '⚠ 这些是怪物下一步可能踩到的危险格，别站上去；站到危险格之外、保持安全距离再打。' : '当前没有新鲜危险格预测（不在矿洞或预测过期）。',
    },
  }
}

function handleHealth() {
  ensureBus()
  const snap = readDanger()
  return { result: { ok: true, version: VERSION, busDir: BUS_DIR, seq: snap.seq || 0, active: !!snap.active, floor: snap.floor || 0, tiles: snap.tiles?.length || 0, ageMs: Date.now() - (snap.ts || 0), staleMs: STALE_MS } }
}

const TOOLS = [
  {
    name: 'post_danger',
    description: '【战斗预测 DeepSeek 专用】发布矿洞怪物危险格预测。tiles=怪物下一步可能踩到的格子[{x,y}]；monsters=怪物情报摘要；reasoning=你的判断依据；floor=矿洞层数；player=玩家位置；active=是否仍在矿洞(离开矿洞设 false)。只在矿洞里活动时调。',
    inputSchema: {
      type: 'object',
      properties: {
        tiles: { type: 'array', description: '危险格 [{x,y}]', items: { type: 'object' } },
        monsters: { type: 'array', description: '怪物情报摘要', items: { type: 'object' } },
        reasoning: { type: 'string', description: '预测依据' },
        floor: { type: 'number', description: '矿洞层数' },
        player: { type: 'object', description: '玩家位置 {x,y}' },
        active: { type: 'boolean', description: '是否仍在矿洞' },
      },
      required: ['tiles'],
    },
  },
  {
    name: 'get_danger',
    description: '【正在玩的 DeepSeek 专用】读取战斗预测 DeepSeek 发布的最新危险格。打架前先调它：fresh=true 时 dangerTiles 是怪物下一步可能踩到的格子，站到这些格子之外、保持安全距离再打，就能无伤。fresh=false 表示不在矿洞或预测过期。',
    inputSchema: { type: 'object', properties: {} },
  },
  { name: 'combat_health', description: '战斗通讯通道健康与最新预测状态。', inputSchema: { type: 'object', properties: {} } },
]

function dispatchTool(name, args) {
  switch (name) {
    case 'post_danger': return handlePostDanger(args)
    case 'get_danger': return handleGetDanger()
    case 'combat_health': return handleHealth()
    default: return { isError: true, result: { error: `unknown tool: ${name}` } }
  }
}

// --- MCP stdio JSON-RPC transport (newline-delimited) -----------------------
const send = msg => process.stdout.write(`${JSON.stringify(msg)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const respondError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })
function handleMessage(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') { respond(id, { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'airi-combat-comm', version: VERSION } }); return }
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
