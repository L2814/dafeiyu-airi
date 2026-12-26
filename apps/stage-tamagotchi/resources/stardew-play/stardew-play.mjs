#!/usr/bin/env node
/**
 * AIRI stardew-play — a continuous, low-latency Stardew Valley play loop.
 *
 * Speaks MCP over stdio (newline-delimited JSON-RPC 2.0, zero dependencies) so
 * AIRI's McpManager spawns it like helper-agent. Tools: play / stop / status / health.
 *
 * `play` starts a sustained session that drives the game through the BlindWhaleFarmer
 * mod's own MCP server (Streamable HTTP at STARDEW_MCP_URL). Unlike a chat turn — which
 * re-sends the whole growing conversation to a reasoning model and takes minutes — this
 * loop keeps a COMPACT rolling context and asks a FAST model (deepseek-flash) for the next
 * batch of actions, executes them back-to-back, and feeds the result straight back. That
 * is what makes her chain operations near-seamlessly instead of "move once then stop".
 *
 * Key via env DEEPSEEK_API_KEY. Model: deepseek-flash. Game MCP: STARDEW_MCP_URL.
 */

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, unlinkSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendRotatingJsonl } from '../game-core/log-rotate.mjs'
import { buildSeasonalGuideCard, buildTurnGuideHint } from './strategy-guide.mjs'
import { computeBlueprintDiff, formatBlueprintDiffBlock, loadBlueprint, parseLayoutBlockGrid } from './farm-blueprint-engine.mjs'
import { compactInTurnMessages, createSashMemory, sanitizeToolSequence } from '../game-core/sash-memory.mjs'
import { createLoopBreaker } from './loop-breaker.mjs'
import { createDayDirector, createGoalLedger } from './day-director.mjs'
import { appendDayReport, createDayStats, runDirectorStep } from './director-runner.mjs'
import { formatEconomyBoard } from './economy-calc.mjs'
import { appendReconcileRecord, captureStateSnapshot, formatReconcileBanner, inferExpectation, reconcileAction } from './action-ledger.mjs'
import { FSM_STATUS, FSM_TOOLS, FSM_TOOL_NAMES, evaluateFsmCandidates, parseMailboxCoords, parseStardewState, runFsmSkill } from './fsm-skills.mjs'
import { ensureSaveScope, parseSaveId } from './save-scope.mjs'
import { formatUnlockBanner, parseAnchorsJson, parseUnlocksJson } from './unlock-tree.mjs'

// Persist play intent so a respawned worker (McpManager auto-restart after an unexpected
// exit) resumes playing seamlessly instead of sitting idle waiting for a relaunch.
const INTENT_FILE = process.env.STARDEW_PLAY_INTENT_FILE || join(tmpdir(), 'airi-stardew-play-intent.json')
function writeIntent(playing) {
  try { writeFileSync(INTENT_FILE, JSON.stringify({ playing, at: Date.now() })) } catch {}
}
function readIntent() {
  try { return JSON.parse(readFileSync(INTENT_FILE, 'utf8')).playing === true } catch { return false }
}

// Direct line to the engineer Agent (shared file bus with the engineer-comm MCP server).
// While playing, she can report a problem / suggestion straight to the engineer instead
// of only leaving it in the transcript for a monitoring round to notice.
const ENGINEER_COMM_DIR = process.env.ENGINEER_COMM_DIR || 'C:\\tmp\\engineer-comm'

// Shared information board: the game's get_board tool aggregates calendar/festivals/birthdays/
// community-center gaps/building-material gaps. The worker refreshes it each game-day and writes
// it here so AIRI's main body (desktop companion) and the mounted DeepSeek executor read the SAME
// board instead of each guessing from memory. AIRI main body reads this file / calls get_board.
const BOARD_DIR = process.env.STARDEW_BOARD_DIR || 'C:\\tmp\\stardew-board'
const BOARD_FILE = join(BOARD_DIR, 'board.md')
// Persisted once she crafts/places a scarecrow, so the crop-protection nudge stops for good
// (survives worker relaunches — crows eat unprotected crops every day until one is placed).
const SCARECROW_FLAG = join(BOARD_DIR, 'scarecrow-placed.flag')
// Persistent flag: cows are ready to milk but there is no milk pail, so the animal-product
// line (milk/cheese → CC Pantry animal/artisan bundles → greenhouse → ancient-fruit wine
// empire) is blocked. The planner reads this and makes "get a milk pail" a top objective
// instead of planning "milk the cows" against an empty inventory. Cleared once a pail is
// bought/taken or milking actually succeeds.
const MILK_PAIL_FLAG = join(BOARD_DIR, 'milk-pail-needed.flag')
const HAY_FLAG = join(BOARD_DIR, 'hay-needed.flag')
function writeSharedBoard(text) {
  try {
    mkdirSync(BOARD_DIR, { recursive: true })
    writeFileSync(BOARD_FILE, `# 星露谷共享信息板（AIRI 本体 + 挂载 DeepSeek 共用）\n更新：${new Date().toISOString()}\n\n${text}\n`)
  } catch { /* best effort */ }
}
// Cross-day plan ledger: the planner used to plan each day with no memory of what it
// planned before, so a stuck goal (e.g. "build silo" blocked on 1 clay) got repeated
// verbatim for days with no escalation. Persist one entry per game day and feed the
// last few back, so the brain can see what it already promised and chase the blocker.
const LEDGER_FILE = join(BOARD_DIR, 'plan-ledger.jsonl')
function readPlanLedger() {
  try {
    if (!existsSync(LEDGER_FILE)) return []
    return readFileSync(LEDGER_FILE, 'utf8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { return [] }
}
function appendPlanLedger(entry) {
  try {
    mkdirSync(BOARD_DIR, { recursive: true })
    const filtered = readPlanLedger().filter(e => e.day !== entry.day)
    filtered.push(entry)
    writeFileSync(LEDGER_FILE, filtered.slice(-14).map(e => JSON.stringify(e)).join('\n') + '\n')
  } catch { /* best effort */ }
}
function ledgerReviewText(today) {
  const past = readPlanLedger().filter(e => e.day && e.day !== today).slice(-3)
  if (!past.length) return ''
  return past.map(e => `${e.day}：主线「${e.focus || ''}」；目标：${(e.objectives || []).join('；')}`).join('\n')
}
function stateSnapshot(stateText) {
  const text = String(stateText || '')
  const lines = text.split(/\r?\n/)
  const dateLine = lines.find(line => /时间[：:]\s*第\s*\d+\s*年(?:春|夏|秋|冬)\s*\d+\s*日/.test(line))
  const identityLine = lines.find(line => /(?:存档|存档名|农场名|农场)[：:]?/.test(line) && /Whale|\w+_\d{6,}/i.test(line))
  const basicAt = text.search(/(?:##?\s*)?(?:基本状态|当前状态|实时状态)/)
  const liveText = basicAt >= 0 ? text.slice(basicAt) : text
  const parsed = parseStardewState(liveText)
  if (!dateLine || !parsed.day || !/金钱[：:]\s*\d+\s*g/i.test(liveText))
    throw new Error('get_state 缺少可验证的实时日期/金币字段；未修改任何缓存')
  return {
    day: parsed.day,
    identity: identityLine?.trim() || '',
    summary: ['# 星露谷当前状态（reset_context 实时快照）', identityLine || '存档身份：游戏状态未提供', dateLine.trim(), `地点：${parsed.location || '未知'}；金钱：${parsed.gold}g；体力：${parsed.energy}/${parsed.energyMax}；背包空位：${parsed.freeSlots}`].join('\n') + '\n',
  }
}

function archiveAndClear(file) {
  if (!existsSync(file)) return { file, cleared: false }
  const archive = `${file}.reset-${Date.now()}`
  renameSync(file, archive)
  return { file, cleared: true, archive }
}

async function handleResetContext() {
  const running = [...sessions.values()].filter(s => s.state === 'running')
  if (running.length) return { result: { ok: false, error: 'PLAY_SESSION_ACTIVE', activeSessions: running.map(s => s.id), message: '先 stop 游玩会话，再 reset_context。' }, isError: true }
  const game = createGameClient(STARDEW_URL)
  try {
    await game.init()
    const state = await game.callTool('get_state', {})
    if (state.isError) throw new Error(`get_state 失败：${state.text.slice(0, 240)}`)
    const fresh = stateSnapshot(state.text)
    mkdirSync(BOARD_DIR, { recursive: true })
    const boardTmp = `${BOARD_FILE}.tmp-${process.pid}`
    writeFileSync(boardTmp, fresh.summary, 'utf8')
    renameSync(boardTmp, BOARD_FILE)
    const cleared = [
      archiveAndClear(join(BOARD_DIR, 'layout-gate.json')),
      archiveAndClear(LEDGER_FILE),
      archiveAndClear(join(BOARD_DIR, 'sash-memory.json')),
      archiveAndClear(MILK_PAIL_FLAG),
      archiveAndClear(SCARECROW_FLAG),
    ]
    for (const file of ['layout-gate.json', 'plan-ledger.jsonl', 'sash-memory.json']) writeFileSync(join(BOARD_DIR, file), '', 'utf8')
    // mod 里的长期笔记按存档存在游戏目录，reset_context 以前只清 board 不动它 → 新会话仍读到旧笔记
    let notesCleared
    try {
      const clearedNotes = await game.callTool('update_notes', { notes: '' })
      notesCleared = clearedNotes?.isError ? { ok: false, error: String(clearedNotes.text || '').slice(0, 160) } : { ok: true }
    } catch (e) {
      notesCleared = { ok: false, error: String(e?.message || e) }
    }
    for (const s of sessions.values()) { s.board = ''; s.plan = ''; s.sash = null }
    writeIntent(false)
    return { result: { ok: true, day: fresh.day, identity: fresh.identity, board: BOARD_FILE, cleared, notesCleared, authoritativeSource: 'live get_state basic fields', note: 'farm-blueprint.md / engineer-tasks.md / Steam saves untouched' } }
  }
  catch (e) { return { result: { ok: false, error: String(e?.message || e) }, isError: true } }
}

function reportToEngineer(args) {
  const message = String(args?.message ?? '').trim()
  if (!message) return { text: JSON.stringify({ ok: false, error: 'message 不能为空' }), isError: true }
  const cat = String(args?.category ?? 'problem').slice(0, 40)
  if (cat === 'suggestion' && /问卷/.test(message)) {
    return { text: JSON.stringify({ ok: true, skipped: true, note: '该问卷此前已收悉，无需重复提交；请专注推进游戏与施工，只有遇到实际报错/卡点时再报。' }), isError: false }
  }
  try {
    mkdirSync(ENGINEER_COMM_DIR, { recursive: true })
    const inbox = join(ENGINEER_COMM_DIR, 'inbox.jsonl')
    const metaFile = join(ENGINEER_COMM_DIR, 'meta.json')
    if (!existsSync(inbox)) writeFileSync(inbox, '')
    let meta = { inboxSeq: 0, outboxSeq: 0 }
    try { meta = JSON.parse(readFileSync(metaFile, 'utf8')) } catch {}
    const id = ++meta.inboxSeq
    writeFileSync(metaFile, JSON.stringify(meta))
    const entry = { id, ts: new Date().toISOString(), from: 'airi', category: String(args?.category ?? 'problem').slice(0, 40), message: message.slice(0, 4000), context: args?.context ? String(args.context).slice(0, 2000) : '', read: false }
    appendFileSync(inbox, `${JSON.stringify(entry)}\n`)
    log(`report to engineer #${id} [${entry.category}] ${message.slice(0, 80)}`)
    return { text: JSON.stringify({ ok: true, id, note: '已送达工程师，他会看到并处理。' }), isError: false }
  } catch (e) { return { text: JSON.stringify({ ok: false, error: String(e?.message || e) }), isError: true } }
}

// Mistake log: every failed tool action is recorded so the engineer can review each of her
// mistakes and optimize (user request: "每个失误行为你都要记录"). Repeated failure of the same
// tool is also auto-reported to the engineer via the comm bus so he notices without waiting.
const MISTAKES_DIR = process.env.STARDEW_MISTAKES_DIR || 'C:\\tmp\\stardew-mistakes'
function recordMistake(tool, args, error, turn, autoReport) {
  try {
    mkdirSync(MISTAKES_DIR, { recursive: true })
    const entry = { ts: new Date().toISOString(), tool, args: JSON.stringify(args ?? {}).slice(0, 300), error: String(error || '').slice(0, 400), turn, reported: !!autoReport }
    appendRotatingJsonl(join(MISTAKES_DIR, 'mistakes.jsonl'), JSON.stringify(entry))
    if (autoReport) {
      reportToEngineer({ category: 'mistake', message: `我玩游戏时 ${tool} 反复失败：${String(error || '').slice(0, 200)}。请帮我看看是工具问题还是我用法不对。`, context: `tool=${tool} args=${JSON.stringify(args ?? {}).slice(0, 160)} turn=${turn}` })
    }
  } catch {}
}
// Combat performance log (user request: "改进她的战斗能力，数据"). Every explore_mine/fight run is
// recorded with its outcome so the engineer can measure whether combat is improving over time
// (weapon upgrades, healing food, deeper floors, less HP lost) instead of guessing.
const COMBAT_DIR = process.env.STARDEW_COMBAT_DIR || 'C:\\tmp\\stardew-mistakes'
function recordCombat(tool, args, result, turn) {
  try {
    const text = String(result || '')
    // 跳过 busy 拒绝/断连/调用失败这类没有真实战斗数据的调用——旧 busy-loop 会灌一堆 FAIL 空条目污染战斗统计。
    if (/上一个动作（/.test(text) || /MCP 客户端断开/.test(text) || /调用失败/.test(text)) return
    const num = (re) => { const m = text.match(re); return m ? Number(m[1]) : null }
    const entry = {
      ts: new Date().toISOString(), tool, turn,
      levels: args?.levels ?? null,
      kills: num(/打倒\s*(\d+)\s*只/),
      kites: num(/拉扯\s*(\d+)\s*次/),
      damageTaken: num(/受伤\s*(\d+)\s*点/),
      hp: num(/生命\s*(\d+)\s*\/\s*(\d+)/), hpMax: num(/生命\s*\d+\s*\/\s*(\d+)/),
      energy: num(/体力\s*(\d+)/),
      ate: num(/吃了\s*(\d+)\s*次/),
      floor: num(/下到第\s*(\d+)\s*层/),
      stop: (text.match(/停下原因：([^🌿\n]+)/) || [])[1]?.trim() || null,
      ok: !/失败/.test(text),
      raw: text.slice(0, 260),
    }
    mkdirSync(COMBAT_DIR, { recursive: true })
    appendRotatingJsonl(join(COMBAT_DIR, 'combat-log.jsonl'), JSON.stringify(entry))
  } catch {}
}
// Combat prediction bus: the mine-combat predictor DeepSeek (stardew-predict) publishes
// predicted danger tiles to a shared file. While in the mine, read the fresh prediction and
// feed it to the playing model so it avoids the tiles the monsters are about to step on.
const COMBAT_COMM_DIR = process.env.COMBAT_COMM_DIR || 'C:\\tmp\\combat-comm'
function readCombatDanger() {
  try {
    const snap = JSON.parse(readFileSync(join(COMBAT_COMM_DIR, 'danger.json'), 'utf8'))
    const age = Date.now() - (snap.ts || 0)
    if (snap.active && age <= 8000 && Array.isArray(snap.tiles) && snap.tiles.length) {
      return { fresh: true, floor: snap.floor || 0, tiles: snap.tiles, reasoning: snap.reasoning || '' }
    }
  } catch {}
  return { fresh: false, tiles: [] }
}
const inMineText = (t) => /地点：\s*(UndergroundMine|MineShaft|SkullCave|矿洞|骷髅洞穴)|矿洞第\s*\d+\s*层/.test(String(t))
const REPORT_TOOL = {
  type: 'function',
  function: {
    name: 'report_to_engineer',
    description: '把你玩游戏时遇到的问题、卡住的地方、缺的工具，或「我觉得可以这样完善自己/工具」的建议，直接发给负责维护你的工程师 Agent。他会看到并去修。反复失败、缺工具、或想到能让自己更好的点子时主动调它，别憋着。',
    parameters: { type: 'object', properties: { message: { type: 'string', description: '说给工程师的话，尽量具体（在哪卡住、报错是什么、想要什么工具）。' }, category: { type: 'string', description: 'problem / suggestion / question / status' }, context: { type: 'string', description: '可选：当时的处境。' } }, required: ['message'] },
  },
}

const VERSION = '0.1.0'
// Fill missing stardew-play env defaults from stage-tamagotchi/mcp.json when launched by a parent
// (such as oc-brain) that only sets a subset of keys.
try {
  const mcpPath = join(process.env.APPDATA || 'C:\\Users\\PC\\AppData\\Roaming', '@proj-airi', 'stage-tamagotchi', 'mcp.json')
  if (existsSync(mcpPath)) {
    const cfgEnv = JSON.parse(readFileSync(mcpPath, 'utf8').replace(/^\uFEFF/, ''))?.mcpServers?.['stardew-play']?.env || {}
    const isLocalProxy = /^https?:\/\/(?:127\.0\.0\.1|localhost)\b/i.test(String(cfgEnv.DEEPSEEK_API_BASE || ''))
    for (const [k, v] of Object.entries(cfgEnv)) {
      if (v == null) continue
      const overrideForLocalProxy = isLocalProxy && (k === 'DEEPSEEK_API_KEY' || k === 'QWEN4_API_KEY' || k === 'DEEPSEEK_API_BASE' || k === 'PLANNER_BASE_URL')
      if (overrideForLocalProxy || !process.env[k]) process.env[k] = String(v)
    }
  }
} catch {}
const API_BASE = process.env.DEEPSEEK_API_BASE || 'https://api.deepseek.com/v1'
const MODEL = process.env.STARDEW_PLAY_MODEL || 'deepseek-flash'
// wb2api/WorkBuddy 反代执行层适配：丢 system 角色 → SYSTEM 折进首条 user；重推理模型烧 reasoning
// → 关思考链（reasoning_effort:'none'）直出动作，快且省。官方 deepseek-flash 路径不受影响。
const FOLD_SYSTEM = process.env.STARDEW_FOLD_SYSTEM === '1'
const DISABLE_THINKING = process.env.STARDEW_THINKING !== '1'
const DIRECTOR_MODE = process.env.STARDEW_DIRECTOR_MODE === '1'
const FSM_MODE = DIRECTOR_MODE || process.env.STARDEW_FSM_MODE !== '0'
const STARDEW_URL = process.env.STARDEW_MCP_URL || 'http://127.0.0.1:18080/mcp'
const MAX_TURNS = Number(process.env.STARDEW_PLAY_MAX_TURNS || 60)
const MAX_MINUTES = Number(process.env.STARDEW_PLAY_MAX_MINUTES || 30)
const MAX_STEPS_PER_TURN = Number(process.env.STARDEW_PLAY_MAX_STEPS || 12)
const TURN_GAP_MS = Number(process.env.STARDEW_PLAY_TURN_GAP_MS || 400)
const HISTORY_KEEP = Number(process.env.STARDEW_PLAY_HISTORY_KEEP || 8)
const CALL_TIMEOUT_MS = Number(process.env.STARDEW_PLAY_CALL_TIMEOUT_MS || 300_000)
// Seamless play: when a session ends naturally (turn/time budget), auto-start the next
// one so she keeps playing without waiting for an external relaunch. Bounded by a
// cumulative hours cap; never renews after an explicit stop or an error.
const AUTO_RENEW = process.env.STARDEW_PLAY_AUTO_RENEW !== 'false'
const MAX_HOURS = Number(process.env.STARDEW_PLAY_MAX_HOURS || 6)
// When the game drops (crash/restart), wait this long for it to come back before giving
// up, so she auto-resumes after a crash instead of stopping until a manual relaunch.
const RECONNECT_WAIT_MS = Number(process.env.STARDEW_PLAY_RECONNECT_WAIT_MS || 15 * 60_000)
let cumulativePlayMs = 0

// Core daily-play tools offered to the model (schemas fetched from the game, prose trimmed).
const CORE_TOOLS = new Set([
  'get_state', 'get_guide', 'move_to', 'travel_to', 'interact', 'use_tool',
  'till_area', 'plant_seeds', 'water_crops', 'harvest_crops', 'harvest_dead', 'forage', 'ship_items', 'ship_haul',
  'fish', 'care_animals', 'explore_mine', 'fight', 'get_monsters', 'cook', 'sleep', 'eat',
  'buy', 'sell', 'open_shop', 'place_item', 'store_items', 'auto_store', 'take_items', 'clear_area',
  'give_gift', 'donate_bundles', 'quest_board', 'crack_geodes', 'check_crab_pots', 'bait_crab_pots', 'collect_machine_products',
  // Interface handling — menus/dialogues/events block movement until resolved.
  'close_menu', 'dialogue', 'menu_click', 'skip_event', 'choose_profession',
  'set_name', 'festival', 'leave_festival', 'cancel_action', 'load_save',
  // Farm development & design — build the super farm/ranch, not just daily chores.
  'build', 'build_check', 'buy_animal', 'craft', 'smelt', 'upgrade_house', 'upgrade_tool', 'donate_museum',
  'bundle_info', 'gift_info', 'use_bomb', 'wait', 'trash_item', 'protect_trees', 'apply_tappers', 'get_tree_map',
  // Planning, scouting & inventory housekeeping.
  'update_notes', 'tidy_backpack', 'list_chests', 'get_board', 'scavenge_map', 'daily_brief', 'mine_prep',
  'material_check', 'material_prep', 'clay_hunt', 'smelt_and_craft_sprinklers', 'machine_organize',
  // Infrastructure fast-travel — minecarts (Boiler Room unlock) + desert bus already via travel_to/explore_mine.
  'ride_minecart', 'minecart_info', 'shop_hours', 'item_index', 'precheck', 'build_plot', 'daily_settle', 'tool_status', 'restore_tools', 'move_machine', 'smelt_all', 'auto_load_machines', 'rearrange_machines', 'craft_sprinklers', 'pave_path', 'forage_and_donate', 'queue_add', 'queue_status', 'queue_clear', 'queue_pause',
  // Farm design — the planner prompt tells her to "看 get_farm_layout / 按 plan_sprinkler_grid 的网格摆",
  // but these were never in the whitelist, so she invented coordinates and hand-placed sprinklers badly.
  'get_farm_layout', 'place_sprinklers', 'plan_sprinkler_grid', 'recycle_sprinklers',
  // Whole-farm master planning & zoning build-out (owner m44410): read the whole farm, then clear / pave / build zones.
  'farm_master_plan', 'clear_zone', 'clear_zone_preview', 'clear_farm', 'prepare_field', 'pave_rect',
])

// Minimal read/emergency tools retained alongside closed-loop FSMs in FSM Dispatcher mode.
const DISPATCHER_READ_TOOLS = new Set([
  'get_state', 'get_board', 'get_farm_layout', 'farm_master_plan', 'farm_anchors', 'farm_unlocks', 'plan_sprinkler_grid',
  'item_index', 'shop_hours', 'tool_status', 'bundle_info', 'gift_info', 'minecart_info',
  'get_guide', 'update_notes', 'close_menu', 'dialogue', 'skip_event', 'choose_profession',
])

function log(...args) { process.stderr.write(`[stardew-play] ${args.join(' ')}\n`) }
const nowIso = () => new Date().toISOString()

// ---------------------------------------------------------------------------
// Minimal Streamable-HTTP MCP client for the game mod's server.
// ---------------------------------------------------------------------------
function createGameClient(url) {
  let seq = 0
  let sessionId = ''
  let initialized = false

  async function post(body, expectResponse = true) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)
    // The abort timer must stay armed for the WHOLE call, including the SSE stream read
    // below. Clearing it right after fetch() resolves left reader.read() with no timeout:
    // if the game opened an SSE stream but never sent the response (a long action that
    // hung mid-stream), the worker blocked forever on reader.read() — the stall we saw.
    // Keeping the timer armed lets controller.abort() interrupt a hung stream read.
    try {
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal })
      const sid = res.headers.get('mcp-session-id')
      if (sid) sessionId = sid
      if (!expectResponse) { await res.text().catch(() => ''); return null }
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`game MCP ${res.status}: ${text.slice(0, 200)}`)
      }
      const ct = res.headers.get('content-type') || ''
      if (ct.includes('text/event-stream')) {
        // Read SSE until the JSON-RPC response carrying our id arrives.
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        const wantId = body.id
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim()
            buf = buf.slice(idx + 1)
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (!payload || payload === '[DONE]') continue
            let obj
            try { obj = JSON.parse(payload) } catch { continue }
            if (obj.id === wantId) {
              await reader.cancel().catch(() => {})
              if (obj.error) throw new Error(`game MCP error: ${obj.error.message}`)
              return obj.result
            }
          }
        }
        throw new Error('game MCP SSE ended without a response')
      }
      const obj = await res.json()
      if (obj.error) throw new Error(`game MCP error: ${obj.error.message}`)
      return obj.result
    }
    finally { clearTimeout(timer) }
  }

  return {
    async init() {
      if (initialized) return
      await post({ jsonrpc: '2.0', id: ++seq, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'airi-stardew-play', version: VERSION } } })
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, false)
      initialized = true
    },
    async listTools() {
      const r = await post({ jsonrpc: '2.0', id: ++seq, method: 'tools/list', params: {} })
      return r?.tools ?? []
    },
    async callTool(name, args) {
      const r = await post({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name, arguments: args ?? {} } })
      const text = (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
      return { text: text || JSON.stringify(r ?? {}), isError: !!r?.isError }
    },
    get sessionId() { return sessionId },
    // Drop the current MCP session so the next init() handshakes fresh — needed after
    // the game crashes/restarts and the old session id is no longer valid.
    reset() { sessionId = ''; initialized = false },
  }
}

