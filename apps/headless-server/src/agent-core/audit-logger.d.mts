export const AUDIT_SCHEMA_VERSION: 1

export type AuditRiskLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4'
export type AuditDecision = 'allowed' | 'denied' | 'intent' | 'ok' | 'timeout' | 'cancelled' | 'error' | 'unknown'
export type AuditSideEffectState
  = | 'not_started'
    | 'prepared'
    | 'in_flight'
    | 'applied'
    | 'not_applied'
    | 'unknown'
    | 'compensated'

export interface AuditRecord {
  schemaVersion: 1
  eventId: string
  timestamp: string
  runtime: string
  entrypoint: string
  instanceId: string
  policyVersion: string
  hashKeyVersion: string
  traceId: string
  turnId: string
  taskId: string
  toolCallId: string
  attemptId: string
  conversationHash: string
  toolName: string
  riskLevel: AuditRiskLevel
  decision: AuditDecision
  reasonCode: string
  durationMs: number
  sideEffectState: AuditSideEffectState
}

export interface AuditLoggerOptions {
  filePath?: string | null
  maxBytes?: number
  maxFiles?: number
  maxQueue?: number
  flushIntervalMs?: number
  ringSize?: number
  hmacKey?: string | Buffer
  runtime?: string
  entrypoint?: string
  instanceId?: string
  policyVersion?: string
  hashKeyVersion?: string
  onError?: (reasonCode: string) => void
}

export interface AuditLoggerStats {
  written: number
  dropped: number
  rotated: number
  errors: number
  criticalWritten: number
  queued: number
  ringCount: number
}

export function hashConversationHmac(raw: unknown, secretKey: string | Buffer): string
export function hashScopedIdentifier(kind: 'conversation' | 'actor' | 'group' | string, raw: unknown, secretKey: string | Buffer): string
export function loadOrCreatePersistentHmacKey(
  keyFilePath: string,
): { ok: true, key: Buffer, version: string, created: boolean } | { ok: false, reasonCode: string }
export function normalizeAuditRecord(input: Record<string, unknown>, hmacKey: string | Buffer, defaults?: Record<string, unknown>): AuditRecord

export class AuditLogger {
  filePath: string | null
  readonly hmacKey: string | Buffer
  constructor(options?: AuditLoggerOptions)
  log(input: Record<string, unknown>): { ok: true, record: AuditRecord, queued: boolean } | { ok: false, reasonCode: 'AUDIT_QUEUE_FULL', record: AuditRecord }
  logCriticalSync(input: Record<string, unknown>): { ok: true, record: AuditRecord } | { ok: false, reasonCode: 'AUDIT_PERSIST_FAILED', record: AuditRecord }
  flush(): Promise<{ ok: boolean, flushed: number, reasonCode?: string }>
  close(timeoutMs?: number): Promise<void>
  recent(): AuditRecord[]
  stats(): AuditLoggerStats
}
