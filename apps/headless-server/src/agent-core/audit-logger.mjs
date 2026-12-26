/**
 * Stage F Round 2 (F-R2-07 & F-R2-08) — Zero-dependency async bounded AuditLogger
 * with size rotation, strict allowlist Schema, standardized reasonCode, keyed HMAC-SHA256
 * pseudonymous conversation hash, and synchronous pre-intent persistence for high-risk (L3/L4) calls.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const AUDIT_SCHEMA_VERSION = 1

export function hashConversationHmac(raw, secretKey) {
  const s = String(raw ?? '')
  if (!s) return 'anon'
  return createHmac('sha256', secretKey).update(`conversation:v1:${s}`).digest('hex').slice(0, 12)
}

/**
 * Purpose-separated HMAC-SHA256 pseudonymous identifier (`conversation` / `actor` / `group`).
 */
export function hashScopedIdentifier(kind, raw, secretKey) {
  const s = String(raw ?? '')
  if (!s) return 'anon'
  const domain = ['conversation', 'actor', 'group'].includes(String(kind)) ? String(kind) : 'generic'
  return createHmac('sha256', secretKey).update(`${domain}:v1:${s}`).digest('hex').slice(0, 12)
}

/**
 * Load an existing persistent 32-byte HMAC key file, or initialize one on first run.
 * Uses exclusive creation (`flag: 'wx'`) so concurrent startup never overwrites another
 * instance's key, and never silently replaces a corrupted/unreadable key file.
 * Note: on Windows, pair with hardened directory/file ACLs (POSIX `mode: 0o600` alone is insufficient).
 */
export function loadOrCreatePersistentHmacKey(keyFilePath) {
  if (!keyFilePath || typeof keyFilePath !== 'string') {
    return { ok: false, reasonCode: 'HMAC_KEY_PATH_MISSING' }
  }
  const readAndValidate = () => {
    const raw = readFileSync(keyFilePath, 'utf8').trim()
    if (!/^[a-f0-9]{64}$/i.test(raw)) {
      return { ok: false, reasonCode: 'HMAC_KEY_CORRUPTED' }
    }
    return { ok: true, key: Buffer.from(raw, 'hex'), version: 'v1', created: false }
  }
  try {
    if (existsSync(keyFilePath)) {
      return readAndValidate()
    }
    const generated = randomBytes(32)
    mkdirSync(dirname(keyFilePath), { recursive: true })
    try {
      writeFileSync(keyFilePath, generated.toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      return { ok: true, key: generated, version: 'v1', created: true }
    }
    catch (writeErr) {
      if (writeErr && writeErr.code === 'EEXIST') {
        return readAndValidate()
      }
      throw writeErr
    }
  }
  catch {
    return { ok: false, reasonCode: 'HMAC_KEY_UNAVAILABLE' }
  }
}

function sanitizeReasonCode(raw) {
  const s = String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9_:-]+/g, '_').slice(0, 48)
  return s || 'OK'
}

/**
 * Strict allowlist Schema (F-R2-08): NEVER accepts raw `error.message`, `error.stack`,
 * prompts, tool arguments, URLs, or headers.
 */
