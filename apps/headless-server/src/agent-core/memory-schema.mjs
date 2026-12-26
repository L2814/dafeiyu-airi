/**
 * Stage D-1 (P2 / §5.1) — Four-layer Memory Schema, access isolation, conflict detection,
 * legacy migration, and procedural skill verification gate (pure JS, zero IO).
 *
 * Key invariant from the roadmap:
 *   Failed experiences MUST NEVER auto-promote into verified/reliable procedural skills.
 */
import { MEMORY_SCOPES } from './contracts.mjs'

export { MEMORY_SCOPES }
export const MEMORY_LAYERS = Object.freeze(['working', 'episodic', 'semantic', 'procedural'])
export const VALIDATION_STATUSES = Object.freeze(['unverified', 'verified', 'disputed', 'deprecated'])
export const PROVENANCE_STATUSES = Object.freeze(['verified', 'declared_unverified', 'legacy_unattributed'])
const PROVENANCE_SET = new Set(PROVENANCE_STATUSES)

/**
 * Normalize runtime-trusted provenance fields (F-R6-08 / FIX-01-H).
 * Distinguishes `scope` declaration from verified origin (`sourceConvo` + `sourceActor`).
 * Only `trustedContext` produced by the runtime may grant `verified`;
 * callers MUST NOT pass raw model arguments as `trustedContext`.
 */
export function buildMemoryProvenance(input = {}, trustedContext = null) {
  const hasTrustedCtx = Boolean(trustedContext && typeof trustedContext === 'object')
  const effective = hasTrustedCtx ? trustedContext : (input && typeof input === 'object' ? input : {})
  const sourceConvo = typeof effective.sourceConvo === 'string' && effective.sourceConvo.trim() ? effective.sourceConvo.trim() : null
  const sourceActor = typeof effective.sourceActor === 'string' && effective.sourceActor.trim() ? effective.sourceActor.trim() : null
  const sourceRuntime = typeof effective.sourceRuntime === 'string' && effective.sourceRuntime.trim() ? effective.sourceRuntime.trim() : null
  const sourceEventId = typeof effective.sourceEventId === 'string' && effective.sourceEventId.trim() ? effective.sourceEventId.trim() : null
  const scopeVal = hasTrustedCtx && typeof trustedContext.scope === 'string' && trustedContext.scope.trim()
    ? trustedContext.scope.trim()
    : (typeof input?.scope === 'string' && input.scope.trim() ? input.scope.trim() : null)
  let provenanceStatus = PROVENANCE_SET.has(effective.provenanceStatus) ? effective.provenanceStatus : null
  // FIX-01-H: Never permit `verified` without both sourceConvo and sourceActor backed by trusted context (or explicit legacy opt-in runtimeTrusted).
  if (provenanceStatus === 'verified' && !(sourceConvo && sourceActor)) {
    provenanceStatus = null
  }
  if (!hasTrustedCtx && provenanceStatus === 'verified' && input?.runtimeTrusted !== true) {
    provenanceStatus = null
  }
  if (!provenanceStatus) {
    if (hasTrustedCtx && sourceConvo && sourceActor) provenanceStatus = 'verified'
    else if (!hasTrustedCtx && sourceConvo && sourceActor && input?.runtimeTrusted === true) provenanceStatus = 'verified'
    else if (scopeVal) provenanceStatus = 'declared_unverified'
    else provenanceStatus = 'legacy_unattributed'
  }
  return { sourceConvo, sourceActor, sourceRuntime, sourceEventId, provenanceStatus }
}

const LAYER_SET = new Set(MEMORY_LAYERS)
const SCOPE_SET = new Set(MEMORY_SCOPES)
const STATUS_SET = new Set(VALIDATION_STATUSES)

const DEFAULT_MAX_FAILURE_CASES = 10

function clamp01(value, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(1, Math.max(0, num))
}

function clampImportance(value, fallback = 5) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(10, Math.max(1, Math.round(num)))
}

function toIsoOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const ms = typeof value === 'number' ? value : Date.parse(String(value))
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function normalizeProceduralStats(raw) {
  const successCount = Number.isFinite(Number(raw?.successCount)) && Number(raw.successCount) >= 0
    ? Math.floor(Number(raw.successCount))
    : 0
  const failureCount = Number.isFinite(Number(raw?.failureCount)) && Number(raw.failureCount) >= 0
    ? Math.floor(Number(raw.failureCount))
    : 0
  const total = successCount + failureCount
  const successRate = total > 0 ? Number((successCount / total).toFixed(4)) : 0
  const conditions = Array.isArray(raw?.conditions)
    ? [...new Set(raw.conditions.map(c => String(c ?? '').trim()).filter(Boolean))]
    : []
  const failureCases = Array.isArray(raw?.failureCases)
    ? raw.failureCases
        .filter(c => c && typeof c === 'object')
        .map(c => ({
          ts: toIsoOrNull(c.ts) || new Date(0).toISOString(),
          summary: String(c.summary ?? '').trim(),
          ...(typeof c.condition === 'string' && c.condition.trim() ? { condition: c.condition.trim() } : {}),
          resolved: Boolean(c.resolved),
        }))
        .slice(-DEFAULT_MAX_FAILURE_CASES)
    : []
  const lastOutcome = raw?.lastOutcome === 'success' || raw?.lastOutcome === 'failure'
    ? raw.lastOutcome
    : null
  return {
    successCount,
    failureCount,
    successRate,
    conditions,
    failureCases,
    lastOutcome,
    lastVerifiedAt: toIsoOrNull(raw?.lastVerifiedAt),
  }
}

/**
 * Construct a validated 4-layer memory record.
 * Defaults fail-closed: `layer = 'semantic'`, `scope = 'owner'`, `validationStatus = 'unverified'`.
 */
export function createMemoryRecord(input = {}) {
  const nowIso = toIsoOrNull(input.createdAt) || new Date().toISOString()
  const updatedIso = toIsoOrNull(input.updatedAt) || nowIso
  const layer = LAYER_SET.has(input.layer) ? input.layer : 'semantic'
  const scope = SCOPE_SET.has(input.scope) ? input.scope : 'owner'
  const validationStatus = STATUS_SET.has(input.validationStatus) ? input.validationStatus : 'unverified'
  const description = String(input.description ?? input.title ?? '').trim()
  const body = String(input.body ?? input.content ?? '').trim()
  const id = String(input.id || `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`).trim()

  const record = {
    id,
    layer,
    scope,
    source: String(input.source || 'headless').trim() || 'headless',
    ...(typeof input.sourceConvo === 'string' && input.sourceConvo.trim() ? { sourceConvo: input.sourceConvo.trim() } : {}),
    ...(typeof input.persona === 'string' && input.persona.trim() ? { persona: input.persona.trim() } : {}),
    description,
    body,
    importance: clampImportance(input.importance, 5),
    confidence: clamp01(input.confidence, validationStatus === 'verified' ? 0.9 : 0.6),
    createdAt: nowIso,
    updatedAt: updatedIso,
    expiresAt: toIsoOrNull(input.expiresAt),
    validationStatus,
    conflictsWith: Array.isArray(input.conflictsWith)
      ? [...new Set(input.conflictsWith.map(s => String(s ?? '').trim()).filter(Boolean))]
      : [],
  }

  if (layer === 'procedural') {
    record.procedural = normalizeProceduralStats(input.procedural)
  }

  return record
}

/**
 * Losslessly upgrade a legacy memory record (without layer/scope/validation metadata)
 * into the 4-layer schema. Always defaults `scope` to `'owner'` (fail-closed) and
 * `validationStatus` to `'unverified'`.
 */
export function migrateLegacyMemoryRecord(legacy, defaults = {}) {
  if (!legacy || typeof legacy !== 'object') {
    throw new TypeError('migrateLegacyMemoryRecord: record must be an object')
  }
  const hasLayer = LAYER_SET.has(legacy.layer)
  const hasScope = SCOPE_SET.has(legacy.scope)
  const base = createMemoryRecord({
    ...legacy,
    layer: hasLayer ? legacy.layer : (defaults.layer || 'semantic'),
    scope: hasScope ? legacy.scope : (defaults.scope || 'owner'),
    validationStatus: STATUS_SET.has(legacy.validationStatus) ? legacy.validationStatus : 'unverified',
    confidence: legacy.confidence ?? (defaults.confidence ?? 0.6),
    source: legacy.source || defaults.source || 'legacy',
    sourceConvo: legacy.sourceConvo ?? defaults.sourceConvo,
    persona: legacy.persona ?? defaults.persona,
  })
  // Preserve all unknown legacy extension fields (e.g. migratedFrom, legacyKey, legacyId, keywords)
  // while letting normalized schema fields take precedence.
  return { ...legacy, ...base }
}

/**
 * Validate a memory record against the 4-layer schema.
 */
