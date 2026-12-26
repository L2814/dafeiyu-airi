import type { AuthorizationResult, AuthReason, RiskLevel } from './contracts.mjs'
import type { TurnPrivilegeRole } from './protocol.mjs'

export type RiskTier = 'L0' | 'L1' | 'L2' | 'L3' | 'L4'
export type AuditLevel = 'none' | 'basic' | 'full' | 'strict'

export const POLICY_VERSION: string
export const RISK_TIERS: readonly RiskTier[]
export const AUDIT_LEVELS: readonly AuditLevel[]
export const EXECUTION_SEMANTICS: readonly ('idempotent_read' | 'idempotent_write' | 'non_idempotent')[]
export const RETRY_POLICIES: readonly ('bounded_auto_retry' | 'verify_before_retry' | 'no_auto_retry')[]

export interface AccessContext {
  readonly actorId: string | null
  readonly ownerId: string | null
  readonly actorVerified: boolean
  readonly channel: string
  readonly conversationType: string
  readonly isOwner: boolean
}

export interface OwnerConfirmationToken {
  readonly actorId: string
  readonly sessionId: string
  readonly tool: string
  readonly argsDigest: string
  readonly taskId: string
  readonly expiresAt: number
  readonly nonce: string
  readonly policyVersion: string
}

export function buildAccessContext(input?: {
  verifiedActorId?: string | number | null
  configuredOwnerId?: string | number | null
  actorVerified?: boolean
  channel?: string
  conversationType?: string
}): AccessContext
export function canonicalArgsDigest(args: unknown): string
export function issueOwnerConfirmationToken(input: {
  actorId: string | number
  sessionId: string
  tool: string
  args?: unknown
  taskId?: string
  ttlMs?: number
  policyVersion?: string
  now?: number
}): OwnerConfirmationToken
export function consumeOwnerConfirmationToken(
  token: OwnerConfirmationToken | null | undefined,
  expected?: {
    actorId?: string | number | null
    sessionId?: string
    tool?: string
    args?: unknown
    taskId?: string
    policyVersion?: string
  },
  usedNonces?: Set<string>,
  now?: number,
): { ok: boolean, reasonCode: string }
export function auditGovernanceCoverage(
  toolNames?: readonly string[],
  customRegistry?: Map<string, ToolGovernanceDescriptor>,
): {
  total: number
  covered: number
  unknownTools: string[]
  duplicates: string[]
  byTier: Record<RiskTier, number>
  knownRegistryCounts: Record<string, number>
}

export interface ToolGovernanceDescriptor {
  readonly name: string
  readonly riskTier: RiskTier
  readonly legacyRisk: RiskLevel
  readonly hasSideEffect: boolean
  readonly retryable: boolean
  readonly idempotent: boolean
  readonly executionSemantics: 'idempotent_read' | 'idempotent_write' | 'non_idempotent'
  readonly supportsCancellation: boolean
  readonly supportsReconciliation: boolean
  readonly retryPolicy: 'bounded_auto_retry' | 'verify_before_retry' | 'no_auto_retry'
  readonly timeoutMs: number
  readonly cancellable: boolean
  readonly auditLevel: AuditLevel
  readonly requiresOwnerConfirm: boolean
  readonly unknown: boolean
  readonly schema?: Record<string, unknown>
  readonly description?: string
}

export interface CreateToolGovernanceInput {
  name: string
  riskTier: RiskTier
  legacyRisk?: RiskLevel
  hasSideEffect?: boolean
  retryable?: boolean
  idempotent?: boolean
  timeoutMs?: number
  cancellable?: boolean
  auditLevel?: AuditLevel
  requiresOwnerConfirm?: boolean
  schema?: Record<string, unknown>
  description?: string
}

export interface GovernanceContext {
  convo?: { key: string, type: 'group' | 'private', id: number }
  ownerId?: number
  turnRole?: TurnPrivilegeRole
  allowWrite?: boolean
  ownerConfirmed?: boolean
  accessContext?: AccessContext
  confirmationToken?: OwnerConfirmationToken
  requireBoundConfirmation?: boolean
  usedNonces?: Set<string>
  args?: unknown
  traceId?: string
  taskId?: string
  toolCallId?: string
  allowedPathPrefixes?: readonly string[]
  targetPath?: string
  allowedDevices?: readonly string[]
  targetDevice?: string
  allowedCommands?: readonly string[]
  targetCommand?: string
}

export type GovernanceDecision = AuthorizationResult & {
  reasonCode?: string
  descriptor: ToolGovernanceDescriptor
}

export interface GovernanceAuditEvent {
  ts: number
  traceId: string
  taskId: string
  toolCallId: string
  conversationHash: string
  tool: string
  riskTier: RiskTier
  auditLevel: AuditLevel
  hasSideEffect: boolean
  allowed: boolean
  status: string
  reason?: string
  durationMs: number
}

export interface ExecuteWithGovernanceOptions {
  registry?: Map<string, ToolGovernanceDescriptor>
  timeoutMs?: number
  signal?: AbortSignal
  onAudit?: (event: GovernanceAuditEvent) => void
  now?: () => number
}

export type ExecuteWithGovernanceResult<T>
  = | {
      ok: true
      status: 'ok'
      value: T
      descriptor: ToolGovernanceDescriptor
      audit: GovernanceAuditEvent
    }
    | {
      ok: false
      status: 'denied' | 'timeout' | 'cancelled' | 'error'
      reason: AuthReason | string
      detail?: string
      error?: unknown
      descriptor: ToolGovernanceDescriptor
      audit: GovernanceAuditEvent
    }

export function createToolGovernanceDescriptor(input: CreateToolGovernanceInput): ToolGovernanceDescriptor
export function createGovernanceRegistry(entries?: readonly CreateToolGovernanceInput[]): Map<string, ToolGovernanceDescriptor>
export function getToolGovernance(toolName: string, customRegistry?: Map<string, ToolGovernanceDescriptor>): ToolGovernanceDescriptor
export function evaluateToolGovernance(
  toolName: string,
  ctx?: GovernanceContext,
  customRegistry?: Map<string, ToolGovernanceDescriptor>,
): GovernanceDecision
export function buildAuditEvent(
  toolName: string,
  ctx?: GovernanceContext,
  outcome?: {
    allowed?: boolean
    status?: string
    reason?: string
    durationMs?: number
    ts?: number
    descriptor?: ToolGovernanceDescriptor
    customRegistry?: Map<string, ToolGovernanceDescriptor>
  },
): GovernanceAuditEvent
export function executeWithGovernance<T>(
  toolName: string,
  ctx: GovernanceContext,
  handler: (runtime: { signal?: AbortSignal, descriptor: ToolGovernanceDescriptor }) => Promise<T> | T,
  options?: ExecuteWithGovernanceOptions,
): Promise<ExecuteWithGovernanceResult<T>>
