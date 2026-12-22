import { describeFaceMetadata, describeMfaceMetadata } from './qq-face-metadata'

export type SpeakerRole = 'self' | 'owner' | 'system' | 'member'

export const PLAIN_INDENT = '\u3000\u3000'

/** Strip control characters, XML/markup metacharacters, and brackets from sender names. */
export function sanitizeNickname(raw: unknown): string {
  const printable = String(raw ?? '')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u0000-\u001F\u007F-\u009F<>&"'[\]（）]/g, '')
  const collapsed = printable.replace(/\s+/g, ' ').trim()
  const chars = [...collapsed]
  return chars.length <= 32 ? collapsed : chars.slice(0, 32).join('')
}

/** Format an epoch millisecond timestamp as `HH:MM` in Asia/Shanghai (24h). */
export function formatClockMs(tsMs?: number): string {
  const ms = Number(tsMs)
  const date = Number.isFinite(ms) && ms > 0 ? new Date(ms) : new Date()
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

/** Check whether `date` (in Asia/Shanghai 24h clock) falls inside a `{ start, end }` `HH:MM` window (handles overnight spans like `23:00` -> `08:30`). */
export function inClockWindow(
  window: { start: string, end: string } | null | undefined,
  date: Date = new Date(),
): boolean {
  if (!window || !window.start || !window.end)
    return false
  const parseMin = (raw: string): number | null => {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(raw).trim())
    if (!m) return null
    const h = Number(m[1])
    const min = Number(m[2])
    if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59)
      return null
    return h * 60 + min
  }
  const start = parseMin(window.start)
  const end = parseMin(window.end)
  if (start === null || end === null)
    return false
  const [curH, curM] = formatClockMs(date.getTime()).split(':').map(Number)
  const cur = curH * 60 + curM
  if (start === end)
    return true
  return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end)
}

export function resolveSpeakerRole(input: {
  speaker?: string
  userId?: number
  selfId: number
  ownerId: number
}): SpeakerRole {
  const uid = Number(input.userId ?? 0)
  const sp = String(input.speaker ?? '')
  if (sp.startsWith('你') || (input.selfId > 0 && uid === Number(input.selfId))) {
    return 'self'
  }
  if (sp === '系统' && !uid) {
    return 'system'
  }
  if (input.ownerId > 0 && uid === Number(input.ownerId)) {
    return 'owner'
  }
  return 'member'
}

/**
 * Indent every line of untrusted message payload with two full-width spaces
 * so forged newlines inside chat text cannot impersonate column-0 framework headers.
 */
export function indentPlainBody(content: string): string {
  return String(content ?? '')
    .split(/\r\n?|\n|[\u0085\u2028\u2029]/)
    .map(line => PLAIN_INDENT + line)
    .join('\n')
}

export interface FormatSpeakerOptions {
  speaker?: string
  userId?: number
  messageId?: number
  ts?: number
  isGroup: boolean
  selfId: number
  ownerId: number
  selfNick?: string
  text: string
}

/**
 * Render one chat line with verified timestamp, authoritative role badge (`主人` vs `群友`),
 * protocol UID, message id, and indented payload body.
 */
export function formatSpeakerBlock(opts: FormatSpeakerOptions): string {
  const clock = formatClockMs(opts.ts)
  const role = resolveSpeakerRole(opts)
  const midPart = opts.messageId && Number(opts.messageId) !== 0 ? ` [msg:${opts.messageId}]` : ''
  const nick = sanitizeNickname(opts.speaker) || (opts.userId ? String(opts.userId) : '用户')
  let header: string
  if (role === 'self') {
    header = `[${clock}] 我(${opts.selfNick || '大肥鱼小姐'})${midPart}：`
  }
  else if (role === 'system') {
    header = `[${clock}] 系统通知${midPart}：`
  }
  else if (opts.isGroup) {
    const badge = role === 'owner' ? '主人' : '群友'
    const uidPart = opts.userId ? `(uid:${opts.userId})` : ''
    header = `[${clock}] ${nick}${uidPart}·${badge}${midPart}：`
  }
  else {
    const who = role === 'owner' ? `${nick}·主人` : nick
    header = `[${clock}] ${who}${midPart}：`
  }
  return `${header}\n${indentPlainBody(String(opts.text ?? '').trim())}`
}

/**
 * Strip accidentally echoed metadata headers, role badges, or full-width body indents
 * from outgoing text while keeping ordinary Chinese prose intact.
 */