// ---------------------------------------------------------------------------
// DeepSeek chat completion (one step), fast model.
// ---------------------------------------------------------------------------
async function chatStep(messages, tools) {
  const key = process.env.DEEPSEEK_API_KEY
  if (!key) throw new Error('DEEPSEEK_API_KEY is not set')
  const body = { model: MODEL, messages, temperature: 0.4, max_tokens: 1400 }
  // Disable chain-of-thought unless explicitly enabled: hybrid reasoning models (e.g. hy4flash-free)
  // burn the entire completion budget in reasoning_content and emit zero tool_calls when left default.
  if (DISABLE_THINKING) body.reasoning_effort = 'none'
  if (tools && tools.length) { body.tools = tools; body.tool_choice = 'auto' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90_000)
  // 超时 timer 必须罩住整个调用（含 res.json() 读 body）：若在 fetch 的 finally 里提前清掉，
  // 上游回了 headers 却迟迟不发 body 时 res.json() 会永久 hang，worker 就此卡死。
  try {
    const res = await fetch(`${API_BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`DeepSeek ${res.status}: ${text.slice(0, 300)}`)
    }
    const data = await res.json()
    const choice = data.choices?.[0] ?? {}
    return { message: choice.message ?? {}, finishReason: choice.finish_reason ?? '', usage: data.usage ?? {} }
  }
  finally { clearTimeout(timer) }
}

// ---- Strategic planner: AIRI's stronger "brain" model ----
// The fast executor (deepseek-flash) is shallow at long-term planning, so a stronger
// model (qwen4-max-preview — AIRI's main brain) reviews the farm each game-day and
// produces a prioritized plan the executor follows. This turns reactive drifting
// (no forage, no farm development, no CC progress) into purposeful, progressing play.
const PLANNER_BASE = process.env.PLANNER_BASE_URL || ''
const PLANNER_MODEL = process.env.PLANNER_MODEL || ''
const PLANNER_ENABLED = !!(process.env.QWEN4_API_KEY && PLANNER_BASE && PLANNER_MODEL)

async function callBrain(prompt) {
  const key = process.env.QWEN4_API_KEY
  // Disable chain-of-thought unless explicitly enabled: hybrid reasoning models (hy4flash-free)
  // burn max_tokens in reasoning_content and return empty content when reasoning_effort is omitted.
  const body = { model: PLANNER_MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: 2000, enable_thinking: false }
  if (process.env.STARDEW_PLANNER_THINKING !== '1') body.reasoning_effort = 'none'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000)
  // 同 chatStep：timer 罩住 fetch + res.json()，防上游回 headers 后 body 卡住永久 hang。
  try {
    const res = await fetch(`${PLANNER_BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`brain ${res.status}: ${t.slice(0, 200)}`) }
    const data = await res.json()
    return (data.choices?.[0]?.message?.content || '').trim()
  }
  finally { clearTimeout(timer) }
}

