#!/usr/bin/env node
/**
 * AIRI stardew-predict — the mine-combat PREDICTOR DeepSeek.
 *
 * Only active while the player is inside a mine (MineShaft / 骷髅洞穴). It reads the
 * mod's get_monsters intel (monster type / position / velocity / behavior + the mod's
 * deterministic danger-tile prediction), asks a FAST DeepSeek to reason about where each
 * monster will move next, and publishes the danger tiles to the combat-comm shared bus.
 * The PLAYING DeepSeek (stardew-play) reads get_danger before combat and avoids those
 * tiles → no-damage kills. Outside the mine it publishes active=false and does nothing.
 *
 * Zero deps. Game MCP: STARDEW_MCP_URL. Key: DEEPSEEK_API_KEY. Bus: COMBAT_COMM_DIR.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'

const log = (...a) => process.stderr.write(`[stardew-predict] ${a.join(' ')}\n`)
const API_BASE = process.env.DEEPSEEK_API_BASE || 'https://api.deepseek.com/v1'
const MODEL = process.env.STARDEW_PREDICT_MODEL || 'deepseek-flash'
const STARDEW_URL = process.env.STARDEW_MCP_URL || 'http://127.0.0.1:18080/mcp'
const INTERVAL_MS = Number(process.env.STARDEW_PREDICT_INTERVAL_MS || 2500)
const BUS_DIR = process.env.COMBAT_COMM_DIR || 'C:\\tmp\\combat-comm'
const DANGER = join(BUS_DIR, 'danger.json')
const HISTORY = join(BUS_DIR, 'history.jsonl')
const META = join(BUS_DIR, 'meta.json')
const CALL_TIMEOUT_MS = 30_000

function ensureBus() {
  mkdirSync(BUS_DIR, { recursive: true })
  if (!existsSync(DANGER)) writeFileSync(DANGER, JSON.stringify({ ts: 0, tiles: [], active: false }))
  if (!existsSync(HISTORY)) writeFileSync(HISTORY, '')
  if (!existsSync(META)) writeFileSync(META, JSON.stringify({ seq: 0 }))
}
function publish(snap) {
  ensureBus()
  let meta = { seq: 0 }
  try { meta = JSON.parse(readFileSync(META, 'utf8')) } catch {}
  snap.seq = ++meta.seq
  snap.ts = Date.now()
  snap.iso = new Date().toISOString()
  writeFileSync(META, JSON.stringify(meta))
  writeFileSync(DANGER, JSON.stringify(snap))
  appendFileSync(HISTORY, `${JSON.stringify(snap)}\n`)
}

// --- minimal Streamable-HTTP MCP client (same as stardew-play) ---
function createGameClient(url) {
  let seq = 0, sessionId = '', initialized = false
  async function post(body, expectResponse = true) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)
    // 超时 timer 必须在整个调用（含 SSE stream read）期间保持 armed：若在 fetch 的 finally 里
    // 提前 clearTimeout，随后 reader.read() 就没有超时，game 开了流却迟迟不发 response 会永久 hang。
    try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal })
    const sid = res.headers.get('mcp-session-id'); if (sid) sessionId = sid
    if (!expectResponse) { await res.text().catch(() => ''); return null }
    if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`game MCP ${res.status}: ${t.slice(0, 160)}`) }
    const ct = res.headers.get('content-type') || ''
    if (ct.includes('text/event-stream')) {
      const reader = res.body.getReader(); const decoder = new TextDecoder(); let buf = ''; const wantId = body.id
      while (true) {
        const { done, value } = await reader.read(); if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1)
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim(); if (!payload || payload === '[DONE]') continue
          let obj; try { obj = JSON.parse(payload) } catch { continue }
          if (obj.id === wantId) { await reader.cancel().catch(() => {}); if (obj.error) throw new Error(`game MCP error: ${obj.error.message}`); return obj.result }
        }
      }
      throw new Error('game MCP SSE ended without a response')
    }
    const obj = await res.json(); if (obj.error) throw new Error(`game MCP error: ${obj.error.message}`); return obj.result
    } finally { clearTimeout(timer) }
  }
  return {
    async init() { if (initialized) return; await post({ jsonrpc: '2.0', id: ++seq, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'airi-stardew-predict', version: '0.1.0' } } }); await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, false); initialized = true },
    async callTool(name, args) { const r = await post({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name, arguments: args ?? {} } }); const text = (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n'); return { text: text || JSON.stringify(r ?? {}), isError: !!r?.isError } },
    reset() { sessionId = ''; initialized = false },
  }
}

// --- fast DeepSeek prediction step ---
async function predict(monsterIntel, player, floor) {
  const key = process.env.DEEPSEEK_API_KEY
  if (!key) return null
  const prompt = `你是星露谷矿洞战斗预测员。下面是附近怪物情报（含 mod 按机制推算的危险格）。请判断每只怪接下来 1~2 秒最可能踩到哪些格子（玩家站上去会被接触伤害），输出 JSON：{"tiles":[{"x":整数,"y":整数}],"reasoning":"一句话依据"}。
规则：史莱姆蓄力跳向玩家(落点约玩家方向1~3格)；蝙蝠/飞怪直线扑向玩家；骷髅/僵尸走向玩家贴身；岩石蟹缩壳不动(只有身边1格危险)；远程怪(骷髅扔骨/鱿鱼/蛇/暗影萨满)站桩扔弹(弹道直线,躲开弹道)。把 mod 给的危險格和你判断的合并去重，最多 40 格。只输出 JSON。
玩家位置(${player.x},${player.y}) 第${floor}层。
怪物情报：
${monsterIntel}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25_000)
  let res
  try {
    // deepseek-flash 是重推理模型：默认把 max_tokens 全烧在 reasoning_content 上、content 恒空
    // （finish=length），predict 永远拿不到 JSON → 一直退回 mod 确定性。reasoning_effort:'none'
    // 关掉思考链，~1s 直出干净 JSON，flash 行为预测才真正叠加到 mod 危险格上。
    res = await fetch(`${API_BASE}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0.2, max_tokens: 900, reasoning_effort: 'none' }), signal: controller.signal })
  } finally { clearTimeout(timer) }
  if (!res.ok) return null
  const data = await res.json()
  const content = data.choices?.[0]?.message?.content ?? ''
  const m = content.match(/\{[\s\S]*\}/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch { return null }
}

function parseModTiles(intel) {
  const tiles = []
  for (const line of String(intel).split('\n')) {
    if (!line.includes('危险格')) continue
    for (const mm of line.matchAll(/\((\d+),(\d+)\)/g)) tiles.push({ x: Number(mm[1]), y: Number(mm[2]) })
  }
  return tiles
}
function parsePlayer(stateText) {
  const m = String(stateText).match(/你站在\s*\((\d+),(\d+)\)/) || String(stateText).match(/你在\s*\((\d+),(\d+)\)/)
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null
}
function parseFloor(stateText) {
  const m = String(stateText).match(/第\s*(\d+)\s*层/) || String(stateText).match(/UndergroundMine(\d+)/)
  return m ? Number(m[1]) : 0
}
const isMine = (t) => /地点：\s*(UndergroundMine|MineShaft|SkullCave|矿洞|骷髅洞穴)|矿洞第\s*\d+\s*层/.test(String(t))

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function main() {
  ensureBus()
  const game = createGameClient(STARDEW_URL)
  log(`ready model=${MODEL} interval=${INTERVAL_MS}ms bus=${BUS_DIR}`)
  let wasInMine = false
  while (true) {
    try {
      await game.init()
      const st = await game.callTool('get_state', {})
      const inMine = isMine(st.text) && !st.isError
      if (!inMine) {
        if (wasInMine) { publish({ active: false, tiles: [], monsters: [], reasoning: '离开矿洞', floor: 0, player: null }); log('left mine -> active=false') }
        wasInMine = false
        await sleep(INTERVAL_MS)
        continue
      }
      wasInMine = true
      const player = parsePlayer(st.text) || { x: 0, y: 0 }
      const floor = parseFloor(st.text)
      const intel = await game.callTool('get_monsters', {})
      const modTiles = parseModTiles(intel.text)
      let tiles = modTiles, reasoning = 'mod 确定性预测', monsters = []
      const ai = await predict(intel.text, player, floor).catch(() => null)
      if (ai && Array.isArray(ai.tiles)) {
        const seen = new Set(modTiles.map(t => `${t.x},${t.y}`))
        for (const t of ai.tiles) { const k = `${t.x},${t.y}`; if (!seen.has(k) && Number.isFinite(t.x) && Number.isFinite(t.y)) { seen.add(k); tiles.push({ x: t.x, y: t.y }) } }
        reasoning = ai.reasoning || reasoning
      }
      tiles = tiles.slice(0, 50)
      publish({ active: true, floor, player, tiles, monsters, reasoning })
      log(`mine floor=${floor} tiles=${tiles.length} (${modTiles.length} mod + ${tiles.length - modTiles.length} ai)`)
    } catch (e) {
      log('tick error', String(e?.message || e).slice(0, 120))
      game.reset()
    }
    await sleep(INTERVAL_MS)
  }
}

// --- MCP stdio transport so AIRI's McpManager spawns + keeps this predictor alive ---
// (the prediction loop runs alongside; this server exposes a status tool for inspection)
const send = msg => process.stdout.write(`${JSON.stringify(msg)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
function handleMessage(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') { respond(id, { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'airi-stardew-predict', version: '0.1.0' } }); return }
  if (method === 'notifications/initialized' || method === 'initialized') return
  if (method === 'ping') { respond(id, {}); return }
  if (method === 'tools/list') { respond(id, { tools: [{ name: 'predict_status', description: '矿洞战斗预测员状态：是否在矿洞、最新危险格、层数。', inputSchema: { type: 'object', properties: {} } }] }); return }
  if (method === 'tools/call') {
    let snap = { active: false, tiles: [] }
    try { snap = JSON.parse(readFileSync(DANGER, 'utf8')) } catch {}
    respond(id, { content: [{ type: 'text', text: JSON.stringify({ ok: true, active: !!snap.active, floor: snap.floor || 0, tiles: snap.tiles?.length || 0, ageMs: Date.now() - (snap.ts || 0), reasoning: snap.reasoning || '' }) }], isError: false })
    return
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
}
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim(); buffer = buffer.slice(idx + 1)
    if (!line) continue
    try { handleMessage(JSON.parse(line)) } catch (e) { log('parse error', String(e)) }
  }
})
process.stdin.on('end', () => process.exit(0))
main()
