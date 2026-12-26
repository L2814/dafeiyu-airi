#!/usr/bin/env node
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'

/**
 * oc-brain.mjs —— 大肥鱼小姐的 OpenCode 2.3.0 本体大脑服务（B 方案正式核心）
 * OpenCode owns session, context, code-mode tool loop, MCP pool, model routing, and AGENTS.md.
 * AIRI desktop shell (Live2D + TTS + UI) connects purely as skin over HTTP + SSE (default :18800).
 */
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { sendQqMessage } from './qq-outbound.mjs'

// [scheduler] begin
// 自己给自己排定时任务（B 方案）：调度器常驻在本进程，日程落 C:\tmp\airi-schedules.json
import { createSchedule, deleteSchedule, listSchedules, startScheduler } from './scheduler.mjs'
// [scheduler] end
// [games] begin
// 游戏编排：服务端 + MCP 桥 + 执行器（game_up / game_down / game_status）
import { createGameOrchestrator } from '../game-orch/game-orch.mjs'
import { GAME_MILESTONE_DAGS, loadMilestoneState, advanceMilestoneState } from '../game-core/game-core.mjs'
// [games] end
// [qq-kind] begin
// QQ 历史分 chat / work（bug4）：工单、总线、scheduler 的台词与她的执行器叙述不能进私聊。
import { classifyQqKind, looksLikeWorkHistoryText, normalizeQqKind } from './qq-history-kind.mjs'
import {
  fetchAndCacheQqImage,
  findCachedQqImage,
  pruneQqImageCache as pruneQqImageCacheShared,
  QQ_HISTORY_KEEP_ALL_MAX,
  QQ_HISTORY_PER_CONVO_MAX,
  QQ_IMAGE_CACHE_DIR,
  QQ_IMAGE_EXT_MIME,
  qqMediaCacheKey,
  validateQqMediaUrl,
} from '../../../headless-server/src/qq-shared.mjs'
// [qq-kind] end

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = fs.existsSync(path.join(HERE, '..', '..', 'resources', 'game-core', 'game-core.mjs'))
  ? path.resolve(HERE, '..', '..')
  : 'C:\\Users\\PC\\AppData\\Local\\Temp\\ref\\airi\\apps\\stage-tamagotchi'

const USER_DATA = process.env.AIRI_USER_DATA
  || path.join(process.env.APPDATA || 'C:\\Users\\PC\\AppData\\Roaming', '@proj-airi', 'stage-tamagotchi')

const argv = process.argv.slice(2)
function argOf(n, d) {
  const i = argv.indexOf(`--${n}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d
}
const PORT = Number(process.env.OC_BRAIN_PORT || argOf('port', '18800'))
// Directory served under /models/ so browser renderers can load Live2D and MediaPipe assets.
// The repo-relative .tools/stage copy is the source of truth. OC_MODEL_ROOT overrides it.
// There is no fallback to a temporary copy, because a missing root must fail loud instead of
// answering every asset request with a confusing 404 from another directory.
const REPO_MODEL_ROOT = path.resolve(HERE, '..', '..', '..', '..', '.tools', 'stage')
const MODEL_ROOT = process.env.OC_MODEL_ROOT
  ? path.resolve(process.env.OC_MODEL_ROOT)
  : REPO_MODEL_ROOT
if (!fs.existsSync(MODEL_ROOT))
  console.warn(`[oc-brain] model assets root missing: ${MODEL_ROOT}. Set OC_MODEL_ROOT to a directory that contains _sdk/mediapipe.`)
const WS = process.env.OC_BRAIN_WS || argOf('ws', 'C:/tmp/oc-brain/ws')
const MODEL_PROVIDER = (process.env.OC_BRAIN_PROVIDER || 'deepseek').trim()
// 候选链（跨 provider）：默认先本机免费池 o2a(oc2api:7864)，429/超时/连不上时自动
// 退到 WorkBuddy 池 deepseek(7863)。注意：不要默认用 deepseek-v4-flash，那个会烧
// DeepSeek 余额；hy4flash-free / hy4-flash-free 才是免费模型。
// 覆盖方式 OC_BRAIN_CHAIN=o2a:hy4-flash-free,deepseek:hy4flash-free
// 兼容老变量 OC_BRAIN_MODELS（裸 model / provider/model 列表）。
const DEFAULT_MODEL_CHAIN = 'o2a:hy4-flash-free,deepseek:hy4flash-free'
const MODEL_CHAIN_RAW = process.env.OC_BRAIN_CHAIN
  || process.env.OC_BRAIN_MODELS
  || DEFAULT_MODEL_CHAIN
function parseModelChain(raw) {
  return String(raw || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const colon = entry.indexOf(':')
      const slash = entry.indexOf('/')
      // 三种写法都认：`provider:model`（新）、`provider/model`、裸 `model`（沿用 OC_BRAIN_PROVIDER）。
      if (colon > 0)
        return { provider: entry.slice(0, colon).trim(), model: entry.slice(colon + 1).trim() }
      if (slash > 0)
        return { provider: entry.slice(0, slash).trim(), model: entry.slice(slash + 1).trim() }
      return { provider: MODEL_PROVIDER, model: entry }
    })
    .filter(r => r.provider && r.model)
}
const MODEL_CHAIN = parseModelChain(MODEL_CHAIN_RAW)
if (!MODEL_CHAIN.length) {
  MODEL_CHAIN.push(
    { provider: 'o2a', model: 'hy4-flash-free' },
    { provider: 'deepseek', model: 'hy4flash-free' },
  )
}
function modelRefLabel(ref) {
  if (!ref)
    return ''
  const provider = ref.provider || ref.providerID
  const model = ref.model || ref.id
  return provider && model ? `${provider}/${model}` : (model || provider || '')
}
const TEAM_BUS_DIR = process.env.ENGINEER_COMM_DIR || 'C:\\tmp\\engineer-comm'
const HY4_JOBS_FILE = process.env.HY4_JOBS_PATH || 'C:\\tmp\\hy4-jobs.jsonl'
const QQ_HISTORY_PATH = process.env.AIRI_QQ_HISTORY_PATH || 'C:\\tmp\\airi-qq-brain\\qq-history.jsonl'
const QQ_CONFIG_PATH = process.env.AIRI_QQ_CONFIG_PATH || 'C:\\tmp\\airi-qq-onebot\\config.json'
const SESSIONS_INDEX_PATH = path.join(path.dirname(WS), 'sessions-index.json')
const TTS_URL = process.env.AIRI_QQ_TTS_URL || 'http://127.0.0.1:8931'
const TTS_VOICE = process.env.AIRI_QQ_TTS_VOICE || 'tribbie'
// GET /tts?text=... 把整句放在 URL 里：2000 个汉字百分号编码后约 18 KB，
// 超过 Node 默认 16 KB 的 header 上限，所以主 server 显式抬高到 64 KB。
const MAX_TTS_TEXT_CHARS = 2000
const MAX_HEADER_BYTES = 64 * 1024
// 合成上限必须跟得上 2000 字：整段实测 437 s（1500 字 326 s，首字节 106/111 s），
// 120 s 会先超时。上限按 sidecar 的最坏情况取：GSV_TOTAL_MS 180 s × 每 800 字一段
// ⇒ 2000 字 3 段最多 540 s，所以 600 s 才保证「能力不被我们自己掐断」；取小了会在
// 响应头已发出后 abort，客户端只拿到截断音频且没有状态码。与 headless-server 同值。
const TTS_UPSTREAM_TIMEOUT_MS = 600000
// 降级识别用：renderer 的 <audio> 读不到响应头，分不清「真流式 audio/wav」和
// 「sidecar 回落到 edge-tts 的 audio/mpeg（首字节约 10 s）」。这里记住每句实际拿到了什么，
// 由只读端点供页面反查；键是 text 原串与清洗后串两种写法（页面用发出去的原串问）。
const TTS_RESULT_TTL_MS = 5 * 60 * 1000
const ttsLastResult = new Map()
function rememberTtsResult(key, value) {
  const now = Date.now()
  ttsLastResult.set(key, { ...value, at: now })
  if (ttsLastResult.size > 128) {
    for (const [k, v] of ttsLastResult) {
      if (now - v.at > TTS_RESULT_TTL_MS)
        ttsLastResult.delete(k)
    }
    while (ttsLastResult.size > 128)
      ttsLastResult.delete(ttsLastResult.keys().next().value)
  }
}
function rememberTtsResultFor({ voice, rawText, cleanedSpeech }, value) {
  const voiceKey = String(voice || TTS_VOICE)
  const keys = new Set([String(rawText || '').trim(), String(cleanedSpeech || '').trim()])
  for (const k of keys) {
    if (k)
      rememberTtsResult(`${voiceKey}|${k}`, value)
  }
}
// 与 headless-server 同一口径：清洗后只剩标点/空白（「。。。！！！」）就不送去合成，
// 否则 sidecar 会落 edge-tts 白白等 10 s，还可能拿回非 wav 的空音频。
const speaksNothing = text => !/[\p{L}\p{N}]/u.test(String(text || ''))
const STT_URL = process.env.AIRI_QQ_STT_URL || 'http://127.0.0.1:8932'
const EXISTING_MEM_PATH = process.env.AIRI_MEMORY_DUMP_PATH || 'C:\\tmp\\airi-existing-memory.json'
const USER_MEM_PATH = path.join(USER_DATA, 'memory.json')
const OPENCODE_MEM_PATH = process.env.AIRI_OPENCODE_MEMORY_PATH || 'C:\\tmp\\airi-opencode-memories.json'
const DAILY_LEDGER_PATH = path.join(process.env.DAILY_GRIND_DIR || 'C:\\tmp\\airi-daily-grind', 'daily-ledger.json')
// 智能家居 MCP 门面（feyagate）：38081 = Streamable HTTP MCP，38080 = 后台 REST。
const FE_YAGATE_MCP_URL = process.env.FEYAGATE_MCP_URL || 'http://127.0.0.1:38081/mcp'

// Step 0 — 人设卡即真相：卡变了就重写 AGENTS.md 的 persona 段并重置会话。
const PERSONA_CARD_PATH = process.env.AIRI_PERSONA_CARD || 'C:\\tmp\\airi-merged-card.json'
const PERSONA_BEGIN = '<!-- AIRI-PERSONA-BEGIN -->'
const PERSONA_END = '<!-- AIRI-PERSONA-END -->'
const PERSONA_LOG_PATH = process.env.AIRI_PERSONA_LOG || 'C:\\tmp\\oc-brain\\persona-reload.log'
let personaCardSeenMtime = 0

/** Persona events go to stdout AND a file, because the detached brain has no console. */
function personaNote(line) {
  log(line)
  try {
    fs.mkdirSync(path.dirname(PERSONA_LOG_PATH), { recursive: true })
    fs.appendFileSync(PERSONA_LOG_PATH, `${new Date().toISOString()} ${line}\n`, 'utf8')
  }
  catch {}
}

const log = (...a) => console.info(`[oc-brain ${new Date().toTimeString().slice(0, 8)}]`, ...a)

// 当前时间行：每次对话现算，绝不缓存（缓存/静态提示词会过期，她建定时任务就会算错时间）。
// 输出形如：【当前时间】2026-11-23 07:05 周日（Asia/Shanghai，UTC+8）
function nowLineShanghai() {
  const fmt = opts => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ...opts }).format(new Date())
  const date = fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')
  const time = fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const weekday = fmt({ weekday: 'short' })
  return `【当前时间】${date} ${time} ${weekday}（Asia/Shanghai，UTC+8）`
}

process.on('uncaughtException', err => log('uncaughtException:', err?.stack || err))
process.on('unhandledRejection', err => log('unhandledRejection:', err))

let stardewPlayEnv = {}

function loadGatewayConfig() {
  const candidates = [
    path.join(USER_DATA, 'mcp.json'),
    path.join(USER_DATA, '.mcp.json'),
  ]
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p))
        continue
      const j = JSON.parse(fs.readFileSync(p, 'utf8'))
      const rawStardew = j?.mcpServers?.['stardew-play']?.env
      if (rawStardew && typeof rawStardew === 'object' && !Object.keys(stardewPlayEnv).length) {
        for (const [k, v] of Object.entries(rawStardew)) {
          if (v != null)
            stardewPlayEnv[k] = String(v)
        }
      }
      const env = rawStardew
        || j?.mcpServers?.['helper-agent']?.env
        || j?.mcpServers?.helper?.env
        || {}
      if (env.DEEPSEEK_API_KEY)
        process.env.DEEPSEEK_API_KEY = String(env.DEEPSEEK_API_KEY)
      if (env.DEEPSEEK_API_BASE)
        process.env.DEEPSEEK_API_BASE = String(env.DEEPSEEK_API_BASE)
    }
    catch {}
  }
  if (!process.env.DEEPSEEK_API_BASE)
    process.env.DEEPSEEK_API_BASE = 'http://127.0.0.1:7863/v1'
}

function readQqConfig() {
  try {
    if (fs.existsSync(QQ_CONFIG_PATH))
      return JSON.parse(fs.readFileSync(QQ_CONFIG_PATH, 'utf8'))
  }
  catch {}
  return { httpUrl: 'http://127.0.0.1:3000', ownerId: 100000004, selfId: 100000001, whitelistGroups: [] }
}

function readSessionsIndex() {
  try {
    if (fs.existsSync(SESSIONS_INDEX_PATH))
      return JSON.parse(fs.readFileSync(SESSIONS_INDEX_PATH, 'utf8'))
  }
  catch {}
  return []
}

function recordSessionMeta(sessionID, patch = {}) {
  if (!sessionID)
    return
  try {
    fs.mkdirSync(path.dirname(SESSIONS_INDEX_PATH), { recursive: true })
    const list = readSessionsIndex()
    const idx = list.findIndex(s => s.id === sessionID)
    const now = new Date().toISOString()
    const next = {
      id: sessionID,
      title: patch.title || list[idx]?.title || '大肥鱼 OpenCode',
      model: patch.model || list[idx]?.model || 'deepseek-v4-flash',
      createdAt: list[idx]?.createdAt || now,
      updatedAt: now,
      lastPreview: patch.lastPreview ?? list[idx]?.lastPreview ?? '',
      turns: (list[idx]?.turns || 0) + (patch.incTurn ? 1 : 0),
    }
    if (idx >= 0)
      list[idx] = next
    else
      list.unshift(next)
    fs.writeFileSync(SESSIONS_INDEX_PATH, JSON.stringify(list.slice(0, 60), null, 2), 'utf8')
  }
  catch {}
}

const GROUP_NAMES_PATH = 'C:\\tmp\\airi-qq-onebot\\group-names.json'

function readGroupNames() {
  try {
    if (!fs.existsSync(GROUP_NAMES_PATH)) return {}
    return JSON.parse(fs.readFileSync(GROUP_NAMES_PATH, 'utf8')) || {}
  }
  catch { return {} }
}

function userAvatarUrl(userId) {
  const id = String(userId || '').trim()
  return id ? `https://q.qlogo.cn/headimg_dl?dst_uin=${id}&spec=100` : ''
}

let qqHistoryCache = { key: '', data: null }

function pruneQqImageCache() {
  return pruneQqImageCacheShared(QQ_IMAGE_CACHE_DIR, log)
}

function groupAvatarUrl(groupId) {
  const id = String(groupId || '').trim()
  return id ? `https://p.qlogo.cn/gh/${id}/${id}/100` : ''
}

function parseQqHistoryRecords() {
  const cfg = readQqConfig()
  if (!fs.existsSync(QQ_HISTORY_PATH))
    return { cfg, byConvo: new Map(), sessionStats: new Map(), recentAll: [] }
  let st
  try { st = fs.statSync(QQ_HISTORY_PATH) }
  catch { return { cfg, byConvo: new Map(), sessionStats: new Map(), recentAll: [] } }
  const selfId = Number(cfg.selfId || 100000001)
  const ownerId = Number(cfg.ownerId || 100000004)
  const cacheKey = `${st.mtimeMs}:${st.size}:${selfId}:${ownerId}`
  if (qqHistoryCache.key === cacheKey && qqHistoryCache.data)
    return { cfg, ...qqHistoryCache.data }

  const byConvo = new Map()
  const sessionStats = new Map()
  const recentAll = []
  const lines = fs.readFileSync(QQ_HISTORY_PATH, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    try {
      const r = JSON.parse(line)
      const tsMs = typeof r.ts === 'number' ? r.ts : Date.parse(r.ts || '') || Date.now()
      let convo = r.convo
      let type = r.type
      let targetId = r.id
      if (!convo) {
        if (r.source === 'opencode') {
          convo = `private:${ownerId}`
          type = 'private'
          targetId = ownerId
        }
        else {
          continue
        }
      }
      convo = String(convo)
      if (!type)
        type = convo.startsWith('group:') ? 'group' : 'private'
      if (!targetId)
        targetId = Number(convo.split(':')[1] || 0)
      const isSelf = Number(r.userId) === selfId || r.sender === '大肥鱼小姐'
      const text = String(r.text || '')
      const kind = classifyQqKind({ ...r, text, convo })
      const rec = {
        convo,
        type,
        targetId: Number(targetId),
        ts: new Date(tsMs).toISOString(),
        tsMs,
        userId: Number(r.userId || 0),
        nick: String(r.nick || r.sender || (isSelf ? '大肥鱼小姐' : '好友')),
        text,
        kind,
        isSelf,
        source: r.source || 'qq',
        images: Array.isArray(r.images) ? r.images.slice(0, 4) : undefined,
        quote: r.quote ? String(r.quote).slice(0, 200) : undefined,
      }
      let bucket = byConvo.get(convo)
      if (!bucket) { bucket = []; byConvo.set(convo, bucket) }
      bucket.push(rec)
      if (bucket.length > QQ_HISTORY_PER_CONVO_MAX)
        bucket.shift()
      recentAll.push(rec)
      if (recentAll.length > QQ_HISTORY_KEEP_ALL_MAX)
        recentAll.shift()
      if (kind !== 'work') {
        const s = sessionStats.get(convo) || {
          convo,
          type,
          targetId: Number(targetId),
          count: 0,
          lastTsMs: 0,
          lastTs: '',
          lastText: '',
          lastNick: '',
          lastIsSelf: false,
        }
        s.count += 1
        if (tsMs >= s.lastTsMs) {
          s.lastTsMs = tsMs
          s.lastTs = rec.ts
          s.lastText = `${rec.nick}: ${text}`.slice(0, 80)
          s.lastNick = rec.nick
          s.lastIsSelf = isSelf
        }
        sessionStats.set(convo, s)
      }
    }
    catch {}
  }
  const data = { byConvo, sessionStats, recentAll }
  qqHistoryCache = { key: cacheKey, data }
  return { cfg, ...data }
}

function appendQqSync(sender, text, userId = 100000004, convo = null, kind = 'chat') {
  try {
    const cfg = readQqConfig()
    const targetConvo = convo || `private:${cfg.ownerId || 100000004}`
    const isGroup = targetConvo.startsWith('group:')
    // bug4：每条历史都带 kind。chat=真实聊天，work=任务/总线/调度器/执行器中间叙述。
    const resolvedKind = normalizeQqKind(kind) || 'chat'
    fs.mkdirSync(path.dirname(QQ_HISTORY_PATH), { recursive: true })
    fs.appendFileSync(QQ_HISTORY_PATH, `${JSON.stringify({
      ts: Date.now(),
      convo: targetConvo,
      type: isGroup ? 'group' : 'private',
      id: Number(targetConvo.split(':')[1] || cfg.ownerId || 100000004),
      userId,
      nick: sender,
      text: String(text || '').slice(0, 1500),
      source: convo ? 'qq-ui' : 'opencode',
      kind: resolvedKind,
    })}\n`, 'utf8')
  }
  catch {}
}

/** Read the merged AIRI card and flatten it exactly like the QQ module does. */
function readPersonaCard() {
  try {
    const st = fs.statSync(PERSONA_CARD_PATH)
    const card = JSON.parse(fs.readFileSync(PERSONA_CARD_PATH, 'utf8'))
    const text = typeof card?.systemPromptText === 'string'
      ? card.systemPromptText
      : [card?.systemPrompt, card?.description, card?.personality, card?.scenario].filter(Boolean).join('\n\n')
    const clean = String(text || '').trim()
    if (!clean) return null
    return { text: clean, mtime: st.mtimeMs }
  }
  catch (err) {
    log('persona card unreadable:', err?.message || err)
    return null
  }
}

/** Rewrite the persona block in AGENTS.md, keeping the generated tool guides. */
function syncPersonaToAgents(cardText) {
  const agentsPath = path.join(WS, 'AGENTS.md')
  let agents = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, 'utf8') : ''
  const block = `${PERSONA_BEGIN}\n${cardText}\n${PERSONA_END}`
  const begin = agents.indexOf(PERSONA_BEGIN)
  const end = agents.indexOf(PERSONA_END)
  if (begin >= 0 && end > begin) {
    agents = `${agents.slice(0, begin)}${block}${agents.slice(end + PERSONA_END.length)}`
    fs.writeFileSync(agentsPath, agents, 'utf8')
    return 'replaced'
  }
  // 第一次同步：卡放最上面，保留现有工具说明（它们都挂在 <!-- 注释 --> marker 后面）。
  const firstMarker = agents.indexOf('<!-- ')
  const tail = firstMarker >= 0 ? agents.slice(firstMarker) : ''
  fs.writeFileSync(agentsPath, `${block}\n\n${tail}`.trimEnd() + '\n', 'utf8')
  return 'inserted'
}

