import type { AgentDecision, AgentResponse, NormalizedMessage, NormalizeMessageInput, ToolCallResult } from './contracts.mjs'
import type { TurnPrivilegeRole } from './protocol.mjs'

export interface NoToolTurnContext {
  message: NormalizedMessage
  decision: AgentDecision
  turnRole: TurnPrivilegeRole
}

export interface RunNoToolAgentTurnOptions {
  message: NormalizeMessageInput
  ids?: { selfId?: number, ownerId?: number }
  isOwnerPrivate?: boolean
  activeModel?: string
  candidates?: readonly string[]
  complete: (ctx: NoToolTurnContext) => Promise<string> | string
  transformOutput?: (rawReply: string, ctx: NoToolTurnContext) => string
  isSilent?: (text: unknown) => boolean
}

export interface NoToolAgentRunResult {
  message: NormalizedMessage
  turnRole: TurnPrivilegeRole
  decision: AgentDecision
  toolResults: ToolCallResult[]
  response: AgentResponse
}

export function defaultIsSilentReply(text: unknown): boolean

export function runNoToolAgentTurn(
  opts: RunNoToolAgentTurnOptions,
): Promise<NoToolAgentRunResult>
