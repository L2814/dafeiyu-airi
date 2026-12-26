/**
 * Phase F Round 3 (3B / 3C) — Thin governance adapter for Companion QQ OneBot.
 *
 * Design rules:
 * - Reuses `agent-core/governance.mjs` and `agent-core/audit-logger.mjs` (zero duplicated policy logic).
 * - Uses an isolated audit file (`qq-agent-audit.jsonl`) so Companion never races Headless on file rotation.
 * - Does NOT enable L4 execution on QQ in Round 3.
 * - Safe rollback switch: when disabled, governed tools return `GOVERNANCE_UNAVAILABLE` (never bypass).
 * - Does NOT attach a fake `taskId` since `PersistentTaskStore` on QQ is deferred to Round 4.
 */
import { randomUUID } from 'node:crypto'
import { AuditLogger, hashScopedIdentifier, loadOrCreatePersistentHmacKey } from '../../../../headless-server/src/agent-core/audit-logger.mjs'
import {
  buildAccessContext,
  evaluateToolGovernance,
  executeWithGovernance,
  getToolGovernance,
  POLICY_VERSION,
} from '../../../../headless-server/src/agent-core/governance.mjs'

export type QqToolMigrationState = 'governed' | 'legacy_restricted' | 'shadow_only' | 'blocked'
export type QqGovernanceMode = 'disabled' | 'shadow' | 'owner_canary' | 'enforced'

export function normalizeQqGovernanceMode(raw: unknown, fallback: QqGovernanceMode = 'owner_canary'): QqGovernanceMode {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'disabled' || s === 'shadow' || s === 'owner_canary' || s === 'enforced') return s
  return fallback
}

/**
 * Deployment-time Canary Safety Gate (F-R4-G2-03).
 * Evaluated BEFORE governance/legacy branching so dangerous legacy tools and
 * unclassified tools cannot bypass restrictions in ANY mode (incl. `shadow` / `disabled`).
 */
export const CANARY_BLOCKED_LEGACY_TOOLS = Object.freeze([
  'smarthome_control',
  'okm_launch',
  'okm_run_project',
  'okm_stop',
  'cwagent_start',
  'cwagent_stop',
  'cwagent_watch',
  'farm_start',
  'farm_stop',
  'farm_goal_add',
  'farm_goal_update',
  'farm_close',
  'qq_allow_group',
  'qq_manage_blacklist',
  'desktop_notify',
  'ask_owner',
  'qq_draw_image',
] as const)

const CANARY_BLOCKED_SET = new Set<string>(CANARY_BLOCKED_LEGACY_TOOLS)

export const CANARY_ALLOWED_TOOLS = Object.freeze([
  // 6 governed pilot tools
  'web_search',
  'web_fetch',
  'tasks_list',
  'reminder_list',
  'qq_note_event',
  'qq_list_events',
  // Low-risk / conversational / read-only legacy tools
  'qq_tool_index',
  'qq_send_message',
  'qq_send_voice',
  'qq_react_emoji',
  'qq_stay_silent',
  'qq_search_history',
  'qq_recent_history',
  'qq_get_group_history',
  'qq_peek_group',
  'qq_get_unread',
  'qq_mark_read',
  'qq_list_groups',
  'qq_recall_memory',
  'qq_remember',
  'qq_cancel_event',
  'qq_save_result',
  'qq_read_engineer',
  'qq_report_to_engineer',
  'qq_wait_for_messages',
  'engineer_pending',
  'farm_status',
  'farm_goals',
  'farm_cache_stats',
  'reminder_add',
  'reminder_cancel',
  'qq_send_image',
  'qq_send_sticker',
  'qq_sticker_note',
  'qq_collect_sticker',
  'qq_recall_image',
  'smarthome_list_devices',
  'smarthome_inspect_device',
  'okm_status',
  'cwagent_status',
] as const)

const CANARY_ALLOWED_SET = new Set<string>(CANARY_ALLOWED_TOOLS)

