/**
 * Stage C-3 (P1-4) — Unified L0–L4 tool governance registry, deterministic policy check,
 * timeout/cancellation wrapper, and redacted audit event builder (pure JS, zero IO).
 */
import { createHash, randomUUID } from 'node:crypto'
import { buildAuthorizationDenial } from './contracts.mjs'
import { authorizeAgentToolCall, isOwnerPrivateToolName } from './policy.mjs'

export const POLICY_VERSION = '2026-12-25.r2'
export const RISK_TIERS = Object.freeze(['L0', 'L1', 'L2', 'L3', 'L4'])
export const AUDIT_LEVELS = Object.freeze(['none', 'basic', 'full', 'strict'])
export const EXECUTION_SEMANTICS = Object.freeze(['idempotent_read', 'idempotent_write', 'non_idempotent'])
export const RETRY_POLICIES = Object.freeze(['bounded_auto_retry', 'verify_before_retry', 'no_auto_retry'])

const RISK_TIER_SET = new Set(RISK_TIERS)
const AUDIT_LEVEL_SET = new Set(AUDIT_LEVELS)

const TIER_DEFAULTS = Object.freeze({
  L0: Object.freeze({
    riskTier: 'L0',
    legacyRisk: 'read',
    hasSideEffect: false,
    retryable: true,
    idempotent: true,
    timeoutMs: 10_000,
    cancellable: true,
    auditLevel: 'basic',
    requiresOwnerConfirm: false,
  }),
  L1: Object.freeze({
    riskTier: 'L1',
    legacyRisk: 'read',
    hasSideEffect: false,
    retryable: true,
    idempotent: true,
    timeoutMs: 10_000,
    cancellable: true,
    auditLevel: 'full',
    requiresOwnerConfirm: false,
  }),
  L2: Object.freeze({
    riskTier: 'L2',
    legacyRisk: 'write',
    hasSideEffect: true,
    retryable: false,
    idempotent: false,
    timeoutMs: 15_000,
    cancellable: true,
    auditLevel: 'full',
    requiresOwnerConfirm: false,
  }),
  L3: Object.freeze({
    riskTier: 'L3',
    legacyRisk: 'write',
    hasSideEffect: true,
    retryable: false,
    idempotent: false,
    timeoutMs: 30_000,
    cancellable: true,
    auditLevel: 'strict',
    requiresOwnerConfirm: false,
  }),
  L4: Object.freeze({
    riskTier: 'L4',
    legacyRisk: 'danger',
    hasSideEffect: true,
    retryable: false,
    idempotent: false,
    timeoutMs: 30_000,
    cancellable: true,
    auditLevel: 'strict',
    requiresOwnerConfirm: true,
  }),
})

const L0_EXACT = new Set([
  'tool_index',
  'time_now',
  'weather_get',
  'system_status',
  'ping',
  'health_check',
  'helper_now',
  'helper_daily',
  'helper_weather',
  'helper_note_list',
  'airi_runtime_status',
  'web_search',
  'web_fetch',
  'daily_status',
  'bgi_doctor',
])

const L1_EXACT = new Set([
  'engineer_pending',
  'tasks_list',
  'qq_read_engineer',
  'qq_list_groups',
  'qq_get_unread',
  'reminder_list',
  'memory_search',
  'memory_list',
  'memory_recall',
  'schedule_list',
  'comm_agents',
  'comm_read',
  'fs_read',
  'qq_status',
  'qq_read',
  'qq_list_events',
  'conductor_list',
  'conductor_read',
  'screen_capture',
  'camera_look',
])

const L2_EXACT = new Set([
  'memory_save',
  'qq_save_memory',
  'qq_mark_read',
  'reminder_add',
  'reminder_cancel',
  'task_create',
  'task_update',
  'qq_report_to_engineer',
  'qq_note_event',
  'ask_owner',
  'schedule_create',
  'helper_note_add',
  'daily_mark_report',
  'live2d_perform',
  'conductor_abort',
  'browser_open',
  'bgi_prepare',
])

