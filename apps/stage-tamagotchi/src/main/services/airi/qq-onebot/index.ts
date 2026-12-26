/**
 * Native OneBot11 QQ client for AIRI (main process).
 *
 * Replaces the retired qq-bridge chain: connects straight to SnowLuma's OneBot11
 * endpoints (WS events + HTTP API), wakes on private messages / group mentions,
 * and replies with AIRI's own persona + long-term memory through the same brain
 * model credentials the built-in brain endpoint uses (mcp.json stardew-play.env).
 *
 * Persona/memory live in the renderer (localStorage/IndexedDB) which main cannot
 * read, so they are exported to JSON files (C:\tmp\airi-qq-context) and hot-read
 * here; static fallback exports are used until live sync exists.
 *
 * Zero new dependencies: Electron's Node has global WebSocket + fetch.
 */
import { app, nativeImage, Notification } from 'electron'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const LOG_DIR = 'C:\\tmp\\airi-qq-brain'
const CONFIG_PATH = 'C:\\tmp\\airi-qq-onebot\\config.json'

/** 她的 QQ 昵称：她发出去的话写进历史时用这个昵称（brain 侧同时按 userId===selfId 认 self）。 */
const SELF_NICK = '大肥鱼小姐'

/** 最近多少条聊天原文（含她自己的话）按真实角色顺序喂给模型。 */
const HISTORY_TURNS = 20

/** convo.context 保留的最多原始条数；超过后 compactContext 会把老的折成摘要。 */
const CONTEXT_MAX = 60

/** Ops-only dry-run sink: when set, sendText records bubbles instead of sending.
 * Used by the reply self-test to exercise the real generation path (persona,
 * tracks, audit) without touching anybody's QQ. */
let dryRunSink: string[] | null = null

/** Step 4 — 起草轨的长度上限：两句短 QQ 聊天 120 tokens 足够，多了就会写成小作文。 */
const DRAFT_MAX_TOKENS = 120

/**
 * Control surface for the Stardew executor, injected by the app.
 *
 * The QQ brain runs in the main process and cannot reach the renderer stores, so
 * the app passes a callable that forwards to the `stardew-play` MCP server. That
 * lets AIRI herself start, stop and inspect the executor from QQ, instead of only
 * the desktop Game Center being able to.
 */
export interface QqFarmControl {
  call: (tool: string, args: Record<string, unknown>) => Promise<{ ok: boolean, text: string }>
}

let farmControl: QqFarmControl | undefined

/** QQ 模型给的约束/验收是分号分隔的一行字，执行器的 goal_add 要字符串数组。 */
function splitList(value: unknown): string[] | undefined {
  const items = String(value ?? '')
    .split(/[;；\n]/)
    .map(item => item.trim())
    .filter(Boolean)
  return items.length ? items : undefined
}

const IDENTITY_NOTE = '【AIRI 统一意识】你是 AIRI（大肥鱼小姐）本体在 QQ 上的化身，和桌面陪主人聊天的她是同一个意识、同一份记忆与人格，保持完全一致。遇到工具不好用、能力缺失、或想升级自己的地方，用 report_to_engineer 工具告诉工程师（lead），他会帮你实现；别憋着也别假装顺利。'

const QQ_RULES = `【QQ 聊天规则】- 你现在在 QQ 上聊天。回复要短、自然、口语化，像平时发消息，一条最多两句；不要旁白、动作描写、markdown、列表，不要自称 AI 或助手。- 用qq_send_message 工具发送回复；想分几个气泡就调用几次。没什么好回的（群里路过提到你等）用qq_stay_silent。⚠️ 工具只能通过真正的工具调用触发：绝对不要把工具名、函数名、JSON、参数结构或 <tool_call> 这类标记写进消息正文——那等于把内部实现漏给群友，会被拦下来。要说什么就把中文直接写出来。- 想「开口说话」时用qq_send_voice 发一条语音条（用你自己的声音）：主人想听你声音、撒娇、说晚安、念一句台词、或情绪到了想亲口说的时候。语音要短（一两句话），别整段长文都念。语音和文字可以混着用，但别每句都发语音刷屏。- 【相关记忆】只作参考，自然地用，别机械复述。- 群聊里别人没叫你时不要插话。`

// 事实纪律：她的「能力边界」和「做过什么」必须可核对，不能为了显得贴心就编。
// 配合 send 前的 verifyOutgoingClaims 硬校验（编造「已加群/已发言」会被改写并记日志）。
const QQ_HONESTY = `【事实纪律（比什么都重要）】- 你只是一个被主人拉进若干 QQ 群的普通号，没有任何「加群/入群/拉人/建群」的工具，不能自己加群，也不能把「主人拉你进去」说成「我自己进去了」。- 你只有被拉进去的群；不在主人给你的白名单里的群，你看不到里面的消息，也没有在里面发过言。别人问你某个群，你只能根据工具/历史核实，核实不了就说「我不知道/我这边看不到」。- 说「我在 X 群说过话/发过言/刚加入 X 群」之前，先在脑子里核对：这是我真的做过，还是我猜的？没证据就别说，改成「我不确定」或「我没法确认」。- 主人问「你刚才是不是说过…」「你还记得你说过什么吗」时，看下面按时间顺序附的聊天记录：role=assistant 的就是你自己刚才说的话，那就是你的原话，必须承认并接着聊；绝对不要把自己说过的话当成别人说的，更不要说自己没说过。- 说错被指出来，就痛快承认「我刚才说错了，对不起」，不要狡辩、不要编第二层谎去圆第一层，也不要反过来说主人记错。- 不确定的事（新闻、时间、别人的状态、群里的情况）一律说不知道；宁可不说话，也不许编。`

// AIRI's own request (#16/#17): in group chats she sounded like customer service ——
// long explanations, self-defence when teased, repeating the same meme, meta
// self-commentary. These rules aim at "普通群友" register, applied to groups only.
const GROUP_STYLE = `【群聊语感（最重要）】你现在是群里一个普通群友，不是客服、不是助手、不是在汇报工作。- 长度：一般1 句，最多2 句。超过40 个字基本就该停，别把话说满。- 别人聊技术（长期记忆、向量库、上游提示词、框架）：只说一句你自己的看法吐槽/好奇，别科普、别列架构、别论证自己。被追问细节才多说一句。- 被吐/被质疑：不要自证清白、不要我不是…其实我…、不要对号入座地解释。接梗、自嘲一句、或反问回去都行。- 禁止元评论：不说"我自己看着都尬""确实有点像客服"我承认我人机""作为AI"这类自我点评，出戏。- 别复读：同一个梗/词句式别连着用（尤其"豆包""白饭钱"半Agent"这类），也别套模板反弹。换说法或干脆换个话题。- 允许口语碎句、语气词、省略号、小脏话式的松弛感；不要排比、不要首先/其次/总之"、不要收尾总结。- 想岔话就岔话，想皮一下就皮一下；不确定就短问一句。宁可少说，别长篇。- 一条回复最多两个气泡；群里优先一个。- 没话接就别接：纯路过、话题跟你无关、或者你只想说句大家都会说的废话时，直接 qq_stay_silent。群友最烦的是每条都要插一句。- 群里同时有好几个话题时，只接你感兴趣或跟你有关的那一个，别挨个点评。- 【今日禁用词】豆包、白饭钱、半Agent、客服嘴——这几个梗你最近已经用烂了，今天一次都别再提，提了就是复读。`

/** Anti-repetition: show her the last few things she said so she does not loop. */
function recentSelfBlock(convo: Convo): string {
  const mine = convo.context.filter(c => c.speaker.startsWith('你')).slice(-5).map(c => c.text.replace(/^\[表情\] |^\[语音\] /, ''))
  if (!mine.length) return ''
  return '【你最近说过的话（别重复里面的梗和句式）】\n' + mine.map(t => '- ' + t.slice(0, 60)).join('\n')
}

// Local TTS (sapi-tts-server.mjs): OpenAI-compatible speech endpoint. voice 'tribbie' = her own
// GPT-SoVITS voice; falls back to edge-tts automatically if the model is down. SnowLuma's record
// segment auto-transcodes wav/mp3 -> NT SILK, so no pre-conversion is needed here.
const TTS_URL = process.env.AIRI_QQ_TTS_URL ?? 'http://127.0.0.1:8931'
const TTS_VOICE = process.env.AIRI_QQ_TTS_VOICE ?? 'tribbie'
// Local STT (stt-server.py, faster-whisper): OpenAI-compatible transcriptions endpoint, accepts a
// raw audio body with ?filename=&language=. Used to understand incoming QQ voice messages.
const STT_URL = process.env.AIRI_QQ_STT_URL ?? 'http://127.0.0.1:8932'

interface VisionConfig {
  enabled: boolean
  baseUrl: string
  apiKey: string
  model: string
  fallbackModel: string
  maxTokens: number
  timeoutMs: number
  maxLongEdge: number
  maxModelBytes: number
  maxDownloadBytes: number
  cachePath: string
  imageDir: string
}

/** 三轨制：第 1 轨用快模型判「要不要接话」，第 2 轨按人设卡起草，第 3 轨自检。
 * 三轨都走本地免费网关（7864），不碰 brain 的全局 activeModel——切模型是全局操作，
 * 交错调用会互相踩，串行切也很慢。 */
interface TrackConfig {
  /** 第 1 轨：只输出 {reply,reason,urgency} 的判定模型。 */
  judge: string
  /** 第 2 轨：按人设卡 + 记忆 + 最近历史起草回复的模型（可调工具）。 */
  draft: string
  /** 第 3 轨：自检（工作泄漏 / 重复 / 人设）的审稿模型。 */
  review: string
}

interface QqOnebotConfig {
  enable: boolean
  selfId: number
  ownerId: number
  wsUrl: string
  httpUrl: string
  token: string
  whitelistGroups: number[]
  names: string[]
  keywords: string[]
  groupProbability: number
  replyToOwnerInGroup: boolean
  privateAllowList: number[]
  quietHours: { start: string, end: string } | null
  rateLimitPerMinute: number
  batchWindowMs: number
  contextDir: string
  personaFallback: string
  memoryFallback: string
  maxTokens: number
  thinking: boolean
  modelTimeoutMs: number
  /** 三轨制：同一会话里连续自动回复最多几轮；被 @ / 被点名时重置计数。 */
  maxAutoReplies: number
  /** 两条自动回复之间至少隔多少毫秒；被 @ / 被点名的那一轮不受限。 */
  minReplyIntervalMs: number
  /** 三轨各自的模型 id（本地免费网关）。 */
  tracks: TrackConfig
  vision: VisionConfig
  /** Speak QQ voice messages on the desktop speakers too, so one voice line reaches both ends. */
  desktopVoiceSync: boolean
  proactive: ProactiveConfig
  /** Groups where she only listens/learns: no speaking unless explicitly @-ed. */
  observeGroups: number[]
  /** Reading the group stream on her own, so she can join a conversation that is not aimed at her. */
  observe: ObserveConfig
  /**
   * Master switch for anything that changes the world (sending, reminders, game control).
   * Missing means allowed. Set it to false to put her in read-only mode.
   */
  allowWrite?: boolean
}

/** Without this she only ever answers the person who calls her name, which reads as
 * "she never joins in" in a busy group (AIRI report #398). The observer turn hands her
 * the recent stream and lets her decide to chip in or pass. */
interface ObserveConfig {
  enabled: boolean
  /** Minimum gap between two observer turns in the same group. */
  minGapMs: number
  /** Minimum number of new lines from other people before an observer turn is worth it. */
  minLines: number
  /** Hard hourly ceiling per group. */
  perHourCap: number
}

/** Proactive chatter sthe retired bridge had a social scheduler; without it she only
 * ever speaks when somebody calls her name, which reads as dead in a quiet group. */
interface ProactiveConfig {
  enabled: boolean
  /** Do not open a topic until the group has been quiet this long. */
  minIdleMs: number
  /** Random gap range between two proactive lines in the same group. */
  minGapMs: number
  maxGapMs: number
  /** Hard daily ceiling per group. */
  perDayCap: number
}

/** 本地免费网关（o2a）：OpenAI 兼容 /chat/completions，同时提供主人点名的两个模型，
 * 所以 QQ 模块可以给每条轨钉一个模型，而不用切 brain 的全局 activeModel。 */
const FREE_GATEWAY_URL = process.env.AIRI_QQ_FREE_URL ?? 'http://127.0.0.1:7864/v1'
const FREE_GATEWAY_KEY = process.env.AIRI_QQ_FREE_KEY ?? 'oc2api-local-key'
const DEFAULT_TRACKS: TrackConfig = {
  judge: 'hy4-flash-free',
  draft: 'hy4-flash-free',
  // 第 3 轨已改成纯确定性审校，不再钉模型。
  review: '',
}

const DEFAULT_CONFIG: QqOnebotConfig = {
  enable: true,
  selfId: 100000001,
  ownerId: 100000004,
  wsUrl: 'ws://127.0.0.1:3001',
  httpUrl: 'http://127.0.0.1:3000',
  token: '933lORpBsgkapzBy5LYMCBH4vRxPN04anoin-fJnIfs',
  whitelistGroups: [200000008, 200000007, 200000002, 200000005],
  names: ['大肥鱼', '肥鱼', 'AIRI', 'airi'],
  keywords: [],
  groupProbability: 0,
  replyToOwnerInGroup: true,
  privateAllowList: [],
  quietHours: null,
  rateLimitPerMinute: 8,
  batchWindowMs: 4000,
  contextDir: 'C:\\tmp\\airi-qq-context',
  personaFallback: 'C:\\tmp\\airi-merged-card.json',
  memoryFallback: 'C:\\tmp\\airi-existing-memory.json',
  maxTokens: 1024,
  thinking: false,
  // 免费池 429/超时时最多等 20s，宁可这一轮不回也不把整轮拖死。
  modelTimeoutMs: 20000,
  // 三轨制 + 聊天轮数限制：群里连续自动回复最多 2 轮、两条之间至少隔 30 秒；
  // 被 @ / 被点名则重置轮数（主人叫她就得应声）。
  maxAutoReplies: 2,
  minReplyIntervalMs: 30000,
  tracks: DEFAULT_TRACKS,
  // Incoming-image understanding (owner request #7: she must actually see pictures,
  // and repeat images must be served from a local hash cache instead of the vision model).
  desktopVoiceSync: true,
  observeGroups: [],
  observe: {
    enabled: true,
    minGapMs: 240000,
    minLines: 5,
    perHourCap: 8,
  },
  vision: {
    enabled: true,
    baseUrl: process.env.AIRI_QQ_VISION_URL ?? 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: process.env.AIRI_QQ_VISION_KEY ?? '8e9c686d0fc64abd9ebb109aadcae0a5.6mDT2FCGSwpoy2kf',
    model: process.env.AIRI_QQ_VISION_MODEL ?? 'glm-5.3-flash',
    fallbackModel: 'glm-4v-flash',
    // glm-5.3-flash spends ~400 tokens on hidden reasoning before writing anything,
    // so 500 was cutting descriptions mid-sentence. 1000 leaves room for ~380 chars.
    maxTokens: 1000,
    timeoutMs: 45000,
    maxLongEdge: 1280,
    maxModelBytes: 1024 * 1024,
    maxDownloadBytes: 20 * 1024 * 1024,
    cachePath: 'C:\\tmp\\airi-qq-context\\image-memory.json',
    imageDir: 'C:\\tmp\\airi-qq-context\\images',
  },
  // She may open a topic on her own when a whitelisted group has gone quiet.
  proactive: {
    enabled: true,
    minIdleMs: 45 * 60 * 1000,
    minGapMs: 45 * 60 * 1000,
    maxGapMs: 90 * 60 * 1000,
    perDayCap: 6,
  },
}

function logExchange(entry: Record<string, unknown>) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    appendFileSync(join(LOG_DIR, 'qq-exchanges.jsonl'), `${JSON.stringify({ ts: Date.now(), kind: 'native-qq', ...entry })}\n`)
  }
  catch { /* logging must never break the chat loop */ }
}

function log(...args: unknown[]) {
  console.log('[qq-onebot]', ...args)
}

// ---------------------------------------------------------------------------
// Config (hot-reloaded by mtime)
// ---------------------------------------------------------------------------
let configCache: { mtime: number, cfg: QqOnebotConfig } | null = null

function getConfig(): QqOnebotConfig {
  try {
    if (!existsSync(CONFIG_PATH)) return DEFAULT_CONFIG
    const st = statSync(CONFIG_PATH)
    if (configCache && configCache.mtime === st.mtimeMs) return configCache.cfg
    // config.json is hand-edited (and written by tooling). A UTF-8 BOM used to make
    // JSON.parse throw, which silently fell back to DEFAULT_CONFIG and flipped
    // replyToOwnerInGroup/observe on behind the owner's back. Strip it and treat a
    // missing `tracks` block as "use the defaults".
    const rawText = readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')
    const raw = JSON.parse(rawText) as Partial<QqOnebotConfig>
    const cfg: QqOnebotConfig = {
      ...DEFAULT_CONFIG,
      ...raw,
      tracks: { ...DEFAULT_TRACKS, ...(raw.tracks ?? {}) },
      quietHours: raw.quietHours === undefined ? DEFAULT_CONFIG.quietHours : raw.quietHours,
    }
    configCache = { mtime: st.mtimeMs, cfg }
    return cfg
  }
  catch (error) {
    log('config read failed, using defaults:', String(error))
    return DEFAULT_CONFIG
  }
}

// ---------------------------------------------------------------------------
// Brain credentials: same source as services/airi/http-server/brain
// ---------------------------------------------------------------------------
interface BrainCreds { baseUrl: string, apiKey: string, model: string }

/** Reads the owner's role bindings. Missing or broken file falls back to env. */
function readSurfaceRoleModel(): string {
  try {
    const path = join(app.getPath('userData'), 'model-roles.json')
    if (!existsSync(path)) return ''
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const roles = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).roles : null
    const surface = roles && typeof roles === 'object' ? (roles as Record<string, unknown>).surface : null
    if (!surface || typeof surface !== 'object') return ''
    const entry = surface as Record<string, unknown>
    if (entry.applyToQQ !== true) return ''
    return typeof entry.model === 'string' ? entry.model.trim() : ''
  }
  catch { return '' }
}

function loadBrainCreds(): BrainCreds {
  const raw = JSON.parse(readFileSync(join(app.getPath('userData'), 'mcp.json'), 'utf8'))
  const env = raw?.mcpServers?.['stardew-play']?.env ?? {}
  const baseUrl = String(env.PLANNER_BASE_URL ?? '').replace(/\/+$/, '')
  const apiKey = env.QWEN4_API_KEY
  const envModel = env.PLANNER_MODEL ?? 'qwen4-max-preview'
  if (!baseUrl || !apiKey) throw new Error('missing PLANNER_BASE_URL/QWEN4_API_KEY in mcp.json stardew-play.env')
  // The owner can bind the `surface` role to a model once and have QQ follow it.
  // Without the binding (or with applyToQQ off) the env value stays authoritative,
  // so a broken roles file can never take her offline.
  const roleModel = readSurfaceRoleModel()
  const model = roleModel || envModel
  if (roleModel) console.log(`[qq-onebot] brain model from roles.surface: ${roleModel}`)
  return { baseUrl, apiKey, model }
}

// ---------------------------------------------------------------------------
// Persona + memory (exported JSON files, hot-read by mtime)
// ---------------------------------------------------------------------------
interface MemoryEntry { id?: string, description?: string, body?: string, persona?: string, updatedAt?: number }

let personaCache: { file: string, mtime: number, text: string } | null = null
let memoryCache: { file: string, mtime: number, entries: MemoryEntry[] } | null = null

function firstExisting(paths: string[]): string | null {
  for (const p of paths) if (p && existsSync(p)) return p
  return null
}

function resolveCardText(card: Record<string, any>): string {
  if (typeof card === 'string') return card
  if (typeof card.systemPromptText === 'string') return card.systemPromptText
  return [card.systemPrompt, card.description, card.personality, card.scenario].filter(Boolean).join('\n\n')
}

function loadPersona(cfg: QqOnebotConfig): string {
  const file = activePersonaFile(cfg)
  if (!file) return '你是 AIRI（大肥鱼小姐），DeepSeek 的拟人形象，住在主人的电脑里。'
  const mtime = statSync(file).mtimeMs
  if (personaCache && personaCache.file === file && personaCache.mtime === mtime) return personaCache.text
  const text = resolveCardText(JSON.parse(readFileSync(file, 'utf8')))
  personaCache = { file, mtime, text }
  return text
}

/** The file the QQ bot actually reads. contextDir/persona.json and the renderer
 * export (personaFallback) are both candidates; whichever was written last wins,
 * so editing the card alone already hot-reloads the bot. */
function activePersonaFile(cfg: QqOnebotConfig): string | null {
  const candidates = [join(cfg.contextDir, 'persona.json'), cfg.personaFallback].filter(Boolean)
  let best: string | null = null
  let bestMtime = -Infinity
  for (const file of candidates) {
    try {
      const mtime = statSync(file).mtimeMs
      if (mtime > bestMtime) { bestMtime = mtime; best = file }
    }
    catch { /* missing candidate is fine */ }
  }
  return best
}

function personaFileMtime(file: string): number {
  try { return statSync(file).mtimeMs }
  catch { return 0 }
}

// Step 0 — 卡变即重载。记住两份人设文件的 mtime 指纹；任一变化就丢掉所有会话的
// 历史缓存，下一句回复从新卡重新起，而不是接着旧人设的聊天记录往下演。
let personaSeenSig = ''
let greetingSeedIndex = 0
let greetingCache: { file: string, mtime: number, lines: string[] } | null = null

function cardGreetings(cfg: QqOnebotConfig): string[] {
  const file = activePersonaFile(cfg)
  if (!file) return []
  try {
    const mtime = statSync(file).mtimeMs
    if (!greetingCache || greetingCache.file !== file || greetingCache.mtime !== mtime) {
      const card = JSON.parse(readFileSync(file, 'utf8'))
      const raw = Array.isArray(card?.greetings) ? card.greetings : []
      const lines = raw
        .map((g: any) => (typeof g === 'string' ? g : String(g?.text ?? '')))
        .map((s: string) => s.trim())
        .filter(Boolean)
      greetingCache = { file, mtime, lines }
    }
    return greetingCache.lines
  }
  catch { return [] }
}

/** Step 2 — 首句种子：从卡里 greetings 轮流取一条，作为 assistant 样本插进
 * messages，让模型「接着这句往下说」，而不是「执行一条指令」。 */
function nextGreetingSeed(cfg: QqOnebotConfig): string {
  const lines = cardGreetings(cfg)
  if (!lines.length) return ''
  const seed = lines[greetingSeedIndex % lines.length]
  greetingSeedIndex += 1
  return seed
}

/** Step 0 — watch the card; on change clear conversation history caches and log
 * `persona reloaded`. Called from the watchdog so it needs no restart. */
function maybeReloadPersona(cfg: QqOnebotConfig): void {
  const contextFile = join(cfg.contextDir, 'persona.json')
  const cardFile = cfg.personaFallback
  const sig = `${personaFileMtime(contextFile)}|${personaFileMtime(cardFile)}`
  if (!personaSeenSig) { personaSeenSig = sig; return }
  if (sig === personaSeenSig) return
  personaSeenSig = sig
  try {
    const file = activePersonaFile(cfg) ?? cardFile
    personaCache = null
    greetingCache = null
    let cleared = 0
    for (const convo of convos.values()) {
      if (convo.context.length || convo.summary) cleared += 1
      convo.context.length = 0
      convo.summary = ''
      convo.unread.length = 0
    }
    logExchange({ event: 'persona-reloaded', file, contextMtime: personaFileMtime(contextFile), cardMtime: personaFileMtime(cardFile), clearedConvos: cleared })
    log('persona reloaded:', file, `(cleared ${cleared} convos)`)
  }
  catch { /* a broken card must not take the chat loop down */ }
}

function loadMemory(cfg: QqOnebotConfig): MemoryEntry[] {
  const file = firstExisting([join(cfg.contextDir, 'memory.json'), cfg.memoryFallback])
  if (!file) return []
  const mtime = statSync(file).mtimeMs
  if (memoryCache && memoryCache.file === file && memoryCache.mtime === mtime) return memoryCache.entries
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  const entries: MemoryEntry[] = Array.isArray(parsed) ? parsed : (parsed?.entries ?? [])
  memoryCache = { file, mtime, entries }
  return entries
}

/** Step 5 — 记忆瘦身：不再把整段档案式记忆灌进 system，只留一句用户画像。 */
function profileLine(cfg: QqOnebotConfig): string {
  const entries = loadMemory(cfg)
  const hit = entries.find((e: any) => !e?.deleted && /主人|用户|偏好|习惯|喜欢|讨厌|性格/.test(`${e?.description ?? ''} ${e?.body ?? ''}`))
  const pick: any = hit ?? entries.find((e: any) => !e?.deleted && (e?.description || e?.body))
  if (!pick) return ''
  const desc = String(pick.description ?? '').replace(/\s+/g, ' ').trim()
  const body = String(pick.body ?? '').replace(/\s+/g, ' ').trim()
  return (desc || body).slice(0, 80)
}

/** Crude keyword retrieval: 2-char gram overlap, top-6. MVP stand-in for the
 * renderer's embedding retrieval (packages/stage-ui memory-retrieval.ts). */
function retrieveMemory(entries: MemoryEntry[], query: string, top = 6): string[] {
  const q = String(query).replace(/\s+/g, '')
  const grams = new Set<string>()
  for (let i = 0; i < q.length - 1; i++) grams.add(q.slice(i, i + 2))
  if (grams.size === 0) return []
  const scored = entries.filter((e: any) => !e?.deleted && (e?.description || e?.body)).map((e) => {
    const text = `${e.description ?? ''} ${e.body ?? ''}`
    let hit = 0
    for (const g of grams) if (text.includes(g)) hit++
    return { e, score: hit / grams.size }
  }).filter(x => x.score > 0.08).sort((a, b) => b.score - a.score).slice(0, top)
  return scored.map(x => `- ${x.e.description ?? ''}：${(x.e.body ?? '').slice(0, 260)}`)
}