export interface CanarySafetyGatePolicy {
  enabled: boolean
  allowDangerousLegacyTools?: boolean
  denyUnclassifiedTools?: boolean
}

export function evaluateCanarySafetyGate(
  toolName: string | undefined,
  policy: CanarySafetyGatePolicy,
): { allowed: true } | { allowed: false, reasonCode: string, error: string } {
  if (!policy.enabled) return { allowed: true }
  const name = String(toolName ?? '').trim()
  if (!name) {
    return { allowed: false, reasonCode: 'CANARY_EMPTY_TOOL', error: '灰度安全门拒绝空工具名。' }
  }
  if (CANARY_BLOCKED_SET.has(name) && policy.allowDangerousLegacyTools !== true) {
    return {
      allowed: false,
      reasonCode: 'CANARY_DANGEROUS_TOOL_BLOCKED',
      error: `灰度安全门已暂停高危旧工具 ${name}，待后续治理迁移完成再开放。`,
    }
  }
  if (policy.denyUnclassifiedTools !== false && !CANARY_ALLOWED_SET.has(name) && !CANARY_BLOCKED_SET.has(name)) {
    return {
      allowed: false,
      reasonCode: 'CANARY_UNCLASSIFIED_TOOL_BLOCKED',
      error: `灰度安全门拒绝未分类工具 ${name}。`,
    }
  }
  return { allowed: true }
}

const HARD_DENY_NO_SHADOW_DOWNGRADE = new Set<string>([
  'ACTOR_UNVERIFIED',
  'OWNER_NOT_CONFIGURED',
  'RESOURCE_SCOPE_DENIED',
  'L4_OWNER_PRIVATE_REQUIRED',
  'L3_OWNER_PRIVATE_REQUIRED',
  'SCOPE_PATH_DENIED',
  'SCOPE_DEVICE_DENIED',
  'SCOPE_COMMAND_DENIED',
])

/**
 * Round 6 expanded pilot set: 14 governed tools (actual risk distribution verified in F-IRA-05-02:
 * L0=2, L1=7, L2=1, L3=4; note qq_get_unread, qq_read_engineer, qq_list_events mutate cursors/files
 * and are classified as state-mutating in FIX-01-I). Excludes qq_recall_memory and all 17 canary-blocked tools.
 */
export const GOVERNED_QQ_PILOT_TOOLS = Object.freeze([
  'web_search',
  'web_fetch',
  'tasks_list',
  'reminder_list',
  'qq_note_event',
  'qq_list_events',
  // Round 6 expansion (F-R6-07): 3 L0 + 5 owner-private L1 read-only tools
  'farm_status',
  'farm_goals',
  'farm_cache_stats',
  'engineer_pending',
  'qq_read_engineer',
  'qq_list_groups',
  'qq_get_unread',
  'smarthome_list_devices',
] as const)

const PILOT_SET = new Set<string>(GOVERNED_QQ_PILOT_TOOLS)

/**
 * Explicit migration manifest for all 56 known Companion QQ tool names (F-R3-05 / F-R4-02).
 * Note: generic shell/fs L4 tools do not exist on QQ; owner-private `danger` device/script tools
 * (`smarthome_control`, `okm_launch`, `okm_run_project`, `okm_stop`, `cwagent_start`) remain under
 * `legacy_restricted` (`isOwnerPrivate`) until Phase F Round 5/6 migration.
 */