export function stripLeakedHeaderScaffolding(raw: string): string {
  const headerRe = /^\[\d{2}:\d{2}\]\s+[^\n]{1,64}(?:\(uid:\d+\))?(?:·(?:主人|群友))?(?:\s*\[msg:-?\d+\])?\s*[:：]$/
  const lines = String(raw ?? '').split(/\r?\n/)
  const out: string[] = []
  let cuttingEchoBlock = false
  let sawLeadingHeader = false
  for (let i = 0; i < lines.length; i++) {
    const trimmedRight = lines[i].replace(/[ \t]+$/, '')
    if (headerRe.test(trimmedRight.trim())) {
      if (out.some(l => l.trim() !== '')) {
        cuttingEchoBlock = true
      }
      else {
        sawLeadingHeader = true
        cuttingEchoBlock = true
      }
      continue
    }
    if (cuttingEchoBlock && (lines[i].startsWith(PLAIN_INDENT) || lines[i].trim() === '')) {
      continue
    }
    cuttingEchoBlock = false
    const deindented = lines[i].startsWith(PLAIN_INDENT) ? lines[i].slice(PLAIN_INDENT.length) : lines[i]
    out.push(deindented)
  }
  const cleaned = out
    .join('\n')
    .replace(/\[msg:-?\d+\]\s*/g, '')
    .replace(/\(uid:\d+\)(?:·(?:主人|群友))?/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (sawLeadingHeader && !cleaned) return ''
  return cleaned
}

export function cqUnescape(value: string): string {
  return String(value ?? '')
    .replaceAll('&#91;', '[')
    .replaceAll('&#93;', ']')
    .replaceAll('&#44;', ',')
    .replaceAll('&amp;', '&')
}

const CARD_TEXT_KEYS = ['tag', 'source', 'title', 'nickname', 'name', 'desc', 'contact', 'address', 'text', 'content']
const CARD_LINK_KEYS = ['qqdocurl', 'jumpUrl', 'jumpurl', 'jump_url', 'doc_url', 'url']
const CARD_MAX_FIELD = 160
const CARD_MAX_TEXT = 320
const CARD_MAX_FIELDS = 5
const CARD_MAX_LINK = 200
const CARD_LINK_RE = /^https?:\/\/[^\s<>"[\]\p{Cc}\p{Cf}]+$/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function capChars(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : chars.slice(0, max).join('').trimEnd()
}

function cardUnescape(value: string): string {
  return cqUnescape(value.replace(/&(?:amp;)+/g, '&'))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', '\'')
}

function cardPlain(value: string): string {
  const flat = cardUnescape(value.replace(/\p{Cf}/gu, ''))
    .replace(/\p{Cc}/gu, ' ')
    .replaceAll('<', '＜')
    .replaceAll('>', '＞')
    .replaceAll('[', '（')
    .replaceAll(']', '）')
    .replace(/\s+/g, ' ')
    .trim()
  return capChars(flat, CARD_MAX_FIELD)
}

function cardStrings(source: Record<string, unknown> | undefined, keys: readonly string[]): string[] {
  if (!source) return []
  return keys.map(k => source[k]).filter((v): v is string => typeof v === 'string')
}

function cardText(fields: readonly string[], links: readonly string[]): string {
  const kept = [...new Set(fields)].filter(f => f !== '').slice(0, CARD_MAX_FIELDS)
  const link = links.map(cardUnescape).find(url => url.length <= CARD_MAX_LINK && CARD_LINK_RE.test(url))
  const body = [capChars(kept.join(' · '), CARD_MAX_TEXT), link ?? ''].filter(Boolean).join(' ')
  return body ? `[卡片:${body}]` : '[卡片]'
}

/** Extract readable summary from OneBot JSON share card segments across `meta.*` shapes. */
export function cardFromJson(raw: unknown): string {
  let card = raw
  if (typeof card === 'string') {
    try {
      card = JSON.parse(card)
    }
    catch {
      return '[卡片]'
    }
  }
  if (!isRecord(card)) return '[卡片]'
  const block = isRecord(card.meta) ? Object.values(card.meta).find(isRecord) : undefined
  const inner = block ? Object.values(block).find(isRecord) : undefined
  const plain = (source: Record<string, unknown> | undefined, keys: readonly string[]) =>
    cardStrings(source, keys).map(cardPlain).filter(Boolean)
  const fields = [
    plain(block, CARD_TEXT_KEYS),
    plain(inner, CARD_TEXT_KEYS),
    plain(card, ['prompt']),
    plain(card, ['desc']),
  ].find(list => list.length > 0) ?? []
  return cardText(fields, [...cardStrings(block, CARD_LINK_KEYS), ...cardStrings(inner, CARD_LINK_KEYS)])
}

/** Extract readable summary from OneBot XML share card segments. */
export function cardFromXml(raw: unknown): string {
  if (typeof raw !== 'string') return '[卡片]'
  const attr = (name: string): string | undefined => {
    const m = new RegExp(`(?:\\s|^)${name}=(?:"([^"]*)"|'([^']*)')`).exec(raw)
    return m?.[1] ?? m?.[2]
  }
  const tag = (name: string): string | undefined =>
    new RegExp(`<${name}\\b[^<>]*>([^<]*)</${name}>`).exec(raw)?.[1]
  const fields = [attr('brief'), tag('title'), tag('summary')].map(v => cardPlain(v ?? ''))
  return cardText(fields, [attr('url') ?? ''])
}

export interface SegmentRenderOptions {
  resolveAt?: (qq: string, name?: string) => string
  skipReplyTag?: boolean
}