/** Step 0 — watch 人设卡 mtime：变了就重写 AGENTS.md + 重置 OpenCode 会话。 */
function startPersonaWatch() {
  const first = readPersonaCard()
  if (first) {
    personaCardSeenMtime = first.mtime
    try {
      const how = syncPersonaToAgents(first.text)
      personaNote(`persona loaded (${how}): ${PERSONA_CARD_PATH} (${first.text.length} chars)`)
    }
    catch (err) { personaNote('persona sync failed: ' + (err?.message || err)) }
  }
  setInterval(() => {
    const card = readPersonaCard()
    if (!card) return
    if (!personaCardSeenMtime) { personaCardSeenMtime = card.mtime; return }
    if (card.mtime === personaCardSeenMtime) return
    personaCardSeenMtime = card.mtime
    try { syncPersonaToAgents(card.text) }
    catch (err) { personaNote('persona sync failed: ' + (err?.message || err)) }
    // 等价于 POST /session {reset:true}：丢掉旧会话，下一轮用新 AGENTS.md 重建。
    currentSession = null
    personaNote(`persona reloaded: ${PERSONA_CARD_PATH} (${card.text.length} chars, session reset)`)
  }, 3000)
}

// ---------------------------------------------------------------------------
// 工具目录机制：工具清单是「目录文件」而不是提示词里的一大段手写清单。
// 目录由 apps/stage-tamagotchi/scripts/gen-tool-catalog.mjs 从真实工具定义
// （oc-brain 的 MCP tools/list + QQ 原生 TOOLS）自动生成；提示词只留一句话：
// 清单在 C:\tmp\airi-tools\README.md，需要什么自己去读（或调 tool_index 检索）。
// 旧的 OPENCODE-BRAIN-TOOLS / -SCHEDULE / -GAMES 三块手写说明会被删掉并迁移。
// ---------------------------------------------------------------------------
const TOOL_CATALOG_DIR = process.env.AIRI_TOOLS_DIR || 'C:\\tmp\\airi-tools'
const TOOL_CATALOG_MARKER = '<!-- AIRI-TOOL-CATALOG -->'
const TOOL_CATALOG_BLOCK = `${TOOL_CATALOG_MARKER}
## 工具目录（自己去查，不要背清单）
你的工具清单不在这个文件里，在 \`${TOOL_CATALOG_DIR}\\README.md\`：那是一个总目录，每个工具另有自己的一页 \`${TOOL_CATALOG_DIR}\\<工具名>.md\`（用途、参数、风险等级、调用示例）。需要用什么工具时，先去读目录（或用 \`tools.airi_tools.tool_index({ query: "关键词" })\` 按关键词检索），再按 \`tools.<server>.<tool>(args)\` 调用；目录由现有工具定义自动生成，不要凭记忆猜工具名，查不到就说没有这个能力，别编。
- 简单聊天不用翻目录；要动手（发消息 / 排定时任务 / 记忆 / 游戏 / 工程师沟通 / 画面）之前，先翻到对应条目再调。
`

// 智能家居行为约束（常驻提示）。跟工具目录一样由 ensureWorkspace 每次启动重写，
// 所以必须写进 normalizeToolGuide 的输出里，否则会被截掉。
// feyagate = 本机智能家居 MCP 门面（米家/涂鸦/美的/易微联/华为），控制设备有真实副作用。
const SMART_HOME_MARKER = '<!-- AIRI-SMART-HOME -->'
const SMART_HOME_BLOCK = `${SMART_HOME_MARKER}
## 智能家居设备（MCP server：feyagate）
- feyagate 连的是本机智能家居网关（米家 / 涂鸦 / 美的 / 易微联 / 华为）。代码里工具名是 \`tools.feyagate.device_list\`、\`tools.feyagate.device_specs\`、\`tools.feyagate.xiaomi_get_properties\`、\`tools.feyagate.xiaomi_set_property\`（工具目录里写作 \`device/list\`，调用时斜杠换成下划线）；不确定就先 \`search({ query: "关键词", namespace: "feyagate" })\`。
- 控制家里设备前必须先查：\`device/list\` 找到设备（拿 deviceId / 房间 / 名称），\`device/specs\` 确认 siid / piid 和取值类型；说不清是哪台就先问，别猜。
- 默认只读（device/list、device/specs、get_properties）；只有主人明确要求动某台设备时，才调 \`set_property\` / \`execute_action\` / \`scene/trigger\`。
- 电视、热水器、电脑、空调插座这类有副作用的设备（带电 / 可能损坏 / 吵到人），绝不做未授权的开关；没被明确点名就只汇报状态。
- 一次只动主人点名的那一台设备，不顺手改别的；做完用 get_properties 读回确认，把「哪台设备、从什么变成什么」说清楚，失败了就直说。
`

function normalizeToolGuide(agents) {
  const legacyMarkers = [
    '<!-- OPENCODE-BRAIN-TOOLS -->',
    '<!-- OPENCODE-BRAIN-SCHEDULE -->',
    '<!-- OPENCODE-BRAIN-GAMES -->',
  ]
  let earliest = -1
  for (const marker of [TOOL_CATALOG_MARKER, SMART_HOME_MARKER, ...legacyMarkers]) {
    const idx = agents.indexOf(marker)
    if (idx >= 0 && (earliest < 0 || idx < earliest)) earliest = idx
  }
  const base = earliest >= 0 ? agents.slice(0, earliest).trimEnd() : agents.trimEnd()
  return `${base}\n\n${TOOL_CATALOG_BLOCK}\n\n${SMART_HOME_BLOCK}`
}

/**
 * 探测一个 Streamable HTTP remote MCP 服务是否连通及工具数（initialize + tools/list）。
 * OpenCode 引擎自己不把 MCP 握手写进 brain 日志，排障与自动重连都复用这一套探测。
 */
const REMOTE_MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
const FEYAGATE_LAUNCHER = process.env.FEYAGATE_LAUNCHER
  || 'C:\\Users\\PC\\Documents\\deepseek-harness\\default-workspace\\tools\\start-feyagate.ps1'
let lastRemoteMcpUrls = {}
let feyagateLaunchInFlight = null
let feyagateLastLaunchAttemptAt = 0

async function probeRemoteMcp(url, timeoutMs = 4000) {
  const rpc = async (body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: REMOTE_MCP_HEADERS,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const raw = await res.text()
    if (!res.ok)
      throw new Error(`HTTP ${res.status}`)
    // 有状态网关回 SSE（data: {...}），无状态网关直接回 JSON，两种都认。
    const dataLine = raw.split(/\r?\n/).reverse().find(l => l.startsWith('data:'))
    const json = JSON.parse(dataLine ? dataLine.slice(5).trim() : raw)
    if (json.error)
      throw new Error(json.error.message || 'jsonrpc error')
    return json.result
  }
  const init = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'oc-brain', version: '2.0' } },
  })
  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const count = Array.isArray(list?.tools) ? list.tools.length : 0
  return { ok: true, serverInfo: init?.serverInfo ?? null, tools: count }
}

async function logRemoteMcpHealth(mcpCfg) {
  const urls = {}
  for (const [name, cfg] of Object.entries(mcpCfg || {})) {
    if (cfg?.type !== 'remote' || !cfg.url || cfg.disabled === true)
      continue
    urls[name] = cfg.url
    try {
      const res = await probeRemoteMcp(cfg.url, 8000)
      log(`MCP 已连通: ${name} ${cfg.url} server=${res.serverInfo?.name ?? '?'} tools=${res.tools}`)
    }
    catch (e) {
      log(`MCP 连不上: ${name} ${cfg.url} (${e?.message || e})`)
    }
  }
  lastRemoteMcpUrls = urls
}

