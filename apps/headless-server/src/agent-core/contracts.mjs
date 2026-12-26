/**
 * Stage B Step 1 — Shadow Agent Core Contracts (pure JS, zero side effects, zero runtime wiring).
 *
 * Aligns desktop QQ (companion) and Headless (18810) onto one deterministic contract layer
 * without altering any live message, tool, or delivery path.
 */
import { resolveSpeakerRole, sanitizeNickname } from './protocol.mjs'

export const CHANNEL_KINDS = Object.freeze(['qq', 'studio', 'workspace', 'voice', 'cli'])
export const SPEAKER_ROLES = Object.freeze(['self', 'owner', 'member', 'system'])
export const TURN_PRIVILEGE_ROLES = Object.freeze(['owner', 'member'])
export const TOOL_MODES = Object.freeze(['none', 'auto', 'force'])
export const RISK_LEVELS = Object.freeze(['read', 'write', 'danger'])
export const AUTH_REASONS = Object.freeze([
  'not_owner',
  'owner-private-tool',
  'group_member_restricted',
  'cross_chat_scope',
  'quiet',
  'allowWrite_false',
])
export const RESPONSE_SEGMENT_KINDS = Object.freeze(['text', 'voice', 'image', 'sticker', 'react'])
export const MEMORY_SCOPES = Object.freeze(['owner', 'friend', 'group', 'public'])

const CHANNEL_SET = new Set(CHANNEL_KINDS)
const SPEAKER_SET = new Set(SPEAKER_ROLES)
const TOOL_MODE_SET = new Set(TOOL_MODES)
const AUTH_REASON_SET = new Set(AUTH_REASONS)
const SEGMENT_KIND_SET = new Set(RESPONSE_SEGMENT_KINDS)

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Normalize one incoming or historical message into the canonical `NormalizedMessage` shape.
 * Identity classification strictly delegates to `resolveSpeakerRole` (never nickname prefix).
 */
export function normalizeMessage(input, ids = { selfId: 0, ownerId: 0 }) {
  if (!isPlainObject(input)) {
    throw new TypeError('normalizeMessage: input must be an object')
  }
  const sessionId = String(input.sessionId ?? '').trim()
  if (!sessionId) {
    throw new TypeError('normalizeMessage: sessionId is required')
  }
  const channel = String(input.channel ?? '').trim()
  if (!CHANNEL_SET.has(channel)) {
    throw new TypeError(`normalizeMessage: invalid channel "${channel}"`)
  }
  const rawIdentity = isPlainObject(input.identity) ? input.identity : {}
  const userIdNum = rawIdentity.userId !== undefined && Number.isFinite(Number(rawIdentity.userId))
    ? Number(rawIdentity.userId)
    : undefined
  const selfId = Number(ids?.selfId ?? 0)
  const ownerId = Number(ids?.ownerId ?? 0)
  const speakerKind = resolveSpeakerRole({
    speakerKind: SPEAKER_SET.has(input.speakerKind) ? input.speakerKind : undefined,
    speaker: typeof rawIdentity.displayName === 'string' ? rawIdentity.displayName : undefined,
    userId: userIdNum ?? 0,
    selfId,
    ownerId,
  })
  const cleanName = rawIdentity.displayName !== undefined
    ? sanitizeNickname(rawIdentity.displayName)
    : undefined
  const triggersRaw = isPlainObject(input.triggers) ? input.triggers : {}
  const media = Array.isArray(input.media)
    ? input.media.filter(m => isPlainObject(m) && (m.kind === 'image' || m.kind === 'voice' || m.kind === 'video' || m.kind === 'sticker'))
        .map(m => ({
          kind: m.kind,
          ...(typeof m.url === 'string' ? { url: m.url } : {}),
          ...(typeof m.localPath === 'string' ? { localPath: m.localPath } : {}),
        }))
    : []
  const out = {
    sessionId,
    channel,
    speakerKind,
    identity: {
      ...(userIdNum !== undefined ? { userId: userIdNum } : {}),
      ...(typeof rawIdentity.accountId === 'string' && rawIdentity.accountId ? { accountId: rawIdentity.accountId } : {}),
      ...(cleanName ? { displayName: cleanName } : {}),
    },
    text: String(input.text ?? ''),
    media,
    triggers: {
      ...(triggersRaw.atBot !== undefined ? { atBot: Boolean(triggersRaw.atBot) } : {}),
      ...(triggersRaw.nameHit !== undefined ? { nameHit: Boolean(triggersRaw.nameHit) } : {}),
      ...(triggersRaw.reply !== undefined ? { reply: Boolean(triggersRaw.reply) } : {}),
    },
    receivedAt: Number.isFinite(Number(input.receivedAt)) ? Number(input.receivedAt) : 0,
  }
  if (isPlainObject(input.quote) && Number.isFinite(Number(input.quote.messageId))) {
    out.quote = {
      messageId: Number(input.quote.messageId),
      ...(input.quote.self !== undefined ? { self: Boolean(input.quote.self) } : {}),
      ...(typeof input.quote.text === 'string' ? { text: input.quote.text } : {}),
    }
  }
  if (typeof input.sourceId === 'string' && input.sourceId) {
    out.sourceId = input.sourceId
  }
  return out
}