export interface OneBotLikeSegment {
  type?: string
  data?: Record<string, any>
}

function parseCqSegmentsFallback(raw: string): OneBotLikeSegment[] {
  const out: OneBotLikeSegment[] = []
  const re = /\[CQ:([a-z]+),([^\]]*)\]/g
  let last = 0
  for (const m of raw.matchAll(re)) {
    if (m.index !== undefined && m.index > last) {
      out.push({ type: 'text', data: { text: cqUnescape(raw.slice(last, m.index)) } })
    }
    const data: Record<string, string> = {}
    for (const pair of m[2].split(',')) {
      const eq = pair.indexOf('=')
      if (eq > 0) data[pair.slice(0, eq)] = cqUnescape(pair.slice(eq + 1))
    }
    out.push({ type: m[1], data })
    last = (m.index ?? 0) + m[0].length
  }
  if (last < raw.length) {
    out.push({ type: 'text', data: { text: cqUnescape(raw.slice(last)) } })
  }
  return out
}

/** Unified OneBot segment array / raw CQ string renderer shared across inbound, quotes, and forwards. */
export function renderOnebotSegmentText(
  message: unknown,
  rawFallback = '',
  opts: SegmentRenderOptions = {},
): string {
  const segs: OneBotLikeSegment[] = Array.isArray(message)
    ? message
    : parseCqSegmentsFallback(String(rawFallback ?? ''))
  return segs.map((seg) => {
    const t = String(seg?.type ?? seg?.data?.type ?? '')
    const data = seg?.data ?? {}
    switch (t) {
      case 'text':
        return String(data.text ?? data.content ?? '')
      case 'at': {
        const qq = String(data.qq ?? '')
        if (qq === 'all') return '@全体成员'
        return opts.resolveAt ? opts.resolveAt(qq, data.name) : `@${qq}`
      }
      case 'image':
        return '[图片]'
      case 'face':
        return describeFaceMetadata(data)
      case 'mface':
        return describeMfaceMetadata(data)
      case 'record':
        return '[语音]'
      case 'video':
        return '[视频]'
      case 'reply':
        return opts.skipReplyTag ? '' : '[引用]'
      case 'markdown':
        return String(data.content ?? '[富文本]')
      case 'file': {
        const st = Number(data.size ?? data.file_size ?? 0)
        const mb = st > 0 ? ` ${(st / 1024 / 1024).toFixed(1)}MB` : ''
        return `[文件 ${String(data.name ?? data.file ?? '未命名')}${mb}]`
      }
      case 'forward':
        return '[合并转发]'
      case 'json':
        return cardFromJson(data.data)
      case 'xml':
        return cardFromXml(data.data)
      case 'share':
        return data.title ? `[链接:${cardPlain(String(data.title))}]` : '[链接]'
      case 'location':
        return data.title ? `[位置:${cardPlain(String(data.title))}]` : '[位置]'
      case 'contact':
        return data.name ? `[名片:${cardPlain(String(data.name))}]` : '[名片]'
      case 'dice':
        return `[骰子 ${String(data.result ?? '')}]`
      case 'rps':
        return `[猜拳 ${String(data.result ?? '')}]`
      case 'poke':
        return '[戳一戳]'
      case 'music':
        return `[音乐 ${String(data.title ?? '')}]`
      case 'redbag':
        return '[红包]'
      case 'gift':
        return '[礼物]'
      default:
        return ''
    }
  }).join('').trim()
}

export type InlineSegment = { type: 'text', text: string } | { type: 'at', qq: string }

/** Split inline `[[at:QQ号或昵称]]` markers into real OneBot `at` and `text` segments. */
export function splitInlineAtSegments(
  text: string,
  resolveTarget?: (raw: string) => string,
): InlineSegment[] {
  const re = /\[\[at:([^\]\n]{1,32})\]\]/g
  const matches = [...String(text ?? '').matchAll(re)]
  if (!matches.length) {
    return text ? [{ type: 'text', text }] : []
  }
  const segs: InlineSegment[] = []
  let last = 0
  for (const m of matches) {
    const idx = m.index ?? 0
    if (idx > last) {
      segs.push({ type: 'text', text: text.slice(last, idx) })
    }
    const rawTarget = String(m[1] ?? '').trim()
    const qq = resolveTarget
      ? resolveTarget(rawTarget)
      : (/^[1-9]\d{4,11}$/.test(rawTarget) ? rawTarget : '')
    if (/^[1-9]\d{4,11}$/.test(qq)) {
      segs.push({ type: 'at', qq })
    }
    else if (rawTarget) {
      segs.push({ type: 'text', text: `@${rawTarget}` })
    }
    last = idx + m[0].length
  }
  if (last < text.length) {
    segs.push({ type: 'text', text: text.slice(last) })
  }
  return segs.filter(seg => seg.type === 'at' || seg.text !== '')
}

/**
 * Check whether an utterance directly addresses the bot at its opening (`vocative`),
 * avoiding accidental mid-sentence mentions or banter ("刚才差点听了大肥鱼的话", "傻鱼").
 */
