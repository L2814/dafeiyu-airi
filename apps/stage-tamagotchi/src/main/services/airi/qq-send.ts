import { readFile } from 'node:fs/promises'

import { createSendReservationLedger } from './qq-send-reservations'

/**
 * Sending is the only QQ capability that writes to the outside world, so it is
 * kept behind three independent gates:
 *
 * 1. a human confirmation dialog, always shown, defaulting to "cancel";
 * 2. a per-minute rate limit plus a duplicate guard, so a looping model cannot spam;
 * 3. the bridge's own agent token + quota checks (we never bypass them).
 *
 * This module holds the policy; it deliberately has no Electron or network import
 * so it can be unit-tested with injected fakes.
 */

export const MAX_TEXT_CHARS = 500
const RATE_WINDOW_MS = 60_000
const MAX_SENDS_PER_WINDOW = 6
const DUPLICATE_GUARD_MS = 30_000
const MIN_AGENT_TOKEN_LENGTH = 16
const SESSION_KEY_PATTERN = /^(?:group|private):\d{1,20}$/

/**
 * How long the companion stays quiet after the human typed in the same
 * conversation. Two minutes is roughly "this person is handling it right now";
 * anything longer starts to feel like the companion stopped caring.
 */
export const OWNER_QUIET_MS = 2 * 60_000

export interface QqSendInput {
  key: unknown
  text: unknown
  replyToMessageId?: unknown
  /** Only when the human explicitly asked the companion to speak on their behalf. */
  force?: unknown
}

export interface QqSendDeps {
  /** Human-friendly name for the conversation, falling back to the raw key. */
  resolveLabel: (key: string) => Promise<string>
  /** Per-conversation agent token from the bridge state file; `undefined` when unavailable. */
  readAgentToken: (key: string) => Promise<string | undefined>
  /** Actually posts to the bridge. Throws on transport/HTTP errors. */
  deliver: (args: { key: string, text: string, agentToken: string, replyToMessageId?: string }) => Promise<{ sent: number, failed: number, hint?: string, warn?: string }>
  /** Must return true only when the human explicitly approved this exact message. */
  confirm: (request: { key: string, label: string, text: string }) => Promise<boolean>
  /**
   * When the human last spoke in this conversation (milliseconds), read from the
   * bridge's recent messages. Absent reader means presence is not checked.
   */
  ownerActive?: (key: string) => Promise<number | undefined>
  ownerQuietMs?: number
  now?: () => number
  dryRun?: boolean
}

export interface QqSendResult {
  ok: boolean
  key?: string
  sent?: number
  cancelled?: boolean
  dryRun?: boolean
  preempted?: boolean
  ownerActiveAt?: number
  hint?: string
  warn?: string
  error?: string
}

/** The bridge mixes seconds and milliseconds depending on the build. */
function toMillis(at: unknown): number | undefined {
  const value = Number(at)
  if (!Number.isFinite(value) || value <= 0) return undefined
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
}

/**
 * When the human last spoke in a conversation, if that was recent enough for the
 * companion to yield. Bot and other members' messages never count: only the
 * owner's own words mean "I am here, let me answer".
 */
export function findOwnerActiveAt(
  messages: readonly { isOwner?: boolean, isSelf?: boolean, at?: number }[] | undefined,
  now: number,
  quietMs: number = OWNER_QUIET_MS,
): number | undefined {
  if (!Array.isArray(messages) || !messages.length) return undefined
  let latest: number | undefined
  for (const message of messages) {
    if (!message || message.isOwner !== true || message.isSelf === true) continue
    const at = toMillis(message.at)
    if (at === undefined) continue
    if (latest === undefined || at > latest) latest = at
  }
  if (latest === undefined) return undefined
  return now - latest <= quietMs ? latest : undefined
}

function describeWait(now: number, activeAt: number): string {
  const seconds = Math.max(1, Math.round((now - activeAt) / 1000))
  const wait = seconds < 90 ? `${seconds} 秒` : `${Math.round(seconds / 60)} 分钟`
  return `${wait}前`
}

export function isValidSendKey(value: unknown): value is string {
  return typeof value === 'string' && SESSION_KEY_PATTERN.test(value)
}

/** Reply ids may be negative in QQ, must be non-zero integers otherwise. */
export function parseReplyToMessageId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const raw = String(value).trim()
  if (!raw) return undefined
  if (!/^-?[1-9]\d*$/.test(raw)) return undefined
  return raw
}

/**
 * Reads one conversation's agent token out of `state/social-v2.json`.
 *
 * Returns `undefined` instead of throwing for every failure mode: a missing file,
 * a rotated schema, an unparsable payload or a conversation without a token. The
 * caller turns that into an actionable error message. The token is never logged.
 */
