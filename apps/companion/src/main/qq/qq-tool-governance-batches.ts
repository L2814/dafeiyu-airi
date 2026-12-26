/**
 * Complete 56-tool Governance Batch Rollout Plan (Batch 0 / A / B / C).
 *
 * Strictly read-only policy metadata layered alongside `qq-governance-adapter.ts`:
 * - Does NOT silently unblock any tool in `CANARY_BLOCKED_LEGACY_TOOLS`.
 * - Guarantees 56/56 exact coverage (0 unclassified tools) with explicit risk tier,
 *   scope requirements, owner-confirmation gate, and rollout wave.
 */
import { CANARY_BLOCKED_LEGACY_TOOLS, GOVERNED_QQ_PILOT_TOOLS, QQ_TOOL_MIGRATION_MANIFEST } from './qq-governance-adapter'

export type GovernanceBatchId = 'batch_0_governed' | 'batch_a_read_query' | 'batch_b_stateful_conv' | 'batch_c_high_risk_l4'
export type GovernanceRiskLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4'

export interface ToolGovernanceBatchEntry {
  name: string
  batch: GovernanceBatchId
  risk: GovernanceRiskLevel
  ownerPrivateOnly: boolean
  requiresOwnerConfirm: boolean
  mutatesState: boolean
  canaryLocked: boolean
  notes: string
}

const BATCH_A_READ_QUERY = Object.freeze([
  'qq_search_history',
  'qq_recent_history',
  'qq_get_group_history',
  'qq_peek_group',
  'qq_recall_memory',
  'qq_recall_image',
  'qq_wait_for_messages',
  'smarthome_inspect_device',
  'okm_status',
  'cwagent_status',
] as const)

const BATCH_B_STATEFUL_CONV = Object.freeze([
  'qq_send_message',
  'qq_send_voice',
  'qq_react_emoji',
  'qq_stay_silent',
  'qq_mark_read',
  'qq_remember',
  'qq_cancel_event',
  'qq_save_result',
  'qq_report_to_engineer',
  'reminder_add',
  'reminder_cancel',
  'qq_send_image',
  'qq_send_sticker',
  'qq_sticker_note',
  'qq_collect_sticker',
] as const)

const BATCH_A_SET = new Set<string>(BATCH_A_READ_QUERY)
const BATCH_B_SET = new Set<string>(BATCH_B_STATEFUL_CONV)
const BATCH_C_SET = new Set<string>(CANARY_BLOCKED_LEGACY_TOOLS)
const BATCH_0_SET = new Set<string>(GOVERNED_QQ_PILOT_TOOLS)

const OWNER_PRIVATE_READ_ONLY = new Set<string>([
  'qq_peek_group',
  'qq_get_group_history',
  'smarthome_inspect_device',
  'okm_status',
  'cwagent_status',
  'qq_read_engineer',
  'qq_list_groups',
  'qq_get_unread',
  'smarthome_list_devices',
  'tasks_list',
  'reminder_list',
  'engineer_pending',
])

const STATEFUL_BATCH_0 = new Set<string>([
  'qq_note_event',
  'qq_list_events',
  'qq_get_unread',
  'qq_read_engineer',
])

