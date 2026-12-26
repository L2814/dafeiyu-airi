import type { SpeakerRole, TurnPrivilegeRole } from './protocol.mjs'

export type ChannelKind = 'qq' | 'studio' | 'workspace' | 'voice' | 'cli'
export type ToolMode = 'none' | 'auto' | 'force'
export type RiskLevel = 'read' | 'write' | 'danger'
export type AuthReason =
  | 'not_owner'
  | 'owner-private-tool'
  | 'group_member_restricted'
  | 'cross_chat_scope'
  | 'quiet'
  | 'allowWrite_false'
export type ResponseSegmentKind = 'text' | 'voice' | 'image' | 'sticker' | 'react'
export type MemoryScopeKind = 'owner' | 'friend' | 'group' | 'public'

export const CHANNEL_KINDS: readonly ChannelKind[]
export const SPEAKER_ROLES: readonly SpeakerRole[]
export const TURN_PRIVILEGE_ROLES: readonly TurnPrivilegeRole[]
export const TOOL_MODES: readonly ToolMode[]
export const RISK_LEVELS: readonly RiskLevel[]
export const AUTH_REASONS: readonly AuthReason[]
export const RESPONSE_SEGMENT_KINDS: readonly ResponseSegmentKind[]
export const MEMORY_SCOPES: readonly MemoryScopeKind[]

export interface NormalizedMediaItem {
  kind: 'image' | 'voice' | 'video' | 'sticker'
  url?: string
  localPath?: string
}

export interface NormalizedQuote {
  messageId: number
  self?: boolean
  text?: string
}

export interface NormalizedTriggers {
  atBot?: boolean
  nameHit?: boolean
  reply?: boolean
}

export interface NormalizedMessage {
  sessionId: string
  channel: ChannelKind
  speakerKind: SpeakerRole
  identity: {
    userId?: number
    accountId?: string
    displayName?: string
  }
  text: string
  media: NormalizedMediaItem[]
  quote?: NormalizedQuote
  triggers: NormalizedTriggers
  receivedAt: number
  sourceId?: string
}

export interface AgentContext {
  session: { key: string, history: NormalizedMessage[], summary?: string, rotation?: { generation: number } }
  persona: { systemPrompt: string, dynamicContextBlock?: string, exampleMessages?: unknown[] }
  memory: { entries: unknown[], scope: MemoryScopeKind }
  timeSense?: string
}

export interface AgentInput {
  batch: NormalizedMessage[]
  turnRole: TurnPrivilegeRole
  groupTurn?: unknown
  context: AgentContext
}

export interface AgentDecision {
  model: { active: string, candidates: string[], route?: unknown }
  toolMode: ToolMode
  tools: string[]
  maxSteps: number
  turnBudget?: unknown
}

export interface AuthorizationRequest {
  tool: string
  args: Record<string, unknown>
  convo: { key: string, type: 'group' | 'private', id: number }
  turnRole: TurnPrivilegeRole
  risk: RiskLevel
  allowWrite: boolean
}

export interface AuthorizationResult {
  allowed: boolean
  reason?: AuthReason
  error?: string
}

export interface ToolCallResult {
  ok: boolean
  error?: string
  detail?: unknown
  result?: unknown
}

export interface ResponseSegment {
  kind: ResponseSegmentKind
  text?: string
  localPath?: string
  replyToMessageId?: number
  atUserId?: number
  delayMs?: number
}

export interface AgentResponse {
  segments: ResponseSegment[]
  finished: boolean
  deliveryVerified?: boolean
}

export interface AgentRunResult {
  decision: AgentDecision
  toolResults: ToolCallResult[]
  response: AgentResponse
}

export interface NormalizeMessageInput {
  sessionId: string
  channel: ChannelKind
  speakerKind?: SpeakerRole
  identity?: { userId?: number, accountId?: string, displayName?: string }
  text?: string
  media?: NormalizedMediaItem[]
  quote?: NormalizedQuote
  triggers?: NormalizedTriggers
  receivedAt?: number
  sourceId?: string
}

export interface ValidationOutcome {
  ok: boolean
  error?: string
}

export function normalizeMessage(
  input: NormalizeMessageInput,
  ids?: { selfId?: number, ownerId?: number },
): NormalizedMessage

export function validateAgentDecision(decision: unknown): ValidationOutcome

export function createNoToolWorkflowDecision(
  activeModel: string,
  candidates?: readonly string[],
): AgentDecision

export function buildAuthorizationDenial(reason: AuthReason, error?: string): AuthorizationResult

export function validateAuthorizationResult(result: unknown): ValidationOutcome

export function buildResponseSegment(input: ResponseSegment): ResponseSegment