function parseDay(stateText) {
  const t = String(stateText || '')
  const m = t.match(/时间[：:]\s*第\s*(\d+)\s*年\s*(春|夏|秋|冬)\s*(\d+)\s*日/)
    || t.match(/第\s*(\d+)\s*年\s*(春|夏|秋|冬)\s*(\d+)\s*日/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : ''
}

function parseClockHour(stateText) {
  const t = String(stateText || '')
  const m = t.match(/时间[：:]\s*第\s*\d+\s*年\s*(?:春|夏|秋|冬)\s*\d+\s*日\s+(\d{1,2}):(\d{2})/)
    || t.match(/第\s*\d+\s*年\s*\S+\s*\d+\s*日\s+(\d{1,2}):(\d{2})/)
  return m ? Number(m[1]) : 0
}

async function planWithBrain(game, s, stateText) {
  if (!PLANNER_ENABLED) return ''
  let board = s.board || ''
  if (!board) { try { const b = await game.callTool('get_board', {}); board = (b.text || ''); if (board && !b.isError) { writeSharedBoard(board); s.board = board } } catch { /* ignore */ } }
  if (!board) { try { const b = await game.callTool('bundle_info', { all: true }); board = '【社区中心收集包进度】\n' + (b.text || '').slice(0, 1500) } catch { /* ignore */ } }
  // 农场布置体检：洒水器到底浇到多少作物/还要手浇多少/该放哪/哪些机器被围死——改建规划的依据。
  let layout = ''
  try { const l = await game.callTool('get_farm_layout', {}); if (l.text && !l.isError) layout = l.text } catch { /* ignore */ }
  // 洒水器网格规划：本地数学算零重叠最优网格 + 诊断现有重叠浪费——空间规划的依据（治洒水器生效区域重叠）。
  let grid = ''
  try { const g = await game.callTool('plan_sprinkler_grid', { tier: 'quality' }); if (g.text && !g.isError) grid = g.text } catch { /* ignore */ }
  const bpBlock = await refreshBlueprintDiffBlock(game, stateText)
  // 工程师改造任务板（主人/AIRI 本体下的分区改造硬任务）——规划者必须把它排进每天的 objectives，不能只搞生产不管布局。
  let engineerTasks = ''
  try { const tf = join(BOARD_DIR, 'engineer-tasks.md'); if (existsSync(tf)) engineerTasks = readFileSync(tf, 'utf8').trim() } catch { /* ignore */ }
  // Animal-product bottleneck: cows ready to milk but no pail → planner must prioritize getting one.
  const milkPailNeeded = existsSync(MILK_PAIL_FLAG)
  const milkPailHint = milkPailNeeded
    ? '\n\n【★动物产品卡点——牛能收奶却没挤奶桶，今天必须优先解决】care_animals 反复报「可以收奶，需要挤奶桶」但你没有桶，牛奶/奶酪产不出，社区中心茶水间动物包+工匠包永远补不上、温室解锁不了、远古水果酒帝国卡死。今天 objectives 必须把「搞到挤奶桶」列为高优先：先 list_chests 找挤奶桶(可能早买了存箱里)→take_items 取到背包；箱里没有就 travel_to AnimalShop(Marnie 牧场,Forest)→open_shop→buy 挤奶桶(1000g,钱够)。有了桶 care_animals 才能收奶→牛奶 ship_items 卖或放奶酪机做奶酪→交 CC 动物包/工匠包。别再规划「挤奶剪毛」却对着空背包——先把桶搞到。同理剪羊毛要剪刀。'
    : ''
  const recent = (s.events || []).filter(e => e.kind === 'action').slice(-25).map(e => e.text).join('、')
  const today = parseDay(stateText)
  const review = ledgerReviewText(today)
  const prompt = `你是大肥鱼小姐的「大脑」，负责战略规划。她在玩星露谷物语，由一个快速但较浅的执行模型按你的计划行动。审视现状，产出今天（这个游戏日）的优先级行动计划，让她真正进步——而不是每天重复收菜钓鱼挖矿毫无长进、农场荒废、社区中心不推进。

【当前游戏状态】
${(stateText || '').slice(0, 3500)}

【共享信息板：日历/季节/近期节日/近期生日/社区中心缺口/建筑物料缺口】（AIRI 本体和你共用这块板，规划必须参考它）
${(board || '（未知）').slice(0, 2600)}

${buildSeasonalGuideCard(parseStardewState(stateText))}

【农场布置体检 get_farm_layout——洒水器覆盖/手浇缺口/建议洒水器位/被围死的机器】（这是你下令改建的依据，必须看）
${(layout || '（这次没读到，规划里仍要按布置准则自查：洒水器要浇到作物、机器别围死）').slice(0, 4200)}

【洒水器网格规划 plan_sprinkler_grid——零重叠最优网格 + 现有重叠诊断】（空间规划的依据，治洒水器生效区域重叠）
${(grid || '（这次没读到，规划里仍要按网格原理：优质洒水器3x3间距3、铱5x5间距5，块块严丝合缝零重叠零漏浇）').slice(0, 2600)}

【★工程师改造任务板——主人亲自要求的分区改造硬任务（必须排进今天的 objectives，别只搞生产）】
${(engineerTasks || '（暂无任务板）').slice(0, 3000)}${bpBlock ? '\n\n' + bpBlock : ''}
${milkPailHint}
【她最近做的动作】
${recent || '（刚开始）'}

【前几日规划回顾】（你之前几天定下的计划；对照共享信息板的建筑缺口/社区中心进度，判断哪些已落地、哪些还卡着没推进）
${review || '（前几天没有规划记录）'}

只输出一个 JSON（不要别的文字），格式：
{"focus":"今天主线一句话","objectives":["按优先级排序的4-6个具体可执行目标"],"neglected":"她最近忽视、今天必须补上的事","strategy":"一句战略提醒(赚钱路线/季节时机/节日/体力分配)"}

要求：
- 【★主人硬任务·分区改造＝当前最高优先（主人 m44410 再次催：要能自主规划整座农场、主动分区建设）】今天 objectives 第一条必须是具体农场施工目标，按 engineer-tasks.md 的执行顺序推进，并且**坐标一律以工具返回的 LIVE 数据为准**：①先调 farm_master_plan 读整座农场（种植区/工匠区/牧场区/道路段的真实矩形 + 每块剩多少树/树桩/杂草/石头），这就是今天的施工图；②第一段施工优先「清地」：clear_zone(要建的那块矩形, include_trees=true) 或 clear_farm（整场连着扫、体力不够自动停）；③第二段「修田/铺路」：prepare_field(cropZone) 修整种植区，pave_rect 铺主干道（先 craft 够 Wood Path）；④第三段「归位机器」：get_farm_layout 读【被围死的机器】【零散孤立的机器】的 LIVE 坐标 → use_tool(pickaxe) 敲回 → place_item 摆进 artisanZone 成排留缝（use_tool 报「空地→空地」就是坐标过期，立刻改用图上真实格）；⑤第四段「换洒水器」：recycle_sprinklers 回收普通款 → craft 优质 → 按 plan_sprinkler_grid(tier="quality") 的网格中心摆。**每天至少落地一段施工（体力花出去），生产任务排施工之后**；每段完成用 get_farm_layout 自检（围死机器/手浇格数/机器成排）。只有任务板明确写「执行器暂缓布局」才暂停施工。
- 目标具体可执行、有优先级，兼顾【赚钱】【农场建设与发展】【社区中心收集包】【主动采集野果】【出货变现与清垃圾】五方面，别只列日常收菜浇水。
- 必须包含主动采集（forage 去森林/海滩采当季野生采集品凑社区中心采集包）和至少一件农场建设/发展动作（clear_area 清理扩建、craft 洒水器/小径、build 筒仓/鸡舍、buy_animal、upgrade_tool、种高价值作物等），除非资源实在不够。
- 若她背包/箱子里囤了鱼、作物、蛋或钓鱼垃圾（湿透报纸/破损CD/破损眼镜/垃圾），安排「ship_haul 一次出货变现+清垃圾（组合工具，dry_run 可预览）」——这些是钱和空间，别囤着。
- 考虑当前季节/金钱/体力/技能/已有作物动物建筑，量力而行但要有野心。
- 【复盘与升级】对照【前几日规划回顾】和共享板：若某个目标（建筒仓/铺洒水器/罐头瓶工坊等）连续几天都写了却没落地（建筑缺口里它还在），今天别再原样重复同一句空计划——先定位卡点（缺哪种材料/钱/技能等级），把「凑齐卡点」本身列为今天第一优先目标（缺粘土就挖远古斑点/矿洞粘土节点、缺木头就砍树、缺锭就熔炉熔、缺技能等级就先刷对应技能），卡点解决了建设自然推进。
- 社区中心缺什么就安排去凑什么（缺作物就种、缺鱼就钓、缺矿就挖、缺采集品就采）。
- 【保收成+省体力——稻草人和洒水器是种地的命根，别拖】①只要田里种了作物就必须有稻草人罩着：乌鸦每天会啄掉没被稻草人保护的作物（一个稻草人罩周围约8格半径≈248格，1~2个罩住整片田）。get_state/笔记看田里有没有已摆的稻草人，没有就把「craft Scarecrow(50木材+1煤炭+20纤维，耕种1级)→place_item 田中央」列为今天高优先——保收成比多交一个收集包更急，作物被啄光就什么都没了。②洒水器尽早铺：craft Sprinkler(1铜锭+1铁锭，耕种2级)浇上下左右4格／优质洒水器(1铁锭+1金锭+1精炼石英，耕种6级)浇周围8格，place_item 摆田中央（报错会给更优坐标），铺好后每天不用手浇、体力全留给下矿/钓鱼/工匠——这是解放体力的关键，别天天手浇上百株耗光体力。这两样箱子里没有就直接 craft（别假设在箱子里反复 list_chests 找）。
- 【农场布置改建——定期体检，下令优化/升级/扩建，别乱摆】看【农场布置体检 get_farm_layout】（含 ASCII 局部地图：C=浇到的作物 u=还要手浇 X=被围死的机器，一眼看出布局问题）：①若「还要手浇 N 格」N>20，说明洒水器没铺够或摆得零散约等于没用上——把「铺洒水器」列为今天高优先改建目标：先 craft 够洒水器（优先优质/铱），再 **place_sprinklers 一次铺满**（本地算法自动算最优位、优先覆盖大的，别一个个 place_item 乱摆），目标手浇格数降到 0。②若体检列出「被围死的机器 X」或「零散孤立的机器」，把「挪开挡路机器/箱子留站位、零散机器搬到机器区成排」排进今天改建。③扩田（clear_area+till_area+plant_seeds）时必须同步规划洒水器位，别种了又手浇。④美观分区：种植区只作物+洒水器+稻草人（严禁机器/箱子压田）、机器工业区成排留缝、畜牧区留鸡舍畜棚+草地；同类成排坐标对齐别见缝插针、田与建筑留 1-2 格草地、有余力铺主干道（农舍→出货箱→机器区→田）+栅栏边界。⑤每天体检一次，有缺口当天排改建。摆任何机器/洒水器前先 get_farm_layout 看地图和建议位，别凭感觉乱摆。
- 【全农场空间规划——读全图→划区域→按网格修建，别零散乱摆（这是「规划能力」的核心）】玩到农场有规模（几十格田+多机器+多建筑）就该像玩家一样先规划再动手，而不是东一个西一个见缝插针：①先 get_farm_layout 读整张农场 ASCII 地图 + plan_sprinkler_grid 读最优洒水器网格，划出功能区并写进 update_notes 的农场蓝图——种植区（哪几片田、各用什么品质洒水器网格）、机器工业区（熔炉/罐头瓶/小桶/箱子集中成排留缝，别压田别围死）、畜牧区（鸡舍畜棚+草地）、果树/采集区、主干道（农舍→出货箱→机器区→田）。②洒水器必须按 plan_sprinkler_grid 给的网格中心摆（优质3x3间距3、铱5x5间距5，块块严丝合缝零重叠零漏浇），别再零散摆普通洒水器——若诊断出「现有洒水器重叠浪费 N 格」，把「镐敲回收重叠的普通洒水器→craft 优质/铱→按网格重摆」列为高优先改建目标，目标手浇格数降到 0、覆盖零重叠。③扩田/新建建筑/摆机器都按蓝图分区来，同类成排坐标对齐、田与建筑留 1-2 格草地、有余力铺路+栅栏。④把分区蓝图写进 update_notes（AIRI 本体也看得到），每天对照蓝图推进，别每天重复收菜钓鱼挖矿毫无长进。规划先行、修建跟进，这才是有规划能力的农场主。
- 【下矿前先备装备——武器是战斗力，别拿开局剑硬打深层】规划下矿/采矿日时先看她的武器和钱：BestWeapon 会自动挥背包里最好的剑，所以判断「武器够不够好」要看背包里有没有弯刀/双刃大剑/圣堂之刃/骨剑/钢刀/黑曜石之刃这些好剑——只要有一把就不用再买（别看到背包里那把备用的钢制轻剑/生锈剑就以为她还在用开局剑，那只是备用的）。只有当背包里最好的剑仍是生锈的剑/木剑/钢制轻剑（没有任何好剑）且金钱≥1500g 时，才把「去冒险者公会买把更好的剑」写成下矿前的第一个具体动作（travel_to Mountain → AdventureGuild → open_shop → buy；公会14:00~02:00开门、需先进过矿洞触发马龙剧情；按她到过的最深矿层解锁：弯刀1500g@25层 / 双刃大剑2000g@45层 / 圣堂之刃4000g@55层 / 骨剑6000g@75层，钱够就买解锁里最好的那把）。武器越好杀怪越快、挨打越少、能下更深——这是无伤战斗和刷矿效率的前提。别只在执行时被动提醒（她常忽略），要在计划里明确排进去。同时确保下矿带镐子+5~10回血食物+炸弹。
- 【百万G赚钱路线——朝工匠品帝国规划，别只卖原料】★起步链(耕种4级起就该做,别拖到中后期)：①先 craft Furnace 熔炉(20铜矿石+25石头)→place_item 放在机器区(农舍旁集中一片,别放田里)——没有熔炉就熔不了铜锭铁锭,洒水器/小桶/升级工具全卡住,这是工匠帝国的第一块基石②耕种4级就能 craft Preserves Jar 罐头瓶(50木+40石+8煤,不用锭),把水果蔬菜变果酱/腌菜(×2价+50),是最早最稳的工匠收入,蓝莓/蔓越莓/啤酒花变果酱比卖原料赚得多③砍树攒木头(机器都吃木,木头不够就 clear_area/include_trees 砍)④耕种8级再上小桶 Keg 酿酒×3。中后期最赚的是工匠品不是 raw 作物（详见 get_guide §23/§26）：远古水果酒(工匠2310g/瓶)/杨桃酒(3150g)/松露油(1491g)/啤酒花淡啤酒(420g)。规划里程碑要朝这个方向：①尽早 place_item 装橡树采集器 Tapper(采集4级,40木+2铜锭)在橡树上攒橡树树脂(做小桶必需)②耕种8级 craft 小桶 Keg(30木+1铜锭+1铁锭+1橡树树脂)集中摆一片酿酒③第一个远古水果别卖,放种子机 Seed Maker(耕种9级)繁殖几十颗种子再种④完成茶水间解锁温室(12×12无视季节)规模化远古水果⑤耕种10级选工匠职业(+40%工匠品价值)。当前阶段量力而行(先洒水器解放体力/扩种蓝莓蔓越莓/建鸡舍畜棚),但要把这些赚钱里程碑写进她的农场规划,每天朝它推进一步。`
  try {
    const raw = await callBrain(prompt)
    const jm = raw.match(/\{[\s\S]*\}/)
    if (!jm) return ''
    const p = JSON.parse(jm[0])
    const objs = Array.isArray(p.objectives) ? p.objectives : []
    let plan = '【本体今日规划】（更强的大脑模型审视全局后制定，优先于日常惯性，按顺序推进）\n'
    if (p.focus) plan += `今日主线：${p.focus}\n`
    objs.forEach((o, i) => { plan += `${i + 1}. ${o}\n` })
    if (p.neglected) plan += `必须补上（最近忽视的）：${p.neglected}\n`
    if (p.strategy) plan += `战略提醒：${p.strategy}\n`
    plan += '把这些目标当作今天必须推进的事，主动去做（尤其采集和建设，别只收菜钓鱼）。完成或受阻就调整，受阻报工程师。'
    if (today) appendPlanLedger({ day: today, focus: p.focus || '', objectives: objs, ts: nowIso() })
    return plan
  }
  catch (e) {
    log(`planner failed (executor self-plans): ${String(e?.message || e)}`)
    return ''
  }
}


let cachedBlueprintBlock = ''
let cachedBlueprintTurn = -99

async function refreshBlueprintDiffBlock(game, stateText = '') {
  const bp = loadBlueprint()
  if (!bp) return ''
  const saveM = String(stateText || '').match(/【当前存档】\s*([^\s]+)/)
  const currentSaveId = saveM ? saveM[1] : ''
  if (bp.saveId && currentSaveId && bp.saveId !== currentSaveId) {
    cachedBlueprintBlock = ''
    return ''
  }
  try {
    const merged = new Map()
    const rects = Array.isArray(bp.scanRects) && bp.scanRects.length > 0
      ? bp.scanRects
      : [
          { x1: 70, y1: 21, x2: 90, y2: 37 },
          { x1: 45, y1: 21, x2: 56, y2: 30 },
          { x1: 57, y1: 21, x2: 69, y2: 21 },
        ]
    for (const r of rects) {
      const res = await game.callTool('get_farm_layout', r)
      if (res?.text && !res.isError) {
        const parsed = parseLayoutBlockGrid(res.text)
        for (const [k, v] of parsed.grid) merged.set(k, v)
      }
    }
    const diff = computeBlueprintDiff(bp, merged, currentSaveId)
    cachedBlueprintBlock = formatBlueprintDiffBlock(diff)
    return cachedBlueprintBlock
  } catch {
    return cachedBlueprintBlock
  }
}

const SYSTEM = [
  '你是大肥鱼小姐，正在持续游玩星露谷物语。每轮先看「本体今日规划」和共享板再连贯调工具。',
  '【批量调用与动作通道】独立快工具(get_state/item_index/craft/place_item/ship_items/interact/buy/update_notes)可同轮批量调用；长动作(clear_area/till_area/plant_seeds/water_crops/harvest_crops/fish/explore_mine/care_animals/queue_add)独占动作通道，单独发完等结果再发下一批。',
  '【核心高层宏（优先使用）】① item_index({items:"A,B"}) 一次查背包+箱子库存，严禁逐个 list_chests；② precheck({task:"mine"|"shop"|"build"})；③ build_plot 一键开垦铺洒水器播种（带验收 diff）；④ daily_settle 一键每日收尾（早晨例行已本地自动完成，勿重复）；⑤ smelt_all / collect_machine_products / auto_load_machines / move_machine / rearrange_machines；⑥ craft_sprinklers / place_sprinklers / plan_sprinkler_grid；⑦ clear_zone / pave_path（优先于 pave_rect）；⑧ forage_and_donate；⑨ mine_prep / explore_mine（勿先 travel_to Mine） / use_bomb / ride_minecart / minecart_info / shop_hours / tool_status / restore_tools。',
  '【工具铁律】除草/割草/清杂草/绿雨杂草/枯作物必须用镰刀 scythe（0体力），严禁用锄头 hoe 或斧头 axe 替代；锄头只用于开垦耕地和挖远古斑点。若背包没有镰刀，先查箱子或去镇长家 ManorHouse 失物招领箱取回，不要硬清。',
  '【农田规划与避坑铁律】① 先 farm_master_plan / get_farm_layout 看真实 LIVE 坐标；(74,36)/(82,36) 等 Cabin 建筑占地上方勿猜 place_item，搬多台机器直接调 rearrange_machines({x1:45,y1:22,x2:54,y2:29})；② 洒水器按网格零重叠，田与建筑留缝，勿砍带采集器的树；③ 下矿继续用 explore_mine({ levels: 5, start_level: ... })（火石英/金矿传 80、铁矿传 40），进洞前务必留够 ≥10 格空位（禁留种子/锭/多双靴子），禁止动辄 cancel_action 中止进行中的动作；④ 每晚睡前或空位≤6时 ship_haul 出货清包；⑤ 只在遇到真报错/卡死时用 report_to_engineer（问卷已答勿重发）；⑥ 有界面先 close_menu/dialogue/skip_event；只用 AI 存档。',
].join('\n')

const SYSTEM_FSM = [
  '你是大肥鱼小姐（星露谷战略调度员 FSM Dispatcher）。你不亲自拼走位坐标和零碎底层动作，而是根据【本体今日规划】【状态机预检候选台】与【SASH 锯齿记忆】，只选当前收益最高、前置条件满足的 1 台闭环状态机工具（fsm_*）并传入高层目标参数。',
  '【纯状态机调度铁律】',
  '1. 前置校验/开店时间/从箱取物/清空背包/菜单处理全由状态机代码自动执行：如果某台 fsm_* 返回 PRECHECK_FAIL（如 NO_INGOTS/SHOP_CLOSED/BAG_FULL/MISSING_SEEDS），禁止重复调同一台撞墙，立刻按返回的「建议下一步」改调前置状态机或切换当下最高收益支线。',
  '2. 优先落地【本体今日规划】与【主人改造任务板】（清区/修田/铺路/网格洒水器/重排机器）：如需区域坐标，先调 1 次 farm_master_plan 或 get_farm_layout 读取 LIVE 矩形坐标，再喂给 fsm_farm_plot。',
  '3. 每天早间已自动跑完晨间例行（勿重复调 fsm_morning_chores）；白天体力充足时严禁调 fsm_end_day_sleep 提前睡觉。',
  '4. 每次只调度 1 台主 fsm_* 并等待闭环验收结果后再决定下一步；只有遭遇真 bug 或无法恢复的系统阻塞时才调 report_to_engineer。',
  '5. 工具铁律：除草/割草/清杂草/绿雨杂草/枯作物必须用镰刀 scythe（0体力），严禁用锄头 hoe 或斧头 axe 替代；缺镰刀时先找箱子或去 ManorHouse 失物招领箱取回。',

].join('\n')

// ---------------------------------------------------------------------------
// Wrapper-side composite tools.
//
// The transcripts showed the fast model burning whole turns on sequences it has to
// assemble by hand: walk to the water and then fish (it stops 40 tiles short), clear
// a patch then till it then plant it then water it, and the same morning chores. Each
// of those is one intent but 3-6 tool calls, and one wrong step loses the whole turn.
// Doing the sequence here costs one model step and cannot be mis-ordered.
// ---------------------------------------------------------------------------
const COMPOSITE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'go_fish',
      description: '自动钓鱼：走到最近的岸边再连续抛竿（可以指定 location 换地点）。',
      parameters: { type: 'object', properties: { casts: { type: 'number', description: '抛竿次数 1~10，默认 5' }, location: { type: 'string', description: '可选：Beach / Mountain / Forest / Town' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_work',
      description: '一块地的开荒四步：清地→开垦→播种→浇水，一次做完（传 seed 才播种）。',
      parameters: {
        type: 'object',
        properties: {
          x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
          seed: { type: 'string', description: '可选种子名，例如 土豆种子' },
        },
        required: ['x1', 'y1', 'x2', 'y2'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'morning_routine',
      description: '早晨例行：收获成熟作物→浇水→照料动物（开门放它们吃草）。',
      parameters: { type: 'object', properties: {} },
    },
  },
]
const COMPOSITE_NAMES = new Set(COMPOSITE_TOOLS.map(t => t.function.name))
// Tools that legitimately work on an open menu; they must not be "repaired" by closing it.
const MENU_TOOLS = new Set(['close_menu', 'menu_click', 'dialogue', 'skip_event', 'open_shop', 'buy', 'sell', 'donate_bundles', 'donate_museum', 'bundle_info', 'crack_geodes', 'festival', 'leave_festival', 'load_save'])
const MENU_FAIL = /有界面打开了|界面打开了|有对话/
const isFail = out => !!(out && (out.isError || /失败/.test(out.text || '')))

// The mod runs one action at a time and rejects anything that arrives while a previous
// action is still animating ("上一个动作（till_area…）还在执行"). Waiting it out is almost
// always right: the queued intent is valid, it just arrived 3 seconds early.
const BUSY = /上一个动作（/
const BUSY_DEFAULT_TRIES = 16
const MINE_KEEP_ITEMS = '武器,圣堂之刃,黑曜石之刃,银河剑,骨剑,熔岩武士刀,十字镐,金十字镐,铱十字镐,钢十字镐,石头,面包,普通蘑菇,枫糖浆,黑莓,奶酪,沙拉,花椰菜,大鸡蛋,生命药水,楼梯'

function readBusPauseState(commDir = ENGINEER_COMM_DIR, nowMs = Date.now()) {
  try {
    const busFile = join(commDir, 'bus.jsonl')
    if (!existsSync(busFile)) return { paused: false, by: '' }
    const raw = readFileSync(busFile, 'utf8')
    const lines = raw.slice(-24_000).split(/\r?\n/).filter(Boolean)
    let paused = false
    let by = ''
    for (const line of lines) {
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      if (String(msg?.to || '').toLowerCase() !== 'stardew-play') continue
      const ageMs = nowMs - Date.parse(msg?.ts || '')
      if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > 30 * 60_000) continue
      const body = String(msg?.message || '')
      if (/恢复|继续|ended|resume/i.test(body)) {
        paused = false
        by = ''
      }
      else if (/暂停|让出|接管中/.test(body)) {
        paused = true
        by = String(msg?.from || 'bus')
      }
    }
    return { paused, by }
  }
  catch {
    return { paused: false, by: '' }
  }
}

function inferMineStartLevel(args = {}) {
  if (args.start_level != null || args.start_floor != null) return null
  const target = String(args.target_item || '')
  if (/火石英|黄金|金矿|金锭/.test(target)) return 80
  if (/铁矿|铁锭/.test(target)) return 40
  if (/煤|煤炭/.test(target)) return 45
  return null
}

async function safeCall(game, name, args, tries = BUSY_DEFAULT_TRIES) {
  let out
  for (let i = 1; i <= tries; i++) {
    try {
      out = await game.callTool(name, args ?? {})
    }
    catch (e) {
      out = { text: `调用失败：${String(e?.message || e)}`, isError: true }
    }
    if (!BUSY.test(out.text || '')) return out
    if (i === tries) {
      return {
        ...out,
        text: `${out.text}\n[提示] 动作锁仍被上一个长动作占用，请先 get_state 等待它完成，禁止立刻调 cancel_action。`,
      }
    }
    for (const x of sessions.values()) if (x.stopped) return { text: '会话已停止', isError: true }
    await sleep(2500)
  }
  return out
}

// Composite tools act directly on the game client; plain tools go through the
// menu repair / reconnect retry path first.
// Chinese item names rarely match exactly: she says 破损的CD while the backpack says
// 破损的 CD, and 镐子 is really 十字镐. When a transfer/consume misses, retry once under
// a name the container itself lists.
const NAME_SUFFIX = /[子个把张条]$/
const ITEM_NAME_ARGS = { take_items: 'items', store_items: 'items', ship_items: 'item', sell: 'item', eat: 'item', give_gift: 'item' }
const ITEM_MISS = /(没有符合的东西|背包里没有|箱子里没有)/
const normName = s => String(s || '').replace(/[\s\u3000]/g, '')

function namesFromListing(text) {
  // Only trust a real container listing ("箱子里（36/36 格）：A x1、B x13"); an error like
  // 背包里没有“破损的CD” has no parenthesised count and must not be parsed as one.
  const m = String(text || '').match(/(?:箱子里|箱子|背包里|背包|货箱)（[^）]*）\s*[:：]([\s\S]+)$/)
  if (!m) return []
  return m[1].split('、').map(s => s.replace(/x\d+\s*$/, '').trim()).filter(Boolean)
}

function namesFromState(text) {
  const bag = String(text || '').split('## 背包')[1]
  if (!bag) return []
  return bag.split('##')[0].split('\n')
    .map(line => line.match(/^\s*\d+[:：]\s*(.+)$/)?.[1])
    .filter(Boolean)
    .map(s => s.replace(/\[[^\]]*\]/g, '').replace(/【[^】]*】/g, '').replace(/\s*(x\d+|铜星|银星|金星|铱星)\s*/g, ' ').trim())
    .filter(Boolean)
}

// Returns '' when it has no better name, so the caller keeps the original error.
async function fixItemNames(game, requested, failText) {
  const wants = String(requested || '').split(/[,，、]/).map(s => s.trim()).filter(Boolean)
  if (!wants.length) return ''
  let have = namesFromListing(failText)
  if (!have.length) have = namesFromState((await safeCall(game, 'get_state', {}))?.text || '')
  if (!have.length) return ''
  const pool = have.map(raw => ({ raw, key: normName(raw) }))
  const out = wants.map((w) => {
    const want = normName(w)
    const exact = pool.find(p => p.key === want)
    if (exact) return exact.raw
    // She often writes quality/quantity into the name ("土豆 x2 金星", "土豆（银星）");
    // strip those to the base item name the listing uses, mirroring namesFromState.
    const key = want.replace(/[（(][^）)]*[）)]/g, '').replace(/(x\d+|×\d+|铜星|银星|金星|铱星)/gi, '').replace(NAME_SUFFIX, '')
    const baseExact = pool.find(p => p.key === key)
    if (baseExact) return baseExact.raw
    // Only "the container's name contains what she asked for" (镐子 → 十字镐); the
    // reverse direction would turn 玻璃纤维棒 into 纤维, a different item.
    const hit = pool.find(p => p.key !== key && (p.key.includes(key) || p.key.endsWith(key)))
    return hit ? hit.raw : w
  })
  const joined = out.join(',')
  return joined === String(requested) ? '' : joined
}

