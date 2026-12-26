/**
 * Phase F Round 5 (F-R5-03 ~ F-R5-06) — Deterministic Outbound Gateway prototype.
 *
 * Design guarantees:
 * - Zero LLM dependency: authorization, dedup, rate limiting, and retries are pure deterministic code.
 * - Zero production coupling: uses pluggable OutboundTransport (Mock Transport in tests).
 * - Never trusts caller/model-supplied identity; requires trusted OutboundAccessContext.
 * - Timeout / dropped response / missing or invalid receipt => `unknown` (NEVER blindly retried).
 * - Same content with distinct legitimate idempotencyKey/intentId is NOT falsely deduplicated.
 * - Supports bounded priority queue, per-conversation FIFO order, TTL expiry, cancellation,
 *   late receipt reconciliation, and crash-safe recovery of `sending` intents to `unknown`.
 */
import { createHash, randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { dirname } from 'node:path'

const { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = nodeFs

export type StorageState = 'ready' | 'uninitialized' | 'corrupted' | 'unavailable' | 'write_failed'

export type OutboundOrigin = 'reply' | 'proactive' | 'reminder' | 'tool'
export type OutboundKind = 'text' | 'voice' | 'sticker'

export type OutboundState
  = | 'queued'
    | 'authorizing'
    | 'sending'
    | 'sent'
    | 'failed_retryable'
    | 'failed_permanent'
    | 'unknown'
    | 'denied'
    | 'expired'
    | 'cancelled'
    | 'recovery_blocked'

const VALID_ORIGINS = new Set<string>(['reply', 'proactive', 'reminder', 'tool'])
const VALID_KINDS = new Set<string>(['text', 'voice', 'sticker'])
const VALID_TARGET_TYPES = new Set<string>(['private', 'group'])
const VALID_STATES = new Set<string>([
  'queued',
  'authorizing',
  'sending',
  'sent',
  'failed_retryable',
  'failed_permanent',
  'unknown',
  'denied',
  'expired',
  'cancelled',
  'recovery_blocked',
])
const SUPPORTED_SCHEMA_VERSIONS = new Set<number>([1, 2])

export interface OutboundTarget {
  type: 'private' | 'group'
  id: number | string
  convoKey: string
}

export interface OutboundPayload {
  text?: string
  audioRef?: string
  stickerId?: string
  /** Optional pre-built OneBot11 segments (preserves exact reply/at/face/base64 media). */
  rawSegments?: Array<Record<string, unknown>>
  replyToMessageId?: string | number
  atUserId?: string | number
  meta?: Record<string, unknown>
}

export interface OutboundIntent {
  intentId: string
  traceId: string
  turnId?: string
  /** Optional logical multi-part reply tracking (F-R6-05). */
  replyId?: string
  partId?: string
  partIndex?: number
  attemptId?: string
  idempotencyKey: string
  origin: OutboundOrigin
  kind: OutboundKind
  target: OutboundTarget
  payload: OutboundPayload
  /** Higher number = higher priority (e.g. reply/important reminder=100, group=50, proactive=10). */
  priority: number
  createdAt: number
  expiresAt?: number
}

/** Trusted runtime context — NEVER derived from model output or free text. */
export interface OutboundAccessContext {
  actorId: string | number | null
  ownerId: string | number | null
  actorVerified: boolean
  isOwner: boolean
  conversationKey: string
  whitelistGroups: readonly number[]
  privateAllowList: readonly number[]
  allowProactive?: boolean
}

export interface OutboundReceipt {
  messageId: string | number
  acceptedAt: number
  transportNote?: string
}

export interface OutboundRecord {
  intent: OutboundIntent
  state: OutboundState
  attempts: number
  reasonCode: string
  /** SHA-256 fingerprint binding idempotencyKey to (target, kind, payload) (F-R6-04). */
  requestFingerprint?: string
  receipt?: OutboundReceipt
  reconciledAt?: number
  /** True when a late receipt arrived after the parent logical reply had already closed (F-R7-04). */
  lateAfterClose?: boolean
  updatedAt: number
}

export interface MultiPartReplyOutcome {
  replyId: string
  overallState: 'sent' | 'partial_unknown' | 'partial_failed' | 'denied' | 'failed'
  parts: Array<{
    intentId: string
    partIndex: number
    kind: OutboundKind
    state: OutboundState
    reasonCode: string
    messageId?: string | number
  }>
}

export type TransportOutcome
  = | { status: 'sent', messageId: unknown }
    | { status: 'retryable_error', reasonCode: string }
    | { status: 'permanent_error', reasonCode: string }
    | { status: 'timeout' }
    | { status: 'lost_response' }

export interface OutboundTransport {
  send: (intent: OutboundIntent, signal?: AbortSignal) => Promise<TransportOutcome>
}

export interface OutboundGatewayOptions {
  transport: OutboundTransport
  /** Optional isolated test state file (production callers MUST pass a stable path with `requirePersistentState: true`). */
  stateFilePath?: string | null
  /** When true, refuse sending if `stateFilePath` is missing or empty (FIX-01-A). */
  requirePersistentState?: boolean
  /** When true, a missing state file is treated as `unavailable` instead of first-time init (FIX-01-A). */
  expectExistingState?: boolean
  /** When true, require explicit persistent initialization marker sibling file (FIX-02-A). */
  requireInitMarker?: boolean
  /** One-time explicit authorization to create marker + empty state file on first boot ONLY (FIX-02-A). */
  allowFirstTimeInit?: boolean
  /** Optional custom path for initialization marker file. Defaults to `<stateFilePath>.initialized.json`. */
  initMarkerPath?: string | null
  /** Logical store identifier recorded inside init marker and `.lock` file. */
  storeId?: string
  /** Disable cross-process `.lock` acquisition (ONLY for explicit single-process fixture tests). */
  disableProcessLock?: boolean
  /** Optional trusted runtime resolver used to re-authorize persisted `queued` records on restart (FIX-02-B). */
  resolveAccessOnRecover?: (intent: OutboundIntent) => OutboundAccessContext | null
  /** Maximum retained closed reply IDs before rejecting new replies conservatively (FIX-01-E). */
  maxClosedReplyIds?: number
  /** Retry delays (ms) for transient Windows EPERM/EBUSY/EACCES atomic renames (FIX-01-B). */
  renameRetryDelaysMs?: number[]
  /** Injectable rename function for deterministic fault tests (FIX-01-B). */
  renameFn?: (tmpPath: string, destPath: string) => void
  /** Injectable synchronous sleep for deterministic retry tests (FIX-01-B). */
  sleepSyncFn?: (ms: number) => void
  maxQueueSize?: number
  maxRetries?: number
  /** Maximum retained outbound records before terminal pruning (F-R7-08). */
  maxRecords?: number
  /** Active idempotency retention window (never pruned early) (F-R7-08). */
  idempotencyRetentionMs?: number
  /** Finite wait window before an `unknown` reply closes and frees subsequent turns (F-R7-04). */
  unknownHoldTimeoutMs?: number
  perConvoPerMinute?: number
  globalPerMinute?: number
  now?: () => number
  onAudit?: (event: {
    intentId: string
    traceId: string
    origin: OutboundOrigin
    kind: OutboundKind
    state: OutboundState
    reasonCode: string
    attempts: number
    hasReceipt: boolean
    ts: number
  }) => void
}

function computeRequestFingerprint(intent: OutboundIntent): string {
  const rawSegDigest = Array.isArray(intent.payload?.rawSegments)
    ? createHash('sha256').update(JSON.stringify(intent.payload.rawSegments)).digest('hex').slice(0, 16)
    : ''
  const canonical = JSON.stringify({
    convoKey: intent.target?.convoKey ?? '',
    type: intent.target?.type ?? '',
    id: String(intent.target?.id ?? ''),
    kind: intent.kind,
    origin: intent.origin,
    text: intent.payload?.text ?? '',
    audioRef: intent.payload?.audioRef ?? '',
    stickerId: intent.payload?.stickerId ?? '',
    rawSegDigest,
  })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24)
}

/**
 * Unified message receipt ID validator (FIX-01-D).
 * Shared by normal send path AND late receipt reconciliation.
 * Rejects 0, "0", "00", "-0", leading zeros ("01", "-01"), whitespace, null,
 * arrays, objects, NaN, Infinity, and out-of-range numbers.
 */
export function validateMessageReceipt(raw: unknown): raw is string | number {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw !== 0 && Number.isFinite(raw)
  }
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s || s !== raw) return false
    // Strictly reject "0", "00", "-0", "+123", leading zeros ("0123", "-0123")
    return /^-?[1-9]\d{0,19}$/.test(s)
  }
  return false
}