export const QQ_TOOL_MIGRATION_MANIFEST: Readonly<Record<string, QqToolMigrationState>> = Object.freeze({
  // --- Round 3C governed pilot (6) ---
  web_search: 'governed',
  web_fetch: 'governed',
  tasks_list: 'governed',
  reminder_list: 'governed',
  qq_note_event: 'governed',
  qq_list_events: 'governed',

  // --- Round 6 expanded governed L0/L1 (8) ---
  farm_status: 'governed',
  farm_goals: 'governed',
  farm_cache_stats: 'governed',
  engineer_pending: 'governed',
  qq_read_engineer: 'governed',
  qq_list_groups: 'governed',
  qq_get_unread: 'governed',
  smarthome_list_devices: 'governed',

  // --- Legacy restricted (still protected by existing checkToolPermission + Canary Safety Gate) ---
  qq_send_message: 'legacy_restricted',
  qq_send_voice: 'legacy_restricted',
  qq_react_emoji: 'legacy_restricted',
  qq_stay_silent: 'legacy_restricted',
  farm_start: 'legacy_restricted',
  farm_stop: 'legacy_restricted',
  farm_goal_add: 'legacy_restricted',
  farm_goal_update: 'legacy_restricted',
  farm_close: 'legacy_restricted',
  reminder_add: 'legacy_restricted',
  reminder_cancel: 'legacy_restricted',
  ask_owner: 'legacy_restricted',
  qq_save_result: 'legacy_restricted',
  qq_report_to_engineer: 'legacy_restricted',
  qq_search_history: 'legacy_restricted',
  qq_recent_history: 'legacy_restricted',
  qq_remember: 'legacy_restricted',
  qq_recall_memory: 'legacy_restricted',
  qq_cancel_event: 'legacy_restricted',
  qq_draw_image: 'legacy_restricted',
  qq_wait_for_messages: 'legacy_restricted',
  qq_allow_group: 'legacy_restricted',
  qq_manage_blacklist: 'legacy_restricted',
  qq_get_group_history: 'legacy_restricted',
  qq_peek_group: 'legacy_restricted',
  qq_mark_read: 'legacy_restricted',
  qq_send_image: 'legacy_restricted',
  qq_send_sticker: 'legacy_restricted',
  qq_sticker_note: 'legacy_restricted',
  qq_collect_sticker: 'legacy_restricted',
  qq_recall_image: 'legacy_restricted',
  desktop_notify: 'legacy_restricted',
  smarthome_inspect_device: 'legacy_restricted',
  smarthome_control: 'legacy_restricted',
  okm_status: 'legacy_restricted',
  okm_launch: 'legacy_restricted',
  okm_run_project: 'legacy_restricted',
  okm_stop: 'legacy_restricted',
  cwagent_status: 'legacy_restricted',
  cwagent_start: 'legacy_restricted',
  cwagent_stop: 'legacy_restricted',
  cwagent_watch: 'legacy_restricted',
})

export function getQqToolMigrationState(toolName: string): QqToolMigrationState {
  const name = String(toolName ?? '').trim()
  return QQ_TOOL_MIGRATION_MANIFEST[name] ?? 'blocked'
}

export function summarizeQqToolMigration() {
  const counts: Record<QqToolMigrationState, number> = {
    governed: 0,
    legacy_restricted: 0,
    shadow_only: 0,
    blocked: 0,
  }
  for (const st of Object.values(QQ_TOOL_MIGRATION_MANIFEST)) counts[st] += 1
  return { total: Object.keys(QQ_TOOL_MIGRATION_MANIFEST).length, counts }
}

export interface QqAccessContextInput {
  verifiedActorId?: string | number | null
  configuredOwnerId?: string | number | null
  actorVerified?: boolean
  conversationType: 'group' | 'private'
  conversationIdNum?: number | string | null
  /** QQ platform role (`admin` / `owner` / `member`) — NEVER grants Agent owner privileges. */
  groupRole?: string
}

/**
 * Build a fail-closed verified QQ AccessContext.
 * QQ group admins/owners are intentionally NOT treated as DaFeiYu's system owner.
 */
export function buildQqAccessContext(input: QqAccessContextInput) {
  return buildAccessContext({
    verifiedActorId: input.verifiedActorId ?? null,
    configuredOwnerId: input.configuredOwnerId ?? null,
    actorVerified: input.actorVerified === true,
    channel: 'qq',
    conversationType: input.conversationType,
  })
}