/** 若本机 feyagate（38081）未就绪，调起无窗口启动脚本等待网关就绪。 */
async function ensureFeyagateReady({ cooldownMs = 30000 } = {}) {
  try {
    const first = await probeRemoteMcp(FE_YAGATE_MCP_URL, 1500)
    if (first.ok && first.tools > 0)
      return { ok: true, tools: first.tools, launched: false }
  }
  catch {}
  if (!fs.existsSync(FEYAGATE_LAUNCHER))
    return { ok: false, error: `launcher missing: ${FEYAGATE_LAUNCHER}` }
  const now = Date.now()
  if (feyagateLaunchInFlight)
    return feyagateLaunchInFlight
  if (cooldownMs > 0 && now - feyagateLastLaunchAttemptAt < cooldownMs)
    return { ok: false, error: 'feyagate launch in cooldown' }
  feyagateLastLaunchAttemptAt = now
  feyagateLaunchInFlight = new Promise((resolve) => {
    log('检测到 feyagate 未就绪，尝试后台拉起独立网关...')
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', FEYAGATE_LAUNCHER], {
      windowsHide: true,
      stdio: 'ignore',
    })
    const timer = setTimeout(() => {
      try { child.kill() }
      catch {}
      resolve({ ok: false, error: 'start-feyagate timeout' })
    }, 18000)
    child.once('exit', async () => {
      clearTimeout(timer)
      try {
        const check = await probeRemoteMcp(FE_YAGATE_MCP_URL, 2000)
        if (check.ok)
          log(`feyagate 已拉起就绪：tools=${check.tools}`)
        resolve({ ok: check.ok, tools: check.tools, launched: true })
      }
      catch (e) {
        resolve({ ok: false, error: String(e?.message || e), launched: true })
      }
    })
    child.once('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, error: err.message })
    })
  }).finally(() => {
    feyagateLaunchInFlight = null
  })
  return feyagateLaunchInFlight
}

/**
 * 同步 OpenCode 内存里失联的 remote MCP：启动时或运行时外接服务晚于 oc-brain 启动时，
 * OpenCode 会把该 server 标成 failed 且不会自己重连；探测端点已活时显式调 oc.mcp.connect 恢复。
 */
async function reconcileRemoteMcp({ forceReconnectFeyagate = false } = {}) {
  if (!oc?.mcp?.list || !oc?.mcp?.connect)
    return []
  const loc = { directory: WS }
  let feyagateWasRestarted = false
  try {
    const probe = await probeRemoteMcp(FE_YAGATE_MCP_URL, 1200)
    if (!probe.ok || probe.tools === 0) {
      const booted = await ensureFeyagateReady()
      feyagateWasRestarted = Boolean(booted?.launched && booted?.ok)
    }
  }
  catch {
    const booted = await ensureFeyagateReady()
    feyagateWasRestarted = Boolean(booted?.launched && booted?.ok)
  }
  let servers = []
  try {
    const res = await oc.mcp.list({ location: loc })
    servers = Array.isArray(res?.data) ? res.data : []
  }
  catch {
    return []
  }
  for (const s of servers) {
    const name = s?.name
    const status = s?.status?.status
    const url = lastRemoteMcpUrls[name]
    if (!name || !url)
      continue
    const needsReconnect = (status && status !== 'connected' && status !== 'disabled')
      || (name === 'feyagate' && (forceReconnectFeyagate || feyagateWasRestarted))
    if (!needsReconnect)
      continue
    try {
      const alive = await probeRemoteMcp(url, 1000)
      if (!alive.ok)
        continue
      await oc.mcp.connect({ server: name, location: loc })
      log(`MCP 自动重连成功: ${name} ${url} (prev=${status}, tools=${alive.tools})`)
    }
    catch (e) {
      log(`MCP 重连失败: ${name} (${e?.message || e})`)
    }
  }
  return servers
}

function ensureWorkspace() {
  fs.mkdirSync(WS, { recursive: true })

  // 工具目录（用户要求的核心机制）：提示词里不再写死工具清单，只留「目录在哪」。
  // 真正的清单由 scripts/gen-tool-catalog.mjs 从真实工具定义（MCP tools/list +
  // QQ 原生 TOOLS）自动生成到 C:\tmp\airi-tools\，她自己按需去翻。
  const agentsPath = path.join(WS, 'AGENTS.md')
  const agents = fs.existsSync(agentsPath)
    ? fs.readFileSync(agentsPath, 'utf8')
    : '你是「大肥鱼小姐」，DeepSeek 的拟人形象，住在主人的电脑里。\n'
  const normalized = normalizeToolGuide(agents)
  if (normalized !== agents) fs.writeFileSync(agentsPath, normalized, 'utf8')

  // Build OpenCode config WITHOUT storing any API keys inside opencode.json
  const baseURL = process.env.DEEPSEEK_API_BASE || 'http://127.0.0.1:7863/v1'
  // oc2api 本地免费网关（OpenAI 兼容）。OpenCode SDK 2.3.0 里自定义 provider 必须带 `npm`
  // 字段，且用到的模型必须先在 models 里声明，否则 provider 不会被注册、switchModel 静默失效。
  const FREE_BASE = process.env.OC_BRAIN_FREE_BASE || 'http://127.0.0.1:7864/v1'
  const FREE_KEY = process.env.OC_BRAIN_FREE_KEY || 'oc2api-local-key'
  // 跨池回退的前提：两个 provider 都注册。o2a = 本机免费池(oc2api:7864)，
  // deepseek = WorkBuddy 池(7863)。每个 provider 的 models 至少声明候选链里用到的
  // 模型，外加三个已知免费模型 id；不属于该池目录的名字只会在被显式选中时报错，
  // 不影响候选链本身。
  const FREE_MODEL_IDS = ['hy4flash-free', 'hy4-flash-free', 'deepseek-v4.1-flash-free']
  const DEEPSEEK_EXTRA_IDS = ['hy4flash', 'deepseek-v4-flash', 'deepseek-v4.1-flash']
  function providerModelMap(providerID) {
    const ids = MODEL_CHAIN.filter(r => r.provider === providerID).map(r => r.model)
    const extra = providerID === 'deepseek' ? DEEPSEEK_EXTRA_IDS : []
    return Object.fromEntries([...new Set([...ids, ...FREE_MODEL_IDS, ...extra])].map(id => [id, { name: id }]))
  }
  const customHubPath = path.join(USER_DATA, 'model-providers.json')
  let customProviders = []
  try {
    if (fs.existsSync(customHubPath)) {
      const parsed = JSON.parse(fs.readFileSync(customHubPath, 'utf8'))
      if (Array.isArray(parsed?.providers))
        customProviders = parsed.providers.filter(p => p && p.enabled !== false && p.slug && p.baseUrl)
    }
  }
  catch {}

  const cfg = {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      o2a: {
        npm: '@ai-sdk/openai-compatible',
        name: 'o2a',
        options: { baseURL: FREE_BASE, apiKey: FREE_KEY },
        models: providerModelMap('o2a'),
      },
      // deepseek 池原本就有定义：保留 options.baseURL(7863) 和逐模型 reasoningEffort，
      // 只把 models 换成「候选链 + 已知免费模型」的并集（不重复添加 provider 定义）。
      deepseek: {
        options: { baseURL, reasoningEffort: 'none' },
        models: Object.fromEntries(Object.entries(providerModelMap('deepseek'))
          .map(([id, v]) => [id, { ...v, options: { reasoningEffort: 'none' } }])),
      },
      ...Object.fromEntries(
        customProviders
          .filter(p => p.slug !== 'o2a' && p.slug !== 'deepseek')
          .map((p) => {
            const modelsList = Array.isArray(p.models) ? p.models.filter(Boolean) : []
            return [
              p.slug,
              {
                npm: p.protocol === 'anthropic' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible',
                name: p.name || p.slug,
                options: {
                  baseURL: p.baseUrl,
                  ...(p.apiKey ? { apiKey: p.apiKey } : {}),
                },
                models: Object.fromEntries(modelsList.map(id => [id, { name: id }])),
              },
            ]
          }),
      ),
    },
    model: modelRefLabel(MODEL_CHAIN[0]) || 'o2a/hy4-flash-free',
    mcp: {
      airi_memory: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'airi-memory', 'airi-memory.mjs')],
        enabled: true,
      },
      // 工具目录检索器：工具清单由脚本生成到 C:\tmp\airi-tools\，她按需检索，
      // 不在提示词里背清单（配合 AGENTS.md 里的 TOOL-CATALOG 说明）。
      airi_tools: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'airi-tools', 'airi-tools.mjs')],
        environment: { AIRI_TOOLS_DIR: TOOL_CATALOG_DIR },
        enabled: true,
      },
      airi_fleet: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'airi-fleet', 'airi-fleet-mcp.mjs')],
        environment: { OC_BRAIN_URL: `http://127.0.0.1:${PORT}` },
        enabled: true,
      },
      // [games] begin
      game_pack: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'game-pack', 'game-pack-mcp.mjs')],
        enabled: true,
      },
      game_orch: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'game-orch', 'game-orch-mcp.mjs')],
        environment: { OC_BRAIN_URL: `http://127.0.0.1:${PORT}` },
        enabled: true,
      },
      // [games] end
      // [scheduler] begin
      airi_schedule: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'airi-schedule', 'airi-schedule.mjs')],
        environment: { OC_BRAIN_URL: `http://127.0.0.1:${PORT}` },
        enabled: true,
      },
      // [scheduler] end
      agent_comm: {
        type: 'remote',
        url: 'http://127.0.0.1:18795/mcp',
        enabled: true,
      },
      stardew: {
        type: 'remote',
        url: 'http://127.0.0.1:18080/mcp',
        enabled: true,
      },
      daily_grind: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'daily-grind', 'daily-grind-mcp.mjs')],
        enabled: true,
      },
      engineer_comm: {
        type: 'local',
        command: ['C:\\Program Files\\nodejs\\node.exe', path.join(APP_ROOT, 'resources', 'engineer-comm', 'engineer-comm.mjs')],
        environment: { ENGINEER_COMM_DIR: TEAM_BUS_DIR },
        enabled: true,
      },
      factorio: {
        // 经本地 HTTP MCP 桥（127.0.0.1:18084）暴露单例 factorio-mcp.exe，避免每个会话各 spawn 一个抢角色 agent
        type: 'remote',
        url: 'http://127.0.0.1:18084/mcp',
        enabled: true,
      },
      rimworld: {
        // 18087 = AICoop HTTP 桥（aicoop-http.mjs → 游戏内 AICoopCompanion 命名管道）；18081 旧 rimUIMCP 桥已废弃
        type: 'remote',
        url: 'http://127.0.0.1:18087/mcp',
        enabled: true,
      },
      // 智能家居 MCP 门面（米家 / 涂鸦 / 美的 / 易微联 / 华为，Streamable HTTP，本机无鉴权）。
      // 38081 = MCP 门面（protocol 2025-03-26，无状态）；38080 = 后台 REST。
      // 设备工具形如 tools.feyagate.device/list、tools.feyagate.xiaomi/set_property。
      feyagate: {
        type: 'remote',
        url: FE_YAGATE_MCP_URL,
        enabled: true,
      },
    },
  }
  fs.writeFileSync(path.join(WS, 'opencode.json'), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
  // OpenCode 引擎不会把 MCP 握手写进 brain 日志，这里补一条「连上没」的探活记录（后台跑，不阻塞启动）。
  void logRemoteMcpHealth(cfg.mcp)
}

function resolveSdkUrl() {
  // Engine override: point at another @opencode/sdk checkout to switch engine
  // version without touching the AIRI bundle. tools\oc-engine.ps1 flips this.
  const override = process.env.OC_SDK_ENTRY
  if (override && fs.existsSync(override))
    return `file:///${path.resolve(override).replaceAll('\\', '/')}`
  const candidates = [
    path.join(APP_ROOT, '..', '..', 'node_modules', '.pnpm'),
    'C:\\Users\\PC\\AppData\\Local\\Temp\\ref\\airi\\node_modules\\.pnpm',
  ]
  for (const pnpm of candidates) {
    if (!fs.existsSync(pnpm))
      continue
    const dirs = fs.readdirSync(pnpm).filter(d => d.startsWith('@opencode+sdk@'))
    if (dirs.length)
      return `file:///${path.join(pnpm, dirs[0], 'node_modules/@opencode/sdk/dist/index.js').replaceAll('\\', '/')}`
  }
  const direct = path.join(APP_ROOT, 'node_modules', '@opencode', 'sdk', 'dist', 'index.js')
  if (fs.existsSync(direct))
    return `file:///${direct.replaceAll('\\', '/')}`
  throw new Error('无法找到 @opencode/sdk dist/index.js')
}

// =========================================================================
// 1. AIRI Subordinate Game Fleet & 90s Auto-Watchdog (inside oc-brain!)
// =========================================================================
const EXECUTOR_SPECS = [
  {
    id: 'stardew',
    name: '星露谷物语',
    port: 18080,
    script: path.join(APP_ROOT, 'resources', 'stardew-play', 'stardew-play.mjs'),
    bugOwner: 'engineer',
    defaultGoal: '继续自主经营农场、照顾作物动物并高效下矿采集。',
  },
  {
    id: 'rimworld',
    name: '环世界 1.6',
    port: 18087,
    script: path.join(APP_ROOT, 'resources', 'rimworld-play', 'rimworld-play.mjs'),
    bugOwner: 'resident-2',
    defaultGoal: '持续经营殖民地，安排小人种植/建造/储存与防卫，保持 1 倍速推进。',
  },
  {
    id: 'factorio',
    name: '异星工厂 2.1',
    // 18084 = factorio-mcp-http HTTP 桥（真正的 MCP 端点）；18082 是旧执行器遗留端口，已废弃。
    port: 18084,
    script: path.join(APP_ROOT, 'resources', 'factorio-play', 'factorio-play.mjs'),
    bugOwner: 'resident-1',
    defaultGoal: '100% 零作弊开荒建厂：挖煤 -> 铁矿贴脸热能矿机直插石炉全自动炼铁 -> 收铁板扩建产线。',
  },
  {
    id: 'minecraft',
    name: '我的世界',
    port: 18083,
    script: path.join(APP_ROOT, 'resources', 'minecraft-play', 'minecraft-play.mjs'),
    bugOwner: 'antigravity',
    defaultGoal: '采集生存并积累 Voyager 技能库。',
  },
]

const fleet = new Map()
for (const spec of EXECUTOR_SPECS) {
  fleet.set(spec.id, { spec, proc: null, pid: undefined, recentLogs: [], rpcSeq: 0, healthNote: '待巡检', lastStatus: null })
}

let watchdogEnabled = true
let lastWatchdogAt = ''
let lastWatchdogSummary = 'AIRI OpenCode 自动哨兵已待命（每 90 秒巡检，仅对期望运行的游戏上报异常）'
const lastAlertAt = new Map()
const lastAlertSignature = new Map()
const desiredGamesUp = new Set()

function pushFleetLog(entry, line) {
  const clean = String(line || '').replace(/\r/g, '').trim()
  if (!clean)
    return
  entry.recentLogs.push(`[${new Date().toTimeString().slice(0, 8)}] ${clean.slice(0, 180)}`)
  if (entry.recentLogs.length > 14)
    entry.recentLogs.splice(0, entry.recentLogs.length - 14)
}