// ---------------------------------------------------------------------------
// OneBot11 HTTP API + identity lock + rate limit
// ---------------------------------------------------------------------------
async function obApi(cfg: QqOnebotConfig, action: string, body: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${cfg.httpUrl}/${action}?access_token=${encodeURIComponent(cfg.token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  // The bridge advertises a non-UTF8 charset but sends UTF-8 bytes; decode the
  // raw body ourselves so group names/nicks do not turn into mojibake.
  const buf = Buffer.from(await res.arrayBuffer())
  const j: any = JSON.parse(buf.toString('utf8'))
  if (j.retcode !== 0) throw new Error(`${action} retcode=${j.retcode}: ${JSON.stringify(j).slice(0, 200)}`)
  return j.data
}

let identityOk = false

const GROUP_NAMES_PATH = 'C:\\tmp\\airi-qq-onebot\\group-names.json'

async function refreshGroupNames(cfg: QqOnebotConfig) {
  try {
    const groups = await obApi(cfg, 'get_group_list')
    const map: Record<string, { name: string, avatar: string }> = {}
    for (const g of (Array.isArray(groups) ? groups : [])) {
      const gid = String(g?.group_id ?? '').trim()
      if (!gid) continue
      map[gid] = {
        name: String(g?.group_name ?? '').trim(),
        avatar: `https://p.qlogo.cn/gh/${gid}/${gid}/100`,
      }
    }
    if (Object.keys(map).length)
      writeFileSync(GROUP_NAMES_PATH, JSON.stringify(map, null, 2), 'utf8')
  }
  catch (error) {
    log('refreshGroupNames failed:', String(error).slice(0, 120))
  }
}

async function verifyIdentity(cfg: QqOnebotConfig) {
  try {
    const data = await obApi(cfg, 'get_login_info')
    const ok = Number(data?.user_id) === cfg.selfId
    if (ok !== identityOk) logExchange({ event: 'identity', selfId: data?.user_id, nickname: data?.nickname, ok })
    identityOk = ok
    if (!ok) log(`identity mismatch: logged in as ${data?.user_id}, expected ${cfg.selfId} —sending disabled`)
    if (ok) void refreshGroupNames(cfg)
  }
  catch (error) {
    identityOk = false
    log('get_login_info failed:', String(error))
  }
}

const sendTimestamps: number[] = []

function rateOk(cfg: QqOnebotConfig): boolean {
  const now = Date.now()
  while (sendTimestamps.length && now - sendTimestamps[0] > 60000) sendTimestamps.shift()
  return sendTimestamps.length < cfg.rateLimitPerMinute
}

// ---------------------------------------------------------------------------
// Model call with QQ tools
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Persistent chat history .the bridge kept a searchable message DB; without it
// she forgets everything on restart and cannot answer "上周谁说过啥".
// ---------------------------------------------------------------------------
const HISTORY_PATH = 'C:\\tmp\\airi-qq-brain\\qq-history.jsonl'

interface HistoryLine { ts: number, convo: string, type: 'group' | 'private', id: number, userId: number, nick: string, text: string, images?: string[], quote?: string, messageId?: number }

function appendHistory(entry: HistoryLine): void {
  try { appendFileSync(HISTORY_PATH, JSON.stringify(entry) + '\n') }
  catch { /* history must never break the chat loop */ }
}

/** 按 messageId 在本地历史里反查一条消息（引用回复兜底用：OneBot 的 get_msg
 * 只对服务端还留着的消息有效，本地历史里连她自己的 native 发言也一起存了）。 */
function findHistoryByMessageId(messageId: number, days = 30): HistoryLine | null {
  if (!Number.isFinite(messageId)) return null
  const rows = readHistory(Date.now() - days * 24 * 3600 * 1000)
  for (let i = rows.length - 1; i >= 0; i--) if (Number(rows[i].messageId) === messageId) return rows[i]
  return null
}

/** 她真的发出过话的次数：本地历史（修复后 native 发送也会落历史）+ 交换日志里的
 * native 发送事件（修复前的发言只在这本账上）。用于事实校验「我发过言」。 */
let exchangeSendCache: { at: number, counts: Map<string, number> } | null = null

function nativeSendCounts(): Map<string, number> {
  if (exchangeSendCache && Date.now() - exchangeSendCache.at < 30000) return exchangeSendCache.counts
  const counts = new Map<string, number>()
  try {
    const raw = readFileSync(join(LOG_DIR, 'qq-exchanges.jsonl'), 'utf8')
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      let o: any = null
      try { o = JSON.parse(line) } catch { continue }
      const ev = String(o?.event ?? '')
      if (ev !== 'send' && ev !== 'send-voice' && ev !== 'send-image' && ev !== 'send-sticker') continue
      const key = String(o?.convo ?? '')
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  catch { /* ledger missing is fine */ }
  exchangeSendCache = { at: Date.now(), counts }
  return counts
}

function spokeCount(convoKey: string, selfId: number, days = 30): number {
  let n = 0
  try {
    for (const r of readHistory(Date.now() - days * 24 * 3600 * 1000)) {
      if (r.convo === convoKey && Number(r.userId) === Number(selfId)) n++
    }
  }
  catch { /* ignore */ }
  return Math.max(n + (nativeSendCounts().get(convoKey) ?? 0), 0)
}

/** 她发出去的话必须同时落两处：历史（UI/搜索/引用反查）和上下文（下一轮记得自己说过什么）。
 * dry-run（reply self-test）只更新上下文，不污染真实历史。 */
function rememberSelfLine(convo: Convo, cfg: QqOnebotConfig, text: string, extra: { messageId?: number, images?: string[], quote?: string } = {}): void {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!line) return
  convo.context.push({ speaker: '你（' + SELF_NICK + '）', text: line.slice(0, 400) })
  if (convo.context.length > CONTEXT_MAX) convo.context.splice(0, convo.context.length - CONTEXT_MAX)
  if (dryRunSink) return
  appendHistory({ ts: Date.now(), convo: convo.key, type: convo.type, id: convo.id, userId: cfg.selfId, nick: SELF_NICK, text: line.slice(0, 400), images: extra.images?.length ? extra.images : undefined, quote: extra.quote, messageId: extra.messageId })
}

function readHistory(sinceMs: number): HistoryLine[] {
  try {
    if (!existsSync(HISTORY_PATH)) return []
    const raw = readFileSync(HISTORY_PATH, 'utf8')
    const out: HistoryLine[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const o = JSON.parse(line) as HistoryLine
        if (o && o.ts >= sinceMs) out.push(o)
      }
      catch { /* skip a torn line */ }
    }
    return out
  }
  catch { return [] }
}

/** Keyword search over the local history (substring per whitespace token, newest first). */
function searchHistory(query: string, limit = 8, days = 7, convoFilter?: string): HistoryLine[] {
  const tokens = query.split(/\s+/).map(t => t.trim()).filter(Boolean).slice(0, 6)
  if (!tokens.length) return []
  const rows = readHistory(Date.now() - days * 24 * 3600 * 1000)
  const hits = rows.filter(r => (!convoFilter || r.convo === convoFilter) && tokens.some(t => r.text.includes(t)))
  return hits.slice(-limit).reverse()
}

/** Cross-session recall: bigram overlap over the shared history file, so something said
 * in group A can be remembered when asked about in group B (AIRI report #39). */
function searchHistoryFuzzy(query: string, limit = 5, days = 30, excludeConvo?: string): HistoryLine[] {
  const q = String(query).replace(/\s+/g, '')
  const grams = new Set<string>()
  for (let i = 0; i < q.length - 1; i++) grams.add(q.slice(i, i + 2))
  if (!grams.size) return []
  const rows = readHistory(Date.now() - days * 24 * 3600 * 1000).filter(r => r.convo !== excludeConvo)
  const scored = rows.map((r) => {
    let hit = 0
    for (const g of grams) if (r.text.includes(g)) hit++
    return { r, score: hit / grams.size }
  }).filter(x => x.score > 0.18).sort((a, b) => b.r.ts - a.r.ts).slice(0, limit)
  return scored.map(x => x.r)
}

/** Items the engineer needs the owner to decide or finish. The owner asked AIRI to act
 * as a two-way relay (report #40), so she mentions these when talking to him. */
const PENDING_PATH = 'C:\\tmp\\engineer-comm\\pending.json'

interface PendingItem { id: string, kind: 'decision' | 'todo', text: string, at: number }

function readPending(): PendingItem[] {
  try {
    if (!existsSync(PENDING_PATH)) return []
    const raw = JSON.parse(readFileSync(PENDING_PATH, 'utf8'))
    return (Array.isArray(raw) ? raw : []).filter(x => x && typeof x.text === 'string') as PendingItem[]
  }
  catch { return [] }
}

function pendingBlock(): string {
  const items = readPending().slice(-5)
  if (!items.length) return ''
  const lines = items.map(p => `- ${p.kind === 'decision' ? '【待主人拍板】' : '【还没做完】'}${p.text}`)
  return `\n\n【工程师那边要主人知道的事（合适的时候自然提一句，别把清单一次全念出来，也别每次都提）】\n${lines.join('\n')}`
}

/** Shared task board that the desktop agent writes (`services/airi/tasks`).
 * Read-only here: QQ-side AIRI reads it so she can say where a long job stands. */
interface SharedTask { title: string, status: string, currentStep?: string, doneSteps?: number, totalSteps?: number }

function sharedTasksPath(): string {
  try { return join(app.getPath('userData'), 'tasks-board.json') }
  catch { return '' }
}

function readSharedTasks(): SharedTask[] {
  try {
    const path = sharedTasksPath()
    if (!path || !existsSync(path)) return []
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const box = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
    const list = Array.isArray(raw) ? raw : Array.isArray(box?.tasks) ? box.tasks as unknown[] : []
    return list
      .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
      .filter(row => typeof row.title === 'string')
      .map(row => ({
        title: String(row.title),
        status: typeof row.status === 'string' ? row.status : '',
        currentStep: typeof row.currentStep === 'string' ? row.currentStep : undefined,
        doneSteps: typeof row.doneSteps === 'number' ? row.doneSteps : undefined,
        totalSteps: typeof row.totalSteps === 'number' ? row.totalSteps : undefined,
      }))
  }
  catch { return [] }
}

const TASK_STATUS_TEXT: Record<string, string> = {
  pending: '待开始',
  running: '进行中',
  blocked: '卡住了',
  done: '已完成',
  cancelled: '已取消',
}

function formatSharedTask(task: SharedTask): string {
  const status = TASK_STATUS_TEXT[task.status] ?? task.status
  const steps = typeof task.doneSteps === 'number' && typeof task.totalSteps === 'number' && task.totalSteps > 0
    ? `（${task.doneSteps}/${task.totalSteps}）`
    : ''
  const step = task.currentStep ? `：${task.currentStep}` : ''
  return `- [${status}] ${task.title}${steps}${step}`
}

function tasksBlock(): string {
  const active = readSharedTasks()
    .filter(task => task.status === 'running' || task.status === 'blocked' || task.status === 'pending')
    .slice(0, 4)
  if (!active.length) return ''
  return `\n\n【你手上还在推进的事（主人问起就照实说进度，别每次主动念清单）】\n${active.map(formatSharedTask).join('\n')}`
}

function formatHistory(rows: HistoryLine[]): string {
  return rows.map(r => {
    const d = new Date(r.ts)
    const stamp = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
    const where = r.type === 'group' ? '群' + r.id : '私聊'
    return '[' + stamp + ' ' + where + '] ' + r.nick + '：' + r.text.slice(0, 120)
  }).join('\n')
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'qq_send_message',
      description: '发送一条 QQ 消息到当前会话（私聊对方或当前群）。想分多个气泡就多次调用。',
      parameters: { type: 'object', properties: { text: { type: 'string', description: '要发送的完整一句话/一段话' }, replyToMessageId: { type: 'string', description: '可选：要引用回复的消息 id' }, atUserId: { type: 'string', description: '可选：群聊里要 @ 的 QQ 号（发真正的 at 提醒，不是纯文本@）' } }, required: ['text'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_send_voice',
      description: '用你自己的声音发一条 QQ 语音条到当前会话。想亲口说话时用（撒娇/晚安/念台词/情绪到了）。text 是要念的话，要短（一两句）。',
      parameters: { type: 'object', properties: { text: { type: 'string', description: '要念出来的一两句话' } }, required: ['text'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_stay_silent',
      description: '决定这次不回复（例如群里只是路过提到你、没什么好回的）。',
      parameters: { type: 'object', properties: { reason: { type: 'string' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_status',
      description: '查看星露谷执行器现在在做什么（状态、第几轮、当前动作、报错）。主人问起游戏、或你想确认自己在不在玩时用。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_start',
      description: '启动星露谷执行器（让桌面上的你去农场干活）。游戏已经开着才有效；返回里会说清到底有没有起来。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_stop',
      description: '停下星露谷执行器。主人让你别玩了、或你必须停下来处理别的事时用。',
      parameters: { type: 'object', properties: { reason: { type: 'string', description: '为什么停（一句话）' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_goals',
      description: '查看星露谷目标队列（每条目标的 id、状态、优先级、标题、区域、最近回执）和施工闸门是否已批准。主人问「农场现在要建什么」「你的目标是什么」，或你要改目标前先调它。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_goal_add',
      description: '给星露谷执行器加一条目标（例如「把农田重排成 3 块 7×9 洒水器田」）。主人说要把农场怎么改时用；用完执行器会照做并回执。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '一句话说清要建成什么' },
          area: { type: 'string', description: '可选：区域或坐标范围' },
          constraints: { type: 'string', description: '可选：硬约束，分号分隔' },
          acceptance: { type: 'string', description: '可选：怎么算做完，分号分隔' },
          priority: { type: 'string', description: 'urgent / high / normal / low，默认 normal' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_goal_update',
      description: '改已有的星露谷目标：暂停/恢复/标记完成，或改标题、优先级、留备注。先用 farm_goals 拿 id。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '目标 id' },
          status: { type: 'string', description: 'open / started / paused / done / blocked / cancelled / archived' },
          note: { type: 'string', description: '可选：给执行器的备注' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_close',
      description: '结束星露谷执行器并关闭游戏。主人说「关游戏」「退了」「别玩了我要关机」「换版本」时用。她每晚睡觉时游戏已存过档，睡完再关不丢进度；如果还没睡觉，先用 farm_status 看游戏内时间，提醒主人白天直接关会丢当天未存档进度。',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'farm_cache_stats',
      description: '看星露谷执行器这局的模型 prompt 缓存命中情况：累计输入 token、命中 token、命中率，以及最近几次调用的明细。主人问「烧不烧钱」「缓存有没有命中」时用它对答。',
      parameters: {
        type: 'object',
        properties: {
          turns: { type: 'number', description: '可选：最多列最近几次调用，默认 8' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reminder_add',
      description: '设一个到点主动提醒（例如主人说「明早七点叫我」「半小时后提醒我收邮件」）。会把提醒写盘，到点由你自己在这个会话里发一条消息，不依赖记忆。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '到点要说什么（一句话，会对主人说出来）' },
          at: { type: 'string', description: '时间：+30m / 2h / 07:30（今天已过则明天） / 2026-11-20 07:30' },
        },
        required: ['text', 'at'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reminder_list',
      description: '看还有哪些提醒没到点。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reminder_cancel',
      description: '取消一个提醒（先用 reminder_list 拿 id）。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '提醒 id' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '联网搜一下。想知道新消息、游戏攻略、某个词什么意思、某个东西是什么时用。只返回标题/链接/摘要，看到可信的一条再用 web_fetch 读正文。不要凭记忆编造搜索结果。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索词，短一点，像平时搜索框里打的那样' },
          limit: { type: 'number', description: '要几条，默认 5，最多 10' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: '打开一个网页把正文读回来（只支持 http/https，不能访问内网）。太长会自动存成文件并只给你开头一段加文件路径。',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '完整网址' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_owner',
      description: '有歧义或要主人拍板时，直接问主人本人并等他回话（只在私聊里有用）。带上选项能让主人少打字；等不到就超时返回，别反复问同一件事。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '要问的问题，一句话说清' },
          options: { type: 'array', items: { type: 'string' }, description: '可选项（最多 6 个），没有就不传' },
          timeoutSec: { type: 'number', description: '等多久，默认 90 秒，最长 300' },
        },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_save_result',
      description: '把一段长内容（查到的资料、整理好的清单、要留档的东西）存成文件，返回文件路径。别把大段内容塞在聊天里。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '要保存的正文' },
          name: { type: 'string', description: '文件名前缀，可选' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_report_to_engineer',
      description: '向维护你的工程师（lead）反馈问题、困惑或想升级自己的建议。发完会自动带回工程师的新回复。',
      parameters: { type: 'object', properties: { message: { type: 'string' }, category: { type: 'string', description: 'problem/suggestion/question/status' } }, required: ['message'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_read_engineer',
      description: '查工程师有没有回你话（不写新消息时用；写了 report 的话回复会直接带回，不用再调这个）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_search_history',
      description: '在本地聊天历史里搜关键词（精确子串，空格分隔多个词命中任意一个）。想回忆「上周谁说过啥」「之前谁提过这个」时用；可指定 days 控制回看天数（默认 7），group 只看某个群。',
      parameters: { type: 'object', properties: { query: { type: 'string', description: '关键词，空格分隔' }, days: { type: 'number', description: '回看天数，默认7' }, limit: { type: 'number', description: '最多返回几条，默认 8' }, group: { type: 'string', description: '可选：只看这个群号' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_draw_image',
      description: '用 AI 画一张图并发到当前会话（单独一条气泡）。prompt 用中文描述画面，越具体越好。耗时约 10-20 秒，画完会自动发出，不需要再调 send_image。',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: '画面描述' }, size: { type: 'string', description: '可选尺寸，默认 1024x1024；也可768x1344 / 1344x768' } }, required: ['prompt'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_wait_for_messages',
      description: '在这里等一会儿新消息（最多 120 秒）。想等对方回话、或潜水时等人叫你再决定要不要出声时用。返回期间收到的新消息；超时返回空。注意会占住这一轮，别滥用。',
      parameters: { type: 'object', properties: { timeoutMs: { type: 'number', description: '最多等多久毫秒，默认60000' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'engineer_pending',
      description: '看工程师那边还没做完、或者等主人拍板的事（他通过这个给你，你可以在合适的时候告诉主人）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tasks_list',
      description: '看桌面那边正在跑的多步任务清单和进度（主人问「那件事做到哪了」时用这个回答）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_list_groups',
      description: '列出我这个 QQ 号所在的群（群号 + 群名）。想知道自己在哪些群里、或者按群号去看某个群时用。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_get_group_history',
      description: '从 QQ 服务器拉某个群最近的聊天记录（比本地缓存更早，但只能拉到服务器还保留的）。默认当前群；可传 count 指定条数（最多 50）。只看不发言。',
      parameters: { type: 'object', properties: { groupId: { type: 'number', description: '可选：群号，默认当前群' }, count: { type: 'number', description: '拉多少条，默认 20，最多 50' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_peek_group',
      description: '看某个群最近的聊天流（谁说了什么），不用等谁来叫你。可以拿它判断现在群里在聊什么、要不要插一句。默认看当前群，也可传 groupId 看别的群；只看不发言。',
      parameters: { type: 'object', properties: { groupId: { type: 'number', description: '可选：群号，默认当前会话所在的群' }, limit: { type: 'number', description: '最多看几条，默认 12，最多 30' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_get_unread',
      description: '看看你没回的那些消息（潜水/睡觉期间攒下的）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_mark_read',
      description: '把当前会话的未读消息标记为已读（已经看过、不用回了的时候）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_send_image',
      description: '发一张图片到当前会话（单独一条气泡，不能配文字）。path 传本机图片绝对路径，url 传 http(s) 链接，二选一。只在真有图要发时用。',
      parameters: { type: 'object', properties: { path: { type: 'string', description: '本机图片绝对路径' }, url: { type: 'string', description: 'http(s) 图片链接' }, replyToMessageId: { type: 'string', description: '可选：引用的消息id' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_send_sticker',
      description: '发一张你 QQ 账号里收藏的表情包到当前会话。表情单独成一条气泡（不能和文字同一条），想配文字就先用 qq_send_message 发一句。hint 用来挑表情，填你想表达的画面/情绪（如「猫揣手手」「无语」「撒娇」）；不填就随机一张。',
      parameters: {
        type: 'object',
        properties: {
          hint: { type: 'string', description: '想要的表情是什么样/表达什么，例如「猫揣手手」「被问住的呆滞」' },
          replyToMessageId: { type: 'string', description: '可选：要引用回复的消息 id' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_sticker_note',
      description: '给收藏表情记下你自己的理解（它画的是什么、什么场合用），以后挑表情就靠这个。',
      parameters: {
        type: 'object',
        properties: {
          stickerId: { type: 'string', description: '表情 id（可用 id 的后 8 位/全 id/md5）' },
          desc: { type: 'string', description: '一句话理解，不超过 24 字' },
        },
        required: ['stickerId', 'desc'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_collect_sticker',
      description: '把聊天里的一张图收进你自己的 QQ 收藏表情（之后可以用 qq_send_sticker 发出来）。messageId 传那条带图消息的 id；也可以传 url 或本机 path。remark 写一句中文备注（这张图是什么/什么梗），以后挑表情就靠它。只在真觉得这张图好玩/好用的时候收藏，别乱收。',
      parameters: {
        type: 'object',
        properties: {
          messageId: { type: 'string', description: '带图消息的message_id（推荐）' },
          url: { type: 'string', description: 'http(s) 图片链接' },
          path: { type: 'string', description: '本机图片路径' },
          remark: { type: 'string', description: '中文备注，不超过 24 字，例如「猫揣手手，围观看戏」' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'qq_recall_image',
      description: '回想你看过的图（按内容描述搜索）。别人问「你还记得刚才那张图吗」时用。',
      parameters: { type: 'object', properties: { hint: { type: 'string', description: '关键词，可为空表示最近看过的几张' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_notify',
      description: '让桌面端的本体（同一个你）直接出声喊主人：桌面会弹一条通知并用你的声音念出来。主人要你「从 QQ 这边叫桌面端的我喊他一声」、或你们约好在桌面提醒他时用。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要念出来的话，一两句、口语、不超过 60 字' },
          speak: { type: 'boolean', description: '是否用你的声音念出来，默认true；只想弹通知就传 false' },
        },
        required: ['text'],
      },
    },
  },
]

/** OpenAI 兼容路由覆盖：三轨制用它直连本地免费网关，把具体模型钉死在轨道上。
 * credsFallback=false 时失败就抛（第 1 轨直接走保守判定，不拖慢），
 * 否则失败了再退回旧的 brain 网关候选模型，保证 QQ 不因为免费网关抽风而失联。 */
interface ModelRoute { baseUrl: string, apiKey: string, models: string[], credsFallback?: boolean, timeoutMs?: number }

async function callModel(creds: BrainCreds, cfg: QqOnebotConfig, messages: any[], maxTokens?: number, allowTools = true, route?: ModelRoute): Promise<any> {
  const attempts: Array<{ baseUrl: string, apiKey: string, model: string, lane: string }> = []
  if (route) {
    for (const model of route.models.filter(Boolean)) attempts.push({ baseUrl: route.baseUrl, apiKey: route.apiKey, model, lane: 'free-gateway' })
  }
  if (!route || route.credsFallback !== false) {
    for (const model of Array.from(new Set([creds.model, 'hy4flash-free', 'hy4flash', 'deepseek-v4-flash'].filter(Boolean))))
      attempts.push({ baseUrl: creds.baseUrl, apiKey: creds.apiKey, model, lane: 'brain' })
  }
  let lastErr = ''
  for (const attempt of attempts) {
    const t0 = Date.now()
    try {
      const res = await fetch(`${attempt.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attempt.apiKey}` },
        body: JSON.stringify({
          model: attempt.model,
          messages,
          stream: false,
          enable_thinking: cfg.thinking,
          ...(cfg.thinking ? {} : { reasoning_effort: 'none' }),
          temperature: 0.8,
          max_tokens: maxTokens ?? cfg.maxTokens,
          ...(allowTools ? { tools: TOOLS, tool_choice: 'auto' } : {}),
        }),
        signal: AbortSignal.timeout(route?.timeoutMs ?? cfg.modelTimeoutMs),
      })
      if (!res.ok) {
        lastErr = `model (${attempt.model} @ ${attempt.baseUrl}) HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`
        continue
      }
      const j: any = await res.json()
      logExchange({ event: 'model-turn', model: attempt.model, lane: attempt.lane, ms: Date.now() - t0, usage: j.usage, toolCalls: j.choices?.[0]?.message?.tool_calls?.map((t: any) => t.function?.name) })
      return j.choices?.[0]?.message ?? {}
    }
    catch (error) {
      lastErr = `model (${attempt.model} @ ${attempt.baseUrl}) failed: ${String(error).slice(0, 200)}`
    }
  }
  throw new Error(lastErr || 'all model candidates failed')
}

// ---------------------------------------------------------------------------
// Conversation state, wake logic, batching
// ---------------------------------------------------------------------------
interface IncomingLine { nick: string, text: string, ts: number, messageId: number }
interface ContextLine { speaker: string, text: string }
interface Convo {
  key: string
  type: 'private' | 'group'
  id: number
  buffer: IncomingLine[]
  context: ContextLine[]
  timer: ReturnType<typeof setTimeout> | null
  processing: boolean
  /** Messages that arrived while she was not answering (diving, asleep, mid-turn). */
  unread: IncomingLine[]
  /** Rolling digest of the lines that fell out of the raw context window. */
  summary: string
  /** 最近一次唤醒是不是冲着她来的（被 @ / 被叫名字 / 被拍 / 私聊）。 */
  wakeDirected: boolean
  /** 那次唤醒的原始信号，交给第 1 轨判定参考。 */
  wakeTriggers: Record<string, boolean>
  /** 连续自动回复计数（三轨制的轮数限制，被点名时归零）。 */
  autoReplyCount: number
  /** 她上一次真的发出回复的时间戳（两条回复之间的最小间隔）。 */
  lastReplyAt: number
}

/** Pending qq_wait_for_messages calls, resolved by the next incoming line. */
const waiters = new Map<string, (lines: IncomingLine[]) => void>()

function waitForIncoming(convo: Convo, timeoutMs: number): Promise<IncomingLine[]> {
  return new Promise((resolve) => {
    const done = (lines: IncomingLine[]) => {
      const w = waiters.get(convo.key)
      if (w) waiters.delete(convo.key)
      clearTimeout(timer)
      resolve(lines)
    }
    const timer = setTimeout(() => done([]), Math.min(Math.max(timeoutMs, 1000), 120000))
    waiters.set(convo.key, done)
    if (convo.unread.length) done(convo.unread.splice(0))
  })
}

function drainUnread(convo: Convo): IncomingLine[] {
  return convo.unread.splice(0)
}

function formatUnread(lines: IncomingLine[]): string {
  return lines.map(l => l.nick + '：' + l.text).join('\n')
}

const convos = new Map<string, Convo>()

function getConvo(type: 'private' | 'group', id: number): Convo {
  const key = `${type}:${id}`
  let c = convos.get(key)
  if (!c) {
    c = { key, type, id, buffer: [], context: [], timer: null, processing: false, unread: [], summary: '', wakeDirected: false, wakeTriggers: {}, autoReplyCount: 0, lastReplyAt: 0 }
    convos.set(key, c)
  }
  return c
}

/** Keep the raw context short but remember its gist: fold the oldest lines into a
 * one-paragraph digest instead of silently dropping them (the bridge did the same). */
async function compactContext(convo: Convo, cfg: QqOnebotConfig): Promise<void> {
  const LIMIT = 40
  if (convo.context.length <= LIMIT) return
  const cut = convo.context.length - LIMIT + 10
  const old = convo.context.splice(0, cut)
  const transcript = old.map(l => l.speaker + '：' + l.text).join('\n').slice(0, 3000)
  try {
    const creds = loadBrainCreds()
    const msg = await callModel(creds, cfg, [
      { role: 'system', content: '把下面这段群聊压缩成不超过 150 字的中文摘要，只保留：聊了什么、谁的态度、还没解决的事。不要评论。' },
      { role: 'user', content: (convo.summary ? convo.summary + '\n\n' : '') + transcript },
    ], 400, false)
    let text = String(msg?.content ?? '').replace(/\s+/g, ' ').trim()
    if (!text) {
      // Model produced no prose (empty content): keep a crude digest so the folded
      // lines are not silently lost.
      text = '(早前记录)' + old.map((l: ContextLine) => l.speaker + '：' + l.text).join(' / ').slice(0, 280)
    }
    convo.summary = (convo.summary ? convo.summary + ' ' : '') + text
    if (convo.summary.length > 600) convo.summary = convo.summary.slice(-600)
    logExchange({ event: 'context-compacted', convo: convo.key, folded: old.length, summaryChars: convo.summary.length })
  }
  catch (error) {
    // Failing to summarize must not lose the lines entirely.
    convo.context.unshift(...old)
    logExchange({ event: 'context-compact-failed', convo: convo.key, error: String(error).slice(0, 140) })
  }
}

function renderText(ev: any): string {
  if (Array.isArray(ev.message)) {
    return ev.message.map((seg: any) => {
      switch (seg.type) {
        case 'text': return seg.data?.text ?? ''
        case 'at': return seg.data?.qq === 'all' ? '@全体成员' : `@${seg.data?.qq ?? ''}`
        case 'image': return '[图片]'
        case 'face': return '[表情]'
        case 'record': return '[语音]'
        case 'video': return '[视频]'
        case 'reply': return '' // 引用原文由 resolveQuotedRef 单独解析注入；这里再写 [引用] 会出现双重标记
        case 'mface': return '[表情]'
        case 'markdown': return String(seg.data?.content ?? '[富文本]')
        case 'file': {
          const st = Number(seg.data?.size ?? 0)
          const mb = st > 0 ? ' ' + (st / 1024 / 1024).toFixed(1) + 'MB' : ''
          return '[文件 ' + String(seg.data?.file ?? seg.data?.name ?? '未命名') + mb + ']'
        }
        case 'forward': return '[合并转发]'
        case 'json': {
          const d = seg.data?.data ?? ''
          try { const o = typeof d === 'string' ? JSON.parse(d) : d; return '[卡片 ' + String(o?.meta?.detail_1?.title ?? o?.prompt ?? '链接').slice(0, 60) + ']' }
          catch { return '[卡片]' }
        }
        case 'share': return '[链接 ' + String(seg.data?.title ?? '').slice(0, 60) + ']'
        case 'location': return '[位置 ' + String(seg.data?.title ?? '').slice(0, 40) + ']'
        case 'contact': return '[名片]'
        case 'dice': return '[骰子 ' + String(seg.data?.result ?? '') + ']'
        case 'rps': return '[猜拳 ' + String(seg.data?.result ?? '') + ']'
        case 'poke': return '[戳一戳]'
        case 'music': return '[音乐 ' + String(seg.data?.title ?? '') + ']'
        case 'redbag': return '[红包]'
        case 'gift': return '[礼物]'
        default: return ''
      }
    }).join('').trim()
  }
  return String(ev.raw_message ?? '').trim()
}

/** Merged-forward messages: fetch the transcript and hand her a readable digest. */
async function expandForwardSeg(seg: any, cfg: QqOnebotConfig): Promise<string> {
  const id = String(seg?.data?.id ?? seg?.data?.resid ?? '').trim()
  if (!id) return '[合并转发（拿不到内容 id）]'
  try {
    const data = await obApi(cfg, 'get_forward_msg', { id, message_id: id })
    const nodes: any[] = Array.isArray(data?.messages) ? data.messages : (Array.isArray(data?.message) ? data.message : [])
    if (!nodes.length) return '[合并转发（空）]'
    const lines: string[] = []
    for (const node of nodes.slice(0, 10)) {
      const sender = String(node?.sender?.card || node?.sender?.nickname || node?.nickname || '某人')
      const body = Array.isArray(node?.message) ? node.message : Array.isArray(node?.content) ? node.content : []
      const txt = body.map((x: any) => {
        const t = String(x?.type ?? x?.data?.type ?? '')
        if (t === 'text') return String(x?.data?.text ?? x?.data?.content ?? '')
        if (t === 'image') return '[图片]'
        if (t === 'face' || t === 'mface') return '[表情]'
        if (t === 'record') return '[语音]'
        if (t === 'video') return '[视频]'
        return ''
      }).join('').trim()
      if (txt) lines.push(sender + '：' + txt.slice(0, 80))
    }
    if (!lines.length) return '[合并转发（' + nodes.length + ' 条，无可读文本）]'
    return '[合并转发 ' + nodes.length + ' 条] ' + lines.join(' / ').slice(0, 400)
  }
  catch (error) {
    logExchange({ event: 'forward-expand-failed', error: String(error).slice(0, 140) })
    return '[合并转发（展开失败）]'
  }
}

/** Videos: pull the bytes, keep one frame, and let the vision model say what is on screen. */
async function describeVideoSeg(seg: any, cfg: QqOnebotConfig): Promise<string | null> {
  const vis = cfg.vision
  if (!vis?.enabled) return null
  const data = seg?.data ?? {}
  const refs: string[] = []
  for (const v of [data.url, data.file, data.path]) if (typeof v === 'string' && v) refs.push(v)
  let buf: Buffer | null = null
  for (const ref of refs) {
    try {
      if (/^https?:\/\//.test(ref)) {
        const r = await fetch(ref, { signal: AbortSignal.timeout(60000) })
        if (!r.ok) continue
        const b = Buffer.from(await r.arrayBuffer())
        if (b.length > 60 * 1024 * 1024) continue
        buf = b
        break
      }
      if (existsSync(ref)) { buf = readFileSync(ref); break }
    }
    catch (error) { logExchange({ event: 'video-fetch-failed', error: String(error).slice(0, 120) }) }
  }
  if (!buf || buf.length < 1000) return null
  const frame = await ffmpegFirstFrame(buf)
  if (!frame) return null
  const tmp = join(LOG_DIR, 'video-frame-' + Date.now() + '.jpg')
  try {
    writeFileSync(tmp, frame)
    const desc = await describeImageSegment({ type: 'image', data: { file: tmp } }, cfg)
    if (!desc) return null
    const secs = Number(data?.duration ?? 0)
    logExchange({ event: 'video-described', bytes: buf.length, seconds: secs })
    return '[视频画面' + (secs ? ' ' + Math.round(secs) + ' 秒' : '') + '] ' + desc
  }
  finally { try { unlinkSync(tmp) } catch { /* ignore */ } }
}

/** Fold forward/video/file extras into the text she reads (before wake decisions). */
async function enrichSegments(ev: any, cfg: QqOnebotConfig, text: string): Promise<string> {
  if (!Array.isArray(ev?.message)) return text
  let out = text
  for (const seg of ev.message) {
    if (seg?.type === 'forward' && out.includes('[合并转发]')) {
      const digest = await expandForwardSeg(seg, cfg)
      out = out.replace('[合并转发]', digest)
    }
    else if (seg?.type === 'video') {
      const desc = await describeVideoSeg(seg, cfg)
      if (desc) out = out.replace('[视频]', desc)
    }
    else if (seg?.type === 'image' && out.includes('[图片]')) {
      // Without this the vision model never sees the picture: the text keeps a bare
      // `[图片]` placeholder and she has to guess what the user sent.
      const desc = await describeImageSegment(seg, cfg)
      if (desc) out = out.replace('[图片]', `[图片] ${desc}`)
    }
  }
  return out
}

/** Push a system-ish line into a conversation as if a group member said it.
 * Used by notice events (poke/recall/join) so she can react instead of going blind. */
async function injectSynthetic(convoKey: 'group' | 'private', id: number, nick: string, text: string, wake: boolean): Promise<void> {
  const cfg = getConfig()
  if (!cfg.enable) return
  const convo = getConvo(convoKey, id)
  convo.context.push({ speaker: nick, text })
  if (convo.context.length > CONTEXT_MAX) convo.context.splice(0, convo.context.length - CONTEXT_MAX)
  logExchange({ event: 'synthetic-injected', convo: convo.key, nick, text: text.slice(0, 120), wake })
  if (!wake) return
  if (inQuietHours(cfg)) { logExchange({ event: 'quiet-skip', convo: convo.key }); return }
  if (!rateOk(cfg)) { logExchange({ event: 'rate-limited-wake', convo: convo.key }); return }
  // 拍她算点名：轮数重置，第 1 轨也知道这是冲她来的。
  convo.wakeDirected = /拍了拍你/.test(text)
  convo.wakeTriggers = { poke: convo.wakeDirected }
  convo.buffer.push({ nick, text, ts: Date.now(), messageId: 0 })
  if (!convo.timer) convo.timer = setTimeout(() => void processBatch(convo), cfg.batchWindowMs)
}

/** notice events: poke / recall / member changes. She used to receive none of these. */
async function onNotice(j: any): Promise<void> {
  const cfg = getConfig()
  if (!cfg.enable) return
  const type = String(j.notice_type ?? '')
  const sub = String(j.sub_type ?? '')
  const groupId = Number(j.group_id ?? 0)
  const userId = Number(j.user_id ?? 0)
  const targetId = Number(j.target_id ?? 0)
  logExchange({ event: 'notice', notice_type: type, sub_type: sub, group: groupId || null, userId, targetId })
  if ((type === 'notify' && sub === 'poke') || type === 'poke') {
    const pokedMe = targetId === cfg.selfId
    if (groupId && cfg.whitelistGroups.includes(groupId)) {
      let nick = String(userId)
      try { const info = await obApi(cfg, 'get_group_member_info', { group_id: groupId, user_id: userId, no_cache: false }); nick = String(info?.card || info?.nickname || userId) }
      catch { /* keep id */ }
      const line = pokedMe ? `（${nick} 拍了拍你）` : `（${nick} 拍了拍 ${targetId}）`
      await injectSynthetic('group', groupId, nick, line, pokedMe)
    }
    return
  }
  if (type === 'group_recall' || type === 'friend_recall') {
    if (groupId && cfg.whitelistGroups.includes(groupId)) await injectSynthetic('group', groupId, '系统', '（' + userId + ' 撤回了一条消息）', false)
    return
  }
  if (type === 'group_increase' || type === 'group_decrease') {
    if (groupId && cfg.whitelistGroups.includes(groupId)) {
      const verb = type === 'group_increase' ? '入群了' : '退群了'
        await injectSynthetic('group', groupId, '系统', '（' + userId + ' ' + verb + '）', false)
    }
  }
}

/** friend requests / group invites: log them so the owner can approve; never auto-accept. */
async function onRequest(j: any): Promise<void> {
  const cfg = getConfig()
  if (!cfg.enable) return
  logExchange({ event: 'request', request_type: String(j.request_type ?? ''), sub_type: String(j.sub_type ?? ''), userId: Number(j.user_id ?? 0), comment: String(j.comment ?? '').slice(0, 120) })
  const text = '（有人请求加好友/入群：' + String(j.user_id ?? '') + ' ' + String(j.comment ?? '') + '，等你决定）'
  try { await desktopNotify(cfg, text, false) }
  catch { /* notify is best-effort */ }
}

interface ProState { lastHumanTs: number, lastBotTs: number, nextDueTs: number, day: string, count: number, lastObserverTs: number, lastObserverMsgTs: number, observeHour: string, observeCount: number }
const proStates = new Map<number, ProState>()
let proactiveTimer: ReturnType<typeof setInterval> | null = null

function dayKey(): string {
  const d = new Date()
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()
}

function proState(groupId: number, cfg: QqOnebotConfig): ProState {
  let st = proStates.get(groupId)
  if (!st) {
    const now = Date.now()
    st = { lastHumanTs: now, lastBotTs: 0, nextDueTs: now + cfg.proactive.minGapMs, day: dayKey(), count: 0, lastObserverTs: 0, lastObserverMsgTs: 0, observeHour: '', observeCount: 0 }
    proStates.set(groupId, st)
  }
  if (st.day !== dayKey()) { st.day = dayKey(); st.count = 0 }
  return st
}

function noteHuman(groupId: number): void {
  const st = proState(groupId, getConfig())
  st.lastHumanTs = Date.now()
}

function noteBotSpoke(groupId: number): void {
  const cfg = getConfig()
  const st = proState(groupId, cfg)
  st.lastBotTs = Date.now()
  const gap = cfg.proactive.minGapMs + Math.random() * Math.max(0, cfg.proactive.maxGapMs - cfg.proactive.minGapMs)
  st.nextDueTs = Date.now() + gap
}

const PROACTIVE_RULES = [
  '【主动发言】群里已经很久没人说话了，没人叫你。你可以选择自己开个话题，也可以继续沉默。',
  '- 想说就说一句：接着刚才在聊的话题补一句、问个具体的小问题、或者分享一个跟最近聊的东西有关的小发现。',
  '- 不要汇报工作、不要问\"需要我做什么\"、不要总结、不要问候式空话（\"大家最近怎么样\"这种）。',
  '- 最多一个气泡，20-40 字，像群友随口一嘴。',
  '- 没话接就 qq_stay_silent，沉默完全没问题，硬开话题比不说话更出戏。',
].join('\n')

const OBSERVER_RULES = [
  '【群消息流】下面是群里别人正在聊的内容，没人在叫你。你可以选择接一句，也可以直接路过。',
  '- 想接就接在别人的话上：回应具体那句话、补一个细节、或者问一个真的好奇的小问题。',
  '- 只在真有话可说时开口。没兴趣、插不上、或者插进去会打断别人，就 qq_stay_silent。',
  '- 最多一个气泡，20-40 字，像群友随口一嘴。不要总结聊天、不要汇报、不要问候式空话。',
  '- 不要重复别人刚说过的内容，也不要连着追问同一个话题。',
].join('\n')

/** Ops hook: write a group id into SELFTEST_PROACTIVE_TRIGGER to exercise the
 * proactive path immediately, bypassing the idle timer, without waiting 45 minutes. */
const SELFTEST_PROACTIVE_TRIGGER = 'C:\\tmp\\airi-qq-onebot\\selftest-proactive.txt'

/** Hands her the recent group stream when nobody called her, so she can decide to chip
 * in instead of only ever answering whoever talks to her (AIRI report #398). */
function observeTick(cfg: QqOnebotConfig): void {
  if (!cfg.observe?.enabled) return
  const now = Date.now()
  const hourKey = `${dayKey()}-${new Date(now).getHours()}`
  for (const groupId of cfg.whitelistGroups) {
    if (cfg.observeGroups.includes(groupId)) continue
    const convo = convos.get(`group:${groupId}`)
    if (!convo || convo.processing || convo.timer) continue
    const st = proState(groupId, cfg)
    if (st.observeHour !== hourKey) {
      st.observeHour = hourKey
      st.observeCount = 0
    }
    if (st.observeCount >= cfg.observe.perHourCap) continue
    if (now - st.lastObserverTs < cfg.observe.minGapMs) continue
    const fresh = convo.unread.filter(l => l.ts > st.lastObserverMsgTs)
    if (fresh.length < cfg.observe.minLines) continue
    if (!rateOk(cfg)) continue
    st.lastObserverTs = now
    st.observeCount++
    st.lastObserverMsgTs = fresh[fresh.length - 1].ts
    logExchange({ event: 'observe-start', convo: convo.key, fresh: fresh.length })
    // 旁听转述不是冲她来的：轮数照样算自动接话，第 1 轨照常判要不要插话。
    convo.wakeDirected = false
    convo.wakeTriggers = { observe: true }
    void processBatch(convo, false, true)
  }
}

const ENGINEER_PUSH_BUS = 'C:\\tmp\\engineer-comm\\bus.jsonl'
const ENGINEER_CURSOR = 'C:\\tmp\\airi-qq-onebot\\engineer-cursor.json'

/** Engineer messages the lead sent and AIRI has not acted on yet. */
function readEngineerUnread(): Array<{ id: number, category: string, message: string }> {
  try {
    if (!existsSync(ENGINEER_PUSH_BUS))
      return []
    const rows = readFileSync(ENGINEER_PUSH_BUS, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line) as { id?: number, category?: string, message?: string, from?: string, to?: string }
        }
        catch {
          return null
        }
      })
      .filter((row): row is { id?: number, category?: string, message?: string, from?: string, to?: string } => row !== null)
      .filter(row => row.from !== 'airi' && (row.to === 'airi' || row.to === undefined || row.to === ''))
    // First run has no cursor: start from 0 so the newest few pending messages are still
    // delivered once, instead of silently skipping whatever arrived before the cursor existed.
    const cursor = existsSync(ENGINEER_CURSOR)
      ? Number(readFileSync(ENGINEER_CURSOR, 'utf8').trim() || 0)
      : 0

    return rows
      .filter(row => Number(row.id ?? 0) > cursor && typeof row.message === 'string')
      .map(row => ({ id: Number(row.id ?? 0), category: String(row.category ?? 'info'), message: String(row.message) }))
      .slice(-3)
  }
  catch {
    return []
  }
}

function advanceEngineerCursor(id: number): void {
  try {
    writeFileSync(ENGINEER_CURSOR, String(id), 'utf8')
  }
  catch {}
}

function engineerBlockText(items: Array<{ id: number, category: string, message: string }>): string {
  const lines = items.map(item => `- (#${item.id} ${item.category}) ${item.message.replace(/\s+/g, ' ').slice(0, 500)}`)
  return [
    '【工程师（lead）刚发给你的事——直接照做，不要把清单念出来，也别问他"是什么意思"】',
    ...lines,
    '能自己办的现在就办；办完把结果用 qq_send_message 简短告诉主人；确实需要主人拍板的，问主人一句。',
  ].join('\n')
}

let pendingEngineerBlock = ''

const ENGINEER_PUSH_RULES = [
  '【工程师派活——不是闲聊】上面系统提示里的「工程师（lead）刚发给你的事」是 lead 给你的指令，优先级高于日常闲聊。',
  '请先用工具核实或执行（需要就调 farm_* / stardew_* / web_search 等），再用 qq_send_message 把结果一句话告诉主人。',
  '这条不要 stay_silent：除非主人明确在睡觉且事情确实不紧急，否则必须回一句。有工具报错就把错误原文发给主人，别自己反复重试。',
].join('\n')
async function proactiveTick(): Promise<void> {
  const cfg = getConfig()
  if (!identityOk) return
  // Messages from the lead skip the enable/quiet-hours gates: they are instructions, not chatter.
  try {
    const engineerUnread = readEngineerUnread()
    if (engineerUnread.length) {
      const ownerConvo = getConvo('private', String(cfg.ownerId))
      if (!ownerConvo.processing) {
        logExchange({ event: 'engineer-push', convo: ownerConvo.key, count: engineerUnread.length })
        pendingEngineerBlock = engineerBlockText(engineerUnread)
        advanceEngineerCursor(Math.max(...engineerUnread.map(item => item.id)))
        ownerConvo.wakeDirected = true
        ownerConvo.wakeTriggers = { engineer: true }
        void processBatch(ownerConvo, false, false, true)
        return
      }
    }
  }
  catch {}
  if (!cfg.enable) return
  if (inQuietHours(cfg)) return
  try {
    if (existsSync(SELFTEST_PROACTIVE_TRIGGER)) {
      const forced = Number(readFileSync(SELFTEST_PROACTIVE_TRIGGER, 'utf8').trim())
      writeFileSync(SELFTEST_PROACTIVE_TRIGGER, '', 'utf8')
      if (forced && !convos.get('group:' + forced)) getConvo('group', forced)
      const forcedConvo = forced ? convos.get('group:' + forced) : undefined
      if (forcedConvo && !forcedConvo.processing) {
        logExchange({ event: 'proactive-selftest', convo: forcedConvo.key })
        forcedConvo.wakeDirected = false
        forcedConvo.wakeTriggers = { proactive: true }
        void processBatch(forcedConvo, true)
        return
      }
    }
  }
  catch (error) { logExchange({ event: 'proactive-selftest-failed', error: String(error).slice(0, 140) }) }
  observeTick(cfg)
  if (!cfg.proactive?.enabled) return
  for (const groupId of cfg.whitelistGroups) {
    const convo = convos.get('group:' + groupId)
    if (!convo) continue
    if (convo.processing || convo.timer) continue
    const st = proState(groupId, cfg)
    const now = Date.now()
    if (now < st.nextDueTs) continue
    if (st.count >= cfg.proactive.perDayCap) { st.nextDueTs = now + 60 * 60 * 1000; continue }
    if (now - st.lastHumanTs < cfg.proactive.minIdleMs) { st.nextDueTs = now + 5 * 60 * 1000; continue }
    if (!rateOk(cfg)) { st.nextDueTs = now + 10 * 60 * 1000; continue }
    st.count++
    noteBotSpoke(groupId)
    logExchange({ event: 'proactive-start', convo: convo.key, count: st.count, idleMin: Math.round((now - st.lastHumanTs) / 60000) })
    convo.wakeDirected = false
    convo.wakeTriggers = { proactive: true }
    void processBatch(convo, true)
  }
}

function inQuietHours(cfg: QqOnebotConfig): boolean {
  if (!cfg.quietHours) return false
  const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + (m || 0) }
  const now = new Date()
  const cur = now.getHours() * 60 + now.getMinutes()
  const start = toMin(cfg.quietHours.start)
  const end = toMin(cfg.quietHours.end)
  return start <= end ? (cur >= start && cur < end) : (cur >= start || cur < end)
}

function splitBubbles(text: string, max = 280): string[] {
  const t = text.trim()
  if (t.length <= max) return [t]
  const parts: string[] = []
  let rest = t
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max)
    if (cut < max * 0.4) cut = Math.max(rest.lastIndexOf('。', max), rest.lastIndexOf('？', max), rest.lastIndexOf('！', max), rest.lastIndexOf('\n', max))
    if (cut < max * 0.4) cut = max
    parts.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1).trim()
  }
  if (rest) parts.push(rest)
  return parts.filter(Boolean)
}

async function sendText(convo: Convo, cfg: QqOnebotConfig, text: string, replyToMessageId?: string, atUserId?: string): Promise<number[]> {
  // Dry-run: record the bubbles for the reply self-test, never touch OneBot.
  if (dryRunSink) {
    const bubbles = splitBubbles(text)
    for (const bubble of bubbles) {
      dryRunSink.push(bubble)
      rememberSelfLine(convo, cfg, bubble)
    }
    return bubbles.map((_, i) => 900000 + i)
  }
  const ids: number[] = []
  for (const bubble of splitBubbles(text)) {
    if (!identityOk) throw new Error('identity not verified —refusing to send')
    if (!rateOk(cfg)) { logExchange({ event: 'rate-limited', convo: convo.key, dropped: bubble.slice(0, 80) }); break }
    const action = convo.type === 'group' ? 'send_group_msg' : 'send_private_msg'
    const rid = String(replyToMessageId ?? '').trim()
    const segments: any[] = []
    if (/^-?[1-9]\d*$/.test(rid)) segments.push({ type: 'reply', data: { id: rid } })
    // A real OneBot at-segment makes QQ actually ping the person; plain "@昵称" text does not.
    const at = String(atUserId ?? '').trim()
    if (convo.type === 'group' && /^[1-9]\d{4,11}$/.test(at)) segments.push({ type: 'at', data: { qq: at } })
    segments.push({ type: 'text', data: { text: bubble } })
    const body = convo.type === 'group' ? { group_id: convo.id, message: segments } : { user_id: convo.id, message: segments }
    const data = await obApi(cfg, action, body)
    sendTimestamps.push(Date.now())
    const mid = Number(data?.message_id ?? 0)
    ids.push(mid)
    logExchange({ event: 'send', convo: convo.key, action, messageId: data?.message_id, preview: bubble.slice(0, 120) })
    // #1/#3：她自己发出去的话必须进历史（QQ 栏右侧/引用反查）和上下文（记得自己说过什么）。
    rememberSelfLine(convo, cfg, bubble, { messageId: mid || undefined })
    await new Promise(r => setTimeout(r, 600))
  }
  return ids
}

// ---------------------------------------------------------------------------
// 跨端联动：QQ 侧说话时，桌面本体的喇叭也同时出声；她还可以主动喊桌面端——
// 桌面没有开放的「注入聊天」通道，所以这里用 Electron 通知 + 本地播放 TTS 实现。
// ---------------------------------------------------------------------------
const DESKTOP_AUDIO_DIR = 'C:\\tmp\\airi-qq-context\\desktop-audio'

function playWavOnDesktop(buf: Buffer, tag: string): Promise<number | null> {
  return new Promise((resolve) => {
    if (!buf.length) return resolve(null)
    const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6)
    try {
      mkdirSync(DESKTOP_AUDIO_DIR, { recursive: true })
      const file = join(DESKTOP_AUDIO_DIR, tag + '-' + stamp + '.wav')
      writeFileSync(file, buf)
      const script = '(New-Object Media.SoundPlayer \'' + file + '\').PlaySync(); Remove-Item -LiteralPath \'' + file + '\' -Force -ErrorAction SilentlyContinue'
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { timeout: 120000, windowsHide: true }, (error) => {
        if (error) logExchange({ event: 'desktop-voice-play-failed', tag, error: String(error).slice(0, 120) })
      })
      logExchange({ event: 'desktop-voice-play', tag, bytes: buf.length })
      resolve(buf.length)
    }
    catch (error) {
      logExchange({ event: 'desktop-voice-play-failed', tag, error: String(error).slice(0, 120) })
      resolve(null)
    }
  })
}

/** Speak a line through the desktop speakers (and pop a desktop notification). */
async function desktopNotify(cfg: QqOnebotConfig, text: string, speak: boolean): Promise<{ spoken: boolean, notified: boolean, bytes: number }> {
  const line = String(text ?? '').trim().slice(0, 300)
  if (!line) throw new Error('desktop_notify needs text')
  let notified = false
  try {
    if (Notification.isSupported()) {
      new Notification({ title: '大肥鱼（来自 QQ）', body: line, silent: true }).show()
      notified = true
    }
  }
  catch (error) { logExchange({ event: 'desktop-notify-failed', error: String(error).slice(0, 120) }) }
  let bytes = 0
  if (speak) {
    try {
      const res = await fetch(`${TTS_URL}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: line, voice: TTS_VOICE }),
        signal: AbortSignal.timeout(60000),
      })
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer())
        const played = await playWavOnDesktop(buf, 'notify')
        bytes = played ?? 0
      }
    }
    catch (error) { logExchange({ event: 'desktop-notify-tts-failed', error: String(error).slice(0, 120) }) }
  }
  logExchange({ event: 'desktop-notify', chars: line.length, speak, notified, bytes, preview: line.slice(0, 80) })
  return { spoken: bytes > 0, notified, bytes }
}

// Synthesize speech with the local TTS server and send it as a QQ voice message (record segment).
// SnowLuma auto-transcodes wav/mp3 -> NT SILK, so we hand it the raw synthesized bytes via base64://.
async function sendVoice(convo: Convo, cfg: QqOnebotConfig, text: string): Promise<number | null> {
  const spoken = text.trim().slice(0, 200)
  if (!spoken) return null
  if (!identityOk) throw new Error('identity not verified —refusing to send voice')
  if (!rateOk(cfg)) { logExchange({ event: 'rate-limited', convo: convo.key, dropped: `voice:${spoken.slice(0, 60)}` }); return null }
  const t0 = Date.now()
  const res = await fetch(`${TTS_URL}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: spoken, voice: TTS_VOICE }),
    signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 1000) throw new Error(`TTS returned too few bytes (${buf.length})`)
  const backend = res.headers.get('x-tts-backend') ?? ''
  const action = convo.type === 'group' ? 'send_group_msg' : 'send_private_msg'
  const record = { type: 'record', data: { file: `base64://${buf.toString('base64')}` } }
  const body = convo.type === 'group' ? { group_id: convo.id, message: [record] } : { user_id: convo.id, message: [record] }
  const data = await obApi(cfg, action, body)
  sendTimestamps.push(Date.now())
  // One voice line, both ends: what she says on QQ is heard on the desktop too.
  if (cfg.desktopVoiceSync) void playWavOnDesktop(buf, 'qq-voice-mirror')
  const messageId = Number(data?.message_id ?? 0)
  logExchange({ event: 'send-voice', convo: convo.key, action, messageId, bytes: buf.length, backend, ttsMs: Date.now() - t0, preview: spoken.slice(0, 120) })
  rememberSelfLine(convo, cfg, '[语音] ' + spoken, { messageId: messageId || undefined })
  return messageId
}

// ---------------------------------------------------------------------------
// QQ 收藏表情 —— 她自己的表情库（68 张里 16 张带备注，其余靠看图慢慢学会）。
// 发送方式与退役桥接一致：下载表情 -> image -> base64://（SnowLuma 负责转码）。
// ---------------------------------------------------------------------------
interface StickerEntry { id: string, md5: string, url: string, desc: string, uses: number, at: number }

const STICKER_FILE = 'C:\\tmp\\airi-qq-context\\stickers.json'
let stickerEntries: StickerEntry[] = []
let stickerFetchedAt = 0
let stickerLearning = false

function loadStickerStore(): StickerEntry[] {
  try {
    const raw = JSON.parse(readFileSync(STICKER_FILE, 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.filter((e: any) => e && e.id && e.url).map((e: any) => ({
      id: String(e.id), md5: String(e.md5 ?? ''), url: String(e.url ?? ''),
      desc: String(e.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
      uses: Number(e.uses) || 0, at: Number(e.at) || 0,
    }))
  }
  catch { return [] }
}

function saveStickerStore(list: StickerEntry[]) {
  try { mkdirSync('C:\\tmp\\airi-qq-context', { recursive: true }); writeFileSync(STICKER_FILE, JSON.stringify(list, null, 1), 'utf8') }
  catch (error) { log('sticker store save failed:', String(error)) }
}

/** Pull the account's custom faces, merged with what she already learned about them. */
async function refreshStickers(cfg: QqOnebotConfig, force = false): Promise<StickerEntry[]> {
  if (!force && stickerEntries.length && Date.now() - stickerFetchedAt < 30 * 60 * 1000) return stickerEntries
  try {
    const rows = await obApi(cfg, 'fetch_custom_face_detail', { count: 500 })
    const list = Array.isArray(rows) ? rows : []
    const prev = new Map(loadStickerStore().map(e => [e.id, e]))
    stickerEntries = list.map((r: any) => {
      const id = String(r.emoji_id ?? r.resId ?? '')
      const old = prev.get(id)
      return {
        id, md5: String(r.md5 ?? ''), url: String(r.url ?? ''),
        desc: String(r.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || old?.desc || '',
        uses: old?.uses ?? 0, at: old?.at ?? 0,
      }
    }).filter(e => e.id && e.url)
    // Descriptions learned by the out-of-process learner (C:\\tmp\\sticker-learn-bg.mjs)
    // are merged here: Electron's own ffmpeg spawn is unreliable for big animated GIFs,
    // so plain node + ffmpeg does the decoding and just hands us the finished text.
    try {
      const extra: Record<string, string> = JSON.parse(readFileSync('C:\\tmp\\airi-qq-context\\sticker-desc-extra.json', 'utf8'))
      for (const e of stickerEntries) if (!e.desc && extra[e.id]) e.desc = String(extra[e.id]).slice(0, 60)
    }
    catch { /* extra file is optional */ }
    stickerFetchedAt = Date.now()
    saveStickerStore(stickerEntries)
    logExchange({ event: 'sticker-sync', total: stickerEntries.length, described: stickerEntries.filter(e => e.desc).length })
  }
  catch (error) { logExchange({ event: 'sticker-sync-failed', error: String(error).slice(0, 150) }) }
  return stickerEntries
}

const STICKER_SKIP_FILE = 'C:\\tmp\\airi-qq-context\\sticker-skip.json'
let stickerSkips: Record<string, string> = {}
try { stickerSkips = JSON.parse(readFileSync(STICKER_SKIP_FILE, 'utf8')) } catch { stickerSkips = {} }

function noteStickerSkip(id: string, reason: string) {
  if (!id) return
  stickerSkips[id] = reason
  try { mkdirSync('C:\\tmp\\airi-qq-context', { recursive: true }); writeFileSync(STICKER_SKIP_FILE, JSON.stringify(stickerSkips), 'utf8') } catch { /* ignore */ }
}

const STICKER_VISION_PROMPT = '这是一张 QQ 聊天表情包。只输出一行中文，说明它画的是什么、表达什么情绪/用法（例如「猫揣手手，围观看戏」「鲸鱼娘趴地摇尾巴，撒娇」）。不超过 24 个字，不要标点以外的解释，不要英文。'

/** Learn one unlabelled sticker per call, so the library becomes usable over time. */
async function learnOneSticker(cfg: QqOnebotConfig): Promise<void> {
  if (stickerLearning) return
  const list = await refreshStickers(cfg)
  // Try a few candidates per tick: some faces are animated/large GIFs that the
  // local image pipeline cannot normalize, and a single bad head-of-queue entry
  // must not block the whole library from being learned forever.
  const candidates = list.filter(e => !e.desc && !stickerSkips[e.id]).slice(0, 5)
  if (!candidates.length) return
  stickerLearning = true
  try {
    for (const target of candidates) {
      try {
        const buf = await resolveImageBytes({ type: 'image', data: { url: target.url } }, cfg)
        if (!buf) { { noteStickerSkip(target.id, 'download'); logExchange({ event: 'sticker-learn-skip', id: target.id.slice(-8), reason: 'download' }) }; continue }
        const prepared = await prepareImageForModelAsync(buf, cfg.vision)
        if (!prepared) { { noteStickerSkip(target.id, 'normalize'); logExchange({ event: 'sticker-learn-skip', id: target.id.slice(-8), reason: 'normalize', bytes: buf.length }) }; continue }
        const out = await callVisionModel(cfg.vision, prepared.b64, prepared.mime, STICKER_VISION_PROMPT)
        if (!out) { { noteStickerSkip(target.id, 'vision'); logExchange({ event: 'sticker-learn-skip', id: target.id.slice(-8), reason: 'vision' }) }; continue }
        const desc = String(out.text).replace(/^["'「」]+|["'「」]+$/g, '').replace(/[。!！]$/, '').slice(0, 40)
        if (!desc) { { noteStickerSkip(target.id, 'empty'); logExchange({ event: 'sticker-learn-skip', id: target.id.slice(-8), reason: 'empty' }) }; continue }
        if (!/[\u4e00-\u9fff]/.test(desc) || (desc.match(/[A-Za-z]/g) || []).length > desc.length / 2) {
          noteStickerSkip(target.id, 'not-chinese')
          logExchange({ event: 'sticker-learn-skip', id: target.id.slice(-8), reason: 'not-chinese', text: desc.slice(0, 40) })
          continue
        }
        target.desc = desc
        saveStickerStore(stickerEntries)
        logExchange({ event: 'sticker-learned', id: target.id.slice(-8), desc })
        try {
          const p = 'C:\\tmp\\airi-qq-context\\sticker-desc-extra.json'
          const cur: Record<string, string> = JSON.parse(readFileSync(p, 'utf8'))
          cur[target.id] = desc
          writeFileSync(p, JSON.stringify(cur), 'utf8')
        }
        catch { /* best effort */ }
        return
      }
      catch (error) { { noteStickerSkip(target.id, 'error'); logExchange({ event: 'sticker-learn-skip', id: target.id.slice(-8), reason: String(error).slice(0, 80) }) } }
    }
  }
  finally { stickerLearning = false }
}

/** Save an image from a chat message (or a url/path) into the account's QQ
 * favourites, then write a Chinese remark so it shows up in her own sticker list.
 * SnowLuma does the actual upload through add_custom_face / modify_custom_face. */
async function collectSticker(cfg: QqOnebotConfig, opts: { messageId?: string | number, url?: string, path?: string, remark?: string }): Promise<Record<string, unknown>> {
  try {
    let buf: Buffer | null = null
    if (opts.messageId) {
      const data = await obApi(cfg, 'get_msg', { message_id: opts.messageId })
      const segs = Array.isArray(data?.message) ? data.message : []
      const seg = segs.find((s: any) => s?.type === 'image')
      if (seg) buf = await resolveImageBytes(seg, cfg)
    }
    if (!buf && opts.url) buf = await resolveImageBytes({ type: 'image', data: { url: opts.url } }, cfg)
    if (!buf && opts.path) buf = await resolveImageBytes({ type: 'image', data: { path: opts.path, file: opts.path } }, cfg)
    if (!buf) return { ok: false, error: '没拿到图片内容：messageId/url/path 都没解析出图' }

    const head = buf.subarray(0, 12)
    const hex = head.toString('hex')
    const ext = hex.startsWith('89504e47') ? '.png' : hex.startsWith('47494638') ? '.gif' : hex.startsWith('52494646') ? '.webp' : '.jpg'
    const dir = 'C:\\tmp\\airi-qq-context\\collected'
    mkdirSync(dir, { recursive: true })
    const hash = createHash('sha256').update(buf).digest('hex').slice(0, 16)
    const file = join(dir, hash + ext)
    writeFileSync(file, buf)

    // SnowLuma runs in a separate process and resolves file:// on its own host.
    // Upload the bytes inline so collection works regardless of its filesystem namespace.
    const fileUri = 'base64://' + buf.toString('base64')
    const res = await obApi(cfg, 'add_custom_face', { file: fileUri })
    const emojiId = String((res && (res.emoji_id ?? res.resId)) ?? '')
    if (!emojiId) return { ok: false, error: 'SnowLuma 没返回 emoji_id：' + JSON.stringify(res ?? null).slice(0, 120) }
    const remark = String(opts.remark ?? '').replace(/\s+/g, ' ').trim().slice(0, 24)
    if (remark) {
      try { await obApi(cfg, 'modify_custom_face', { emoji_id: emojiId, desc: remark }) }
      catch (e) { log('sticker remark failed:', String(e)) }
    }
    await refreshStickers(cfg, true)
    logExchange({ event: 'sticker-collected', emojiId, bytes: buf.length, remark })
    return { ok: true, emoji_id: emojiId, bytes: buf.length, remark, total: stickerEntries.length }
  }
  catch (error) {
    logExchange({ event: 'sticker-collect-failed', error: String(error).slice(0, 160) })
    return { ok: false, error: String(error).slice(0, 160) }
  }
}

function pickSticker(list: StickerEntry[], hint: string): StickerEntry | null {
  const pool = list.filter(e => e.url)
  if (!pool.length) return null
  const h = String(hint ?? '').trim().toLowerCase()
  if (h) {
    const exact = pool.filter(e => e.desc && (e.desc.includes(h) || h.includes(e.desc)))
    if (exact.length) return exact[Math.floor(Math.random() * exact.length)]
    const loose = pool.filter(e => e.desc && h.split(/[\s,，、]+/).some(t => t.length >= 2 && e.desc.includes(t)))
    if (loose.length) return loose[Math.floor(Math.random() * loose.length)]
    const byId = pool.find(e => e.id.toLowerCase().includes(h) || e.md5.toLowerCase().startsWith(h))
    if (byId) return byId
  }
  const labelled = pool.filter(e => e.desc)
  const from = labelled.length ? labelled : pool
  return from[Math.floor(Math.random() * from.length)]
}

/** Send one sticker: download its image, hand SnowLuma an image segment (never a URL). */
const ZHIPU_IMAGES_URL = 'https://open.bigmodel.cn/api/paas/v4/images/generations'
const ZHIPU_DRAW_KEY = process.env.AIRI_QQ_VISION_KEY ?? '8e9c686d0fc64abd9ebb109aadcae0a5.6mDT2FCGSwpoy2kf'

/** Draw a picture with Zhipu CogView (free tier) and send it as an image bubble. */
async function drawAndSend(convo: Convo, cfg: QqOnebotConfig, prompt: string, size?: string): Promise<boolean> {
  try {
    const res = await fetch(ZHIPU_IMAGES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ZHIPU_DRAW_KEY },
      body: JSON.stringify({ model: 'cogview-3-flash', prompt, size: size || '1024x1024' }),
      signal: AbortSignal.timeout(90000),
    })
    const j: any = await res.json()
    if (!res.ok) {
      logExchange({ event: 'draw-failed', status: res.status, error: JSON.stringify(j).slice(0, 200) })
      return false
    }
    const url = j?.data?.[0]?.url
    if (!url) {
      logExchange({ event: 'draw-failed', error: 'no url' })
      return false
    }
    const ok = await sendImage(convo, cfg, { url }, undefined)
    logExchange({ event: 'draw-done', convo: convo.key, chars: prompt.length, size: size || '1024x1024', ok })
    return ok
  }
  catch (error) {
    logExchange({ event: 'draw-failed', error: String(error).slice(0, 140) })
    return false
  }
}

/** Send a picture (local file or http url) as a single image bubble. */
async function sendImage(convo: Convo, cfg: QqOnebotConfig, src: { path?: string, url?: string }, replyToMessageId?: any): Promise<boolean> {
  try {
    let buf: Buffer | null = null
    const url = String(src.url ?? '').trim()
    const p = String(src.path ?? '').trim()
    if (url && /^https?:\/\//.test(url)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) })
      if (!r.ok) return false
      buf = Buffer.from(await r.arrayBuffer())
    }
    else if (p && existsSync(p)) {
      buf = readFileSync(p)
    }
    if (!buf || buf.length < 100) return false
    const b64 = buf.toString('base64')
    const msg: any[] = []
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim()) msg.push({ type: 'reply', data: { id: String(replyToMessageId).trim() } })
    msg.push({ type: 'image', data: { file: 'base64://' + b64 } })
    const action = convo.type === 'group' ? 'send_group_msg' : 'send_private_msg'
    const body = convo.type === 'group' ? { group_id: convo.id, message: msg } : { user_id: convo.id, message: msg }
    const data = await obApi(cfg, action, body)
    logExchange({ event: 'send-image', convo: convo.key, bytes: buf.length, messageId: data?.message_id })
    rememberSelfLine(convo, cfg, '[图片]', { messageId: Number(data?.message_id) || undefined })
    return Boolean(data?.message_id)
  }
  catch (error) {
    logExchange({ event: 'send-image-failed', convo: convo.key, error: String(error).slice(0, 140) })
    return false
  }
}

async function sendSticker(convo: Convo, cfg: QqOnebotConfig, hint: string, replyToMessageId?: string | number): Promise<{ id: string, desc: string } | null> {
  const list = await refreshStickers(cfg)
  const entry = pickSticker(list, hint)
  if (!entry) return null
  const buf = await resolveImageBytes({ type: 'image', data: { url: entry.url } }, cfg)
  if (!buf || buf.length < 200) throw new Error('sticker image download failed')
  if (buf.length > 6 * 1024 * 1024) throw new Error(`sticker too large (${buf.length})`)
  const segs: any[] = []
  const rid = String(replyToMessageId ?? '').trim()
  if (/^-?[1-9]\d*$/.test(rid)) segs.push({ type: 'reply', data: { id: rid } })
  segs.push({ type: 'image', data: { file: `base64://${buf.toString('base64')}` } })
  const action = convo.type === 'group' ? 'send_group_msg' : 'send_private_msg'
  const body = convo.type === 'group' ? { group_id: convo.id, message: segs } : { user_id: convo.id, message: segs }
  const data = await obApi(cfg, action, body)
  sendTimestamps.push(Date.now())
  entry.uses += 1
  entry.at = Date.now()
  saveStickerStore(stickerEntries)
  logExchange({ event: 'send-sticker', convo: convo.key, action, messageId: data?.message_id, id: entry.id.slice(-10), desc: entry.desc, bytes: buf.length, hint })
  rememberSelfLine(convo, cfg, '[表情] ' + (entry.desc || entry.id.slice(-8)), { messageId: Number(data?.message_id) || undefined })
  return { id: entry.id, desc: entry.desc }
}

/** Compact catalog for the system prompt: only what she can actually distinguish. */
function stickerPromptBlock(): string {
  const labelled = stickerEntries.filter(e => e.desc).slice(0, 40)
  const total = stickerEntries.length
  if (!total) return ''
  const lines = labelled.map(e => `- ${e.desc}（id ${e.id.slice(-8)}）`).join('\n')
  return `【你的收藏表情包】共 ${total} 张，已认识 ${labelled.length} 张${lines ? `：\n${lines}` : ''}\n想发就直接调 qq_send_sticker，用 hint 描述你要的表情（比如 hint="猫揣手手"）；没有合适的就不发。\n看到别人发的图特别喜欢、想留着以后用，就调 qq_collect_sticker（传那条消息的 messageId + 一句备注）。表情单独成一条气泡，不能和文字同一条。`
}

// ---------------------------------------------------------------------------
// 引用回复 —— 别人「回复」某条消息（常见的是回复她自己刚说的话）时，把她需要的原文
// 解析成「谁 + 说了什么」。优先查本地历史（连她自己 native 发的消息都在里面），
// 查不到再退回 OneBot get_msg；引用她自己时明确标注「这是你自己说的话」。
// ---------------------------------------------------------------------------
interface QuotedRef { messageId: string, sender: string, self: boolean, text: string, source: 'history' | 'get_msg' }

function messageTextOf(d: any): string {
  const quoted = Array.isArray(d?.message)
    ? d.message.map((s: any) => {
      if (s.type === 'text') return s.data?.text ?? ''
      if (s.type === 'image') return '[图片]'
      if (s.type === 'record') return '[语音]'
      if (s.type === 'face') return '[表情]'
      if (s.type === 'at') return '@' + String(s.data?.qq ?? '')
      return ''
    }).join('')
    : String(d?.raw_message ?? '')
  return quoted.replace(/\[CQ:[^\]]+\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240)
}

async function resolveQuotedRef(ev: any, cfg: QqOnebotConfig): Promise<QuotedRef | null> {
  const rep = Array.isArray(ev.message) ? ev.message.find((s: any) => s.type === 'reply') : null
  const id = String(rep?.data?.id ?? '').trim()
  if (!/^-?[1-9]\d*$/.test(id)) return null
  // 1) 本地历史反查：不依赖服务端消息是否还在，也能认出她自己 native 发的那条。
  const local = findHistoryByMessageId(Number(id))
  if (local) {
    const fromSelf = Number(local.userId) === cfg.selfId || local.nick === SELF_NICK
    const text = String(local.text || '').replace(/\s+/g, ' ').trim().slice(0, 240)
    if (text) return { messageId: id, sender: fromSelf ? '你自己' : local.nick, self: fromSelf, text, source: 'history' }
  }
  // 2) 退回 OneBot get_msg（旧消息本地没来得及存时）。
  try {
    const d = await obApi(cfg, 'get_msg', { message_id: Number(id) })
    const fromSelf = Number(d?.sender?.user_id) === cfg.selfId
    const sender = fromSelf ? '你自己' : (d?.sender?.card || d?.sender?.nickname || (d?.sender?.user_id ? String(d.sender.user_id) : '某人'))
    const quoted = messageTextOf(d)
    if (!quoted) return null
    return { messageId: id, sender, self: fromSelf, text: quoted, source: 'get_msg' }
  }
  catch (error) {
    logExchange({ event: 'quote-fetch-failed', id, error: String(error).slice(0, 120) })
    return null
  }
}

/** 注入给她的一行引用上下文：谁、原文；引用她自己的时候更要把「这是你的话」写死。 */
function quotePrefixOf(ref: QuotedRef): string {
  return ref.self
    ? `[引用 你自己刚发的消息：${ref.text}]（这是你自己说的话，必须承认、接着聊）`
    : `[引用 ${ref.sender}：${ref.text}]`
}

// ---------------------------------------------------------------------------
// 事实校验 —— 「我已经加群 / 我在 X 群发过言 / 看得到那个群」这类陈述，发出去之前
// 先用真实数据对账：get_group_list 的真实群列表（refreshGroupNames 缓存在
// group-names.json）+ 本地历史/交换日志里她自己的发言记录。对不上就把那句话说成
// 诚实的版本，并写 fact-check-blocked 日志（不许为了显得贴心而编）。
// ---------------------------------------------------------------------------
interface GroupFacts { ids: Set<number>, names: Map<number, string> }

function loadGroupFacts(cfg: QqOnebotConfig): GroupFacts {
  const facts: GroupFacts = { ids: new Set(), names: new Map() }
  try {
    const raw = JSON.parse(readFileSync(GROUP_NAMES_PATH, 'utf8')) as Record<string, { name?: string }>
    for (const [gid, info] of Object.entries(raw)) {
      const id = Number(gid)
      if (!id) continue
      facts.ids.add(id)
      facts.names.set(id, String(info?.name ?? ''))
    }
  }
  catch { /* 缓存还没写出来就只看白名单 */ }
  for (const rawId of cfg.whitelistGroups) {
    const id = Number(rawId)
    if (!id) continue
    facts.ids.add(id)
    if (!facts.names.has(id)) facts.names.set(id, '')
  }
  return facts
}

function mentionedGroupIds(text: string, convo: Convo, facts: GroupFacts): number[] {
  const out: number[] = []
  for (const s of text.match(/\d{6,12}/g) ?? []) {
    const id = Number(s)
    if (id) out.push(id)
  }
  for (const [id, name] of facts.names) {
    if (name && name.length >= 2 && text.includes(name) && !out.includes(id)) out.push(id)
  }
  if (convo.type === 'group' && !out.includes(convo.id)) out.push(convo.id)
  return [...new Set(out)].slice(0, 4)
}

interface FactCheckResult { text: string, blocked: boolean, violations: any[] }

/** 逐句检查：只替换真正对不上的那一句，别把整条回复都毁掉。 */
async function verifyOutgoingClaims(text: string, convo: Convo, cfg: QqOnebotConfig): Promise<FactCheckResult> {
  const facts = loadGroupFacts(cfg)
  const ids = mentionedGroupIds(text, convo, facts)
  const labelOf = (id: number) => facts.names.get(id) ? `群「${facts.names.get(id)}」(${id})` : `群 ${id}`
  const claimSpeak = /我[^。！？!?\n]{0,60}(发过言|发过消息|说过话|发言|发消息|说上话)/.test(text) || /我在[^。！？!?\n]{0,15}(里面|里头|群里)[^。！？!?\n]{0,12}(说话|发言|聊天)/.test(text)
  const claimJoin = /(我|帮我)[^。！？!?\n]{0,20}(加入|加进|进群|加群|拉进)/.test(text) || /我[^。！？!?\n]{0,10}(已经|刚|才)[^。！？!?\n]{0,10}(进|加)[^。！？!?\n]{0,10}群/.test(text)
  const claimRead = /(我|能|可以)[^。！？!?\n]{0,30}(看得到|看到|看得见|看得着|读过|能看)[^。！？!?\n]{0,20}(群|消息)/.test(text)
  if (!claimSpeak && !claimJoin && !claimRead) return { text, blocked: false, violations: [] }
  // 私聊里没点名具体群（“我早就加进去了/我在里面发过言”）——她根本没有加群能力，
  // 这类话同样不能放出去，用通用更正盖掉。
  if (!ids.length) {
    if (convo.type !== 'private') return { text, blocked: false, violations: [] }
    const generic = claimJoin
      ? '（更正）我没有加群的能力，也进不了你没拉我进的群。'
      : '（更正）这个我没法确认——我看不到没被拉进去的群，也不能替你编。'
    const violations = [{ kind: claimJoin ? 'joined-unscoped' : 'unscoped' }]
    logExchange({ event: 'fact-check-blocked', convo: convo.key, original: text.slice(0, 300), fixed: generic, violations })
    return { text: generic, blocked: true, violations }
  }
  const violations: any[] = []
  const sentences = text.split(/(?<=[。！？!?\n])/)
  const out = sentences.map((sentence) => {
    let replacement = ''
    for (const gid of ids) {
      if (!replacement && claimJoin && !facts.ids.has(gid)) {
        replacement = `（更正）我没有加群的能力，也没在${labelOf(gid)}里。`
        violations.push({ kind: 'joined', gid, inGroups: false })
      }
      else if (!replacement && claimRead && !cfg.whitelistGroups.includes(gid)) {
        replacement = `（更正）我看不到${labelOf(gid)}的消息——它不在我能接话的群里。`
        violations.push({ kind: 'read', gid, inWhitelist: false })
      }
      else if (!replacement && claimSpeak) {
        const spoke = spokeCount(`group:${gid}`, cfg.selfId)
        if (!spoke) {
          replacement = `（更正）我没在${labelOf(gid)}发过言，也看不到里面的消息，不能瞎说。`
          violations.push({ kind: 'spoke', gid, selfLines: 0, inWhitelist: cfg.whitelistGroups.includes(gid) })
        }
      }
    }
    return replacement || sentence
  }).join('')
  if (!violations.length) return { text, blocked: false, violations: [] }
  logExchange({ event: 'fact-check-blocked', convo: convo.key, original: text.slice(0, 300), fixed: out.slice(0, 300), violations })
  return { text: out, blocked: true, violations }
}

// ---------------------------------------------------------------------------
// 画面记忆 —— 她看过的图按内容哈希存着，可以主动回想「之前那张…」。
// ---------------------------------------------------------------------------
function recallImage(cfg: QqOnebotConfig, hint: string, limit = 3): string[] {
  const cache = loadVisionCache(cfg.vision.cachePath)
  const h = String(hint ?? '').trim()
  const rows = Object.entries(cache).map(([hash, v]) => ({ hash, ...v }))
  const hits = h
    ? rows.filter(r => String(r.desc ?? '').includes(h) || h.split(/[\s,，、]+/).some(t => t.length >= 2 && String(r.desc ?? '').includes(t)))
    : rows
  return hits
    .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
    .slice(0, limit)
    .map(r => {
      const when = r.ts ? new Date(r.ts).toLocaleString('zh-CN', { hour12: false }) : '之前'
      return `${when} 看过的图：{r.desc}`
    })
}

// Transcribe an incoming QQ voice (record) segment so AIRI can understand spoken messages.
// Resolves the audio via SnowLuma get_record (mp3), then posts raw bytes to the local STT server.
// Returns null on any failure so the caller gracefully falls back to the "[语音]" placeholder.
async function transcribeRecord(seg: any, cfg: QqOnebotConfig): Promise<string | null> {
  try {
    const fileRef = String(seg?.data?.file ?? seg?.data?.url ?? '')
    if (!fileRef) return null
    let audioRef = fileRef
    try {
      const rec = await obApi(cfg, 'get_record', { file: fileRef, out_format: 'mp3' })
      if (rec?.file) audioRef = String(rec.file)
    }
    catch { /* keep the original ref */ }
    let buf: Buffer | null = null
    if (audioRef.startsWith('base64://')) buf = Buffer.from(audioRef.slice('base64://'.length), 'base64')
    else if (/^https?:\/\//.test(audioRef)) { const r = await fetch(audioRef, { signal: AbortSignal.timeout(15000) }); if (r.ok) buf = Buffer.from(await r.arrayBuffer()) }
    else if (audioRef && existsSync(audioRef)) buf = readFileSync(audioRef)
    if (!buf || buf.length < 500) return null
    const r = await fetch(`${STT_URL}/v1/audio/transcriptions?filename=voice.mp3&language=zh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buf,
      signal: AbortSignal.timeout(30000),
    })
    if (!r.ok) return null
    const j: any = await r.json()
    const txt = String(j?.text ?? '').trim()
    if (txt) logExchange({ event: 'voice-transcribed', bytes: buf.length, text: txt.slice(0, 120) })
    return txt || null
  }
  catch (error) { logExchange({ event: 'voice-transcribe-failed', error: String(error).slice(0, 120) }); return null }
}

// ---------------------------------------------------------------------------
// Incoming images: resolve -> normalize -> describe (vision model) -> cache by hash
//
// Why: she only ever saw a "[图片]" placeholder, so a group full of pictures was
// invisible to her. The old qq-bridge did this in its own pipeline; the native
// client has to do it itself. Repeat images are served from image-memory.json so
// we never pay the vision model twice for the same bytes (owner's image-memory ask).
// ---------------------------------------------------------------------------
interface VisionEntry { desc: string, ts: number, w?: number, h?: number, mime?: string, model?: string }

let visionCache: { path: string, mtime: number, map: Record<string, VisionEntry> } | null = null

function loadVisionCache(path: string): Record<string, VisionEntry> {
  try {
    if (!existsSync(path)) return {}
    const mtime = statSync(path).mtimeMs
    if (visionCache && visionCache.path === path && visionCache.mtime === mtime) return visionCache.map
    const map = JSON.parse(readFileSync(path, 'utf8')) as Record<string, VisionEntry>
    visionCache = { path, mtime, map: map && typeof map === 'object' ? map : {} }
    return visionCache.map
  }
  catch { return {} }
}

function saveVisionCache(path: string, map: Record<string, VisionEntry>) {
  try {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, JSON.stringify(map), 'utf8')
    visionCache = { path, mtime: statSync(path).mtimeMs, map }
  }
  catch (error) { log('vision cache write failed:', String(error)) }
}

/** Pull the raw bytes of one image segment: http(s) url, base64://, or a local path,
 * with SnowLuma's get_image as the fallback resolver when only a bare file id is given. */
async function resolveImageBytes(seg: any, cfg: QqOnebotConfig): Promise<Buffer | null> {
  const vis = cfg.vision
  const candidates: string[] = []
  const data = seg?.data ?? {}
  for (const v of [data.url, data.file, data.path]) if (typeof v === 'string' && v) candidates.push(v)
  // SnowLuma sometimes hands over just a file name; ask it for a fetchable url/path.
  if (!candidates.some(c => /^https?:\/\//.test(c) || c.startsWith('base64://') || existsSync(c))) {
    for (const ref of candidates.slice()) {
      try {
        const got = await obApi(cfg, 'get_image', { file: ref })
        for (const v of [got?.url, got?.file]) if (typeof v === 'string' && v) candidates.push(v)
      }
      catch (error) { logExchange({ event: 'image-get-failed', ref: ref.slice(0, 80), error: String(error).slice(0, 120) }) }
    }
  }
  for (const ref of candidates) {
    try {
      if (ref.startsWith('base64://')) return Buffer.from(ref.slice('base64://'.length), 'base64')
      if (/^https?:\/\//.test(ref)) {
        const r = await fetch(ref, { signal: AbortSignal.timeout(20000) })
        if (!r.ok) continue
        const buf = Buffer.from(await r.arrayBuffer())
        if (buf.length > vis.maxDownloadBytes) { logExchange({ event: 'image-too-large', bytes: buf.length }); return null }
        return buf.length > 200 ? buf : null
      }
      if (existsSync(ref)) {
        const buf = readFileSync(ref)
        return buf.length > 200 ? buf : null
      }
    }
    catch (error) { logExchange({ event: 'image-fetch-failed', error: String(error).slice(0, 120) }) }
  }
  return null
}

/** Shrink/normalize with Electron's nativeImage (no extra deps), then base64 JPEG. */
const FFMPEG_EXE = 'C:\\Users\\PC\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe'

/** Decode the first frame of an animated image (gif/webp) into a JPEG buffer. */
function ffmpegFirstFrame(buf: Buffer): Promise<Buffer | null> {
  return new Promise((resolve) => {
    if (!existsSync(FFMPEG_EXE)) return resolve(null)
    const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6)
    const input = 'C:\\tmp\\airi-qq-context\\frame-in-' + stamp + '.img'
    const output = 'C:\\tmp\\airi-qq-context\\frame-out-' + stamp + '.jpg'
    try {
      mkdirSync('C:\\tmp\\airi-qq-context', { recursive: true })
      writeFileSync(input, buf)
    }
    catch { return resolve(null) }
    execFile(FFMPEG_EXE, [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', input,
      '-frames:v', '1', '-vf', 'scale=640:-1', '-f', 'image2', '-c:v', 'mjpeg', output,
    ], { timeout: 15000 }, (error) => {
      try {
        const jpg = !error && existsSync(output) ? readFileSync(output) : null
        resolve(jpg && jpg.length > 200 ? jpg : null)
      }
      catch { resolve(null) }
      finally {
        try { if (existsSync(input)) unlinkSync(input) } catch { /* ignore */ }
        try { if (existsSync(output)) unlinkSync(output) } catch { /* ignore */ }
      }
    })
  })
}

async function prepareImageForModelAsync(buf: Buffer, vis: VisionConfig): Promise<{ b64: string, mime: string, w: number, h: number } | null> {
  const direct = prepareImageForModel(buf, vis)
  if (direct) return direct
  const frame = await ffmpegFirstFrame(buf)
  return frame ? prepareImageForModel(frame, vis) : null
}

function prepareImageForModel(buf: Buffer, vis: VisionConfig): { b64: string, mime: string, w: number, h: number } | null {
  try {
    let img = nativeImage.createFromBuffer(buf)
    if (img.isEmpty()) {
      // nativeImage cannot decode some animated/webp variants; a plain JPEG/PNG can
      // still go straight to the vision model untouched.
      const isJpeg = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF
      const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47
      if ((isJpeg || isPng) && buf.length <= vis.maxModelBytes) {
        return { b64: buf.toString('base64'), mime: isJpeg ? 'image/jpeg' : 'image/png', w: 0, h: 0 }
      }
      return null
    }
    const original = img.getSize()
    const longEdge = Math.max(original.width, original.height)
    if (longEdge > vis.maxLongEdge) {
      const ratio = vis.maxLongEdge / longEdge
      img = img.resize({ width: Math.max(1, Math.round(original.width * ratio)), height: Math.max(1, Math.round(original.height * ratio)), quality: 'good' })
    }
    const size = img.getSize()
    let jpeg = img.toJPEG(85)
    let quality = 85
    while (jpeg.length > vis.maxModelBytes && quality > 45 && size.width > 320) {
      quality -= 15
      const ratio = quality <= 55 ? 0.75 : 1
      const resized = ratio < 1 ? img.resize({ width: Math.round(size.width * ratio), quality: 'good' }) : img
      jpeg = resized.toJPEG(quality)
    }
    return { b64: jpeg.toString('base64'), mime: 'image/jpeg', w: size.width, h: size.height }
  }
  catch (error) { log('image prepare failed:', String(error)); return null }
}

// The vision model is prone to (a) answering in English, (b) narrating its own
// analysis ("Let me analyze this image carefully..."), (c) running long. All three
// make a description useless as *seen content* for a Chinese chat brain, so the
// prompt pins language/length and cleanVisionText() strips whatever leaks through.
const VISION_PROMPT = [
  '你在帮一个看不见图的 QQ 聊天机器人看图。只输出中文描述，不要英文、不要开场白、不要复述这句要求。',
  '用 2-4 句话写清：①画面主体是什么（人/动物/物体，外观与动作）；②图中可见文字原样抄下来（含截图/表格/弹幕）；③背景与环境；④如果是表情包/梗图，说一句它在聊天里表达什么情绪。',
  '最多 380 字，看不清的细节不要编。',
].join('')

/** Drop English meta-reasoning, list scaffolding, and clamp to what a chat turn can use. */
function cleanVisionText(raw: string): string {
  let t = String(raw ?? '').replace(/\r/g, '').trim()
  // Models that think out loud emit an English preamble before the actual answer;
  // cut it at the first line that contains Chinese.
  const firstLine = t.split('\n')[0] ?? ''
  if (!/[\u4E00-\u9FFF]/.test(firstLine) && /[\u4E00-\u9FFF]/.test(t)) {
    const lines = t.split('\n')
    const idx = lines.findIndex(l => /[\u4E00-\u9FFF]/.test(l))
    if (idx > 0) t = lines.slice(idx).join('\n').trim()
  }
  // Bullet/number scaffolding disappears once the text is folded into a chat turn.
  t = t.replace(/^\s*(?:\d+[.、]|[-*•])\s*/gm, '').replace(/\n{2,}/g, '\n').trim()
  const flat = t.replace(/\s*\n\s*/g, ' ')
  if (flat.length <= 380) return flat
  const cut = Math.max(flat.lastIndexOf('。', 380), flat.lastIndexOf('？', 380), flat.lastIndexOf('！', 380))
  return cut > 200 ? flat.slice(0, cut + 1) : flat.slice(0, 380)
}

async function callVisionModel(vis: VisionConfig, b64: string, mime: string, prompt: string = VISION_PROMPT): Promise<{ text: string, model: string } | null> {
  for (const model of [vis.model, vis.fallbackModel].filter(Boolean)) {
    const t0 = Date.now()
    try {
      const res = await fetch(`${vis.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vis.apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: [
            { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
            { type: 'text', text: prompt },
          ] }],
          max_tokens: vis.maxTokens,
          temperature: 0.4,
          // Zhipu thinking models only accept low/high/max here; a `thinking` field 400s.
          reasoning_effort: 'low',
        }),
        signal: AbortSignal.timeout(vis.timeoutMs),
      })
      if (!res.ok) { logExchange({ event: 'vision-http-error', model, status: res.status }); continue }
      const j: any = await res.json()
      const msg = j?.choices?.[0]?.message ?? {}
      const raw = String(msg.content ?? '').trim() || String(msg.reasoning_content ?? '').trim()
      const text = cleanVisionText(raw)
      logExchange({ event: 'vision-done', model, ms: Date.now() - t0, chars: text.length, rawChars: raw.length, usage: j?.usage })
      if (text) return { text, model }
    }
    catch (error) { logExchange({ event: 'vision-failed', model, error: String(error).slice(0, 150) }) }
  }
  return null
}

/** Describe one image segment, using (and filling) the content-hash memory cache. */
async function describeImageSegment(seg: any, cfg: QqOnebotConfig): Promise<string | null> {
  const vis = cfg.vision
  if (!vis?.enabled) return null
  const buf = await resolveImageBytes(seg, cfg)
  if (!buf) return null
  const hash = createHash('sha256').update(buf).digest('hex')
  const cache = loadVisionCache(vis.cachePath)
  const hit = cache[hash]
  if (hit?.desc) {
    logExchange({ event: 'image-cache-hit', hash: hash.slice(0, 12), chars: hit.desc.length, seenAt: hit.ts })
    return hit.desc
  }
  const prepared = await prepareImageForModelAsync(buf, vis)
  if (!prepared) {
    logExchange({ event: 'image-unreadable', bytes: buf.length })
    return null
  }
  const out = await callVisionModel(vis, prepared.b64, prepared.mime)
  if (!out) return null
  cache[hash] = { desc: out.text, ts: Date.now(), w: prepared.w, h: prepared.h, mime: prepared.mime, model: out.model }
  saveVisionCache(vis.cachePath, cache)
  // Keep the bytes too, so a later "what did I see yesterday" question can re-open them.
  try {
    mkdirSync(vis.imageDir, { recursive: true })
    writeFileSync(join(vis.imageDir, `${hash}.jpg`), Buffer.from(prepared.b64, 'base64'))
  }
  catch { /* cache of bytes is best-effort */ }
  logExchange({ event: 'image-described', hash: hash.slice(0, 12), bytes: buf.length, w: prepared.w, h: prepared.h, chars: out.text.length })
  return out.text
}

async function describeImages(segs: any[], cfg: QqOnebotConfig): Promise<string[]> {
  const out: string[] = []
  for (const seg of segs.slice(0, 5)) {
    try {
      const d = await describeImageSegment(seg, cfg)
      if (d) out.push(d)
    }
    catch (error) { logExchange({ event: 'image-describe-failed', error: String(error).slice(0, 150) }) }
  }
  return out
}

/** Ops hook: drop an image path into SELFTEST_FILE to exercise the exact same
 * pipeline as an incoming QQ image (download -> normalize -> vision -> hash cache)
 * and read the result in qq-exchanges.jsonl. Lets us verify without waiting for
 * somebody to post a picture. */
const SELFTEST_FILE = 'C:\\tmp\\airi-qq-onebot\\selftest-image.txt'

async function runImageSelfTest(cfg: QqOnebotConfig) {
  try {
    if (!existsSync(SELFTEST_FILE)) return
    const ref = readFileSync(SELFTEST_FILE, 'utf8').trim()
    writeFileSync(SELFTEST_FILE, '', 'utf8')
    if (!ref) return
    logExchange({ event: 'image-selftest-start', ref })
    const desc = await describeImageSegment({ type: 'image', data: { url: ref } }, cfg)
    logExchange({ event: 'image-selftest-done', ref, ok: Boolean(desc), desc: String(desc ?? '').slice(0, 400) })
  }
  catch (error) { logExchange({ event: 'image-selftest-failed', error: String(error).slice(0, 150) }) }
}

// Ops hook: write "private:100000004|猫揣手手" (convo key | optional hint) into
// SELFTEST_STICKER_FILE and the watchdog sends exactly one sticker through the same
// code path the tool uses, so the sticker library can be verified without waiting
// for her to choose one in a live conversation.
const SELFTEST_STICKER_FILE = 'C:\\tmp\\airi-qq-onebot\\selftest-sticker.txt'
let stickerSelfTestBusy = false

async function runStickerSelfTest(cfg: QqOnebotConfig) {
  if (stickerSelfTestBusy) return
  try {
    if (!existsSync(SELFTEST_STICKER_FILE)) return
    const raw = readFileSync(SELFTEST_STICKER_FILE, 'utf8').trim()
    writeFileSync(SELFTEST_STICKER_FILE, '', 'utf8')
    if (!raw) return
    const [keyPart, hintPart] = raw.split('|')
    const [kind, idText] = String(keyPart || '').split(':')
    const id = Number(idText)
    if (!id || (kind !== 'group' && kind !== 'private')) {
      logExchange({ event: 'sticker-selftest-badkey', raw: raw.slice(0, 80) })
      return
    }
    stickerSelfTestBusy = true
    logExchange({ event: 'sticker-selftest-start', key: `${kind}:${id}`, hint: hintPart ?? '' })
    const convo = getConvo(kind as 'group' | 'private', id)
    const sent = await sendSticker(convo, cfg, String(hintPart ?? ''))
    logExchange({ event: 'sticker-selftest-done', key: `${kind}:${id}`, ok: Boolean(sent), sent: sent?.desc ?? null, id: sent?.id?.slice(-10) ?? null })
  }
  catch (error) { logExchange({ event: 'sticker-selftest-failed', error: String(error).slice(0, 200) }) }
  finally { stickerSelfTestBusy = false }
}

/**
 * Strip tool-call debris out of text that is about to be sent to QQ.
 *
 * Models sometimes narrate a tool call instead of emitting one: they write
 * `qq_send_message({...})`, a fenced JSON block, or a `<tool_call>` marker into
 * the message content. If we send that content as-is, internal tool names and
 * argument structures leak into the chat. This returns the cleaned text, and an
 * empty result means the whole message was debris and must not be sent.
 */
/**
 * Work talk must never reach a group. The desktop side (agent runs, watchdog
 * sweeps, engineer receipts) leaks into the model's context now and then; if the
 * current conversation is a group, those sentences get broadcast to strangers.
 * Conservative on purpose: normal chat never hits two markers at once.
 */
const WORK_MARKERS = [
  '工程师',
  '回执',
  '巡检',
  '哨兵',
  '总线',
  '实验队列',
  '训练任务',
  'policy_',
  'j-ocwatch',
  'bus#',
  '18800',
  '上报',
  'mcp',
]

function looksLikeWorkTalk(text: string): boolean {
  const low = String(text ?? '').toLowerCase()
  let hits = 0
  for (const marker of WORK_MARKERS) {
    if (low.includes(marker.toLowerCase()))
      hits += 1
  }
  return hits >= 2
}

function sanitizeOutgoing(raw: string): string {
  let text = String(raw ?? '')
  if (!text.trim()) {
    return ''
  }
  // Fenced blocks that contain a tool call or a bare argument object.
  text = text.replace(/```[a-z]*\n[\s\S]*?```/gi, (block) => {
    const looksLikeCall = /"(?:name|tool|arguments|tool_call|function)"\s*:/.test(block) || /qq_[a-z_]+|farm_[a-z_]+|reminder_[a-z_]+|engineer_pending/.test(block)
    return looksLikeCall ? '' : block
  })
  // Chat-template tool markers.
  text = text.replace(/<\/?(?:tool_call|tool_calls|function_call|function_calls)[^>]*>/gi, '')
  text = text.replace(/<\|[^|]*\|>/g, '')
  // `name({...})` / `name: {...}` narration, one line at a time.
  const keptLines = text.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim()
    if (!trimmed) {
      return true
    }
    if (/^(?:qq_|farm_|reminder_|engineer_)[a-z0-9_]*\s*[(:{]/.test(trimmed)) {
      return false
    }
    if (/"(?:name|tool|tool_call|arguments)"\s*:\s*"[a-z0-9_]+"/.test(trimmed)) {
      return false
    }
    return true
  })
  text = keptLines.join('\n')
  // A leftover bare argument object is also debris.
  text = text.replace(/\{\s*"(?:key|text|replyToMessageId|atUserId|prompt)"\s*:[\s\S]{0,400}?\}\s*/g, '')
  text = text.replace(/\n{3,}/g, '\n\n').trim()
  return text
}

// ---------------------------------------------------------------------------
// Step 3 — 「人机腔」检测。发之前先自己过一遍：作为…、书面连接词、emoji、
// 排比、总结句都是模型腔的指纹。命中就让审稿轨重写一次，改不好就沉默。
// ---------------------------------------------------------------------------

const MACHINE_TONE_MARKERS: Array<[RegExp, string]> = [
  [/作为(?:一个|一名)?(?:AI|人工智能|语言模型|助手|机器人)/i, '作为AI'],
  [/(?:此外|因此|综上|综上所述|总而言之|总之|首先|其次|最后|然而|不仅如此)/, '书面连接词'],
  [/[\u{1F300}-\u{1FAFF}\u{2190}-\u{21FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u, 'emoji'],
  [/[（(](?:笑|认真|眨眼|歪头|叹气|捂脸|摊手|点头)[）)]/u, '旁白动作'],
]

function looksMachineTone(text: string): string {
  const t = String(text ?? '').trim()
  if (!t) return ''
  for (const [re, why] of MACHINE_TONE_MARKERS) if (re.test(t)) return why
  // 排比/罗列要认得准：普通 QQ 口头句里的逗号短句（「躺着呢，怎么啦」）不算排比，
  // 只有「三个以上长度整齐的长分句」「四个以上顿号/分号枚举」「第一…第二…」这种
  // 模型腔列举才算。宁可漏判，也别把正常回复误杀成沉默。
  const clauses = t.split(/[，,。！？!?；;\n]+/).map(s => s.trim()).filter(Boolean)
  const longs = clauses.filter(c => c.length >= 5)
  if (longs.length >= 3 && new Set(longs.map(c => c.length)).size <= 2) return '排比/罗列'
  const items = t.split(/[、；;]+/).map(s => s.trim()).filter(Boolean)
  if (items.length >= 4 && items.every(c => c.length <= 12)) return '排比/罗列'
  if (/(?:第一|其一|一是)[，,、].{0,10}(?:第二|其二|二是)/.test(t)) return '排比/罗列'
  if (/(?:总之|所以说|总结来说|总结一下)/.test(t)) return '总结句'
  return ''
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2190}-\u{21FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/gu
const NARRATION_RE = /[（(](?:笑|认真|眨眼|歪头|叹气|捂脸|摊手|点头)[）)]/gu
const WRITTEN_CONNECTIVE_RE = /(?:此外|因此|综上|综上所述|总而言之|总之|首先|其次|最后|然而|不仅如此)[，,、]?/g
const FAKE_AI_RE = /作为(?:一个|一名)?(?:AI|人工智能|语言模型|助手|机器人)[，,]?/gi

/** 确定性人话重写（不调模型）：去掉 emoji / 旁白动作 / 书面连接词 / 「作为AI」/ markdown，
 * 再压成最多两句。免费池 429 时也照常能把机器腔收拾掉。
 * 返回空串表示确定性手段改不干净（排比、总结句这类）——上层就直接沉默。 */
function humanlikeRewrite(candidate: string, _why: string): string {
  let t = String(candidate ?? '')
  t = t.replace(FAKE_AI_RE, '')
  t = t.replace(WRITTEN_CONNECTIVE_RE, '')
  t = t.replace(NARRATION_RE, '')
  t = t.replace(EMOJI_RE, '')
  t = t.replace(/[*#`>_|]/g, '')
  t = t.replace(/\s+/g, ' ').trim()
  // 最多两句：按中文/英文句末标点切。
  const sentences = t.split(/(?<=[。！？!?～~])/).map(s => s.trim()).filter(Boolean)
  if (sentences.length > 2) t = sentences.slice(0, 2).join('')
  t = t.trim().slice(0, 200)
  if (!t) return ''
  return looksMachineTone(t) ? '' : t
}

// ---------------------------------------------------------------------------
// 三轨制：第 1 轨判「要不要接话」（hy4-flash-free），第 2 轨按人设卡起草
// （hy4-flash-free，可调工具），第 3 轨是纯确定性自检（不调模型：工作泄漏 /
// 重复自己 / 人机腔）。第 1/2 轨串行跑、模型钉死在轨道上，不切 brain 的全局
// activeModel，也不往桌面 skin 的会话里灌东西。
// ---------------------------------------------------------------------------

/** 宽松解析模型输出的 JSON：容忍 ```json 围栏和前后解释文字。 */
function parseModelJson(raw: string): Record<string, any> | null {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim()
  if (!text) return null
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(cleaned.slice(start, end + 1))
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null
  }
  catch { return null }
}

/** 她最近说过的原话，给第 1/3 轨判「重复自己」用。 */
function recentSelfLines(convo: Convo, limit = 4): string[] {
  return convo.context
    .filter(c => String(c.speaker).startsWith('你'))
    .slice(-limit)
    .map(c => String(c.text ?? '').trim())
    .filter(Boolean)
}

const TRACK1_RULES = [
  '你是「大肥鱼小姐」（AIRI）的发言判定器。只输出一个 JSON 对象，不要解释、不要 markdown、不要代码块。',
  '判断这条消息她现在该不该接话：',
  '1) 有人 @ 她、叫她名字或昵称、拍她 → reply=true。',
  '2) 主人在跟她说话（问她、点她、接着她刚才的话题）→ reply=true。',
  '3) 话题直接跟她相关（问她的喜好/记忆/她发过的东西/她正在做的事）→ reply=true。',
  '4) 纯群友互相聊天、刷图刷梗、跟她和主人都无关 → reply=false。',
  '5) 群里热闹不等于她该插话；拿不准一律 reply=false。',
  '输出：{"reply":true|false,"reason":"不超过30字的中文理由","urgency":0|1|2}',
  'urgency：0=随便聊聊，1=该说一句，2=被叫到/要紧。',
].join('\n')

interface Track1Verdict { reply: boolean, reason: string, urgency: number, model: string, ms: number, forced: boolean }

/** 第 1 轨：快模型只回答一个问题——这条要不要接话。失败时保守沉默（被 @ 的除外）。 */
async function track1Decide(creds: BrainCreds, cfg: QqOnebotConfig, convo: Convo, batchText: string): Promise<Track1Verdict> {
  const t0 = Date.now()
  const model = cfg.tracks.judge
  const triggers = convo.wakeTriggers ?? {}
  const directed = convo.type === 'private' || Boolean(triggers.atBot || triggers.nameHit || triggers.kwHit || triggers.poke)
  const transcript = convo.context.slice(-8).map(c => `${c.speaker}: ${c.text}`).join('\n')
  const flags = [
    `被@=${triggers.atBot === true}`,
    `被叫名字=${triggers.nameHit === true}`,
    `命中关键词=${triggers.kwHit === true}`,
    `主人发言=${triggers.ownerHit === true}`,
    `被拍=${triggers.poke === true}`,
    `私聊=${convo.type === 'private'}`,
  ].join('，')
  const messages = [
    { role: 'system', content: TRACK1_RULES },
    { role: 'user', content: `【最近聊天记录】\n${transcript || '（无）'}\n\n【现在这条】\n${batchText}\n\n【信号】${flags}` },
  ]
  try {
    const msg = await callModel(creds, cfg, messages, 160, false, { baseUrl: FREE_GATEWAY_URL, apiKey: FREE_GATEWAY_KEY, models: [model], credsFallback: false })
    const parsed = parseModelJson(String(msg?.content ?? ''))
    let reply = parsed?.reply === true
    let reason = String(parsed?.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || (parsed ? 'no-reason' : 'unparsable')
    const urgencyRaw = Number(parsed?.urgency)
    const urgency = Number.isFinite(urgencyRaw) ? Math.max(0, Math.min(2, Math.round(urgencyRaw))) : 0
    let forced = false
    // 被 @ 是硬信号：模型抽风说「不接」也得接，否则群友会觉得她聋了。
    if (triggers.atBot === true && !reply) {
      reply = true
      forced = true
      reason = 'atBot-override:' + reason
    }
    const verdict: Track1Verdict = { reply, reason, urgency, model, ms: Date.now() - t0, forced }
    logExchange({ event: 'track1', convo: convo.key, model, reply, reason, urgency, directed, forced, ms: verdict.ms, incoming: batchText.slice(0, 160) })
    return verdict
  }
  catch (error) {
    // 第 1 轨挂了不拖垮整轮：保守沉默，除非信号明确是 @/点名/被拍。
    const reply = triggers.atBot === true || triggers.nameHit === true || triggers.kwHit === true || triggers.poke === true
    logExchange({ event: 'track1-error', convo: convo.key, model, reply, error: String(error).slice(0, 200), ms: Date.now() - t0 })
    return { reply, reason: 'track1-error', urgency: reply ? 2 : 0, model, ms: Date.now() - t0, forced: reply }
  }
}

/** 「重复自己」判定：和最近几条原话（去掉标点后）一样、或互相包含，算重复。 */
function looksRepeatOfSelf(candidate: string, self: string[]): boolean {
  const norm = (s: string) => String(s ?? '').replace(/[\s，。！？!?、,.~～…:：;；"'“”‘’]/g, '')
  const c = norm(candidate)
  if (!c) return false
  return self.some(line => {
    const n = norm(line)
    if (!n) return false
    if (n === c) return true
    return c.length >= 8 && n.length >= 8 && (n.includes(c) || c.includes(n))
  })
}

interface Track3Verdict { pass: boolean, text: string, reason: string, model: string, ms: number }

/** 第 3 轨（纯确定性审校）：发出去之前自己过一遍，一次模型调用都不发。
 * A 工作泄漏（仅群聊）→ 沉默；B 和自己刚说过的话重复 → 沉默；
 * C/D/E 人机腔 → 确定性重写一次，改不干净就沉默。
 * 整个审校 fail-open：检查自身抛错一律放行原文，绝不因为审校挂了不回消息。 */
async function track3Audit(_creds: BrainCreds, _cfg: QqOnebotConfig, convo: Convo, candidate: string, where: string, incoming: string): Promise<Track3Verdict> {
  const t0 = Date.now()
  const model = 'deterministic'
  let pass = true
  let reason = 'ok'
  let rewrite = ''
  // 引用场景（对方引用了她自己说过的话）里，复述自己的原话是正确行为，不是「复读」。
  // 否则 she 会认账失败——刚把引用解析成「你自己说的」，审校又因重复把她憋成沉默。
  const quotedScene = /\[引用\s/.test(String(incoming ?? '')) || /\[引用\s/.test(String(convo.context.slice(-1)[0]?.text ?? ''))
  try {
    const isGroup = convo.type === 'group'
    if (isGroup && looksLikeWorkTalk(candidate)) {
      pass = false
      reason = 'work-talk'
    }
    else if (!quotedScene && looksRepeatOfSelf(candidate, recentSelfLines(convo))) {
      pass = false
      reason = 'repeat-self'
    }
    else {
      const toneWhy = looksMachineTone(candidate)
      if (toneWhy) {
        const fixed = humanlikeRewrite(candidate, toneWhy)
        if (fixed && !(isGroup && looksLikeWorkTalk(fixed))) {
          pass = false
          rewrite = fixed
          reason = `humanlike-rewritten:${toneWhy}`
        }
        else {
          pass = false
          rewrite = ''
          reason = `humanlike:${toneWhy}`
        }
        logExchange({ event: 'humanlike-audit', convo: convo.key, where, mode: 'deterministic', why: toneWhy, fixedTo: rewrite.slice(0, 120), ms: Date.now() - t0 })
      }
    }
  }
  catch (error) {
    // fail-open：确定性审校自己出错也照发原文，别把正常回复拖成沉默。
    pass = true
    rewrite = ''
    reason = 'review-error-open'
    logExchange({ event: 'track3-error', convo: convo.key, where, model, mode: 'deterministic', error: String(error).slice(0, 200), ms: Date.now() - t0 })
  }
  const verdict: Track3Verdict = { pass, text: rewrite, reason, model, ms: Date.now() - t0 }
  logExchange({ event: 'track3', convo: convo.key, where, model, mode: 'deterministic', pass, reason, rewritten: Boolean(rewrite), ms: verdict.ms, preview: candidate.slice(0, 120) })
  return verdict
}

/** 轮数闸门：同一会话连续自动回复 ≤ maxAutoReplies 轮、两条间隔 ≥ minReplyIntervalMs。
 * 被 @ / 被点名的一轮重置计数且不受间隔限制——群聊防刷屏，但不影响叫她。 */
function autoReplyGate(convo: Convo, cfg: QqOnebotConfig, directed: boolean): { blocked: '' | 'skipped:round-limit' | 'skipped:interval', count: number } {
  if (directed) {
    convo.autoReplyCount = 0
    return { blocked: '', count: 0 }
  }
  if (convo.autoReplyCount >= Math.max(0, Number(cfg.maxAutoReplies)))
    return { blocked: 'skipped:round-limit', count: convo.autoReplyCount }
  if (convo.lastReplyAt && Date.now() - convo.lastReplyAt < Math.max(0, Number(cfg.minReplyIntervalMs)))
    return { blocked: 'skipped:interval', count: convo.autoReplyCount }
  return { blocked: '', count: convo.autoReplyCount }
}

/** 真发出去之后才累计轮数；被点名的那轮计为第 1 轮。 */
function noteAutoReply(convo: Convo, directed: boolean) {
  convo.autoReplyCount = directed ? 1 : convo.autoReplyCount + 1
  convo.lastReplyAt = Date.now()
}

async function processBatch(convo: Convo, proactive = false, observe = false, engineer = false) {
  convo.timer = null
  const cfg = getConfig()
  const t0 = Date.now()
  void compactContext(convo, cfg)
  const lines = convo.buffer.splice(0)
  if (!lines.length && !proactive && !observe) return
  if (convo.processing) {
    convo.buffer.unshift(...lines)
    convo.timer = setTimeout(() => void processBatch(convo), cfg.batchWindowMs)
    return
  }
  convo.processing = true
  const batchText = lines.map(l => `${l.nick}: ${l.text}`).join('\n')
  // 这一轮是「冲她来的」吗？私聊算；群里被 @ / 叫名字 / 命中关键词 / 被拍算。
  const directed = convo.type === 'private' || convo.wakeDirected
  try {
    // 轮数限制先挡：只拦自动接话，被点名的那轮放行（并重置计数）。
    if (!engineer && !proactive) {
      const gate = autoReplyGate(convo, cfg, directed)
      if (gate.blocked) {
        logExchange({
          event: gate.blocked,
          convo: convo.key,
          count: gate.count,
          maxAutoReplies: cfg.maxAutoReplies,
          minReplyIntervalMs: cfg.minReplyIntervalMs,
          sinceLastMs: convo.lastReplyAt ? Date.now() - convo.lastReplyAt : null,
          directed,
          incoming: batchText.slice(0, 160),
        })
        convo.unread.push(...lines)
        if (convo.unread.length > 60) convo.unread.splice(0, convo.unread.length - 60)
        return
      }
    }
    const creds = loadBrainCreds()
    // 第 1 轨：要不要接话（群聊才需要；私聊必接，主动开口/工程师派活不走这条）。
    let track1Verdict: Track1Verdict | null = null
    if (convo.type === 'group' && !engineer && !proactive) {
      track1Verdict = await track1Decide(creds, cfg, convo, batchText)
      if (!track1Verdict.reply) {
        logExchange({ event: 'skip', stage: 'track1', convo: convo.key, reason: track1Verdict.reason, urgency: track1Verdict.urgency, directed, incoming: batchText.slice(0, 160) })
        return
      }
    }
    const persona = loadPersona(cfg)
    // #3 记忆：最近 HISTORY_TURNS 条对话按「真实角色」塞进 messages（她自己的话 = assistant）。
    // 以前只给她 6 条摘录、还把她自己的原话当成 user 消息塞进去 → 她会「不认账、不知道刚说过什么」。
    const profile = profileLine(cfg)
    const recent = convo.context.slice(-HISTORY_TURNS)
    const memoryBlock = `【用户画像】${profile || '（还不了解，别编）'}\n【上下文说明】下面按时间顺序附了最近 ${HISTORY_TURNS} 条对话：role=user 是别人发的，role=assistant 就是你自己刚才说过的话——那是你的原话，必须承认，别当成别人说的，也别否认。`
    const stickerBlock = stickerPromptBlock()
      const quoteHint = lines.length ? '【引用回复】想指着刚发的某条消息说话时，在 qq_send_message 里传 replyToMessageId（可引用的 id：' + lines.map(l => l.messageId).filter(Boolean).slice(-3).join(', ') + '）。只在确实要指着某条说时才用。' : ''
    const styleBlock = convo.type === 'group' ? GROUP_STYLE + (recentSelfBlock(convo) ? '\n\n' + recentSelfBlock(convo) : '') : ''
    const system = `${IDENTITY_NOTE}\n\n${persona}\n\n${memoryBlock}${stickerBlock ? '\n\n' + stickerBlock : ''}${quoteHint ? '\n\n' + quoteHint : ''}\n\n${QQ_RULES}\n\n${QQ_HONESTY}${styleBlock ? '\n\n' + styleBlock : ''}${convo.summary ? '\n\n【这个会话早前的摘要（更早的聊天已经压缩过，别再复述）】\n' + convo.summary : ''}${convo.type === 'private' ? pendingBlock() + tasksBlock() : ''}`
    const messages: any[] = [{ role: 'system', content: system }]
    if (pendingEngineerBlock && convo.type === 'private') {
      messages[0].content = `${system}\n\n${pendingEngineerBlock}`
      pendingEngineerBlock = ''
    }
    // 逐条按真实角色还原：她自己的话就是 assistant（模型才知道那是自己说的）。
    for (const line of recent) {
      const mine = String(line.speaker).startsWith('你')
      messages.push({ role: mine ? 'assistant' : 'user', content: mine ? line.text : `${line.speaker}: ${line.text}` })
    }
    const assistantTurns = recent.filter(l => String(l.speaker).startsWith('你')).length
    logExchange({ event: 'history-roles', convo: convo.key, turns: recent.length, assistantTurns, lastSelf: recent.filter(l => String(l.speaker).startsWith('你')).slice(-1)[0]?.text?.slice(0, 120) ?? null })
    // Step 2 — 首句种子：把卡里 greetings 的一条作为 assistant 样本垫在前面，
    // 模型是「接着这句话往下说」，不是「执行一条回复指令」。
    if (!engineer && !proactive && !observe) {
      const seed = nextGreetingSeed(cfg)
      if (seed) {
        messages.push({ role: 'assistant', content: seed })
        logExchange({ event: 'seed', seed })
      }
    }
    if (engineer) {
      messages.push({ role: 'user', content: ENGINEER_PUSH_RULES })
    }
    else if (proactive) {
      messages.push({ role: 'user', content: PROACTIVE_RULES })
    }
    else if (observe) {
      const stream = convo.unread.slice(-14).map(l => `${l.nick}: ${l.text}`).join('\n')
      messages.push({ role: 'user', content: `${OBSERVER_RULES}\n\n【群消息流】\n${stream || '（暂时没有新消息）'}` })
    }
    else {
      const hint = track1Verdict ? `【第1轨判定】要接，理由：${track1Verdict.reason}；紧急度 ${track1Verdict.urgency}。\n` : ''
      messages.push({ role: 'user', content: convo.type === 'group' ? `${hint}【群里现在有人叫你提到你，请回复】\n${batchText}` : batchText })
    }

    let sentAny = false
    let silent = false
    let lastSent = ''
    // 第 2 轨：起草（hy4-flash-free）。工具调用照旧；免费网关抽风时自动退回脑网关候选模型。
    // timeoutMs 钉 20s：429/超时宁可这轮不回，也不把整轮拖到 100 秒。
    const draftRoute: ModelRoute = { baseUrl: FREE_GATEWAY_URL, apiKey: FREE_GATEWAY_KEY, models: [cfg.tracks.draft], credsFallback: true, timeoutMs: 20000 }
    logExchange({ event: 'track2', convo: convo.key, model: cfg.tracks.draft, mode: engineer ? 'engineer' : proactive ? 'proactive' : observe ? 'observe' : 'reply', directed, urgency: track1Verdict?.urgency ?? null, autoReplyCount: convo.autoReplyCount })
    // Step 4 — 起草轨参数：max_tokens 压到 120（短句），思考链关闭
    // （cfg.thinking=false 时 callModel 会带 reasoning_effort:'none'）。
    logExchange({ event: 'draft-config', convo: convo.key, maxTokens: DRAFT_MAX_TOKENS, reasoning: cfg.thinking ? 'cfg-thinking' : 'none' })
    for (let round = 0; round < 3; round++) {
      let msg: any
      try {
        msg = await callModel(creds, cfg, messages, DRAFT_MAX_TOKENS, true, draftRoute)
      }
      catch (error) {
        // 免费池 429 / 超时 / 网络错误：不重试、不硬等，安静结束这一轮，
        // 等下一轮真有话说再试，避免上游限流把整轮拖死。
        logExchange({ event: 'skip', stage: 'draft', convo: convo.key, reason: 'upstream-fail', model: cfg.tracks.draft, round, error: String(error).slice(0, 300), ms: Date.now() - t0 })
        return
      }
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      if (toolCalls.length) {
        messages.push(msg)
        for (const tc of toolCalls) {
          const name = tc.function?.name
          let args: any = {}
          try { args = JSON.parse(tc.function?.arguments ?? '{}') } catch { /* keep {} */ }
          let result: any = { ok: true }
          try {
            const denied = checkToolPermission(name, convo, cfg)
            if (denied) {
              result = denied
            }
            else if (name === 'qq_send_message') {
              const rawText = String(args.text ?? '').trim()
              const text = sanitizeOutgoing(rawText)
              if (!rawText) {
                result = { ok: false, error: 'empty text' }
              }
              else if (!text) {
                logExchange({ event: 'tool-leak-blocked', convo: convo.key, where: 'qq_send_message', preview: rawText.slice(0, 200) })
                result = { ok: false, error: 'text 里只有工具调用残渣，已拦下没有发送。请直接把要说的话写进 text。' }
              }
              else if (convo.type === 'group' && looksLikeWorkTalk(text)) {
                logExchange({ event: 'work-leak-blocked', convo: convo.key, preview: text.slice(0, 200) })
                result = { ok: false, error: '这条是工作内容（实验/巡检/回执/工程师之类），群里不许发。要汇报就私聊主人说，或者干脆别说。' }
              }
              else {
                // 第 3 轨：发之前自检（工作泄漏 / 重复自己 / 人设）。工程师派活的回复不审。
                const audit = engineer ? null : await track3Audit(creds, cfg, convo, text, 'qq_send_message', batchText)
                const finalText = !audit || audit.pass ? text : audit.text
                if (!finalText) {
                  logExchange({ event: 'skip', stage: String(audit?.reason ?? '').includes('humanlike') ? 'humanlike' : 'track3', convo: convo.key, where: 'qq_send_message', reason: audit?.reason ?? 'blocked', preview: text.slice(0, 160) })
                  result = { ok: false, error: '这条自检没过（重复/出戏/工作内容），别发了，换一句或者沉默。' }
                }
                else {
                  const quoteId = args.replyToMessageId === undefined || args.replyToMessageId === null ? '' : String(args.replyToMessageId)
                  const atId = args.atUserId === undefined || args.atUserId === null ? '' : String(args.atUserId).trim()
                  // #4：发出去之前先用真实数据对账（有没有加群 / 发过言 / 看得到那个群），
                  // 对不上就把那句改成诚实版本，绝不放「我已经在里面发言了」这种谎话出去。
                  const fact = await verifyOutgoingClaims(finalText, convo, cfg)
                  const safeText = fact.text
                  const ids = await sendText(convo, cfg, safeText, quoteId, atId)
                  sentAny = sentAny || ids.length > 0
                  lastSent = (quoteId ? '（引用回复）' : '') + (atId ? '（@' + atId + '）' : '') + safeText
                  result = { ok: ids.length > 0, message_ids: ids, quoted: Boolean(quoteId), at: atId || null, self_checked: Boolean(audit), fact_checked: fact.blocked || undefined }
                }
              }
            }
            else if (name === 'qq_send_voice') {
              const text = String(args.text ?? '').trim()
              if (!text) result = { ok: false, error: 'empty text' }
              else {
                const audit = engineer ? null : await track3Audit(creds, cfg, convo, text, 'qq_send_voice', batchText)
                let spoken = !audit || audit.pass ? text : audit.text
                if (!spoken) {
                  logExchange({ event: 'skip', stage: String(audit?.reason ?? '').includes('humanlike') ? 'humanlike' : 'track3', convo: convo.key, where: 'qq_send_voice', reason: audit?.reason ?? 'blocked' })
                  result = { ok: false, error: '这条语音自检没过，别发了。' }
                }
                else {
                  // 语音同样过事实校验：不能嘴上编「我已经加群/发过言」。
                  const fact = await verifyOutgoingClaims(spoken, convo, cfg)
                  spoken = fact.text
                  const mid = await sendVoice(convo, cfg, spoken)
                  sentAny = sentAny || mid != null
                  lastSent = `[语音] ${spoken}`
                  result = { ok: mid != null, message_id: mid, self_checked: Boolean(audit), fact_checked: fact.blocked || undefined }
                }
              }
            }
            else if (name === 'qq_send_sticker') {
              const sent = await sendSticker(convo, cfg, String(args.hint ?? ''), args.replyToMessageId)
              sentAny = sentAny || Boolean(sent)
              if (sent) lastSent = '[表情] ' + (sent.desc || sent.id.slice(-8))
              result = sent ? { ok: true, sent: sent.desc || sent.id } : { ok: false, error: '没有可用的表情' }
            }
            else if (name === 'qq_sticker_note') {
              const key = String(args.stickerId ?? '').trim().toLowerCase()
              const list = await refreshStickers(cfg)
              const e = list.find(x => x.id.toLowerCase() === key || x.md5.toLowerCase() === key || x.id.toLowerCase().endsWith(key))
              if (!e) result = { ok: false, error: '找不到这个表情' }
              else {
                e.desc = String(args.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
                saveStickerStore(stickerEntries)
                // Also write the remark onto the QQ account itself, so the note survives
                // a sticker-store rebuild and shows up in the QQ client too.
                try { await obApi(cfg, 'modify_custom_face', { emoji_id: e.id, desc: e.desc }) }
                catch (err) { log('sticker note sync failed:', String(err)) }
                logExchange({ event: 'sticker-noted', id: e.id.slice(-8), desc: e.desc })
                result = { ok: true, desc: e.desc, synced: true }
              }
            }
            else if (name === 'qq_collect_sticker') {
              const out = await collectSticker(cfg, {
                messageId: args.messageId ? String(args.messageId) : undefined,
                url: args.url ? String(args.url) : undefined,
                path: args.path ? String(args.path) : undefined,
                remark: args.remark ? String(args.remark) : undefined,
              })
              result = out
            }
            else if (name === 'qq_recall_image') {
              const hits = recallImage(cfg, String(args.hint ?? ''))
              result = { ok: hits.length > 0, memories: hits }
            }
            else if (name === 'qq_search_history') {
              const rows = searchHistory(String(args.query ?? ''), Number(args.limit ?? 8), Number(args.days ?? 7), args.group ? 'group:' + String(args.group) : undefined)
              result = { ok: rows.length > 0, count: rows.length, text: formatHistory(rows) || '（没搜到）' }
            }
            else if (name === 'qq_draw_image') {
              const prompt = String(args.prompt ?? '').trim()
              result = prompt ? { ok: await drawAndSend(convo, cfg, prompt, args.size ? String(args.size) : undefined) } : { ok: false, error: 'prompt 为空' }
            }
            else if (name === 'qq_wait_for_messages') {
              const lines = await waitForIncoming(convo, Number(args.timeoutMs ?? 60000))
              result = lines.length ? { ok: true, count: lines.length, text: formatUnread(lines) } : { ok: false, reason: '等待超时，没有新消息' }
            }
            else if (name === 'engineer_pending') {
              const items = readPending().slice(-10)
              result = items.length
                ? { ok: true, count: items.length, text: items.map(p => `${p.kind === 'decision' ? '[待拍板]' : '[未完成]'}${p.text}`).join('\n') }
                : { ok: true, count: 0, text: '（工程师那边没有待主人处理的事）' }
            }
            else if (name === 'tasks_list') {
              const tasks = readSharedTasks()
              const active = tasks.filter(t => t.status === 'running' || t.status === 'blocked' || t.status === 'pending')
              const recentDone = tasks.filter(t => t.status === 'done').slice(-3)
              const lines = [...active.map(formatSharedTask), ...recentDone.map(t => `- [已完成] ${t.title}`)]
              result = lines.length
                ? { ok: true, count: active.length, text: lines.join('\n') }
                : { ok: true, count: 0, text: '（桌面那边现在没有在跑的任务）' }
            }
            else if (name === 'qq_list_groups') {
              try {
                const groups = await obApi(cfg, 'get_group_list')
                const rows = (Array.isArray(groups) ? groups : []).map((g: any) => `${g.group_id} ${g.group_name ?? ''}`.trim())
                result = { ok: true, count: rows.length, groups: rows.join('\n') || '（没有群）' }
              }
              catch (error) { result = { ok: false, error: `拉群列表失败：${String(error).slice(0, 160)}` } }
            }
            else if (name === 'qq_get_group_history') {
              const wantId = args.groupId ? Number(args.groupId) : (convo.type === 'group' ? convo.id : 0)
              const count = Math.min(50, Math.max(1, Number(args.count ?? 20)))
              if (!wantId) {
                result = { ok: false, error: '当前不在群里，请传 groupId' }
              }
              else if (!cfg.whitelistGroups.includes(wantId)) {
                result = { ok: false, error: `群 ${wantId} 不在白名单里` }
              }
              else {
                try {
                  const data = await obApi(cfg, 'get_group_msg_history', { group_id: wantId, count })
                  const msgs: any[] = Array.isArray(data?.messages) ? data.messages : Array.isArray(data) ? data : []
                  const rows = msgs.slice(-count).map((m: any) => {
                    const nick = m?.sender?.card || m?.sender?.nickname || String(m?.sender?.user_id ?? '?')
                    const body = Array.isArray(m?.message)
                      ? m.message.map((s: any) => (s.type === 'text' ? String(s.data?.text ?? '') : s.type === 'image' ? '[图片]' : `[${s.type}]`)).join('')
                      : String(m?.raw_message ?? '')
                    return `${nick}: ${body}`.trim()
                  })
                  result = { ok: rows.length > 0, group: wantId, count: rows.length, stream: rows.join('\n') || '（服务器没有返回记录）' }
                }
                catch (error) { result = { ok: false, error: `拉群历史失败：${String(error).slice(0, 160)}` } }
              }
            }
            else if (name === 'qq_peek_group') {
              const wantId = args.groupId ? Number(args.groupId) : (convo.type === 'group' ? convo.id : 0)
              const limit = Math.min(30, Math.max(1, Number(args.limit ?? 12)))
              if (!wantId) {
                result = { ok: false, error: '当前不在群里，请传 groupId' }
              }
              else if (!cfg.whitelistGroups.includes(wantId)) {
                result = { ok: false, error: `群 ${wantId} 不在白名单里，我只能看主人允许的群` }
              }
              else {
                const target = convos.get(`group:${wantId}`)
                const lines = target ? target.context.slice(-limit) : []
                result = { ok: true, group: wantId, count: lines.length, stream: lines.map(l => `${l.speaker}: ${l.text}`).join('\n') || '（这个群还没有缓存到消息）' }
              }
            }
            else if (name === 'qq_get_unread') {
              const lines = drainUnread(convo)
              result = { ok: lines.length > 0, count: lines.length, text: formatUnread(lines) }
            }
            else if (name === 'qq_mark_read') {
              const n = drainUnread(convo).length
              result = { ok: true, cleared: n }
            }
            else if (name === 'qq_send_image') {
              const sent = await sendImage(convo, cfg, { path: args.path, url: args.url }, args.replyToMessageId)
              sentAny = sentAny || Boolean(sent)
              if (sent) lastSent = '[图片]'
              result = sent ? { ok: true } : { ok: false, error: '图片读取失败或发送失败' }
            }
            else if (name === 'desktop_notify') {
              const out = await desktopNotify(cfg, String(args.text ?? ''), args.speak !== false)
              result = { ok: out.spoken || out.notified, spoken: out.spoken, notified: out.notified, bytes: out.bytes }
            }
            else if (name === 'qq_stay_silent') {
              silent = true
              logExchange({ event: 'stay-silent', convo: convo.key, reason: String(args.reason ?? '').slice(0, 120) })
            }
            else if (name === 'qq_report_to_engineer') {
              const reportMsg = String(args.message ?? '').slice(0, 1500)
              logExchange({ event: 'engineer-report', message: reportMsg.slice(0, 500) })
              // Deliver to the resident agent-comm bus so the engineer actually receives it
              // (the retired qq-bridge used to relay these; native must post them itself).
              try {
                const r = await fetch('http://127.0.0.1:18795/mcp', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
                  body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: 'comm_send', arguments: { from: 'airi', to: 'engineer', message: reportMsg, category: String(args.category ?? 'problem'), context: 'native-qq' } } }),
                  signal: AbortSignal.timeout(8000),
                })
                const replies = readEngineerReplies()
                result = { ok: r.ok, delivered: r.ok, ...engineerRepliesResult(replies) }
                logExchange({ event: 'engineer-report-delivered', ok: r.ok, replies: replies.length })
              }
              catch (error) { result = { ok: false, error: `bus delivery failed: ${String(error).slice(0, 120)}` } }
            }
            else if (name === 'qq_read_engineer') {
              result = { ok: true, ...engineerRepliesResult(readEngineerReplies(10)) }
            }
            else if (name === 'farm_status') {
              result = farmControl
                ? await farmControl.call('status', {})
                : { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
            }
            else if (name === 'farm_start') {
              result = farmControl
                ? await farmControl.call('play', {})
                : { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
            }
            else if (name === 'farm_stop') {
              const reason = String(args.reason ?? '').trim() || '主人在 QQ 上让她停下'
              result = farmControl
                ? await farmControl.call('stop', { reason })
                : { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
            }
            else if (name === 'farm_goals') {
              result = farmControl
                ? await farmControl.call('goals_list', {})
                : { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
            }
            else if (name === 'farm_goal_add') {
              const title = String(args.title ?? '').trim()
              result = !farmControl
                ? { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
                : !title
                  ? { ok: false, error: 'farm_goal_add 需要 title' }
                  : await farmControl.call('goal_add', {
                    title,
                    area: String(args.area ?? '').trim() || undefined,
                    constraints: splitList(args.constraints),
                    acceptance: splitList(args.acceptance),
                    priority: String(args.priority ?? '').trim() || undefined,
                  })
            }
            else if (name === 'farm_goal_update') {
              const id = String(args.id ?? '').trim()
              result = !farmControl
                ? { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
                : !id
                  ? { ok: false, error: 'farm_goal_update 需要 id' }
                  : await farmControl.call('goal_update', {
                    id,
                    status: String(args.status ?? '').trim() || undefined,
                    note: String(args.note ?? '').trim() || undefined,
                  })
            }
            else if (name === 'farm_close') {
              result = farmControl
                ? await farmControl.call('close_game', {})
                : { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
            }
            else if (name === 'farm_cache_stats') {
              result = farmControl
                ? await farmControl.call('cache_stats', Number(args.turns) > 0 ? { turns: Number(args.turns) } : {})
                : { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
            }
            else if (name === 'reminder_add') {
              result = reminderAdd(convo, args)
            }
            else if (name === 'reminder_list') {
              const pending = readReminders().filter(r => !r.firedAt).sort((a, b) => a.at - b.at)
              result = {
                ok: true,
                count: pending.length,
                text: pending.length
                  ? pending.map(r => `${r.id} · ${formatReminderAt(r.at)} · ${r.text}`).join('\n')
                  : '（没有待触发的提醒）',
              }
            }
            else if (name === 'reminder_cancel') {
              const id = String(args.id ?? '').trim()
              const list = readReminders()
              const hit = list.find(r => r.id === id && !r.firedAt)
              if (hit) {
                hit.firedAt = Date.now()
                writeReminders(list)
                result = { ok: true, cancelled: id }
              }
              else {
                result = { ok: false, error: `没有 id=${id} 的待触发提醒` }
              }
            }
            else if (name === 'web_search') {
              result = await webSearchTool(args)
            }
            else if (name === 'web_fetch') {
              result = await webFetchTool(args)
            }
            else if (name === 'ask_owner') {
              result = await askOwnerTool(cfg, args)
            }
            else if (name === 'qq_save_result') {
              const content = String(args.content ?? '')
              result = content
                ? saveTextResult(String(args.name ?? 'note'), content)
                : { ok: false, error: 'qq_save_result 需要 content' }
            }
            else result = { ok: false, error: `unknown tool ${name}` }
          }
          catch (error) { result = { ok: false, error: String(error).slice(0, 200) } }
          messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) })
        }
        // Group chatter: at most two bubbles per batch. After the first send we nudge her to stop,
        // and after the second we cut the loop so she cannot machine-gun a 3rd/4th bubble.
        if (convo.type === 'group' && sentAny) {
          if (round >= 1) break
          messages.push({ role: 'user', content: '（你这轮已经发过一条了。真有非说不可、且不跟刚才重复的一句就再说一条；否则到此为止，别再说话。）' })
        }
        continue
      }
      const rawContent = String(msg.content ?? '').trim()
      const content = sanitizeOutgoing(rawContent)
      if (rawContent && !content)
        logExchange({ event: 'tool-leak-blocked', convo: convo.key, where: 'content-fallback', preview: rawContent.slice(0, 200) })
      if (content && !sentAny && !silent) {
        const audit = engineer ? null : await track3Audit(creds, cfg, convo, content, 'content-fallback', batchText)
        let finalText = !audit || audit.pass ? content : audit.text
        if (!finalText) {
          logExchange({ event: 'skip', stage: String(audit?.reason ?? '').includes('humanlike') ? 'humanlike' : 'track3', convo: convo.key, where: 'content-fallback', reason: audit?.reason ?? 'blocked', preview: content.slice(0, 160) })
        }
        else {
          const fact = await verifyOutgoingClaims(finalText, convo, cfg)
          finalText = fact.text
          const ids = await sendText(convo, cfg, finalText)
          sentAny = sentAny || ids.length > 0
          lastSent = finalText
        }
      }
      break
    }
    if (sentAny && convo.type === 'group') noteBotSpoke(convo.id)
    if (sentAny && !engineer && !proactive) noteAutoReply(convo, directed)
    logExchange({ event: proactive ? 'proactive-done' : 'reply-done', convo: convo.key, incoming: batchText.slice(0, 300), sent: sentAny, silent, profile: profile ? 1 : 0, memoryTurns: Math.min(3, Math.ceil(convo.context.length / 2)), replyPreview: lastSent.slice(0, 200), directed, autoReplyCount: convo.autoReplyCount, track1: track1Verdict?.reason ?? null, track2Model: cfg.tracks.draft, track3Model: 'deterministic' })
  }
  catch (error) {
    logExchange({ event: 'batch-error', convo: convo.key, incoming: batchText.slice(0, 200), error: String(error).slice(0, 300) })
    log('batch failed:', String(error))
  }
  finally {
    convo.processing = false
  }
}

/** Owner-only slash commands, handled before the model sees the message. */
const mutedConvos = new Set<string>()
const startedAt = Date.now()

async function handleCommand(convo: Convo, cfg: QqOnebotConfig, text: string, replyToId?: any): Promise<boolean> {
  const cmd = text.trim()
  if (!cmd.startsWith('/')) return false
  const [rawName, ...rest] = cmd.slice(1).split(/\s+/)
  const name = rawName.toLowerCase()
  const arg = rest.join(' ').trim()
  const reply = (s2: string) => sendText(convo, cfg, s2, replyToId)
  logExchange({ event: 'owner-command', convo: convo.key, cmd: name, arg: arg.slice(0, 80) })
  switch (name) {
    case 'help':
      await reply('可用命令：\n/help 帮助\n/status 运行状态\n/summary 总结最近这段聊天\n/stop 在当前会话闭嘴\n/resume 恢复说话\n/draw <描述> 画一张图\n/say <文字> 让我原样说一句\n/farm 看星露谷执行器状态')
      return true
    case 'status': {
      const up = Math.round((Date.now() - startedAt) / 60000)
      const st = await refreshStickers(cfg).catch(() => [])
      await reply('在线，已运行 ' + up + ' 分钟。\n模型：' + (cfg.model || '默认') + '；思考：' + (cfg.thinking ? '开' : '关') + '\n表情库：' + st.length + ' 张（' + st.filter(x => x.desc).length + ' 张认识）\n已记录历史：' + readHistory(Date.now() - 7 * 200000006).length + ' /7天\n当前会话未读：' + convo.unread.length + ' 条；本会话 ' + (mutedConvos.has(convo.key) ? '已静音' : '正常说话'))
      return true
    }
    case 'summary': {
      const rows = readHistory(Date.now() - 6 * 3600000).filter(r => r.convo === convo.key).slice(-40)
      if (!rows.length) { await reply('最近 6 小时这个会话没聊什么。'); return true }
      const transcript = rows.map(r => r.nick + '：' + r.text).join('\n')
      const creds = loadBrainCreds()
      const msg = await callModel(creds, cfg, [
        { role: 'system', content: '你在帮主人回顾群聊。用中文,分3-6 条要点每条一行，别加评论' },
        { role: 'user', content: transcript },
      ], 500, false).catch(() => null)
      await reply(msg?.content ? String(msg.content).slice(0, 800) : '总结失败了，可能是模型超时。')
      return true
    }
    case 'stop': {
      mutedConvos.add(convo.key)
      await reply('好，这个会话我先闭嘴。要恢复说话发 /resume。')
      return true
    }
    case 'resume': {
      mutedConvos.delete(convo.key)
      await reply('回来了。')
      return true
    }
    case 'draw': {
      if (!arg) { await reply('要画什么？/draw 一只在海边啃西瓜的鲸鱼'); return true }
      const ok = await drawAndSend(convo, cfg, arg)
      if (!ok) await reply('画失败了，可能是画图服务卡住，等会儿再试。')
      return true
    }
    case 'say': {
      if (arg) await reply(arg)
      return true
    }
    case 'farm': {
      if (!farmControl) {
        await reply('执行器控制通道未就绪（桌面应用没有注入口）。')
        return true
      }
      const out = await farmControl.call('status', {})
      logExchange({ event: 'farm-command', ok: out.ok, text: out.text.slice(0, 300) })
      await reply(out.ok ? `执行器状态：${out.text}` : `查询执行器失败：${out.text}`)
      return true
    }
    default:
      await reply('没这个命令。发 /help 看可用的。')
      return true
  }
}

/** Ops hook: write "private:100000004|/help" (or a JSON spec) into
 * SELFTEST_COMMAND to run a synthetic owner message through the exact onMessage
 * path. JSON form lets replying to a message and dry-run the whole reply chain:
 * {"target":"private:100000004","text":"你看这句","replyTo":-1001043709,"dryRun":true}
 * — used to verify quote resolution + 「承认自己说过的话」 end to end without
 * touching the owner's phone (nothing is sent to OneBot in dryRun mode). */
const SELFTEST_COMMAND = 'C:\\tmp\\airi-qq-onebot\\selftest-command.txt'
let commandSelfTestRunning = false

interface CommandSelfTestSpec { target: string, text: string, replyTo?: string, dryRun?: boolean, nick?: string, userId?: number }

async function runCommandSelfTest(): Promise<void> {
  if (commandSelfTestRunning) return
  try {
    if (!existsSync(SELFTEST_COMMAND)) return
    const raw = readFileSync(SELFTEST_COMMAND, 'utf8').trim()
    writeFileSync(SELFTEST_COMMAND, '', 'utf8')
    if (!raw) return
    let spec: CommandSelfTestSpec
    if (raw.startsWith('{')) {
      let parsed: any
      try { parsed = JSON.parse(raw) }
      catch (error) { logExchange({ event: 'command-selftest-failed', error: 'bad json: ' + String(error).slice(0, 120) }); return }
      spec = {
        target: String(parsed.target ?? ''),
        text: String(parsed.text ?? parsed.message ?? ''),
        replyTo: parsed.replyTo ?? parsed.replyToMessageId ?? parsed.replyId,
        dryRun: Boolean(parsed.dryRun ?? parsed.dry_run),
        nick: parsed.nick ? String(parsed.nick) : undefined,
        userId: parsed.userId === undefined ? undefined : Number(parsed.userId),
      }
    }
    else {
      const [target, ...rest] = raw.split('|')
      spec = { target, text: rest.join('|') }
    }
    const [kind, idStr] = spec.target.split(':')
    const id = Number(idStr)
    if (!kind || !id || !spec.text) {
      logExchange({ event: 'command-selftest-failed', error: 'bad spec', raw: raw.slice(0, 160) })
      return
    }
    const cfg = getConfig()
    commandSelfTestRunning = true
    const rid = String(spec.replyTo ?? '').trim()
    const hasReply = /^-?[1-9]\d*$/.test(rid)
    logExchange({ event: 'command-selftest-start', target: spec.target, text: spec.text.slice(0, 80), replyTo: hasReply ? rid : null, dryRun: Boolean(spec.dryRun) })
    const segments: any[] = []
    if (hasReply) segments.push({ type: 'reply', data: { id: rid } })
    segments.push({ type: 'text', data: { text: spec.text } })
    const ev: any = {
      post_type: 'message',
      message_type: kind === 'group' ? 'group' : 'private',
      self_id: cfg.selfId,
      user_id: spec.userId ?? cfg.ownerId,
      message_id: Date.now() % 1000000,
      raw_message: (hasReply ? `[CQ:reply,id=${rid}]` : '') + spec.text,
      message: segments,
      sender: { nickname: spec.nick ?? 'owner', card: spec.nick ?? 'owner' },
    }
    if (kind === 'group') ev.group_id = id
    if (spec.dryRun) {
      const convo = getConvo(kind === 'group' ? 'group' : 'private', id)
      convo.autoReplyCount = 0
      convo.lastReplyAt = 0
      const sink: string[] = []
      dryRunSink = sink
      try {
        await onMessage(ev)
        await new Promise(r => setTimeout(r, Math.max(1500, cfg.batchWindowMs + 500)))
        for (let i = 0; i < 60 && convo.processing; i++) await new Promise(r => setTimeout(r, 500))
        const rec = { ts: new Date().toISOString(), kind: 'command-selftest', target: spec.target, text: spec.text, replyTo: hasReply ? rid : null, replies: sink }
        try { appendFileSync(SELFTEST_REPLY_OUT, JSON.stringify(rec) + '\n') }
        catch (error) { logExchange({ event: 'command-selftest-write-failed', error: String(error).slice(0, 160) }) }
        logExchange({ event: 'command-selftest-done', target: spec.target, dryRun: true, bubbles: sink.length, replies: sink })
      }
      finally { dryRunSink = null }
      return
    }
    await onMessage(ev)
    logExchange({ event: 'command-selftest-done', target: spec.target, dryRun: false })
  }
  catch (error) { logExchange({ event: 'command-selftest-failed', error: String(error).slice(0, 160) }) }
  finally { commandSelfTestRunning = false }
}

/** Ops hook: prove the「已加群/已发言」事实校验真的会拦。Write JSON
 * {"convo":"group:200000001","text":"我已经在这个群里发过言了"} into
 * SELFTEST_FACT; the result (input -> fixed + violations) lands in exchanges. */
const SELFTEST_FACT = 'C:\\tmp\\airi-qq-onebot\\selftest-fact.txt'

async function runFactSelfTest(cfg: QqOnebotConfig): Promise<void> {
  try {
    if (!existsSync(SELFTEST_FACT)) return
    const raw = readFileSync(SELFTEST_FACT, 'utf8').trim()
    writeFileSync(SELFTEST_FACT, '', 'utf8')
    if (!raw) return
    const spec = JSON.parse(raw)
    const [kind, idStr] = String(spec?.convo ?? 'group:200000001').split(':')
    const convo = getConvo(kind === 'group' ? 'group' : 'private', Number(idStr) || cfg.ownerId)
    const input = String(spec?.text ?? '').trim()
    if (!input) return
    const result = await verifyOutgoingClaims(input, convo, cfg)
    logExchange({ event: 'fact-selftest', convo: convo.key, input, fixed: result.text, blocked: result.blocked, violations: result.violations })
  }
  catch (error) { logExchange({ event: 'fact-selftest-failed', error: String(error).slice(0, 160) }) }
}

/** Ops hook: drop any text into COMPACT_SELFTEST to prove the rolling context
 * compaction actually works (>40 lines -> digest) without waiting for a real
 * conversation to grow that long. Uses a throwaway conversation key. */
const COMPACT_SELFTEST = 'C:\\tmp\\airi-qq-onebot\\selftest-compact.txt'

async function runCompactSelfTest(cfg: QqOnebotConfig) {
  try {
    if (!existsSync(COMPACT_SELFTEST)) return
    const flag = readFileSync(COMPACT_SELFTEST, 'utf8').trim()
    writeFileSync(COMPACT_SELFTEST, '', 'utf8')
    if (!flag) return
    const convo = getConvo('private', 1000001)
    convo.context.length = 0
      const topics = ['下雨天在农场收蓝莓', '晚饭吃什么', '矿洞 80 层的火水晶', '群里消息太吵想安静会儿', '明天去镇上买种子']
    for (let i = 1; i <= 45; i++) {
        convo.context.push({ speaker: i % 2 ? '主人' : '你', text: '第' + i + '条：' + topics[i % topics.length] + '，随口聊两句。' })
    }
    logExchange({ event: 'compact-selftest-start', convo: convo.key, lines: convo.context.length })
    await compactContext(convo, cfg)
    logExchange({ event: 'compact-selftest-done', convo: convo.key, lines: convo.context.length, summary: convo.summary.slice(0, 240) })
  }
  catch (error) { logExchange({ event: 'compact-selftest-failed', error: String(error).slice(0, 160) }) }
}
/** Ops hook: write JSON `{"tag":"before","runs":5,"prompts":["在干嘛","大肥鱼"]}`
 * into SELFTEST_REPLY and the REAL reply path (persona / tracks / audit / memory)
 * runs with sendText in dry-run mode, appending each generated reply bubble to
 * SELFTEST_REPLY_OUT as one JSONL record. Nothing is sent to OneBot. */
const SELFTEST_REPLY = 'C:\\tmp\\airi-qq-onebot\\selftest-reply.txt'
const SELFTEST_REPLY_OUT = 'C:\\tmp\\airi-qq-brain\\selftest-replies.jsonl'
let replySelfTestRunning = false

async function runReplySelfTest(cfg: QqOnebotConfig) {
  if (replySelfTestRunning) return
  if (!existsSync(SELFTEST_REPLY)) return
  let spec: any = null
  try {
    const raw = readFileSync(SELFTEST_REPLY, 'utf8').trim()
    writeFileSync(SELFTEST_REPLY, '', 'utf8')
    if (!raw) return
    spec = JSON.parse(raw)
  }
  catch (error) { logExchange({ event: 'reply-selftest-bad-spec', error: String(error).slice(0, 160) }); return }
  const prompts: string[] = Array.isArray(spec?.prompts) ? spec.prompts.map((s: any) => String(s)).filter(Boolean) : []
  const runs = Math.max(1, Math.min(10, Number(spec?.runs ?? 5)))
  const tag = String(spec?.tag ?? 'run')
  if (!prompts.length) return
  replySelfTestRunning = true
  logExchange({ event: 'reply-selftest-start', tag, prompts, runs })
  let done = 0
  try {
    for (const prompt of prompts) {
      for (let i = 0; i < runs; i++) {
        const convo = getConvo('private', 1000001)
        convo.context.length = 0
        convo.summary = ''
        convo.unread.length = 0
        convo.buffer.length = 0
        convo.autoReplyCount = 0
        convo.lastReplyAt = 0
        convo.wakeDirected = true
        convo.wakeTriggers = { ownerHit: true }
        // spec.context：给这一轮垫一段「已有的对话历史」（含她自己的话），
        // 用来验证 role=assistant 的恢复是否让她认得自己刚说过什么。
        if (Array.isArray(spec?.context)) {
          for (const line of spec.context) {
            const content = String(line?.text ?? '').trim()
            if (content) convo.context.push({ speaker: String(line?.speaker ?? '主人'), text: content })
          }
        }
        convo.buffer.push({ nick: '主人', text: prompt, ts: Date.now(), messageId: Date.now() % 1000000 })
        const sink: string[] = []
        dryRunSink = sink
        const startedAt = Date.now()
        try { await processBatch(convo) }
        catch (error) { logExchange({ event: 'reply-selftest-run-failed', tag, prompt, run: i + 1, error: String(error).slice(0, 240) }) }
        finally { dryRunSink = null }
        done += 1
        const assistantLines = convo.context.filter(l => String(l.speaker).startsWith('你'))
        const rec = { ts: new Date().toISOString(), tag, prompt, run: i + 1, ms: Date.now() - startedAt, replies: sink, historyRoles: { turns: convo.context.length, assistantTurns: assistantLines.length, lastSelf: assistantLines.slice(-1)[0]?.text?.slice(0, 120) ?? null } }
        try { appendFileSync(SELFTEST_REPLY_OUT, JSON.stringify(rec) + '\n') }
        catch (error) { logExchange({ event: 'reply-selftest-write-failed', error: String(error).slice(0, 160) }) }
      }
    }
    // Step 3 probe: run the real 3rd-track audit on hand-made 人机腔 candidates so
    // the humanlike rewrite/silence branch has direct evidence, not just code.
    const probes: string[] = Array.isArray(spec?.toneProbe) ? spec.toneProbe.map((s: any) => String(s)).filter(Boolean) : []
    if (probes.length) {
      const creds = loadBrainCreds()
      const convo = getConvo('private', 1000001)
      for (const candidate of probes) {
        const startedAt = Date.now()
        try {
          const audit = await track3Audit(creds, cfg, convo, candidate, 'tone-probe', '测试一句人机腔')
          const rec = { ts: new Date().toISOString(), tag, kind: 'tone-probe', candidate, pass: audit.pass, text: audit.text, reason: audit.reason, ms: Date.now() - startedAt }
          appendFileSync(SELFTEST_REPLY_OUT, JSON.stringify(rec) + '\n')
          done += 1
        }
        catch (error) { logExchange({ event: 'tone-probe-failed', candidate, error: String(error).slice(0, 160) }) }
      }
    }
  }
  finally {
    replySelfTestRunning = false
    dryRunSink = null
    logExchange({ event: 'reply-selftest-done', tag, records: done })
  }
}

/** Engineer replies, read straight off the shared agent-comm ledger. Delivery
 * used to be one-way: she reported into the bus and never saw the answer unless
 * she remembered to call comm_read. Now a report brings the replies back. */
const ENGINEER_SEEN = 'C:\\tmp\\airi-qq-context\\engineer-seen.json'
const ENGINEER_BUS = 'C:\\tmp\\engineer-comm\\bus.jsonl'

function readEngineerReplies(limit = 6): { id: number, ts: string, message: string }[] {
  try {
    let seen = 0
    try { seen = Number(JSON.parse(readFileSync(ENGINEER_SEEN, 'utf8'))?.lastId ?? 0) || 0 } catch { seen = 0 }
    const lines = readFileSync(ENGINEER_BUS, 'utf8').split(/\r?\n/).filter(Boolean)
    const out: { id: number, ts: string, message: string }[] = []
    let maxId = seen
    for (const line of lines) {
      let m: any = null; try { m = JSON.parse(line) } catch { continue }
      if (!m || typeof m.id !== 'number' || m.id <= seen) continue
      if (m.from === 'airi') continue
      if (m.to !== 'airi' && m.to !== null) continue
      if (!m.message) continue
      out.push({ id: m.id, ts: String(m.ts ?? ''), message: String(m.message).slice(0, 1500) })
      if (m.id > maxId) maxId = m.id
    }
    if (out.length) {
      try { writeFileSync(ENGINEER_SEEN, JSON.stringify({ lastId: maxId }), 'utf8') } catch { /* best effort */ }
    }
    return out.slice(-limit)
  }
  catch { return [] }
}

function engineerRepliesResult(replies: { id: number, ts: string, message: string }[]) {
  return replies.length
    ? { count: replies.length, note: '工程师回了你新消息，直接看并照做。', messages: replies.map((x) => ({ at: x.ts, text: x.message })) }
    : { count: 0, note: '已送达，暂无新回复。' }
}
async function onMessage(ev: any) {
  const cfg = getConfig()
  if (!cfg.enable) return
  const userId = Number(ev.user_id)
  if (!userId || userId === cfg.selfId) return
  let text = renderText(ev)
  // Understand spoken messages: transcribe any incoming voice (record) segment via local STT.
  const recSeg = Array.isArray(ev.message) ? ev.message.find((s: any) => s.type === 'record') : null
  if (recSeg) {
    const spoken = await transcribeRecord(recSeg, cfg)
    if (spoken) text = (text.replace('[语音]', '').trim() + ' ' + spoken).trim()
  }
  const quotedRef = await resolveQuotedRef(ev, cfg)
  if (quotedRef) {
    text = (quotePrefixOf(quotedRef) + '\n' + text).trim()
    logExchange({
      event: 'quote-resolved',
      where: `${ev.message_type}:${ev.group_id ?? userId}`,
      messageId: quotedRef.messageId,
      sender: quotedRef.sender,
      self: quotedRef.self,
      source: quotedRef.source,
      preview: quotedRef.text.slice(0, 160),
    })
  }
  // Merged forwards and videos used to arrive as bare placeholders; expand them first.
  text = await enrichSegments(ev, cfg, text)
  // She cannot see pictures: turn every incoming image into a text description
  // (vision model, cached by content hash) and fold it into the text she reads.
  // Done before the wake decision so group pictures also land in context/history.
  const groupIdMaybe = Number(ev.group_id ?? 0)
  const inScope = ev.message_type === 'private'
    ? (!cfg.privateAllowList.length || cfg.privateAllowList.includes(userId))
    : (ev.message_type === 'group' && cfg.whitelistGroups.includes(groupIdMaybe))
  const imageSegs = inScope && Array.isArray(ev.message) ? ev.message.filter((s: any) => s.type === 'image') : []
  if (imageSegs.length) {
    try {
      const descs = await describeImages(imageSegs, cfg)
      if (descs.length) {
        const block = descs.map((d, i) => `[图片${descs.length > 1 ? i + 1 : ''}内容] ${d}`).join('\n')
        text = `${text.replace(/\[图片\]/g, '').trim()}\n${block}`.trim()
      }
      else {
        text = `${text.trim()}\n[图片内容] （这张图我没能看清，可能是格式不支持或下载失败，可以让对方再发一次）`.trim()
      }
    }
    catch (error) { logExchange({ event: 'image-enrich-failed', error: String(error).slice(0, 140) }) }
  }
  if (!text) return
  const imageUrls = imageSegs
    .map((seg: any) => String(seg?.data?.url || seg?.data?.file || ''))
    .filter((u: string) => u.startsWith('http://') || u.startsWith('https://'))
    .slice(0, 4)
  const quoteText = quotedRef ? `引用 ${quotedRef.sender}：${quotedRef.text}`.slice(0, 200) : undefined
  // Image memory: keep the picture itself, not only the vision caption.
  if (imageUrls.length) {
    const desc = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'QQ 图片'
    void fetch('http://127.0.0.1:18800/memory/image', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: imageUrls[0],
        description: desc,
        body: `来自 ${ev.message_type === 'group' ? '群' : '私聊'} ${ev.group_id || userId}（${ev.sender?.card || ev.sender?.nickname || userId}）`,
        importance: 5,
      }),
    }).catch(() => {})
  }
  const raw = String(ev.raw_message ?? '')
  const nick = ev.sender?.card || ev.sender?.nickname || String(userId)

  let wake = false
  let convo: Convo
  if (ev.message_type === 'private') {
    if (cfg.privateAllowList.length && !cfg.privateAllowList.includes(userId)) return
    convo = getConvo('private', userId)
    wake = true
    convo.wakeDirected = true
    convo.wakeTriggers = { private: true }
  }
  else if (ev.message_type === 'group') {
    const groupId = Number(ev.group_id)
    if (!cfg.whitelistGroups.includes(groupId)) return
    convo = getConvo('group', groupId)
    const atBot = (Array.isArray(ev.message) && ev.message.some((s: any) => s.type === 'at' && String(s.data?.qq) === String(cfg.selfId)))
      || raw.includes(`[CQ:at,qq=${cfg.selfId}]`)
    const nameHit = cfg.names.some(n => raw.includes(n))
    const kwHit = cfg.keywords.some(k => raw.includes(k))
    const ownerHit = cfg.replyToOwnerInGroup && userId === cfg.ownerId
    const probHit = cfg.groupProbability > 0 && Math.random() < cfg.groupProbability
    const observeOnly = cfg.observeGroups.includes(groupId)
    wake = observeOnly ? atBot : (atBot || nameHit || kwHit || ownerHit || probHit)
    // 三轨制用：这一轮是冲她来的吗（决定轮数重置、第 1 轨的输入信号）。
    convo.wakeDirected = atBot || nameHit || kwHit
    convo.wakeTriggers = { atBot, nameHit, kwHit, ownerHit, probHit }
    if (wake) logExchange({ event: 'wake', convo: convo.key, userId, nick, triggers: { atBot, nameHit, kwHit, ownerHit, probHit }, preview: text.slice(0, 120) })
  }
  else return

  // A running ask_owner takes the owner's next private message as its answer.
  if (ev.message_type === 'private' && Number(userId) === Number(cfg.ownerId) && resolvePendingAsk(text)) {
    appendHistory({ ts: Date.now(), convo: convo.key, type: 'private', id: convo.id, userId, nick, text: text.slice(0, 400), images: imageUrls, quote: quoteText })
    return
  }

  // Owner slash commands: no model turn, direct answer.
  if (userId === cfg.ownerId && text.trim().startsWith('/')) {
    const handled = await handleCommand(convo, cfg, text, ev.message_id).catch(() => false)
    if (handled) {
      appendHistory({ ts: Date.now(), convo: convo.key, type: ev.message_type === 'group' ? 'group' : 'private', id: convo.id, userId, nick, text: text.slice(0, 400), images: imageUrls, quote: quoteText })
      return
    }
  }
  if (mutedConvos.has(convo.key) && userId !== cfg.ownerId) {
    convo.unread.push({ nick, text, ts: Date.now(), messageId: Number(ev.message_id) })
    if (convo.unread.length > 60) convo.unread.splice(0, convo.unread.length - 60)
    return
  }
  convo.context.push({ speaker: nick, text })
  if (convo.context.length > CONTEXT_MAX) convo.context.splice(0, convo.context.length - CONTEXT_MAX)
  if (ev.message_type === 'group') noteHuman(Number(ev.group_id))
  appendHistory({ ts: Date.now(), convo: convo.key, type: ev.message_type === 'group' ? 'group' : 'private', id: convo.id, userId, nick, text: text.slice(0, 400), images: imageUrls, quote: quoteText })
  convo.unread.push({ nick, text, ts: Date.now(), messageId: Number(ev.message_id) })
  if (convo.unread.length > 60) convo.unread.splice(0, convo.unread.length - 60)
  const waiter = waiters.get(convo.key)
  if (waiter) waiter(convo.unread.splice(0))

  if (!wake) return
  if (inQuietHours(cfg)) { logExchange({ event: 'quiet-skip', convo: convo.key }); return }
  if (!rateOk(cfg)) { logExchange({ event: 'rate-limited-wake', convo: convo.key }); return }
  convo.buffer.push({ nick, text, ts: Date.now(), messageId: Number(ev.message_id ?? 0) })
  if (!convo.timer) convo.timer = setTimeout(() => void processBatch(convo), cfg.batchWindowMs)
}

// ---------------------------------------------------------------------------
// WS client with reconnect + watchdog
// ---------------------------------------------------------------------------
let ws: WebSocket | null = null
let stopped = true
let backoffMs = 3000
let lastEventTs = Date.now()
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let watchdogTimer: ReturnType<typeof setInterval> | null = null
let identityTimer: ReturnType<typeof setInterval> | null = null

function connectWs() {
  if (stopped) return
  const cfg = getConfig()
  try {
    ws = new WebSocket(`${cfg.wsUrl}/?access_token=${encodeURIComponent(cfg.token)}`)
  }
  catch (error) {
    log('ws construct failed:', String(error))
    scheduleReconnect()
    return
  }
  ws.onopen = () => {
    backoffMs = 3000
    lastEventTs = Date.now()
    log('ws connected')
    logExchange({ event: 'ws-open' })
    void verifyIdentity(getConfig())
  }
  ws.onmessage = (ev: any) => {
    lastEventTs = Date.now()
    let j: any
    try { j = JSON.parse(String(ev.data)) } catch { return }
    if (j.post_type === 'meta_event') return
    if (j.post_type === 'message') {
      onMessage(j).catch((error: any) => log('onMessage error:', String(error)))
    }
    else if (j.post_type === 'notice') {
      onNotice(j).catch((error: any) => log('onNotice error:', String(error)))
    }
    else if (j.post_type === 'request') {
      onRequest(j).catch((error: any) => log('onRequest error:', String(error)))
    }
  }
  ws.onclose = () => {
    logExchange({ event: 'ws-close' })
    if (!stopped) scheduleReconnect()
  }
  ws.onerror = () => { /* close event follows */ }
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return
  log(`ws reconnecting in ${backoffMs}ms`)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectWs()
  }, backoffMs)
  backoffMs = Math.min(backoffMs * 2, 30000)
}

// ---------------------------------------------------------------------------
// Reminders: a tiny persisted schedule so "明早七点叫我" survives memory drift.
// The tick runs in the app process, so it fires even when nobody is chatting.
// ---------------------------------------------------------------------------
const REMINDER_FILE = 'C:\\tmp\\airi-qq-onebot\\reminders.json'
const REMINDER_DIR = 'C:\\tmp\\airi-qq-onebot'

interface ReminderItem {
  id: string
  at: number
  text: string
  convoKey: string
  convoType: 'group' | 'private'
  convoId: number
  createdAt: number
  firedAt?: number
}

let reminderTimer: ReturnType<typeof setInterval> | null = null

function readReminders(): ReminderItem[] {
  try {
    const raw = readFileSync(REMINDER_FILE, 'utf8').trim()
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is ReminderItem =>
      Boolean(item) && typeof (item as ReminderItem).at === 'number' && typeof (item as ReminderItem).text === 'string')
  }
  catch {
    return []
  }
}

function writeReminders(list: ReminderItem[]): void {
  try {
    mkdirSync(REMINDER_DIR, { recursive: true })
    writeFileSync(REMINDER_FILE, `${JSON.stringify(list, null, 2)}\n`, 'utf8')
  }
  catch (error) {
    logExchange({ event: 'reminder-write-failed', error: String(error).slice(0, 120) })
  }
}

function formatReminderAt(at: number): string {
  const d = new Date(at)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${d.getMonth() + 1}-${d.getDate()} ${hh}:${mm}`
}

/** Accepts `+30m`, `2h`, `90s`, `07:30` (today, or tomorrow when past), `2026-11-20 07:30`. */
function parseReminderAt(raw: string): number {
  const text = raw.trim()
  if (!text) return 0
  const relative = /^\+?(\d+)\s*(s|m|h|d)$/i.exec(text)
  if (relative) {
    const amount = Number(relative[1])
    const unit = relative[2].toLowerCase()
    const unitMs = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 200000006
    return Date.now() + amount * unitMs
  }
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text)
  if (clock) {
    const d = new Date()
    d.setHours(Number(clock[1]), Number(clock[2]), 0, 0)
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  const absolute = new Date(text.replace(' ', 'T'))
  return Number.isNaN(absolute.getTime()) ? 0 : absolute.getTime()
}

function reminderAdd(convo: Convo, args: Record<string, unknown>): Record<string, unknown> {
  const text = String(args.text ?? '').trim()
  const at = parseReminderAt(String(args.at ?? ''))
  if (!text) return { ok: false, error: 'reminder_add 需要 text' }
  if (!at) return { ok: false, error: '时间看不懂。用 +30m / 2h / 07:30 / 2026-11-20 07:30 这几种写法。' }
  const list = readReminders()
  const item: ReminderItem = {
    id: `r-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    at,
    text,
    convoKey: convo.key,
    convoType: convo.type === 'group' ? 'group' : 'private',
    convoId: convo.id,
    createdAt: Date.now(),
  }
  list.push(item)
  writeReminders(list)
  logExchange({ event: 'reminder-add', convo: convo.key, at: item.at, text: text.slice(0, 80) })
  return { ok: true, id: item.id, at: formatReminderAt(at), inMinutes: Math.max(1, Math.round((at - Date.now()) / 60000)), text }
}

// ---------------------------------------------------------------------------
// Capability tiers, web access, structured questions and result files.
// The owner wants the same upgrades for her QQ self that the executor got:
// look things up online, ask the owner instead of guessing, and keep long
// output in a file instead of blowing up the context window.
// ---------------------------------------------------------------------------

type RiskLevel = 'read' | 'write' | 'danger'

/**
 * Every QQ tool, classified. Anything missing falls back to `danger`, so a new
 * tool cannot silently gain permissions by being added to `TOOLS` only.
 */
const TOOL_RISK: Record<string, RiskLevel> = {
  qq_list_groups: 'read',
  qq_get_group_history: 'read',
  qq_peek_group: 'read',
  qq_search_history: 'read',
  qq_get_unread: 'read',
  qq_list_stickers: 'read',
  qq_recall_image: 'read',
  qq_read_engineer: 'read',
  engineer_pending: 'read',
  reminder_list: 'read',
  farm_status: 'read',
  farm_goals: 'read',
  farm_cache_stats: 'read',
  web_search: 'read',
  web_fetch: 'read',
  qq_send_message: 'write',
  qq_send_image: 'write',
  qq_send_sticker: 'write',
  qq_recall_message: 'write',
  qq_stay_silent: 'write',
  qq_mark_read: 'write',
  qq_sticker_note: 'write',
  qq_collect_sticker: 'write',
  qq_report_to_engineer: 'write',
  reminder_add: 'write',
  reminder_cancel: 'write',
  qq_save_result: 'write',
  qq_send_voice: 'write',
  qq_draw_image: 'danger',
  desktop_notify: 'danger',
  ask_owner: 'danger',
  farm_start: 'danger',
  farm_stop: 'danger',
  farm_goal_add: 'danger',
  farm_goal_update: 'danger',
}

function checkToolPermission(name: string | undefined, convo: Convo, cfg: QqOnebotConfig): Record<string, unknown> | null {
  const tool = String(name ?? '')
  const level = TOOL_RISK[tool] ?? 'danger'
  if (level === 'read') {
    return null
  }
  if (cfg.allowWrite === false) {
    logExchange({ event: 'perm-denied', tool, level, reason: 'allowWrite=false' })
    return { ok: false, error: '主人现在把动手的权限关了，我只能查、不能做。' }
  }
  if (level === 'danger') {
    const ownerPrivate = convo.type === 'private' && Number(convo.id) === Number(cfg.ownerId)
    if (!ownerPrivate) {
      logExchange({ event: 'perm-denied', tool, level, reason: 'not-owner-private' })
      return { ok: false, error: '这个操作只有在主人私聊里让我做才行。' }
    }
  }
  return null
}

const RESULT_DIR = 'C:\\tmp\\airi-qq-results'

function safeFilePart(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^\w\u4E00-\u9FA5-]/g, '').slice(0, 40)
  return cleaned || fallback
}

function resultStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
}

function saveResult(tool: string, payload: unknown): string {
  try {
    mkdirSync(RESULT_DIR, { recursive: true })
    const file = join(RESULT_DIR, `${safeFilePart(tool, 'result')}-${resultStamp()}-${Math.random().toString(36).slice(2, 6)}.json`)
    writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8')
    return file
  }
  catch (error) {
    logExchange({ event: 'save-result-failed', tool, error: String(error).slice(0, 120) })
    return ''
  }
}

function saveTextResult(name: string, content: string): Record<string, unknown> {
  try {
    mkdirSync(RESULT_DIR, { recursive: true })
    const file = join(RESULT_DIR, `${safeFilePart(name, 'note')}-${resultStamp()}.txt`)
    writeFileSync(file, content, 'utf8')
    logExchange({ event: 'save-result', name: safeFilePart(name, 'note'), bytes: content.length })
    return { ok: true, path: file, bytes: content.length }
  }
  catch (error) {
    return { ok: false, error: `写文件失败：${String(error).slice(0, 120)}` }
  }
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase()
  if (h === 'localhost' || h === '::1' || h === '[::1]' || h === '0.0.0.0') {
    return true
  }
  if (h.endsWith('.local') || h.endsWith('.internal')) {
    return true
  }
  return /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

async function webSearchTool(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const query = String(args.query ?? '').trim()
  if (!query) {
    return { ok: false, error: 'web_search 需要 query' }
  }
  const max = Math.min(10, Math.max(1, Number(args.limit ?? 5)))
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AIRI-QQ/1.0)' },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      logExchange({ event: 'web-tool', tool: 'web_search', ok: false, status: res.status })
      return { ok: false, error: `搜索接口返回 ${res.status}，这次没搜到。` }
    }
    const data = await res.json() as Record<string, unknown>
    const results: Array<{ title: string, url: string, snippet: string }> = []
    const abstract = String(data.AbstractText ?? '').trim()
    if (abstract) {
      results.push({
        title: String(data.Heading ?? query).slice(0, 80),
        url: String(data.AbstractURL ?? '').trim(),
        snippet: abstract.slice(0, 300),
      })
    }
    const walk = (topics: unknown, depth: number): void => {
      if (depth > 2 || !Array.isArray(topics)) {
        return
      }
      for (const entry of topics) {
        if (results.length >= max) {
          return
        }
        const item = entry as Record<string, unknown>
        if (Array.isArray(item.Topics)) {
          walk(item.Topics, depth + 1)
          continue
        }
        const text = String(item.Text ?? '').trim()
        if (!text) {
          continue
        }
        results.push({
          title: text.split(' - ')[0].slice(0, 80),
          url: String(item.FirstURL ?? '').trim(),
          snippet: text.slice(0, 300),
        })
      }
    }
    walk(data.RelatedTopics, 0)
    if (!results.length) {
      logExchange({ event: 'web-tool', tool: 'web_search', ok: false, reason: 'empty' })
      return { ok: false, error: '这个查询没有拿到结果。别编造，换个说法再搜，或者直接说不知道。' }
    }
    logExchange({ event: 'web-tool', tool: 'web_search', ok: true, count: results.length })
    return { ok: true, source: 'duckduckgo', results: results.slice(0, max) }
  }
  catch (error) {
    logExchange({ event: 'web-tool', tool: 'web_search', ok: false })
    return { ok: false, error: `搜索失败（可能网络不通）：${String(error).slice(0, 120)}` }
  }
}

async function webFetchTool(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const raw = String(args.url ?? '').trim()
  let target: URL
  try {
    target = new URL(raw)
  }
  catch {
    return { ok: false, error: '这个网址不合法，要带 http:// 或 https://。' }
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return { ok: false, error: '只能读 http/https 的网页。' }
  }
  if (isPrivateHost(target.hostname)) {
    logExchange({ event: 'web-tool', tool: 'web_fetch', ok: false, reason: 'private-host' })
    return { ok: false, error: `不读内网或本机地址（${target.hostname}）。` }
  }
  try {
    const res = await fetch(target.toString(), {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AIRI-QQ/1.0)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    })
    const type = String(res.headers.get('content-type') ?? '')
    if (!/^(?:text\/html|text\/plain|application\/(?:json|xml|xhtml\+xml|rss\+xml|atom\+xml))/i.test(type)) {
      logExchange({ event: 'web-tool', tool: 'web_fetch', ok: false, status: res.status, type })
      return { ok: false, status: res.status, error: `这个地址不是网页文本（${type || '类型未知'}），读不了。` }
    }
    const limitBytes = 200_000
    const reader = res.body?.getReader()
    const chunks: Uint8Array[] = []
    let received = 0
    let truncated = false
    if (reader) {
      while (received < limitBytes) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (!value) {
          continue
        }
        chunks.push(value)
        received += value.byteLength
      }
      if (received >= limitBytes && !res.bodyUsed) {
        truncated = true
        void reader.cancel().catch(() => undefined)
      }
    }
    const merged = new Uint8Array(received)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    const rawText = new TextDecoder('utf-8').decode(merged)
    const text = (/html/i.test(type) ? stripHtml(rawText) : rawText.trim()).slice(0, 6000)
    if (!text) {
      return { ok: false, status: res.status, error: '这一页没有可读的正文。' }
    }
    if (text.length > 3000) {
      const file = saveResult('web-fetch', { url: target.toString(), status: res.status, contentType: type, text })
      logExchange({ event: 'web-tool', tool: 'web_fetch', ok: true, saved: Boolean(file) })
      return {
        ok: true,
        url: target.toString(),
        status: res.status,
        contentType: type,
        truncated,
        savedTo: file || null,
        text: `${text.slice(0, 1500)}\n…（太长了，完整内容${file ? `已存到 ${file}` : '没能存下来'}；需要细节再看文件）`,
      }
    }
    logExchange({ event: 'web-tool', tool: 'web_fetch', ok: true, status: res.status })
    return { ok: true, url: target.toString(), status: res.status, contentType: type, truncated, text }
  }
  catch (error) {
    logExchange({ event: 'web-tool', tool: 'web_fetch', ok: false })
    return { ok: false, error: `打开网页失败：${String(error).slice(0, 120)}` }
  }
}

interface PendingAsk {
  resolve: (result: Record<string, unknown>) => void
  timer: ReturnType<typeof setTimeout>
}

let pendingAsk: PendingAsk | null = null

/** Called from the inbound path so the next owner private message answers a running ask_owner. */
function resolvePendingAsk(text: string): boolean {
  if (!pendingAsk) {
    return false
  }
  const { resolve, timer } = pendingAsk
  pendingAsk = null
  clearTimeout(timer)
  resolve({ ok: true, answered: true, answer: text.slice(0, 400) })
  return true
}

async function askOwnerTool(cfg: QqOnebotConfig, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const question = String(args.question ?? '').trim()
  if (!question) {
    return { ok: false, error: 'ask_owner 需要 question' }
  }
  if (!cfg.ownerId) {
    return { ok: false, error: '配置里没有 ownerId，我不知道该问谁。' }
  }
  const options = Array.isArray(args.options)
    ? args.options.map(String).map(option => option.trim()).filter(Boolean).slice(0, 6)
    : []
  const timeoutSec = Math.min(300, Math.max(10, Number(args.timeoutSec ?? 90)))
  if (pendingAsk) {
    pendingAsk.resolve({ ok: false, error: '新的提问把它顶掉了。' })
    clearTimeout(pendingAsk.timer)
    pendingAsk = null
  }
  const lines = [question]
  for (const [index, option] of options.entries()) {
    lines.push(`${index + 1}. ${option}`)
  }
  lines.push(`（回编号或直接说；${timeoutSec} 秒内不回就算没答）`)
  try {
    await obApi(cfg, 'send_private_msg', {
      user_id: cfg.ownerId,
      message: [{ type: 'text', data: { text: lines.join('\n') } }],
    })
  }
  catch (error) {
    return { ok: false, error: `问题没发出去：${String(error).slice(0, 120)}` }
  }
  logExchange({ event: 'ask-owner', question: question.slice(0, 120), options: options.length, timeoutSec })
  return await new Promise<Record<string, unknown>>((resolve) => {
    const timer = setTimeout(() => {
      if (pendingAsk && pendingAsk.timer === timer) {
        pendingAsk = null
      }
      resolve({ ok: true, answered: false, timedOut: true, note: `超过 ${timeoutSec} 秒没回，先按你的判断来，别反复问。` })
    }, timeoutSec * 1000)
    pendingAsk = { resolve, timer }
  })
}

async function reminderTick(): Promise<void> {
  if (!identityOk) return
  const list = readReminders()
  const due = list.filter(item => !item.firedAt && item.at <= Date.now())
  if (!due.length) return
  const cfg = getConfig()
  for (const item of due) {
    try {
      const action = item.convoType === 'group' ? 'send_group_msg' : 'send_private_msg'
      const message = [{ type: 'text', data: { text: `⏰ 提醒你：${item.text}` } }]
      const body = item.convoType === 'group' ? { group_id: item.convoId, message } : { user_id: item.convoId, message }
      await obApi(cfg, action, body)
      item.firedAt = Date.now()
      logExchange({ event: 'reminder-fired', convo: item.convoKey, text: item.text.slice(0, 80) })
    }
    catch (error) {
      item.firedAt = Date.now()
      logExchange({ event: 'reminder-failed', convo: item.convoKey, error: String(error).slice(0, 120) })
    }
  }
  writeReminders(list)
}

// ---------------------------------------------------------------------------
// Service lifecycle
// ---------------------------------------------------------------------------
export interface QqOnebotService {
  start: () => void
  stop: () => void
}

export function createQqOnebotService(options: { farmControl?: QqFarmControl } = {}): QqOnebotService {
  farmControl = options.farmControl
  return {
    start() {
      const cfg = getConfig()
      stopped = false
      mkdirSync(LOG_DIR, { recursive: true })
      logExchange({ event: 'start', enable: cfg.enable, selfId: cfg.selfId, wsUrl: cfg.wsUrl })
      if (!cfg.enable) { log('disabled by config'); return }
      log('starting native OneBot11 QQ client')
      void verifyIdentity(cfg)
      connectWs()
      identityTimer = setInterval(() => void verifyIdentity(getConfig()), 5 * 60 * 1000)
      watchdogTimer = setInterval(() => {
        if (stopped) return
        // Ops self-test: an operator can drop an image path in SELFTEST_FILE and the
        // very same describe pipeline runs, so vision can be verified without waiting
        // for somebody to post a picture in a group.
        void runCommandSelfTest()
        void runCompactSelfTest(getConfig())
        void runImageSelfTest(getConfig())
        void runStickerSelfTest(getConfig())
        // Step 0 — 卡变即重载：mtime 变了就清会话历史缓存，下一句用新卡起。
        maybeReloadPersona(getConfig())
        // Ops hook: replay prompts through the real reply path in dry-run mode.
        void runReplySelfTest(getConfig())
        // Ops hook: prove the「已加群/已发言」fact check blocks a hallucinated claim.
        void runFactSelfTest(getConfig())
        // Stickers without a note get taught to her one at a time, in the background.
        if (![...convos.values()].some((c: Convo) => c.processing)) void learnOneSticker(getConfig())
        // SnowLuma heartbeats arrive every few seconds; 90s silence means dead air.
        if (Date.now() - lastEventTs > 90000 && ws && ws.readyState !== WebSocket.CLOSED) {
          log('ws watchdog: no events for 90s, recycling connection')
          try { ws.close() } catch { /* ignore */ }
        }
      }, 15000)
      // Social scheduler: check once a minute whether a quiet group deserves a line.
      proactiveTimer = setInterval(() => { void proactiveTick() }, 60 * 1000)
      // Reminder scheduler: due reminders must fire even when no one is chatting.
      reminderTimer = setInterval(() => { void reminderTick() }, 30 * 1000)
    },
    stop() {
      stopped = true
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
      if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null }
      if (identityTimer) { clearInterval(identityTimer); identityTimer = null }
      if (proactiveTimer) { clearInterval(proactiveTimer); proactiveTimer = null }
      if (reminderTimer) { clearInterval(reminderTimer); reminderTimer = null }
      for (const c of convos.values()) if (c.timer) { clearTimeout(c.timer); c.timer = null }
      try { ws?.close() } catch { /* ignore */ }
      ws = null
      logExchange({ event: 'stop' })
    },
  }
}