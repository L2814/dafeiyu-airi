import type { QqBridgeAttention, QqBridgeConversation, QqBridgeMessage } from '../../../../shared/eventa/qq-bridge'
import { createRateLimiter, evaluateQqWake } from '@proj-airi/stage-ui/stores/modules/qq-round'

/** Trimmed text for a one-line hint. The full message stays in the bridge. */
export const PREVIEW_CHARS = 80
/** Nobody talks to a wall of unread: report the tail of a burst, not every conversation. */
export const MAX_ATTENTION_PER_POLL = 3
/** How long after the owner's own message the companion keeps quiet in that conversation. */
export const DEFAULT_OWNER_QUIET_MS = 2 * 60_000
/** One poll per 45 seconds: fast enough to feel alive, slow enough to leave the bridge alone. */
export const DEFAULT_POLL_MS = 45_000

export interface QqWatchClient {
  conversations: () => Promise<QqBridgeConversation[]>
  recent: (key: string, limit?: number) => Promise<{ messages: QqBridgeMessage[] }>
}

export interface QqWatchDeps {
  client: QqWatchClient
  /** Hands the attention to the renderer, which decides whether the companion speaks. */
  emit: (attention: QqBridgeAttention) => void
  /** Shows an OS notification while the app is not the thing the human is looking at. */
  notify?: (input: { title: string, body: string }) => void
  /** Whether a human is looking at the app right now. */
  isHumanPresent?: () => boolean
  now?: () => number
  quietMs?: number
  /** Names that count as "someone talked to me", from the character card. */
  botNames?: string[]
  /** Words she asked to be woken for. */
  keywords?: string[]
  /** The bridge will not let her speak more often than this; over the line a wake is delayed, never lost. */
  rateLimit?: { maxPerMinute?: number, maxPerHour?: number }
}

export interface QqWatchHandle {
  /** Runs one poll now. Polls are serialised: a slow one never overlaps the next. */
  poll: () => Promise<QqBridgeAttention[]>
  /** Unread counts as the watcher currently believes them. */
  snapshot: () => Record<string, number>
}

export interface QqWatchRunning extends QqWatchHandle {
  /** Stops future polling and suppresses results from any poll already in flight. Safe to call twice. */
  stop: () => void
}

function previewOf(message: { text?: string } | undefined): string {
  const text = (message?.text ?? '').replace(/\s+/g, ' ').trim()
  if (!text)
    return ''
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text
}

/** Whether `sender` is the companion's own account rather than somebody else. */
function looksLikeSelf(sender: string | undefined): boolean {
  if (!sender)
    return false
  return /^(我|self|bot)$/i.test(sender.trim())
}

/**
 * Newest message the owner typed themselves, from a list that may also hold the
 * companion's own messages. Returns `undefined` when the owner has not spoken
 * within `quietMs`.
 */
export function ownerActiveAtIn(messages: QqBridgeMessage[], at: number, quietMs: number): number | undefined {
  let newest: number | undefined
  for (const message of messages) {
    // `isSelf` is the companion's own account; `isOwner` alone also covers its messages.
    if (!message.isOwner || message.isSelf)
      continue
    const when = message.at
    if (typeof when !== 'number' || !Number.isFinite(when))
      continue
    if (newest === undefined || when > newest)
      newest = when
  }
  if (newest === undefined)
    return undefined
  return at - newest <= quietMs ? newest : undefined
}

/**
 * Watches the bridge for conversations worth noticing without being asked.
 *
 * The first poll only records a baseline: starting the app must not replay the
 * backlog as if it had just arrived. After that a conversation is worth
 * attention when its unread count grew, the newest message is not the
 * companion's own, and the human who owns this machine has not just spoken in
 * it — the same yield rule the send path uses.
 */