function sendExecutorRpc(entry, method, params = {}) {
  if (!entry.proc?.stdin || entry.proc.killed)
    return
  try {
    entry.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++entry.rpcSeq, method, params })}\n`)
  }
  catch {}
}

function startExecutor(gameId, goal) {
  const entry = fleet.get(gameId)
  if (!entry)
    return { ok: false, message: `未知游戏执行器: ${gameId}` }
  if (entry.proc && !entry.proc.killed)
    return { ok: true, message: `${entry.spec.name} 执行器已在运行 (PID=${entry.pid})`, pid: entry.pid }
  if (!fs.existsSync(entry.spec.script))
    return { ok: false, message: `脚本不存在: ${entry.spec.script}` }

  const child = spawn('C:\\Program Files\\nodejs\\node.exe', [entry.spec.script], {
    cwd: path.dirname(entry.spec.script),
    env: {
      ...process.env,
      ...(gameId === 'stardew' ? stardewPlayEnv : {}),
      GAME_PLAY_MODEL: 'hy4flash-free',
      STARDEW_PLAY_MODEL: stardewPlayEnv.STARDEW_PLAY_MODEL || 'hy4flash-free',
      ENGINEER_COMM_DIR: TEAM_BUS_DIR,
      HY4_JOBS_PATH: HY4_JOBS_FILE,
      // [games] begin —— 执行器必须连到真实在跑的 MCP 桥，而不是资源里旧的默认端口
      STARDEW_MCP_URL: process.env.STARDEW_MCP_URL || 'http://127.0.0.1:18080/mcp',
      RIMWORLD_MCP_URL: process.env.RIMWORLD_MCP_URL || 'http://127.0.0.1:18087/mcp',
      FACTORIO_MCP_URL: process.env.FACTORIO_MCP_URL || 'http://127.0.0.1:18084/mcp',
      // [games] end
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  entry.proc = child
  entry.pid = child.pid
  desiredGamesUp.add(gameId)
  pushFleetLog(entry, `OpenCode 大脑已拉起 ${entry.spec.name} 执行器 (PID=${child.pid})`)

  child.stdout?.on('data', c => String(c).split('\n').forEach(l => pushFleetLog(entry, l)))
  child.stderr?.on('data', c => String(c).split('\n').forEach(l => l.trim() && pushFleetLog(entry, l)))
  child.on('exit', (code) => {
    pushFleetLog(entry, `执行器退出 (code=${code ?? 'null'})`)
    if (entry.proc === child) {
      entry.proc = null
      entry.pid = undefined
    }
  })

  setTimeout(() => {
    sendExecutorRpc(entry, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'airi-opencode-brain', version: '2.0.0' },
    })
  }, 400)
  setTimeout(() => {
    const toolName = 'play'
    sendExecutorRpc(entry, 'tools/call', { name: toolName, arguments: { goal: goal || entry.spec.defaultGoal } })
    pushFleetLog(entry, `下发主线 -> ${goal || entry.spec.defaultGoal}`)
  }, 1200)

  return { ok: true, message: `已启动 ${entry.spec.name} 执行器 (PID=${child.pid})`, pid: child.pid }
}

function stopExecutor(gameId) {
  desiredGamesUp.delete(gameId)
  const entry = fleet.get(gameId)
  if (!entry)
    return { ok: false, message: `未知游戏执行器: ${gameId}` }
  if (!entry.proc || entry.proc.killed)
    return { ok: true, message: `${entry.spec.name} 当前未运行` }
  sendExecutorRpc(entry, 'tools/call', { name: 'stop', arguments: {} })
  try {
    entry.proc.kill()
  }
  catch {}
  entry.proc = null
  entry.pid = undefined
  pushFleetLog(entry, '已停止执行器')
  return { ok: true, message: `已停止 ${entry.spec.name} 执行器` }
}

function reportAlertToTeam(alertKey, to, title, detail) {
  const now = Date.now()
  const sig = `${to}|${title}|${detail}`
  const prevSig = lastAlertSignature.get(alertKey)
  const cooldownMs = prevSig === sig ? 60 * 60_000 : 6 * 60_000
  if (now - (lastAlertAt.get(alertKey) || 0) < cooldownMs)
    return
  lastAlertAt.set(alertKey, now)
  lastAlertSignature.set(alertKey, sig)
  try {
    fs.mkdirSync(TEAM_BUS_DIR, { recursive: true })
    const metaPath = path.join(TEAM_BUS_DIR, 'meta.json')
    const busPath = path.join(TEAM_BUS_DIR, 'bus.jsonl')
    let meta = { inboxSeq: 0, outboxSeq: 0, busSeq: 440 }
    if (fs.existsSync(metaPath)) {
      try {
        meta = { ...meta, ...JSON.parse(fs.readFileSync(metaPath, 'utf8')) }
      }
      catch {}
    }
    const busId = ++meta.busSeq
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8')
    const ts = new Date().toISOString()
    fs.appendFileSync(busPath, `${JSON.stringify({
      id: busId,
      ts,
      from: 'airi',
      to,
      category: 'problem',
      message: `【OpenCode 本体哨兵巡检告警】${title}\n${detail}`,
      context: 'oc-brain-watchdog',
      inReplyTo: null,
      read: false,
    })}\n`, 'utf8')
    if (to === 'resident-1' || to === 'resident-2' || to === 'engineer') {
      fs.appendFileSync(HY4_JOBS_FILE, `${JSON.stringify({
        id: `j-ocwatch-${busId}`,
        createdAt: ts,
        from: 'airi-opencode-brain',
        to,
        status: 'pending',
        title,
        detail,
      })}\n`, 'utf8')
    }
  }
  catch {}
}

async function callMcpBrief(port, name) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
      signal: AbortSignal.timeout(2200),
    })
    if (!res.ok)
      return null
    const j = await res.json()
    return j?.result?.content?.[0]?.text ?? null
  }
  catch {
    return null
  }
}

async function probeGame(spec) {
  const entry = fleet.get(spec.id)
  let online = false
  let summary = '未连接'
  const probeMcp = async (timeoutMs) => {
    const m = await fetch(`http://127.0.0.1:${spec.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (m.ok) {
      online = true
      summary = 'MCP 在线'
    }
  }
  try {
    if (spec.id === 'stardew') {
      await probeMcp(3000)
    }
    else {
      const res = await fetch(`http://127.0.0.1:${spec.port}/health`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) {
        online = true
        summary = (await res.text()).slice(0, 120) || '在线'
      }
      else {
        await probeMcp(2500)
      }
    }
  }
  catch {}

  if (online && spec.id === 'rimworld') {
    const txt = await callMcpBrief(spec.port, 'get_colony_state')
    if (txt) {
      try {
        const j = JSON.parse(txt)
        const cLen = Array.isArray(j.colonists) ? j.colonists.length : 0
        summary = `${j.programState || '?'} · ${j.mapId || '无地图'} · tick=${j.gameTick ?? 0} · 殖民者=${cLen}人`
        entry.healthNote = j.programState === 'Playing' && cLen > 0 ? '实机游玩正常' : '游戏未运行或未进图'
      }
      catch {}
    }
  }
  else if (online && spec.id === 'factorio') {
    let txt = await callMcpBrief(spec.port, 'get_state')
    if (!txt || /Unknown tool: get_state/i.test(txt))
      txt = await callMcpBrief(spec.port, 'status')
    if (txt) {
      try {
        const j = JSON.parse(txt)
        if (j.ok) {
          const pos = j.position ? `(${Math.round(j.position.x)},${Math.round(j.position.y)})` : ''
          summary = `${j.mode} · tick=${j.tick} · ${pos} · 煤=${j.inventory?.coal ?? 0} 铁板=${j.inventory?.['iron-plate'] ?? 0} · 任务=${j.active_task?.type || '待命'}`
          entry.healthNote = '零作弊物理运行中'
        }
        else {
          summary = txt.slice(0, 140)
          entry.healthNote = '状态异常'
        }
      }
      catch {
        summary = txt.replace(/\s+/g, ' ').slice(0, 140)
        if (/Connected to Factorio/i.test(txt))
          entry.healthNote = '零作弊物理运行中'
      }
    }
  }
  else if (online && spec.id === 'stardew') {
    const turnLogs = entry.recentLogs.filter(l => /\bturn=\d+/.test(l))
    const recentFour = turnLogs.slice(-4)
    const stalled = Boolean(entry.proc && !entry.proc.killed && recentFour.length >= 4 && recentFour.every(l => /\bactions=0\b/.test(l)))
    entry.healthNote = stalled ? '执行器连续 0 动作停滞' : 'SMAPI MCP 在线'
  }
  else {
    entry.healthNote = '桥接离线'
  }

  const item = {
    id: spec.id,
    name: spec.name,
    port: spec.port,
    online,
    summary,
    executorRunning: Boolean(entry.proc && !entry.proc.killed),
    executorPid: entry.pid,
    healthNote: entry.healthNote,
    recentLogs: entry.recentLogs.slice(-5),
  }
  entry.lastStatus = item
  return item
}

async function runWatchdogSweep() {
  const games = await Promise.all(EXECUTOR_SPECS.map(probeGame))
  const alerts = []
  for (const g of games) {
    const isDesired = desiredGamesUp.has(g.id) || g.executorRunning
    if (g.id === 'rimworld' && (!g.online || !g.summary.includes('Playing'))) {
      if (isDesired) {
        alerts.push(`环世界(${g.online ? g.summary : '离线'})`)
        reportAlertToTeam('rimworld-down', g.online ? 'resident-2' : 'antigravity', '环世界未处于游玩态', g.summary)
      }
      else {
        lastAlertSignature.delete('rimworld-down')
      }
    }
    if (g.id === 'factorio' && (!g.online || g.summary.includes('Error') || g.summary.includes('Cannot execute'))) {
      if (isDesired || (g.online && (g.summary.includes('Error') || g.summary.includes('Cannot execute')))) {
        alerts.push(`异星工厂(${g.online ? 'Mod报错' : '离线'})`)
        reportAlertToTeam('factorio-err', g.online ? 'resident-1' : 'antigravity', '异星工厂状态异常', g.summary)
      }
      else {
        lastAlertSignature.delete('factorio-err')
      }
    }
    if (g.id === 'stardew' && !g.online) {
      if (isDesired) {
        alerts.push('星露谷离线')
        reportAlertToTeam('stardew-off', 'engineer', '星露谷 SMAPI MCP 离线', ':18080 无响应')
      }
      else {
        lastAlertSignature.delete('stardew-off')
      }
    }
  }
  lastWatchdogAt = new Date().toISOString()
  const onNames = games.filter(g => g.online).map(g => g.name).join(' / ') || '无（待命休眠）'
  lastWatchdogSummary = alerts.length
    ? `⚠️ 巡检发现 ${alerts.length} 项异常并已上报总线：${alerts.join('；')}`
    : `✅ 巡检正常（在线：${onNames}）`
  return { games, watchdog: { enabled: watchdogEnabled, lastAt: lastWatchdogAt, summary: lastWatchdogSummary }, updatedAt: lastWatchdogAt }
}

function readTeamOpsExtras() {
  const teamMessages = []
  const busPath = path.join(TEAM_BUS_DIR, 'bus.jsonl')
  if (fs.existsSync(busPath)) {
    try {
      for (const l of fs.readFileSync(busPath, 'utf8').trim().split('\n').slice(-18)) {
        try {
          const r = JSON.parse(l)
          if (r?.message) {
            teamMessages.push({
              id: Number(r.id ?? 0),
              ts: String(r.ts ?? ''),
              from: String(r.from ?? ''),
              to: r.to ?? null,
              category: String(r.category ?? 'message'),
              message: String(r.message).slice(0, 420),
            })
          }
        }
        catch {}
      }
    }
    catch {}
  }
  let pendingJobs = 0
  if (fs.existsSync(HY4_JOBS_FILE)) {
    try {
      for (const l of fs.readFileSync(HY4_JOBS_FILE, 'utf8').trim().split('\n')) {
        try {
          const r = JSON.parse(l)
          if (!r.status || r.status === 'pending' || r.status === 'in_progress')
            pendingJobs++
        }
        catch {}
      }
    }
    catch {}
  }
  let memoryCount = 927
  const memCandidates = ['C:\\tmp\\airi-existing-memory.json', path.join(USER_DATA, 'memory.json')]
  for (const memPath of memCandidates) {
    if (fs.existsSync(memPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(memPath, 'utf8'))
        const count = Array.isArray(m) ? m.length : (Array.isArray(m?.memories) ? m.memories.length : 0)
        if (count > 0) {
          memoryCount = count
          break
        }
      }
      catch {}
    }
  }
  return { teamMessages: teamMessages.reverse(), pendingJobs, memoryCount }
}

// =========================================================================
// 2. OpenCode 2.3.0 Runtime + SSE Streaming + Fallback Chain
// =========================================================================
loadGatewayConfig()
ensureWorkspace()

let oc = null
let currentSession = null
let activeIdx = 0
let activeModel = MODEL_CHAIN[0].model
let activeProvider = MODEL_CHAIN[0].provider
let consecutiveModelFailures = 0
let modelFallbackInFlight = false
const clients = new Set()
const toolNames = new Map()
let busyTurn = null

// ---------------------------------------------------------------------------
// 跨 provider 模型回退：候选链 → 429/超时/连不上/Model unavailable 时顺移，
// 成功即停并记住当前生效项；连续失败 3 次回到链首轻量重探（不做定时器）。
// 说明：OpenCode 的 sessions.switchModel 只改会话配置、不发网络请求，所以
// 「429/池不可用」真正的判据有两条：①启动时对候选做真实轻量 chat 探测；
// ②会话执行失败事件 session.execution.failed 里按错误信息回退重试。
// ---------------------------------------------------------------------------
const MODEL_FAILURE_RE = /429|too many requests|rate.?limit|quota|limit exceeded|unavailable|connection|fetch failed|timeout|timed out|econnrefused|econnreset|network|overloaded|capacity|model not found|no such model/i

function isModelFallbackError(msg) {
  return MODEL_FAILURE_RE.test(String(msg || ''))
}

/** 候选项对应的 OpenAI 兼容端点：优先读取设置页注册的模型源，再回退到 o2a(7864) / deepseek(7863)。 */
function providerEndpoint(ref) {
  const provider = ref.provider || ref.providerID
  const model = ref.model || ref.id
  try {
    const customHubPath = path.join(USER_DATA, 'model-providers.json')
    if (fs.existsSync(customHubPath)) {
      const parsed = JSON.parse(fs.readFileSync(customHubPath, 'utf8'))
      const found = Array.isArray(parsed?.providers)
        ? parsed.providers.find(p => p && p.enabled !== false && p.slug === provider && p.baseUrl)
        : null
      if (found) {
        return {
          url: `${String(found.baseUrl).replace(/\/+$/, '')}/chat/completions`,
          key: String(found.apiKey || ''),
          model,
        }
      }
    }
  }
  catch {}
  const isFree = provider === 'o2a'
  const base = isFree
    ? (process.env.OC_BRAIN_FREE_BASE || 'http://127.0.0.1:7864/v1')
    : (process.env.DEEPSEEK_API_BASE || 'http://127.0.0.1:7863/v1')
  const key = isFree
    ? (process.env.OC_BRAIN_FREE_KEY || 'oc2api-local-key')
    : (process.env.DEEPSEEK_API_KEY || '')
  return { url: `${base.replace(/\/+$/, '')}/chat/completions`, key, model }
}

