import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { splitInlineFaceSegments } from './qq-faces'
import {
  applyRegexPipeline,
  buildPromptMessages,
  compilePromptPack,
  sanitizeSpeechText,
} from '../../../../headless-server/src/agent-core/prompt-compiler.mjs'
import {
  ensurePersonaPack,
  type CompiledPromptPack,
  type NormalizedRegexRule,
} from '../../../../headless-server/src/prompt-orchestration.mjs'
import type { ModelCooldownTracker } from './qq-protocol'

export { buildPromptMessages }

export interface QqEndpointCreds {
  baseUrl: string
  apiKey: string
  model: string
  label?: string
}

export interface QqModelAttempt {
  baseUrl: string
  apiKey: string
  model: string
  lane: 'free-gateway' | 'worker' | 'brain' | 'backup-brain'
}

export interface TurnBudgetPlan {
  tier: 'surface' | 'deep'
  longform: boolean
  maxTokens: number
  enableThinking: boolean
  reasoningEffort: 'none' | 'low' | 'medium'
  temperature: number
  frequencyPenalty: number
  presencePenalty: number
  reason: string
}

const DEEP_TRIGGER_RE = /(?:深度|认真|原理|机制|区别|为啥|为什么|怎么理解|怎么选|怎么算|怎么回事|咋回事|怎么个事|啥意思|什么意思|逻辑|思考|思维链|行情|估值|成本|财报|代码|脚本|架构|报错|Shader|Unity|VRC|Poiyomi|liltoon|星露谷|攻略|对比|展开说说|详细|评价一下|怎么看|剧情|时间线|世界观|设定)/i
const LONGFORM_TRIGGER_RE = /(?:\b\d+\s*[千kKwW万]\s*字|[几一两二三四五六七八九十]+(?:千|万)字|万字|长文|长篇(?:大论|总结|梳理|介绍)?|完整剧情|完整梳理|详细剧情|剧情(?:概要|总结|详解|梳理)|时间线梳理|从头到尾(?:讲|说|理)|详细(?:总结|概括|梳理|讲讲|介绍一下|科普|复盘)|(?:细说|展开说说|详细说说).{0,18}(?:剧情|故事|背景|设定|来龙去脉|全貌))/i
const SUBSTANTIVE_ASK_RE = /(?:到底|究竟|本质|区别在哪|值不值得|怎么判断|怎么看待|帮我分析|靠谱吗|是不是真的|真的假的)/

/** Prompt appendix activated on `deep` QQ turns so AIRI drops casual 40-char brevity and thinks clearly. */
export const DEEP_MODE_GUIDANCE = [
  '【当前处于认真/深度模式】',
  '- 对方在认真聊技术、行情、逻辑或点名让你讲深一点：解除“一两句必须收手”的短句约束，用 3~6 句把因果、权衡和明确判断讲清楚。',
  '- 先用内部推理核清概念，不懂就直接说“这块我没用过/不熟”，严禁为了凑话硬编专业名词用途。',
  '- 严禁“我深度在哪我也不知道啊”“翻翻书算不算深度”这类油滑自嘲敷衍。',
].join('\n')

/** Prompt appendix activated on explicit `longform` asks (e.g. detailed plot summary / N-thousand words). */
export const LONGFORM_MODE_GUIDANCE = [
  '【当前处于长文/详细梳理模式】',
  '- 对方明确要求长篇梳理、完整剧情总结或指定高字数：彻底解除短气泡和“别分点”约束，按「背景设定 → 主线分阶段进展 → 关键转折/人物弧光 → 结局收束」写成内容扎实、条理清晰的结构化长文。',
  '- 若对具体作品、人物或结局细节不确定，先调 `qq_tool_index({ query: "搜索" })` 解锁 `web_search` / `web_fetch` 查证后再动笔，严禁靠“等我回头查查”糊弄交卷。',
  '- 用 `qq_send_message` 传 `messages` 数组分成 4~10 条按章节/阶段划分的长段落（每段 500~1100 字），保持聪明灵动的语气；若对方要求“万字/2万字”超长篇，先一次给出高密度核心全景梳理（数千字分段交付），并在末尾说明哪一段需要继续万字级细拆，切忌凑废话水字数。',
].join('\n')

/** Classify whether a QQ turn needs `deep` reasoning + larger token headroom vs crisp `surface` banter. */
export function classifyQqTurnDifficulty(input: {
  isOwnerPrivate: boolean
  isOwnerSpeaker?: boolean
  text: string
  toolRound?: number
  recentSelf?: string[]
  baseMaxTokens?: number
}): TurnBudgetPlan {
  const clean = String(input.text ?? '').trim()
  const round = Number(input.toolRound ?? 0)
  const cap = Number.isFinite(Number(input.baseMaxTokens)) && Number(input.baseMaxTokens) > 0
    ? Number(input.baseMaxTokens)
    : 1024
  const longform = LONGFORM_TRIGGER_RE.test(clean)

  let tier: 'surface' | 'deep' = 'surface'
  let reason = 'casual-surface'

  if (longform) {
    tier = 'deep'
    reason = round > 0 ? 'longform-tool-synthesis' : 'longform-request'
  }
  else if (round > 0) {
    tier = 'deep'
    reason = 'tool-synthesis'
  }
  else if (input.isOwnerPrivate && (clean.length >= 16 || DEEP_TRIGGER_RE.test(clean) || /[?？]/.test(clean))) {
    tier = 'deep'
    reason = 'owner-private-substantive'
  }
  else if (DEEP_TRIGGER_RE.test(clean)) {
    tier = 'deep'
    reason = 'deep-keyword'
  }
  else if ((SUBSTANTIVE_ASK_RE.test(clean) && clean.length >= 14) || clean.length >= 90) {
    tier = 'deep'
    reason = 'substantive-question'
  }
  else if (input.isOwnerSpeaker && clean.length >= 24 && /[?？]/.test(clean)) {
    tier = 'deep'
    reason = 'owner-question'
  }

  const maxTokens = longform
    ? Math.min(Math.max(cap, 4096), 6144)
    : tier === 'deep'
      ? Math.min(cap, 760)
      : Math.min(cap, 340)

  const isDeep = tier === 'deep'
  return {
    tier,
    longform,
    maxTokens,
    enableThinking: isDeep,
    reasoningEffort: isDeep ? 'low' : 'none',
    temperature: isDeep ? 0.65 : 1.0,
    frequencyPenalty: isDeep ? 0 : 0.12,
    presencePenalty: isDeep ? 0 : 0.08,
    reason,
  }
}