export function validateMemoryRecord(record) {
  const errors = []
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, errors: ['record_must_be_object'] }
  }
  if (typeof record.id !== 'string' || !record.id.trim()) errors.push('missing_id')
  if (!LAYER_SET.has(record.layer)) errors.push('invalid_layer')
  if (!SCOPE_SET.has(record.scope)) errors.push('invalid_scope')
  if (typeof record.source !== 'string' || !record.source.trim()) errors.push('missing_source')
  if (typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) errors.push('invalid_createdAt')
  if (typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt))) errors.push('invalid_updatedAt')
  if (record.expiresAt !== null && record.expiresAt !== undefined && !Number.isFinite(Date.parse(String(record.expiresAt)))) {
    errors.push('invalid_expiresAt')
  }
  if (typeof record.confidence !== 'number' || !Number.isFinite(record.confidence) || record.confidence < 0 || record.confidence > 1) {
    errors.push('invalid_confidence')
  }
  if (!STATUS_SET.has(record.validationStatus)) errors.push('invalid_validationStatus')
  if (!Array.isArray(record.conflictsWith)) errors.push('invalid_conflictsWith')
  if (record.layer === 'procedural' && (!record.procedural || typeof record.procedural !== 'object')) {
    errors.push('missing_procedural_stats')
  }
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors }
}

export function isMemoryExpired(record, nowMs = Date.now()) {
  if (!record || !record.expiresAt) return false
  const exp = Date.parse(String(record.expiresAt))
  if (!Number.isFinite(exp)) return false
  return exp <= nowMs
}

/**
 * Deterministic scope & lifecycle isolation filter.
 * - Legacy records missing `scope` are treated as `'owner'` (fail-closed, never leaked).
 * - Owner private chat sees all scopes (matching persona if specified).
 * - Non-owner friend private or group chat sees only `'public'` or entries whose `sourceConvo` matches exactly.
 */
export function filterMemoriesByAccess(records, ctx = {}) {
  const list = Array.isArray(records) ? records : []
  const nowMs = Number.isFinite(Number(ctx.nowMs)) ? Number(ctx.nowMs) : Date.now()
  const convo = ctx.convo || { key: '', type: 'group', id: 0 }
  const ownerId = Number(ctx.ownerId ?? 0)
  const isOwnerPrivate = convo.type === 'private' && ownerId > 0 && Number(convo.id) === ownerId
  const convoKey = String(convo.key ?? '').trim()
  const allowedLayers = Array.isArray(ctx.layers) && ctx.layers.length > 0 ? new Set(ctx.layers) : null

  return list.filter((raw) => {
    if (!raw || raw.deleted) return false
    if (!ctx.includeExpired && isMemoryExpired(raw, nowMs)) return false
    if (!ctx.includeDeprecated && raw.validationStatus === 'deprecated') return false
    if (allowedLayers && !allowedLayers.has(LAYER_SET.has(raw.layer) ? raw.layer : 'semantic')) return false
    if (ctx.persona && raw.persona && raw.persona !== ctx.persona) return false

    const scope = SCOPE_SET.has(raw.scope) ? raw.scope : 'owner'
    if (isOwnerPrivate) return true
    if (scope === 'public') return true
    if (scope === 'owner') return false
    // friend / group scope must match exact conversation key
    return Boolean(convoKey && raw.sourceConvo && raw.sourceConvo === convoKey)
  })
}