/** 轻量探测：真发一条 max_tokens=2 的 chat；429/超时/连不上都会抛错。 */
async function probeModelCandidate(ref, timeoutMs = 6000) {
  const { url, key, model } = providerEndpoint(ref)
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 2, stream: false }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok)
    throw new Error(`HTTP ${res.status}`)
  return true
}

/**
 * 选模型：先试 preferred（默认当前生效项），失败后顺移候选链其它项，成功即停。
 * sessionID 存在时把候选应用到 OpenCode 会话；probe=true 时先做真实轻量探测。
 * 成功时记住 activeProvider/activeModel/activeIdx；发生切换落一行
 * `[brain] 模型回退: provider/model → provider/model`。全部失败才抛错。
 */
async function selectModelCandidate({ sessionID = null, preferred = null, probe = false } = {}) {
  const order = []
  const push = (ref) => {
    if (ref && !order.some(x => modelRefLabel(x) === modelRefLabel(ref)))
      order.push(ref)
  }
  push(preferred)
  for (const ref of MODEL_CHAIN)
    push(ref)
  let lastErr = null
  for (const ref of order) {
    try {
      if (probe)
        await probeModelCandidate(ref)
      if (sessionID)
        await oc.sessions.switchModel({ sessionID, model: { providerID: ref.provider, id: ref.model } })
      const prevLabel = modelRefLabel({ provider: activeProvider, model: activeModel })
      const nextLabel = modelRefLabel(ref)
      const idx = MODEL_CHAIN.findIndex(r => modelRefLabel(r) === nextLabel)
      if (idx >= 0)
        activeIdx = idx
      activeProvider = ref.provider
      activeModel = ref.model
      if (prevLabel && prevLabel !== nextLabel)
        log(`[brain] 模型回退: ${prevLabel} → ${nextLabel}`)
      return ref
    }
    catch (e) {
      lastErr = e
      log(`[brain] 候选模型不可用: ${modelRefLabel(ref)}（${String(e?.message || e).slice(0, 160)}）`)
    }
  }
  throw lastErr || new Error('所有候选模型都不可用')
}

/** 启动时按候选链轻量探测：免费池 429/不可用时自动落到 WorkBuddy 池。 */
async function initModelChain() {
  try {
    const ref = await selectModelCandidate({ preferred: MODEL_CHAIN[0], probe: true })
    log(`[brain] 启动模型候选: ${modelRefLabel(ref)}`)
  }
  catch (e) {
    activeIdx = 0
    activeProvider = MODEL_CHAIN[0].provider
    activeModel = MODEL_CHAIN[0].model
    log(`[brain] 启动探测全部失败，先按链首 ${modelRefLabel(MODEL_CHAIN[0])} 启动（首轮会再试）: ${e?.message || e}`)
  }
}

function broadcast(sessionID, evt) {
  const payload = `data: ${JSON.stringify(evt)}\n\n`
  const targetId = resolveSessionAlias(sessionID)
  for (const c of clients) {
    if (c.sessionID && targetId && resolveSessionAlias(c.sessionID) !== targetId)
      continue
    try {
      c.res.write(payload)
    }
    catch {}
  }
}

async function ensureSession(title) {
  if (currentSession)
    return currentSession
  const s = await oc.sessions.create({ title: title || '大肥鱼 OpenCode', location: { directory: WS } })
  currentSession = s.id
  // 新会话沿用当前生效候选（已回退到 deepseek 时不再每条消息都重试挂掉的免费池）；
  // switchModel 若失败（会话不存在 / 模型未注册），自动顺移候选链。
  const ref = await selectModelCandidate({
    sessionID: currentSession,
    preferred: MODEL_CHAIN[activeIdx] || MODEL_CHAIN[0],
  })
  log('新建 OpenCode 会话:', currentSession, '模型:', modelRefLabel(ref))
  return currentSession
}

async function pumpOpenCodeEvents() {
  try {
    for await (const ev of oc.events.subscribe()) {
      const d = ev?.data || {}
      if (d.sessionID && currentSession && resolveSessionAlias(d.sessionID) !== resolveSessionAlias(currentSession))
        continue
      switch (ev.type) {
        case 'session.text.delta':
          if (busyTurn)
            busyTurn.text += (d.delta ?? d.text ?? '')
          broadcast(d.sessionID, { type: 'text', text: d.delta ?? d.text ?? '' })
          break
        case 'session.reasoning.delta':
          broadcast(d.sessionID, { type: 'reasoning', text: d.delta ?? '' })
          break
        case 'session.tool.called': {
          const name = d.name || d.toolName || 'execute'
          toolNames.set(d.id, name)
          const input = d.input || d.args || null
          // 工具调用落一行日志（原来只走 SSE 不落盘，验收/排障时看不到调用链）。参数截断防日志爆。
          log(`tool: ${name} ${JSON.stringify(input ?? {}).slice(0, 400)}`)
          broadcast(d.sessionID, { type: 'tool.start', id: d.id, name, input })
          break
        }
        case 'session.tool.success':
        case 'session.tool.failed':
          log(`tool ${ev.type === 'session.tool.success' ? 'ok' : 'FAILED'}: ${toolNames.get(d.id) || 'execute'}`)
          broadcast(d.sessionID, {
            type: 'tool.end',
            id: d.id,
            name: toolNames.get(d.id) || 'execute',
            ok: ev.type === 'session.tool.success',
            text: JSON.stringify(d.content ?? d.output ?? d.error ?? '').slice(0, 2000),
          })
          break
        case 'session.step.ended':
          if (d.tokens) {
            broadcast(d.sessionID, {
              type: 'usage',
              input: d.tokens.input,
              output: d.tokens.output,
              cacheRead: d.tokens.cache?.read ?? 0,
              cost: d.cost ?? 0,
            })
          }
          break
        case 'session.execution.succeeded': {
          if (busyTurn?.text) {
            // bug4 修复：执行器中间叙述（英文思考流/任务过程）不再写进 QQ 历史。
            // 原实现 appendQqSync('大肥鱼小姐', busyTurn.text, 100000001) 会让
            // "I'll start by reading the SOP..." 这类过程文字混进私聊，已移除；
            // 只保留会话元信息，历史里只允许 qq-onebot 真正发出去的聊天内容。
            recordSessionMeta(d.sessionID || currentSession, { lastPreview: busyTurn.text.slice(0, 80), model: activeModel })
            log('execution narration not written to qq-history:', busyTurn.text.slice(0, 60).replace(/\s+/g, ' '))
          }
          busyTurn = null
          consecutiveModelFailures = 0
          broadcast(d.sessionID, { type: 'done', model: activeModel })
          break
        }
        case 'session.execution.failed': {
          const e = d.error ?? {}
          let msg = e.message || e.type || 'failed'
          try {
            const body = typeof e.response?.body === 'string' ? JSON.parse(e.response.body) : e.response?.body
            if (body?.error?.message)
              msg = body.error.message
            else if (body?.message)
              msg = body.message
          }
          catch {}
          const sMsg = String(msg)
          if (busyTurn && isModelFallbackError(sMsg) && !modelFallbackInFlight) {
            consecutiveModelFailures++
            // 连续 3 次模型失败：回到链首轻量重探一次（不起定时器）；否则顺移当前链下一项。
            // 全部候选都失败才落到下面的 error 广播（上层已有降级日志）。
            let preferred = null
            let probe = false
            if (consecutiveModelFailures >= 3) {
              consecutiveModelFailures = 0
              preferred = MODEL_CHAIN[0]
              probe = true
              log(`[brain] 连续 3 次模型失败，回到链首重探: ${modelRefLabel(preferred)}`)
            }
            else {
              preferred = MODEL_CHAIN[activeIdx + 1] || null
            }
            if (preferred) {
              modelFallbackInFlight = true
              try {
                const ref = await selectModelCandidate({ sessionID: d.sessionID, preferred, probe })
                broadcast(d.sessionID, { type: 'status', text: `模型不可用，已自动切换到 ${modelRefLabel(ref)} 重试…`, model: ref.model })
                log(`[brain] 模型失败重试: ${modelRefLabel(ref)}（失败原因: ${sMsg.slice(0, 120)}）`)
                await oc.sessions.prompt({ sessionID: d.sessionID, text: busyTurn.prompt })
                modelFallbackInFlight = false
                break
              }
              catch (retryErr) {
                modelFallbackInFlight = false
                log(`[brain] 模型回退全部失败: ${retryErr?.message || retryErr}`)
              }
            }
          }
          busyTurn = null
          broadcast(d.sessionID, { type: 'error', code: e.status || e.type, message: sMsg.slice(0, 300) })
          broadcast(d.sessionID, { type: 'done', model: activeModel })
          break
        }
      }
    }
  }
  catch (e) {
    log('event stream ended:', e?.message || e)
  }
}

setInterval(() => {
  if (watchdogEnabled)
    void runWatchdogSweep().catch(() => {})
}, 90_000)
setTimeout(() => {
  if (watchdogEnabled)
    void runWatchdogSweep().catch(() => {})
}, 4_000)

function readRawBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

// ---- plugin channel: let the OpenCode GUI plugin run turns as OpenCode itself ----
let brainMode = (process.env.OC_BRAIN_MODE || 'native').trim()
const sessionAlias = new Map()

function resolveSessionAlias(id) {
  let cur = id ? String(id) : ''
  for (let i = 0; i < 8 && cur && sessionAlias.has(cur); i++)
    cur = sessionAlias.get(cur)
  return cur || null
}

function isSessionNotFoundError(err) {
  const msg = String(err?.message || err || '')
  return /session.*not found|not.?found/i.test(msg)
}

function pruneSessionMeta(deadId) {
  if (!deadId)
    return
  try {
    const list = readSessionsIndex().filter(s => s && s.id !== deadId)
    fs.mkdirSync(path.dirname(SESSIONS_INDEX_PATH), { recursive: true })
    fs.writeFileSync(SESSIONS_INDEX_PATH, JSON.stringify(list.slice(0, 60), null, 2), 'utf8')
  }
  catch {}
}

async function rebindDeadSession(deadId, title) {
  if (!deadId || currentSession === deadId || resolveSessionAlias(currentSession) === deadId)
    currentSession = null
  const fresh = await ensureSession(title)
  if (deadId && deadId !== fresh)
    sessionAlias.set(deadId, fresh)
  pruneSessionMeta(deadId)
  recordSessionMeta(fresh, { title: title || '大肥鱼 OpenCode', model: activeModel })
  log(`[brain] session 失效重绑：${deadId} → ${fresh}`)
  return fresh
}
const pluginQueue = []
const pluginWaiters = new Map()
let pluginSeq = 0
let pluginLastHello = null

