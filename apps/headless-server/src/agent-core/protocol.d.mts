export type SpeakerRole = 'self' | 'owner' | 'system' | 'member'

export type TurnPrivilegeRole = 'owner' | 'member'

export const PLAIN_INDENT: string

/** Strip control characters, XML/markup metacharacters, and brackets from sender names. */
export function sanitizeNickname(raw: unknown): string

/** Format an epoch millisecond timestamp as `HH:MM` in Asia/Shanghai (24h). */
export function formatClockMs(tsMs?: number): string

export function resolveSpeakerRole(input: {
  speaker?: string
  speakerKind?: SpeakerRole
  userId?: number
  selfId: number
  ownerId: number
}): SpeakerRole

export function isSelfContextLine(
  line: { speakerKind?: SpeakerRole, userId?: number } | null | undefined,
  selfId: number,
): boolean

export function indentPlainBody(content: string): string

export interface FormatSpeakerOptions {
  speaker?: string
  speakerKind?: SpeakerRole
  userId?: number
  messageId?: number
  ts?: number
  isGroup: boolean
  selfId: number
  ownerId: number
  selfNick?: string
  text: string
}

export function formatSpeakerBlock(opts: FormatSpeakerOptions): string

export interface TriggerSummaryInput {
  atBot?: boolean
  nameHit?: boolean
  kwHit?: boolean
  ownerHit?: boolean
  probHit?: boolean
  quotedSelf?: boolean
  poke?: boolean
  atOthers?: readonly string[]
}

export function resolveBatchTurnRole(opts: {
  isOwnerPrivate: boolean
  ownerId: number
  lines: ReadonlyArray<{
    userId?: number
    triggers?: TriggerSummaryInput
  }>
}): TurnPrivilegeRole

export interface GroupAutoReplyGateInput {
  directed: boolean
  ownerFollowUpOnly: boolean
  lastReplyTargetOwner?: boolean
  lastReplyWasDirected?: boolean
  lastReplyAt: number
  autoReplyCount: number
  maxAutoReplies: number
  minReplyIntervalMs: number
  autoResetAfterMs?: number
  nowMs?: number
}

export interface GroupAutoReplyGateResult {
  blocked: '' | 'skipped:round-limit' | 'skipped:interval'
  count: number
  bypassInterval: boolean
  resetCountOnPass: boolean
}

export function evaluateGroupAutoReplyGate(input: GroupAutoReplyGateInput): GroupAutoReplyGateResult

export function selectAnchoredContextWindow<T>(
  items: readonly T[],
  anchor: T | null | undefined,
  minKeep?: number,
  maxKeep?: number,
): { window: T[], anchor: T | null, reset: boolean }

export function splitBubbles(text: string, max?: number): string[]