export function detectVocativeWakeName(text: string, names: readonly string[]): boolean {
  let clean = String(text ?? '').trim()
  // Strip leading quote prefix or @mentions before inspecting the opening words.
  clean = clean.replace(/^\[引用[^\n]*\]\s*(?:（[^）\n]*）)?\s*/g, '').trim()
  clean = clean.replace(/^(?:@[^\s]+\s*)+/, '').trim()
  if (!clean) return false
  const lower = clean.toLowerCase()
  return names.some((rawName) => {
    const wake = String(rawName ?? '').trim().toLowerCase()
    if (!wake) return false
    if (!lower.startsWith(wake)) return false
    if (lower.length === wake.length) return true
    const next = lower[wake.length]
    if (wake.length === 1) return /[\s,，.。!！?？:：~～、吧啊呀呢哦嘛]/.test(next)
    if (/[a-z0-9]$/i.test(wake)) return !/[a-z0-9_]/i.test(next)
    return true
  })
}

export interface GroupWakeEvaluation {
  vocativeNameHit: boolean
  midNameHit: boolean
  kwHit: boolean
  ownerHit: boolean
  directed: boolean
  wake: boolean
}

export function evaluateGroupWake(input: {
  text: string
  names: readonly string[]
  keywords: readonly string[]
  atBot: boolean
  atOthers: readonly string[]
  quotedSelf: boolean
  isOwner: boolean
  replyToOwnerInGroup: boolean
  ownerTalkingToOther?: boolean
  observeOnly: boolean
  probHit: boolean
}): GroupWakeEvaluation {
  const vocativeNameHit = detectVocativeWakeName(input.text, input.names)
  const lowerText = String(input.text ?? '').toLowerCase()
  const midNameHit = !vocativeNameHit && input.names.some((rawName) => {
    const n = String(rawName ?? '').trim().toLowerCase()
    return n.length >= 2 && lowerText.includes(n)
  })
  // Ignore single-character keywords ("鱼") for unsolicited matching to stop false triggers.
  const kwHit = input.keywords.some((rawKw) => {
    const k = String(rawKw ?? '').trim().toLowerCase()
    return k.length >= 2 && lowerText.includes(k)
  })
  // Direct call: explicit @bot, quoting bot, or vocative call at start of utterance.
  const directed = input.atBot || input.quotedSelf || vocativeNameHit
  // Messages explicitly @-ing other group members (and not directly calling AIRI) are addressed to them,
  // never an unsolicited wake target even if AIRI's nickname appears in the middle.
  const suppressedByAtOther = input.atOthers.length > 0 && !directed
  const suppressedOwnerFollowUp = input.isOwner && input.ownerTalkingToOther === true && !directed
  const ownerHit = input.replyToOwnerInGroup
    && input.isOwner
    && !suppressedByAtOther
    && !suppressedOwnerFollowUp
    && (input.atOthers.length === 0 || input.atBot || vocativeNameHit)
  const wake = input.observeOnly
    ? (input.atBot || input.quotedSelf)
    : (directed || (!suppressedByAtOther && (midNameHit || kwHit || ownerHit || (!suppressedOwnerFollowUp && input.probHit))))
  return { vocativeNameHit, midNameHit, kwHit, ownerHit, directed, wake }
}

export interface TriggerSummaryInput {
  atBot?: boolean
  nameHit?: boolean
  kwHit?: boolean
  ownerHit?: boolean
  probHit?: boolean
  quotedSelf?: boolean
  poke?: boolean
  atOthers?: readonly string[]
}

/** Merge triggers across drained observer lines; skip `atOthers` blocking when open chatter followed or dominates. */
export function mergeObservedWakeTriggers(
  lines: ReadonlyArray<{ text?: string, triggers?: TriggerSummaryInput }>,
): Omit<TriggerSummaryInput, 'atOthers'> & { observe: true, atOthers?: string[] } {
  let atBot = false
  let nameHit = false
  let kwHit = false
  let ownerHit = false
  let quotedSelf = false
  let openCount = 0
  const trailingAtOthers = new Set<string>()
  for (const line of lines) {
    const tr = line.triggers
    const lineAtOthers = tr?.atOthers ?? []
    const substantive = String(line.text ?? '').replace(/\[图片内容\][^\n]*/g, '').replace(/\[图片\]/g, '').trim()
    if (tr?.atBot) atBot = true
    if (tr?.nameHit) nameHit = true
    if (tr?.kwHit) kwHit = true
    if (tr?.quotedSelf) quotedSelf = true
    if (tr?.ownerHit && lineAtOthers.length === 0) ownerHit = true
    if (lineAtOthers.length > 0 && !tr?.atBot && !tr?.quotedSelf && !tr?.nameHit) {
      for (const other of lineAtOthers) trailingAtOthers.add(other)
    }
    else if (substantive.length > 0 || tr?.atBot || tr?.quotedSelf || tr?.nameHit || tr?.ownerHit) {
      openCount++
      trailingAtOthers.clear()
    }
  }
  const atOthers = openCount < 2 && trailingAtOthers.size > 0 ? [...trailingAtOthers] : []
  return {
    atBot,
    nameHit,
    kwHit,
    ownerHit,
    quotedSelf,
    observe: true,
    ...(atOthers.length ? { atOthers } : {}),
  }
}

