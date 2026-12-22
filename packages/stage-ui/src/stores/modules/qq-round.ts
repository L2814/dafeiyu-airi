/**
 * QQ wake decision + bridge rate limiter.
 *
 * Reconstructed verbatim from the pre-cleanup production build
 * (`C:\tmp\airi-out-backup-2320\bundle\main\index.mjs`, region
 * `../../packages/stage-ui/src/stores/modules/qq-round.ts`) after the original source file was
 * lost in the repository cleanup. The JavaScript logic (priorities, regexes, limiter window) is
 * identical to the shipped bundle; only type annotations were added back.
 */

/** Higher wins when several reasons land in the same batch window. Mirrors the bridge's upgrade rule. */
export const WAKE_PRIORITY = {
  bootstrap: 50,
  private: 40,
  mention: 35,
  question: 30,
  keyword: 25,
  growth: 10,
} as const

export type QqWakeReason = keyof typeof WAKE_PRIORITY

const QUESTION_TAIL = /[?？]\s*$/
const QUESTION_WORDS = /(?:吗|呢|怎么|为什么|如何|啥时候|几点|在哪|是不是|能不能|有没有|好不好)/

/** Minimal shape of a bridge message needed to decide a wake. */
export interface QqRoundMessage {
  seq?: number | string
  text?: string | null
  sender?: string
  isSelf?: boolean
  at?: number
}

export interface QqWakeContext {
  messages: QqRoundMessage[]
  readThroughSeq?: number | string
  /** Names that count as "someone talked to me", from the character card. */
  botNames?: string[]
  /** Words she asked to be woken for. */
  keywords?: string[]
}

export type QqWakeResult =
  | { wake: false }
  | { wake: true, reason: QqWakeReason, seq: number, detail: string }

function numericSeq(message: QqRoundMessage): number {
  const value = Number(message.seq)
  return Number.isFinite(value) ? value : 0
}

function textOf(message: QqRoundMessage): string {
  return String(message.text ?? '').trim()
}

function mentionsMe(message: QqRoundMessage, botNames: string[]): boolean {
  if (!botNames.length)
    return false
  const text = textOf(message)
  return botNames.some(name => !!name && text.includes(name))
}

function isQuestion(text: string): boolean {
  if (!text)
    return false
  return QUESTION_TAIL.test(text) || QUESTION_WORDS.test(text)
}

/**
 * Why should she look at this conversation? Returns the strongest reason among the messages she has
 * not been shown yet. The order is the bridge's: being named wins, then a question, then a keyword,
 * and plain activity only counts as the weakest reason.
 */
export function evaluateQqWake(context: QqWakeContext): QqWakeResult {
  const { messages, botNames = [], keywords = [] } = context
  const readThrough = Number(context.readThroughSeq) || 0
  const fresh = messages.filter(message => !message.isSelf && numericSeq(message) > readThrough)
  if (!fresh.length)
    return { wake: false }

  const candidates: { reason: QqWakeReason, message: QqRoundMessage }[] = []
  for (const message of fresh) {
    const text = textOf(message)
    if (mentionsMe(message, botNames))
      candidates.push({ reason: 'mention', message })
    if (isQuestion(text))
      candidates.push({ reason: 'question', message })
    if (keywords.some(word => !!word && text.includes(word)))
      candidates.push({ reason: 'keyword', message })
    candidates.push({ reason: 'growth', message })
  }

  candidates.sort((left, right) => WAKE_PRIORITY[right.reason] - WAKE_PRIORITY[left.reason])
  const winner = candidates[0]!
  const who = winner.message.sender ?? '某人'
  const detail = winner.reason === 'mention'
    ? `有人叫了她的名字（${who}）`
    : winner.reason === 'question'
      ? `有人在问她（${who}）`
      : winner.reason === 'keyword'
        ? `出现了她要留意的话（${who}）`
        : `有新消息（${who}）`

  return {
    wake: true,
    reason: winner.reason,
    seq: numericSeq(winner.message),
    detail,
  }
}

export interface QqRateLimiterOptions {
  maxPerMinute?: number
  maxPerHour?: number
}

export type QqRateTakeResult =
  | { ok: true }
  | { ok: false, waitMs: number }

export interface QqRateLimiter {
  tryTake: (nowMs: number) => QqRateTakeResult
  /** For tests and for the panel's "next slot" hint. */
  stamps: () => number[]
}

/**
 * The bridge's limiter, which refuses to lose a wake: over the limit it hands back a delay and the
 * caller retries. Dropping would mean she silently misses the one message that mattered.
 */
export function createRateLimiter(options: QqRateLimiterOptions = {}): QqRateLimiter {
  const maxPerMinute = Math.max(1, options.maxPerMinute ?? 1)
  const maxPerHour = Math.max(1, options.maxPerHour ?? 12)
  const stamps: number[] = []

  function prune(nowMs: number): void {
    while (stamps.length && nowMs - stamps[0]! > 36e5)
      stamps.shift()
  }

  return {
    tryTake(nowMs: number): QqRateTakeResult {
      prune(nowMs)
      const lastMinute = stamps.filter(stamp => nowMs - stamp < 6e4)
      if (lastMinute.length >= maxPerMinute) {
        const oldest = lastMinute[0]!
        return { ok: false, waitMs: Math.max(1e3, 6e4 - (nowMs - oldest)) }
      }
      if (stamps.length >= maxPerHour) {
        const oldest = stamps[0]!
        return { ok: false, waitMs: Math.max(1e3, 36e5 - (nowMs - oldest)) }
      }
      stamps.push(nowMs)
      return { ok: true }
    },
    stamps() {
      return [...stamps]
    },
  }
}
