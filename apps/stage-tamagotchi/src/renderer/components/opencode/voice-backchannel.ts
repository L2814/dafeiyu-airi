const NEGATION_OR_STOP_RE = /(?:停|等|别|不要|不用|不对|不是|不行|换|算了|闭嘴|打住|暂停|安静|打开|关闭|帮我|查|看|吗|什么|怎么|为啥|为什么|哪个|多少|[?？])/
const STRIP_PUNCT_RE = /[\s\p{P}\p{S}]+/gu

const BACKCHANNEL_SET = new Set([
  '嗯',
  '嗯哼',
  '嗯嗯',
  '唔',
  '哦',
  '喔',
  '噢',
  '啊',
  '对',
  '对对',
  '是',
  '是啊',
  '是的',
  '对啊',
  '好',
  '好的',
  '好嘞',
  '好呀',
  '好吧',
  '行',
  '行吧',
  '没错',
  '确实',
  '原来如此',
  '这样啊',
  '这样呀',
  '是这样',
  '了解',
  '明白',
  '收到',
  '继续',
  '哈',
  '哈哈',
  '呵呵',
  '嘿嘿',
  '不错',
  '牛',
  '厉害',
  '可以',
  'ok',
  'okay',
  'yes',
  'yeah',
  'yep',
  'uhhuh',
  'mhm',
  'aha',
  'ic',
])

function collapseRepeats(norm: string): string {
  // Collapse 2+ identical consecutive CJK filler characters ("嗯嗯嗯" -> "嗯", "哈哈哈" -> "哈")
  const collapsedSingle = norm.replace(/([嗯哦啊对是行好哈呵嘿])\1+/gu, '$1')
  if (collapsedSingle === '哈' || collapsedSingle === '呵' || collapsedSingle === '嘿')
    return `${collapsedSingle}${collapsedSingle}`
  return collapsedSingle
}

export function isBackchannelUtterance(raw: string): boolean {
  const trimmed = String(raw || '').trim()
  if (!trimmed)
    return false
  if (NEGATION_OR_STOP_RE.test(trimmed))
    return false

  const norm = trimmed.replace(STRIP_PUNCT_RE, '').toLowerCase()
  if (!norm || Array.from(norm).length > 6)
    return false

  if (BACKCHANNEL_SET.has(norm))
    return true

  const collapsed = collapseRepeats(norm)
  return BACKCHANNEL_SET.has(collapsed)
}

export type BargeInPartialDecision = 'undecided' | 'backchannel' | 'interrupt'

/**
 * Decide in real time during assistant playback ducking whether a streaming partial
 * transcript is merely a polite backchannel ("嗯/对/哈哈") or a real interruption.
 */
export function classifyBargeInPartial(
  partialText: string,
  elapsedMs: number,
  options?: { maxDuckHoldMs?: number },
): BargeInPartialDecision {
  const maxDuckHoldMs = options?.maxDuckHoldMs ?? 1100
  const trimmed = String(partialText || '').trim()

  if (trimmed && NEGATION_OR_STOP_RE.test(trimmed))
    return 'interrupt'

  const norm = trimmed.replace(STRIP_PUNCT_RE, '').toLowerCase()
  const charLen = Array.from(norm).length

  if (charLen === 0)
    return 'undecided'

  if (elapsedMs >= maxDuckHoldMs)
    return isBackchannelUtterance(norm) ? 'backchannel' : 'interrupt'

  if (isBackchannelUtterance(norm))
    return 'backchannel'

  // Once >= 2 non-backchannel characters appear, commit interruption immediately
  if (charLen >= 2)
    return 'interrupt'

  return 'undecided'
}
