/**
 * Phase P — Personality & Cognitive Efficiency helpers (P-01, P-02, P-03, P-06).
 *
 * Pure, deterministic, zero extra LLM calls, zero side effects on OutboundGateway or live data.
 */
import { createHash } from 'node:crypto'

// ---------------------------------------------------------------------------
// P-01: Low-cardinality desensitized call-reason labels
// ---------------------------------------------------------------------------
export type CallReason
  = | 'direct_reply'
    | 'group_observe'
    | 'proactive_check'
    | 'engineer_turn'
    | 'memory_extract'
    | 'summary_command'
    | 'tool_followup'
    | 'retry'
    | 'duplicate_event'
    | 'no_action'
    | 'unknown'

export function resolveDraftCallReason(opts: {
  round: number
  engineer?: boolean
  proactive?: boolean
  observe?: boolean
}): CallReason {
  if (opts.round > 0) return 'tool_followup'
  if (opts.engineer) return 'engineer_turn'
  if (opts.proactive) return 'proactive_check'
  if (opts.observe) return 'group_observe'
  return 'direct_reply'
}

// ---------------------------------------------------------------------------
// P-02: Anchor reset classification & static prefix fingerprint
// ---------------------------------------------------------------------------
export type CacheWindowResetReason
  = | 'no_reset'
    | 'empty_history'
    | 'initial_anchor'
    | 'anchor_evicted'
    | 'window_overflow'

export function classifyCacheWindowResetReason(opts: {
  hadAnchor: boolean
  anchorIndex: number
  totalItems: number
  maxKeep: number
  reset: boolean
}): CacheWindowResetReason {
  if (opts.totalItems <= 0) return 'empty_history'
  if (!opts.reset) return 'no_reset'
  if (!opts.hadAnchor) return 'initial_anchor'
  if (opts.anchorIndex < 0) return 'anchor_evicted'
  if (opts.totalItems - opts.anchorIndex > opts.maxKeep) return 'window_overflow'
  return 'anchor_evicted'
}

export function computeStaticPrefixHash(text: string): string {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 8)
}

// ---------------------------------------------------------------------------
// P-03: Lightweight StyleEngine over style-samples.json (max 1-3 samples, budgeted)
// ---------------------------------------------------------------------------
export interface StyleSample {
  id?: string
  scene?: string
  emotion?: string
  relationship?: string
  length?: string
  speechAct?: string
  context: string
  reply: string
  weight?: number
}

const STYLE_SCENE_HINTS: Array<[string, RegExp]> = [
  ['tired', /好累|累死|困死|加班|熬夜|想睡|没精力/],
  ['game', /翻车|游戏|打本|排位|抽卡|歪了|掉线|boss|卡关/i],
  ['teasing', /哈哈哈|草|笑死|离谱|绷不住|典|蚌埠|逆天/],
  ['comfort', /难过|委屈|烦死|崩溃|压力大|焦虑|心情不好/],
  ['question', /[？?]|怎么|为什么|啥意思|是不是/],
]

function tokenizeCjkBigram(text: string): Set<string> {
  const clean = String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
  const out = new Set<string>()
  const chars = Array.from(clean)
  for (let i = 0; i < chars.length; i++) {
    if (chars[i]) out.add(chars[i])
    if (i + 1 < chars.length) out.add(chars[i] + chars[i + 1])
  }
  return out
}

function normalizeStyleSample(raw: unknown, idx: number): StyleSample | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const reply = String(r.reply ?? r.sample ?? '').replace(/\s+/g, ' ').trim()
  const context = String(r.context ?? '').replace(/\s+/g, ' ').trim()
  if (!reply) return null
  const weight = typeof r.weight === 'number' && Number.isFinite(r.weight) ? Math.max(0.1, Math.min(2, r.weight)) : 1
  return {
    id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `style-${idx + 1}`,
    scene: typeof r.scene === 'string' ? r.scene.trim() : undefined,
    emotion: typeof r.emotion === 'string' ? r.emotion.trim() : undefined,
    relationship: typeof r.relationship === 'string' ? r.relationship.trim() : undefined,
    length: typeof r.length === 'string' ? r.length.trim() : undefined,
    speechAct: typeof r.speechAct === 'string' ? r.speechAct.trim() : undefined,
    context: context.slice(0, 90),
    reply: reply.slice(0, 100),
    weight,
  }
}