/** Cheap zero-LLM bystander screen: skip sticker-only / single-speaker noise unless genuine group conversation arrived. */
export function isBystanderBatchWorthy(
  lines: ReadonlyArray<{ text: string, userId?: number, nick?: string, triggers?: TriggerSummaryInput }>,
  minActiveCount: number,
  topics: readonly string[] = [],
): boolean {
  if (!lines.length) return false
  const stripImg = (raw: string) =>
    String(raw ?? '')
      .replace(/\[图片(?:\d+)?内容\][^\n]*/g, '')
      .replace(/\[图片\]/g, '')
      .replace(/\[表情[^\]]*\]/g, '')
      .trim()

  for (const line of lines) {
    const tr = line.triggers
    if (tr?.ownerHit || tr?.atBot || tr?.quotedSelf || tr?.nameHit || tr?.kwHit) return true
  }

  const substantive = lines.filter((l) => {
    const clean = stripImg(l.text)
    if (clean.length < 4) return false
    // Ignore low-signal spam echoes like "+1", "666", "草", "哈哈哈哈".
    if (/^(?:[+＋]1|6+|哈+|草+|？+|\?+|！+|!+|啊+|嗯+|哦+)$/.test(clean)) return false
    return true
  })

  if (substantive.length < Math.min(2, minActiveCount))
    return false

  // Require at least two distinct participants so one person or one bot rambling alone does not summon a chime-in.
  const distinctSpeakers = new Set(
    substantive.map(l => (l.userId && l.userId > 0 ? `u:${l.userId}` : `n:${String(l.nick ?? '').trim()}`)).filter(Boolean),
  )
  if (distinctSpeakers.size < 2)
    return false

  for (const line of substantive) {
    const txt = stripImg(line.text)
    if (txt.length >= 6 && (/[?？]\s*$/.test(txt) || /[吗呢么]$/.test(txt)))
      return true
    const lower = txt.toLowerCase()
    if (topics.some((t) => {
      const needle = String(t ?? '').trim().toLowerCase()
      return needle.length >= 2 && lower.includes(needle)
    })) {
      return true
    }
  }

  return substantive.length >= minActiveCount
}

/** Exclude incoming batch lines from the trailing history slice to eliminate double-injection. */
export function excludeCurrentBatchFromRecent<T extends { messageId?: number, speaker?: string, text?: string }>(
  recent: readonly T[],
  batchLines: ReadonlyArray<{ messageId?: number, nick?: string, text?: string }>,
): T[] {
  if (!batchLines.length || !recent.length) return [...recent]
  const batchIds = new Set(batchLines.map(l => Number(l.messageId || 0)).filter(id => id !== 0))
  const out = [...recent]
  // Pop from the tail while matching batch message ids or trailing synthetic/zero-id duplicates.
  let remainingNoId = batchLines.filter(l => !l.messageId)
  while (out.length > 0) {
    const tail = out[out.length - 1]
    const tid = Number(tail.messageId || 0)
    if (tid !== 0 && batchIds.has(tid)) {
      batchIds.delete(tid)
      out.pop()
      continue
    }
    if (tid === 0 && remainingNoId.length > 0) {
      const lastNoId = remainingNoId[remainingNoId.length - 1]
      if (tail.speaker === lastNoId.nick && tail.text === lastNoId.text) {
        remainingNoId = remainingNoId.slice(0, -1)
        out.pop()
        continue
      }
    }
    break
  }
  return out
}

/** Condense older verbose image descriptions in context so memes do not evict real dialogue. */
export function compactImageTextForContext(text: string, maxCaptionChars = 85): string {
  return String(text ?? '').replace(/\[图片(?:\d+)?内容\]\s*([^\n]+)/g, (_m, body: string) => {
    const compact = body.replace(/\s+/g, ' ').trim()
    if (compact.length <= maxCaptionChars) return `[图片内容] ${compact}`
    return `[图片内容] ${compact.slice(0, maxCaptionChars - 1)}…`
  })
}

export type TurnPrivilegeRole = 'owner' | 'member'

/**
 * Determine fail-closed turn privilege: `'owner'` only in owner DM, or in group
 * when all actionable incoming triggers came strictly from `ownerId` and no non-owner
 * directly addressed/replied to the bot inside the same batch.
 */
