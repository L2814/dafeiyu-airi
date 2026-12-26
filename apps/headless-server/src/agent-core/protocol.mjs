export const PLAIN_INDENT = '\u3000\u3000'

/** Strip control characters, XML/markup metacharacters, and brackets from sender names. */
export function sanitizeNickname(raw) {
  const printable = String(raw ?? '')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u0000-\u001F\u007F-\u009F<>&"'[\]（）]/g, '')
  const collapsed = printable.replace(/\s+/g, ' ').trim()
  const chars = [...collapsed]
  return chars.length <= 32 ? collapsed : chars.slice(0, 32).join('')
}

/** Format an epoch millisecond timestamp as `HH:MM` in Asia/Shanghai (24h). */
export function formatClockMs(tsMs) {
  const ms = Number(tsMs)
  const date = Number.isFinite(ms) && ms > 0 ? new Date(ms) : new Date()
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

export function resolveSpeakerRole(input) {
  if (input.speakerKind === 'self' || input.speakerKind === 'owner' || input.speakerKind === 'member' || input.speakerKind === 'system') {
    return input.speakerKind
  }
  const uid = Number(input.userId ?? 0)
  if (input.selfId > 0 && uid === Number(input.selfId)) {
    return 'self'
  }
  if (input.ownerId > 0 && uid === Number(input.ownerId)) {
    return 'owner'
  }
  if (!uid && String(input.speaker ?? '') === '系统') {
    return 'system'
  }
  return 'member'
}

/**
 * Authoritative self-message check based on structured `speakerKind` or trusted OneBot `selfId`.
 * Never inspects display nickname prefixes (avoids spoofing by users named "你...").
 */
export function isSelfContextLine(
  line,
  selfId,
) {
  if (!line)
    return false
  if (line.speakerKind === 'self' || line.speakerKind === 'owner' || line.speakerKind === 'member' || line.speakerKind === 'system') {
    return line.speakerKind === 'self'
  }
  return Number(selfId) > 0 && Number(line.userId ?? 0) === Number(selfId)
}

/**
 * Indent every line of untrusted message payload with two full-width spaces
 * so forged newlines inside chat text cannot impersonate column-0 framework headers.
 */
export function indentPlainBody(content) {
  return String(content ?? '')
    .split(/\r\n?|\n|[\u0085\u2028\u2029]/)
    .map(line => PLAIN_INDENT + line)
    .join('\n')
}

/**
 * Render one chat line with verified timestamp, authoritative role badge (`主人` vs `群友`),
 * protocol UID, message id, and indented payload body.
 */
export function formatSpeakerBlock(opts) {
  const clock = formatClockMs(opts.ts)
  const role = resolveSpeakerRole(opts)
  const midPart = opts.messageId && Number(opts.messageId) !== 0 ? ` [msg:${opts.messageId}]` : ''
  const nick = sanitizeNickname(opts.speaker) || (opts.userId ? String(opts.userId) : '用户')
  let header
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
 * Determine fail-closed turn privilege: `'owner'` only in owner DM, or in group
 * when all actionable incoming triggers came strictly from `ownerId` and no non-owner
 * directly addressed/replied to the bot inside the same batch.
 */
export function resolveBatchTurnRole(opts) {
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

/**
 * Evaluate whether an unprompted group turn may proceed.
 * Unlike direct mentions (`directed`), unprompted turns never bypass `minReplyIntervalMs`
 * except once right after a directed owner reply, and `autoReplyCount` cools down after
 * `autoResetAfterMs` (default 10 min) so groups are not locked out permanently.
 */
export function evaluateGroupAutoReplyGate(input) {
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
export function selectAnchoredContextWindow(
  items,
  anchor,
  minKeep = 16,
  maxKeep = 28,
) {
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

/** Split a long reply into bubbles at newline / sentence boundaries, never splitting a UTF-16 surrogate pair. */
export function splitBubbles(text, max = 280) {
  const t = text.trim()
  if (t.length <= max) return [t]
  const parts = []
  let rest = t
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max - 1)
    if (cut < max * 0.4) cut = Math.max(rest.lastIndexOf('。', max - 1), rest.lastIndexOf('？', max - 1), rest.lastIndexOf('！', max - 1))
    cut = cut < max * 0.4 ? max : cut + 1
    if (/[\uD800-\uDBFF]/u.test(rest[cut - 1]) && /[\uDC00-\uDFFF]/u.test(rest[cut])) cut--
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) parts.push(rest)
  return parts.filter(Boolean)
}