function normalizeConflictKey(text) {
  return String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Detect potential conflicts between a candidate memory and existing records
 * sharing the same `scope`, `layer`, and normalized `description` with differing `body`.
 */
export function detectMemoryConflicts(existingRecords, candidate) {
  const list = Array.isArray(existingRecords) ? existingRecords : []
  const key = normalizeConflictKey(candidate?.description)
  if (!key) return []
  const cScope = SCOPE_SET.has(candidate?.scope) ? candidate.scope : 'owner'
  const cLayer = LAYER_SET.has(candidate?.layer) ? candidate.layer : 'semantic'
  const cBody = normalizeConflictKey(candidate?.body)

  const conflicts = []
  for (const item of list) {
    if (!item || item.deleted || item.id === candidate?.id) continue
    if (item.validationStatus === 'deprecated') continue
    const scope = SCOPE_SET.has(item.scope) ? item.scope : 'owner'
    const layer = LAYER_SET.has(item.layer) ? item.layer : 'semantic'
    if (scope !== cScope || layer !== cLayer) continue
    if (normalizeConflictKey(item.description) !== key) continue
    if (normalizeConflictKey(item.body) !== cBody) {
      conflicts.push(item.id)
    }
  }
  return conflicts
}

/**
 * Record one execution outcome against a procedural memory skill.
 * On failure, NEVER keeps or promotes status to `verified` (demotes to `disputed`).
 */
export function recordSkillOutcome(record, outcome = {}) {
  if (!record || record.layer !== 'procedural') {
    throw new TypeError('recordSkillOutcome: record must have layer "procedural"')
  }
  const nowIso = toIsoOrNull(outcome.now) || new Date().toISOString()
  const stats = normalizeProceduralStats(record.procedural)
  const condition = typeof outcome.condition === 'string' ? outcome.condition.trim() : ''
  if (condition && !stats.conditions.includes(condition)) {
    stats.conditions.push(condition)
  }

  let validationStatus = STATUS_SET.has(record.validationStatus) ? record.validationStatus : 'unverified'
  let confidence = clamp01(record.confidence, 0.5)

  if (outcome.success === true) {
    stats.successCount += 1
    stats.lastOutcome = 'success'
    confidence = clamp01(Math.max(confidence, 0.55), 0.55)
  }
  else {
    stats.failureCount += 1
    stats.lastOutcome = 'failure'
    stats.failureCases.push({
      ts: nowIso,
      summary: String(outcome.failureCase || 'execution_failed').trim(),
      ...(condition ? { condition } : {}),
      resolved: false,
    })
    if (stats.failureCases.length > DEFAULT_MAX_FAILURE_CASES) {
      stats.failureCases.splice(0, stats.failureCases.length - DEFAULT_MAX_FAILURE_CASES)
    }
    // Critical invariant: failure cannot stay verified or silently pass as reliable.
    validationStatus = validationStatus === 'verified' ? 'disputed' : validationStatus === 'deprecated' ? 'deprecated' : 'unverified'
    confidence = clamp01(confidence - 0.15, 0.3)
  }

  const total = stats.successCount + stats.failureCount
  stats.successRate = total > 0 ? Number((stats.successCount / total).toFixed(4)) : 0

  return {
    ...record,
    validationStatus,
    confidence: Number(confidence.toFixed(4)),
    updatedAt: nowIso,
    procedural: stats,
  }
}

/**
 * Deterministic promotion gate for procedural memories.
 * Prevents failed or under-tested skills from becoming `verified`.
 */
export function canPromoteProceduralMemory(record, policy = {}) {
  const reasons = []
  if (!record || record.layer !== 'procedural') {
    return { allowed: false, reasons: ['not_procedural_layer'] }
  }
  if (record.validationStatus === 'deprecated') {
    return { allowed: false, reasons: ['memory_deprecated'] }
  }
  const minTrials = Number.isFinite(Number(policy.minTrials)) && Number(policy.minTrials) > 0
    ? Math.floor(Number(policy.minTrials))
    : 3
  const minSuccessRate = Number.isFinite(Number(policy.minSuccessRate))
    ? clamp01(policy.minSuccessRate, 0.8)
    : 0.8
  const allowKnownFailureBoundary = Boolean(policy.allowKnownFailureBoundary)

  const stats = normalizeProceduralStats(record.procedural)
  const total = stats.successCount + stats.failureCount

  if (total < minTrials) reasons.push('insufficient_trials')
  if (stats.successRate < minSuccessRate) reasons.push('success_rate_below_threshold')
  if (stats.lastOutcome !== 'success') reasons.push('last_outcome_not_success')
  if (!allowKnownFailureBoundary && stats.failureCases.some(c => !c.resolved)) {
    reasons.push('unresolved_failure_cases')
  }
  if (Array.isArray(record.conflictsWith) && record.conflictsWith.length > 0) {
    reasons.push('unresolved_conflicts')
  }

  return reasons.length === 0 ? { allowed: true, reasons: [] } : { allowed: false, reasons }
}

/**
 * Promote a procedural memory to `verified` only if it passes `canPromoteProceduralMemory`.
 */
export function promoteProceduralMemory(record, policy = {}) {
  const check = canPromoteProceduralMemory(record, policy)
  if (!check.allowed) {
    return { ok: false, reasons: check.reasons, record }
  }
  const nowIso = toIsoOrNull(policy.now) || new Date().toISOString()
  const stats = normalizeProceduralStats(record.procedural)
  stats.lastVerifiedAt = nowIso
  return {
    ok: true,
    reasons: [],
    record: {
      ...record,
      validationStatus: 'verified',
      confidence: Number(Math.max(clamp01(record.confidence, 0.6), Math.min(0.95, stats.successRate)).toFixed(4)),
      updatedAt: nowIso,
      procedural: stats,
    },
  }
}