const L3_EXACT = new Set([
  'desktop_notify',
  'qq_allow_group',
  'qq_manage_blacklist',
  'xiaoai_speak_custom',
  'airi_install_live2d_core',
  'airi_install_opencode_engine',
  'comm_send',
  'qq_send',
  'conductor_dispatch',
  'conductor_send',
  'bgi_run',
  'bgi_watch',
  'fs_write',
])

const L4_EXACT = new Set([
  'shell_exec',
  'run_command',
  'exec_command',
  'fs_delete',
  'file_delete',
  'schedule_delete',
  'memory_wipe',
  'db_drop',
  'system_shutdown',
])

const L4_PATTERNS = [
  /(?:^|_)(?:exec|shell|powershell|bash|cmd|delete|rm|unlink|wipe|purge|drop|format|kill_process)(?:$|_)/i,
]

const L3_PREFIXES = ['smarthome_', 'okm_', 'cwagent_', 'farm_', 'game_', 'xiaoai_', 'qq_send_']

function defaultSemanticsForTier(tier) {
  if (tier === 'L0' || tier === 'L1') {
    return { executionSemantics: 'idempotent_read', supportsCancellation: true, supportsReconciliation: false, retryPolicy: 'bounded_auto_retry' }
  }
  if (tier === 'L2') {
    return { executionSemantics: 'non_idempotent', supportsCancellation: true, supportsReconciliation: true, retryPolicy: 'verify_before_retry' }
  }
  if (tier === 'L3') {
    return { executionSemantics: 'non_idempotent', supportsCancellation: false, supportsReconciliation: true, retryPolicy: 'verify_before_retry' }
  }
  return { executionSemantics: 'non_idempotent', supportsCancellation: false, supportsReconciliation: false, retryPolicy: 'no_auto_retry' }
}

function tierToDescriptor(toolName, tier, overrides = {}) {
  const base = TIER_DEFAULTS[tier] || TIER_DEFAULTS.L3
  const sem = defaultSemanticsForTier(base.riskTier)
  const out = {
    name: toolName,
    riskTier: base.riskTier,
    legacyRisk: overrides.legacyRisk ?? base.legacyRisk,
    hasSideEffect: overrides.hasSideEffect ?? base.hasSideEffect,
    retryable: overrides.retryable ?? base.retryable,
    idempotent: overrides.idempotent ?? base.idempotent,
    executionSemantics: overrides.executionSemantics ?? sem.executionSemantics,
    supportsCancellation: overrides.supportsCancellation ?? sem.supportsCancellation,
    supportsReconciliation: overrides.supportsReconciliation ?? sem.supportsReconciliation,
    retryPolicy: overrides.retryPolicy ?? sem.retryPolicy,
    timeoutMs: Number.isFinite(Number(overrides.timeoutMs)) && Number(overrides.timeoutMs) > 0
      ? Math.floor(Number(overrides.timeoutMs))
      : base.timeoutMs,
    cancellable: overrides.cancellable ?? base.cancellable,
    auditLevel: AUDIT_LEVEL_SET.has(overrides.auditLevel) ? overrides.auditLevel : base.auditLevel,
    requiresOwnerConfirm: overrides.requiresOwnerConfirm ?? base.requiresOwnerConfirm,
    unknown: Boolean(overrides.unknown),
    ...(overrides.schema ? { schema: overrides.schema } : {}),
    ...(typeof overrides.description === 'string' && overrides.description ? { description: overrides.description } : {}),
  }
  return Object.freeze(out)
}

/**
 * Validate and create a governance descriptor for registration in a custom registry.
 */
