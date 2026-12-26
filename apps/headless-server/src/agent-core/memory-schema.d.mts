export type MemoryLayer = 'working' | 'episodic' | 'semantic' | 'procedural'
export type MemoryScope = 'owner' | 'friend' | 'group' | 'public'
export type ValidationStatus = 'unverified' | 'verified' | 'disputed' | 'deprecated'
export type ProvenanceStatus = 'verified' | 'declared_unverified' | 'legacy_unattributed'
export const PROVENANCE_STATUSES: readonly ProvenanceStatus[]
export function buildMemoryProvenance(input?: {
  scope?: string
  sourceConvo?: string | null
  sourceActor?: string | null
  sourceRuntime?: string | null
  sourceEventId?: string | null
  provenanceStatus?: string | null
  runtimeTrusted?: boolean
}, trustedContext?: {
  scope?: string
  sourceConvo?: string | null
  sourceActor?: string | null
  sourceRuntime?: string | null
  sourceEventId?: string | null
  provenanceStatus?: string | null
} | null): {
  sourceConvo: string | null
  sourceActor: string | null
  sourceRuntime: string | null
  sourceEventId: string | null
  provenanceStatus: ProvenanceStatus
}

export const MEMORY_LAYERS: readonly MemoryLayer[]
export const MEMORY_SCOPES: readonly MemoryScope[]
export const VALIDATION_STATUSES: readonly ValidationStatus[]

export interface ProceduralFailureCase {
  ts: string
  summary: string
  condition?: string
  resolved: boolean
}

export interface ProceduralStats {
  successCount: number
  failureCount: number
  successRate: number
  conditions: string[]
  failureCases: ProceduralFailureCase[]
  lastOutcome: 'success' | 'failure' | null
  lastVerifiedAt: string | null
}

export interface MemoryRecord {
  id: string
  layer: MemoryLayer
  scope: MemoryScope
  source: string
  sourceConvo?: string
  persona?: string
  description: string
  body: string
  importance: number
  confidence: number
  createdAt: string
  updatedAt: string
  expiresAt: string | null
  validationStatus: ValidationStatus
  conflictsWith: string[]
  procedural?: ProceduralStats
  deleted?: boolean
}

export interface CreateMemoryRecordInput {
  id?: string
  layer?: MemoryLayer
  scope?: MemoryScope
  source?: string
  sourceConvo?: string
  persona?: string
  description?: string
  title?: string
  body?: string
  content?: string
  importance?: number
  confidence?: number
  createdAt?: string | number
  updatedAt?: string | number
  expiresAt?: string | number | null
  validationStatus?: ValidationStatus
  conflictsWith?: readonly string[]
  procedural?: Partial<ProceduralStats>
}

export interface MemoryAccessContext {
  convo?: { key: string, type: 'group' | 'private', id: number }
  ownerId?: number
  persona?: string
  layers?: readonly MemoryLayer[]
  nowMs?: number
  includeExpired?: boolean
  includeDeprecated?: boolean
}

export interface SkillOutcomeInput {
  success: boolean
  condition?: string
  failureCase?: string
  now?: string | number
}

export interface PromotionPolicy {
  minTrials?: number
  minSuccessRate?: number
  allowKnownFailureBoundary?: boolean
  now?: string | number
}

export function createMemoryRecord(input?: CreateMemoryRecordInput): MemoryRecord
export function migrateLegacyMemoryRecord(legacy: Record<string, unknown>, defaults?: Partial<CreateMemoryRecordInput>): MemoryRecord
export function validateMemoryRecord(record: unknown): { ok: boolean, errors: string[] }
export function isMemoryExpired(record: Partial<MemoryRecord>, nowMs?: number): boolean
export function filterMemoriesByAccess(records: readonly Partial<MemoryRecord>[], ctx?: MemoryAccessContext): Partial<MemoryRecord>[]
export function detectMemoryConflicts(existingRecords: readonly Partial<MemoryRecord>[], candidate: Partial<MemoryRecord>): string[]
export function recordSkillOutcome(record: MemoryRecord, outcome?: SkillOutcomeInput): MemoryRecord
export function canPromoteProceduralMemory(record: Partial<MemoryRecord>, policy?: PromotionPolicy): { allowed: boolean, reasons: string[] }
export function promoteProceduralMemory(
  record: MemoryRecord,
  policy?: PromotionPolicy,
): { ok: true, reasons: [], record: MemoryRecord } | { ok: false, reasons: string[], record: MemoryRecord }