/** Map gateway model aliases onto direct DeepSeek / backup API model names without wasting calls. */
export function mapBackupModelName(model: string, backupCreds?: QqEndpointCreds | null): string {
  const m = String(model || '').trim()
  const url = String(backupCreds?.baseUrl || '').toLowerCase()
  if (url.includes('deepseek')) {
    if (m.includes('pro') || m.includes('r1')) return 'deepseek-v4-pro'
    if (m.includes('v4.1') || m.includes('flash') || m.includes('hy4') || m === 'deepseek-chat') return 'deepseek-flash'
    if (/^(?:gpt-|o[134]-|chatgpt|claude|gemini)/i.test(m)) return 'deepseek-v4-pro'
    return backupCreds?.model || 'deepseek-chat'
  }
  return m || backupCreds?.model || 'deepseek-v4.1-flash'
}

function isWorkerRoutedModel(model: string): boolean {
  return /^(?:gpt-|o[134]-|chatgpt)/i.test(String(model || '').trim())
}

/** Normalize `-free` aliases cleanly per target gateway (`oc2api` :7864 uses `hy4-flash-free`, WorkBuddy :7863 uses `hy4flash-free`). */
export function mapFreeGatewayModelName(model: string, baseUrl = ''): string {
  const m = String(model || '').trim()
  const isO2a = /:7864(?:\/|$)/.test(String(baseUrl || '').trim())
  if (isO2a) {
    if (m === 'hy4flash-free') return 'hy4-flash-free'
    return m
  }
  if (m === 'hy4-flash-free') return 'hy4flash-free'
  return m
}

/**
 * Build ordered, deduplicated model call attempts without burning 500ms on known-limited `-free`
 * gateways when stronger worker/primary/backup endpoints are configured.
 */
export function buildQqModelAttempts(opts: {
  preferredModels: string[]
  freeGatewayUrl?: string
  freeGatewayKey?: string
  primaryCreds?: QqEndpointCreds | null
  backupCreds?: QqEndpointCreds | null
  workerCreds?: QqEndpointCreds | null
  cooldown?: ModelCooldownTracker
  allowCredsFallback?: boolean
}): QqModelAttempt[] {
  const attempts: QqModelAttempt[] = []
  const seen = new Set<string>()
  const pushUnique = (attempt: QqModelAttempt) => {
    const cleanUrl = String(attempt.baseUrl || '').replace(/\/+$/, '')
    const cleanModel = String(attempt.model || '').trim()
    if (!cleanUrl || !cleanModel) return
    const key = `${cleanUrl}|${cleanModel}`
    if (seen.has(key)) return
    if (opts.cooldown?.isCoolingDown(key)) return
    seen.add(key)
    attempts.push({ ...attempt, baseUrl: cleanUrl, model: cleanModel })
  }

  for (const rawModel of opts.preferredModels) {
    const m = String(rawModel || '').trim()
    if (!m) continue
    if (m.endsWith('-free')) {
      const targetUrl = opts.freeGatewayUrl && opts.freeGatewayKey ? opts.freeGatewayUrl : opts.primaryCreds?.baseUrl
      const targetKey = opts.freeGatewayUrl && opts.freeGatewayKey ? opts.freeGatewayKey : opts.primaryCreds?.apiKey
      if (targetUrl && targetKey) {
        const isO2a = /:7864(?:\/|$)/.test(targetUrl)
        pushUnique({
          baseUrl: targetUrl,
          apiKey: targetKey,
          model: mapFreeGatewayModelName(m, targetUrl),
          lane: isO2a ? 'free-gateway' : 'brain',
        })
        continue
      }
    }
    if (isWorkerRoutedModel(m) && opts.workerCreds?.baseUrl && opts.workerCreds?.apiKey) {
      pushUnique({ baseUrl: opts.workerCreds.baseUrl, apiKey: opts.workerCreds.apiKey, model: m, lane: 'worker' })
      if (opts.backupCreds?.baseUrl) {
        pushUnique({
          baseUrl: opts.backupCreds.baseUrl,
          apiKey: opts.backupCreds.apiKey,
          model: mapBackupModelName(m, opts.backupCreds),
          lane: 'backup-brain',
        })
      }
      continue
    }
    if (opts.primaryCreds?.baseUrl) {
      pushUnique({ baseUrl: opts.primaryCreds.baseUrl, apiKey: opts.primaryCreds.apiKey, model: m, lane: 'brain' })
    }
    if (opts.backupCreds?.baseUrl) {
      pushUnique({
        baseUrl: opts.backupCreds.baseUrl,
        apiKey: opts.backupCreds.apiKey,
        model: mapBackupModelName(m, opts.backupCreds),
        lane: 'backup-brain',
      })
    }
  }

  if (opts.allowCredsFallback !== false) {
    if (opts.workerCreds?.baseUrl && opts.workerCreds?.apiKey) {
      pushUnique({
        baseUrl: opts.workerCreds.baseUrl,
        apiKey: opts.workerCreds.apiKey,
        model: opts.workerCreds.model || 'gpt-6.2-sol',
        lane: 'worker',
      })
    }
    if (opts.primaryCreds?.baseUrl) {
      pushUnique({
        baseUrl: opts.primaryCreds.baseUrl,
        apiKey: opts.primaryCreds.apiKey,
        model: opts.primaryCreds.model || 'deepseek-v4.1-flash',
        lane: 'brain',
      })
      pushUnique({
        baseUrl: opts.primaryCreds.baseUrl,
        apiKey: opts.primaryCreds.apiKey,
        model: 'deepseek-v4.1-flash',
        lane: 'brain',
      })
    }
    if (opts.backupCreds?.baseUrl) {
      pushUnique({
        baseUrl: opts.backupCreds.baseUrl,
        apiKey: opts.backupCreds.apiKey,
        model: mapBackupModelName(opts.preferredModels[0] || opts.backupCreds.model, opts.backupCreds),
        lane: 'backup-brain',
      })
    }
  }

  return attempts
}

