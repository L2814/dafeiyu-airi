/**
 * Persistent store for "bring this up later" events in QQ proactive turns.
 *
 * The chat model records things people mention for the future (interviews, exams,
 * birthdays, plans) through `qq_note_event`. `proactiveTick` reads the due events
 * and lets the model bring them up at the right time.
 *
 * The store is a single JSON file that survives restarts. All helpers here are
 * pure except `loadProactiveEvents` and `saveProactiveEvents`, so tests can drive
 * the lifecycle without touching the real file or QQ.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULT_PROACTIVE_EVENTS_PATH = 'C:\\tmp\\airi-qq-context\\qq-proactive-events.json'

/** Default lifetime of an event after its due time when `expiresAt` is not given. */
export const DEFAULT_EVENT_TTL_MS = 24 * 60 * 60 * 1000

/** Upper bound for an event's text; the tool schema and the store share this limit. */
export const MAX_EVENT_TEXT_LENGTH = 80

/** Terminal events older than this are dropped by `pruneProactiveEvents`. */
export const TERMINAL_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_TERMINAL_EVENTS = 50

export type ProactiveEventStatus = 'pending' | 'done' | 'cancelled' | 'expired'

export interface ProactiveEvent {
  id: string
  /** `private:<uid>` or `group:<id>` */
  convoKey: string
  /** The thing to bring up, in one short sentence. */
  text: string
  /** Epoch ms when the event becomes due. */
  dueAt: number
  /** Epoch ms after which a pending event expires. */
  expiresAt: number
  status: ProactiveEventStatus
  attempts: number
  createdAt: number
  /** Set after a silent or failed attempt; the next attempt waits until then. */
  nextAttemptAt?: number
  source?: string
  /** Who this event is actually ABOUT (prevents attributing friend B's exam to the owner). */
  subjectActor?: string
  /** Who originally mentioned it (`private:<uid>` or `group:<gid>:<uid>` or display token). */
  speakerActor?: string
}

export interface ProactiveEventInput {
  convoKey: string
  text: string
  dueAt: number | string
  expiresAt?: number | string
  now?: number
  ttlMs?: number
  source?: string
  subjectActor?: string
  speakerActor?: string
}

/** Parse an ISO 8601 string or epoch milliseconds (seconds are accepted too). Returns null when invalid. */
export function parseProactiveEventTime(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    // Epoch seconds are far below the millisecond value of any phone-era date.
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    if (/^\d+$/.test(trimmed)) return parseProactiveEventTime(Number(trimmed))
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function normalizeStatus(value: unknown): ProactiveEventStatus | null {
  return value === 'pending' || value === 'done' || value === 'cancelled' || value === 'expired' ? value : null
}

function normalizeEvent(raw: unknown): ProactiveEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  const convoKey = typeof row.convoKey === 'string' ? row.convoKey.trim() : ''
  const text = typeof row.text === 'string' ? row.text.replace(/\s+/g, ' ').trim() : ''
  const dueAt = parseProactiveEventTime(row.dueAt)
  const expiresAt = parseProactiveEventTime(row.expiresAt)
  const status = normalizeStatus(row.status)
  if (!id || !text || dueAt == null || expiresAt == null || !status) return null
  if (!/^(group|private):\d+$/.test(convoKey)) return null
  const createdAt = parseProactiveEventTime(row.createdAt) ?? dueAt
  const attempts = typeof row.attempts === 'number' && Number.isFinite(row.attempts) ? Math.max(0, Math.floor(row.attempts)) : 0
  const nextAttemptAt = parseProactiveEventTime(row.nextAttemptAt)
  const event: ProactiveEvent = {
    id,
    convoKey,
    text,
    dueAt,
    expiresAt,
    status,
    attempts,
    createdAt,
  }
  if (nextAttemptAt != null) event.nextAttemptAt = nextAttemptAt
  if (typeof row.source === 'string' && row.source.trim()) event.source = row.source.trim().slice(0, 60)
  if (typeof row.subjectActor === 'string' && row.subjectActor.trim()) event.subjectActor = row.subjectActor.trim().slice(0, 64)
  if (typeof row.speakerActor === 'string' && row.speakerActor.trim()) event.speakerActor = row.speakerActor.trim().slice(0, 64)
  return event
}