export function normalizeAuditRecord(input = {}, hmacKey, defaults = {}) {
  const convHash = typeof input.conversationHash === 'string' && /^[a-f0-9]{12}$/.test(input.conversationHash)
    ? input.conversationHash
    : hashConversationHmac(input.conversationId ?? input.convoKey ?? '', hmacKey)
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    eventId: typeof input.eventId === 'string' && input.eventId ? input.eventId : randomUUID(),
    timestamp: typeof input.timestamp === 'string' && input.timestamp
      ? input.timestamp
      : new Date(Number.isFinite(Number(input.ts)) ? Number(input.ts) : Date.now()).toISOString(),
    runtime: String(input.runtime ?? defaults.runtime ?? 'headless').slice(0, 32),
    entrypoint: String(input.entrypoint ?? defaults.entrypoint ?? 'engine').slice(0, 48),
    instanceId: String(input.instanceId ?? defaults.instanceId ?? `pid-${process.pid}`).slice(0, 48),
    policyVersion: String(input.policyVersion ?? defaults.policyVersion ?? '').slice(0, 32),
    hashKeyVersion: String(input.hashKeyVersion ?? defaults.hashKeyVersion ?? 'v1').slice(0, 16),
    traceId: String(input.traceId ?? '').slice(0, 64),
    turnId: String(input.turnId ?? '').slice(0, 64),
    taskId: String(input.taskId ?? '').slice(0, 64),
    toolCallId: String(input.toolCallId ?? '').slice(0, 64),
    attemptId: String(input.attemptId ?? '').slice(0, 64),
    conversationHash: convHash,
    toolName: String(input.toolName ?? input.tool ?? '').slice(0, 80),
    riskLevel: /^L[0-4]$/.test(String(input.riskLevel ?? input.riskTier ?? '')) ? String(input.riskLevel ?? input.riskTier) : 'L3',
    decision: ['allowed', 'denied', 'intent', 'ok', 'timeout', 'cancelled', 'error', 'unknown'].includes(String(input.decision ?? input.status))
      ? String(input.decision ?? input.status)
      : (input.allowed === false ? 'denied' : 'ok'),
    reasonCode: sanitizeReasonCode(input.reasonCode ?? (input.allowed === false ? 'DENIED' : 'OK')),
    durationMs: Number.isFinite(Number(input.durationMs)) ? Math.max(0, Math.round(Number(input.durationMs))) : 0,
    sideEffectState: ['not_started', 'prepared', 'in_flight', 'applied', 'not_applied', 'unknown', 'compensated'].includes(String(input.sideEffectState))
      ? String(input.sideEffectState)
      : 'not_started',
  }
}

export class AuditLogger {
  /**
   * @param {{
   *   filePath?: string | null,
   *   maxBytes?: number,
   *   maxFiles?: number,
   *   maxQueue?: number,
   *   flushIntervalMs?: number,
   *   ringSize?: number,
   *   hmacKey?: string | Buffer,
   *   onError?: (reasonCode: string) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.filePath = options.filePath || null
    this.maxBytes = Number.isFinite(Number(options.maxBytes)) && Number(options.maxBytes) > 0 ? Math.floor(Number(options.maxBytes)) : 20 * 1024 * 1024
    this.maxFiles = Number.isFinite(Number(options.maxFiles)) && Number(options.maxFiles) > 0 ? Math.floor(Number(options.maxFiles)) : 10
    this.maxQueue = Number.isFinite(Number(options.maxQueue)) && Number(options.maxQueue) > 0 ? Math.floor(Number(options.maxQueue)) : 4096
    this.flushIntervalMs = Number.isFinite(Number(options.flushIntervalMs)) && Number(options.flushIntervalMs) > 0 ? Math.floor(Number(options.flushIntervalMs)) : 250
    this.ringSize = Number.isFinite(Number(options.ringSize)) && Number(options.ringSize) > 0 ? Math.floor(Number(options.ringSize)) : 200
    // Keep HMAC key in memory / caller-provided secret store, separate from the log file.
    this.hmacKey = options.hmacKey || randomBytes(32)
    this.defaults = {
      runtime: options.runtime || 'headless',
      entrypoint: options.entrypoint || 'engine',
      instanceId: options.instanceId || `pid-${process.pid}`,
      policyVersion: options.policyVersion || '',
      hashKeyVersion: options.hashKeyVersion || 'v1',
    }
    this.onError = typeof options.onError === 'function' ? options.onError : null

    this.ring = []
    this.queue = []
    this.flushing = false
    this.closed = false
    this.timer = null
    this.counts = { written: 0, dropped: 0, rotated: 0, errors: 0, criticalWritten: 0 }
  }

  _pushRing(record) {
    this.ring.push(record)
    if (this.ring.length > this.ringSize) {
      this.ring.splice(0, this.ring.length - this.ringSize)
    }
  }

  _rotateIfNeededSync(incomingBytes) {
    if (!this.filePath || !existsSync(this.filePath)) return
    let size = 0
    try {
      size = statSync(this.filePath).size
    }
    catch {
      return
    }
    if (size + incomingBytes <= this.maxBytes) return
    // Shift archives: .9 -> .10, ..., active -> .1
    for (let i = this.maxFiles - 1; i >= 1; i--) {
      const from = i === 1 ? this.filePath : `${this.filePath}.${i - 1}`
      const to = `${this.filePath}.${i}`
      if (existsSync(from)) {
        try {
          if (i === this.maxFiles - 1 && existsSync(to)) unlinkSync(to)
          renameSync(from, to)
        }
        catch {
          // Best-effort archive rotation
        }
      }
    }
    this.counts.rotated += 1
  }

  _scheduleFlush() {
    if (this.timer || this.closed || !this.filePath) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, this.flushIntervalMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  /**
   * Async bounded enqueue for standard (L0/L1/L2) audit records.
   */
  log(input) {
    const record = normalizeAuditRecord(input, this.hmacKey, this.defaults)
    this._pushRing(record)
    if (!this.filePath) return { ok: true, record, queued: false }
    if (this.queue.length >= this.maxQueue) {
      this.counts.dropped += 1
      if (this.onError) this.onError('AUDIT_QUEUE_FULL')
      return { ok: false, reasonCode: 'AUDIT_QUEUE_FULL', record }
    }
    this.queue.push(`${JSON.stringify(record)}\n`)
    this._scheduleFlush()
    return { ok: true, record, queued: true }
  }