function normSemantic(s: string): string {
  return String(s ?? '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\uFE0F\u200D]/gu, '')
    .replace(/^(?:啊[？?]?|那我?|嗯[，,]?|哦[，,]?|哈哈+)/g, '')
    .replace(/[\s，。！？!?、,.~～…:：;；"'“”‘’()（）[\]【】]/g, '')
    .toLowerCase()
}

function toBigrams(s: string): Set<string> {
  const out = new Set<string>()
  const chars = [...s]
  if (chars.length < 2) {
    if (chars.length === 1) out.add(chars[0])
    return out
  }
  for (let i = 0; i < chars.length - 1; i++) {
    out.add(chars[i] + chars[i + 1])
  }
  return out
}

/** Character bigram overlap ratio normalized by the shorter string's bigram count (handles prefix/suffix padding). */
export function computeCharBigramOverlap(a: string, b: string): number {
  const na = normSemantic(a)
  const nb = normSemantic(b)
  if (na.length < 6 || nb.length < 6) return 0
  const ba = toBigrams(na)
  const bb = toBigrams(nb)
  if (!ba.size || !bb.size) return 0
  let common = 0
  for (const bg of ba) {
    if (bb.has(bg)) common += 1
  }
  return common / Math.min(ba.size, bb.size)
}

/** Strip trailing accidental catgirl `喵` suffix (`了喵`/`的喵` etc.) unless discussing cats. */
export function stripCatTailTick(candidate: string): string {
  const src = String(candidate ?? '').trim()
  if (!src || /(?:猫|咪|喵叫|喵星)/.test(src)) return src
  const stripped = src.replace(/([了的呀啊呢吧啦哦嘛，,。！？!?~～])喵+[！!~～。]*$/u, '$1')
  return stripped.trim()
}

const BURNED_CLICHES_RE = /(?:嘴比脑子快|硬挤出来的|超过三百字就现原形|躺平式回复正合适|没有啥高级思维链)/
const HOLLOW_COPOUT_RE = /(?:深度在哪|有没有深度).{0,10}(?:我也不知道|算不算)/
const LAZY_FILLER_RE = /^(?:确实|对呀|是啊|没错|嗯)[，,。\s]{0,3}(?:省事还快|正合适|挺合适的|没毛病|说得对)[嘛啊呀呢呗。！!]*$/
const SYMMETRIC_SLOP_RE = /(?:不是[^，,。！？\n]{2,18}[，,]\s*(?:而是|就是)[^。！？\n]{4,}|[^，,。！？\n]{2,16}(?:听着|看着)[^，,。！？\n]{1,16}[，,]\s*(?:实际|不过说句实话|说白了|其实就是|就是得)|(?:问题|关键|重点|坑)不在[^，,。！？\n]{1,14}[，,]\s*(?:就在|而在|在)[^。！？\n]{2,})/

export interface SemanticAuditResult {
  ok: boolean
  kind: 'ok' | 'repeat-self' | 'parrot' | 'hollow-copout' | 'cat-tail' | 'ai-cliche'
  fixedText?: string
  reason: string
}

/** Replace inline literary em-dash explanations (`A——B`) in casual chat with natural comma pauses. */
function normalizeCasualEmDash(text: string): string {
  if (!text.includes('——')) return text
  return text.replace(/\s*——+\s*/g, '，').replace(/^[，,]+|[，,]+$/g, '').trim()
}

/** Fast semantic anti-parrot, anti-repeat, anti-cliche check supplementing regex rules cleanly. */
export function auditQqSemanticDraft(opts: {
  candidate: string
  incoming?: string
  recentSelf: string[]
  quotedScene?: boolean
  skipRepeatSelf?: boolean
  skipParrot?: boolean
  tier?: 'surface' | 'deep'
  longform?: boolean
}): SemanticAuditResult {
  const raw = String(opts.candidate ?? '').trim()
  if (!raw) return { ok: false, kind: 'hollow-copout', reason: 'empty' }

  const casualMode = opts.tier !== 'deep' && !opts.longform
  if (casualMode && raw.includes('——')) {
    const noDash = normalizeCasualEmDash(raw)
    if (noDash && noDash !== raw) {
      const inner = auditQqSemanticDraft({ ...opts, candidate: noDash })
      if (inner.ok) {
        return { ok: false, kind: 'ai-cliche', fixedText: noDash, reason: 'stripped-casual-emdash' }
      }
      return inner
    }
  }

  // 1) Accidental trailing `喵` parroting when not discussing cats.
  const withoutCat = stripCatTailTick(raw)
  if (withoutCat !== raw && withoutCat.length >= 2) {
    // Continue validating `withoutCat` before accepting the fixed string.
    const inner = auditQqSemanticDraft({ ...opts, candidate: withoutCat })
    if (inner.ok) {
      return { ok: false, kind: 'cat-tail', fixedText: withoutCat, reason: 'stripped-cat-tail-tic' }
    }
    return inner
  }

  // 2) Self-repetition against last 12 turns (substring + bigram similarity).
  if (!opts.quotedScene && !opts.skipRepeatSelf) {
    const nc = normSemantic(raw)
    for (const prev of opts.recentSelf.slice(-12)) {
      const np = normSemantic(prev)
      if (!np || !nc) continue
      if (np === nc) return { ok: false, kind: 'repeat-self', reason: 'exact-repeat-self' }
      if (nc.length >= 8 && np.length >= 8 && (np.includes(nc) || nc.includes(np))) {
        return { ok: false, kind: 'repeat-self', reason: 'substring-repeat-self' }
      }
      if (nc.length >= 10 && np.length >= 10 && computeCharBigramOverlap(raw, prev) >= 0.62) {
        return { ok: false, kind: 'repeat-self', reason: 'bigram-repeat-self' }
      }
    }
  }

  // 3) Burned clichés & hollow self-deprecating dodges.
  if (BURNED_CLICHES_RE.test(raw) || HOLLOW_COPOUT_RE.test(raw) || /先去翻翻书算不算/.test(raw) || LAZY_FILLER_RE.test(raw)) {
    return { ok: false, kind: 'hollow-copout', reason: 'hollow-copout-or-burned-cliche' }
  }

  // 4) Casual DeepSeek symmetric explainer clichés ("A听着…实际…", "不是…而是…", "问题不在…在…").
  if (casualMode && !opts.quotedScene && SYMMETRIC_SLOP_RE.test(raw)) {
    return { ok: false, kind: 'ai-cliche', reason: 'symmetric-ai-explainer' }
  }

  // 5) Pure parroting of incoming user sentence (`>= 74%` bigram overlap with very few original chars).
  if (!opts.quotedScene && !opts.skipParrot && opts.incoming) {
    const incLines = String(opts.incoming)
      .split(/\r?\n/)
      .map(l => l.replace(/^\[\d{2}:\d{2}\][^:：]*[:：]\s*/, '').replace(/^[\u3000\s]+/, '').trim())
      .filter(l => l.length >= 10)
    for (const inc of incLines) {
      const overlap = computeCharBigramOverlap(raw, inc)
      if (overlap >= 0.74 && normSemantic(raw).length <= normSemantic(inc).length + 4) {
        return { ok: false, kind: 'parrot', reason: `parrot-incoming:${overlap.toFixed(2)}` }
      }
    }
  }

  return { ok: true, kind: 'ok', reason: 'ok' }
}

/** Local headless-data fallback when HTTP `/persona/compile` is unavailable (`:18800` or offline). */
export function compilePersonaPackLocal(headlessDataDir: string, opts: {
  userInput: string
  recentMessages?: Array<{ role: string, content: string }>
  memoriesText?: string
  userName: string
  tier?: 'surface' | 'deep'
}): CompiledPromptPack | null {
  try {
    if (!headlessDataDir || !existsSync(headlessDataDir)) return null
    const pack = ensurePersonaPack({
      dataDir: headlessDataDir,
      personaCardFile: join(headlessDataDir, 'persona-card.json'),
      worldbookFile: join(headlessDataDir, 'worldbook.json'),
      regexRulesFile: join(headlessDataDir, 'regex-rules.json'),
    })
    return compilePromptPack(pack, {
      channel: 'qq',
      userInput: opts.userInput,
      recentMessages: opts.recentMessages,
      memoriesText: opts.memoriesText,
      userName: opts.userName,
      tier: opts.tier,
    })
  }
  catch {
    return null
  }
}

/** Local regex rules reader so QQ prompt-history builder shares the exact persisted ruleset. */
export function loadPersonaRegexRulesLocal(headlessDataDir: string): NormalizedRegexRule[] {
  try {
    if (!headlessDataDir || !existsSync(headlessDataDir)) return []
    const pack = ensurePersonaPack({
      dataDir: headlessDataDir,
      personaCardFile: join(headlessDataDir, 'persona-card.json'),
      worldbookFile: join(headlessDataDir, 'worldbook.json'),
      regexRulesFile: join(headlessDataDir, 'regex-rules.json'),
    })
    return pack.regexRules || []
  }
  catch {
    return []
  }
}

/** Local headless-data fallback when HTTP `/persona/transform-output` is unavailable. */
export function applyRegexPipelineLocal(headlessDataDir: string, text: string, userName = '主人'): string {
  try {
    if (!text || !headlessDataDir || !existsSync(headlessDataDir)) return text
    const pack = ensurePersonaPack({
      dataDir: headlessDataDir,
      personaCardFile: join(headlessDataDir, 'persona-card.json'),
      worldbookFile: join(headlessDataDir, 'worldbook.json'),
      regexRulesFile: join(headlessDataDir, 'regex-rules.json'),
    })
    const res = applyRegexPipeline(text, pack.regexRules, {
      placement: 'output',
      channel: 'qq',
      userName,
      charName: pack.personaCard.name,
    })
    return res.text?.trim() ? res.text : text
  }
  catch {
    return text
  }
}

const MAX_CUTE_EMOJIS = 3
const REWRITE_CUTE_EMOJI_CAP = 2
const FAKE_AI_PREFIX_RE = /作为(?:一个|一名)?(?:AI|人工智能|语言模型|助手|机器人)[，,]?/gi
const WRITTEN_CONNECTIVE_AUDIT_RE = /(?:此外|因此|综上|综上所述|总而言之|总之|首先|其次|最后|然而|不仅如此)/
const WRITTEN_CONNECTIVE_STRIP_RE = /(?:此外|因此|综上|综上所述|总而言之|总之|首先|其次|最后|然而|不仅如此)[，,、]?/g
const STIFF_NARRATION_RE = /[（(](?:认真|叹气|摊手|点头|扶额)[）)]/gu
const BOT_BULLET_EMOJI_RE = /(?:✅|❌|📌|📝|📊|💡|🚀|🤖|⚙️|🔧|[0-9]\uFE0F?\u20E3)/gu
const CUTE_UNICODE_EMOJI_G_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]\uFE0F?/gu
const STAGE_ACTION_STAR_RE = /(?<![(（])\*[\u4E00-\u9FFFA-Za-z\s]{1,20}\*(?![)）])/g
const SENTENCE_WITH_CUTE_TAIL_RE = /(?:[^。！？!?]+(?:[。！？!?]+|\s*$))(?:\s*(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]\uFE0F?|[（(][^（）()\n]{1,18}[)）]))*/gu

/** Trim robotic bullet emojis and cap expressive Unicode emojis while keeping cute mood intact. */
function trimExcessEmojis(text: string, keep = REWRITE_CUTE_EMOJI_CAP): string {
  let kept = 0
  return text
    .replace(BOT_BULLET_EMOJI_RE, '')
    .replace(CUTE_UNICODE_EMOJI_G_RE, (m) => {
      kept += 1
      return kept <= keep ? m : ''
    })
    .replace(/\u200D+/g, '')
}

/** Check whether a QQ draft exhibits stiff AI formatting, parallel lists, or excessive emoji spam. */
export function looksMachineToneQq(text: string): string {
  const t = String(text ?? '').trim()
  if (!t) return ''
  if (FAKE_AI_PREFIX_RE.test(t)) {
    FAKE_AI_PREFIX_RE.lastIndex = 0
    return '作为AI'
  }
  if (WRITTEN_CONNECTIVE_AUDIT_RE.test(t)) return '书面连接词'
  if (STIFF_NARRATION_RE.test(t)) {
    STIFF_NARRATION_RE.lastIndex = 0
    return '僵硬旁白'
  }
  STIFF_NARRATION_RE.lastIndex = 0
  if (BOT_BULLET_EMOJI_RE.test(t)) {
    BOT_BULLET_EMOJI_RE.lastIndex = 0
    return 'emoji刷屏'
  }
  BOT_BULLET_EMOJI_RE.lastIndex = 0
  const emojiCount = (t.match(CUTE_UNICODE_EMOJI_G_RE) ?? []).length
  if (emojiCount > MAX_CUTE_EMOJIS) return 'emoji刷屏'

  const clauses = t.split(/[，,。！？!?；;\n]+/).map(s => s.trim()).filter(Boolean)
  const longs = clauses.filter(c => c.length >= 5)
  if (longs.length >= 3 && new Set(longs.map(c => c.length)).size <= 2) return '排比/罗列'
  const items = t.split(/[、；;]+/).map(s => s.trim()).filter(Boolean)
  if (items.length >= 4 && items.every(c => c.length <= 12)) return '排比/罗列'
  if (/(?:第一|其一|一是)[，,、].{0,10}(?:第二|其二|二是)/.test(t)) return '排比/罗列'
  if (/(?:总之|所以说|总结来说|总结一下)/.test(t)) return '总结句'
  return ''
}

/** Deterministically clean robotic phrasing without stripping cute tildes, kaomojis, or 1~2 emojis. */
export function rewriteMachineToneQq(candidate: string, _why: string, tier: 'surface' | 'deep' = 'surface'): string {
  let t = String(candidate ?? '')
  t = t.replace(FAKE_AI_PREFIX_RE, '')
  t = t.replace(WRITTEN_CONNECTIVE_STRIP_RE, '')
  t = t.replace(STIFF_NARRATION_RE, '')
  t = trimExcessEmojis(t, REWRITE_CUTE_EMOJI_CAP)
  t = t
    .replace(STAGE_ACTION_STAR_RE, '')
    .replace(/(^|\n)\s{0,3}#{1,6}\s+/g, '$1')
    .replace(/\*\*([^\n]{1,60}?)\*\*/g, '$1')
    .replace(/`/g, '')
  t = t.replace(/\s+/g, ' ').trim()
  const maxSentences = tier === 'deep' ? 5 : 2
  const maxChars = tier === 'deep' ? 420 : 200
  const sentences = (t.match(SENTENCE_WITH_CUTE_TAIL_RE) ?? []).map(s => s.trim()).filter(Boolean)
  if (sentences.length > maxSentences) t = sentences.slice(0, maxSentences).join('')
  t = Array.from(t.trim()).slice(0, maxChars).join('')
  if (!t) return ''
  return looksMachineToneQq(t) ? '' : t
}

export interface OutgoingFactCheckInput {
  text: string
  convoType: 'private' | 'group'
  convoId: number
  knownGroupIds: Set<number>
  groupNames: Map<number, string>
  whitelistGroups: number[]
  hasSpokenInGroup: (groupId: number) => boolean
}

export interface OutgoingFactCheckResult {
  text: string
  blocked: boolean
  violations: Array<Record<string, unknown>>
}

function mentionedGroupIdsForFactCheck(
  text: string,
  convoType: 'private' | 'group',
  convoId: number,
  groupNames: Map<number, string>,
): number[] {
  const out: number[] = []
  for (const s of text.match(/\d{6,12}/g) ?? []) {
    const id = Number(s)
    if (id) out.push(id)
  }
  for (const [id, name] of groupNames) {
    if (name && name.length >= 2 && text.includes(name) && !out.includes(id)) out.push(id)
  }
  if (convoType === 'group' && !out.includes(convoId)) out.push(convoId)
  return [...new Set(out)].slice(0, 4)
}

function detectSentenceGroupClaims(sentence: string): { claimSpeak: boolean, claimJoin: boolean, claimRead: boolean } {
  // Honest denials ("我看不到…群" / "没有加群的能力" / "没在这个群发过言") are not affirmative claims.
  const withoutHonestDenials = sentence
    .replace(/[^。！？!?\n]{0,10}白名单/g, '')
    .replace(/(?:没有|没法|不能|不会|无法|没|不)[^。！？!?\n]{0,14}(?:加入|加进|进群|加群|拉进|能力|发过言|说过话|发过消息|看到|看得到|看得见|看得着|能看)/g, '')
  const claimSpeak
    = /(?:在(?:里面|里头|群里|那个群|那群|这群)|已经|之前|刚才|刚)[^。！？!?\n]{0,18}(?:发过言|说过话|发过消息|发言|说上话)/.test(withoutHonestDenials)
      || /我[^。！？!?\n]{0,20}(?:发过言|说过话)/.test(withoutHonestDenials)
      || /我在[^。！？!?\n]{0,15}(?:里面|里头|群里)[^。！？!?\n]{0,12}(?:说话|发言|发消息|聊天)/.test(withoutHonestDenials)
  const claimJoin
    = /(?:我|帮我)[^。！？!?\n]{0,20}(?:加入|加进|进群|加群|拉进)/.test(withoutHonestDenials)
      || /我[^。！？!?\n]{0,10}(?:已经|刚|才)[^。！？!?\n]{0,10}(?:进|加)[^。！？!?\n]{0,10}群/.test(withoutHonestDenials)
  const claimRead
    = /(?:我|能|可以)[^。！？!?\n]{0,30}(?:看得到|看到|看得见|看得着|读过|能看)[^。！？!?\n]{0,20}(?:那个群|那群|这群|该群|群里|里面|里头|群消息|群聊天|群)/.test(withoutHonestDenials)
  return { claimSpeak, claimJoin, claimRead }
}

/**
 * Check outgoing QQ text sentence-by-sentence against real group membership,
 * whitelist, and speak history so one fabricated group claim is corrected without
 * wiping unrelated sentences or false-blocking capability explanations in PMs.
 */
export function verifyOutgoingGroupClaims(input: OutgoingFactCheckInput): OutgoingFactCheckResult {
  const { text, convoType, convoId, knownGroupIds, groupNames, whitelistGroups, hasSpokenInGroup } = input
  const labelOf = (id: number) => groupNames.get(id) ? `群「${groupNames.get(id)}」(${id})` : `群 ${id}`
  const wholeIds = mentionedGroupIdsForFactCheck(text, convoType, convoId, groupNames)
  const violations: Array<Record<string, unknown>> = []
  const sentences = text.split(/(?<=[。！？!?\n])/)

  const out = sentences.map((sentence) => {
    if (!sentence.trim()) return sentence
    const { claimSpeak, claimJoin, claimRead } = detectSentenceGroupClaims(sentence)
    if (!claimSpeak && !claimJoin && !claimRead) return sentence

    const trailingNewline = /\n$/.test(sentence) ? '\n' : ''
    const sentenceIds = mentionedGroupIdsForFactCheck(sentence, convoType, convoId, groupNames)
    const ids = sentenceIds.length ? sentenceIds : wholeIds

    if (!ids.length) {
      if (convoType !== 'private') return sentence
      const generic = claimJoin
        ? '（更正）我没有加群的能力，也进不了你没拉我进的群。'
        : '（更正）这个我没法确认——我看不到没被拉进去的群，也不能替你编。'
      violations.push({ kind: claimJoin ? 'joined-unscoped' : 'unscoped' })
      return `${generic}${trailingNewline}`
    }

    let replacement = ''
    for (const gid of ids) {
      if (!replacement && claimJoin && !knownGroupIds.has(gid)) {
        replacement = `（更正）我没有加群的能力，也没在${labelOf(gid)}里。`
        violations.push({ kind: 'joined', gid, inGroups: false })
      }
      else if (!replacement && claimRead && !whitelistGroups.includes(gid)) {
        replacement = `（更正）我看不到${labelOf(gid)}的消息——它不在我能接话的群里。`
        violations.push({ kind: 'read', gid, inWhitelist: false })
      }
      else if (!replacement && claimSpeak && !hasSpokenInGroup(gid)) {
        replacement = `（更正）我没在${labelOf(gid)}发过言，也看不到里面的消息，不能瞎说。`
        violations.push({ kind: 'spoke', gid, selfLines: 0, inWhitelist: whitelistGroups.includes(gid) })
      }
    }
    return replacement ? `${replacement}${trailingNewline}` : sentence
  }).join('')

  if (!violations.length) return { text, blocked: false, violations: [] }
  return { text: out, blocked: true, violations }
}

const SPEECH_TONE_PREFIX_RE = /^\s*(\[(?:小声|困|笑|累|急|安慰|问候|开心|赞|夸|感谢|惊讶|得意|谢|难过|认真|正经)\]\s*)([\s\S]*)$/

function stripInlineQqFaces(text: string): string {
  return splitInlineFaceSegments(text)
    .filter((seg): seg is { type: 'text', text: string } => seg.type === 'text')
    .map(seg => seg.text)
    .join('')
}

/** Sanitize QQ reply text before TTS so emojis, kaomojis, and tildes do not get read literally. */
export function sanitizeQqSpeechText(headlessDataDir: string, text: string, maxChars = 200): string {
  const src = String(text ?? '').trim()
  if (!src) return ''
  const rules = loadPersonaRegexRulesLocal(headlessDataDir)
  const cleaned = sanitizeSpeechText(src, {
    regexRules: rules,
    channel: 'qq',
    charName: '大肥鱼小姐',
    preserveToneMarker: true,
    maxChars,
  })
  const toneHead = SPEECH_TONE_PREFIX_RE.exec(cleaned)
  const faceStripped = toneHead
    ? `${toneHead[1]}${stripInlineQqFaces(toneHead[2])}`
    : stripInlineQqFaces(cleaned)
  // Defensive fallback if `headless-data` is absent in a dry/test run: keep pure spoken text clean.
  return faceStripped
    .replace(CUTE_UNICODE_EMOJI_G_RE, '')
    .replace(/[（(][^）()\n]{1,24}[)）]/g, ' ')
    .replace(/[~～ヽヾﾉ✿✧✦ﾟ▽･ω｡っ╯︵╰]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars)
}

/** Parse one or more outbound bubbles from `messages` (string[] or JSON array) and/or `text`. */
export function parseQqOutboundBubbles(rawText?: unknown, rawMessages?: unknown, maxBubbles = 6): string[] {
  const fromArray = (arr: unknown[]): string[] => arr
    .map(item => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, maxBubbles)

  if (Array.isArray(rawMessages) && rawMessages.length) {
    const parsed = fromArray(rawMessages)
    if (parsed.length) return parsed
  }

  if (typeof rawMessages === 'string' && rawMessages.trim().startsWith('[')) {
    try {
      const decoded: unknown = JSON.parse(rawMessages)
      if (Array.isArray(decoded) && decoded.length) {
        const parsed = fromArray(decoded)
        if (parsed.length) return parsed
      }
    }
    catch { /* fall through to rawText */ }
  }

  const text = String(rawText ?? '').trim()
  if (!text) return []
  if (text.startsWith('[') && text.endsWith(']')) {
    try {
      const decoded: unknown = JSON.parse(text)
      if (Array.isArray(decoded) && decoded.every(x => typeof x === 'string')) {
        const parsed = fromArray(decoded)
        if (parsed.length) return parsed
      }
    }
    catch { /* treat as plain text */ }
  }
  if (text.includes('<<<SPLIT>>>')) {
    const split = text.split('<<<SPLIT>>>').map(s => s.trim()).filter(Boolean).slice(0, maxBubbles)
    if (split.length) return split
  }
  return [text]
}

/** Compute human-like pause (ms) between consecutive outbound bubbles based on character length. */
export function bubblePauseMs(bubbleText: string): number {
  const len = String(bubbleText ?? '').trim().length
  return Math.min(1800, Math.max(450, 350 + len * 25))
}

/** Decide whether to auto-quote a single incoming directed message without explicit replyToMessageId. */
export function resolveAutoQuoteMessageId(params: {
  convoType: 'private' | 'group'
  directedMessageIds: number[]
  totalBatchLines: number
  ageMinutes?: number | null
}): number | undefined {
  const ids = params.directedMessageIds.filter(id => Number.isFinite(id) && id > 0)
  if (ids.length !== 1) return undefined
  const age = params.ageMinutes
  if (params.convoType === 'private') {
    return typeof age === 'number' && age >= 10 ? ids[0] : undefined
  }
  if (params.totalBatchLines > 1) return ids[0]
  if (typeof age === 'number' && age >= 2) return ids[0]
  return undefined
}

/** Build relative-age awareness guidance for the latest non-self message in a turn. */
export function buildQqTimeSenseBlock(latestIncomingTs: number | undefined, nowTs = Date.now()): { agoMinutes: number | null, text: string } {
  if (!Number.isFinite(latestIncomingTs) || !latestIncomingTs || latestIncomingTs <= 0) {
    return { agoMinutes: null, text: '' }
  }
  const diffMs = Math.max(0, nowTs - latestIncomingTs)
  const agoMinutes = Math.round(diffMs / 60_000)
  if (agoMinutes < 10) {
    return {
      agoMinutes,
      text: agoMinutes <= 1
        ? '【时间感知】对方刚刚发来消息（1 分钟内），按实时聊天节奏自然接话即可。'
        : `【时间感知】最新消息大约在 ${agoMinutes} 分钟前发出，属于近期连续对话。`,
    }
  }
  if (agoMinutes < 120) {
    return {
      agoMinutes,
      text: `【时间感知】最新消息大约是 ${agoMinutes} 分钟前发的（已经隔了一会儿），不要说“刚看到/刚才这秒”，话题冷了就简洁自然接一下。`,
    }
  }
  const hours = Math.floor(agoMinutes / 60)
  return {
    agoMinutes,
    text: `【时间感知】最新消息已经过去了约 ${hours} 小时（${agoMinutes} 分钟，属于旧消息），除非你在回答明确未完的问题或被直接点名，否则别硬接旧话题，也绝不装成“刚发生”。`,
  }
}

export interface SlangMatch {
  term: string
  meaning: string
  usagePolicy?: 'usable' | 'understand-only'
  risk?: string
  usage?: string
}

/** Match group slang dictionary entries (array or key->meaning object) against the current turn text. */
export function matchSlangEntries(rawSlang: unknown, corpus: string, limit = 6): SlangMatch[] {
  const hay = String(corpus ?? '').toLowerCase()
  if (!hay || !rawSlang) return []

  const pairs: SlangMatch[] = []
  if (Array.isArray(rawSlang)) {
    for (const item of rawSlang) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const term = String(row.term ?? row.word ?? row.slang ?? row.name ?? '').trim()
      const meaning = String(row.meaning ?? row.desc ?? row.definition ?? row.explanation ?? '').replace(/\s+/g, ' ').trim()
      const rawPolicy = String(row.usagePolicy ?? '').trim().toLowerCase()
      const usagePolicy: 'usable' | 'understand-only' = rawPolicy === 'understand-only' ? 'understand-only' : 'usable'
      const risk = typeof row.risk === 'string' && row.risk.trim() ? row.risk.trim().slice(0, 40) : undefined
      const usage = typeof row.usage === 'string' && row.usage.trim() ? row.usage.trim().slice(0, 60) : undefined
      if (term && meaning) pairs.push({ term, meaning: meaning.slice(0, 100), usagePolicy, risk, usage })
    }
  }
  else if (typeof rawSlang === 'object') {
    for (const [k, v] of Object.entries(rawSlang as Record<string, unknown>)) {
      const term = String(k).trim()
      const isObj = Boolean(v && typeof v === 'object')
      const meaning = typeof v === 'string'
        ? v
        : (isObj ? String((v as any).meaning ?? (v as any).desc ?? (v as any).explanation ?? '') : '')
      const rawPolicy = isObj ? String((v as any).usagePolicy ?? '').trim().toLowerCase() : ''
      const usagePolicy: 'usable' | 'understand-only' = rawPolicy === 'understand-only' ? 'understand-only' : 'usable'
      const cleanMeaning = meaning.replace(/\s+/g, ' ').trim()
      if (term && cleanMeaning) pairs.push({ term, meaning: cleanMeaning.slice(0, 100), usagePolicy })
    }
  }

  // Prefer exact/longer term hits first so specific memes win over short substrings.
  const seen = new Set<string>()
  const matched: SlangMatch[] = []
  for (const item of pairs) {
    const key = item.term.toLowerCase()
    if (seen.has(key)) continue
    if (!hay.includes(key)) continue
    seen.add(key)
    matched.push(item)
    if (matched.length >= limit) break
  }
  return matched
}

export function formatSlangBlock(
  matched: SlangMatch[],
  opts: { maxChars?: number, allowActiveSlang?: boolean } = {},
): string {
  if (!matched.length) return ''
  const maxChars = Math.max(120, opts.maxChars ?? 420)
  const allowActive = opts.allowActiveSlang !== false
  const usable = allowActive ? matched.filter(m => m.usagePolicy !== 'understand-only') : []
  const understandOnly = allowActive
    ? matched.filter(m => m.usagePolicy === 'understand-only')
    : matched

  const sections: string[] = []
  let used = 0
  if (understandOnly.length) {
    const lines: string[] = []
    for (const m of understandOnly) {
      const line = `- ${m.term}：${m.meaning}`
      if (lines.length > 0 && used + line.length > maxChars) break
      lines.push(line)
      used += line.length
    }
    if (lines.length) {
      sections.push(`【群黑话/梗词（仅理解含义，严禁主动使用或强行玩梗）】\n${lines.join('\n')}`)
    }
  }
  if (usable.length && used < maxChars) {
    const lines: string[] = []
    for (const m of usable) {
      const line = `- ${m.term}：${m.meaning}`
      if (lines.length > 0 && used + line.length > maxChars) break
      lines.push(line)
      used += line.length
    }
    if (lines.length) {
      sections.push(`【群黑话/梗词（贴合语境时可自然顺着用，不强求）】\n${lines.join('\n')}`)
    }
  }
  return sections.join('\n\n')
}

export interface GroupSpeakerRef {
  userId?: number
  nick?: string
}

/** Format concise speaker impressions for active participants in the current group turn. */
export function formatGroupImpressionsBlock(rawImpressions: unknown, speakers: GroupSpeakerRef[], limit = 5): string {
  if (!rawImpressions || !speakers.length) return ''

  interface ImpEntry {
    userId?: string
    nick?: string
    summary: string
  }
  const indexById = new Map<string, ImpEntry>()
  const indexByNick = new Map<string, ImpEntry>()

  const normalizeEntry = (fallbackKey: string, val: unknown): ImpEntry | null => {
    if (typeof val === 'string') {
      const summary = val.replace(/\s+/g, ' ').trim().slice(0, 120)
      return summary ? { userId: /^\d+$/.test(fallbackKey) ? fallbackKey : undefined, nick: /^\d+$/.test(fallbackKey) ? undefined : fallbackKey, summary } : null
    }
    if (!val || typeof val !== 'object') return null
    const obj = val as Record<string, unknown>
    const uid = String(obj.userId ?? obj.uid ?? obj.id ?? (/^\d+$/.test(fallbackKey) ? fallbackKey : '')).trim()
    const nick = String(obj.nick ?? obj.nickname ?? obj.name ?? (!/^\d+$/.test(fallbackKey) ? fallbackKey : '')).trim()
    const body = String(obj.impression ?? obj.summary ?? obj.note ?? obj.desc ?? '').replace(/\s+/g, ' ').trim()
    const tags = Array.isArray(obj.tags) ? obj.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 4).join('、') : ''
    const summary = [body, tags ? `标签：${tags}` : ''].filter(Boolean).join('；').slice(0, 120)
    if (!summary) return null
    return { userId: uid || undefined, nick: nick || undefined, summary }
  }

  const register = (entry: ImpEntry | null) => {
    if (!entry) return
    if (entry.userId) indexById.set(entry.userId, entry)
    if (entry.nick) indexByNick.set(entry.nick.toLowerCase(), entry)
  }

  if (Array.isArray(rawImpressions)) {
    for (const row of rawImpressions) register(normalizeEntry('', row))
  }
  else if (typeof rawImpressions === 'object') {
    for (const [k, v] of Object.entries(rawImpressions as Record<string, unknown>)) {
      register(normalizeEntry(k, v))
    }
  }

  const lines: string[] = []
  const usedKeys = new Set<string>()
  for (const sp of speakers) {
    const uidKey = sp.userId && sp.userId > 0 ? String(sp.userId) : ''
    const nickKey = String(sp.nick ?? '').trim().toLowerCase()
    const hit = (uidKey ? indexById.get(uidKey) : undefined) || (nickKey ? indexByNick.get(nickKey) : undefined)
    if (!hit) continue
    const dedupe = `${hit.userId ?? ''}|${(hit.nick ?? '').toLowerCase()}|${hit.summary}`
    if (usedKeys.has(dedupe)) continue
    usedKeys.add(dedupe)
    const label = sp.nick?.trim() || hit.nick || (uidKey ? `uid:${uidKey}` : '群友')
    const suffix = uidKey ? `(uid:${uidKey})` : ''
    lines.push(`- ${label}${suffix}：${hit.summary}`)
    if (lines.length >= limit) break
  }
  if (!lines.length) return ''
  return `【近期群友印象（供把握语气，别直接念出来）】\n${lines.join('\n')}`
}

export function isAiBotUser(userId: number | undefined, aiBotIds?: Array<number | string>): boolean {
  const uid = Number(userId)
  if (!uid || !Number.isFinite(uid) || uid <= 0 || !Array.isArray(aiBotIds)) return false
  return aiBotIds.some(raw => Number(raw) === uid)
}

export type ModelAttemptFailureKind = 'ok' | 'sensitive' | 'context_length' | 'rate_limit' | 'model_unavailable' | 'auth' | 'other'

export interface ModelAttemptFailureDecision {
  kind: ModelAttemptFailureKind
  retryNextAttempt: boolean
  cooldownMs: number
}

const SENSITIVE_RE = /content[_\s-]*filter|sensitive|data_inspection_failed|prohibited[_\s-]*content|policy[_\s-]*violation|moderation|审核未通过|敏感/i
const CONTEXT_LENGTH_RE = /\b1261\b|prompt\s*exceeds\s*max|context[_\s-]*length|maximum\s*context|too\s*many\s*tokens|max[_\s-]*tokens.*exceed/i
const RATE_OR_UNAVAILABLE_RE = /model_unavailable|rate[_\s-]*limit|quota[_\s-]*exceeded|too\s*many\s*requests/i

/** Classify upstream model error or choice finish_reason to decide immediate candidate fallback vs global cooldown. */
export function classifyModelAttemptFailure(params: {
  status?: number
  errBody?: string
  finishReason?: string | null
}): ModelAttemptFailureDecision {
  const finish = String(params.finishReason ?? '').trim().toLowerCase()
  if (finish === 'sensitive' || finish === 'content_filter') {
    return { kind: 'sensitive', retryNextAttempt: true, cooldownMs: 0 }
  }
  const status = Number(params.status ?? 0)
  const body = String(params.errBody ?? '')
  if (SENSITIVE_RE.test(body)) {
    return { kind: 'sensitive', retryNextAttempt: true, cooldownMs: 0 }
  }
  if (CONTEXT_LENGTH_RE.test(body)) {
    return { kind: 'context_length', retryNextAttempt: true, cooldownMs: 0 }
  }
  if (status === 429 || RATE_OR_UNAVAILABLE_RE.test(body)) {
    return { kind: 'rate_limit', retryNextAttempt: true, cooldownMs: 10 * 60_000 }
  }
  if (status === 401 || status === 403) {
    return { kind: 'auth', retryNextAttempt: true, cooldownMs: 0 }
  }
  if (status >= 400) {
    return { kind: 'other', retryNextAttempt: true, cooldownMs: 0 }
  }
  return { kind: 'ok', retryNextAttempt: false, cooldownMs: 0 }
}

/** Assemble top system prompt with static sections strictly ahead of dynamic per-turn sections for KV-cache reuse. */
export function assembleQqSystemPrompt(params: {
  staticSections: Array<string | null | undefined>
  dynamicSections: Array<string | null | undefined>
}): string {
  const clean = (list: Array<string | null | undefined>) => list
    .map(s => String(s ?? '').trim())
    .filter(Boolean)
  const prefix = clean(params.staticSections)
  const suffix = clean(params.dynamicSections)
  return [...prefix, ...suffix].join('\n\n')
}