const isValidReceiptId = validateMessageReceipt

export function defaultPriorityForOrigin(origin: OutboundOrigin, isOwner = false): number {
  if (origin === 'reply') return isOwner ? 100 : 60
  if (origin === 'reminder') return 95
  if (origin === 'tool') return isOwner ? 80 : 50
  return 20 // proactive
}

export function authorizeOutboundIntent(
  intent: OutboundIntent,
  access: OutboundAccessContext,
): { allowed: true } | { allowed: false, reasonCode: string } {
  const targetId = Number(intent.target?.id)
  if (!intent.target || !Number.isInteger(targetId) || targetId <= 0) {
    return { allowed: false, reasonCode: 'INVALID_TARGET' }
  }
  const expectedKey = `${intent.target.type}:${targetId}`
  if (intent.target.convoKey !== expectedKey) {
    return { allowed: false, reasonCode: 'TARGET_KEY_MISMATCH' }
  }
  if (!access.ownerId || Number(access.ownerId) <= 0) {
    return { allowed: false, reasonCode: 'OWNER_NOT_CONFIGURED' }
  }
  if (intent.target.type === 'group') {
    if (!access.whitelistGroups.includes(targetId)) {
      return { allowed: false, reasonCode: 'GROUP_NOT_WHITELISTED' }
    }
    if (intent.origin === 'reply' && access.conversationKey && access.conversationKey !== expectedKey) {
      return { allowed: false, reasonCode: 'CROSS_CHAT_TARGET_DENIED' }
    }
    if (intent.origin === 'reminder' && !access.actorVerified) {
      return { allowed: false, reasonCode: 'ACTOR_UNVERIFIED' }
    }
    return { allowed: true }
  }
  // Private chat target checks
  const isTargetOwner = targetId === Number(access.ownerId)
  if (!isTargetOwner && !access.privateAllowList.includes(targetId)) {
    return { allowed: false, reasonCode: 'PRIVATE_TARGET_NOT_ALLOWED' }
  }
  if (intent.origin === 'reply' && access.conversationKey && access.conversationKey !== expectedKey) {
    return { allowed: false, reasonCode: 'CROSS_CHAT_TARGET_DENIED' }
  }
  if (intent.origin === 'proactive' && access.allowProactive === false) {
    return { allowed: false, reasonCode: 'PROACTIVE_DISABLED' }
  }
  if (intent.origin === 'tool' && !access.actorVerified) {
    return { allowed: false, reasonCode: 'ACTOR_UNVERIFIED' }
  }
  if (intent.origin === 'tool' && isTargetOwner && !access.isOwner) {
    return { allowed: false, reasonCode: 'OWNER_ONLY_TARGET_DENIED' }
  }
  return { allowed: true }
}

interface QueueEntry {
  intentId: string
  seq: number
  access: OutboundAccessContext
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

/**
 * Complete outbound state document validator (FIX-02-A).
 * Rejects malformed elements (e.g. `records: [{}]`), invalid enums, unsupported schemaVersion,
 * malformed requestFingerprint, malformed closedReplyIds, and duplicate intentId/idempotencyKey.
 */
export function validateOutboundStateDocument(raw: unknown): { ok: true, closedReplyIds: string[], records: OutboundRecord[] } | { ok: false, error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID_STATE_ROOT' }
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.schemaVersion !== 'number' || !SUPPORTED_SCHEMA_VERSIONS.has(obj.schemaVersion)) {
    return { ok: false, error: `UNSUPPORTED_SCHEMA_VERSION:${String(obj.schemaVersion)}` }
  }
  const closedReplyIds: string[] = []
  if (obj.schemaVersion === 2) {
    if (!Array.isArray(obj.closedReplyIds)) return { ok: false, error: 'MISSING_OR_INVALID_CLOSED_REPLY_IDS' }
  }
  else if (obj.closedReplyIds !== undefined && !Array.isArray(obj.closedReplyIds)) {
    return { ok: false, error: 'INVALID_CLOSED_REPLY_IDS' }
  }
  if (Array.isArray(obj.closedReplyIds)) {
    for (const rid of obj.closedReplyIds) {
      if (!isNonEmptyString(rid)) return { ok: false, error: 'INVALID_CLOSED_REPLY_ID_ITEM' }
      closedReplyIds.push(rid)
    }
  }
  const records: OutboundRecord[] = []
  if (!Array.isArray(obj.records)) {
    return { ok: false, error: 'MISSING_OR_INVALID_RECORDS_SCHEMA' }
  }
  {
    const seenIntentIds = new Set<string>()
    const seenIdemKeys = new Set<string>()
    for (let i = 0; i < obj.records.length; i++) {
      const rec = obj.records[i] as any
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        return { ok: false, error: `MALFORMED_RECORD_AT_${i}` }
      }
      if (!VALID_STATES.has(rec.state)) return { ok: false, error: `INVALID_RECORD_STATE_AT_${i}` }
      if (typeof rec.attempts !== 'number' || !Number.isInteger(rec.attempts) || rec.attempts < 0) {
        return { ok: false, error: `INVALID_RECORD_ATTEMPTS_AT_${i}` }
      }
      if (typeof rec.reasonCode !== 'string') return { ok: false, error: `INVALID_RECORD_REASON_AT_${i}` }
      if (typeof rec.updatedAt !== 'number' || !Number.isFinite(rec.updatedAt)) {
        return { ok: false, error: `INVALID_RECORD_UPDATED_AT_${i}` }
      }
      if (rec.requestFingerprint !== undefined && (typeof rec.requestFingerprint !== 'string' || !/^[0-9a-f]{8,64}$/i.test(rec.requestFingerprint))) {
        return { ok: false, error: `INVALID_REQUEST_FINGERPRINT_AT_${i}` }
      }
      const intent = rec.intent
      if (!intent || typeof intent !== 'object' || Array.isArray(intent)) {
        return { ok: false, error: `MALFORMED_INTENT_AT_${i}` }
      }
      if (!isNonEmptyString(intent.intentId)) return { ok: false, error: `MISSING_INTENT_ID_AT_${i}` }
      if (!isNonEmptyString(intent.traceId)) return { ok: false, error: `MISSING_TRACE_ID_AT_${i}` }
      if (!isNonEmptyString(intent.idempotencyKey)) return { ok: false, error: `MISSING_IDEMPOTENCY_KEY_AT_${i}` }
      if (!VALID_ORIGINS.has(intent.origin)) return { ok: false, error: `INVALID_ORIGIN_AT_${i}` }
      if (!VALID_KINDS.has(intent.kind)) return { ok: false, error: `INVALID_KIND_AT_${i}` }
      if (!intent.target || typeof intent.target !== 'object' || Array.isArray(intent.target)) {
        return { ok: false, error: `MALFORMED_TARGET_AT_${i}` }
      }
      if (!VALID_TARGET_TYPES.has(intent.target.type)) return { ok: false, error: `INVALID_TARGET_TYPE_AT_${i}` }
      const tid = Number(intent.target.id)
      if (!Number.isInteger(tid) || tid <= 0) return { ok: false, error: `INVALID_TARGET_ID_AT_${i}` }
      if (!isNonEmptyString(intent.target.convoKey)) return { ok: false, error: `MISSING_TARGET_CONVO_KEY_AT_${i}` }
      if (!intent.payload || typeof intent.payload !== 'object' || Array.isArray(intent.payload)) {
        return { ok: false, error: `MALFORMED_PAYLOAD_AT_${i}` }
      }
      if (typeof intent.priority !== 'number' || !Number.isFinite(intent.priority)) {
        return { ok: false, error: `INVALID_PRIORITY_AT_${i}` }
      }
      if (typeof intent.createdAt !== 'number' || !Number.isFinite(intent.createdAt)) {
        return { ok: false, error: `INVALID_CREATED_AT_${i}` }
      }
      if (seenIntentIds.has(intent.intentId)) return { ok: false, error: `DUPLICATE_INTENT_ID:${intent.intentId}` }
      if (seenIdemKeys.has(intent.idempotencyKey)) return { ok: false, error: `DUPLICATE_IDEMPOTENCY_KEY:${intent.idempotencyKey}` }
      seenIntentIds.add(intent.intentId)
      seenIdemKeys.add(intent.idempotencyKey)
      records.push(rec as OutboundRecord)
    }
  }
  return { ok: true, closedReplyIds, records }
}