export interface QqCorrelationIds {
  conversationId: string
  sessionId: string
  turnId: string
  traceId: string
  toolCallId: string
  attemptId: string
}

export function createQqCorrelationIds(base: Partial<QqCorrelationIds> & { conversationId: string }): QqCorrelationIds {
  const traceId = base.traceId || randomUUID()
  return {
    conversationId: base.conversationId,
    sessionId: base.sessionId || base.conversationId,
    turnId: base.turnId || `turn_${traceId.slice(0, 8)}`,
    traceId,
    toolCallId: base.toolCallId || `tc_${randomUUID().slice(0, 8)}`,
    attemptId: base.attemptId || `att_${randomUUID().slice(0, 8)}`,
  }
}

export interface QqGovernanceAdapterOptions {
  auditFilePath?: string | null
  hmacKeyFilePath?: string | null
  hmacKey?: string | Buffer
  enabled?: boolean
  /** Four-state canary rollout switch (F-R4-07): disabled | shadow | owner_canary | enforced. */
  mode?: QqGovernanceMode
  /** Deployment-time safety gate enforced regardless of governance mode (F-R4-G2-03). */
  canarySafetyGate?: boolean
  allowDangerousLegacyTools?: boolean
  denyUnclassifiedTools?: boolean
  instanceId?: string
  maxBytes?: number
  maxFiles?: number
}

export interface QqGovernedExecutionRequest {
  toolName: string
  args: Record<string, unknown>
  access: QqAccessContextInput
  ids: QqCorrelationIds
  signal?: AbortSignal
  timeoutMs?: number
  allowWrite?: boolean
  targetOwnerId?: string | number | null
  targetConvoKey?: string | null
  executor: () => Promise<Record<string, unknown>>
}