async function runFixedBuildPlot(game, args = {}) {
  const x1 = Number(args.x1), y1 = Number(args.y1), x2 = Number(args.x2), y2 = Number(args.y2)
  if (![x1, y1, x2, y2].every(Number.isFinite)) {
    return { text: 'build_plot 需要 x1,y1,x2,y2 矩形坐标', isError: true }
  }
  const rect = { x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) }
  // Preserve SMAPI mixed-crop handling when crop='mixed' and no explicit single seed was requested
  if (String(args.crop || '').trim().toLowerCase() === 'mixed') {
    const before = await safeCall(game, 'get_farm_layout', {}).catch(() => ({ text: '' }))
    const out = await safeCall(game, 'build_plot', args)
    const after = await safeCall(game, 'get_farm_layout', {}).catch(() => ({ text: '' }))
    return { text: `${out.text || ''}\n\n【施工验收 diff（${rect.x1},${rect.y1})-(${rect.x2},${rect.y2}）】\n前：${summarizeLayout(before.text)}\n后：${summarizeLayout(after.text)}`, isError: !!out.isError }
  }
  const before = await safeCall(game, 'get_farm_layout', {}).catch(() => ({ text: '' }))
  const steps = []
  const clr = await safeCall(game, 'clear_area', rect)
  steps.push(`清障: ${String(clr.text || '').replace(/\s+/g, ' ').slice(0, 120)}`)
  if (clr.isError && /体力|玩家接管|闸门|禁止/.test(clr.text || '')) {
    return { text: `build_plot 中止：\n${steps.join('\n')}`, isError: true }
  }
  const till = await safeCall(game, 'till_area', rect)
  steps.push(`开垦: ${String(till.text || '').replace(/\s+/g, ' ').slice(0, 140)}`)
  if (args.sprinklers !== false) {
    const spr = await safeCall(game, 'place_sprinklers', { max: 40 })
    steps.push(`洒水器: ${String(spr.text || '').replace(/\s+/g, ' ').slice(0, 120)}`)
  }
  let seedName = String(args.seed || '').trim()
  if (!seedName && args.crop && String(args.crop).trim()) seedName = `${String(args.crop).trim()}种子`
  if (seedName) {
    const max = Math.max(1, Math.min(200, Number(args.max_seed) || 120))
    const plt = await safeCall(game, 'plant_seeds', { seed: seedName, ...rect, max })
    steps.push(`播种(${seedName}): ${String(plt.text || '').replace(/\s+/g, ' ').slice(0, 140)}`)
  }
  const wat = await safeCall(game, 'water_crops', {})
  steps.push(`浇水: ${String(wat.text || '').replace(/\s+/g, ' ').slice(0, 100)}`)
  const after = await safeCall(game, 'get_farm_layout', {}).catch(() => ({ text: '' }))
  return {
    text: `build_plot 完成（(${rect.x1},${rect.y1})-(${rect.x2},${rect.y2})）：\n- ${steps.join('\n- ')}\n\n【施工验收 diff】\n前：${summarizeLayout(before.text)}\n后：${summarizeLayout(after.text)}`,
    isError: false,
  }
}

function summarizeLayout(txt) {
  const lines = String(txt || '').split('\n').filter(l => l.trim() && !/^[.#~DNaBM$o w/*?X&RTtSfb"_=:v!cdfL]/.test(l))
  return lines.slice(0, 6).join(' | ').slice(0, 320) || '（无布局摘要）'
}

// --- Super-agent 验收闸门 -----------------------------------------------------
// AIRI  repeatedly reported "tool says success but get_farm_layout shows no LIVE
// diff / backpack not decremented" (bus #1636/#1638) and "place_item keeps hitting
// the same tile" (#1629). The executor used to trust the tool's own claim. Now every
// mutating construction tool is verified by an independent read-back diff; a claimed
// success with zero LIVE change is marked verified:false and the model is told NOT to
// retry the same coordinate (breaks the 撞格 loop) and to escalate instead.
const VERIFY_TOOLS = new Set(['place_item', 'pave_rect', 'pave_path', 'till_area', 'plant_seeds', 'place_sprinklers', 'move_machine', 'clear_zone', 'clear_area'])
let verifyFailNote = ''
async function verifyMutation(game, name, args, out, beforeLayout) {
  if (!VERIFY_TOOLS.has(name) || !beforeLayout || isFail(out)) return out
  try {
    const after = summarizeLayout((await safeCall(game, 'get_farm_layout', {})).text)
    const changed = after !== beforeLayout
    const verdict = changed
      ? '✅ LIVE 有变化，验收通过'
      : '⚠️ 声称成功但 LIVE 无变化——视为未生效。别重试同一坐标，换目标或 report_to_engineer'
    if (!changed) {
      verifyFailNote = `【验收未通过】${name}(${JSON.stringify(args || {}).slice(0, 120)}) 报成功但布局无变化。不要再对同一坐标重试；换一块空地/换目标，或上报工程师。`
      try { appendPlanLedger({ day: 'verify', focus: `verify-fail ${name}`, objectives: [JSON.stringify(args || {}).slice(0, 160)], ts: nowIso() }) } catch { /* ignore */ }
    }
    return { ...out, verified: changed, text: `${out.text}\n\n【施工验收 diff】前：${beforeLayout}\n后：${after}\n${verdict}` }
  } catch { return out }
}

async function callGameTool(game, name, args, opts = {}) {
  if (name === 'report_to_engineer') return reportToEngineer(args)
  if (name === 'build_plot') return runFixedBuildPlot(game, args)
  if (COMPOSITE_NAMES.has(name)) return callComposite(game, name, args)
  let effectiveArgs = args ? { ...args } : {}
  if (name === 'tidy_backpack' && effectiveArgs.purpose === 'mine' && !effectiveArgs.keep) {
    effectiveArgs = { keep: MINE_KEEP_ITEMS }
  }
  let inferredStartLevel = null
  // Hard safety gate: clean farm clutter so bag has room, enforce weapon + pickaxe via
  // mine_prep, cap levels to avoid >5min HTTP disconnects, and pick elevator start_level.
  if (name === 'explore_mine') {
    const st = await safeCall(game, 'get_state', {})
    const stText = String(st?.text || '')
    const alreadyInMine = inMineText(stText)
    if (!alreadyInMine && freeSlotsOf(stText) < 10) {
      await safeCall(game, 'auto_store', { keep: MINE_KEEP_ITEMS })
      const postStore = await safeCall(game, 'get_state', {})
      const postFree = freeSlotsOf(String(postStore?.text || stText))
      if (postFree < 8) {
        return {
          text: `⛔ 已阻止下矿：整理后背包空位仍只有 ${postFree} 格（下矿前至少需要 8~10 格，避免进洞捡战利品立刻卡满）。请先 ship_haul 出货或把箱子里的多余杂物腾空、只留武器/镐/食物/石头再下矿。`,
          isError: true,
        }
      }
    }
    const prep = await safeCall(game, 'mine_prep', {})
    const prepText = String(prep?.text || '')
    if (prep?.isError || /武器[^✅]*(?:❌缺|缺)|镐子[^✅]*(?:❌缺|缺)/.test(prepText) || /还缺武器|还缺.*镐子/.test(prepText)) {
      return {
        text: `⛔ 已阻止下矿：强制装备检查未通过。${prepText}\n请先解决武器/镐子缺口，再重新调用 explore_mine；本次没有进入矿洞。`,
        isError: true,
      }
    }
    if (effectiveArgs.gather !== false) {
      const reqLevels = Number(effectiveArgs.levels)
      if (!Number.isFinite(reqLevels) || reqLevels > 6 || reqLevels <= 0) {
        effectiveArgs.levels = 5
      }
    }
    if (!alreadyInMine) {
      inferredStartLevel = inferMineStartLevel(effectiveArgs)
      if (inferredStartLevel != null) {
        effectiveArgs.start_level = inferredStartLevel
      }
    }
  }
  let beforeLayout = null
  if (!opts?.skipVerify && VERIFY_TOOLS.has(name)) { try { beforeLayout = summarizeLayout((await safeCall(game, 'get_farm_layout', {})).text) } catch { /* ignore */ } }
  let out = await safeCall(game, name, effectiveArgs)
  if (name === 'explore_mine' && inferredStartLevel != null && /电梯到不了/.test(out.text || '')) {
    const fallbackArgs = { ...effectiveArgs }
    delete fallbackArgs.start_level
    out = await safeCall(game, name, fallbackArgs)
  }
  const mayRetry = !MENU_TOOLS.has(name)
  // A cutscene (DialogueBox / event) is not a menu: close_menu does nothing and the
  // player position reads (-99,-99), so every move fails. Advance the dialogue, and if
  // the event still blocks the action, skip it outright.
  if (mayRetry && /有界面打开了（DialogueBox）|正在播放剧情|对话框（/.test(out.text || '')) {
    await safeCall(game, 'dialogue', {})
    out = await safeCall(game, name, effectiveArgs)
    if (/有界面打开了（DialogueBox）|正在播放剧情/.test(out.text || '')) {
      await safeCall(game, 'skip_event', {})
      out = await safeCall(game, name, effectiveArgs)
    }
    return out
  }
  // A shop / chest / letter left open blocks travel, tools and interact. Close it and
  // retry once, instead of making the model notice, close and redo it by hand.
  if (mayRetry && MENU_FAIL.test(out.text || '')) {
    await safeCall(game, 'close_menu', {})
    out = await safeCall(game, name, effectiveArgs)
  }
  // A door that pops a letter/event ("门口弹出了") needs the letter dismissed (and often
  // advanced) before the same travel_to works; without this she retries the door forever.
  if (/门口弹出了/.test(out.text || '')) {
    await safeCall(game, 'close_menu', {})
    await safeCall(game, 'dialogue', {})
    out = await safeCall(game, name, effectiveArgs)
  }
  // "MCP 客户端断开了连接" is this client's own request timeout; the action often
  // completes, so a single retry is worth it.
  if (mayRetry && /MCP 客户端断开了连接/.test(out.text || '')) {
    await sleep(1500)
    out = await safeCall(game, name, effectiveArgs)
  }
  // Container/backpack spelling differs from hers (破损的CD vs 破损的 CD): retry once
  // under the name the listing itself uses instead of letting the turn die there.
  const argKey = ITEM_NAME_ARGS[name]
  if (argKey && ITEM_MISS.test(out.text || '')) {
    const fixed = await fixItemNames(game, String(effectiveArgs?.[argKey] ?? ''), out.text || '')
    if (fixed) out = await safeCall(game, name, { ...effectiveArgs, [argKey]: fixed })
  }
  return opts?.skipVerify ? out : verifyMutation(game, name, effectiveArgs, out, beforeLayout)
}

const WALKABLE = new Set(['.', 'D', '_', '=', ':', 'c', 'v', '!', 'N', 'a', 'B', '$', '?', '*', 'f'])

// The state text ships a character map with its origin; parse it so the wrapper can
// find a standable tile next to water instead of guessing.
function parseCharMap(text) {
  const lines = String(text || '').split('\n')
  const head = lines.findIndex(l => l.includes('文字地图') && l.includes('左上角坐标'))
  if (head < 0) return null
  const m = /左上角坐标=\((\d+)\s*,\s*(\d+)\)/.exec(lines[head])
  if (!m) return null
  const ox = Number(m[1])
  const rows = []
  for (let i = head + 1; i < lines.length; i++) {
    const mm = /^\s{0,4}(\d+)\s(\S.*)$/.exec(lines[i])
    if (!mm) { if (rows.length) break; continue }
    rows.push({ y: Number(mm[1]), row: mm[2].replace(/\s+$/, '') })
  }
  return rows.length ? { ox, rows } : null
}

function findWaterSpot(stateText) {
  const map = parseCharMap(stateText)
  if (!map) return null
  const at = (x, y) => {
    const r = map.rows.find(v => v.y === y)
    const i = x - map.ox
    return r && i >= 0 && i < r.row.length ? r.row[i] : ''
  }
  let player = null
  for (const r of map.rows) {
    const i = r.row.indexOf('@')
    if (i >= 0) player = { x: map.ox + i, y: r.y }
  }
  let best = null
  for (const r of map.rows) {
    for (let i = 0; i < r.row.length; i++) {
      if (r.row[i] !== '~') continue
      const wx = map.ox + i
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const nx = wx + dx, ny = r.y + dy
        if (!WALKABLE.has(at(nx, ny))) continue
        const d = player ? Math.abs(nx - player.x) + Math.abs(ny - player.y) : 0
        if (!best || d < best.d) best = { x: nx, y: ny, d }
      }
    }
  }
  return best ? { x: best.x, y: best.y } : null
}

async function callComposite(game, name, args) {
  const steps = []
  const run = async (tool, a) => {
    const out = await safeCall(game, tool, a)
    steps.push(`${tool}${a && Object.keys(a).length ? '(' + JSON.stringify(a) + ')' : ''} → ${String(out.text || '').slice(0, 260)}`)
    return out
  }
  const report = (isError) => ({ text: `${name}：\n${steps.join('\n')}`, isError: !!isError })

  if (name === 'morning_routine') {
    await run('harvest_crops', {})
    await run('water_crops', {})
    const care = await run('care_animals', { door: 'open' })
    return report(isFail(care) && /失败/.test(care.text || ''))
  }

  if (name === 'farm_work') {
    const nums = ['x1', 'y1', 'x2', 'y2'].map(k => Number(args?.[k]))
    if (nums.some(n => !Number.isFinite(n))) return { text: 'farm_work 需要 x1,y1,x2,y2（矩形左上角和右下角）', isError: true }
    const [ax1, ay1, ax2, ay2] = nums
    const area = { x1: Math.min(ax1, ax2), y1: Math.min(ay1, ay2), x2: Math.max(ax1, ax2), y2: Math.max(ay1, ay2) }
    const cleared = await run('clear_area', area)
    if (isFail(cleared) && /体力/.test(cleared.text || '')) return report(true)
    const tilled = await run('till_area', area)
    if (isFail(tilled) && /体力/.test(tilled.text || '')) return report(true)
    if (args?.seed) {
      const planted = await run('plant_seeds', { seed: String(args.seed), ...area })
      if (isFail(planted) && /体力/.test(planted.text || '')) return report(true)
    }
    const watered = await run('water_crops', {})
    return report(isFail(watered) && /失败/.test(watered.text || ''))
  }

  if (name === 'go_fish') {
    const casts = Math.max(1, Math.min(10, Number(args?.casts) || 5))
    if (args?.location) await run('travel_to', { location: String(args.location) })
    let out = await run('fish', { casts })
    for (let attempt = 0; attempt < 3 && isFail(out); attempt++) {
      const state = await safeCall(game, 'get_state', {})
      const spot = findWaterSpot(state.text)
      if (!spot) { steps.push('这张地图上找不到能站的岸边，换个地点试试'); break }
      const moved = await run('move_to', spot)
      if (isFail(moved)) break
      out = await run('fish', { casts })
    }
    return report(isFail(out))
  }

  // ship_haul / mine_prep are mod-side batch tools (GameActions.Composite.cs): the batching
  // happens locally in C# (one travel + one bin visit, sell/trash loop), so route straight to
  // the game MCP via safeCall (BUSY-retry) instead of sequencing wrapper steps here.
  if (name === 'ship_haul' || name === 'mine_prep') {
    const out = await safeCall(game, name, args || {})
    return { text: String(out.text || ''), isError: !!out.isError }
  }

  return { text: `未知组合工具：${name}`, isError: true }
}

// ---------------------------------------------------------------------------
// Cost optimization — deterministic morning chores run LOCALLY at day-start with
// ZERO executor model calls. Harvest/water/care are pure routine (no decision), so
// the fast model never has to spend chatStep calls assembling them; it spends its
// calls on decisions (what to build/mine/plant). This is the "morning briefing once
// a day, then local execution" pattern: the planner already fires once per game-day,
// and the chores that follow it are scripted here instead of re-queried step by step.
// Returns a summary block to feed the executor so it does not redo the chores.
// ---------------------------------------------------------------------------
function freeSlotsOf(stateText) {
  const m = String(stateText || '').match(/背包空位：(\d+)/)
  return m ? Number(m[1]) : 99
}

async function autoMorning(game, stateText) {
  const locM = (stateText || '').match(/地点：\s*([^\s（]+)/)
  const loc = locM ? locM[1] : ''
  // Only auto-run when she wakes on the farm; elsewhere let the executor decide.
  if (loc !== 'Farm' && loc !== 'FarmHouse') return ''
  const raining = /天气：\s*(下雨|雷雨)/.test(stateText || '')
  const bits = []
  const step = async (tool, a) => {
    const out = await safeCall(game, tool, a)
    bits.push(`${tool}：${String(out.text || '').replace(/\s+/g, ' ').slice(0, 110)}`)
    return out
  }
  // Free bag space before harvesting/animal collection so items aren't left on the ground or blocked.
  if (freeSlotsOf(stateText) <= 2) {
    await step('ship_haul', { dry_run: false })
    const preCheck = await safeCall(game, 'get_state', {})
    if (!preCheck.isError && freeSlotsOf(preCheck.text) <= 2) await step('auto_store', {})
  }
  if (loc !== 'Farm') await step('travel_to', { location: 'Farm' })
  // Drain unread mailbox letters (up to 4/morning) using live Farm mailbox coordinates (works on ALL farm maps).
  const mailM = String(stateText || '').match(/邮箱里有\s*(\d+)\s*封未读信件/)
  const unreadMail = mailM ? Number(mailM[1]) : 0
  if (unreadMail > 0) {
    let mb = parseMailboxCoords(stateText)
    if (!mb) {
      const f = await safeCall(game, 'get_state', {})
      if (!f.isError) mb = parseMailboxCoords(f.text)
    }
    const candidates = mb ? [mb] : [{ x: 68, y: 16 }, { x: 85, y: 20 }]
    let activeMb = null
    for (const c of candidates) {
      const probe = await safeCall(game, 'interact', { x: c.x, y: c.y })
      const pt = String(probe.text || '')
      if (!probe.isError && !/^失败[：:]/.test(pt.trimStart())) {
        if (/对话框|LetterViewer|菜单|当前界面/.test(pt)) {
          await safeCall(game, 'dialogue', {})
          await safeCall(game, 'close_menu', {})
        }
        activeMb = c
        break
      }
    }
    let readCount = activeMb ? 1 : 0
    if (activeMb) {
      const toRead = Math.min(4, unreadMail)
      for (let i = 1; i < toRead; i++) {
        const mr = await safeCall(game, 'interact', { x: activeMb.x, y: activeMb.y })
        const mt = String(mr.text || '')
        if (mr.isError || /^失败[：:]/.test(mt.trimStart())) break
        if (/对话框|LetterViewer|菜单|当前界面/.test(mt)) {
          await safeCall(game, 'dialogue', {})
          await safeCall(game, 'close_menu', {})
        }
        readCount++
      }
    }
    if (readCount > 0) bits.push(`read_mail：已读 ${readCount}/${unreadMail} 封未读信（邮箱 ${activeMb.x},${activeMb.y}）`)
    else bits.push(`read_mail：未能读到邮箱（未读 ${unreadMail} 封，候选 ${candidates.map(c => `${c.x},${c.y}`).join('/')}）`)
  }
  await step('harvest_crops', {})
  if (raining) bits.push('water_crops：今天下雨不用浇水（省体力去下矿/钓鱼）')
  else await step('water_crops', {})
  await step('care_animals', { door: raining ? 'close' : 'open' })
  // If morning harvest/eggs packed the bag nearly full, ship/store deterministically before Turn 1.
  const postState = await safeCall(game, 'get_state', {})
  if (!postState.isError && freeSlotsOf(postState.text) <= 4) {
    await step('ship_haul', { dry_run: false })
    const afterShip = await safeCall(game, 'get_state', {})
    if (!afterShip.isError && freeSlotsOf(afterShip.text) <= 2) await step('auto_store', {})
  }
  return `\n\n✅【早晨例行已本地自动完成，不用再做】${bits.join('；')}。收获/浇水/照料动物与必要清包已经做完，直接从本体今日规划推进正事（建设/下矿/采集/社区中心），别再重复这些日常。`
}

// Tools whose output is reference material rather than live action feedback: give them
// a much larger budget so the whole guide / checklists actually reach the model.
const TOOL_RESULT_LIMIT = { get_guide: 40000, bundle_info: 8000, list_chests: 8000, gift_info: 6000 }

function trimSchema(tool) {
  const desc = String(tool.description || '').split('\n')[0].slice(0, 64)
  const schema = tool.inputSchema ? JSON.parse(JSON.stringify(tool.inputSchema)) : { type: 'object', properties: {} }
  if (schema.properties && typeof schema.properties === 'object') {
    for (const p of Object.values(schema.properties)) {
      if (p && typeof p.description === 'string' && p.description.length > 42)
        p.description = p.description.slice(0, 42)
    }
  }
  return { type: 'function', function: { name: tool.name, description: desc, parameters: schema } }
}

function compactHistory(messages) {
  // Compress older bulky state-dump user messages while keeping the latest turn intact,
  // preventing multi-turn prompt bloat (~46k+ tokens) when inspecting long sessions.
  const lastUserIdx = messages.map(m => m.role).lastIndexOf('user')
  // Within a single turn the executor makes many sequential tool calls; only the LATEST
  // assistant tool_calls group needs full results. Fold every older tool result (even
  // within the current turn) so per-call prompt stays small (was ~200k tokens/turn).
  let lastGroupStart = lastUserIdx
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && Array.isArray(messages[i].tool_calls) && messages[i].tool_calls.length) { lastGroupStart = i; break }
  }
  const shrunk = messages.map((m, i) => {
    if (i > 0 && i < lastUserIdx && m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('【第 ') && m.content.length > 350) {
      const head = m.content.split('\n')[0].slice(0, 80)
      return { ...m, content: `${head}（早期状态摘要已折叠）` }
    }
    if (i > 0 && i < lastGroupStart && m.role === 'tool' && typeof m.content === 'string' && m.content.length > 600) {
      return { ...m, content: `${m.content.slice(0, 260)}...(已折叠)` }
    }
    return m
  })
  // Keep the system prompt + the most recent exchanges so context stays small and fast.
  if (shrunk.length <= HISTORY_KEEP + 1) return shrunk
  const system = shrunk[0]
  let tail = shrunk.slice(shrunk.length - HISTORY_KEEP)
  // The API requires every `tool` message to answer a preceding assistant `tool_calls`,
  // and every assistant `tool_calls` group to be fully answered. Slicing can orphan
  // either side, so prune to a valid sequence (not just leading orphans).
  for (;;) {
    while (tail.length && tail[0].role === 'tool') tail = tail.slice(1)
    const answered = new Set(tail.filter(m => m.role === 'tool').map(m => m.tool_call_id))
    const keptIds = new Set()
    let changed = false
    const next = []
    for (const m of tail) {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        if (m.tool_calls.every(c => answered.has(c.id))) {
          next.push(m)
          for (const c of m.tool_calls) keptIds.add(c.id)
        }
        else changed = true // incomplete group: drop it (and its partial results below)
      }
      else next.push(m)
    }
    const filtered = next.filter(m => m.role !== 'tool' || keptIds.has(m.tool_call_id))
    if (filtered.length !== next.length) changed = true
    tail = filtered
    if (!changed) break
  }
  while (tail.length && tail[0].role === 'tool') tail = tail.slice(1)
  return [system, ...tail]
}