/** Robust parse: bad JSON, a missing file or junk rows all degrade to an empty / partial list. */
export function parseProactiveEvents(raw: unknown): ProactiveEvent[] {
  let data: unknown = raw
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw)
    }
    catch {
      return []
    }
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { events?: unknown }).events)
      ? (data as { events: unknown[] }).events
      : []
  const seen = new Set<string>()
  const events: ProactiveEvent[] = []
  for (const item of list) {
    const event = normalizeEvent(item)
    if (!event || seen.has(event.id)) continue
    seen.add(event.id)
    events.push(event)
  }
  return events
}

/**
 * Load the store. A pending event that already used up its attempts is treated as expired,
 * so a crash or config change can never leave an event retrying forever.
 */
export function loadProactiveEvents(path: string = DEFAULT_PROACTIVE_EVENTS_PATH, opts: { maxAttempts?: number } = {}): ProactiveEvent[] {
  try {
    if (!existsSync(path)) return []
    const events = parseProactiveEvents(readFileSync(path, 'utf8'))
    const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts ?? 3))
    return events.map(e => e.status === 'pending' && e.attempts >= maxAttempts ? { ...e, status: 'expired' as const } : e)
  }
  catch {
    return []
  }
}

/** Write through a temp file, then rename so a crash never leaves a half-written store. Returns false when nothing was written. */
export function saveProactiveEvents(events: ProactiveEvent[], path: string = DEFAULT_PROACTIVE_EVENTS_PATH): boolean {
  const payload = JSON.stringify({ version: 1, events }, null, 2)
  const tmp = `${path}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(tmp, payload, 'utf8')
    renameSync(tmp, path)
    return true
  }
  catch {
    // Rename can fail on Windows when another process has the target open; a direct write still persists the store.
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, payload, 'utf8')
      return true
    }
    catch {
      // A failed save must never break the chat loop; callers report it to the model or the log.
      return false
    }
  }
}

/** Drop terminal events that are past the retention window or beyond the newest-N cap. */
export function pruneProactiveEvents(events: ProactiveEvent[], now: number, opts: { retainMs?: number, maxTerminal?: number } = {}): ProactiveEvent[] {
  const retainMs = Math.max(0, opts.retainMs ?? TERMINAL_EVENT_RETENTION_MS)
  const maxTerminal = Math.max(0, Math.floor(opts.maxTerminal ?? MAX_TERMINAL_EVENTS))
  const alive = events.filter(e => e.status === 'pending' || now - e.dueAt <= retainMs)
  const terminal = alive.filter(e => e.status !== 'pending').sort((a, b) => b.dueAt - a.dueAt)
  const keep = new Set(terminal.slice(0, maxTerminal).map(e => e.id))
  return alive.filter(e => e.status === 'pending' || keep.has(e.id))
}

function makeEventId(now: number, existing: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const id = `ev_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    if (!existing.has(id)) return id
  }
  return `ev_${now.toString(36)}_${existing.size}`
}

/** Append one event. Throws a readable error when the input is unusable. */
export function addProactiveEvent(events: ProactiveEvent[], input: ProactiveEventInput): { events: ProactiveEvent[], event: ProactiveEvent } {
  const text = String(input.text ?? '').replace(/\s+/g, ' ').trim()
  if (!text) throw new Error('text 不能为空')
  if (text.length > MAX_EVENT_TEXT_LENGTH) throw new Error(`text 太长（不超过 ${MAX_EVENT_TEXT_LENGTH} 字）`)
  const convoKey = String(input.convoKey ?? '').trim()
  if (!/^(group|private):\d+$/.test(convoKey)) throw new Error('convoKey 格式应为 group:<群号> 或 private:<QQ号>')
  const now = input.now ?? Date.now()
  const dueAt = parseProactiveEventTime(input.dueAt)
  if (dueAt == null) throw new Error('dueAt 需要 ISO 时间（如 2026-12-25T09:00:00+08:00）或 epoch 毫秒')
  if (dueAt < now - 12 * 60 * 60 * 1000) throw new Error('dueAt 已经过去太久了，请给一个将来的时间')
  let expiresAt = input.expiresAt === undefined || input.expiresAt === null || input.expiresAt === ''
    ? dueAt + Math.max(60_000, input.ttlMs ?? DEFAULT_EVENT_TTL_MS)
    : parseProactiveEventTime(input.expiresAt)
  if (expiresAt == null) throw new Error('expiresAt 需要 ISO 时间或 epoch 毫秒')
  if (expiresAt <= dueAt) expiresAt = dueAt + Math.max(60_000, input.ttlMs ?? DEFAULT_EVENT_TTL_MS)
  const event: ProactiveEvent = {
    id: makeEventId(now, new Set(events.map(e => e.id))),
    convoKey,
    text,
    dueAt,
    expiresAt,
    status: 'pending',
    attempts: 0,
    createdAt: now,
  }
  if (input.source) event.source = String(input.source).slice(0, 60)
  if (typeof input.subjectActor === 'string' && input.subjectActor.trim()) event.subjectActor = input.subjectActor.trim().slice(0, 64)
  if (typeof input.speakerActor === 'string' && input.speakerActor.trim()) event.speakerActor = input.speakerActor.trim().slice(0, 64)
  return { events: [...events, event], event }
}