export function createToolGovernanceDescriptor(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('createToolGovernanceDescriptor: input must be an object')
  }
  const name = String(input.name ?? '').trim()
  if (!name) {
    throw new TypeError('createToolGovernanceDescriptor: name is required')
  }
  if (!RISK_TIER_SET.has(input.riskTier)) {
    throw new TypeError(`createToolGovernanceDescriptor: invalid riskTier "${String(input.riskTier)}"`)
  }
  if (input.timeoutMs !== undefined && (!Number.isFinite(Number(input.timeoutMs)) || Number(input.timeoutMs) <= 0)) {
    throw new TypeError('createToolGovernanceDescriptor: timeoutMs must be a positive number')
  }
  if (input.auditLevel !== undefined && !AUDIT_LEVEL_SET.has(input.auditLevel)) {
    throw new TypeError(`createToolGovernanceDescriptor: invalid auditLevel "${String(input.auditLevel)}"`)
  }
  return tierToDescriptor(name, input.riskTier, { ...input, unknown: false })
}

/**
 * Create a mutable Map-backed custom governance registry with validated entries.
 */
export function createGovernanceRegistry(entries = []) {
  const map = new Map()
  for (const entry of entries) {
    const desc = createToolGovernanceDescriptor(entry)
    map.set(desc.name, desc)
  }
  return map
}

/**
 * Resolve governance metadata for any tool name.
 * Unknown tools fail safe to `L3` (side-effect, non-retryable, strict audit, requiresOwnerConfirm).
 */
export function getToolGovernance(toolName, customRegistry) {
  const name = String(toolName ?? '').trim()
  if (!name) {
    return tierToDescriptor('', 'L4', { unknown: true, requiresOwnerConfirm: true })
  }
  if (customRegistry instanceof Map && customRegistry.has(name)) {
    return customRegistry.get(name)
  }
  if (L4_EXACT.has(name) || L4_PATTERNS.some(re => re.test(name))) {
    return tierToDescriptor(name, 'L4')
  }
  if (L3_EXACT.has(name) || L3_PREFIXES.some(prefix => name.startsWith(prefix))) {
    return tierToDescriptor(name, 'L3', {
      requiresOwnerConfirm: name.startsWith('smarthome_') || name.startsWith('okm_') || name.startsWith('cwagent_')
        ? false
        : name === 'qq_manage_blacklist' || name === 'qq_allow_group',
    })
  }
  if (L2_EXACT.has(name)) {
    return tierToDescriptor(name, 'L2')
  }
  if (L1_EXACT.has(name) || isOwnerPrivateToolName(name)) {
    return tierToDescriptor(name, 'L1')
  }
  if (L0_EXACT.has(name) || /(?:_get|_list|_status|_info|_search|_query)$/.test(name)) {
    return tierToDescriptor(name, 'L0')
  }
  // Fail-safe default for unclassified tools: never assume L0 read-only.
  return tierToDescriptor(name, 'L3', {
    unknown: true,
    requiresOwnerConfirm: true,
  })
}

/**
 * Build a fail-closed verified access context (Round 2 / F-R2-02).
 * Never substitutes a default numeric ownerId like `1` when owner configuration is absent.
 */