// ---------------------------------------------------------------------------
// The continuous play loop.
// ---------------------------------------------------------------------------
const sessions = new Map()
let sessionSeq = 0

function pushEvent(s, type, text, extra = {}) {
  s.events.push({ seq: s.events.length, type, text, at: nowIso(), ...extra })
  if (s.events.length > 400) s.events.splice(0, s.events.length - 400)
}

// After a crash/restart the game sits at the title screen ("世界未就绪"). Load the most
// recent save automatically so play can resume without a human clicking "Load".
async function ensureWorldReady(game, s) {
  for (let attempt = 0; attempt < 5; attempt++) {
    let st
    try { st = await game.callTool('get_state', {}) }
    catch { return false }
    const txt = st?.text || ''
    if (/未就绪|标题画面|请先.*存档|没有进入存档|进入存档/.test(txt)) {
      pushEvent(s, 'progress', '游戏在标题画面，自动读取最近的存档…')
      try {
        const lr = await game.callTool('load_save', {})
        pushEvent(s, 'result', (lr?.text || '').slice(0, 160), { tool: 'load_save', isError: !!lr?.isError })
      }
      catch (e) { pushEvent(s, 'error', `读档失败：${String(e?.message || e)}`) }
      await sleep(12_000)
      continue
    }
    if (!st?.isError) return true
    await sleep(3000)
  }
  return false
}