/** Pending events whose time has come, regardless of convo. */
export function dueProactiveEvents(events: ProactiveEvent[], now: number, opts: { maxAttempts?: number } = {}): ProactiveEvent[] {
  const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts ?? 3))
  return events
    .filter(e => e.status === 'pending' && now >= e.dueAt && now < e.expiresAt && e.attempts < maxAttempts)
    .filter(e => e.nextAttemptAt == null || now >= e.nextAttemptAt)
    .sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt)
}

/** Move pending events past their expiry to `expired`. Returns a new array. */
export function expireProactiveEvents(events: ProactiveEvent[], now: number): ProactiveEvent[] {
  let changed = false
  const next = events.map((e) => {
    if (e.status === 'pending' && now >= e.expiresAt) {
      changed = true
      return { ...e, status: 'expired' as const }
    }
    return e
  })
  return changed ? next : events
}

/** Pending events that should be brought up now for one conversation (earliest due first). */
export function dueProactiveEventsForConvo(events: ProactiveEvent[], convoKey: string, now: number, opts: { maxAttempts?: number } = {}): ProactiveEvent[] {
  return dueProactiveEvents(events, now, opts).filter(e => e.convoKey === convoKey)
}

/** Cancel a pending event. Returns `{ events, cancelled }`; cancelling a non-pending event is a no-op. */
export function cancelProactiveEvent(events: ProactiveEvent[], id: string, _now: number = Date.now()): { events: ProactiveEvent[], cancelled: boolean, event?: ProactiveEvent } {
  const target = events.find(e => e.id === id)
  if (!target) return { events, cancelled: false }
  if (target.status !== 'pending') return { events, cancelled: false, event: target }
  const next = events.map(e => e.id === id ? { ...e, status: 'cancelled' as const } : e)
  return { events: next, cancelled: true, event: next.find(e => e.id === id) }
}

/** Mark an event as delivered (`done`). Returns a new array. */
export function markProactiveEventDone(events: ProactiveEvent[], id: string): ProactiveEvent[] {
  return events.map(e => e.id === id && e.status === 'pending' ? { ...e, status: 'done' as const, nextAttemptAt: undefined } : e)
}

/**
 * Count one silent/failed attempt. The event stays pending until `maxAttempts` is reached,
 * then it is given up as `expired` so it never retries forever.
 */
export function recordProactiveEventAttempt(events: ProactiveEvent[], id: string, now: number, opts: { maxAttempts?: number, retryMs?: number } = {}): ProactiveEvent[] {
  const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts ?? 3))
  const retryMs = Math.max(0, opts.retryMs ?? 30 * 60 * 1000)
  return events.map((e) => {
    if (e.id !== id || e.status !== 'pending') return e
    const attempts = e.attempts + 1
    if (attempts >= maxAttempts) return { ...e, attempts, status: 'expired' as const }
    return { ...e, attempts, nextAttemptAt: now + retryMs }
  })
}

export interface ProactiveEventSummary {
  id: string
  convoKey: string
  text: string
  dueAt: number
  expiresAt: number
  status: ProactiveEventStatus
  attempts: number
  subjectActor?: string
  speakerActor?: string
}

export function listProactiveEvents(events: ProactiveEvent[], opts: { convoKey?: string, includeAll?: boolean, limit?: number } = {}): ProactiveEventSummary[] {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20))
  return events
    .filter(e => !opts.convoKey || e.convoKey === opts.convoKey)
    .filter(e => opts.includeAll || e.status === 'pending')
    .sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt)
    .slice(0, limit)
    .map(e => ({
      id: e.id,
      convoKey: e.convoKey,
      text: e.text,
      dueAt: e.dueAt,
      expiresAt: e.expiresAt,
      status: e.status,
      attempts: e.attempts,
      ...(e.subjectActor ? { subjectActor: e.subjectActor } : {}),
      ...(e.speakerActor ? { speakerActor: e.speakerActor } : {}),
    }))
}