export function buildAccessContext({
  verifiedActorId = null,
  configuredOwnerId = null,
  actorVerified = false,
  channel = 'unknown',
  conversationType = 'group',
} = {}) {
  const actorId = verifiedActorId == null || String(verifiedActorId).trim() === '' || String(verifiedActorId).trim() === '0'
    ? null
    : String(verifiedActorId).trim()
  const ownerId = configuredOwnerId == null || String(configuredOwnerId).trim() === '' || String(configuredOwnerId).trim() === '0'
    ? null
    : String(configuredOwnerId).trim()
  const verified = actorVerified === true
  const isOwner = verified && actorId !== null && ownerId !== null && actorId === ownerId
  return Object.freeze({
    actorId,
    ownerId,
    actorVerified: verified,
    channel: String(channel || 'unknown'),
    conversationType: String(conversationType || 'group'),
    isOwner,
  })
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`
}

export function canonicalArgsDigest(args) {
  return createHash('sha256').update(stableJson(args ?? {})).digest('hex')
}

/**
 * Issue a single-use, expiring confirmation token bound to exact actor/session/tool/args/task/policy (F-R2-03).
 */
export function issueOwnerConfirmationToken({
  actorId,
  sessionId,
  tool,
  args = {},
  taskId = '',
  ttlMs = 300_000,
  policyVersion = POLICY_VERSION,
  now = Date.now(),
}) {
  if (!actorId || !sessionId || !tool) {
    throw new TypeError('issueOwnerConfirmationToken: actorId, sessionId, and tool are required')
  }
  const safeTtl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Math.floor(Number(ttlMs)) : 300_000
  return Object.freeze({
    actorId: String(actorId),
    sessionId: String(sessionId),
    tool: String(tool),
    argsDigest: canonicalArgsDigest(args),
    taskId: String(taskId || ''),
    expiresAt: now + safeTtl,
    nonce: randomUUID(),
    policyVersion: String(policyVersion),
  })
}

/**
 * Validate and consume a bound owner confirmation token (single-use against `usedNonces`).
 */
export function consumeOwnerConfirmationToken(token, expected = {}, usedNonces = new Set(), now = Date.now()) {
  if (!token || typeof token !== 'object') {
    return { ok: false, reasonCode: 'CONFIRM_TOKEN_MISSING' }
  }
  if (!token.nonce || typeof token.nonce !== 'string') {
    return { ok: false, reasonCode: 'CONFIRM_TOKEN_INVALID' }
  }
  if (usedNonces instanceof Set && usedNonces.has(token.nonce)) {
    return { ok: false, reasonCode: 'CONFIRM_TOKEN_REUSED' }
  }
  if (!Number.isFinite(Number(token.expiresAt)) || Number(token.expiresAt) <= now) {
    return { ok: false, reasonCode: 'CONFIRM_TOKEN_EXPIRED' }
  }
  if (token.policyVersion !== (expected.policyVersion || POLICY_VERSION)) {
    return { ok: false, reasonCode: 'CONFIRM_POLICY_MISMATCH' }
  }
  if (String(token.actorId) !== String(expected.actorId ?? '')) {
    return { ok: false, reasonCode: 'CONFIRM_ACTOR_MISMATCH' }
  }
  if (String(token.sessionId) !== String(expected.sessionId ?? '')) {
    return { ok: false, reasonCode: 'CONFIRM_SESSION_MISMATCH' }
  }
  if (String(token.tool) !== String(expected.tool ?? '')) {
    return { ok: false, reasonCode: 'CONFIRM_TOOL_MISMATCH' }
  }
  if (expected.taskId !== undefined && String(token.taskId) !== String(expected.taskId ?? '')) {
    return { ok: false, reasonCode: 'CONFIRM_TASK_MISMATCH' }
  }
  if (token.argsDigest !== canonicalArgsDigest(expected.args ?? {})) {
    return { ok: false, reasonCode: 'CONFIRM_ARGS_MISMATCH' }
  }
  if (usedNonces instanceof Set) usedNonces.add(token.nonce)
  return { ok: true, reasonCode: 'CONFIRM_TOKEN_OK' }
}

/**
 * Audit governance coverage across an explicit list of callable tool names (F-R2-01).
 */
export function auditGovernanceCoverage(toolNames = [], customRegistry) {
  const seen = new Map()
  const duplicates = []
  const unknownTools = []
  const byTier = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0 }
  for (const rawName of toolNames) {
    const name = String(rawName ?? '').trim()
    if (!name) continue
    if (seen.has(name)) {
      duplicates.push(name)
      continue
    }
    const desc = getToolGovernance(name, customRegistry)
    seen.set(name, desc.riskTier)
    byTier[desc.riskTier] = (byTier[desc.riskTier] || 0) + 1
    if (desc.unknown) unknownTools.push(name)
  }
  return {
    total: seen.size,
    covered: seen.size - unknownTools.length,
    unknownTools,
    duplicates,
    byTier,
    knownRegistryCounts: {
      L0_EXACT: L0_EXACT.size,
      L1_EXACT: L1_EXACT.size,
      L2_EXACT: L2_EXACT.size,
      L3_EXACT: L3_EXACT.size,
      L4_EXACT: L4_EXACT.size,
      sum: L0_EXACT.size + L1_EXACT.size + L2_EXACT.size + L3_EXACT.size + L4_EXACT.size,
    },
  }
}

function hashConvoKey(key) {
  const raw = String(key ?? '')
  if (!raw) return 'anon'
  return createHash('sha256').update(raw).digest('hex').slice(0, 12)
}

function isPathAllowed(targetPath, allowedPrefixes) {
  const normalizedTarget = String(targetPath ?? '').replace(/\\/g, '/').toLowerCase()
  if (!normalizedTarget || normalizedTarget.includes('..')) return false
  return allowedPrefixes.some((prefix) => {
    const normPrefix = String(prefix ?? '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
    return normPrefix && (normalizedTarget === normPrefix || normalizedTarget.startsWith(`${normPrefix}/`))
  })
}

/**
 * Deterministic code-level authorization combining `authorizeAgentToolCall` with L0–L4
 * governance rules, fail-closed `accessContext`, bound confirmation tokens, and scope guards.
 */
export function evaluateToolGovernance(toolName, ctx = {}, customRegistry) {
  const descriptor = getToolGovernance(toolName, customRegistry)
  const ac = ctx.accessContext || null
  const convo = ctx.convo || { key: '', type: ac?.conversationType === 'private' ? 'private' : 'group', id: 0 }
  const ownerId = ac ? (ac.ownerId ? Number(ac.ownerId) : 0) : Number(ctx.ownerId ?? 0)
  const turnRole = ac ? (ac.isOwner ? 'owner' : 'member') : (ctx.turnRole === 'owner' ? 'owner' : 'member')
  const isOwnerPrivate = ac
    ? (ac.isOwner && ac.conversationType === 'private')
    : (convo.type === 'private' && ownerId > 0 && Number(convo.id) === ownerId)
  const allowLocalStudioNonL4 = Boolean(ac && ac.channel === 'studio' && ac.actorVerified && descriptor.riskTier !== 'L4' && !descriptor.requiresOwnerConfirm)

  // Fail-closed accessContext checks (F-R2-02)
  if (ac) {
    if (!ac.actorVerified && descriptor.riskTier !== 'L0') {
      return {
        ...buildAuthorizationDenial('not_owner', `未验证身份拒绝执行 ${descriptor.name}（${descriptor.riskTier}）`),
        reasonCode: 'ACTOR_UNVERIFIED',
        descriptor,
      }
    }
    if (!ac.ownerId && !allowLocalStudioNonL4 && descriptor.riskTier !== 'L0') {
      return {
        ...buildAuthorizationDenial('not_owner', `主人身份未配置，默认拒绝 ${descriptor.name}（${descriptor.riskTier}）`),
        reasonCode: 'OWNER_NOT_CONFIGURED',
        descriptor,
      }
    }
  }

  // 1. Existing Stage A / Stage B policy rules first (never expands privileges).
  if (!allowLocalStudioNonL4) {
    const baseAuth = authorizeAgentToolCall({
      tool: descriptor.name,
      convo,
      ownerId,
      turnRole,
      risk: descriptor.legacyRisk,
      allowWrite: ctx.allowWrite,
    })
    if (!baseAuth.allowed) {
      return { ...baseAuth, reasonCode: 'POLICY_DENIED', descriptor }
    }
  }

  // 2. Write / side-effect kill switch.
  if (ctx.allowWrite === false && descriptor.hasSideEffect) {
    return {
      ...buildAuthorizationDenial('allowWrite_false', `工具 ${descriptor.name}（${descriptor.riskTier}）具有副作用，当前策略禁止写入`),
      reasonCode: 'WRITE_DISABLED',
      descriptor,
    }
  }

  // 3. L4 high-risk operations: strictly owner private + bound confirmation token (or legacy bool when allowed).
  if (descriptor.riskTier === 'L4') {
    if (!isOwnerPrivate) {
      return {
        ...buildAuthorizationDenial('not_owner', `高风险工具 ${descriptor.name}（L4）仅限已验证主人私聊执行`),
        reasonCode: 'L4_OWNER_PRIVATE_REQUIRED',
        descriptor,
      }
    }
    if (ctx.confirmationToken !== undefined || ctx.requireBoundConfirmation === true) {
      const check = consumeOwnerConfirmationToken(
        ctx.confirmationToken,
        {
          actorId: ac?.actorId ?? String(convo.id || ''),
          sessionId: convo.key,
          tool: descriptor.name,
          args: ctx.args ?? {},
          taskId: ctx.taskId ?? '',
        },
        ctx.usedNonces,
      )
      if (!check.ok) {
        return {
          ...buildAuthorizationDenial('allowWrite_false', `高风险工具 ${descriptor.name}（L4）确认凭证校验失败（${check.reasonCode}）`),
          reasonCode: check.reasonCode,
          descriptor,
        }
      }
    }
    else if (ctx.ownerConfirmed !== true) {
      return {
        ...buildAuthorizationDenial('allowWrite_false', `高风险工具 ${descriptor.name}（L4）必须经过主人明确确认`),
        reasonCode: 'OWNER_CONFIRM_REQUIRED',
        descriptor,
      }
    }
  }

  // 4. L3 / unknown tools marked `requiresOwnerConfirm`.
  if (descriptor.riskTier === 'L3' && descriptor.requiresOwnerConfirm && ctx.ownerConfirmed !== true) {
    if (!isOwnerPrivate) {
      return {
        ...buildAuthorizationDenial('not_owner', `外部副作用工具 ${descriptor.name}（L3）仅限主人私聊且确认后执行`),
        reasonCode: 'L3_OWNER_PRIVATE_REQUIRED',
        descriptor,
      }
    }
    return {
      ...buildAuthorizationDenial('allowWrite_false', `工具 ${descriptor.name}（L3）需要主人明确确认`),
      reasonCode: 'OWNER_CONFIRM_REQUIRED',
      descriptor,
    }
  }

  // 5. Optional deterministic scope restrictions (path / device / command).
  if (Array.isArray(ctx.allowedPathPrefixes) && ctx.targetPath !== undefined) {
    if (!isPathAllowed(ctx.targetPath, ctx.allowedPathPrefixes)) {
      return {
        ...buildAuthorizationDenial('cross_chat_scope', `目标路径超出允许范围（${descriptor.name}）`),
        reasonCode: 'SCOPE_PATH_DENIED',
        descriptor,
      }
    }
  }
  if (Array.isArray(ctx.allowedDevices) && ctx.targetDevice !== undefined) {
    const dev = String(ctx.targetDevice ?? '').trim()
    if (!dev || !ctx.allowedDevices.includes(dev)) {
      return {
        ...buildAuthorizationDenial('cross_chat_scope', `目标设备未在允许白名单内（${descriptor.name}）`),
        reasonCode: 'SCOPE_DEVICE_DENIED',
        descriptor,
      }
    }
  }
  if (Array.isArray(ctx.allowedCommands) && ctx.targetCommand !== undefined) {
    const cmd = String(ctx.targetCommand ?? '').trim()
    if (!cmd || !ctx.allowedCommands.includes(cmd)) {
      return {
        ...buildAuthorizationDenial('cross_chat_scope', `目标命令未在允许白名单内（${descriptor.name}）`),
        reasonCode: 'SCOPE_COMMAND_DENIED',
        descriptor,
      }
    }
  }

  return { allowed: true, reasonCode: 'ALLOWED', descriptor }
}

/**
 * Build a redacted, structured audit record (never includes raw prompts, chat bodies, or tokens).
 */
export function buildAuditEvent(toolName, ctx = {}, outcome = {}) {
  const descriptor = outcome.descriptor || getToolGovernance(toolName, outcome.customRegistry)
  return {
    ts: Number.isFinite(Number(outcome.ts)) ? Number(outcome.ts) : Date.now(),
    traceId: typeof ctx.traceId === 'string' ? ctx.traceId : '',
    taskId: typeof ctx.taskId === 'string' ? ctx.taskId : '',
    toolCallId: typeof ctx.toolCallId === 'string' ? ctx.toolCallId : '',
    conversationHash: hashConvoKey(ctx.convo?.key),
    tool: descriptor.name,
    riskTier: descriptor.riskTier,
    auditLevel: descriptor.auditLevel,
    hasSideEffect: descriptor.hasSideEffect,
    allowed: Boolean(outcome.allowed),
    status: String(outcome.status || (outcome.allowed ? 'ok' : 'denied')),
    ...(outcome.reason ? { reason: String(outcome.reason) } : {}),
    durationMs: Number.isFinite(Number(outcome.durationMs)) ? Math.max(0, Math.round(Number(outcome.durationMs))) : 0,
  }
}

/**
 * Execute a tool handler under deterministic governance, timeout, AbortSignal cancellation,
 * and structured audit emission. Does not swallow errors or fabricate success.
 */
export async function executeWithGovernance(toolName, ctx, handler, options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const onAudit = typeof options.onAudit === 'function' ? options.onAudit : null
  const start = now()
  const decision = evaluateToolGovernance(toolName, ctx, options.registry)
  const { descriptor } = decision

  const emit = (payload) => {
    const evt = buildAuditEvent(toolName, ctx, {
      ...payload,
      descriptor,
      durationMs: now() - start,
      ts: now(),
    })
    if (onAudit) onAudit(evt)
    return evt
  }

  if (!decision.allowed) {
    const audit = emit({ allowed: false, status: 'denied', reason: decision.reason })
    return {
      ok: false,
      status: 'denied',
      reason: decision.reason,
      detail: decision.detail,
      descriptor,
      audit,
    }
  }

  const signal = options.signal
  if (signal?.aborted) {
    const audit = emit({ allowed: true, status: 'cancelled', reason: 'aborted_before_start' })
    return { ok: false, status: 'cancelled', reason: 'aborted_before_start', descriptor, audit }
  }

  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : descriptor.timeoutMs

  let timer
  let onAbort
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`tool_timeout:${descriptor.name}:${timeoutMs}ms`)
        err.code = 'TOOL_TIMEOUT'
        reject(err)
      }, timeoutMs)
    })
    const cancelPromise = signal
      ? new Promise((_, reject) => {
          onAbort = () => {
            const err = new Error(`tool_cancelled:${descriptor.name}`)
            err.code = 'TOOL_CANCELLED'
            reject(err)
          }
          signal.addEventListener('abort', onAbort, { once: true })
        })
      : null

    const raceList = [Promise.resolve().then(() => handler({ signal, descriptor })), timeoutPromise]
    if (cancelPromise) raceList.push(cancelPromise)
    const value = await Promise.race(raceList)
    // FIX-01-G: Distinguish execution success from explicit standard business failure (`{ ok: false }`).
    // Do NOT mutate arbitrary non-standard shapes; never claim `status: 'ok'` when a handler explicitly returned `ok: false`.
    if (value && typeof value === 'object' && !Array.isArray(value) && value.ok === false) {
      const rawReason = typeof value.error === 'string' && value.error.trim()
        ? value.error.trim()
        : typeof value.reason === 'string' && value.reason.trim()
          ? value.reason.trim()
          : 'business_failed'
      const safeReason = rawReason
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
        .replace(/\b(?:sk|pk|tok|key)[-_][A-Za-z0-9]{12,}\b/gi, '[REDACTED_KEY]')
        .slice(0, 160)
      const audit = emit({ allowed: true, status: 'business_failed', reason: safeReason })
      return { ok: false, status: 'business_failed', reason: safeReason, value, descriptor, audit }
    }
    const audit = emit({ allowed: true, status: 'ok' })
    return { ok: true, status: 'ok', value, descriptor, audit }
  }
  catch (err) {
    const code = err && typeof err === 'object' ? err.code : undefined
    const status = code === 'TOOL_TIMEOUT' ? 'timeout' : code === 'TOOL_CANCELLED' ? 'cancelled' : 'error'
    const reason = err instanceof Error ? err.message : String(err)
    const audit = emit({ allowed: true, status, reason })
    return { ok: false, status, reason, error: err, descriptor, audit }
  }
  finally {
    if (timer) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  }
}