  /**
   * Synchronous durable write + fsync for high-risk (L3/L4) intent & outcome records.
   * Callers MUST deny executing the high-risk tool if this returns `ok: false`.
   */
  logCriticalSync(input) {
    const record = normalizeAuditRecord(input, this.hmacKey, this.defaults)
    this._pushRing(record)
    if (!this.filePath) return { ok: true, record }
    const line = `${JSON.stringify(record)}\n`
    const bytes = Buffer.byteLength(line, 'utf8')
    let fd = -1
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      this._rotateIfNeededSync(bytes)
      fd = openSync(this.filePath, 'a')
      writeSync(fd, line, null, 'utf8')
      fsyncSync(fd)
      this.counts.written += 1
      this.counts.criticalWritten += 1
      return { ok: true, record }
    }
    catch {
      this.counts.errors += 1
      if (this.onError) this.onError('AUDIT_PERSIST_FAILED')
      return { ok: false, reasonCode: 'AUDIT_PERSIST_FAILED', record }
    }
    finally {
      if (fd >= 0) {
        try { closeSync(fd) } catch {}
      }
    }
  }

  async flush() {
    if (this.flushing || !this.filePath || this.queue.length === 0) return { ok: true, flushed: 0 }
    this.flushing = true
    const batch = this.queue.splice(0, this.queue.length)
    const payload = batch.join('')
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      this._rotateIfNeededSync(Buffer.byteLength(payload, 'utf8'))
      await appendFile(this.filePath, payload, 'utf8')
      this.counts.written += batch.length
      return { ok: true, flushed: batch.length }
    }
    catch {
      this.counts.errors += 1
      if (this.onError) this.onError('AUDIT_FLUSH_FAILED')
      return { ok: false, reasonCode: 'AUDIT_FLUSH_FAILED', flushed: 0 }
    }
    finally {
      this.flushing = false
      if (this.queue.length > 0 && !this.closed) this._scheduleFlush()
    }
  }

  async close(timeoutMs = 3000) {
    this.closed = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await Promise.race([
      this.flush(),
      new Promise(resolve => setTimeout(resolve, timeoutMs)),
    ])
  }

  recent() {
    return this.ring.slice()
  }

  stats() {
    return {
      ...this.counts,
      queued: this.queue.length,
      ringCount: this.ring.length,
    }
  }
}

export { appendFileSync }