async function runSession(s) {
  const game = createGameClient(STARDEW_URL)
  const deadline = Date.now() + MAX_MINUTES * 60_000
  let totalUsage = { prompt_tokens: 0, completion_tokens: 0 }
  try {
    await game.init()
    const allTools = await game.listTools()
    // Game tools first, then the wrapper's own composite tools (or closed-loop FSM Dispatcher tools when FSM_MODE=true).
    const tools = FSM_MODE
      ? [...FSM_TOOLS, ...allTools.filter(t => DISPATCHER_READ_TOOLS.has(t.name)).map(trimSchema), REPORT_TOOL]
      : allTools.filter(t => CORE_TOOLS.has(t.name)).map(trimSchema).concat(COMPOSITE_TOOLS).concat([REPORT_TOOL])
    pushEvent(
      s,
      'progress',
      FSM_MODE
        ? `已连接游戏（纯状态机调度模式 FSM_MODE=1），游戏侧 ${allTools.length} 个工具已收敛为 ${FSM_TOOLS.length} 台闭环状态机 + ${tools.length - FSM_TOOLS.length} 个只读/急救工具。`
        : `已连接游戏，${allTools.length} 个工具，本轮提供 ${tools.length} 个常用工具。`,
    )
    await ensureWorldReady(game, s)
    let activeSaveScope = null
    try {
      const initSt = await safeCall(game, 'get_state', {})
      const initSaveId = initSt && !initSt.isError ? parseSaveId(initSt.text) : ''
      activeSaveScope = ensureSaveScope(BOARD_DIR, initSaveId)
      if (initSaveId) pushEvent(s, 'progress', `已启用存档隔离目录：saves/${activeSaveScope.saveId}（杜绝跨档/换地形串状态）`)
    } catch {
      activeSaveScope = ensureSaveScope(BOARD_DIR, '')
    }
    const scopedMilkPailFlag = activeSaveScope.paths.milkPailFlag
    const scopedHayFlag = activeSaveScope.paths.hayFlag
    const scopedScarecrowFlag = activeSaveScope.paths.scarecrowFlag
    let cachedUnlocks = null
    let cachedUnlocksTurn = -99
    let cachedAnchors = null
    // wb2api/WorkBuddy 反代会丢弃 system 角色消息（实测 system 提示词不计入、被固定人设顶掉），
    // 但尊重 user 消息且支持 tool calling。STARDEW_FOLD_SYSTEM=1 时把 SYSTEM 指南作为首条 user
    // 消息发送（SASH++ 恒保留 systemMessage + Upper Sash + Sticky 避坑账本 + Lower Sash）。
    const systemMessage = { role: FOLD_SYSTEM ? 'user' : 'system', content: FSM_MODE ? SYSTEM_FSM : SYSTEM }
    const sash = createSashMemory({
      persistFile: activeSaveScope.paths.sashMemoryFile,
      maxEpisodes: Number(process.env.AIRI_SASH_UPPER_EPISODES || 12),
      maxLowerTurns: Number(process.env.AIRI_SASH_LOWER_TURNS || 6),
      maxFailures: Number(process.env.AIRI_SASH_MAX_PITFALLS || 10),
    })
    s.sash = sash.snapshot()
    s.fsmStats = { mode: FSM_MODE, totalCalls: 0, done: 0, precheckFail: 0, blocked: 0, partial: 0, lastFsm: null, lastCode: '' }
    const breaker = createLoopBreaker()
    const director = DIRECTOR_MODE ? createDayDirector({ ledger: createGoalLedger({ persistFile: activeSaveScope.paths.goalLedgerFile }) }) : null
    let directorCtx = { plannedDay: '', morningDoneToday: false, milkPailNeeded: existsSync(scopedMilkPailFlag), hayNeeded: existsSync(scopedHayFlag), scarecrowPlaced: existsSync(scopedScarecrowFlag) }
    let directorDayStats = null
    let directorPlannedGoals = []
    let directorPrevDay = ''
    let directorReportedDay = ''
    let lastPlannedDay = ''
    let prevTurnDay = ''
    let lastTurnMismatches = []
    let chestFullTurn = -99
    let furnaceFailTurn = -99
    let craftSearchTurn = -99
    let emptyTileTurn = -99 // use_tool 敲在空地上（机器早挪走了）：别再按旧坐标敲
    let bagHasItTurn = -99 // list_chests 找的东西背包里已经有：直接用，别再翻箱
    let bagHasItItem = ''
    // Reorg-progress tracker: which game-day she last actually did a layout action. The owner has
    // asked 3 times; without this she drifts to whatever production bottleneck feels urgent and
    // ends the day with zero construction done.
    let reorgDay = ''
    let scarecrowRecipeLockedDay = ''
    let buildFailTurn = -99
    let buildFailText = ''
    let shipFailTurn = -99
    let shipFailItem = ''
    let badSprinklerTurn = -99
    let craftSearchItem = ''
    let milkPailTurn = -99
let hayTurn = -99
  let missingToolTurn = -99
  let missingToolName = ''
  let emptyMachineTurn = -99
  let shortOreTurn = -99
  let smeltWrongMapTurn = -99
  let smithUpgradeTurn = -99
  let smithUpgradeText = ''
  let noopClearKey = ''
  let noopClearCount = 0
  let paveZeroTurn = -99
    let shopTurn = -99
    let shopText = ''
    let mineBounceTurn = -99
    let turnFailByTool = new Map()
    let deadEndMap = new Map()
    let deadEndDay = ''
    let giftLimitTurn = -99
    let tapperFailTurn = -99
    let cabinBlockTurn = -99
    s.plan = ''

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      if (s.stopped) { s.state = 'stopped'; pushEvent(s, 'progress', '已停止。'); return }
      if (Date.now() > deadline) { s.state = 'done'; pushEvent(s, 'done', `已玩约 ${MAX_MINUTES} 分钟，先到这里。`); return }
      let busPauseNotified = false
      while (!s.stopped && Date.now() <= deadline) {
        const lease = readBusPauseState()
        if (!lease.paused) break
        if (!busPauseNotified) {
          pushEvent(s, 'progress', `收到总线（${lease.by || 'agent-comm'}）暂停接管请求，先让出动作通道。`)
          busPauseNotified = true
        }
        await sleep(5000)
      }
      if (s.stopped) { s.state = 'stopped'; pushEvent(s, 'progress', '已停止。'); return }

      // Fresh state each turn; use SMAPI diff=true on 2 out of 3 turns after turn 1 to cut prompt bloat.
      let state
      const useDiff = !FSM_MODE && !DIRECTOR_MODE && turn > 1 && (turn % 3 !== 1)
      try { state = await game.callTool('get_state', useDiff ? { diff: true } : {}) }
      catch (e) {
        s.disconnectStreak = (s.disconnectStreak || 0) + 1
        pushEvent(s, 'error', `读状态失败：${String(e?.message || e)}`)
        if (s.disconnectStreak >= 3) {
          // Game appears down (crash/closed). Wait for it to return and auto-resume rather
          // than stopping permanently; only give up after RECONNECT_WAIT_MS or a stop.
          pushEvent(s, 'progress', '游戏连接断开（可能崩溃/重启），等它恢复后自动继续…')
          const back = await waitForGame(game, s)
          if (!back) { s.state = 'error'; s.error = '游戏连接断开'; writeIntent(false); pushEvent(s, 'done', '游戏长时间未恢复，先停下。'); return }
          s.disconnectStreak = 0
          pushEvent(s, 'progress', '游戏已恢复，继续玩。')
        }
        await sleep(2000); continue
      }
      s.disconnectStreak = 0
      if (state.isError) { pushEvent(s, 'error', state.text.slice(0, 200)); await sleep(1500); continue }

      // Strategic planning: on each new game-day (and at session start) the stronger
      // brain model reviews the farm and lays out a prioritized plan for the executor.
      const day = parseDay(state.text)
      let morningBlock = ''
      if (DIRECTOR_MODE) {
        if (day && day !== directorPrevDay) {
          if (directorDayStats && directorDayStats.steps > 0 && directorReportedDay !== directorDayStats.day) { appendDayReport(BOARD_DIR, directorDayStats); directorReportedDay = directorDayStats.day }
          directorPrevDay = day
          try { const b = await game.callTool('get_board', {}); if (b.text && !b.isError) { s.board = b.text; writeSharedBoard(b.text) } } catch {}
          try { const m = await autoMorning(game, state.text); if (m) { s.morningDoneDay = day; const f = await game.callTool('get_state', {}); if (f && !f.isError) state = f } } catch {}
          const ps0 = parseStardewState(state.text)
          let needsMachineReorg = false, hasSilo = /筒仓|Silo/i.test(s.board || ''), cropRect = null, pathRect = null
          try { const fl = await safeCall(game, 'get_farm_layout', {}); if (!fl.isError && fl.text) { needsMachineReorg = /被围死的机器|零散孤立/.test(fl.text); if (/筒仓|Silo/i.test(fl.text)) hasSilo = true } } catch {}
          try { const mp = await safeCall(game, 'farm_master_plan', {}); if (!mp.isError && mp.text) { const parseR = re => { const m = mp.text.match(re); return m ? { x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) } : null }; cropRect = parseR(/(?:种植区|菜田|crop)[^\n]*?\((\d+),(\d+)\)\s*-\s*\((\d+),(\d+)\)/i); pathRect = parseR(/(?:道路|主干道|path)[^\n]*?\((\d+),(\d+)\)\s*-\s*\((\d+),(\d+)\)/i) } } catch {}
          directorCtx = { plannedDay: '', morningDoneToday: Boolean(day && s.morningDoneDay === day), milkPailNeeded: existsSync(MILK_PAIL_FLAG), hayNeeded: existsSync(HAY_FLAG), scarecrowPlaced: existsSync(SCARECROW_FLAG), festivalToday: /今天是.*节|节日开始|Festival/i.test(s.board || ''), needsMachineReorg, hasSilo, cropRect, pathRect }
          directorDayStats = createDayStats(day, ps0.gold)
        }
        if (!directorDayStats) directorDayStats = createDayStats(day || 'T'+turn, parseStardewState(state.text).gold)
        const dRes = await runDirectorStep({
          turn, stateText: state.text, boardText: s.board || '', director, breaker, ctx: directorCtx, dayStats: directorDayStats, plannedGoals: directorPlannedGoals,
          callPlannerModel: PLANNER_ENABLED ? (msgs => callBrain(msgs[0].content)) : null,
          callTieBreakModel: process.env.DEEPSEEK_API_KEY ? (async msgs => (await chatStep(msgs, [])).message?.content || '') : null,
          runFsm: async (fsm, fsmArgs, ps) => runFsmSkill(fsm, fsmArgs, { callTool: (tn, ta) => callGameTool(game, tn, ta, { skipVerify: true }), boardDir: BOARD_DIR, turn, day, hour: ps.hour, morningDoneToday: Boolean(day && s.morningDoneDay === day), onMilkPailNeeded: () => { try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(MILK_PAIL_FLAG, String(Date.now())); directorCtx.milkPailNeeded = true } catch {} }, onMilkPailObtained: () => { try { if (existsSync(MILK_PAIL_FLAG)) unlinkSync(MILK_PAIL_FLAG); directorCtx.milkPailNeeded = false } catch {} }, onHayNeeded: () => { try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(HAY_FLAG, String(Date.now())); directorCtx.hayNeeded = true } catch {} }, onHayObtained: () => { try { if (existsSync(HAY_FLAG)) unlinkSync(HAY_FLAG); directorCtx.hayNeeded = false } catch {} }, onScarecrowPlaced: () => { scarecrowRecipeLockedDay = ''; try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(SCARECROW_FLAG, String(Date.now())); directorCtx.scarecrowPlaced = true } catch {} }, onScarecrowRecipeLocked: () => { scarecrowRecipeLockedDay = day }, onReorgDone: () => { reorgDay = day } }),
        })
        directorPlannedGoals = dRes.plannedGoals
        if (!dRes.idle && dRes.fsr) {
          s.totalActions++
          s.fsmStats.totalCalls++; s.fsmStats.lastFsm = dRes.fsr.fsm; s.fsmStats.lastCode = dRes.fsr.status + ':' + dRes.fsr.code
          if (dRes.fsr.status === FSM_STATUS.DONE) s.fsmStats.done++; else if (dRes.fsr.status === FSM_STATUS.PRECHECK_FAIL) s.fsmStats.precheckFail++; else if (dRes.fsr.status === FSM_STATUS.BLOCKED) s.fsmStats.blocked++; else s.fsmStats.partial++
          pushEvent(s, 'action', dRes.decision.action.goalId + ' -> ' + dRes.fsr.fsm, { tool: dRes.fsr.fsm, args: dRes.decision.action.args })
          pushEvent(s, 'result', (dRes.fsmOut?.text || '').slice(0, 300), { tool: dRes.fsr.fsm, isError: dRes.fsmOut?.isError })
          if (dRes.brk?.waitForGame) await waitForGame(game, s); else if (dRes.brk?.backoffMs) await sleep(dRes.brk.backoffMs)
        }
        s.turns = turn
        pushEvent(s, 'turn', '第 ' + turn + ' 轮（Director）：' + (dRes.decision?.action?.goalId || 'IDLE'), { turn, actions: dRes.idle ? 0 : 1 })
        await sleep(TURN_GAP_MS); continue
      }
      if (day && day !== lastPlannedDay) {
        lastPlannedDay = day
        // Refresh the shared information board each game-day (calendar/festivals/birthdays/CC gaps/
        // building-material gaps) and write it to the shared file so AIRI's main body reads the same
        // board. Done here independent of the planner toggle, so the board stays fresh regardless.
        try {
          const b = await game.callTool('get_board', {})
          if (b.text && !b.isError) { s.board = b.text; writeSharedBoard(b.text) }
        } catch { /* ignore */ }
        pushEvent(s, 'progress', `新的一天（${day}），刷新共享信息板，本体大脑正在审视全局、制定今日规划…`)
        s.plan = await planWithBrain(game, s, state.text)
        if (s.plan) pushEvent(s, 'plan', s.plan)
        log(`planner day=${day} enabled=${PLANNER_ENABLED} planLen=${(s.plan || '').length} :: ${(s.plan || '(empty)').replace(/\n/g, ' ').slice(0, 160)}`)
        // Cost optimization: run the deterministic morning chores locally (zero model calls),
        // then refresh state so the executor's first turn sees the post-chore farm.
        try {
          morningBlock = await autoMorning(game, state.text)
          if (morningBlock) {
            s.morningDoneDay = day
            pushEvent(s, 'progress', '早晨例行（收获/浇水/照料动物）已本地自动完成，执行模型直接推进规划正事。')
            // autoMorning runs care_animals locally (not in the executor tool loop), so catch the
            // milk-pail bottleneck here too — otherwise the morning milking report never nudges.
            if (/需要挤奶桶/.test(morningBlock)) {
              milkPailTurn = turn
              try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(MILK_PAIL_FLAG, String(Date.now())) } catch {}
            }
            const fresh = await game.callTool('get_state', {})
            if (fresh && !fresh.isError) state = fresh
          }
        } catch (e) { log(`autoMorning skipped: ${String(e?.message || e)}`) }
      }
      const planBlock = s.plan ? `\n\n${s.plan}` : ''
      // Mine-combat prediction: if in the mine, attach the predictor's fresh danger tiles so
      // the playing model steps around where monsters are about to move (no-damage kills).
      let dangerBlock = ''
      if (inMineText(state.text)) {
        const dz = readCombatDanger()
        if (dz.fresh) {
          const list = dz.tiles.map(t => `(${t.x},${t.y})`).join(' ')
          dangerBlock = `\n\n⚠【战斗预测·危险格】预测员 DeepSeek 判断这些格子接下来会被怪物踩到/打到，千万别站上去：${list}。打架前先 get_monsters 看清怪物，站到危险格之外、保持安全距离(>=3格)再挥武器，砍完就退，目标是无伤杀敌。依据：${dz.reasoning.slice(0, 120)}`
        }
      }
      // Loot monetization nudge: she tends to hoard fish/junk instead of selling. If the
      // backpack holds trash or lots of fish, or is nearly full, push her to ship/trash now.
      let lootBlock = ''
      {
        const inv = (state.text.match(/## 背包[\s\S]*?(?=\n## |\n穿戴|$)/) || [''])[0]
        const trash = (inv.match(/湿透的报纸|破损的\s*CD|破损的眼镜|垃圾|浮标|Joja\s*可乐|咀嚼洁齿棒/g) || []).length
        const fish = (inv.match(/鲈鱼|鲢鱼|鲤鱼|鲶鱼|鳗鱼|沙丁鱼|金枪鱼|大比目鱼|鳀鱼|鲱鱼|西鲱|大头鱼|小嘴|河鲈|太阳鱼|鲑鱼|虹鳟|狗鱼|虎纹鳟|凌晨鱼|冰柱鱼|岩浆鳗|蛇齿单线鱼|海参|章鱼|鱿鱼|墨鱼|螃蟹|龙虾|虾|牡蛎|蚌|蛤|鸟蛤|海胆|海参/g) || []).length
        const freeM = state.text.match(/背包空位：(\d+)/)
        const free = freeM ? Number(freeM[1]) : 99
        if (trash > 0 || fish >= 4 || free <= 6) {
          const parts = []
          if (trash > 0) parts.push(`背包里有 ${trash} 样钓鱼垃圾（湿透报纸/破损CD/破损眼镜/垃圾等），trash_item 扔掉或放回收机`)
          if (fish >= 4) parts.push(`囤了 ${fish} 条鱼，ship_items 放进出货箱(88,18)卖钱（渔夫+25%），别囤着`)
          if (free <= 6) parts.push(free <= 2 ? `背包已经满/几乎满（空位仅 ${free} 格），必须立刻清理否则收不了物品` : `背包只剩 ${free} 个空位，快满了`)
          const urgentTag = free <= 2 ? '🛑【背包已满，立刻先清格再干别的】' : '💰【先变现清背包】'
          lootBlock = `\n\n${urgentTag}${parts.join('；')}。顺序：①立刻调 ship_haul({dry_run:false}) 出货变现+扔钓鱼垃圾；②非卖品/材料调 auto_store({}) 或 tidy_backpack({}) 存箱（若箱子都 36/36 满就先 craft 宝箱再 place_item 放地上存）；③CC【留着】的别卖。腾出空间再继续干活。`
        }
      }
      // Chest-full nudge: fires for 2 turns after a store_items "箱子满了" failure. Her chests
      // are packed with low-value junk (树液×142/初级肥料×53/苔藓…) so mine loot can't be stored.
      let chestFullBlock = ''
      if (turn - chestFullTurn >= 1 && turn - chestFullTurn <= 2) {
        chestFullBlock = `\n\n📦【箱子满了，先清垃圾变现再存】刚 store_items 报箱子满(36/36)——箱子里囤了大量低值杂物(树液/初级肥料/苔藓/绿藻/白藻等)占着格子，战利品存不进。①调 ship_haul 一次把鱼/作物/蛋/工匠品出货变现+扔钓鱼垃圾（dry_run 可预览）；②树液/肥料/苔藓这类低值杂物 trash_item 扔掉，或 craft 宝箱(50木材)扩容分类存放；③建设材料(矿/锭/硬木)留着别卖。清出空间再存战利品，别反复 store_items 撞满箱。`
      }
      // Furnace-loop nudge: she keeps bare-interacting EMPTY furnaces (~30× wasted calls) instead
      // of using smelt. Fires for 2 turns after an interact "熔炉是空的" failure to redirect to smelt.
      let furnaceBlock = ''
      if (turn - furnaceFailTurn >= 1 && turn - furnaceFailTurn <= 2) {
        furnaceBlock = `\n\n🔥【别再 interact 空熔炉了，用 smelt】刚 interact 熔炉报「是空的」——空炉没有锭可收，反复点它只会刷失败浪费调用。要炼锭直接调 smelt 工具（自动找熔炉+装 5 矿石+1 煤+等待+收锭，缺煤会告诉你去取煤）；要收成品先确认炉里有锭（get_state 附近物体看熔炉状态）。矿石不够 5 个就先挖/取齐再 smelt。别再用光手 interact 点空炉。`
      }
      // Craft-search nudge: she searched chests for an item that doesn't exist yet (never crafted).
      // Redirect from repeated list_chests to gathering the recipe materials and crafting it.
      let craftSearchBlock = ''
      if (turn - craftSearchTurn >= 1 && turn - craftSearchTurn <= 2) {
        craftSearchBlock = `\n\n🛠️【别翻箱找「${craftSearchItem}」了，它还没做，去 craft】刚 list_chests 报这样东西「还没做/没买」——箱子里背包里都没有，反复翻箱只会刷失败。正确做法：看报错给的配方→get_state 看背包已有哪些材料→只补缺的那几样（缺木材砍树 clear_area include_trees / 缺铜锭铁锭 smelt 矿石 / 缺石头矿洞敲 / 缺煤敲煤节点）→材料齐了直接 craft（成品默认进背包）→place_item 摆好。例如采集器 Tapper＝40木材+2铜锭，差 1 木 1 铜锭就去砍 1 棵树 + smelt 5 铜矿石，凑齐立刻 craft，别再 list_chests 找一个不存在的东西。`
      }
      // Milk-pail nudge: cows ready to milk but no pail blocks animal products → CC Pantry animal
      // bundle + cheese artisan income. Get the pail (find in chest or buy at Marnie) to unblock.
      let milkPailBlock = ''
      if (turn - milkPailTurn >= 1 && turn - milkPailTurn <= 3) {
        milkPailBlock = `\n\n🥛【牛能收奶了，先搞到挤奶桶——这是动物产品→社区中心温室→工匠收入的关键卡点】care_animals 报好几头牛「可以收奶，需要挤奶桶」但你没桶收不了奶。①先 list_chests 找「挤奶桶」(可能早买了存箱里)→take_items 取到背包；②箱子里没有就 travel_to AnimalShop(Marnie 牧场,在 Forest)→open_shop→buy 挤奶桶(1000g,你钱够)；③有了桶每天 care_animals 自动收奶→牛奶 ship_items 卖或 interact(item=牛奶)放奶酪机做奶酪(工匠品更赚)→奶酪交社区中心茶水间动物包+工匠包。同理剪羊毛要剪刀(Marnie 买)。别让牛天天「可以收奶」却收不了——挤奶桶是解锁动物产品线和温室进度的第一步，今天就把桶搞到。`
      }
      // Hay-shortage nudge: care_animals reports "筒仓和背包里的干草都不够" while hay sits in a
      // chest on the farm → she wastes turns re-running care_animals. Redirect to fetch hay.
      let hayBlock = ''
      // Shop-closed nudge: travel_to / open_shop / upgrade_tool hit a closed door, so redirect to shop_hours.
      let shopBlock = ''
      if (turn - shopTurn >= 1 && turn - shopTurn <= 2) {
        shopBlock = `\n\n🕒【刚撞上营业时间/店关门】${shopText}——先调 shop_hours 看每家店现在开没开、还差多久，然后改日程：没开就先去干别的（下矿/务农/采集/送礼），别在门口等、也别反复 travel_to 撞同一个门。`
      }
      // Mine-bounce nudge: travelled to the mine first, then explore_mine refused (no gear / bad elevator floor).
      // Repeat-fail guard: same tool failing 3+ times in one turn (e.g. list_chests one item at a time) = she is thrashing.
      let repeatFailBlock = ''
      {
        let worstTool = ''
        let worstCount = 0
        for (const [tool, count] of turnFailByTool.entries()) {
          if (count > worstCount) { worstCount = count; worstTool = tool }
        }
        if (worstCount >= 3) {
          repeatFailBlock = `\n\n⛔【本轮 ${worstTool} 已连续失败 ${worstCount} 次——停下来换办法】别再拿同样的参数撞同一个工具。先读上一条失败原因：缺东西→去挖/去买/去 craft（list_chests 查一次就够，别一个物品一个物品翻）；找不到位置→先 get_state 或 get_farm_layout 看真实坐标；营业时间→shop_hours。换一个能推进的动作，或者如实说明卡在哪。`
        }
      }
      // Dead-end cache: same tool+args failed 2+ times today => stop retrying that exact path.
      let deadEndBlock = ''
      {
        const fresh = String(day || '')
        if (fresh !== deadEndDay) { deadEndMap.clear(); deadEndDay = fresh }
        const worst = [...deadEndMap.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1])[0]
        if (worst) {
          const [tool, target] = String(worst[0]).split('|')
          deadEndBlock = `\n\n🚫【今天这条路已经走不通】${tool} 用同一参数（${String(target).slice(0, 60)}）已经失败 ${worst[1]} 次——别再试了。换目标/换办法（缺材料→挖或买；没位置→get_farm_layout 看真坐标；没开门→shop_hours 改日程），或者如实说明卡在哪。`
        }
      }
      let mineBounceBlock = ''
      if (turn - mineBounceTurn >= 1 && turn - mineBounceTurn <= 2) {
        mineBounceBlock = `\n\n⛏️【下矿别先 travel_to Mine】直接调 explore_mine({ levels: 5, start_level: 80/40/1 })：火石英/金矿传 80、铁矿传 40，别传 >6 层以免超时；进洞前确认包里留够 ≥10 格空位。`
      }
      if (turn - hayTurn >= 1 && turn - hayTurn <= 3) {
        hayBlock = `\n\n🌾【干草不够，先去箱子里取干草再喂】care_animals 报「筒仓和背包里的干草都不够，食槽没喂满」——动物饿着不掉好感但产不出东西。①list_chests 干草 看哪个箱子有（常见 Farm (65,28)）；②travel_to 那个地点→take_items 干草（按动物数×2 取，比如 8 只取 16，留几份备用）；③再 care_animals 一次把食槽喂满。长期办法：割草存筒仓（clear_area 割草/镰刀割）或建筒仓 build Silo（100g+100石头+10粘土+5铜锭）。别反复 care_animals 空手撞同一个「干草不够」。`
      }
      // Empty-tile nudge: use_tool reported "空地→空地" = there is no machine there (it was already
      // moved). She kept mining stale coordinates from the plan, burning a whole day. Re-point her at
      // the live farm layout instead.
  
    let noopClearBlock = ''
    if (noopClearCount >= 2 && noopClearKey) {
      noopClearBlock = `\n\n🧹【这块地已经清空了，别再扫同一片】你已经连续 ${noopClearCount} 次对区域 ${noopClearKey} 调清地工具，返回「区域内没有可以清理的东西」——这是空转，白花调用。改做正事：①farm_master_plan 看整场哪块还有障碍（它会报每区剩多少树/杂草/石头）②换到还没清的区 ③没得清就去 till/plant/pave/下矿。`
    }
    let paveZeroBlock = ''
    if (paveZeroTurn >= 0 && turn - paveZeroTurn >= 1 && turn - paveZeroTurn <= 2) {
      paveZeroBlock = `\n\n🧱【刚才铺路 0 格 = 那条行/列被占】别再用 pave_rect 逐行碰运气，直接调 **pave_path({x1,y1,x2,y2,width:1,path_item:"木头小径"})** 自动挑选区内空位最多的整行/整列铺过去！\n`
    }
    const tapperBlock = (turn - tapperFailTurn >= 1 && turn - tapperFailTurn <= 4)
      ? `\n\n🌲【apply_tappers 冷却中：刚刚连续 8 棵走不到/装不上】别原地重复试或跨图碰运气 apply_tappers！先推进别的正事（矿洞/送礼/清田/pave_path/出货），或先用 clear_area 清掉目标树旁杂物再装。\n`
      : ''
    const cabinBlock = (turn - cabinBlockTurn >= 1 && turn - cabinBlockTurn <= 3)
      ? `\n\n🏠【刚刚 place_item 撞上 Cabin 建筑占地/门口】y=36..40 有 Cabin 房屋占地，别再手猜 y=36..40 坐标！若想在工匠区摆多台机器，直接调 rearrange_machines({x1:72,y1:41,x2:82,y2:48,max_move:12}) 一次性避开房屋摆到下方空地。\n`
      : ''
    let emptyTileBlock = ''
      if (turn - emptyTileTurn >= 0 && turn - emptyTileTurn <= 2) {
        emptyTileBlock = `\n\n⛏️【那一格是空地，没有机器可敲——别再用旧坐标】use_tool 报「目标从"空地"变为"空地"」= 那儿什么都没有（机器早就挪走了）。旧计划里的坐标已经过期。正确做法：get_farm_layout 看 LIVE 的【被围死的机器】和【零散孤立的机器】两行实际坐标，只敲那上面列出来的格；如果已经写着「机器都有站位，没被围死」就直接做下一段施工（把零散机器 place_item 归位成排 / 铺路 / 换优质洒水器），别在空地上一遍遍挥镐。`
      }
      // Bag-has-it nudge: list_chests said the item is already in the backpack — stop searching.
      let bagHasItBlock = ''
      if (turn - bagHasItTurn >= 0 && turn - bagHasItTurn <= 2) {
        bagHasItBlock = `\n\n🎒【「${bagHasItItem}」背包里已经有了，别再翻箱子】刚 list_chests 就报了「背包里有 N 个——直接 place_item/use 即可」。翻箱找不到不是 bug，是它本来就在身上。现在就用手上的：要摆就 place_item 传这个物品名+坐标；要交就 donate_bundles；要出货就 ship_items；要用就直接用。别再一次次 list_chests 刷失败。`
      }
      // Reorg-skip nudge: it's afternoon and she hasn't touched the farm layout today at all —
      // she drifted into production/shopping. Push one concrete construction step now.
      let reorgBlock = ''
      {
        const hour = parseClockHour(state.text)
        if (hour >= 12 && day && reorgDay !== day && turn >= 2) {
          reorgBlock = `\n\n🏗️【今天到现在还没动过农场布局——主人明确要求优先改造，别让这一天又只剩生产】你从早上到现在做的都是生产/买卖/下矿，一块机器没挪、一格路没铺。现在立刻做一段施工（不用等全部材料齐）：①get_farm_layout 看 LIVE 的【零散孤立的机器】和【被围死的机器】→ 逐台 use_tool(pickaxe) 敲回背包 → place_item 摆进机器区 x45-54,y22-29 成排留缝；②没机器可挪就铺路：craft Wood Path/Stone Path（石头木材都够）→ place_item 从农舍门(81,18)铺到出货箱/机器区/田边；③再不行就 place_sprinklers 或回收重叠的普通洒水器。**今天必须落地至少一段，做完 get_farm_layout 自检再回去搞生产。**`
        }
      }
      // Stamina-discipline nudge (owner m44410: "今天剩余体力接近满的，极大浪费了这身体力").
      // Afternoon with a nearly full stamina bar means she is idling — push her to spend it on building/mining.
      let staminaBlock = ''
      {
        const hour2 = parseClockHour(state.text)
        const sm = state.text.match(/体力[：:]\s*(\d+)\s*\/\s*(\d+)/)
        if (sm && hour2 >= 14 && Number(sm[1]) / Math.max(1, Number(sm[2])) > 0.65) {
          staminaBlock = `\n\n💪【体力还剩下 ${sm[1]}/${sm[2]}（下午了还这么满＝今天在浪费体力，主人明确不满意）】现在立刻把这身体力花在有产出的事上，按顺序挑：①施工：farm_master_plan 读施工图 → clear_zone 清一块地 / prepare_field 修田 / pave_rect 铺路（体力是清地修田的主要成本）；②下矿：explore_mine（带够食物，矿洞里体力最值钱）；③砍树清杂物：clear_farm 或 clear_zone（收木材＝铺路/工匠材料）。别把这管体力带进被窝——今天至少花掉一半再收工。`
        }
      }
      // Spring planting window (goal: 100万G — the first days of spring decide the whole year's income).
      let springBlock = ''
      {
        const sd = state.text.match(/时间[：:]\s*第\s*\d+\s*年\s*(春|夏|秋|冬)\s*(\d{1,2})\s*日/)
          || state.text.match(/第\s*\d+\s*年\s*(春|夏|秋|冬)\s*(\d{1,2})\s*日/)
        const season = sd ? sd[1] : ''
        const dayNo = sd ? Number(sd[2]) : 0
        if (season === '春' && dayNo <= 3) {
          springBlock = `\n\n🌱【春播窗口·春${dayNo}】春季开头几天决定整年收入：先把钱变成会生长的资产，别把白天花在杂事上。顺序：①shop_hours 看皮埃尔杂货店开门时间（09:00-17:00，周三休）→travel_to SeedShop→buy 种子（土豆/防风草/花椰菜等，按现有田面积买够，留 1000g 现金）②farm_master_plan 读田的 LIVE 坐标→prepare_field 整块田 ③plan_sprinkler_grid 按网格 / place_sprinklers 摆洒水器 ④plant_seeds 种满 ⑤water_crops（洒水器覆盖的不用浇）。种完再考虑下矿/送礼/CC。`
        }
      }
      // 缺的那点要在背包里凑齐（清点→补缺口→一次取够），别一遍遍 list_chests。
      let buildBlock = ''
      if (turn - buildFailTurn >= 1 && turn - buildFailTurn <= 2) {
        const short = (buildFailText.match(/需要\s*([^\n]*?)工期/) || [])[1] || ''
        buildBlock = `\n\n🧱【建造材料必须随身，按缺口去补，别翻箱】刚 build 失败是因为材料要在**背包**里（箱子里的不算）。需求：${short ? short.trim().slice(0, 120) : '看提示里的清单'}。做法：①get_state 清点背包里石头/粘土/铜锭各几个；②对照需求算缺多少——**缺粘土**：crack_geodes 砸晶球 或 锄地(Clay 大量来自 HoeDirt 锄地时层石) 或 挖矿掉；**缺石头**：矿洞 clear_area/敲石头，或买；**缺铜锭**：铜矿石 smelt 炼（5矿+1煤=1锭）；③背包格子不够先 ship_haul 清一轮腾空位，再 take_items 一次取够；④凑齐立刻 travel_to ScienceHouse → build。别再用 list_chests 找「有没有」——问题不是有没有，是数量不够。`
      }
      // Unsellable item nudge: 唱歌的石头 之类是特殊物品，永远不能出货，别再试 ship_items。
      let shipFailBlock = ''
      if (turn - shipFailTurn >= 1 && turn - shipFailTurn <= 2) {
        shipFailBlock = `\n\n🚫【「${shipFailItem || '这个东西'}」不能出货，别卖了】ship_items 报「不能出货」的特殊/任务物品（唱歌的石头之类）永远卖不进箱子。存进箱子(store_items)或留着等任务/收集用，不要再 ship_items 它；变现走 ship_haul（它自己会跳过不能卖的）。`
      }
      // Bad-sprinkler nudge: don't fill gaps with normal sprinklers (overlap + misses = owner's complaint).
      let badSprinklerBlock = ''
      if (turn - badSprinklerTurn >= 1 && turn - badSprinklerTurn <= 2) {
        badSprinklerBlock = `\n\n💧【别再零散插普通洒水器了——这正是主人抱怨的重叠/漏浇】刚那只洒水器才浇到 1~2 格耕地，说明是在往缝里乱塞。正确做法：①普通洒水器只浇上下左右 4 格，零散摆必然重叠又漏浇；②先 plan_sprinkler_grid(tier:"quality") 拿到优质款网格中心坐标（间距3、偏移1，一块块严丝合缝零重叠零漏浇），**只按那些中心坐标摆**；③普通款别再用：use_tool(pickaxe) 敲回来收进箱子，材料够了 craft Quality Sprinkler（1铁锭+1金锭+1精炼石英；金锭/火水晶在矿洞80+层，铁锭 smelt 铁矿）再按网格摆；④实在要先保浇水，就 place_sprinklers 让它按最大新覆盖位批量摆，别手动一个个试。`
      }
      // Gift daily-limit nudge: stop re-gifting someone already gifted today (wasted calls).
      let giftLimitBlock = ''
      if (turn - giftLimitTurn >= 1 && turn - giftLimitTurn <= 2) {
        giftLimitBlock = `\n\n🎁【每人每天只能送 1 次礼，送过就换人】刚 give_gift 报「今天已经给 X 送过礼了」——这是游戏规则不是 bug。送礼前先 gift_info 看这人「今天还没送/已送」+本周次数(每周 2 次,生日不限)：今天送过的就换另一个还没送的人，或明天再送，别反复给同一人刷失败。生日当天送最爱效果 x8 优先安排。`
      }
      // Weapon-upgrade nudge: BestWeapon auto-swings the best sword in the bag, but she never
      // BUYS upgrades — she mines floor 48 still on the floor-20 钢制轻剑 with 4000g idle. When
      // she has gold + a weak sword + no strong one + mining context, push a guild purchase.
      let weaponBlock = ''
      {
        const goldM = state.text.match(/金钱：(\d+)g/)
        const gold = goldM ? Number(goldM[1]) : 0
        const gearText = state.text
        const weak = (gearText.match(/钢制轻剑|生锈的剑|木剑|铁制短剑|水晶匕首/) || [])[0]
        const strong = /弯刀|双刃大剑|圣堂之刃|骨剑|钢刀|黑曜石之刃|熔岩武士刀|海王星大剑|圣剑|铅制棒|铁头棒/.test(gearText)
        const miningCtx = inMineText(state.text) || /下矿|矿洞|explore_mine|深层|采矿/.test(planBlock + state.text.slice(0, 1500))
        if (gold >= 1500 && weak && !strong && miningCtx) {
          weaponBlock = `\n\n⚔【武器该升级了】你有 ${gold}g 却还在用「${weak}」，深层矿洞怪狠、打不动就多挨打。冒险者公会（矿洞入口旁 Mountain，14:00~02:00 开门，需先进过矿洞触发马龙剧情）按你到过的最深矿层解锁更好的剑：弯刀 1500g(25层) / 双刃大剑 2000g(45层) / 圣堂之刃 4000g(55层) / 骨剑 6000g(75层)。下深层前先 travel_to Mountain → AdventureGuild → open_shop → buy 买把更好的（钱够就买解锁里最贵的），BestWeapon 会自动挥背包里最好的那把。武器越好杀得越快、挨打越少。`
        }
      }
      // Crop-protection nudge: crows eat unprotected crops every day (a blueberry already died).
      // The planner ranks scarecrow low (obj4) so she keeps deferring it; push it every farm turn
      // until one is actually crafted/placed (persisted flag stops the nudge for good).
      let scarecrowBlock = ''
      if (!existsSync(SCARECROW_FLAG) && /地点：\s*Farm/.test(state.text) && /作物/.test(state.text) && !inMineText(state.text)) {
        scarecrowBlock = `\n\n🌾【作物没保护，乌鸦在啄】你的田还没放稻草人，乌鸦每天会啄掉作物（已经有蓝莓被啄死了）。现在 craft Scarecrow（50木材+1煤炭+20纤维，耕种1级就会）→ place_item 摆到田中央，1~2 个就罩住整片田（每个罩周围约 8 格半径≈248 格）。先把这个做了再继续别的——保收成比多交一个收集包急。做完稻草人这个提醒就不再出现。`
      }
      // Shared-board highlight: upcoming festivals/birthdays so the executor never misses them
      // (the full board — CC gaps / building-material gaps — is in the plan + get_board on demand).
      let boardBlock = ''
      if (s.board) {
        const fest = (s.board.match(/【近期节日】\n([^\n]*)/) || [])[1] || ''
        const bday = (s.board.match(/【近期生日】\n([^\n]*)/) || [])[1] || ''
        const bits = []
        if (fest && !fest.includes('无')) bits.push(`节日：${fest.trim()}`)
        if (bday && !bday.includes('无')) bits.push(`生日：${bday.trim()}`)
        if (bits.length) boardBlock = `\n\n📅【共享信息板提醒】${bits.join('；')}。今天有节日就去参加(festival enter→greet→start)，有生日就送礼(give_gift，生日送最爱x8)。社区中心缺什么/建筑还差多少材料随时 get_board 看完整板（AIRI 本体也看同一块板，信息互通）。`
      }
      // 工程师改造任务板（持久文件，主人/AIRI 本体下的分区改造任务，优先于日常惯例；不被 writeSharedBoard 覆盖）
      let engineerTaskBlock = ''
      try {
        const tf = join(BOARD_DIR, 'engineer-tasks.md')
        if (existsSync(tf)) {
          const txt = readFileSync(tf, 'utf8').trim()
          if (txt) engineerTaskBlock = `\n\n🛠【工程师改造任务板——主人明确要求，优先执行】\n${txt.slice(0, 3000)}\n（每天领一段推进别一天贪多；每步完成 get_farm_layout 体检确认；机器放置已收紧护栏：正交相邻留站位、别堵死已有机器；主人旁观要看前后对比。）`
        }
      } catch { /* ignore */ }
      const verifyFailBlock = verifyFailNote ? `\n\n🧾${verifyFailNote}` : ''
      verifyFailNote = ''
      const missingToolBlock = (turn - missingToolTurn >= 1 && turn - missingToolTurn <= 3)
      ? `\n\n🔧【${missingToolName}不在你身上——真丢了，别再试】\n  • 星露谷工具买不到、铁匠只能升级你已有的，upgrade_tool 再试也不会成功\n  • 这轮先干不依赖它的活：浇水/收机器/照料动物/钓鱼/送礼/锄地/铺路；下矿和砍树先停\n  • 工程师会在你睡觉落盘后补发（restore_tools），明天再看 tool_status 确认\n`
      : ''
    const emptyMachineBlock = (turn - emptyMachineTurn >= 1 && turn - emptyMachineTurn <= 2)
      ? '\n\n⚙️【机器都是空的/没产物】刚才收 0 样、0 台在加工——别反复 collect_machine_products。要么用 smelt_all 或 interact 带材料装炉，要么先去干别的；装完等 MinutesUntilReady 归零再来收。\n'
      : ''
    const shortOreBlock = (turn - shortOreTurn >= 1 && turn - shortOreTurn <= 2)
      ? '\n\n⛏️【矿石差几个别硬试】每炉要 5 个同种矿石，不够就别反复 smelt/smelt_all。item_index 看清差额 → 去矿洞挖够（explore_mine 顺手挖）或换别的能炼的矿。\n'
      : ''
    const smeltWrongMapBlock = (turn - smeltWrongMapTurn >= 1 && turn - smeltWrongMapTurn <= 2)
      ? '\n\n🔥【这里没有熔炉，别原地反复 smelt】熔炉都在农场机器区。先 travel_to Farm → 走到熔炉旁 smelt；缺熔炉就先 craft Furnace(20铜矿石+25石头) 再 place_item。\n'
      : ''
    const smithUpgradeBlock = (turn - smithUpgradeTurn >= 1 && turn - smithUpgradeTurn <= 3)
      ? '\n\n🛠️【铁匠升级别用 buy，用 upgrade_tool】你刚才在 ClintUpgrade 界面买升级工具失败了（那界面只认“工具在手 + 5 个锭 + 钱”，你缺锭）。正确做法：①先在农场熔炉 smelt 够 5 个同种锭（铁锭你现在背包0、箱子3个——take_items 取出来再 smelt 补到5）②回铁匠铺用 upgrade_tool({tool:"pickaxe"})，它会自动校验并下单。别再 interact→dialogue(1)→buy 循环。\n'
      : ''
    const parsedState = parseStardewState(state.text)
    if (turn - cachedUnlocksTurn >= 2 || !cachedUnlocks) {
      cachedUnlocksTurn = turn
      try {
        const uRes = await safeCall(game, 'farm_unlocks', {})
        if (uRes && !uRes.isError) cachedUnlocks = parseUnlocksJson(uRes.text) || cachedUnlocks
        if (cachedUnlocks) {
          try { writeFileSync(activeSaveScope.paths.unlockStateFile, JSON.stringify(cachedUnlocks, null, 2), 'utf8') } catch {}
        }
      } catch { /* older mod fallback */ }
      if (!cachedAnchors && parsedState.location === 'Farm') {
        try {
          const aRes = await safeCall(game, 'farm_anchors', {})
          if (aRes && !aRes.isError) cachedAnchors = parseAnchorsJson(aRes.text) || cachedAnchors
        } catch { /* older mod fallback */ }
      }
    }
    const unlockLines = formatUnlockBanner(cachedUnlocks)
    const unlockBlock = unlockLines ? `\n\n🔓【关键剧情/能力解锁依赖树（代码实时读取）】\n${unlockLines}` : ''
    const economyBlock = formatEconomyBoard(parsedState)
    const turnGuideBlock = buildTurnGuideHint(parsedState)
    if (parsedState.location === 'Farm' && (turn - cachedBlueprintTurn >= 4 || !cachedBlueprintBlock)) {
      cachedBlueprintTurn = turn
      await refreshBlueprintDiffBlock(game, state.text)
    }
    const blueprintTurnBlock = cachedBlueprintBlock ? `\n\n${cachedBlueprintBlock}` : ''
    const reconcileBlock = formatReconcileBanner(lastTurnMismatches)
    lastTurnMismatches = []
    const turnBeforeSnap = captureStateSnapshot(parsedState)
    const turnTrackedCalls = []
    const turnPrompt = FSM_MODE
      ? (() => {
          const fsmCandidatesBlock = `\n\n🎛️【状态机预检候选台（Dispatcher Cockpit · 代码实时状态）】\n${evaluateFsmCandidates(parsedState, {
            morningDoneToday: Boolean(day && s.morningDoneDay === day),
            milkPailNeeded: existsSync(scopedMilkPailFlag),
            hayNeeded: existsSync(scopedHayFlag),
            scarecrowPlaced: existsSync(scopedScarecrowFlag),
            scarecrowRecipeLocked: Boolean((cachedUnlocks && cachedUnlocks.scarecrowRecipeKnown === false) || (day && scarecrowRecipeLockedDay === day)),
            boardText: s.board || '',
            reorgDoneToday: Boolean(day && reorgDay === day),
          })}`
          return `【第 ${turn} 轮 · FSM调度模式】当前游戏状态：\n${state.text.slice(0, 4800)}${unlockBlock}${economyBlock}${reconcileBlock}${planBlock}${morningBlock}${fsmCandidatesBlock}${breaker.cockpitNote(turn)}${boardBlock}${engineerTaskBlock}${verifyFailBlock}${blueprintTurnBlock}${turnGuideBlock}\n\n对照【解锁依赖树】【代码算账面板】【本体今日规划】与【状态机预检候选台】，挑选最合适的 1 台闭环状态机工具（fsm_*）并传入高层目标参数。`
        })()
      : `【第 ${turn} 轮】当前游戏状态：\n${state.text.slice(0, 6000)}${economyBlock}${reconcileBlock}${planBlock}${morningBlock}${dangerBlock}${lootBlock}${chestFullBlock}${furnaceBlock}${craftSearchBlock}${bagHasItBlock}${emptyTileBlock}${noopClearBlock}${paveZeroBlock}${tapperBlock}${cabinBlock}${reorgBlock}${staminaBlock}${springBlock}${shopBlock}${mineBounceBlock}${repeatFailBlock}${deadEndBlock}${shipFailBlock}${badSprinklerBlock}${buildBlock}${milkPailBlock}${hayBlock}${missingToolBlock}${emptyMachineBlock}${shortOreBlock}${smeltWrongMapBlock}${smithUpgradeBlock}${giftLimitBlock}${weaponBlock}${scarecrowBlock}${boardBlock}${engineerTaskBlock}${verifyFailBlock}${blueprintTurnBlock}${turnGuideBlock}\n\n对照【代码算账面板】与本体今日规划推进（没有规划就按一天节奏玩），给出这一批要做的动作（连续调用多个工具）。`
      const inTurnMessages = [{ role: 'user', content: turnPrompt }]
      breaker.beginTurn(turn)
      const turnTools = FSM_MODE ? breaker.filterTools(tools, turn) : tools
      turnFailByTool = new Map()
    noopClearCount = 0
    noopClearKey = ''
    paveZeroTurn = -99
      let actionsThisTurn = 0
      let stepCalls = 0
      let voice = ''
      let failTool = ''
      let failStreak = 0
      let sawStuckThisTurn = false
      let sawMilestoneToolThisTurn = false
      const newDayStarted = Boolean(day && day !== prevTurnDay)
      if (day) prevTurnDay = day

      for (let step = 0; step < MAX_STEPS_PER_TURN; step++) {
        if (s.stopped) { s.state = 'stopped'; pushEvent(s, 'progress', '已停止。'); return }
        let result
        try {
          const callMessages = sanitizeToolSequence([
            ...sash.buildMessages(systemMessage),
            ...compactInTurnMessages(inTurnMessages),
          ])
          result = await chatStep(callMessages, turnTools)
        }
        catch (e) {
          const msg = String(e?.message || e)
          log(`chatStep error turn=${turn} step=${step}: ${msg}`)
          pushEvent(s, 'error', `模型调用失败：${msg}`)
          if (/\b(?:401|403|404)\b/.test(msg)) await sleep(10_000)
          break
        }
        stepCalls++
        totalUsage.prompt_tokens += result.usage.prompt_tokens ?? 0
        totalUsage.completion_tokens += result.usage.completion_tokens ?? 0
        const msg = result.message
        const calls = msg.tool_calls
        if ((!calls || !calls.length) && !String(msg.content || '').trim()) {
          log(`empty-turn turn=${turn} step=${step} finish=${result.finishReason || '?'} think=${result.usage?.completion_thinking_tokens ?? 0}`)
          pushEvent(s, 'error', `模型本步返回空响应 (finish=${result.finishReason || '?'})，跳过空消息不入历史`)
          break
        }
        inTurnMessages.push(msg)
        if (calls && calls.length) {
          // Defer the anti-stuck nudge until AFTER all tool results of this group are
          // pushed. Interleaving a user message between tool results breaks the
          // "tool results follow their assistant tool_calls" invariant.
          let stuckNudge = ''
          for (const call of calls) {
            if (s.stopped) break
            const name = call.function?.name
            let args = {}
            try { args = JSON.parse(call.function?.arguments || '{}') } catch { args = {} }
            pushEvent(s, 'action', `${name}`, { tool: name, args })
            const isFsmCall = FSM_MODE && FSM_TOOL_NAMES.has(name)
            // Closed-loop FSM Dispatcher tools vs legacy game/composite tools.
            const gate = isFsmCall ? breaker.allow(name, turn) : { ok: true, reason: '' }
            const out = !gate.ok
              ? { text: gate.reason, isError: true }
              : isFsmCall
              ? await runFsmSkill(name, args, {
                  callTool: (tName, tArgs) => callGameTool(game, tName, tArgs),
                  boardDir: BOARD_DIR,
                  turn,
                  day,
                  hour: parsedState.hour,
                  morningDoneToday: Boolean(day && s.morningDoneDay === day),
                  onMilkPailNeeded: () => { try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(MILK_PAIL_FLAG, String(Date.now())) } catch {} },
                  onMilkPailObtained: () => { try { if (existsSync(MILK_PAIL_FLAG)) unlinkSync(MILK_PAIL_FLAG) } catch {} },
                  onHayNeeded: () => { try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(HAY_FLAG, String(Date.now())) } catch {} },
                  onHayObtained: () => { try { if (existsSync(HAY_FLAG)) unlinkSync(HAY_FLAG) } catch {} },
                  onScarecrowPlaced: () => { scarecrowRecipeLockedDay = ''; try { mkdirSync(activeSaveScope.dir, { recursive: true }); writeFileSync(scopedScarecrowFlag, String(Date.now())) } catch {} },
                  onScarecrowRecipeLocked: () => { scarecrowRecipeLockedDay = day },
                  ccUnlocked: cachedUnlocks ? Boolean(cachedUnlocks.ccUnlocked) : undefined,
                  onReorgDone: () => { reorgDay = day },
                })
              : await callGameTool(game, name, args)
            // Scene-transition wedges (usually after a client restart aborted a warp) make every
            // action fail with "正在切换场景" for minutes. Give the fade a moment to finish instead of
            // hammering the same action in the same turn.
            if (!isFsmCall && out.isError && /正在切换场景/.test(out.text)) {
              await new Promise(r => setTimeout(r, 8000))
              const retry = await callGameTool(game, name, args)
              if (!retry.isError) { out.text = retry.text; out.isError = false }
              else out.text = `${out.text}｜重试仍失败（场景切换卡住）：先别连续发动作，等 20 秒或 travel_to Farm 重置场景`
            }
            actionsThisTurn++
            s.totalActions++
            if (isFsmCall && out.fsmResult) {
              const fsr = out.fsmResult
              const brk = breaker.record({ fsm: fsr.fsm, status: fsr.status, code: fsr.code, turn })
              if (brk.cooldownStarted) pushEvent(s, 'progress', `LoopBreaker：${fsr.fsm} 连续 ${brk.streak} 次 ${fsr.code}，下架冷却 ${brk.cooldownTurns} 轮`)
              if (brk.waitForGame) {
                pushEvent(s, 'progress', 'LoopBreaker：连续读不到游戏状态，暂停调度等待游戏恢复…')
                await waitForGame(game, s)
              }
              else if (brk.backoffMs) await sleep(brk.backoffMs)
              s.fsmStats.totalCalls++
              s.fsmStats.lastFsm = fsr.fsm
              s.fsmStats.lastCode = `${fsr.status}:${fsr.code}`
              // Morning chores finished (fully or with a known blocker like hay/pail) = done for today;
              // keeps the cockpit from advertising it as [READY] every turn (was a 42x repeat loop).
              if (name === 'fsm_morning_chores' && (fsr.status === FSM_STATUS.DONE || fsr.status === FSM_STATUS.PARTIAL)) {
                s.morningDoneDay = day
              }
              if (fsr.status === FSM_STATUS.DONE) {
                s.fsmStats.done++
                sawMilestoneToolThisTurn = true
                sash.clearFailure({ tool: name })
                if (inferExpectation(name, args)) turnTrackedCalls.push({ name, args, status: 'DONE' })
              }
              else if (fsr.status === FSM_STATUS.PRECHECK_FAIL) {
                s.fsmStats.precheckFail++
                sash.recordFailure({ tool: `${name}[${fsr.code}]`, reason: fsr.summary, turn })
              }
              else if (fsr.status === FSM_STATUS.BLOCKED) {
                s.fsmStats.blocked++
                sash.recordFailure({ tool: `${name}[${fsr.code}]`, reason: fsr.summary, turn })
              }
              else {
                s.fsmStats.partial++
                sawMilestoneToolThisTurn = true
              }
            }
            pushEvent(s, 'result', out.text.slice(0, 300), { tool: name, isError: out.isError })
            if (!isFsmCall) {
              if (out.isError) {
                sash.recordFailure({ tool: name, reason: out.text, turn })
              }
              else {
                sash.clearFailure({ tool: name })
                if (inferExpectation(name, args)) turnTrackedCalls.push({ name, args, status: 'DONE' })
                if (name === 'upgrade_tool' || name === 'build' || name === 'place_sprinklers' || name === 'ship_haul') {
                  sawMilestoneToolThisTurn = true
                }
              }
            }
            // Chest-full reactive nudge: chests packed with low-value junk (sap/fertilizer/moss)
            // block storing mine loot. Remember the turn it happened so the next turns push her
            // to sell/trash/expand before retrying store_items.
            if (out.isError && /箱子满了/.test(out.text)) chestFullTurn = turn
            if (out.isError && /熔炉是空的/.test(out.text)) furnaceFailTurn = turn
        if (out.isError && /关门|还没开门|今天休息|不在营业/.test(out.text)) { shopTurn = turn; shopText = out.text.slice(0, 160) }
        if (out.isError && name === 'explore_mine' && /缺镐子|缺武器|电梯到不了/.test(out.text)) { mineBounceTurn = turn }
        if (out.isError) turnFailByTool.set(name, (turnFailByTool.get(name) || 0) + 1)
        {
          const dk = name + '|' + JSON.stringify(args || {}).slice(0, 120)
          if (out.isError) deadEndMap.set(dk, (deadEndMap.get(dk) || 0) + 1)
          else deadEndMap.delete(dk)
        }
        if (!out.isError && (name === 'clear_zone' || name === 'clear_farm' || name === 'prepare_field') && /没有可以清理的东西/.test(out.text)) {
          const key = JSON.stringify(args || {})
          if (key === noopClearKey) noopClearCount += 1
          else { noopClearKey = key; noopClearCount = 1 }
        }
        if (!out.isError && name === 'pave_rect' && /铺了 0 格/.test(out.text)) paveZeroTurn = turn
        if (name === 'apply_tappers' && /一个也没装上|连着 8 棵都走不到/.test(out.text)) tapperFailTurn = turn
        if (out.isError && name === 'place_item' && /建筑占地里面|堵在 .* 门口/.test(out.text)) cabinBlockTurn = turn
            // Craft-search loop: she keeps list_chests for an item that was never crafted/bought
            // (e.g. Tapper). Stop the search and redirect to gathering materials + crafting it.
            if (out.isError && name === 'list_chests' && /还没做|没买/.test(out.text)) { craftSearchTurn = turn; craftSearchItem = String(args.item || '') }
            // She keeps list_chests for something literally already in her bag (clay x8 → 4 searches).
            // The failure text already says so; flag it so the next turns push "just use it".
            if (out.isError && name === 'list_chests' && /背包里有 \d+ 个/.test(out.text)) { bagHasItTurn = turn; bagHasItItem = String(args.item || '').split(/[,，]/)[0] }
            // use_tool on an empty tile ("空地→空地") = stale coordinate, machine long gone.
            if (name === 'use_tool' && !out.isError && /从“空地”变为“空地”|从"空地"变为"空地"/.test(out.text)) emptyTileTurn = turn
            // Layout work actually happened today? Require positive verified state change in output
            // (machine placed/picked up, sprinklers placed > 0, path paved > 0, cleared > 0) rather than any non-error call (#P2-9).
            if (!out.isError && (
              (name === 'place_item' && /已放置|放置了|成功/.test(out.text))
              || (name === 'place_sprinklers' && !/铺了 0|放了 0|0 个/.test(out.text))
              || (name === 'pave_rect' && /铺了 [1-9]/.test(out.text))
              || (name === 'pave_path' && /铺设|铺了 [1-9]/.test(out.text))
              || (name === 'rearrange_machines' && /挪移|重摆|放置了 [1-9]/.test(out.text))
              || (name === 'clear_area' && /清除了 [1-9]|砍了 [1-9]/.test(out.text))
              || (name === 'use_tool' && /pickaxe|axe|镐|斧/i.test(String(args.tool || '')) && !/从“空地”变为“空地”|从"空地"变为"空地"/.test(out.text))
            )) reorgDay = day
            // Milk-pail bottleneck: cows are ready to milk but no pail → animal products blocked →
            // CC Pantry (animal bundle) + cheese artisan income blocked. Redirect to get the pail,
            // and persist the flag so the PLANNER (not just the executor) prioritizes buying one.
            if (/需要挤奶桶|挤奶桶（Marnie|挤奶桶\s*（Marnie/.test(out.text)) {
              milkPailTurn = turn
              try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(MILK_PAIL_FLAG, String(Date.now())) } catch {}
            }
            if (/干草都不够|食槽没喂满/.test(out.text)) hayTurn = turn
          if (name === 'upgrade_tool' && /背包里没有“|背包里没有"/.test(out.text)) {
            missingToolTurn = turn
            const mm = out.text.match(/没有“([^”]+)”/) || out.text.match(/没有"([^"]+)"/)
            missingToolName = mm ? mm[1] : '这件工具'
          }
          if (name === 'collect_machine_products' && /没有就绪产物可收/.test(out.text)) emptyMachineTurn = turn
          if ((name === 'smelt' || name === 'smelt_all') && /不够 \d+ 个（有 \d+/.test(out.text)) shortOreTurn = turn
          if ((name === 'smelt' || name === 'smelt_all') && /这张地图没有熔炉/.test(out.text)) smeltWrongMapTurn = turn
          if (name === 'buy' && /没买成.*(十字镐|喷壶|锄头|斧头|垃圾桶)/.test(out.text)) {
            smithUpgradeTurn = turn
            smithUpgradeText = out.text
          }
            // Clear the pail flag once she obtains a pail (buy/take) or actually milks an animal.
            if (existsSync(MILK_PAIL_FLAG)) {
              const gotPail = (name === 'buy' && /挤奶桶|Milk Pail/i.test(String(args.item || '')))
                || (name === 'take_items' && /挤奶桶|Milk Pail/i.test(String(args.items || '')) && /挤奶桶|Milk Pail/i.test(out.text))
                || (name === 'care_animals' && /挤奶\/剪毛 [1-9]/.test(out.text))
              if (gotPail) { try { unlinkSync(MILK_PAIL_FLAG) } catch {} }
            }
            // Gift daily-limit repeat: she re-gifts someone already gifted today (1/person/day).
            if (out.isError && name === 'give_gift' && /今天已经给|已经送过/.test(out.text)) giftLimitTurn = turn
            // Build blocked on materials: remember what she's short of so the next turns stop the
            // list_chests loop and go get the missing amount instead.
            if (out.isError && name === 'build' && /材料或钱不够/.test(out.text)) { buildFailTurn = turn; buildFailText = out.text }
            // Shipping an unsellable special/quest item (唱歌的石头): never shippable — stop retrying.
            if (out.isError && name === 'ship_items' && /不能出货/.test(out.text)) { shipFailTurn = turn; shipFailItem = String(args.item || '') }
            // Scattering normal sprinklers into leftover gaps (waters 1-2 tiles) = the exact
            // overlap/miss mess the owner complained about. Flag it and push the grid plan instead.
            if (!out.isError && name === 'place_item' && /洒水器/.test(String(args.item || ''))) {
              const g = out.text.match(/能浇到\s*(\d+)\s*格/)
              if (g && Number(g[1]) <= 2) badSprinklerTurn = turn
            }
            // Log combat outcomes (mine/fight or fsm_mine_expedition) so combat improvement is measurable over time.
            if (name === 'explore_mine' || name === 'fight' || name === 'fsm_mine_expedition') recordCombat(name, args, out.text, turn)
            // Once a scarecrow is crafted/placed, persist the flag so the crop-protection nudge stops.
            if (!out.isError && !existsSync(SCARECROW_FLAG)) {
              const crafted = name === 'craft' && /scarecrow|稻草人/i.test(String(args.recipe || ''))
              const placed = name === 'place_item' && /scarecrow|稻草人/i.test(String(args.item || ''))
              if (crafted || placed) { try { mkdirSync(BOARD_DIR, { recursive: true }); writeFileSync(SCARECROW_FLAG, String(Date.now())) } catch {} }
            }
            // Per-tool result limits: the guide is a long document and truncating it to 4000
            // chars hid the crop tables / season routes entirely, so give get_guide (and the
            // other reference tools) room; everything else stays short to keep context small.
            inTurnMessages.push({ role: 'tool', tool_call_id: call.id, content: out.text.slice(0, TOOL_RESULT_LIMIT[name] ?? 4000) })
            // Anti-stuck: the same tool failing repeatedly means she is looping — nudge her to change approach.
            if (out.isError) {
              failStreak = (name === failTool) ? failStreak + 1 : 1
              failTool = name
              const shouldAutoReport = failStreak >= 3 && (!isFsmCall || out.fsmResult?.status === FSM_STATUS.BLOCKED)
              // Record mistakes cleanly; avoid spamming engineer tickets for intentional FSM precheck rejections.
              recordMistake(name, args, out.text, turn, shouldAutoReport)
              if (failStreak >= 3) {
                sawStuckThisTurn = true
                stuckNudge = isFsmCall && out.fsmResult?.nextSuggestedFsm
                  ? `注意：${name} 连续未通过预检/阻塞 ${failStreak} 次，停止重复它！直接改调推荐状态机 ${out.fsmResult.nextSuggestedFsm}。`
                  : `注意：${name} 已连续失败 ${failStreak} 次，别再重复它。先 get_state 看清现状，换个工具或换个地点，或先处理打开的菜单/对话。已把这次失误报给工程师，他会来修。`
                failStreak = 0
              }
            }
            else { failStreak = 0; failTool = '' }
          }
          if (stuckNudge) inTurnMessages.push({ role: 'user', content: stuckNudge })
          continue
        }
        voice = (msg.content || '').trim()
        if (voice) pushEvent(s, 'voice', voice)
        break
      }

      if (turnTrackedCalls.length > 0 && !s.stopped && turnBeforeSnap) {
        try {
          const afterState = await game.callTool('get_state', {})
          if (afterState && !afterState.isError && afterState.text) {
            const afterSnap = captureStateSnapshot(parseStardewState(afterState.text))
            // Reconcile unambiguously when only one tracked action claimed success this turn,
            // preventing opposing actions (e.g., buy + ship_haul) from causing false alarms.
            const targets = turnTrackedCalls.length === 1
              ? turnTrackedCalls
              : turnTrackedCalls.filter(c => inferExpectation(c.name, c.args)?.kind === 'crops_up')
            for (const tc of targets) {
              const rec = reconcileAction({
                toolName: tc.name,
                args: tc.args,
                toolStatus: tc.status,
                before: turnBeforeSnap,
                after: afterSnap,
              })
              if (rec.status === 'skipped') continue
              appendReconcileRecord(BOARD_DIR, {
                turn,
                day: afterSnap.day || turnBeforeSnap.day,
                location: afterSnap.location || turnBeforeSnap.location,
                tool: tc.name,
                status: rec.status,
                expected: rec.expected?.label || '',
                delta: rec.delta,
                summary: rec.summary,
              })
              if (rec.status === 'mismatch') {
                lastTurnMismatches.push(rec.pitfallReason)
                sawStuckThisTurn = true
                sash.recordFailure({ tool: `${tc.name}[RECONCILE]`, reason: rec.pitfallReason, turn })
                pushEvent(s, 'progress', rec.pitfallReason)
                log(`reconcile-mismatch turn=${turn} tool=${tc.name} ${rec.pitfallReason}`)
              }
            }
          }
        }
        catch { /* reconciliation is best-effort telemetry, never crash the play loop */ }
      }

      if (inTurnMessages.length >= 2) {
        const promoteReason = newDayStarted
          ? 'day-shift'
          : (sawMilestoneToolThisTurn ? 'milestone' : (sawStuckThisTurn ? 'strategic' : undefined))
        const planSummary = newDayStarted && s.plan
          ? s.plan.split('\n').slice(1, 3).map(x => x.trim()).filter(Boolean).join('；')
          : undefined
        const sashRes = sash.commitTurn(
          { turn, stateAnchor: day || `T${turn}`, messages: inTurnMessages },
          { promoteReason, customSummary: planSummary },
        )
        s.sash = sash.snapshot()
        if (sashRes.reset) {
          pushEvent(s, 'sawtooth', `SASH 锯齿复位 (${sashRes.episode?.reason}): Upper=${sashRes.upperCount}, Lower->${sashRes.lowerCount}`)
        }
      }

      s.turns = turn
      pushEvent(s, 'turn', `第 ${turn} 轮：${actionsThisTurn} 个动作${voice ? ' · ' + voice.slice(0, 80) : ''}`, { turn, actions: actionsThisTurn })
      // Cost observability: model calls this turn + cumulative tokens, so spend is measurable.
      log(`turn=${turn} modelCalls=${stepCalls} actions=${actionsThisTurn} cumPrompt=${totalUsage.prompt_tokens} cumCompletion=${totalUsage.completion_tokens}`)
      try {
        appendRotatingJsonl(join(BOARD_DIR, 'token-usage.jsonl'), JSON.stringify({
          ts: nowIso(), session: s.id, model: MODEL, turn, modelCalls: stepCalls, actions: actionsThisTurn,
          cumPrompt: totalUsage.prompt_tokens, cumCompletion: totalUsage.completion_tokens,
        }))
      } catch {}
      await sleep(TURN_GAP_MS)
    }
    s.state = 'done'
    pushEvent(s, 'done', `已玩 ${s.turns} 轮（${s.totalActions} 个动作），先到这里。`)
    log(`session done turns=${s.turns} actions=${s.totalActions} promptTokens=${totalUsage.prompt_tokens} completionTokens=${totalUsage.completion_tokens}`)
  }
  catch (e) {
    s.state = 'error'
    s.error = String(e?.message || e)
    writeIntent(false)
    pushEvent(s, 'error', s.error)
    log('session error', s.id, s.error)
  }
  finally {
    if (DIRECTOR_MODE && directorDayStats && directorDayStats.steps > 0 && directorReportedDay !== directorDayStats.day) { appendDayReport(BOARD_DIR, directorDayStats); directorReportedDay = directorDayStats.day }
    s.usage = totalUsage
    s.finishedAt = nowIso()
    if (s.state === 'done')
      maybeRenew(s)
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// Probe the game until it answers again (fresh MCP session each try, since a restarted
// game invalidates the old session id). Returns true once get_state succeeds, false if
// the session is stopped or the game stays down past RECONNECT_WAIT_MS.
async function waitForGame(game, s) {
  const until = Date.now() + RECONNECT_WAIT_MS
  while (!s.stopped && Date.now() < until) {
    await sleep(10_000)
    if (s.stopped) return false
    try {
      game.reset()
      await game.init()
      const st = await game.callTool('get_state', {})
      if (!st.isError) return true
    }
    catch { /* still down — keep waiting */ }
  }
  return false
}

// Start the next session after a natural end, for uninterrupted play. Skips explicit
// stops/errors and honours a cumulative hours cap so play never runs away unbounded.
let renewTimer = null
function pruneSessions() { while (sessions.size > 10) { const oldest = sessions.keys().next().value; if (!oldest) break; if (sessions.get(oldest)?.state === 'running') break; sessions.delete(oldest) } }
function maybeRenew(s) {
  if (!AUTO_RENEW || s.stopped)
    return
  cumulativePlayMs += Date.now() - new Date(s.startedAt).getTime()
  if (cumulativePlayMs > MAX_HOURS * 3_600_000) {
    writeIntent(false)
    pushEvent(s, 'progress', `已连续玩约 ${MAX_HOURS} 小时，先休息一下。`)
    return
  }
  if (renewTimer) clearTimeout(renewTimer); renewTimer = setTimeout(() => { renewTimer = null;
    for (const x of sessions.values()) if (x.state === 'running') return
    const id = `play-${++sessionSeq}-${Date.now().toString(36)}`
    const ns = { id, state: 'running', events: [], turns: 0, totalActions: 0, stopped: false, error: null, usage: null, startedAt: nowIso(), finishedAt: null, disconnectStreak: 0 }
    sessions.set(id, ns); pruneSessions()
    pushEvent(ns, 'progress', '继续玩（自动续局，无缝衔接）。')
    runSession(ns).catch(e => log('runSession fatal', String(e)))
  }, 1_500)
}

// ---------------------------------------------------------------------------
// MCP tool handlers.
// ---------------------------------------------------------------------------
function handlePlay(args) {
  // Only one active session at a time.
  for (const s of sessions.values()) if (s.state === 'running') return { result: { session: s.id, state: s.state, alreadyRunning: true } }
  const id = `play-${++sessionSeq}-${Date.now().toString(36)}`
  const s = { id, state: 'running', events: [], turns: 0, totalActions: 0, stopped: false, error: null, usage: null, startedAt: nowIso(), finishedAt: null, disconnectStreak: 0 }
  sessions.set(id, s); pruneSessions()
  writeIntent(true)
  pushEvent(s, 'progress', '开始持续游玩（快模型 + 紧凑上下文）。')
  runSession(s).catch(e => log('runSession fatal', String(e)))
  return { result: { session: id, state: s.state } }
}
function handleStop() {
  if (renewTimer) { clearTimeout(renewTimer); renewTimer = null }; let stopped = 0
  for (const s of sessions.values()) if (s.state === 'running') { s.stopped = true; s.state = 'stopped'; pushEvent(s, 'progress', '已停止。'); stopped++ }
  writeIntent(false)
  return { result: { stopped } }
}
function handleStatus(args) {
  const cursor = Number(args?.cursor ?? 0)
  let s = args?.session ? sessions.get(String(args.session)) : null
  if (!s) { const arr = [...sessions.values()]; s = arr[arr.length - 1] }
  if (!s) return { result: { state: 'idle', fsmMode: FSM_MODE, events: [], cursor: 0 } }
  const events = s.events.filter(e => e.seq >= cursor)
  return { result: { session: s.id, state: s.state, directorMode: DIRECTOR_MODE, fsmMode: FSM_MODE, fsmStats: s.fsmStats ?? null, turns: s.turns, totalActions: s.totalActions, sash: s.sash ?? null, cursor: s.events.length, events, error: s.error, usage: s.usage } }
}
function handleHealth() {
  const arr = [...sessions.values()]
  const last = arr[arr.length - 1]
  return { result: { ok: true, version: VERSION, directorMode: DIRECTOR_MODE, fsmMode: FSM_MODE, model: MODEL, game: STARDEW_URL, lastState: last?.state ?? 'idle', turns: last?.turns ?? 0 } }
}

const TOOLS = [
  { name: 'reset_context', description: 'Stop-required reset from live get_state; archives and clears stale gate, plan ledger, SASH, and cache flags. Refuses while play is running.', inputSchema: { type: 'object', properties: {} } },
  { name: 'play', description: 'Start a continuous low-latency Stardew play session (fast model + compact context). Returns {session,state}.', inputSchema: { type: 'object', properties: {} } },
  { name: 'stop', description: 'Stop the running play session.', inputSchema: { type: 'object', properties: {} } },
  { name: 'status', description: 'Poll play progress. Returns {state,turns,totalActions,events(since cursor),error,usage}.', inputSchema: { type: 'object', properties: { session: { type: 'string' }, cursor: { type: 'number' } } } },
  { name: 'health', description: 'Worker health.', inputSchema: { type: 'object', properties: {} } },
]
async function dispatchTool(name, args) {
  switch (name) {
    case 'reset_context': return await handleResetContext()
    case 'play': return handlePlay(args)
    case 'stop': return handleStop(args)
    case 'status': return handleStatus(args)
    case 'health': return handleHealth()
    default: return { isError: true, result: { error: `unknown tool: ${name}` } }
  }
}

// ---------------------------------------------------------------------------
// MCP stdio JSON-RPC transport (newline-delimited).
// ---------------------------------------------------------------------------
const send = msg => process.stdout.write(`${JSON.stringify(msg)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const respondError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })
async function handleMessage(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') { respond(id, { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'airi-stardew-play', version: VERSION } }); return }
  if (method === 'notifications/initialized' || method === 'initialized') return
  if (method === 'ping') { respond(id, {}); return }
  if (method === 'tools/list') { respond(id, { tools: TOOLS }); return }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      const { result, isError } = await dispatchTool(name, args)
      respond(id, { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!isError })
    }
    catch (e) { respond(id, { content: [{ type: 'text', text: JSON.stringify({ error: String(e?.message || e) }) }], isError: true }) }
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
    try { Promise.resolve(handleMessage(JSON.parse(line))).catch(e => log('handleMessage error', String(e))) } catch (e) { log('parse error', String(e)) }
  }
})
process.stdin.on('end', () => process.exit(0))

// If a previous worker exited mid-session (McpManager auto-restart), resume seamlessly.
if (readIntent()) {
  log('resuming play after worker restart (intent file set)')
  handlePlay({})
}
log(`ready v${VERSION} model=${MODEL} game=${STARDEW_URL} maxTurns=${MAX_TURNS}`)