function runViaPlugin(text, timeoutMs = 180000) {
  const id = `pt-${++pluginSeq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pluginWaiters.delete(id)
      reject(new Error('plugin channel timeout'))
    }, timeoutMs)
    pluginWaiters.set(id, {
      resolve: (t) => { clearTimeout(timer); resolve(t) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
    pluginQueue.push({ id, text, ts: Date.now() })
  })
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = ''
    req.on('data', c => (b += c))
    req.on('end', () => {
      try {
        resolve(b ? JSON.parse(b) : {})
      }
      catch {
        resolve({})
      }
    })
  })
}

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' })
  res.end(JSON.stringify(obj))
}

// [games] begin
// 游戏编排器：/games/* 路由与 game_orch MCP 工具共用。
// 执行器回调直接复用上面的 fleet（同进程内，无需 HTTP 自调用）。
const gameOrch = createGameOrchestrator({
  appRoot: APP_ROOT,
  startExecutor,
  stopExecutor,
  getExecutor: (id) => {
    const entry = fleet.get(id)
    if (!entry)
      return null
    return {
      running: Boolean(entry.proc && !entry.proc.killed),
      pid: entry.pid,
      recentLogs: entry.recentLogs.slice(-8),
    }
  },
  log,
})
// [games] end

const startedAt = Date.now()
const UI_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>大肥鱼 OpenCode 本体大脑</title></head><body style="background:#0b1020;color:#e8eefc;font-family:sans-serif;padding:24px"><h2>OpenCode 2.3.0 大脑在线</h2><p>端口: ${PORT} · 会话: 加载中 · 请使用 AIRI OpenCode 桌面端以获得 Live2D + TTS + 舰队完整体验。</p></body></html>`

const server = http.createServer({ maxHeaderSize: MAX_HEADER_BYTES }, async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    })
    return res.end()
  }

  if (url.pathname === '/plugin/hello') {
    if (req.method === 'POST') {
      const hello = await readBody(req)
      pluginLastHello = { ...hello, at: new Date().toISOString() }
      log('插件通道上线:', String(hello?.info || hello?.methods || '').slice(0, 200))
      return json(res, 200, { ok: true, mode: brainMode })
    }
    return json(res, 200, { mode: brainMode, hello: pluginLastHello, queued: pluginQueue.length })
  }

  if (url.pathname === '/mode' && req.method === 'POST') {
    const body = await readBody(req)
    const mode = String(body.mode || '').trim()
    if (!['native', 'plugin'].includes(mode))
      return json(res, 400, { error: 'mode must be native or plugin' })
    brainMode = mode
    log('对话通道切换为:', mode)
    return json(res, 200, { ok: true, mode: brainMode })
  }

  if (url.pathname === '/plugin/task') {
    const task = pluginQueue.shift()
    if (!task) {
      res.writeHead(204)
      return res.end()
    }
    return json(res, 200, task)
  }

  if (url.pathname === '/plugin/result' && req.method === 'POST') {
    const body = await readBody(req)
    const id = String(body.id || '')
    const waiter = pluginWaiters.get(id)
    if (!waiter)
      return json(res, 404, { error: 'unknown task id' })
    pluginWaiters.delete(id)
    if (body.error)
      waiter.reject(new Error(String(body.error)))
    else
      waiter.resolve(String(body.text || ''))
    return json(res, 200, { ok: true })
  }

  if (url.pathname.startsWith('/memory-images/')) {    try {
      const name = decodeURIComponent(url.pathname.slice('/memory-images/'.length))
      const dir = path.resolve('C:\\tmp\\airi-memory', 'images')
      const filePath = path.resolve(dir, name)
      if (!filePath.startsWith(dir))
        return json(res, 403, { error: 'forbidden' })
      const buf = fs.readFileSync(filePath)
      const ext = path.extname(filePath).toLowerCase()
      const type = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg'
      res.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'max-age=86400' })
      return res.end(buf)
    }
    catch {
      return json(res, 404, { error: 'not found' })
    }
  }

  if (url.pathname === '/memory/image' && req.method === 'POST') {
    try {
      const payload = await readBody(req)
      const dir = path.resolve('C:\\tmp\\airi-memory', 'images')
      fs.mkdirSync(dir, { recursive: true })
      let buf
      let ext = '.jpg'
      const dataUrl = String(payload.dataUrl || '')
      if (dataUrl.startsWith('data:')) {
        const m = dataUrl.match(/^data:([^;]+);base64,(.*)$/s)
        if (!m)
          return json(res, 400, { error: 'bad dataUrl' })
        ext = m[1].includes('png') ? '.png' : m[1].includes('webp') ? '.webp' : m[1].includes('gif') ? '.gif' : '.jpg'
        buf = Buffer.from(m[2], 'base64')
      }
      else if (/^https?:\/\//.test(String(payload.url || ''))) {
        const r = await fetch(payload.url)
        const ct = r.headers.get('content-type') || ''
        ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : ct.includes('gif') ? '.gif' : '.jpg'
        buf = Buffer.from(await r.arrayBuffer())
      }
      else {
        return json(res, 400, { error: 'need dataUrl or url' })
      }
      const name = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}${ext}`
      const filePath = path.join(dir, name)
      fs.writeFileSync(filePath, buf)
      const item = {
        id: `oc-mem-${Date.now().toString(36)}`,
        description: String(payload.description || 'QQ 图片').slice(0, 200),
        body: String(payload.body || '').slice(0, 800),
        importance: Math.max(1, Math.min(10, Number(payload.importance) || 5)),
        createdAt: new Date().toISOString(),
        source: 'image-memory',
        image: filePath,
        imageUrl: `http://127.0.0.1:18800/memory-images/${name}`,
      }
      try {
        const memPath = 'C:\\tmp\\airi-opencode-memories.json'
        const list = fs.existsSync(memPath) ? JSON.parse(fs.readFileSync(memPath, 'utf8')) : []
        const arr = Array.isArray(list) ? list : []
        arr.push(item)
        fs.writeFileSync(memPath, JSON.stringify(arr, null, 2), 'utf8')
      }
      catch {}
      return json(res, 200, { ok: true, saved: item })
    }
    catch (err) {
      return json(res, 500, { error: String(err && err.message || err) })
    }
  }

  if (url.pathname.startsWith('/models/')) {
    // Static model assets for browser-side renderers (the OpenCode companion
    // panel loads the Live2D model straight from here).
    const root = path.resolve(MODEL_ROOT)
    if (!fs.existsSync(root))
      return json(res, 503, { error: 'model assets root missing', hint: 'Set OC_MODEL_ROOT to a directory that contains _sdk/mediapipe.' })
    const target = path.resolve(root, decodeURIComponent(url.pathname.slice('/models/'.length)))
    if (!target.startsWith(root))
      return json(res, 403, { error: 'forbidden' })
    return fs.readFile(target, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'access-control-allow-origin': '*' })
        return res.end('not found')
      }
      const ext = path.extname(target).toLowerCase()
      const type = ({
        '.json': 'application/json; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8',
        '.wasm': 'application/wasm',
        '.task': 'application/octet-stream',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.webp': 'image/webp',
      })[ext] || 'application/octet-stream'
      res.writeHead(200, {
        'content-type': type,
        'access-control-allow-origin': '*',
        'cache-control': 'no-cache',
      })
      res.end(buf)
    })
  }

  if (url.pathname === '/health') {
    return json(res, 200, {
      ok: true,
      version: '2.0',
      uptime: Date.now() - startedAt,
      sessionID: currentSession,
      model: activeModel,
      provider: activeProvider,
      // models 老字段保留（面板/脚本在用）；chain 是完整候选链，activeIndex 指向当前生效项。
      models: MODEL_CHAIN.map(modelRefLabel),
      chain: MODEL_CHAIN.map(modelRefLabel),
      activeIndex: activeIdx,
      consecutiveFailures: consecutiveModelFailures,
      ws: WS,
    })
  }

  if (url.pathname === '/mcp-status') {
    try {
      const mcpList = oc?.mcp?.list ? await oc.mcp.list({ location: { directory: WS } }) : null
      let feyagateProbe = null
      try {
        feyagateProbe = await probeRemoteMcp(FE_YAGATE_MCP_URL, 1500)
      }
      catch (e) {
        feyagateProbe = { ok: false, error: String(e?.message || e) }
      }
      return json(res, 200, {
        ok: true,
        servers: mcpList?.data ?? [],
        feyagate: feyagateProbe,
      })
    }
    catch (e) {
      return json(res, 500, { ok: false, error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      'connection': 'keep-alive',
      'access-control-allow-origin': '*',
    })
    res.write(': connected\n\n')
    const client = { res, sessionID: url.searchParams.get('sessionID') || null }
    clients.add(client)
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n')
      }
      catch {}
    }, 15000)
    req.on('close', () => {
      clearInterval(ping)
      clients.delete(client)
    })
    return
  }

  if (url.pathname === '/session' && req.method === 'POST') {
    const body = await readBody(req)
    if (body.sessionID) {
      const targetId = resolveSessionAlias(String(body.sessionID))
      try {
        await oc.message.list({ sessionID: targetId })
        currentSession = targetId
        recordSessionMeta(currentSession, body.title
          ? { title: String(body.title), model: activeModel }
          : { model: activeModel })
        return json(res, 200, { sessionID: currentSession, model: activeModel })
      }
      catch (e) {
        if (isSessionNotFoundError(e)) {
          const fresh = await rebindDeadSession(targetId, body.title)
          return json(res, 200, { sessionID: fresh, reboundFrom: targetId, model: activeModel })
        }
        return json(res, 500, { error: String(e?.message || e) })
      }
    }
    if (body.reset)
      currentSession = null
    const id = await ensureSession(body.title)
    recordSessionMeta(id, { title: body.title || '大肥鱼 OpenCode', model: activeModel })
    return json(res, 200, { sessionID: id, model: activeModel })
  }

  if (url.pathname === '/sessions' && req.method === 'GET') {
    const map = new Map()
    for (const s of readSessionsIndex()) {
      if (s?.id && !sessionAlias.has(s.id))
        map.set(s.id, s)
    }
    try {
      const sdkList = typeof oc.sessions.list === 'function' ? await oc.sessions.list() : []
      const arr = Array.isArray(sdkList?.data) ? sdkList.data : (Array.isArray(sdkList) ? sdkList : [])
      for (const s of arr) {
        if (!s?.id || sessionAlias.has(s.id))
          continue
        const prev = map.get(s.id) || {}
        map.set(s.id, {
          id: s.id,
          title: s.title || prev.title || '大肥鱼 OpenCode',
          model: prev.model || activeModel,
          createdAt: prev.createdAt || new Date().toISOString(),
          updatedAt: prev.updatedAt || new Date().toISOString(),
          lastPreview: prev.lastPreview || '',
          turns: prev.turns || 0,
        })
      }
    }
    catch {}
    const sessions = [...map.values()].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    return json(res, 200, { currentSession, sessions })
  }

  if (url.pathname === '/model' && req.method === 'POST') {
    const body = await readBody(req)
    const nextModel = String(body.model || '').trim()
    if (!nextModel)
      return json(res, 400, { error: 'model required' })
    const nextSplit = nextModel.includes('/') ? nextModel.split('/') : null
    // 手动切模型也走候选链：先试请求的模型，失败顺移候选链，全失败才报 503。
    const preferred = nextSplit
      ? { provider: nextSplit[0], model: nextSplit.slice(1).join('/') }
      : { provider: MODEL_PROVIDER, model: nextModel }
    try {
      const ref = await selectModelCandidate({ sessionID: currentSession, preferred })
      return json(res, 200, { ok: true, model: ref.model, provider: ref.provider, sessionID: currentSession })
    }
    catch (e) {
      return json(res, 503, { error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/chat' && req.method === 'POST') {
    const body = await readBody(req)
    let text = String(body.text || '').trim()
    if (!text)
      return json(res, 400, { error: 'text required' })
    if (typeof body.screenshotDataUrl === 'string' && body.screenshotDataUrl.startsWith('data:image/')) {
      try {
        const b64 = body.screenshotDataUrl.split(',')[1] || ''
        if (b64) {
          fs.writeFileSync(path.join(WS, 'latest-screen.png'), Buffer.from(b64, 'base64'))
          text = `[已捕获当前桌面画面并保存至 latest-screen.png${body.screenTitle ? `（当前窗口：${body.screenTitle}）` : ''}]\n${text}`
        }
      }
      catch {}
    }
    // 交给 OpenCode 的 prompt 前置一行真实时间（现算）。历史记录仍用上面的原文 text，别把时间戳写进聊天记录。
    const promptText = `${nowLineShanghai()}\n${text}`
    let id = resolveSessionAlias(body.sessionID) || (await ensureSession())
    // bug4：/chat 不只来自桌面聊天，也可能是 DSH 总线/工单/scheduler 派活
    // （例如 C:\tmp\exec-run\airi-mine-tick.mjs 每 40 分钟投的矿井工单）。
    // 显式声明 kind/source 的按声明；没声明的按文本特征兜底，不再默认当成聊天。
    const requestedKind = normalizeQqKind(body.kind) || normalizeQqKind(body.source)
    const chatKind = requestedKind || (looksLikeWorkHistoryText(text) ? 'work' : 'chat')
    appendQqSync('主人', text, 100000004, null, chatKind)
    if (chatKind === 'work')
      log('qq-history work turn:', String(text).slice(0, 60).replace(/\s+/g, ' '))
    if (brainMode === 'plugin') {
      try {
        const reply = await runViaPlugin(promptText)
        recordSessionMeta(id, { lastPreview: text.slice(0, 80), incTurn: true, model: activeModel })
        broadcast(id, { type: 'text', text: reply })
        broadcast(id, { type: 'done', model: activeModel })
        recordSessionMeta(id, { lastPreview: String(reply || '').slice(0, 80), model: activeModel })
        return json(res, 200, { sessionID: id, model: activeModel, accepted: true, via: 'plugin' })
      }
      catch (e) {
        return json(res, 502, { error: `plugin channel: ${String(e?.message || e)}` })
      }
    }
    // 当前生效候选已由启动探测/回退逻辑记在 activeProvider/activeModel（会话也已切换）。
    // 先检查一次 remote MCP（若 feyagate 启动晚于 oc-brain 或中途重启，及时调 oc.mcp.connect 恢复）。
    try {
      await reconcileRemoteMcp()
    }
    catch {}
    busyTurn = { prompt: promptText, text: '' }
    try {
      await oc.sessions.prompt({ sessionID: id, text: promptText })
      recordSessionMeta(id, { lastPreview: text.slice(0, 80), incTurn: true, model: activeModel })
      return json(res, 200, { sessionID: id, model: activeModel, accepted: true })
    }
    catch (e) {
      if (isSessionNotFoundError(e)) {
        try {
          const fresh = await rebindDeadSession(id)
          id = fresh
          busyTurn = { prompt: promptText, text: '' }
          broadcast(id, { type: 'status', text: '检测到旧会话失效，已自动重建会话…', model: activeModel })
          await oc.sessions.prompt({ sessionID: id, text: promptText })
          recordSessionMeta(id, { lastPreview: text.slice(0, 80), incTurn: true, model: activeModel })
          return json(res, 200, { sessionID: id, rebound: true, model: activeModel, accepted: true })
        }
        catch (retryErr) {
          busyTurn = null
          log('prompt failed after rebind:', retryErr?.message || retryErr)
          return json(res, 500, { error: String(retryErr?.message || retryErr) })
        }
      }
      busyTurn = null
      log('prompt failed:', e?.message || e)
      return json(res, 500, { error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/abort' && req.method === 'POST') {
    const body = await readBody(req)
    const id = resolveSessionAlias(body.sessionID) || currentSession
    busyTurn = null
    if (!id)
      return json(res, 200, { ok: true })
    try {
      await oc.sessions.interrupt({ sessionID: id })
      return json(res, 200, { ok: true })
    }
    catch (e) {
      return json(res, 500, { error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/state') {
    let id = resolveSessionAlias(url.searchParams.get('sessionID')) || currentSession
    if (!id)
      return json(res, 200, { sessionID: null, model: activeModel, messages: [] })
    try {
      const resMsg = await oc.message.list({ sessionID: id })
      const raw = Array.isArray(resMsg?.data) ? resMsg.data : (Array.isArray(resMsg) ? resMsg : [])
      const messages = raw.map((m) => {
        const text = Array.isArray(m.content)
          ? m.content.filter(p => p.type === 'text').map(p => p.text || '').join('')
          : String(m.text || m.content || '')
        return { id: m.id, role: m.type === 'user' ? 'user' : 'assistant', text }
      }).filter(m => m.text)
      return json(res, 200, { sessionID: id, model: activeModel, messages })
    }
    catch (e) {
      // Engine restarts (upgrade/crash) drop sessions while windows still hold
      // the old id. Rebind once so clients recover instead of showing "未连接".
      const message = String(e?.message || e)
      if (isSessionNotFoundError(e) || true) {
        try {
          const fresh = await rebindDeadSession(id)
          if (fresh)
            return json(res, 200, { sessionID: fresh, model: activeModel, messages: [] })
        }
        catch {}
      }
      return json(res, 500, { error: message })
    }
  }

  if (url.pathname === '/fleet/status') {
    const sweep = await runWatchdogSweep()
    const extras = readTeamOpsExtras()
    return json(res, 200, { ...sweep, ...extras })
  }

  if (url.pathname === '/fleet/control' && req.method === 'POST') {
    const body = await readBody(req)
    if (body.action === 'stop')
      return json(res, 200, stopExecutor(body.gameId))
    if (body.action === 'restart') {
      stopExecutor(body.gameId)
      return json(res, 200, startExecutor(body.gameId, body.goal))
    }
    return json(res, 200, startExecutor(body.gameId, body.goal))
  }

  if (url.pathname === '/watchdog' && req.method === 'POST') {
    const body = await readBody(req)
    if (typeof body.enabled === 'boolean')
      watchdogEnabled = body.enabled
    if (body.runNow)
      return json(res, 200, (await runWatchdogSweep()).watchdog)
    return json(res, 200, { enabled: watchdogEnabled, lastAt: lastWatchdogAt, summary: lastWatchdogSummary })
  }

  // [games] begin
  // 游戏编排：一键拉起 / 停掉 / 查询「服务端 + MCP 桥 + 执行器」整栈
  if (url.pathname === '/games/status' && (req.method === 'GET' || req.method === 'POST')) {
    try {
      const st = await gameOrch.status()
      return json(res, 200, { ok: true, ...st, extras: readTeamOpsExtras() })
    }
    catch (e) {
      return json(res, 500, { ok: false, error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/games/up' && req.method === 'POST') {
    const body = await readBody(req)
    try {
      if (body?.game)
        desiredGamesUp.add(String(body.game))
      return json(res, 200, await gameOrch.up(body.game))
    }
    catch (e) {
      return json(res, 500, { ok: false, game: body.game, error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/games/down' && req.method === 'POST') {
    const body = await readBody(req)
    try {
      if (body?.game)
        desiredGamesUp.delete(String(body.game))
      return json(res, 200, await gameOrch.down(body.game))
    }
    catch (e) {
      return json(res, 500, { ok: false, game: body.game, error: String(e?.message || e) })
    }
  }

  if (url.pathname === '/games/milestones' && req.method === 'GET') {
    const out = {}
    for (const gid of Object.keys(GAME_MILESTONE_DAGS)) {
      const st = loadMilestoneState(gid)
      const entry = fleet.get(gid)
      out[gid] = {
        ...st,
        executorRunning: Boolean(entry?.proc && !entry.proc.killed),
        brainMode: '双脑分级路由 (hy4-flash-free 小脑 + 战略破局大脑)',
      }
    }
    return json(res, 200, { ok: true, milestones: out })
  }

  if (url.pathname === '/games/milestones/advance' && req.method === 'POST') {
    const body = await readBody(req)
    const gid = String(body?.gameId || '').trim()
    const resAdv = advanceMilestoneState(gid, body?.evidence || '手动确认晋升')
    return json(res, 200, resAdv)
  }
  // [games] end

  if (url.pathname === '/team/send' && req.method === 'POST') {
    const body = await readBody(req)
    const msgText = String(body.message || '').trim()
    if (!msgText)
      return json(res, 400, { error: 'message required' })
    fs.mkdirSync(TEAM_BUS_DIR, { recursive: true })
    const metaPath = path.join(TEAM_BUS_DIR, 'meta.json')
    const busPath = path.join(TEAM_BUS_DIR, 'bus.jsonl')
    let meta = { inboxSeq: 0, outboxSeq: 0, busSeq: 445 }
    if (fs.existsSync(metaPath)) {
      try {
        meta = { ...meta, ...JSON.parse(fs.readFileSync(metaPath, 'utf8')) }
      }
      catch {}
    }
    const busId = ++meta.busSeq
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8')
    const ts = new Date().toISOString()
    const target = body.to === 'all' ? null : body.to
    fs.appendFileSync(busPath, `${JSON.stringify({
      id: busId,
      ts,
      from: 'owner-via-airi',
      to: target,
      category: body.category || 'directive',
      message: msgText.slice(0, 3800),
      context: 'airi-opencode-brain-ui',
      inReplyTo: null,
      read: false,
    })}\n`, 'utf8')
    if (target === 'resident-1' || target === 'resident-2' || target === 'engineer') {
      fs.appendFileSync(HY4_JOBS_FILE, `${JSON.stringify({
        id: `j-owner-${busId}`,
        createdAt: ts,
        from: 'owner',
        to: target,
        status: 'pending',
        title: msgText.slice(0, 60),
        detail: msgText,
      })}\n`, 'utf8')
    }
    return json(res, 200, { ok: true, busId })
  }

  if (url.pathname === '/qq/sessions' && req.method === 'GET') {
    const { cfg, sessionStats } = parseQqHistoryRecords()
    const groupNames = readGroupNames()
    const map = new Map()
    const ownerConvo = `private:${cfg.ownerId || 100000004}`
    map.set(ownerConvo, {
      convo: ownerConvo,
      type: 'private',
      id: Number(cfg.ownerId || 100000004),
      title: `主人私聊 (${cfg.ownerId || 100000004})`,
      name: '主人私聊',
      avatar: userAvatarUrl(cfg.ownerId || 100000004),
      lastText: '点击查看与主人的跨端对话',
      lastTs: '',
      lastTsMs: 0,
      count: 0,
    })
    for (const gid of (cfg.whitelistGroups || [])) {
      const c = `group:${gid}`
      map.set(c, {
        convo: c,
        type: 'group',
        id: Number(gid),
        title: groupNames[String(gid)]?.name || `QQ群 ${gid}`,
        name: groupNames[String(gid)]?.name || '',
        avatar: groupAvatarUrl(gid),
        lastText: '白名单群聊',
        lastTs: '',
        lastTsMs: 0,
        count: 0,
      })
    }
    for (const s of sessionStats.values()) {
      const existing = map.get(s.convo) || {
        convo: s.convo,
        type: s.type,
        id: s.targetId,
        title: s.type === 'group' ? (groupNames[String(s.targetId)]?.name || `QQ群 ${s.targetId}`) : `${s.lastNick} (${s.targetId})`,
        name: s.type === 'group' ? (groupNames[String(s.targetId)]?.name || '') : (s.lastNick || ''),
        avatar: s.type === 'group' ? groupAvatarUrl(s.targetId) : userAvatarUrl(s.targetId),
        lastText: '',
        lastTs: '',
        lastTsMs: 0,
        count: 0,
      }
      existing.count = s.count
      if (s.lastTsMs >= existing.lastTsMs) {
        existing.lastTsMs = s.lastTsMs
        existing.lastTs = s.lastTs
        existing.lastText = s.lastText
        if (s.type === 'private' && !s.lastIsSelf && s.targetId !== Number(cfg.ownerId || 100000004) && s.lastNick)
          existing.title = `${s.lastNick} (${s.targetId})`
      }
      map.set(s.convo, existing)
    }
    const sessions = [...map.values()].sort((a, b) => b.lastTsMs - a.lastTsMs)
    return json(res, 200, { sessions, selfId: cfg.selfId || 100000001, ownerId: cfg.ownerId || 100000004 })
  }

  if (url.pathname === '/qq/image' && req.method === 'GET') {
    const rawUrl = url.searchParams.get('url') || ''
    const safeUrl = validateQqMediaUrl(rawUrl)
    const key = safeUrl ? qqMediaCacheKey(safeUrl) : null
    if (!safeUrl || !key)
      return json(res, 400, { error: 'invalid or disallowed image url' })
    const cached = findCachedQqImage(key)
    if (cached) {
      try {
        const buf = fs.readFileSync(cached.filePath)
        res.writeHead(200, {
          'content-type': QQ_IMAGE_EXT_MIME[cached.ext] || 'image/jpeg',
          'access-control-allow-origin': '*',
          'cache-control': 'public, max-age=86400',
          'x-qq-image-cache': 'hit',
        })
        return res.end(buf)
      }
      catch {}
    }
    const fetched = await fetchAndCacheQqImage(safeUrl, key)
    if (!fetched)
      return json(res, 404, { error: 'image expired or unavailable' })
    res.writeHead(200, {
      'content-type': QQ_IMAGE_EXT_MIME[fetched.ext] || 'image/jpeg',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=86400',
      'x-qq-image-cache': 'miss',
    })
    return res.end(fetched.buf)
  }

  if (url.pathname === '/qq/messages' && req.method === 'GET') {
    const targetConvo = url.searchParams.get('convo') || ''
    const limit = Math.min(200, Math.max(20, Number(url.searchParams.get('limit') || 80)))
    const includeWork = ['1', 'true', 'yes'].includes(String(url.searchParams.get('includeWork') || url.searchParams.get('include_work') || '').toLowerCase())
    const { byConvo, recentAll } = parseQqHistoryRecords()
    let pool = targetConvo ? (byConvo.get(targetConvo) || []) : recentAll
    // bug4：默认只返回 kind!=='work' 的真实聊天；调试时可 ?includeWork=1 查看被隐藏的工单行。
    const hiddenWork = pool.filter(r => r.kind === 'work').length
    if (!includeWork)
      pool = pool.filter(r => r.kind !== 'work')
    const rawHost = String(req.headers.host || '')
    const safeHost = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(rawHost) ? rawHost : `127.0.0.1:${PORT}`
    const filtered = pool.slice(-limit).map(r => (
      r.images?.length
        ? {
            ...r,
            images: r.images.map(u => (validateQqMediaUrl(u) ? `http://${safeHost}/qq/image?url=${encodeURIComponent(u)}` : u)),
          }
        : r
    ))
    return json(res, 200, { convo: targetConvo, messages: filtered, includeWork, hiddenWork })
  }

  if (url.pathname === '/qq/send' && req.method === 'POST') {
    const body = await readBody(req)
    const convo = String(body.convo || '').trim()
    const text = String(body.text || '').trim()
    if (!convo || !text)
      return json(res, 400, { error: 'convo and text required' })
    const [kind, idStr] = convo.split(':')
    const numId = Number(idStr)
    if (!numId || (kind !== 'group' && kind !== 'private'))
      return json(res, 400, { error: 'invalid convo' })
    const cfg = readQqConfig()
    try {
      const sent = await sendQqMessage({ convo: { kind, id: numId }, text, cfg, ttsUrl: TTS_URL })
      if (sent.kind === 'voice')
        appendQqSync('大肥鱼小姐', `[语音] ${sent.text}`, Number(cfg.selfId || 100000001), convo, 'chat')
      else
        appendQqSync('大肥鱼小姐', sent.text, Number(cfg.selfId || 100000001), convo, 'chat')
      return json(res, 200, { ok: true, message_id: sent.messageId, kind: sent.kind })
    }
    catch (err) {
      const message = String(err?.message || err)
      const status = message === 'voice text is empty' ? 400 : 502
      return json(res, status, { ok: false, error: message.startsWith('TTS ') || message === 'TTS returned empty audio' ? `语音合成失败，未发送：${message}` : `OneBot 未连上或发送失败：${message}` })
    }
  }

  // GET /tts?text=... —— renderer 的 `<audio src>` 流式路径（A 方案）。
  // 文本来自 query（URL 解析时已解码一次，不再二次 decodeURIComponent），
  // 上游转发与 POST 共用同一个 8931 端点，只是必须带 stream:true 并透传计时头。
  if (url.pathname === '/tts' && req.method === 'GET') {
    const rawText = url.searchParams.get('text') ?? ''
    if (!rawText.trim())
      return json(res, 400, { error: 'text required' })
    if (rawText.length > MAX_TTS_TEXT_CHARS)
      return json(res, 400, { error: `text too long (max ${MAX_TTS_TEXT_CHARS} chars)` })
    if (speaksNothing(rawText))
      return json(res, 400, { error: 'text has nothing to read (only punctuation/whitespace)' })
    try {
      const rawSpeed = Number(url.searchParams.get('speed'))
      const speed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? Math.max(0.65, Math.min(1.45, rawSpeed)) : undefined
      const voice = String(url.searchParams.get('voice') || TTS_VOICE)
      const localTts = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(TTS_URL)
      const upstream = await fetch(`${TTS_URL}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'tts-1',
          input: rawText.trim(),
          voice,
          response_format: 'wav',
          ...(speed !== undefined ? { speed } : {}),
          ...(localTts ? { stream: true } : {}),
        }),
        signal: AbortSignal.timeout(TTS_UPSTREAM_TIMEOUT_MS),
      })
      if (localTts && upstream.ok && upstream.body) {
        const headers = {
          'content-type': upstream.headers.get('content-type') || 'audio/wav',
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        }
        // 透传 8931 自己的计时头，renderer 的探针据此证明「确实流式」。
        for (const key of ['x-tts-backend', 'x-tts-first-ms']) {
          const v = upstream.headers.get(key)
          if (v) headers[key] = v
        }
        const upstreamLen = upstream.headers.get('content-length')
        if (upstreamLen) headers['content-length'] = upstreamLen
        res.writeHead(upstream.status, headers)
        rememberTtsResultFor({ voice, rawText, cleanedSpeech: rawText.trim() }, {
          backend: headers['x-tts-backend'] || 'stream',
          contentType: headers['content-type'],
          streamed: true,
        })
        const stream = Readable.fromWeb(upstream.body)
        const cancelUpstream = () => {
          if (res.writableFinished) return
          try { stream.destroy() } catch {}
          try {
            const pending = upstream.body.cancel()
            if (pending && typeof pending.catch === 'function') pending.catch(() => {})
          }
          catch {}
        }
        res.on('close', cancelUpstream)
        stream.on('error', () => { try { res.destroy() } catch {} })
        return stream.pipe(res)
      }
      // 上游非 200 或没有可读 body 时退回整块缓冲，与 POST 的兜底一致。
      const buf = Buffer.from(await upstream.arrayBuffer())
      const bufferedType = upstream.headers.get('content-type') || 'audio/wav'
      res.writeHead(upstream.status, {
        'content-type': bufferedType,
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      })
      rememberTtsResultFor({ voice, rawText, cleanedSpeech: rawText.trim() }, {
        backend: bufferedType.startsWith('audio/wav') ? 'buffered-wav' : 'remote-fallback',
        contentType: bufferedType,
        streamed: false,
      })
      return res.end(buf)
    }
    catch (err) {
      return json(res, 502, { error: `本地语音引擎(${TTS_URL})离线：${err?.message || String(err)}` })
    }
  }

  // GET /tts/status?text=&voice= —— 只读反查「这一句实际拿到的是什么音频」。
  // 页面用它代替「沉默多久就猜降级」：content-type 是 audio/wav 就继续等流，
  // 是 audio/mpeg 才说明 sidecar 回落到远程引擎、该走 blob。命中与否都返回 200。
  if (url.pathname === '/tts/status' && req.method === 'GET') {
    const text = (url.searchParams.get('text') ?? '').trim()
    if (!text)
      return json(res, 400, { ok: false, error: 'text required' })
    const voiceKey = String(url.searchParams.get('voice') || TTS_VOICE)
    const hit = ttsLastResult.get(`${voiceKey}|${text}`)
    if (!hit)
      return json(res, 200, { ok: true, known: false })
    return json(res, 200, {
      ok: true,
      known: true,
      backend: hit.backend,
      contentType: hit.contentType,
      streamed: Boolean(hit.streamed),
      ageMs: Date.now() - hit.at,
    })
  }

  if (url.pathname === '/tts' && req.method === 'POST') {
    const body = await readBody(req)
    const rawText = String(body.text || '').trim()
    // 与 GET 同步的口径：2000 字上限（原来截到 400 会悄悄砍掉长句）。
    if (rawText.length > MAX_TTS_TEXT_CHARS)
      return json(res, 400, { error: `text too long (max ${MAX_TTS_TEXT_CHARS} chars)` })
    const input = rawText.slice(0, MAX_TTS_TEXT_CHARS)
    if (!input)
      return json(res, 400, { error: 'text required' })
    if (speaksNothing(input))
      return json(res, 400, { error: 'text has nothing to read (only punctuation/whitespace)' })
    try {
      const rawSpeed = Number(body.speed ?? body.rate)
      const speed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? Math.max(0.65, Math.min(1.45, rawSpeed)) : undefined
      const voice = String(body.voice || TTS_VOICE)
      const localTts = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(TTS_URL)
      const upstream = await fetch(`${TTS_URL}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'tts-1',
          input,
          voice,
          response_format: 'wav',
          ...(speed !== undefined ? { speed } : {}),
          ...(localTts ? { stream: true } : {}),
        }),
        signal: AbortSignal.timeout(TTS_UPSTREAM_TIMEOUT_MS),
      })
      if (!upstream.ok)
        return json(res, 502, { error: `TTS HTTP ${upstream.status}` })
      // 本机 8931 桥的 stream:true 返回「WAV 头 + 裸 PCM 分块」的 chunked 流。
      // 透传后 18800 的首字节 ≈ 模型第一块音频的时间，而不是整句合成完。
      if (localTts && upstream.body) {
        const headers = {
          'content-type': upstream.headers.get('content-type') || 'audio/wav',
          'access-control-allow-origin': '*',
        }
        const upstreamLen = upstream.headers.get('content-length')
        if (upstreamLen) headers['content-length'] = upstreamLen
        res.writeHead(200, headers)
        rememberTtsResultFor({ voice, rawText, cleanedSpeech: input }, {
          backend: headers['content-type'].startsWith('audio/wav') ? 'stream' : 'remote-fallback',
          contentType: headers['content-type'],
          streamed: true,
        })
        const stream = Readable.fromWeb(upstream.body)
        const cancelUpstream = () => {
          if (res.writableFinished) return
          try { stream.destroy() } catch {}
          try {
            const pending = upstream.body.cancel()
            if (pending && typeof pending.catch === 'function') pending.catch(() => {})
          }
          catch {}
        }
        res.on('close', cancelUpstream)
        stream.on('error', () => { try { res.destroy() } catch {} })
        return stream.pipe(res)
      }
      // 非本机端点或没有可读 body 时保持原来的整块缓冲行为。
      const buf = Buffer.from(await upstream.arrayBuffer())
      const bufferedType = upstream.headers.get('content-type') || 'audio/wav'
      res.writeHead(200, {
        'content-type': bufferedType,
        'access-control-allow-origin': '*',
      })
      rememberTtsResultFor({ voice, rawText, cleanedSpeech: input }, {
        backend: bufferedType.startsWith('audio/wav') ? 'buffered-wav' : 'remote-fallback',
        contentType: bufferedType,
        streamed: false,
      })
      return res.end(buf)
    }
    catch (err) {
      return json(res, 502, { error: `本地语音引擎(${TTS_URL})离线：${err?.message || String(err)}` })
    }
  }

  if (url.pathname === '/stt' && req.method === 'POST') {
    const audioBuf = await readRawBody(req)
    if (!audioBuf.length)
      return json(res, 400, { error: 'empty audio' })
    const filename = url.searchParams.get('filename') || 'mic.webm'
    try {
      const upstream = await fetch(`${STT_URL}/v1/audio/transcriptions?filename=${encodeURIComponent(filename)}&language=zh`, {
        method: 'POST',
        headers: { 'content-type': req.headers['content-type'] || 'audio/webm' },
        body: audioBuf,
        signal: AbortSignal.timeout(20000),
      })
      const txt = await upstream.text()
      res.writeHead(upstream.ok ? 200 : 502, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' })
      return res.end(txt)
    }
    catch (err) {
      return json(res, 502, { error: `本地识别引擎(${STT_URL})离线：${err?.message || String(err)}` })
    }
  }

  if (url.pathname === '/companion/open' && req.method === 'POST') {
    // Opens (or focuses) the standalone companion window from the OpenCode
    // desktop plugin panel. Detached so it outlives this request.
    try {
      const launcher = 'C:\\Users\\PC\\Documents\\deepseek-harness\\default-workspace\\tools\\start-companion.ps1'
      const child = spawn('powershell.exe', ['-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', launcher], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      child.unref()
      return json(res, 200, { ok: true, pid: child.pid })
    }
    catch (err) {
      return json(res, 500, { error: `启动伴侣窗口失败：${err?.message || String(err)}` })
    }
  }

  if (url.pathname === '/memories' && req.method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim().toLowerCase()
    const limit = Math.min(80, Math.max(10, Number(url.searchParams.get('limit') || 40)))
    const map = new Map()
    for (const src of [EXISTING_MEM_PATH, USER_MEM_PATH, OPENCODE_MEM_PATH]) {
      try {
        if (!fs.existsSync(src))
          continue
        const parsed = JSON.parse(fs.readFileSync(src, 'utf8'))
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.memories) ? parsed.memories : [])
        for (const item of arr) {
          if (!item || item.deleted)
            continue
          const key = String(item.id || `${item.description || item.title}:${item.updatedAt || item.createdAt || ''}`)
          map.set(key, {
            id: key,
            description: String(item.description || item.title || ''),
            body: String(item.body || item.content || ''),
            importance: Number(item.importance ?? 2),
            source: String(item.source || path.basename(src)),
            createdAt: String(item.createdAt || item.updatedAt || ''),
          })
        }
      }
      catch {}
    }
    let items = [...map.values()]
    if (query) {
      items = items.filter(m =>
        m.description.toLowerCase().includes(query) || m.body.toLowerCase().includes(query),
      )
    }
    items.sort((a, b) => b.importance - a.importance || String(b.createdAt).localeCompare(String(a.createdAt)))
    return json(res, 200, { total: map.size, filtered: items.length, items: items.slice(0, limit) })
  }

  if (url.pathname === '/memories' && req.method === 'POST') {
    const body = await readBody(req)
    const description = String(body.description || '').trim()
    if (!description)
      return json(res, 400, { error: 'description required' })
    let list = []
    try {
      if (fs.existsSync(OPENCODE_MEM_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(OPENCODE_MEM_PATH, 'utf8'))
        if (Array.isArray(parsed))
          list = parsed
      }
    }
    catch {}
    const entry = {
      id: `oc-mem-${Date.now().toString(36)}`,
      description,
      body: String(body.body || '').trim(),
      importance: Math.max(1, Math.min(10, Number(body.importance || 5))),
      createdAt: new Date().toISOString(),
      source: 'opencode-ui',
    }
    list.unshift(entry)
    fs.writeFileSync(OPENCODE_MEM_PATH, JSON.stringify(list, null, 2), 'utf8')
    return json(res, 200, { ok: true, item: entry })
  }

  if (url.pathname === '/daily-grind' && req.method === 'GET') {
    let ledger = {
      genshin: { lastRunDate: '', status: 'idle', summary: '今日尚未代肝', tasks: ['每日委托4/4', '浓缩树脂清体力', '尘歌壶洞天宝钱', '自动派遣'] },
      starrail: { lastRunDate: '', status: 'idle', summary: '今日尚未代肝', tasks: ['每日实训500活跃', '清开拓力', '委托派遣领奖'] },
    }
    try {
      if (fs.existsSync(DAILY_LEDGER_PATH))
        ledger = { ...ledger, ...JSON.parse(fs.readFileSync(DAILY_LEDGER_PATH, 'utf8')) }
    }
    catch {}
    const betterGiReady = fs.existsSync(process.env.BETTERGI_EXE || 'C:\\Program Files\\BetterGI\\BetterGI.exe')
    return json(res, 200, { ledger, betterGiReady })
  }

  if (url.pathname === '/engine' && req.method === 'GET') {
    const entry = resolveSdkUrl().replace(/^file:\/\/\//, '')
    let version = 'unknown'
    try {
      const pkgPath = path.join(path.dirname(entry), '..', 'package.json')
      version = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || 'unknown'
    }
    catch {}
    return json(res, 200, { entry, version, override: Boolean(process.env.OC_SDK_ENTRY), workspace: WS })
  }

  // [scheduler] begin
  // ---- 自排程（B 方案）：brain 的 OpenCode MCP、QQ 主进程工具、外部脚本共用 ----
  if (url.pathname === '/schedule' && req.method === 'POST') {
    const body = await readBody(req)
    try {
      const rec = await createSchedule(body, String(body.createdBy || 'http'))
      const nextAt = listSchedules().find(t => t.id === rec.id)?.nextAt || null
      return json(res, 200, { ok: true, schedule: rec, nextAt })
    }
    catch (err) {
      return json(res, 400, { ok: false, error: String(err?.message || err) })
    }
  }

  if (url.pathname === '/schedule' && req.method === 'GET') {
    const schedules = listSchedules()
    return json(res, 200, { ok: true, count: schedules.length, schedules })
  }

  if (url.pathname === '/schedule' && req.method === 'DELETE') {
    const id = url.searchParams.get('id') || ''
    const ok = await deleteSchedule(id)
    return json(res, ok ? 200 : 404, { ok, deleted: ok ? 1 : 0, id })
  }
  // [scheduler] end

  if (url.pathname === '/api/config' && req.method === 'GET') {
    const qqRaw = fs.existsSync(QQ_CONFIG_PATH) ? JSON.parse(fs.readFileSync(QQ_CONFIG_PATH, 'utf8') || '{}') : {}
    return json(res, 200, {
      ok: true,
      engineMode: 'opencode',
      engineType: 'external-oc-brain',
      llmBaseUrl: process.env.DEEPSEEK_API_BASE || 'http://127.0.0.1:7863/v1',
      hasApiKey: Boolean(process.env.DEEPSEEK_API_KEY),
      models: MODEL_CHAIN.map(modelRefLabel),
      activeModel: modelRefLabel({ provider: activeProvider, model: activeModel }),
      onebotHttpUrl: qqRaw?.httpUrl || '',
      onebotWsUrl: qqRaw?.wsUrl || '',
      hasOnebotToken: Boolean(qqRaw?.token),
      qqSelfId: Number(qqRaw?.selfId || 0),
      qqOwnerId: Number(qqRaw?.ownerId || 0),
      qqQuietAll: qqRaw?.quietAll === true,
    })
  }

  if (url.pathname === '/api/config' && req.method === 'POST') {
    const patch = await readBody(req)
    try {
      ensureOpencodeConfig()
    }
    catch {}
    return json(res, 200, {
      ok: true,
      engineType: 'external-oc-brain',
      models: MODEL_CHAIN.map(modelRefLabel),
      activeModel: modelRefLabel({ provider: activeProvider, model: activeModel }),
      syncedFromHub: Boolean(patch),
    })
  }

  if (url.pathname === '/' || url.pathname === '/ui') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(UI_HTML)
  }

  return json(res, 404, { error: 'not found' })
})

// ---------------------------------------------------------------------------
// Static app host: serves the built AIRI renderer over http so it can be
// embedded in other web views (OpenCode desktop panel). Absolute paths inside
// the bundle are relative ("./assets/..."), so serving at the root works.
// ---------------------------------------------------------------------------
const APP_PORT = Number(process.env.OC_APP_PORT || 18801)
const APP_DIR = process.env.OC_APP_DIR
  || path.join(process.env.LOCALAPPDATA || 'C:\\Users\\PC\\AppData\\Local', 'Temp', 'ref', 'airi', 'apps', 'stage-tamagotchi', 'out', 'bundle', 'renderer')

const APP_SHIM = `(() => {
  if (globalThis.window.electron) return;
  const listeners = new Map();
  const noop = () => {};
  const ipcRenderer = {
    send: noop,
    sendSync: () => undefined,
    postMessage: noop,
    invoke: async () => undefined,
    on(channel, fn) { const a = listeners.get(channel) || []; a.push(fn); listeners.set(channel, a); return ipcRenderer },
    once(channel, fn) { return ipcRenderer.on(channel, fn) },
    addListener(channel, fn) { return ipcRenderer.on(channel, fn) },
    removeListener(channel, fn) { const a = listeners.get(channel) || []; listeners.set(channel, a.filter(x => x !== fn)); return ipcRenderer },
    removeAllListeners(channel) { if (channel) listeners.delete(channel); else listeners.clear(); return ipcRenderer },
    emit(channel, ...args) { for (const fn of listeners.get(channel) || []) { try { fn({}, ...args) } catch {} } return true },
  };
  globalThis.window.electron = {
    ipcRenderer,
    process: { platform: 'win32', versions: {} },
  };
})();
`

function startAppServer() {
  let indexPath = path.join(APP_DIR, 'index.html')
  if (!fs.existsSync(indexPath)) {
    log('app host skipped, no build at', APP_DIR)
    return
  }
  const mime = (p) => {
    const ext = path.extname(p).toLowerCase()
    return ({
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.wasm': 'application/wasm',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
      '.ttf': 'font/ttf',
      '.moc3': 'application/octet-stream',
      '.wasm': 'application/wasm',
    })[ext] || 'application/octet-stream'
  }
  http.createServer((req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1')
      let pathname = decodeURIComponent(u.pathname)
      if (pathname === '/__shim.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' })
        return res.end(APP_SHIM)
      }
      if (pathname === '/') pathname = '/index.html'
      const file = path.resolve(APP_DIR, `.${pathname}`)
      if (!file.startsWith(path.resolve(APP_DIR))) {
        res.writeHead(403)
        return res.end('forbidden')
      }
      if (!fs.existsSync(file)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('not found')
      }
      let body = fs.readFileSync(file)
      if (file.endsWith('.html')) {
        const html = body.toString('utf8').replace('<head>', '<head>\n    <script src="/__shim.js"></script>')
        body = Buffer.from(html, 'utf8')
      }
      res.writeHead(200, { 'content-type': mime(file), 'cache-control': 'no-cache', 'access-control-allow-origin': '*' })
      res.end(body)
    }
    catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(String(err && err.message || err))
    }
  }).listen(APP_PORT, '127.0.0.1', () => log(`app host ready: http://127.0.0.1:${APP_PORT}/ (${APP_DIR})`))
}

async function boot() {
  const sdkEntry = resolveSdkUrl()
  const { OpenCode } = await import(sdkEntry)
  let engineVersion = 'unknown'
  try {
    engineVersion = JSON.parse(fs.readFileSync(path.join(path.dirname(sdkEntry.replace(/^file:\/\/\//, '')), '..', 'package.json'), 'utf8')).version || 'unknown'
  }
  catch {}
  log(`正在拉起 OpenCode 本体引擎 v${engineVersion}（${process.env.OC_SDK_ENTRY ? 'override' : 'bundle'}），工作区:`, WS)
  // Step 0 — OpenCode.create 会按工作区读 AGENTS.md，先把人设卡同步进去，再挂 watch。
  startPersonaWatch()
  await ensureFeyagateReady()
  oc = await OpenCode.create({ config: { directory: WS } })
  log(`OpenCode 本体就绪 v${engineVersion}`)
  // 启动时按候选链轻量探测一次：免费池 429/不可用时直接落到 WorkBuddy 池，
  // 这样 /health 一启动就是可用的 provider/model，首条消息不用先撞一次 429。
  await initModelChain()
  startAppServer()
  void pumpOpenCodeEvents()
  server.listen(PORT, '127.0.0.1', () => {
    log(`oc-brain v2.0 已就绪：http://127.0.0.1:${PORT}`)
    // [scheduler] begin —— 定时播报调度器：每 20s 扫 C:\tmp\airi-schedules.json，到点自己投递
    startScheduler({ port: PORT, readQqConfig, broadcast, log })
    // [scheduler] end
    // QQ 图片缓存自动修剪（14 天 TTL / 300 MB 上限 -> 删至 240 MB）
    setTimeout(() => pruneQqImageCache(), 5000).unref()
    setInterval(() => pruneQqImageCache(), 6 * 60 * 60 * 1000).unref()
  })
}

void boot()

async function bye() {
  log('shutting down')
  for (const id of fleet.keys())
    stopExecutor(id)
  try {
    await oc.close()
  }
  catch {}
  process.exit(0)
}
process.on('SIGINT', bye)
process.on('SIGTERM', bye)