export function createQqWatcher(deps: QqWatchDeps): QqWatchHandle {
  const now = deps.now ?? Date.now
  const quietMs = deps.quietMs ?? DEFAULT_OWNER_QUIET_MS
  const unread = new Map<string, number>()
  const limiter = createRateLimiter(deps.rateLimit ?? { maxPerMinute: 1, maxPerHour: 12 })
  let baselineReady = false
  const pending = new Map<string, QqBridgeAttention>()
  let queue: Promise<QqBridgeAttention[]> = Promise.resolve([])

  async function run(): Promise<QqBridgeAttention[]> {
    const conversations = await deps.client.conversations()
    const fresh: QqBridgeAttention[] = []

    for (const conversation of conversations) {
      const previous = unread.get(conversation.key)
      if (!baselineReady) {
        unread.set(conversation.key, conversation.unreadCount)
        continue
      }

      const grew = conversation.unreadCount - (previous ?? conversation.unreadCount)
      if (grew <= 0) {
        unread.set(conversation.key, conversation.unreadCount)
        continue
      }

      const newest = conversation.lastMessage
      // Our own messages land in the unread count too; they are not news.
      if (looksLikeSelf(newest?.sender)) {
        unread.set(conversation.key, conversation.unreadCount)
        continue
      }

      let recent: { messages: QqBridgeMessage[] }
      try {
        recent = await deps.client.recent(conversation.key, 15)
        if (ownerActiveAtIn(recent.messages, now(), quietMs) !== undefined) {
          unread.set(conversation.key, conversation.unreadCount)
          pending.delete(conversation.key)
          continue
        }
      }
      catch {
        // Keep the previous baseline. A later poll can retry inspection without losing the messages.
        continue
      }

      const seqs = recent.messages.map(message => Number(message.seq)).filter(seq => Number.isFinite(seq))
      const newestSeq = seqs.length ? Math.max(...seqs) : 0
      const hasSeq = seqs.length > 0
      const decision = hasSeq
        ? evaluateQqWake({
            messages: recent.messages as Parameters<typeof evaluateQqWake>[0]['messages'],
            readThroughSeq: Math.max(0, newestSeq - grew),
            botNames: deps.botNames,
            keywords: deps.keywords,
          })
        : undefined
      if (hasSeq && decision && !decision.wake) {
        unread.set(conversation.key, conversation.unreadCount)
        // An irrelevant new burst must not erase an earlier, already queued attention.
        continue
      }

      const attention: QqBridgeAttention = {
        key: conversation.key,
        label: conversation.label,
        count: grew,
        at: newest?.at ?? now(),
        preview: previewOf(newest),
        sender: newest?.sender,
        reason: decision?.reason ?? 'growth',
        reasonText: decision?.detail,
      }
      const queued = pending.get(conversation.key)
      const combined = queued
        ? {
            ...queued,
            count: queued.count + attention.count,
            at: Math.max(queued.at, attention.at),
            preview: attention.preview || queued.preview,
            sender: attention.sender ?? queued.sender,
            ...(attention.reasonText ? { reason: attention.reason, reasonText: attention.reasonText } : {}),
          }
        : attention
      pending.set(conversation.key, combined)
      unread.set(conversation.key, conversation.unreadCount)
      fresh.push(combined)
    }

    baselineReady = true

    // A queued notice can become stale while the person is typing. Recheck presence even
    // when unread did not grow during this poll, and drop it if the human has taken over.
    for (const attention of pending.values()) {
      if (fresh.some(item => item.key === attention.key))
        continue
      try {
        const recent = await deps.client.recent(attention.key, 15)
        if (ownerActiveAtIn(recent.messages, now(), quietMs) !== undefined)
          pending.delete(attention.key)
      }
      catch {
        // An unreadable conversation stays queued; lack of evidence is not a reason to lose it.
      }
    }

    // The pending map owns attention until emitted. A small per-poll cap and rate limiter
    // only defer notices; they never advance the corresponding work out of the queue.
    const pendingInOrder = [...pending.values()].sort((a, b) => a.at - b.at)
    const worthTelling = pendingInOrder.slice(0, MAX_ATTENTION_PER_POLL)
    if (!worthTelling.length)
      return []
    if (!limiter.tryTake(now()).ok)
      return []

    for (const attention of worthTelling) {
      deps.emit(attention)
      pending.delete(attention.key)
      if (deps.isHumanPresent?.() === false) {
        deps.notify?.({
          title: attention.label,
          body: attention.preview || `${attention.count} 条未读`,
        })
      }
    }

    // The result describes actual delivery, not discoveries still waiting in the queue.
    return worthTelling
  }

  return {
    poll() {
      queue = queue.then(run, run)
      return queue
    },
    snapshot() {
      return Object.fromEntries(unread)
    },
  }
}

/** Runs a watcher on a timer; the first poll doubles as the baseline. */
export function startQqWatch(deps: QqWatchDeps, pollMs: number = DEFAULT_POLL_MS): QqWatchRunning {
  let stopped = false
  const watcher = createQqWatcher({
    ...deps,
    emit: attention => stopped ? undefined : deps.emit(attention),
    notify: input => stopped ? undefined : deps.notify?.(input),
  })
  void watcher.poll()
  const timer = setInterval(() => {
    if (!stopped)
      void watcher.poll()
  }, pollMs)
  return {
    ...watcher,
    async poll() {
      if (stopped)
        return []
      const result = await watcher.poll()
      return stopped ? [] : result
    },
    stop() {
      if (stopped)
        return
      stopped = true
      clearInterval(timer)
    },
  }
}