export function createQqGovernanceAdapter(options: QqGovernanceAdapterOptions = {}) {
  const mode: QqGovernanceMode = options.enabled === false
    ? 'disabled'
    : normalizeQqGovernanceMode(options.mode, 'enforced')
  const enabled = mode !== 'disabled'
  const safetyGatePolicy: CanarySafetyGatePolicy = {
    enabled: options.canarySafetyGate === true,
    allowDangerousLegacyTools: options.allowDangerousLegacyTools === true,
    denyUnclassifiedTools: options.denyUnclassifiedTools !== false,
  }
  let hashKeyVersion = 'v1-ephemeral'
  let resolvedKey: string | Buffer | undefined = options.hmacKey
  if (!resolvedKey && options.hmacKeyFilePath) {
    const loaded = loadOrCreatePersistentHmacKey(options.hmacKeyFilePath)
    if (loaded.ok) {
      resolvedKey = loaded.key
      hashKeyVersion = loaded.version
    }
  }
  else if (resolvedKey) {
    hashKeyVersion = 'v1'
  }

  const auditLogger = new AuditLogger({
    filePath: options.auditFilePath ?? null,
    hmacKey: resolvedKey,
    runtime: 'companion',
    entrypoint: 'qq-onebot',
    instanceId: options.instanceId || `companion-${process.pid}`,
    policyVersion: POLICY_VERSION,
    hashKeyVersion,
    maxBytes: options.maxBytes ?? 20 * 1024 * 1024,
    maxFiles: options.maxFiles ?? 10,
  })

  async function executeGoverned(req: QqGovernedExecutionRequest): Promise<Record<string, unknown>> {
    const descriptor = getToolGovernance(req.toolName)
    const convHash = hashScopedIdentifier('conversation', req.ids.conversationId, auditLogger.hmacKey)
    const logFields = {
      traceId: req.ids.traceId,
      turnId: req.ids.turnId,
      toolCallId: req.ids.toolCallId,
      attemptId: req.ids.attemptId,
      conversationHash: convHash,
      toolName: descriptor.name,
      riskLevel: descriptor.riskTier,
      // Round 3 intentionally does NOT attach PersistentTaskStore on QQ (no fake taskId).
      taskId: '',
    }

    // Safe rollback switch (F-R3-13): disabling governance MUST deny rather than bypass.
    if (!enabled) {
      auditLogger.logCriticalSync({ ...logFields, decision: 'denied', reasonCode: 'GOVERNANCE_UNAVAILABLE', durationMs: 0, sideEffectState: 'not_started' })
      return { ok: false, error: 'GOVERNANCE_UNAVAILABLE', reasonCode: 'GOVERNANCE_UNAVAILABLE' }
    }

    // Round 3 hard guardrail: L4 tools are never executed via QQ OneBot in this round.
    if (descriptor.riskTier === 'L4') {
      auditLogger.logCriticalSync({ ...logFields, decision: 'denied', reasonCode: 'QQ_L4_DISABLED_IN_ROUND_3', durationMs: 0, sideEffectState: 'not_started' })
      return { ok: false, error: 'QQ_L4_DISABLED_IN_ROUND_3', reasonCode: 'QQ_L4_DISABLED_IN_ROUND_3' }
    }

    // Block unregistered / non-pilot tools if accidentally routed here.
    if (!PILOT_SET.has(req.toolName)) {
      auditLogger.logCriticalSync({ ...logFields, decision: 'denied', reasonCode: 'TOOL_NOT_IN_GOVERNED_PILOT', durationMs: 0, sideEffectState: 'not_started' })
      return { ok: false, error: 'TOOL_NOT_IN_GOVERNED_PILOT', reasonCode: 'TOOL_NOT_IN_GOVERNED_PILOT' }
    }

    const accessContext = buildQqAccessContext(req.access)
    const rawConvoId = req.access.conversationIdNum ?? (
      req.access.conversationType === 'private' ? accessContext.actorId : 0
    )
    const convo = {
      key: req.ids.conversationId,
      type: req.access.conversationType,
      id: rawConvoId && /^\d+$/.test(String(rawConvoId)) ? Number(rawConvoId) : 0,
    }

    const isOwnerPrivateCanary = accessContext.isOwner && accessContext.conversationType === 'private'
    const shadowOnly = mode === 'shadow' || (mode === 'owner_canary' && !isOwnerPrivateCanary)

    // Resource-level guard (e.g. non-owner querying another user's private resource ID or convoKey).
    // Hard resource-isolation violations NEVER downgrade in shadow/owner_canary (F-R4-G2-04).
    if (!accessContext.isOwner) {
      if (req.targetOwnerId !== undefined && req.targetOwnerId !== null) {
        const targetStr = String(req.targetOwnerId).trim()
        if (targetStr && (!accessContext.actorId || targetStr !== accessContext.actorId)) {
          auditLogger.log({ ...logFields, decision: 'denied', reasonCode: 'RESOURCE_SCOPE_DENIED', durationMs: 0, sideEffectState: 'not_started' })
          return { ok: false, error: 'RESOURCE_SCOPE_DENIED', reasonCode: 'RESOURCE_SCOPE_DENIED' }
        }
      }
      if (req.targetConvoKey !== undefined && req.targetConvoKey !== null) {
        const targetKey = String(req.targetConvoKey).trim()
        if (targetKey && targetKey !== req.ids.conversationId) {
          auditLogger.log({ ...logFields, decision: 'denied', reasonCode: 'RESOURCE_SCOPE_DENIED', durationMs: 0, sideEffectState: 'not_started' })
          return { ok: false, error: 'RESOURCE_SCOPE_DENIED', reasonCode: 'RESOURCE_SCOPE_DENIED' }
        }
      }
    }

    const preAuth = evaluateToolGovernance(req.toolName, {
      convo,
      accessContext,
      args: req.args,
      allowWrite: req.allowWrite,
      traceId: req.ids.traceId,
      toolCallId: req.ids.toolCallId,
    })
    // Hard security denials never downgrade to legacy execution even in shadow/owner_canary (F-R4-G2-04).
    if (!preAuth.allowed && preAuth.reasonCode && HARD_DENY_NO_SHADOW_DOWNGRADE.has(preAuth.reasonCode)) {
      auditLogger.log({ ...logFields, decision: 'denied', reasonCode: preAuth.reasonCode, durationMs: 0, sideEffectState: 'not_started' })
      return { ok: false, error: 'TOOL_GOVERNANCE_DENIED', reasonCode: preAuth.reasonCode, detail: preAuth.reason }
    }
    if (shadowOnly) {
      const tStart = Date.now()
      const shadowCode = preAuth.allowed ? 'SHADOW_ALLOW' : `SHADOW_WOULD_DENY:${String(preAuth.reasonCode || 'DENIED')}`
      try {
        // Execute legacy handler exactly ONCE — shadow mode compares policy without double execution.
        const val = await req.executor()
        auditLogger.log({
          ...logFields,
          decision: val?.ok === false ? 'error' : 'ok',
          reasonCode: shadowCode,
          durationMs: Date.now() - tStart,
          sideEffectState: descriptor.hasSideEffect ? (val?.ok === false ? 'unknown' : 'applied') : 'not_started',
        })
        return val
      }
      catch (err) {
        auditLogger.log({
          ...logFields,
          decision: 'error',
          reasonCode: shadowCode,
          durationMs: Date.now() - tStart,
          sideEffectState: descriptor.hasSideEffect ? 'unknown' : 'not_applied',
        })
        throw err
      }
    }
    if (!preAuth.allowed) {
      const denyCode = preAuth.reasonCode || preAuth.reason || 'DENIED'
      auditLogger.log({ ...logFields, decision: 'denied', reasonCode: denyCode, durationMs: 0, sideEffectState: 'not_started' })
      return { ok: false, error: 'TOOL_GOVERNANCE_DENIED', reasonCode: denyCode, detail: preAuth.reason }
    }

    const execRes = await executeWithGovernance(
      req.toolName,
      { convo, accessContext, args: req.args, allowWrite: req.allowWrite, traceId: req.ids.traceId, toolCallId: req.ids.toolCallId },
      async () => await req.executor(),
      {
        signal: req.signal,
        timeoutMs: req.timeoutMs,
        onAudit: (evt) => {
          const se = evt.status === 'ok'
            ? (descriptor.hasSideEffect ? 'applied' : 'not_started')
            : (evt.status === 'timeout' || evt.status === 'cancelled'
                ? (descriptor.hasSideEffect ? 'unknown' : 'not_applied')
                : (descriptor.hasSideEffect ? 'unknown' : 'not_applied'))
          auditLogger.log({
            ...logFields,
            decision: evt.status === 'ok' ? 'ok' : evt.status,
            reasonCode: evt.status === 'ok' ? 'OK' : String(evt.status || 'ERROR').toUpperCase(),
            durationMs: evt.durationMs,
            sideEffectState: se,
          })
        },
      },
    )

    if (execRes.ok) return execRes.value
    return {
      ok: false,
      error: execRes.status === 'denied' ? 'TOOL_GOVERNANCE_DENIED' : `TOOL_${String(execRes.status).toUpperCase()}`,
      reasonCode: String(execRes.status || 'ERROR').toUpperCase(),
    }
  }

  return {
    mode,
    enabled,
    auditLogger,
    hashKeyVersion,
    checkCanarySafetyGate: (name: string | undefined) => evaluateCanarySafetyGate(name, safetyGatePolicy),
    isPilotTool: (name: string) => PILOT_SET.has(name),
    executeGoverned,
    flush: () => auditLogger.flush(),
    close: () => auditLogger.close(),
  }
}

export type QqGovernanceAdapter = ReturnType<typeof createQqGovernanceAdapter>
