import type { AgentDecision, AuthorizationResult, RiskLevel } from './contracts.mjs'
import type { TurnPrivilegeRole } from './protocol.mjs'

export const OWNER_PRIVATE_HIDDEN_TOOLS: readonly string[]

export function isOwnerPrivateToolName(toolName: string): boolean

export interface AuthorizeAgentToolCallInput {
  tool: string
  convo: { key: string, type: 'group' | 'private', id: number }
  ownerId: number
  turnRole: TurnPrivilegeRole
  risk?: RiskLevel
  allowWrite?: boolean
}

export function authorizeAgentToolCall(req: AuthorizeAgentToolCallInput): AuthorizationResult

export interface PlanLiteToolDecisionInput {
  activeModel?: string
  candidates?: readonly string[]
  availableTools?: ReadonlyArray<{ name: string, [key: string]: unknown }>
  baseAllowed?: ReadonlySet<string>
  unlocked?: ReadonlySet<string>
  allowAllTools?: boolean
  maxSteps?: number
}

export interface PlanLiteToolDecisionResult<T extends { name: string } = { name: string, [key: string]: unknown }> {
  decision: AgentDecision
  visibleTools: T[]
}

export function planLiteToolDecision<T extends { name: string }>(
  input: PlanLiteToolDecisionInput & { availableTools?: readonly T[] },
): PlanLiteToolDecisionResult<T>

export function authorizeLitePlannedTool(
  toolName: string,
  allowedNames: ReadonlySet<string>,
  allowAllTools?: boolean,
): AuthorizationResult