export function matchStyleSamples(
  rawSamples: unknown,
  query: string,
  opts: {
    limit?: number
    maxChars?: number
    isOwnerPrivate?: boolean
    suppress?: boolean
  } = {},
): StyleSample[] {
  if (opts.suppress || !Array.isArray(rawSamples) || !rawSamples.length) return []
  const limit = Math.max(1, Math.min(3, opts.limit ?? 3))
  const maxChars = Math.max(80, Math.min(400, opts.maxChars ?? 280))
  const qStr = String(query ?? '').trim()
  if (!qStr) return []
  const qToks = tokenizeCjkBigram(qStr)
  const activeScenes = new Set(STYLE_SCENE_HINTS.filter(([, re]) => re.test(qStr)).map(([name]) => name))

  const scored: Array<{ sample: StyleSample, score: number }> = []
  for (let i = 0; i < rawSamples.length; i++) {
    const s = normalizeStyleSample(rawSamples[i], i)
    if (!s) continue
    if (!opts.isOwnerPrivate && s.relationship === 'owner_only') continue
    const sToks = tokenizeCjkBigram(`${s.context} ${s.reply}`)
    let overlap = 0
    for (const t of qToks) {
      if (sToks.has(t)) overlap += t.length === 2 ? 2 : 0.4
    }
    const denom = Math.max(4, Math.sqrt(qToks.size * Math.max(1, sToks.size)))
    let score = (overlap / denom) * (s.weight ?? 1)
    if (s.scene && activeScenes.has(s.scene)) score += 1.2
    for (const [scene, re] of STYLE_SCENE_HINTS) {
      if (activeScenes.has(scene) && re.test(`${s.context} ${s.reply}`)) score += 0.35
    }
    // Prefer crisp short replies as style anchors
    if (Array.from(s.reply).length <= 36) score += 0.1
    scored.push({ sample: s, score })
  }

  scored.sort((a, b) => b.score - a.score)
  const picked: StyleSample[] = []
  const seenReplies = new Set<string>()
  let usedChars = 0
  for (const item of scored) {
    if (item.score <= 0.15 && picked.length >= 1) break
    const rk = item.sample.reply.toLowerCase()
    if (seenReplies.has(rk)) continue
    const lineCost = (item.sample.context ? item.sample.context.length + 4 : 0) + item.sample.reply.length + 6
    if (picked.length > 0 && usedChars + lineCost > maxChars) continue
    seenReplies.add(rk)
    picked.push(item.sample)
    usedChars += lineCost
    if (picked.length >= limit) break
  }
  return picked
}

export function formatStyleBlock(matched: StyleSample[], maxChars = 280): string {
  if (!matched.length) return ''
  const header = '【语气风格参考（只学节奏、短句与口吻，严禁照抄原话内容）】'
  const lines: string[] = []
  let budget = Math.max(80, maxChars)
  for (const m of matched) {
    const line = m.context ? `- 例（${m.context}）→ ${m.reply}` : `- 例：${m.reply}`
    if (lines.length > 0 && line.length > budget) break
    lines.push(line)
    budget -= line.length
  }
  return lines.length ? `${header}\n${lines.join('\n')}` : ''
}

// ---------------------------------------------------------------------------
// P-06: Zero-LLM-cost Rule-based Humanizer checker
// ---------------------------------------------------------------------------
export interface HumanizerIssue {
  code:
    | 'boilerplate_greeting'
    | 'boilerplate_closing'
    | 'over_enthusiastic'
    | 'unrequested_list'
    | 'repeated_opener'
    | 'understand_only_slang_leak'
  detail: string
}

const BOILERPLATE_GREETING_RE = /(?:你好呀[！!]?|您好|很高兴为您|感谢你的分享|原来如此[！!。]|辛苦了[！!]?\s*一定要注意休息|这确实是一个非常)/
const BOILERPLATE_CLOSING_RE = /(?:希望能帮到你|如果还有什么问题|随时告诉我哦|欢迎继续提问|祝你度过愉快|加油哦[！!]{2,})/
const EXCESSIVE_EXCLAM_RE = /[！!]{3,}/
const UNREQUESTED_BULLET_RE = /(?:^|\n)\s*(?:[-*•]|\d+[.、])\s+.+(?:\n\s*(?:[-*•]|\d+[.、])\s+.+){1,}/

export function extractOpener(text: string): string {
  const clean = String(text ?? '').trim().replace(/^[\s"'“”「」]+/, '')
  const m = /^([^\s，,。！？!?~～…]{2,6})/.exec(clean)
  return m ? m[1].toLowerCase() : ''
}

export function auditHumanizerRulesQq(opts: {
  draft: string
  recentSelfReplies?: string[]
  understandOnlyTerms?: string[]
  tier?: 'surface' | 'deep'
  longform?: boolean
  isFactualOrTool?: boolean
}): HumanizerIssue[] {
  const draft = String(opts.draft ?? '').trim()
  if (!draft) return []
  // Never penalize factual, tool-backed, or deep analytical answers for structure/tone.
  if (opts.tier === 'deep' || opts.longform || opts.isFactualOrTool) return []

  const issues: HumanizerIssue[] = []
  if (BOILERPLATE_GREETING_RE.test(draft)) {
    issues.push({ code: 'boilerplate_greeting', detail: 'matched template greeting/acknowledgment' })
  }
  if (BOILERPLATE_CLOSING_RE.test(draft)) {
    issues.push({ code: 'boilerplate_closing', detail: 'matched template AI closing' })
  }
  if (EXCESSIVE_EXCLAM_RE.test(draft) || (draft.match(/[！!]/g) ?? []).length >= 4) {
    issues.push({ code: 'over_enthusiastic', detail: 'excessive exclamation marks' })
  }
  if (UNREQUESTED_BULLET_RE.test(draft)) {
    issues.push({ code: 'unrequested_list', detail: 'bulleted list in casual chat' })
  }

  // Repeated opener across recent consecutive self replies
  const opener = extractOpener(draft)
  const recent = (opts.recentSelfReplies ?? []).slice(-3)
  if (opener && opener.length >= 2 && recent.length >= 2) {
    const hits = recent.filter(r => extractOpener(r) === opener).length
    if (hits >= 2) {
      issues.push({ code: 'repeated_opener', detail: opener })
    }
  }

  // Guard against actively leaking `understand-only` slang terms in output
  if (Array.isArray(opts.understandOnlyTerms) && opts.understandOnlyTerms.length) {
    const lowerDraft = draft.toLowerCase()
    for (const term of opts.understandOnlyTerms) {
      const t = String(term ?? '').trim()
      if (t.length >= 2 && lowerDraft.includes(t.toLowerCase())) {
        issues.push({ code: 'understand_only_slang_leak', detail: t })
        break
      }
    }
  }

  return issues
}