/** Deterministic validation of an `AgentDecision` produced by Planning. */
export function validateAgentDecision(decision) {
  if (!isPlainObject(decision)) {
    return { ok: false, error: 'decision_must_be_object' }
  }
  if (!isPlainObject(decision.model) || typeof decision.model.active !== 'string' || !decision.model.active.trim()) {
    return { ok: false, error: 'missing_active_model' }
  }
  if (!Array.isArray(decision.model.candidates)) {
    return { ok: false, error: 'invalid_model_candidates' }
  }
  if (!TOOL_MODE_SET.has(decision.toolMode)) {
    return { ok: false, error: 'invalid_tool_mode' }
  }
  if (!Array.isArray(decision.tools) || decision.tools.some(t => typeof t !== 'string' || !t)) {
    return { ok: false, error: 'invalid_tools_list' }
  }
  if (typeof decision.maxSteps !== 'number' || !Number.isInteger(decision.maxSteps) || decision.maxSteps < 0) {
    return { ok: false, error: 'invalid_max_steps' }
  }
  if (decision.toolMode === 'none' && (decision.tools.length > 0 || decision.maxSteps !== 0)) {
    return { ok: false, error: 'no_tool_mode_must_have_empty_tools_and_zero_steps' }
  }
  return { ok: true }
}

/** Canonical decision helper for no-tool reply workflows (e.g., Headless QQ `maybeAutoReply`). */
export function createNoToolWorkflowDecision(activeModel, candidates = []) {
  const active = String(activeModel ?? '').trim()
  if (!active) {
    throw new TypeError('createNoToolWorkflowDecision: activeModel is required')
  }
  const list = Array.isArray(candidates) && candidates.length
    ? candidates.map(c => String(c ?? '').trim()).filter(Boolean)
    : [active]
  return {
    model: { active, candidates: list },
    toolMode: 'none',
    tools: [],
    maxSteps: 0,
  }
}

export function buildAuthorizationDenial(reason, error) {
  if (!AUTH_REASON_SET.has(reason)) {
    throw new TypeError(`buildAuthorizationDenial: invalid reason "${String(reason)}"`)
  }
  return {
    allowed: false,
    reason,
    ...(typeof error === 'string' && error ? { error } : {}),
  }
}

export function validateAuthorizationResult(result) {
  if (!isPlainObject(result) || typeof result.allowed !== 'boolean') {
    return { ok: false, error: 'invalid_authorization_result' }
  }
  if (!result.allowed && result.reason !== undefined && !AUTH_REASON_SET.has(result.reason)) {
    return { ok: false, error: 'invalid_authorization_reason' }
  }
  return { ok: true }
}

export function buildResponseSegment(input) {
  if (!isPlainObject(input) || !SEGMENT_KIND_SET.has(input.kind)) {
    throw new TypeError('buildResponseSegment: invalid segment kind')
  }
  const seg = { kind: input.kind }
  if (typeof input.text === 'string') seg.text = input.text
  if (typeof input.localPath === 'string') seg.localPath = input.localPath
  if (input.replyToMessageId !== undefined && Number.isFinite(Number(input.replyToMessageId))) {
    seg.replyToMessageId = Number(input.replyToMessageId)
  }
  if (input.atUserId !== undefined && Number.isFinite(Number(input.atUserId))) {
    seg.atUserId = Number(input.atUserId)
  }
  if (input.delayMs !== undefined && Number.isFinite(Number(input.delayMs)) && Number(input.delayMs) >= 0) {
    seg.delayMs = Number(input.delayMs)
  }
  return seg
}