export async function readAgentTokenFromStateFile(stateFile: string, key: string): Promise<string | undefined> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(stateFile, 'utf8'))
  }
  catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const conversations = (parsed as { conversations?: unknown }).conversations
  if (!conversations || typeof conversations !== 'object') return undefined
  const state = (conversations as Record<string, unknown>)[key]
  if (!state || typeof state !== 'object') return undefined
  const token = (state as { agentToken?: unknown }).agentToken
  if (typeof token !== 'string' || token.length < MIN_AGENT_TOKEN_LENGTH) return undefined
  return token
}

export function createQqSender(deps: QqSendDeps) {
  const now = deps.now ?? (() => Date.now())
  const reservations = createSendReservationLedger({
    now,
    rateWindowMs: RATE_WINDOW_MS,
    maxSendsPerWindow: MAX_SENDS_PER_WINDOW,
    duplicateGuardMs: DUPLICATE_GUARD_MS,
  })

  return {
    async send(input: QqSendInput): Promise<QqSendResult> {
      const key = input.key
      if (!isValidSendKey(key))
        return { ok: false, error: '会话 key 必须是 group:<群号> 或 private:<QQ号>。' }

      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (!text)
        return { ok: false, error: '消息不能为空。' }
      if (text.length > MAX_TEXT_CHARS)
        return { ok: false, error: `消息 ${text.length} 字，超过单条上限 ${MAX_TEXT_CHARS} 字，请压缩后再发。` }

      const replyToMessageId = parseReplyToMessageId(input.replyToMessageId)
      if (input.replyToMessageId !== undefined && input.replyToMessageId !== null && String(input.replyToMessageId).trim() && !replyToMessageId)
        return { ok: false, error: 'replyToMessageId 必须是非零整数。' }

      const reserved = reservations.reserve(key, text)
      if (!reserved.ok) {
        if (reserved.reason === 'rate-limit')
          return { ok: false, error: '一分钟内已发满 6 条，触发限流；等一下再发。' }
        if (reserved.reason === 'duplicate')
          return { ok: false, error: '和刚才那条内容完全一样，疑似重复发送，已拦下。' }
        return { ok: false, key, error: '这个会话已有一条消息正在确认或发送，请等它完成后再试。' }
      }
      const reservation = reserved.reservation

      try {
        const label = await deps.resolveLabel(key).catch(() => key)

        // Yield before asking for approval if the human is already answering here.
        const force = input.force === true
        if (!force && deps.ownerActive) {
          const ownerAt = await deps.ownerActive(key).catch(() => undefined)
          if (ownerAt !== undefined) {
            return {
              ok: false,
              key,
              preempted: true,
              ownerActiveAt: ownerAt,
              error: `主人在场（${describeWait(now(), ownerAt)}刚在这个会话里说过话），我不插话。等他自己聊完再发；如果主人明确要我代发，带 force=true 重试一次（确认弹窗仍然会弹）。`,
            }
          }
        }

        const approved = await deps.confirm({ key, label, text }).catch(() => false)
        if (!approved)
          return { ok: false, cancelled: true, key, error: '用户取消了发送。' }

        if (deps.dryRun)
          return { ok: true, dryRun: true, key, sent: 0 }

        const agentToken = await deps.readAgentToken(key).catch(() => undefined)
        if (!agentToken)
          return { ok: false, key, error: '拿不到该会话的 agent token（qq-bridge 的 state/social-v2.json 里没有这个会话，或文件路径不对）；请检查 QQ_BRIDGE_STATE_FILE。' }

        // A confirmation may stay open for minutes. Check again, then atomically reserve a
        // rate slot immediately before the network side effect; cancelled dialogs cost nothing.
        const committed = reservations.commit(reservation)
        if (!committed.ok)
          return { ok: false, key, error: '一分钟内已发满 6 条，触发限流；等一下再发。' }
        reservations.markDeliveryAttempted(reservation)
        const outcome = await deps.deliver({ key, text, agentToken, ...(replyToMessageId ? { replyToMessageId } : {}) })
        const sent = Number.isFinite(outcome.sent) ? outcome.sent : 0
        return {
          ok: sent > 0,
          key,
          sent,
          ...(outcome.hint ? { hint: outcome.hint } : {}),
          ...(outcome.warn ? { warn: outcome.warn } : {}),
          ...(sent > 0 ? {} : { error: '桥接没有确认发出任何消息。' }),
        }
      }
      catch (error) {
        return { ok: false, key, error: error instanceof Error ? error.message : String(error) }
      }
      finally {
        reservations.finish(reservation)
      }
    },
  }
}