/**
 * Explicit one-time store initializer (FIX-02-A). Writes both initialization marker and empty v2 state.
 * Never overwrites an already-existing state file or marker.
 */
export function initializeOutboundStore(
  stateFilePath: string,
  opts: { storeId?: string, markerPath?: string, now?: () => number } = {},
): { ok: true, storeId: string, markerPath: string } | { ok: false, error: string } {
  const markerPath = opts.markerPath || `${stateFilePath}.initialized.json`
  if (existsSync(stateFilePath) || existsSync(markerPath)) {
    return { ok: false, error: 'STORE_OR_MARKER_ALREADY_EXISTS' }
  }
  const nowMs = (opts.now ?? (() => Date.now()))()
  const storeId = opts.storeId || `store_${randomUUID().slice(0, 12)}`
  mkdirSync(dirname(stateFilePath), { recursive: true })
  const initPayload = JSON.stringify({ storeId, schemaVersion: 2, initializedAt: nowMs }, null, 2)
  const statePayload = JSON.stringify({ schemaVersion: 2, closedReplyIds: [], records: [] }, null, 2)
  const stateTmp = `${stateFilePath}.init.tmp.${process.pid}.${randomUUID().slice(0, 8)}`
  const markerTmp = `${markerPath}.init.tmp.${process.pid}.${randomUUID().slice(0, 8)}`
  try {
    writeFileSync(stateTmp, statePayload, 'utf8')
    renameSync(stateTmp, stateFilePath)
    writeFileSync(markerTmp, initPayload, 'utf8')
    renameSync(markerTmp, markerPath)
    return { ok: true, storeId, markerPath }
  }
  catch (err) {
    try { if (existsSync(stateTmp)) unlinkSync(stateTmp) } catch {}
    try { if (existsSync(markerTmp)) unlinkSync(markerTmp) } catch {}
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export class OutboundGateway {
  private readonly transport: OutboundTransport
  private readonly stateFilePath: string | null
  private readonly requirePersistentState: boolean
  private readonly expectExistingState: boolean
  private readonly requireInitMarker: boolean
  private readonly allowFirstTimeInit: boolean
  private readonly initMarkerPath: string | null
  private readonly storeId: string
  private readonly disableProcessLock: boolean
  private readonly resolveAccessOnRecover?: (intent: OutboundIntent) => OutboundAccessContext | null
  private readonly instanceId: string
  private readonly lockFilePath: string | null
  private lockHeld = false
  private lockEnforcementActive = false
  private fenced = false
  private readonly maxClosedReplyIds: number
  private readonly renameRetryDelaysMs: number[]
  private readonly renameFn: (tmpPath: string, destPath: string) => void
  private readonly sleepSyncFn: (ms: number) => void
  private readonly maxQueueSize: number
  private readonly maxRetries: number
  private readonly maxRecords: number
  private readonly idempotencyRetentionMs: number
  private readonly unknownHoldTimeoutMs: number
  private readonly perConvoPerMinute: number
  private readonly globalPerMinute: number
  private readonly now: () => number
  private readonly onAudit?: OutboundGatewayOptions['onAudit']

  private readonly records = new Map<string, OutboundRecord>()
  private readonly idempotencyIndex = new Map<string, string>()
  private readonly closedReplyIds = new Set<string>()
  private readonly queue: QueueEntry[] = []
  private readonly convoSendTimestamps = new Map<string, number[]>()
  private globalSendTimestamps: number[] = []
  private readonly activeConvo = new Set<string>()
  private readonly cancelRequests = new Set<string>()
  private storageState: StorageState = 'uninitialized'
  private storageError: string | null = null
  private seq = 0
  private activeDrainPromise: Promise<OutboundRecord[]> | null = null
  private drainDirty = false

  constructor(options: OutboundGatewayOptions) {
    this.transport = options.transport
    this.stateFilePath = typeof options.stateFilePath === 'string' && options.stateFilePath.trim() ? options.stateFilePath.trim() : null
    this.requirePersistentState = Boolean(options.requirePersistentState)
    this.expectExistingState = Boolean(options.expectExistingState)
    this.requireInitMarker = Boolean(options.requireInitMarker)
    this.allowFirstTimeInit = Boolean(options.allowFirstTimeInit)
    this.initMarkerPath = this.stateFilePath ? (options.initMarkerPath ?? `${this.stateFilePath}.initialized.json`) : null
    this.storeId = options.storeId || 'default-outbound-store'
    this.disableProcessLock = Boolean(options.disableProcessLock)
    this.resolveAccessOnRecover = options.resolveAccessOnRecover
    this.instanceId = `inst_${process.pid}_${randomUUID().slice(0, 12)}`
    this.lockFilePath = this.stateFilePath && !this.disableProcessLock ? `${this.stateFilePath}.lock` : null
    this.maxClosedReplyIds = options.maxClosedReplyIds ?? 5000
    this.renameRetryDelaysMs = options.renameRetryDelaysMs ?? [20, 50, 100, 200, 400]
    this.renameFn = options.renameFn ?? ((tmp, dest) => renameSync(tmp, dest))
    this.sleepSyncFn = options.sleepSyncFn ?? ((ms: number) => {
      if (ms <= 0) return
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    })
    this.maxQueueSize = options.maxQueueSize ?? 64
    this.maxRetries = options.maxRetries ?? 1
    this.maxRecords = options.maxRecords ?? 2000
    this.idempotencyRetentionMs = options.idempotencyRetentionMs ?? 24 * 60 * 60 * 1000
    this.unknownHoldTimeoutMs = options.unknownHoldTimeoutMs ?? 5 * 60 * 1000
    this.perConvoPerMinute = options.perConvoPerMinute ?? 8
    this.globalPerMinute = options.globalPerMinute ?? 30
    this.now = options.now ?? (() => Date.now())
    this.onAudit = options.onAudit
    this.loadAndRecover()
  }

  isLockHeld(): boolean {
    return this.lockHeld
  }

  getLockPath(): string | null {
    return this.lockFilePath
  }

  private acquireExclusiveLock(): boolean {
    if (!this.lockFilePath) return true
    const hasOpenSync = Object.prototype.hasOwnProperty.call(nodeFs, 'openSync') && typeof nodeFs.openSync === 'function'
    if (!hasOpenSync) return true // partial fs mock in legacy unit tests
    this.lockEnforcementActive = true
    try {
      mkdirSync(dirname(this.lockFilePath), { recursive: true })
      const fd = nodeFs.openSync(this.lockFilePath, 'wx')
      const payload = JSON.stringify({
        pid: process.pid,
        instanceId: this.instanceId,
        storeId: this.storeId,
        acquiredAt: this.now(),
      })
      nodeFs.writeSync(fd, payload, null, 'utf8')
      nodeFs.closeSync(fd)
      this.lockHeld = true
      return true
    }
    catch (err: any) {
      // NEVER steal lock based on PID reuse or TTL age (FIX-02-C).
      this.fenced = true
      this.storageState = 'unavailable'
      this.storageError = err?.code === 'EEXIST'
        ? 'LOCK_HELD_BY_ANOTHER_PROCESS'
        : `LOCK_ACQUIRE_FAILED:${err instanceof Error ? err.message : String(err)}`
      return false
    }
  }

  /** Re-verify exclusive lock ownership before any disk mutation (FIX-03 fencing). */
  private assertLockStillOwned(): void {
    if (!this.lockFilePath || !this.lockEnforcementActive) return
    if (this.fenced || !this.lockHeld) {
      const errCode = this.storageError || 'LOCK_NOT_HELD'
      this.fenced = true
      this.lockHeld = false
      this.storageState = 'unavailable'
      this.storageError = errCode
      throw new Error(`OUTBOUND_STORAGE_BLOCKED:unavailable:${errCode}`)
    }
    try {
      if (!existsSync(this.lockFilePath)) {
        throw new Error('LOCK_FILE_MISSING')
      }
      const raw = JSON.parse(readFileSync(this.lockFilePath, 'utf8'))
      if (raw?.instanceId !== this.instanceId) {
        throw new Error('LOCK_OWNER_CHANGED')
      }
    }
    catch (err) {
      this.fenced = true
      this.lockHeld = false
      this.storageState = 'unavailable'
      this.storageError = err instanceof Error && err.message ? `LOCK_LOST:${err.message}` : 'LOCK_LOST'
      throw new Error(`OUTBOUND_STORAGE_BLOCKED:unavailable:${this.storageError}`)
    }
  }

  /**
   * Safely release the exclusive `.lock` file ONLY if still owned by this exact `instanceId`.
   * Permanently fences this instance FIRST so any in-flight async send can NEVER overwrite
   * records committed by a subsequent lock holder (FIX-03).
   */
  releaseLock(): boolean {
    if (!this.lockHeld || !this.lockFilePath) return false
    // Fence immediately before checking/unlinking lock so no in-flight write can proceed,
    // while preserving any prior diagnostic storageState/storageError (e.g. 'corrupted').
    this.fenced = true
    this.lockHeld = false
    if (this.storageState === 'ready' || this.storageState === 'uninitialized') {
      this.storageError = this.storageError || 'LOCK_RELEASED'
    }
    try {
      if (existsSync(this.lockFilePath)) {
        const raw = JSON.parse(readFileSync(this.lockFilePath, 'utf8'))
        if (raw?.instanceId !== this.instanceId) {
          this.storageError = this.storageError || 'LOCK_OWNER_CHANGED'
          return false
        }
        unlinkSync(this.lockFilePath)
      }
      return true
    }
    catch {
      return false
    }
  }

  getStorageState(): StorageState {
    return this.storageState
  }

  getStorageError(): string | null {
    return this.storageError
  }

  isStorageWritable(): boolean {
    if (this.fenced) return false
    if (this.lockEnforcementActive && !this.lockHeld) return false
    return this.storageState === 'ready' || this.storageState === 'uninitialized'
  }

  isStorageCorrupted(): boolean {
    return this.storageState === 'corrupted'
  }

  getRecordByIdempotencyKey(key: string): OutboundRecord | undefined {
    const id = this.idempotencyIndex.get(key)
    if (!id) return undefined
    return this.getRecord(id)
  }

  isReplyClosed(replyId: string): boolean {
    return this.closedReplyIds.has(replyId)
  }

  /**
   * Release stale `unknown` intents older than `unknownHoldTimeoutMs` by marking their logical
   * reply closed (without re-sending or erasing the unknown record), unblocking future replies (F-R7-04).
   * Note: `unknownHoldTimeoutMs` is a queue-wait limit, NOT proof that the message was unsent.
   */
  expireStaleUnknownReplies(): string[] {
    if (!this.isStorageWritable()) return []
    const cutoff = this.now() - this.unknownHoldTimeoutMs
    const closed: string[] = []
    for (const rec of this.records.values()) {
      if (rec.state !== 'unknown') continue
      if (rec.updatedAt > cutoff) continue
      const rid = rec.intent.replyId
      if (rid && !this.closedReplyIds.has(rid)) {
        this.closedReplyIds.add(rid)
        closed.push(rid)
      }
    }
    if (closed.length > 0) this.persist()
    return closed
  }

  /**
   * Bounded history pruning (F-R7-08): NEVER removes `queued`, `sending`, `unknown`,
   * or terminal records whose idempotency key is still inside `idempotencyRetentionMs`.
   */
  pruneHistory(opts: { maxAgeMs?: number } = {}): number {
    const nowMs = this.now()
    const retainMs = Math.max(this.idempotencyRetentionMs, opts.maxAgeMs ?? this.idempotencyRetentionMs)
    const prunable: Array<{ id: string, key: string, updatedAt: number }> = []
    for (const rec of this.records.values()) {
      if (rec.state === 'queued' || rec.state === 'authorizing' || rec.state === 'sending' || rec.state === 'unknown') continue
      if (nowMs - rec.updatedAt < retainMs) continue
      prunable.push({ id: rec.intent.intentId, key: rec.intent.idempotencyKey, updatedAt: rec.updatedAt })
    }
    prunable.sort((a, b) => a.updatedAt - b.updatedAt)
    let removed = 0
    for (const item of prunable) {
      if (this.records.size <= this.maxRecords && nowMs - item.updatedAt < retainMs) break
      this.records.delete(item.id)
      if (this.idempotencyIndex.get(item.key) === item.id) {
        this.idempotencyIndex.delete(item.key)
      }
      removed++
    }
    if (removed > 0) this.persist()
    return removed
  }

  private emitAudit(rec: OutboundRecord) {
    this.onAudit?.({
      intentId: rec.intent.intentId,
      traceId: rec.intent.traceId,
      origin: rec.intent.origin,
      kind: rec.intent.kind,
      state: rec.state,
      reasonCode: rec.reasonCode,
      attempts: rec.attempts,
      hasReceipt: Boolean(rec.receipt),
      ts: rec.updatedAt,
    })
  }

  private isTransientRenameError(err: unknown): boolean {
    const code = err && typeof err === 'object' ? String((err as any).code || '') : ''
    return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
  }

  private persist() {
    if (!this.stateFilePath) {
      if (this.requirePersistentState) {
        this.storageState = 'unavailable'
        this.storageError = 'PERSISTENT_STATE_PATH_REQUIRED'
        throw new Error('OUTBOUND_STORAGE_BLOCKED:unavailable:PERSISTENT_STATE_PATH_REQUIRED')
      }
      return
    }
    if (!this.isStorageWritable()) {
      throw new Error(`OUTBOUND_STORAGE_BLOCKED:${this.storageState}${this.storageError ? ':' + this.storageError : ''}`)
    }
    this.assertLockStillOwned()
    const payload = {
      schemaVersion: 2,
      closedReplyIds: [...this.closedReplyIds],
      records: [...this.records.values()],
    }
    const serialized = JSON.stringify(payload, null, 2)
    const tmp = `${this.stateFilePath}.tmp.${process.pid}.${this.now()}.${randomUUID().slice(0, 8)}`
    let fd: number | null = null
    try {
      mkdirSync(dirname(this.stateFilePath), { recursive: true })
      const hasFdApi = Object.prototype.hasOwnProperty.call(nodeFs, 'openSync')
        && Object.prototype.hasOwnProperty.call(nodeFs, 'writeSync')
        && Object.prototype.hasOwnProperty.call(nodeFs, 'fsyncSync')
        && Object.prototype.hasOwnProperty.call(nodeFs, 'closeSync')
      if (hasFdApi && typeof nodeFs.openSync === 'function' && typeof nodeFs.writeSync === 'function' && typeof nodeFs.fsyncSync === 'function' && typeof nodeFs.closeSync === 'function') {
        fd = nodeFs.openSync(tmp, 'w')
        nodeFs.writeSync(fd, serialized, null, 'utf8')
        try { nodeFs.fsyncSync(fd) }
        catch (syncErr) {
          // Windows may throw EINVAL/ENOTSUP on fsync for virtual/temp mounts
          const sc = syncErr && typeof syncErr === 'object' ? String((syncErr as any).code || '') : ''
          if (sc !== 'EINVAL' && sc !== 'ENOTSUP') throw syncErr
        }
        nodeFs.closeSync(fd)
        fd = null
      }
      else {
        writeFileSync(tmp, serialized, 'utf8')
      }

      let lastErr: unknown = null
      const maxAttempts = 1 + this.renameRetryDelaysMs.length
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        this.assertLockStillOwned()
        try {
          this.renameFn(tmp, this.stateFilePath)
          lastErr = null
          break
        }
        catch (err) {
          lastErr = err
          if (!this.isTransientRenameError(err) || attempt >= this.renameRetryDelaysMs.length) {
            throw err
          }
          this.sleepSyncFn(this.renameRetryDelaysMs[attempt])
        }
      }
      if (lastErr) throw lastErr
      this.storageState = 'ready'
      this.storageError = null
    }
    catch (err) {
      if (fd !== null && typeof nodeFs.closeSync === 'function') {
        try { nodeFs.closeSync(fd) }
        catch {}
      }
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      }
      catch {}
      this.storageState = 'write_failed'
      this.storageError = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  /** Crash recovery: any intent persisted mid-flight (`sending`) becomes `unknown` (no blind retry). */
  recoverInFlightIntents(): string[] {
    if (!this.isStorageWritable()) return []
    const recovered: string[] = []
    for (const rec of this.records.values()) {
      if (rec.state === 'sending') {
        rec.state = 'unknown'
        rec.reasonCode = 'CRASH_RECOVERY_IN_FLIGHT'
        rec.updatedAt = this.now()
        recovered.push(rec.intent.intentId)
        this.emitAudit(rec)
      }
    }
    if (recovered.length > 0) this.persist()
    return recovered
  }

  /**
   * Safe `queued` restart recovery (FIX-02-B):
   * - `sending` was already converted to `unknown` before this runs.
   * - Persisted `queued` records are NEVER left stranded without a queue entry:
   *   expired/closed/parent-held -> `cancelled`/`expired`;
   *   authorized via trusted `resolveAccess` -> safely re-enqueued in original order;
   *   missing or rejected auth context -> explicit `recovery_blocked` (NOT `unknown` or `sent`).
   */
  recoverQueuedIntents(resolveAccess?: (intent: OutboundIntent) => OutboundAccessContext | null): { reEnqueued: string[], blocked: string[], closed: string[], expired: string[] } {
    const result = { reEnqueued: [] as string[], blocked: [] as string[], closed: [] as string[], expired: [] as string[] }
    if (!this.isStorageWritable()) return result
    const nowMs = this.now()
    const resolver = resolveAccess ?? this.resolveAccessOnRecover
    const pending = [...this.records.values()]
      .filter(r => r.state === 'queued' || r.state === 'recovery_blocked')
      .sort((a, b) => (a.intent.createdAt - b.intent.createdAt) || a.intent.intentId.localeCompare(b.intent.intentId))
    let dirty = false
    for (const rec of pending) {
      if (this.queue.some(q => q.intentId === rec.intent.intentId)) continue
      if (rec.intent.replyId && this.closedReplyIds.has(rec.intent.replyId)) {
        rec.state = 'cancelled'
        rec.reasonCode = 'REPLY_ALREADY_CLOSED_ON_RECOVER'
        rec.updatedAt = nowMs
        result.closed.push(rec.intent.intentId)
        this.emitAudit(rec)
        dirty = true
        continue
      }
      if (rec.intent.expiresAt !== undefined && nowMs >= rec.intent.expiresAt) {
        rec.state = 'expired'
        rec.reasonCode = 'EXPIRED_ON_RECOVER'
        rec.updatedAt = nowMs
        result.expired.push(rec.intent.intentId)
        this.emitAudit(rec)
        dirty = true
        continue
      }
      if (rec.intent.replyId && rec.intent.partIndex !== undefined && rec.intent.partIndex > 0) {
        const earlierBad = [...this.records.values()].some(other =>
          other.intent.replyId === rec.intent.replyId
          && (other.intent.partIndex ?? 0) < (rec.intent.partIndex ?? 0)
          && (other.state === 'unknown' || other.state === 'failed_permanent' || other.state === 'failed_retryable' || other.state === 'denied' || other.state === 'cancelled' || other.state === 'recovery_blocked'),
        )
        if (earlierBad) {
          rec.state = 'cancelled'
          rec.reasonCode = 'PARENT_PART_HOLD_ON_RECOVER'
          rec.updatedAt = nowMs
          result.closed.push(rec.intent.intentId)
          this.emitAudit(rec)
          dirty = true
          continue
        }
      }
      const access = resolver ? resolver(structuredClone(rec.intent)) : null
      const auth = access ? authorizeOutboundIntent(rec.intent, access) : { allowed: false as const, reasonCode: 'RECOVERY_AUTH_CONTEXT_REQUIRED' }
      if (!access || !auth.allowed) {
        rec.state = 'recovery_blocked'
        rec.reasonCode = auth.allowed ? 'RECOVERY_AUTH_CONTEXT_REQUIRED' : auth.reasonCode
        rec.updatedAt = nowMs
        result.blocked.push(rec.intent.intentId)
        this.emitAudit(rec)
        dirty = true
        continue
      }
      rec.state = 'queued'
      rec.reasonCode = 'RECOVERED_QUEUED'
      rec.updatedAt = nowMs
      this.queue.push({ intentId: rec.intent.intentId, seq: ++this.seq, access: structuredClone(access) })
      result.reEnqueued.push(rec.intent.intentId)
      this.emitAudit(rec)
      dirty = true
    }
    if (result.reEnqueued.length > 0) {
      this.queue.sort((a, b) => {
        const pa = this.records.get(a.intentId)!.intent.priority
        const pb = this.records.get(b.intentId)!.intent.priority
        if (pb !== pa) return pb - pa
        return a.seq - b.seq
      })
    }
    if (dirty) this.persist()
    return result
  }

  private loadAndRecover() {
    if (!this.stateFilePath) {
      if (this.requirePersistentState) {
        this.storageState = 'unavailable'
        this.storageError = 'PERSISTENT_STATE_PATH_REQUIRED'
      }
      else {
        this.storageState = 'ready'
      }
      return
    }
    // FIX-02-C: Acquire exclusive cross-process lock BEFORE inspecting/loading state!
    if (!this.acquireExclusiveLock()) return

    // FIX-02-A: Enforce explicit one-time initialization marker when required.
    const stateExists = existsSync(this.stateFilePath)
    const markerExists = Boolean(this.initMarkerPath && existsSync(this.initMarkerPath))
    if (this.requireInitMarker && this.initMarkerPath) {
      if (markerExists && !stateExists) {
        this.storageState = 'unavailable'
        this.storageError = 'EXPECTED_STATE_FILE_MISSING'
        return
      }
      if (!markerExists && stateExists) {
        this.storageState = 'unavailable'
        this.storageError = 'MISSING_INIT_MARKER_FOR_EXISTING_STATE'
        return
      }
      if (!markerExists && !stateExists) {
        if (!this.allowFirstTimeInit) {
          this.storageState = 'unavailable'
          this.storageError = 'STORE_NOT_INITIALIZED'
          return
        }
        const initRes = initializeOutboundStore(this.stateFilePath, {
          storeId: this.storeId,
          markerPath: this.initMarkerPath,
          now: this.now,
        })
        if (!initRes.ok) {
          this.storageState = 'unavailable'
          this.storageError = `INIT_FAILED:${initRes.error}`
          return
        }
        this.storageState = 'ready'
        return
      }
      // FIX-02-A: Enforce explicit one-time initialization marker when required.
      // FIX-03: Already handled (!marker && state) above.
      if (markerExists) {
        try {
          const m = JSON.parse(readFileSync(this.initMarkerPath, 'utf8'))
          if (
            !m || typeof m !== 'object' || Array.isArray(m)
            || typeof m.storeId !== 'string' || !m.storeId.trim()
            || m.storeId !== this.storeId
            || typeof m.schemaVersion !== 'number' || !SUPPORTED_SCHEMA_VERSIONS.has(m.schemaVersion)
            || typeof m.initializedAt !== 'number' || !Number.isFinite(m.initializedAt) || m.initializedAt <= 0
          ) {
            this.storageState = 'corrupted'
            this.storageError = 'INVALID_INIT_MARKER'
            return
          }
        }
        catch {
          this.storageState = 'corrupted'
          this.storageError = 'CORRUPTED_INIT_MARKER'
          return
        }
      }
    }
    else if (!stateExists) {
      if (this.expectExistingState) {
        this.storageState = 'unavailable'
        this.storageError = 'EXPECTED_STATE_FILE_MISSING'
      }
      else {
        this.storageState = 'uninitialized'
      }
      return
    }

    let content: string
    try {
      content = readFileSync(this.stateFilePath, 'utf8')
    }
    catch (err) {
      this.storageState = 'unavailable'
      this.storageError = err instanceof Error ? err.message : String(err)
      return
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    }
    catch (err) {
      // Never silently overwrite or fall back to empty sending on a corrupted state file (FIX-01-A).
      this.storageState = 'corrupted'
      this.storageError = err instanceof Error ? err.message : String(err)
      return
    }
    // FIX-02-A: Validate EVERYTHING BEFORE mutating in-memory records/indexes!
    const validated = validateOutboundStateDocument(raw)
    if (!validated.ok) {
      this.storageState = 'corrupted'
      this.storageError = validated.error
      return
    }
    this.storageState = 'ready'
    for (const rid of validated.closedReplyIds) {
      this.closedReplyIds.add(rid)
    }
    for (const rec of validated.records) {
      this.records.set(rec.intent.intentId, rec)
      this.idempotencyIndex.set(rec.intent.idempotencyKey, rec.intent.intentId)
    }
    this.recoverInFlightIntents()
    this.recoverQueuedIntents()
  }

  private pruneRateWindows(nowMs: number) {
    const cutoff = nowMs - 60_000
    this.globalSendTimestamps = this.globalSendTimestamps.filter(ts => ts > cutoff)
    for (const [k, arr] of this.convoSendTimestamps.entries()) {
      const kept = arr.filter(ts => ts > cutoff)
      if (kept.length === 0) this.convoSendTimestamps.delete(k)
      else this.convoSendTimestamps.set(k, kept)
    }
  }

  private canPassRateLimit(convoKey: string, nowMs: number): { ok: true } | { ok: false, reasonCode: string } {
    this.pruneRateWindows(nowMs)
    if (this.globalSendTimestamps.length >= this.globalPerMinute) {
      return { ok: false, reasonCode: 'GLOBAL_RATE_LIMITED' }
    }
    const perConvo = this.convoSendTimestamps.get(convoKey) ?? []
    if (perConvo.length >= this.perConvoPerMinute) {
      return { ok: false, reasonCode: 'CONVO_RATE_LIMITED' }
    }
    return { ok: true }
  }

  private recordRateHit(convoKey: string, nowMs: number) {
    this.globalSendTimestamps.push(nowMs)
    const arr = this.convoSendTimestamps.get(convoKey) ?? []
    arr.push(nowMs)
    this.convoSendTimestamps.set(convoKey, arr)
  }

  getRecord(intentId: string): OutboundRecord | undefined {
    const rec = this.records.get(intentId)
    return rec ? structuredClone(rec) : undefined
  }

  listRecords(): OutboundRecord[] {
    return [...this.records.values()].map(r => structuredClone(r))
  }

  cancel(intentId: string): boolean {
    const rec = this.records.get(intentId)
    if (!rec) return false
    if (rec.state === 'sent' || rec.state === 'denied' || rec.state === 'expired' || rec.state === 'unknown' || rec.state === 'cancelled') {
      return false
    }
    this.cancelRequests.add(intentId)
    const qIdx = this.queue.findIndex(q => q.intentId === intentId)
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1)
      rec.state = 'cancelled'
      rec.reasonCode = 'CANCELLED_BEFORE_SEND'
      rec.updatedAt = this.now()
      this.persist()
      this.emitAudit(rec)
    }
    return true
  }

  /** Reconcile an `unknown` intent after receiving a late server receipt, without re-sending. */
  reconcileUnknownIntent(
    intentId: string,
    messageId: unknown,
    note = 'late_receipt',
    binding?: { expectedAttemptId?: string, expectedConvoKey?: string },
  ): { ok: boolean, reasonCode: string } {
    if (!this.isStorageWritable()) {
      return { ok: false, reasonCode: `STORAGE_${this.storageState.toUpperCase()}` }
    }
    const rec = this.records.get(intentId)
    if (!rec) return { ok: false, reasonCode: 'INTENT_NOT_FOUND' }
    if (rec.state !== 'unknown') return { ok: false, reasonCode: 'INTENT_NOT_UNKNOWN' }
    if (binding?.expectedAttemptId && rec.intent.attemptId && rec.intent.attemptId !== binding.expectedAttemptId) {
      return { ok: false, reasonCode: 'RECEIPT_ATTEMPT_MISMATCH' }
    }
    if (binding?.expectedConvoKey && rec.intent.target.convoKey !== binding.expectedConvoKey) {
      return { ok: false, reasonCode: 'RECEIPT_TARGET_MISMATCH' }
    }
    if (!validateMessageReceipt(messageId)) return { ok: false, reasonCode: 'INVALID_RECEIPT_ID' }
    const ts = this.now()
    rec.state = 'sent'
    const isClosed = Boolean(rec.intent.replyId && this.closedReplyIds.has(rec.intent.replyId))
    rec.reasonCode = isClosed ? 'RECONCILED_LATE_AFTER_CLOSE' : 'RECONCILED_LATE_RECEIPT'
    rec.lateAfterClose = isClosed
    rec.receipt = { messageId, acceptedAt: ts, transportNote: note }
    rec.reconciledAt = ts
    rec.updatedAt = ts
    this.persist()
    this.emitAudit(rec)
    return { ok: true, reasonCode: rec.reasonCode }
  }

  submit(
    intent: OutboundIntent,
    access: OutboundAccessContext,
  ): { accepted: boolean, deduplicated: boolean, intentId: string, state: OutboundState, reasonCode: string } {
    const ts = this.now()

    // 0) FIX-01-A: Hard refuse when storage is corrupted / unavailable / write_failed
    if (!this.isStorageWritable()) {
      return {
        accepted: false,
        deduplicated: false,
        intentId: intent.intentId,
        state: 'failed_permanent',
        reasonCode: `STORAGE_${this.storageState.toUpperCase()}`,
      }
    }

    // 0b) FIX-01-E: Gate 1 — never accept new parts/keys for an already-closed replyId
    if (intent.replyId && this.closedReplyIds.has(intent.replyId)) {
      return {
        accepted: false,
        deduplicated: false,
        intentId: intent.intentId,
        state: 'cancelled',
        reasonCode: 'REPLY_ALREADY_CLOSED',
      }
    }

    // 1) Idempotency check (must run BEFORE queue admission) + payload conflict binding (F-R6-04)
    const fingerprint = computeRequestFingerprint(intent)
    const existingId = this.idempotencyIndex.get(intent.idempotencyKey)
    if (existingId) {
      const existing = this.records.get(existingId)!
      if (existing.requestFingerprint && existing.requestFingerprint !== fingerprint) {
        return {
          accepted: false,
          deduplicated: false,
          intentId: existingId,
          state: existing.state,
          reasonCode: 'IDEMPOTENCY_KEY_PAYLOAD_CONFLICT',
        }
      }
      return {
        accepted: false,
        deduplicated: true,
        intentId: existingId,
        state: existing.state,
        reasonCode: 'DUPLICATE_IDEMPOTENCY_KEY',
      }
    }

    // 2) Basic payload / expiry check
    if (intent.expiresAt !== undefined && ts >= intent.expiresAt) {
      const rec: OutboundRecord = {
        intent: structuredClone(intent),
        state: 'expired',
        attempts: 0,
        reasonCode: 'EXPIRED_ON_SUBMIT',
        requestFingerprint: fingerprint,
        updatedAt: ts,
      }
      this.records.set(intent.intentId, rec)
      this.idempotencyIndex.set(intent.idempotencyKey, intent.intentId)
      this.persist()
      this.emitAudit(rec)
      return { accepted: false, deduplicated: false, intentId: intent.intentId, state: 'expired', reasonCode: rec.reasonCode }
    }

    // 3) Deterministic authorization (trusted runtime context ONLY)
    const auth = authorizeOutboundIntent(intent, access)
    if (!auth.allowed) {
      const rec: OutboundRecord = {
        intent: structuredClone(intent),
        state: 'denied',
        attempts: 0,
        reasonCode: auth.reasonCode,
        requestFingerprint: fingerprint,
        updatedAt: ts,
      }
      this.records.set(intent.intentId, rec)
      this.idempotencyIndex.set(intent.idempotencyKey, intent.intentId)
      this.persist()
      this.emitAudit(rec)
      return { accepted: false, deduplicated: false, intentId: intent.intentId, state: 'denied', reasonCode: auth.reasonCode }
    }

    // 4) Bounded queue check
    if (this.queue.length >= this.maxQueueSize) {
      const rec: OutboundRecord = {
        intent: structuredClone(intent),
        state: 'failed_permanent',
        attempts: 0,
        reasonCode: 'QUEUE_FULL',
        requestFingerprint: fingerprint,
        updatedAt: ts,
      }
      this.records.set(intent.intentId, rec)
      this.idempotencyIndex.set(intent.idempotencyKey, intent.intentId)
      this.persist()
      this.emitAudit(rec)
      return { accepted: false, deduplicated: false, intentId: intent.intentId, state: 'failed_permanent', reasonCode: 'QUEUE_FULL' }
    }

    const rec: OutboundRecord = {
      intent: structuredClone(intent),
      state: 'queued',
      attempts: 0,
      reasonCode: 'QUEUED',
      requestFingerprint: fingerprint,
      updatedAt: ts,
    }
    this.records.set(intent.intentId, rec)
    this.idempotencyIndex.set(intent.idempotencyKey, intent.intentId)
    this.queue.push({ intentId: intent.intentId, seq: ++this.seq, access: structuredClone(access) })
    // Sort by descending priority, ascending enqueue seq (FIFO within same priority)
    this.queue.sort((a, b) => {
      const pa = this.records.get(a.intentId)!.intent.priority
      const pb = this.records.get(b.intentId)!.intent.priority
      if (pb !== pa) return pb - pa
      return a.seq - b.seq
    })
    try {
      this.persist()
    }
    catch {
      // Roll back in-memory queue/index if pre-send enqueue persistence failed (FIX-01-B).
      const qIdx = this.queue.findIndex(q => q.intentId === intent.intentId)
      if (qIdx >= 0) this.queue.splice(qIdx, 1)
      this.records.delete(intent.intentId)
      this.idempotencyIndex.delete(intent.idempotencyKey)
      return { accepted: false, deduplicated: false, intentId: intent.intentId, state: 'failed_permanent', reasonCode: 'STORAGE_WRITE_FAILED' }
    }
    this.emitAudit(rec)
    return { accepted: true, deduplicated: false, intentId: intent.intentId, state: 'queued', reasonCode: 'QUEUED' }
  }

  /**
   * Single-flight drain (FIX-01-C): concurrent callers share one drain loop so newly submitted
   * items are NEVER dropped and callers NEVER observe a premature `queued` as failure.
   */
  async drain(): Promise<OutboundRecord[]> {
    if (this.activeDrainPromise) {
      this.drainDirty = true
      return await this.activeDrainPromise
    }
    this.activeDrainPromise = this.runDrainLoop()
    try {
      return await this.activeDrainPromise
    }
    finally {
      this.activeDrainPromise = null
      this.drainDirty = false
    }
  }

  async waitForIntent(intentId: string): Promise<OutboundRecord | undefined> {
    while (true) {
      await this.drain()
      const rec = this.getRecord(intentId)
      if (!rec) return undefined
      if (rec.state !== 'queued' && rec.state !== 'authorizing' && rec.state !== 'sending') return rec
      if (this.queue.length === 0 || !this.isStorageWritable()) return rec
      if (this.pickNextDispatchableIndex() < 0) return rec
    }
  }

  private async runDrainLoop(): Promise<OutboundRecord[]> {
    const processed: OutboundRecord[] = []
    if (!this.isStorageWritable()) return processed
    while (true) {
      if (!this.isStorageWritable()) break
      const pickedIdx = this.pickNextDispatchableIndex()
      if (pickedIdx < 0) {
        if (this.drainDirty) {
          this.drainDirty = false
          continue
        }
        break
      }
      const entry = this.queue.splice(pickedIdx, 1)[0]
      const rec = this.records.get(entry.intentId)
      if (!rec) continue
      if (rec.intent.replyId && this.closedReplyIds.has(rec.intent.replyId)) {
        rec.state = 'cancelled'
        rec.reasonCode = 'REPLY_ALREADY_CLOSED'
        rec.updatedAt = this.now()
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        processed.push(structuredClone(rec))
        continue
      }
      if (this.cancelRequests.has(entry.intentId)) {
        rec.state = 'cancelled'
        rec.reasonCode = 'CANCELLED_BEFORE_SEND'
        rec.updatedAt = this.now()
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        processed.push(structuredClone(rec))
        continue
      }
      const nowMs = this.now()
      if (rec.intent.expiresAt !== undefined && nowMs >= rec.intent.expiresAt) {
        rec.state = 'expired'
        rec.reasonCode = 'EXPIRED_IN_QUEUE'
        rec.updatedAt = nowMs
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        processed.push(structuredClone(rec))
        continue
      }
      const rate = this.canPassRateLimit(rec.intent.target.convoKey, nowMs)
      if (!rate.ok) {
        rec.state = 'failed_retryable'
        rec.reasonCode = rate.reasonCode
        rec.updatedAt = nowMs
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        processed.push(structuredClone(rec))
        continue
      }

      const convoKey = rec.intent.target.convoKey
      this.activeConvo.add(convoKey)
      try {
        await this.dispatchOne(rec)
      }
      finally {
        this.activeConvo.delete(convoKey)
      }
      processed.push(structuredClone(rec))
    }
    return processed
  }

  private pickNextDispatchableIndex(): number {
    // Preserve strict FIFO per conversation: only the earliest queued item for a convo may run.
    for (let i = 0; i < this.queue.length; i++) {
      const rec = this.records.get(this.queue[i].intentId)!
      const ck = rec.intent.target.convoKey
      if (this.activeConvo.has(ck)) continue
      const curSeq = this.queue[i].seq
      const hasEarlierInConvo = this.queue.some(q => {
        const qr = this.records.get(q.intentId)!
        return qr.intent.target.convoKey === ck && q.seq < curSeq
      })
      if (hasEarlierInConvo) continue
      return i
    }
    return -1
  }

  /**
   * Dispatch a logical multi-part reply (e.g. text -> voice part 1 -> voice part 2 -> sticker) (F-R6-05).
   * Stops subsequent parts if an earlier part enters `unknown` or fails so already-sent parts are
   * NEVER re-sent and trailing stickers/voice parts are NOT blindly duplicated.
   */
  async dispatchMultiPartReply(
    replyId: string,
    parts: OutboundIntent[],
    access: OutboundAccessContext,
  ): Promise<MultiPartReplyOutcome> {
    const sorted = [...parts].sort((a, b) => (a.partIndex ?? 0) - (b.partIndex ?? 0))
    const results: MultiPartReplyOutcome['parts'] = []
    let sentCount = 0
    let unknownCount = 0
    let failedCount = 0
    let deniedCount = 0
    let holdRemainingReason: string | null = null

    for (let idx = 0; idx < sorted.length; idx++) {
      const p: OutboundIntent = {
        ...sorted[idx],
        replyId: sorted[idx].replyId || replyId,
        partId: sorted[idx].partId || `${replyId}:p${sorted[idx].partIndex ?? idx}`,
        partIndex: sorted[idx].partIndex ?? idx,
      }
      if (holdRemainingReason) {
        const ts = this.now()
        const held: OutboundRecord = {
          intent: structuredClone(p),
          state: 'cancelled',
          attempts: 0,
          reasonCode: holdRemainingReason,
          requestFingerprint: computeRequestFingerprint(p),
          updatedAt: ts,
        }
        this.records.set(p.intentId, held)
        this.idempotencyIndex.set(p.idempotencyKey, p.intentId)
        this.persist()
        this.emitAudit(held)
        results.push({ intentId: p.intentId, partIndex: p.partIndex!, kind: p.kind, state: 'cancelled', reasonCode: holdRemainingReason })
        continue
      }

      const sub = this.submit(p, access)
      if (!sub.accepted) {
        if (sub.deduplicated) {
          const prev = this.getRecord(sub.intentId)!
          if (prev.state === 'sent') sentCount++
          else if (prev.state === 'unknown') { unknownCount++; holdRemainingReason = 'PARENT_PART_UNKNOWN_HOLD' }
          else { failedCount++; holdRemainingReason = 'PARENT_PART_FAILED_HOLD' }
          results.push({ intentId: prev.intent.intentId, partIndex: p.partIndex!, kind: p.kind, state: prev.state, reasonCode: sub.reasonCode, messageId: prev.receipt?.messageId })
        }
        else if (sub.state === 'denied') {
          deniedCount++
          holdRemainingReason = 'PARENT_PART_DENIED_HOLD'
          results.push({ intentId: p.intentId, partIndex: p.partIndex!, kind: p.kind, state: 'denied', reasonCode: sub.reasonCode })
        }
        else {
          failedCount++
          holdRemainingReason = 'PARENT_PART_FAILED_HOLD'
          results.push({ intentId: p.intentId, partIndex: p.partIndex!, kind: p.kind, state: sub.state, reasonCode: sub.reasonCode })
        }
        continue
      }

      const finalRec = await this.waitForIntent(p.intentId)
      if (!finalRec) {
        failedCount++
        holdRemainingReason = 'PARENT_PART_FAILED_HOLD'
        results.push({ intentId: p.intentId, partIndex: p.partIndex!, kind: p.kind, state: 'failed_permanent', reasonCode: 'INTENT_MISSING' })
        continue
      }
      results.push({
        intentId: p.intentId,
        partIndex: p.partIndex!,
        kind: p.kind,
        state: finalRec.state,
        reasonCode: finalRec.reasonCode,
        messageId: finalRec.receipt?.messageId,
      })
      if (finalRec.state === 'sent') sentCount++
      else if (finalRec.state === 'unknown') {
        unknownCount++
        holdRemainingReason = 'PARENT_PART_UNKNOWN_HOLD'
      }
      else if (finalRec.state === 'queued' || finalRec.state === 'authorizing' || finalRec.state === 'sending') {
        // Still in flight/queued — do NOT mark reply failed or close it prematurely (FIX-01-C).
        unknownCount++
        holdRemainingReason = 'PARENT_PART_IN_FLIGHT_HOLD'
      }
      else {
        failedCount++
        holdRemainingReason = 'PARENT_PART_FAILED_HOLD'
      }
    }

    let overallState: MultiPartReplyOutcome['overallState'] = 'sent'
    if (unknownCount > 0) overallState = 'partial_unknown'
    else if (deniedCount > 0 && sentCount === 0) overallState = 'denied'
    else if (failedCount > 0 && sentCount > 0) overallState = 'partial_failed'
    else if (failedCount > 0 || deniedCount > 0) overallState = 'failed'
    if (overallState !== 'sent' && this.isStorageWritable()) {
      // Mark finished partial/failed replies closed so late receipts never re-activate them (F-R7-04 / FIX-01-E).
      if (this.closedReplyIds.size < this.maxClosedReplyIds) {
        this.closedReplyIds.add(replyId)
        try { this.persist() }
        catch {}
      }
    }

    return { replyId, overallState, parts: results }
  }

  private async dispatchOne(rec: OutboundRecord) {
    const maxAttempts = 1 + this.maxRetries
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // FIX-01-A / FIX-01-E: Final pre-transport guard for storage health & closedReplyIds
      if (!this.isStorageWritable()) {
        return
      }
      if (rec.intent.replyId && this.closedReplyIds.has(rec.intent.replyId)) {
        rec.state = 'cancelled'
        rec.reasonCode = 'REPLY_ALREADY_CLOSED'
        rec.updatedAt = this.now()
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        return
      }
      if (this.cancelRequests.has(rec.intent.intentId)) {
        rec.state = 'cancelled'
        rec.reasonCode = 'CANCELLED_BEFORE_SEND'
        rec.updatedAt = this.now()
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        return
      }
      rec.state = 'sending'
      rec.attempts = attempt
      rec.reasonCode = 'SENDING'
      rec.updatedAt = this.now()
      try {
        this.persist()
      }
      catch {
        // FIX-01-B: Pre-send persistence failed => Transport MUST NOT execute!
        this.emitAudit(rec)
        return
      }
      this.emitAudit(rec)
      // FIX-04: Guard against synchronous onAudit re-entry releasing the lock / fencing this instance.
      if (!this.isStorageWritable()) {
        return
      }

      let outcome: TransportOutcome
      try {
        outcome = await this.transport.send(structuredClone(rec.intent))
      }
      catch {
        // FIX-03: Never overwrite disk or emit stale audits if fenced while send() was in flight.
        if (!this.isStorageWritable()) return
        // Thrown transport error after dispatch start => delivery outcome is unknown!
        rec.state = 'unknown'
        rec.reasonCode = 'TRANSPORT_EXCEPTION_UNKNOWN'
        rec.updatedAt = this.now()
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        return
      }

      const endMs = this.now()
      // FIX-03: If this instance was fenced / lost its lock while transport.send() was in flight,
      // abort silently without mutating rate state, overwriting disk, or emitting stale audits.
      if (!this.isStorageWritable()) {
        return
      }
      if (outcome.status === 'sent') {
        if (!validateMessageReceipt(outcome.messageId)) {
          // Missing/invalid receipt MUST become `unknown` (never claim confirmed delivery or retry).
          rec.state = 'unknown'
          rec.reasonCode = 'INVALID_OR_MISSING_RECEIPT'
          rec.updatedAt = endMs
          try { this.persist() }
          catch {}
          this.emitAudit(rec)
          return
        }
        this.recordRateHit(rec.intent.target.convoKey, endMs)
        rec.state = 'sent'
        rec.reasonCode = 'SENT'
        rec.receipt = { messageId: outcome.messageId, acceptedAt: endMs }
        rec.updatedAt = endMs
        try {
          this.persist()
        }
        catch {
          // FIX-01-B: Post-send receipt persist failed => keep disk at `sending`, halt further sends, NEVER claim unsent!
          rec.state = 'unknown'
          rec.reasonCode = 'RECEIPT_PERSIST_FAILED_UNKNOWN'
        }
        this.emitAudit(rec)
        return
      }

      if (outcome.status === 'timeout' || outcome.status === 'lost_response') {
        rec.state = 'unknown'
        rec.reasonCode = outcome.status === 'timeout' ? 'TIMEOUT_UNKNOWN' : 'LOST_RESPONSE_UNKNOWN'
        rec.updatedAt = endMs
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        // NEVER blindly retry unknown outcomes!
        return
      }

      if (outcome.status === 'permanent_error') {
        rec.state = 'failed_permanent'
        rec.reasonCode = outcome.reasonCode || 'PERMANENT_ERROR'
        rec.updatedAt = endMs
        try { this.persist() }
        catch {}
        this.emitAudit(rec)
        return
      }

      // Explicitly confirmed NOT sent (retryable_error)
      rec.state = 'failed_retryable'
      rec.reasonCode = outcome.reasonCode || 'RETRYABLE_ERROR'
      rec.updatedAt = endMs
      try { this.persist() }
      catch {}
      this.emitAudit(rec)
    }
  }
}

export interface MockTransportCall {
  intent: OutboundIntent
  at: number
}

export function createMockOutboundTransport(
  handler: (intent: OutboundIntent, callIndex: number) => Promise<TransportOutcome> | TransportOutcome,
  now: () => number = () => Date.now(),
) {
  const calls: MockTransportCall[] = []
  return {
    calls,
    transport: {
      send: async (intent: OutboundIntent): Promise<TransportOutcome> => {
        const idx = calls.length
        calls.push({ intent: structuredClone(intent), at: now() })
        return await handler(intent, idx)
      },
    } satisfies OutboundTransport,
  }
}