export function resolveBatchTurnRole(opts: {
  isOwnerPrivate: boolean
  ownerId: number
  lines: ReadonlyArray<{
    userId?: number
    triggers?: TriggerSummaryInput
  }>
}): TurnPrivilegeRole {
  if (opts.isOwnerPrivate) return 'owner'
  if (!opts.ownerId || !opts.lines.length) return 'member'
  const otherDirected = opts.lines.some(l =>
    Number(l.userId) !== Number(opts.ownerId)
    && Boolean(l.triggers?.atBot || l.triggers?.quotedSelf || l.triggers?.nameHit || l.triggers?.poke),
  )
  if (otherDirected) return 'member'
  const actionable = opts.lines.filter(l =>
    Boolean(l.triggers?.ownerHit || l.triggers?.atBot || l.triggers?.quotedSelf || l.triggers?.nameHit),
  )
  if (actionable.length > 0 && actionable.every(l => Number(l.userId) === Number(opts.ownerId))) {
    return 'owner'
  }
  return opts.lines.every(l => Number(l.userId) === Number(opts.ownerId)) ? 'owner' : 'member'
}

/** Per-conversation FIFO async chain so slow media enrichment never reorders chat messages. */
export class ConvoSerialQueue {
  private readonly chains = new Map<string, Promise<void>>()

  enqueue(key: string, task: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    const next = prev
      .catch(() => undefined)
      .then(task)
      .catch(() => undefined)
      .finally(() => {
        if (this.chains.get(key) === next) {
          this.chains.delete(key)
        }
      })
    this.chains.set(key, next)
    return next
  }

  pendingCount(): number {
    return this.chains.size
  }
}

/** Per-model rate-limit / quota cooldown tracker (avoids hitting exhausted 429 models every turn). */
export class ModelCooldownTracker {
  private readonly blockedUntil = new Map<string, number>()

  isCoolingDown(model: string, now = Date.now()): boolean {
    const until = this.blockedUntil.get(model)
    if (until === undefined) return false
    if (now >= until) {
      this.blockedUntil.delete(model)
      return false
    }
    return true
  }

  markCooldown(model: string, durationMs: number, now = Date.now()): void {
    if (!model || durationMs <= 0) return
    this.blockedUntil.set(model, now + durationMs)
  }

  clear(model?: string): void {
    if (model) this.blockedUntil.delete(model)
    else this.blockedUntil.clear()
  }
}

const SILENCE_RATIONALE_PATTERNS: RegExp[] = [
  // Leaked Track1/Observer self-narration (e.g. "Reason: 群里没人在叫我，刚才的话题也没什么好接的，继续潜水。")
  /^(?:reason|理由|原因|判定)\s*[:：][\s\S]{0,200}(?:没(?:有人|人)?(?:在?叫我|@我|提我|问我)|没什么好接|没想接|不(?:太)?适合接|不(?:需)?要?(?:回复|回|接|说话|插话)|继续潜水|保持沉默|先?潜水|继续旁观)/i,
  // Standalone decision / internal monologue about lurking or skipping a topic
  /^(?:刚才的话题也没什么好接的|没什么好接的话题|没想接的话题|群里没人在叫我)[，,、。\s]*(?:先?继续)?(?:潜水|保持沉默|旁观|不说话|不回了)?[。!！~～\s]*$/,
  /^(?:(?:群里|这里)?没人在?叫我|(?:我)?先?继续潜水|(?:我)?继续旁观|(?:我)?(?:还是)?保持沉默|没什么好接的|不需要回复|不回复)[。!！~～\s]*$/,
  // Leaked prompt/tool descriptions (including truncated leftovers after tool name stripping, e.g. "的作用是决定这次不回复…")
  /^(?:的?(?:作用|功能|用处|用途)是|是?用来|用于)?决定这次不回复(?:[，,。\s]|$)/,
  /(?:例如群里只是路过提到你|路过提到你[、,，]\s*没什么好回的|潜水时等人叫你再决定要不要出声)/,
  // Leaked tool-wrapup narration (e.g. "（已经把赞送出去啦，就不再多刷屏了~）")
  /^(?:已经?|刚[刚才]?)\s*(?:把(?:赞|表情|消息|回复|提醒)?(?:送出|发出|点|贴|发|设|记|提交)(?:去|完|好)?了?|完成(?:了这个)?操作)[啦呀啊嘛哦呢~～，,、。\s]*(?:就)?(?:不再|不用|不必|不)(?:多)?(?:刷屏|打扰|多说|废话|重复(?:发|回|发消息)|回复|出声|说话|插话)(?:了|啦|咯)?[。!！~～\s]*$/,
]

export const QQ_TOOL_NAME_PATTERN = '(?:qq_|farm_|reminder_|engineer_|smarthome_|okm_)[a-z0-9_]+'
const TOOL_NAME_ANY_RE = new RegExp(QQ_TOOL_NAME_PATTERN, 'i')
const TOOL_NAME_G_RE = new RegExp(QQ_TOOL_NAME_PATTERN, 'gi')
const TOOL_EXPLANATION_LINE_RE = new RegExp(
  `^(?:${QQ_TOOL_NAME_PATTERN})\\s*(?:的(?:作用|功能|用处|用途|意思)(?:就)?是|是?用来|用于|是指|负责|表示|用于表示)`,
  'i',
)