export function buildFull56ToolGovernancePlan(): ToolGovernanceBatchEntry[] {
  const names = Object.keys(QQ_TOOL_MIGRATION_MANIFEST).sort()
  return names.map((name) => {
    if (BATCH_0_SET.has(name)) {
      return {
        name,
        batch: 'batch_0_governed',
        risk: STATEFUL_BATCH_0.has(name) ? 'L2' : 'L1',
        ownerPrivateOnly: OWNER_PRIVATE_READ_ONLY.has(name),
        requiresOwnerConfirm: false,
        mutatesState: STATEFUL_BATCH_0.has(name),
        canaryLocked: false,
        notes: 'already governed in pilot/round-6',
      }
    }
    if (BATCH_A_SET.has(name)) {
      return {
        name,
        batch: 'batch_a_read_query',
        risk: OWNER_PRIVATE_READ_ONLY.has(name) ? 'L1' : 'L0',
        ownerPrivateOnly: OWNER_PRIVATE_READ_ONLY.has(name),
        requiresOwnerConfirm: false,
        mutatesState: false,
        canaryLocked: false,
        notes: name === 'qq_recall_memory'
          ? 'read-only recall; requires scope filtering before promotion'
          : 'safe read/inspect candidate for Wave A governance',
      }
    }
    if (BATCH_B_SET.has(name)) {
      const outbound = name.startsWith('qq_send_') || name === 'qq_react_emoji'
      return {
        name,
        batch: 'batch_b_stateful_conv',
        risk: outbound ? 'L2' : 'L2',
        ownerPrivateOnly: name === 'reminder_add' || name === 'reminder_cancel' || name === 'qq_report_to_engineer',
        requiresOwnerConfirm: false,
        mutatesState: true,
        canaryLocked: false,
        notes: outbound
          ? 'governed through OutboundGateway; Wave B adds audit attribution'
          : 'reversible/scoped stateful write; Wave B governance',
      }
    }
    if (BATCH_C_SET.has(name)) {
      return {
        name,
        batch: 'batch_c_high_risk_l4',
        risk: 'L4',
        ownerPrivateOnly: true,
        requiresOwnerConfirm: true,
        mutatesState: true,
        canaryLocked: true,
        notes: 'LOCKED by Canary Safety Gate; requires explicit owner-private confirmation before unlocking',
      }
    }
    // Fail-closed fallback (should be unreachable for the 56 manifest tools)
    return {
      name,
      batch: 'batch_c_high_risk_l4',
      risk: 'L4',
      ownerPrivateOnly: true,
      requiresOwnerConfirm: true,
      mutatesState: true,
      canaryLocked: true,
      notes: 'UNCLASSIFIED — fail-closed L4 locked',
    }
  })
}

export function summarize56ToolGovernancePlan(plan: ToolGovernanceBatchEntry[] = buildFull56ToolGovernancePlan()) {
  const byBatch: Record<GovernanceBatchId, number> = {
    batch_0_governed: 0,
    batch_a_read_query: 0,
    batch_b_stateful_conv: 0,
    batch_c_high_risk_l4: 0,
  }
  const byRisk: Record<GovernanceRiskLevel, number> = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0 }
  for (const e of plan) {
    byBatch[e.batch]++
    byRisk[e.risk]++
  }
  const unclassified = plan.filter(e => e.notes.startsWith('UNCLASSIFIED')).map(e => e.name)
  return {
    total: plan.length,
    byBatch,
    byRisk,
    canaryLockedCount: plan.filter(e => e.canaryLocked).length,
    unclassified,
  }
}

export function evaluateBatchRolloutGate(
  toolName: string,
  ctx: { isOwnerPrivate: boolean, ownerExplicitlyConfirmed?: boolean, enabledBatches?: GovernanceBatchId[] },
): { allowed: boolean, reasonCode: string, batch: GovernanceBatchId, risk: GovernanceRiskLevel } {
  const plan = buildFull56ToolGovernancePlan()
  const entry = plan.find(e => e.name === toolName)
  if (!entry) {
    return { allowed: false, reasonCode: 'UNKNOWN_TOOL_FAIL_CLOSED', batch: 'batch_c_high_risk_l4', risk: 'L4' }
  }
  if (entry.ownerPrivateOnly && !ctx.isOwnerPrivate) {
    return { allowed: false, reasonCode: 'OWNER_PRIVATE_REQUIRED', batch: entry.batch, risk: entry.risk }
  }
  if (entry.canaryLocked) {
    if (!ctx.enabledBatches?.includes('batch_c_high_risk_l4')) {
      return { allowed: false, reasonCode: 'BATCH_C_LOCKED', batch: entry.batch, risk: entry.risk }
    }
    if (!ctx.ownerExplicitlyConfirmed) {
      return { allowed: false, reasonCode: 'L4_CONFIRM_REQUIRED', batch: entry.batch, risk: entry.risk }
    }
  }
  return { allowed: true, reasonCode: 'ALLOWED_BY_BATCH_POLICY', batch: entry.batch, risk: entry.risk }
}