export interface ToolTextStripResult {
  text: string
  hadToolText: boolean
  silentTool: boolean
  form: 'pure-tool-name' | 'tool-with-arg-blocks' | 'tool-name-plus-sentence' | 'tool-doc-explanation' | ''
}

/**
 * Strip leaked tool calls, tool names, and self-explanations of internal tools before sending to QQ.
 */
export function stripToolCallText(raw: string): ToolTextStripResult {
  const input = String(raw ?? '')
  const trimmed = input.trim()
  if (!trimmed)
    return { text: '', hadToolText: false, silentTool: false, form: '' }
  const leading = trimmed.match(new RegExp(`^(${QQ_TOOL_NAME_PATTERN})`, 'i'))
  const leadingToolName = leading ? leading[1].toLowerCase() : ''
  const hadArgBlocks = /<arg_(?:key|value):/i.test(input)
  const hadToolName = TOOL_NAME_ANY_RE.test(input)
  if (!leadingToolName && !hadArgBlocks && !hadToolName)
    return { text: trimmed, hadToolText: false, silentTool: false, form: '' }

  // Drop entire lines that explain what an internal tool does (e.g. "qq_stay_silent的作用是…").
  const nonDocLines = input.split(/\r?\n/).filter(line => !TOOL_EXPLANATION_LINE_RE.test(line.trim()))
  const hadToolDocLine = nonDocLines.length < input.split(/\r?\n/).length
  let text = nonDocLines.join('\n')

  text = text.replace(/<arg_(?:key|value):[^>]*>[\s\S]*?<\/arg_(?:key|value):[^>]*>/gi, ' ')
  text = text.replace(/<\/?arg_(?:key|value):[^>]*>/gi, ' ')
  text = text.replace(/<\/?(?:tool_call|tool_calls|function_call|function_calls)[^>]*>/gi, ' ')
  text = text.replace(/<\|[^|]*\|>/g, ' ')
  text = text.replace(new RegExp(`${QQ_TOOL_NAME_PATTERN}\\s*\\(\\s*\\{[\\s\\S]*?\\}\\s*\\)`, 'gi'), ' ')
  text = text.replace(TOOL_NAME_G_RE, ' ')
  text = text.replace(/[ \t]{2,}/g, ' ')
  text = text.replace(/ *\n */g, '\n')
  text = text.replace(/\n{3,}/g, '\n\n')
  text = text.trim()

  const form: ToolTextStripResult['form'] = text
    ? 'tool-name-plus-sentence'
    : (hadToolDocLine ? 'tool-doc-explanation' : (hadArgBlocks ? 'tool-with-arg-blocks' : 'pure-tool-name'))
  const silentTool = leadingToolName === 'qq_stay_silent' && !text
  return { text, hadToolText: true, silentTool, form }
}

/**
 * Detect leaked internal silence rationales that must swallow the reply (`silent = true`)
 * rather than being sent to a QQ chat, while preserving normal prose mentioning swimming/diving.
 */
export function isLeakedSilenceRationale(raw: string): boolean {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^[（("「『]+|[）)"」』]+$/g, '')
    .trim()
  if (!cleaned || cleaned.length > 240)
    return false
  return SILENCE_RATIONALE_PATTERNS.some(re => re.test(cleaned))
}

const KAOMOJI_GLYPH_CLASS = '[｡･ω▽ﾟヾヽ≧≦ﾉ＾｀´•ᴗ✧♡﹏дД⊙◎￣¯εз]'
const GROUP_KAOMOJI_RE = new RegExp(`(?:\\([^()\\u4e00-\\u9fa5]{0,12}${KAOMOJI_GLYPH_CLASS}[^()\\u4e00-\\u9fa5]{0,12}\\)|（[^（）\\u4e00-\\u9fa5]{0,12}${KAOMOJI_GLYPH_CLASS}[^（）\\u4e00-\\u9fa5]{0,12}）|ヽ[^)\\n]{1,10}ノ)`, 'g')
const GROUP_OPENER_TEST_RE = /^(?:诶嘿|欸嘿|呜哇|呜呀|哼哼|诶|欸|唔|呜|哼)(?:[…\.，,、~～!\s]|(?=[\u4e00-\u9fa5]))/
const GROUP_OPENER_STRIP_RE = /^(?:诶嘿|欸嘿|呜哇|呜呀|哼哼|诶|欸|唔|呜|哼)[…\.，,、~～!\s]+/

/**
 * Lightly throttle repetitive group-chat AI tics (`🐳`, kaomoji, and repeated
 * interjection openers like `诶~/唔…/呜 /哼哼，`) based on the bot's last few turns.
 * Never touches code blocks, voice markers, or short expressive replies like "嗯？".
 */
export function softenGroupStyleTics(raw: string, recentSelf: string[]): string {
  const input = String(raw ?? '').trim()
  if (!input || input.includes('```') || /^\s*\[语音\]/.test(input)) {
    return input
  }
  let out = input
  const tail3 = recentSelf.slice(-3).map(s => String(s ?? '').trim()).filter(Boolean)
  const tail2 = tail3.slice(-2)

  // 1) Throttle repeating `🐳` when used in any of the last 3 self messages.
  if (tail3.some(s => s.includes('🐳')) && out.includes('🐳')) {
    const stripped = out.replace(/\s*🐳+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim()
    if (stripped) out = stripped
  }

  // 2) Throttle repeating kaomoji like `(｡･ω･｡)` when used in any of the last 3 self messages.
  if (tail3.some(s => GROUP_KAOMOJI_RE.test(s))) {
    GROUP_KAOMOJI_RE.lastIndex = 0
    const stripped = out.replace(GROUP_KAOMOJI_RE, ' ').replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim()
    GROUP_KAOMOJI_RE.lastIndex = 0
    if (stripped) out = stripped
  }
  else {
    GROUP_KAOMOJI_RE.lastIndex = 0
  }

  // 3) Throttle repeating `诶~/唔…/呜 /哼哼，` openers when used in any of the last 2 self messages.
  if (tail2.some(s => GROUP_OPENER_TEST_RE.test(s))) {
    const match = out.match(GROUP_OPENER_STRIP_RE)
    if (match) {
      const rest = out.slice(match[0].length).trim()
      if ([...rest].length >= 4 && !/^[?!？！。，,、…]/.test(rest)) {
        out = rest
      }
    }
  }

  return out.trim()
}

export interface GroupAutoReplyGateInput {
  directed: boolean
  ownerFollowUpOnly: boolean
  lastReplyTargetOwner?: boolean
  lastReplyWasDirected?: boolean
  lastReplyAt: number
  autoReplyCount: number
  maxAutoReplies: number
  minReplyIntervalMs: number
  autoResetAfterMs?: number
  nowMs?: number
}

export interface GroupAutoReplyGateResult {
  blocked: '' | 'skipped:round-limit' | 'skipped:interval'
  count: number
  bypassInterval: boolean
  resetCountOnPass: boolean
}

/**
 * Evaluate whether an unprompted group turn may proceed.
 * Unlike direct mentions (`directed`), unprompted turns never bypass `minReplyIntervalMs`
 * except once right after a directed owner reply, and `autoReplyCount` cools down after
 * `autoResetAfterMs` (default 10 min) so groups are not locked out permanently.
 */
export function evaluateGroupAutoReplyGate(input: GroupAutoReplyGateInput): GroupAutoReplyGateResult {
  if (input.directed) {
    return { blocked: '', count: 0, bypassInterval: true, resetCountOnPass: true }
  }
  const nowMs = input.nowMs ?? Date.now()
  const cooldownResetMs = Math.max(60_000, Number(input.autoResetAfterMs ?? 600_000))
  const cooledDown = input.lastReplyAt > 0 && (nowMs - input.lastReplyAt) >= cooldownResetMs
  const effectiveCount = cooledDown ? 0 : input.autoReplyCount
  const cap = Math.max(0, Number(input.maxAutoReplies))
  if (effectiveCount >= cap) {
    return { blocked: 'skipped:round-limit', count: effectiveCount, bypassInterval: false, resetCountOnPass: false }
  }
  const activeOwnerFollowUp = input.ownerFollowUpOnly
    && input.lastReplyTargetOwner === true
    && input.lastReplyWasDirected === true
    && input.lastReplyAt > 0
    && (nowMs - input.lastReplyAt) < 120_000
  const minGap = Math.max(0, Number(input.minReplyIntervalMs))
  if (!activeOwnerFollowUp && input.lastReplyAt > 0 && (nowMs - input.lastReplyAt) < minGap) {
    return { blocked: 'skipped:interval', count: effectiveCount, bypassInterval: false, resetCountOnPass: false }
  }
  return { blocked: '', count: effectiveCount, bypassInterval: activeOwnerFollowUp, resetCountOnPass: cooledDown && input.autoReplyCount > 0 }
}

/**
 * Stepped/anchored context window for high Prompt Cache hit rates.
 * Instead of sliding `slice(-N)` on every incoming message (which shifts index 0
 * and invalidates the entire history KV cache), pin the start anchor so the window
 * grows from `minKeep` up to `maxKeep` with an identical prefix, then re-anchors
 * cleanly back to `minKeep`.
 */
export function selectAnchoredContextWindow<T>(
  items: readonly T[],
  anchor: T | null | undefined,
  minKeep = 16,
  maxKeep = 28,
): { window: T[], anchor: T | null, reset: boolean } {
  const safeMin = Math.max(1, Math.floor(minKeep))
  const safeMax = Math.max(safeMin, Math.floor(maxKeep))
  if (!items.length) return { window: [], anchor: null, reset: false }
  const idx = anchor ? items.indexOf(anchor) : -1
  const span = idx >= 0 ? items.length - idx : items.length + 1
  if (idx >= 0 && span <= safeMax) {
    return { window: items.slice(idx), anchor: items[idx], reset: false }
  }
  const startIdx = Math.max(0, items.length - safeMin)
  return {
    window: items.slice(startIdx),
    anchor: items[startIdx] ?? null,
    reset: true,
  }
}
