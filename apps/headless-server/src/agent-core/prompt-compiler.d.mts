export interface ChannelPolicy {
  id: string
  label: string
  worldBudgetTokens: number
  scanDepth: number
  maxOutputHint: string
  includeExamples: boolean
  outputPlacements: string[]
  ttsPlacements: string[]
}

export const CHANNEL_POLICIES: Record<string, ChannelPolicy>

export function estimateTokens(text: unknown): number

export function applyRegexPipeline(
  text: unknown,
  rules: readonly Record<string, unknown>[],
  options?: {
    placement?: string | readonly string[]
    channel?: string
    userName?: string
    charName?: string
    target?: string
    depthFromEnd?: number
  },
): { text: string, applied: string[] }

export function sanitizeSpeechText(
  rawText: unknown,
  options?: {
    regexRules?: readonly Record<string, unknown>[]
    channel?: string
    charName?: string
    preserveToneMarker?: boolean
    maxChars?: number
  },
): string

export function selectWorldEntries(
  worldEntries: readonly Record<string, unknown>[],
  options?: {
    scanMessages?: readonly unknown[]
    channel?: string
    budgetTokens?: number
    rules?: readonly Record<string, unknown>[]
    userName?: string
    charName?: string
  },
): Record<string, unknown>[]

export function compilePromptPack(
  pack: Record<string, unknown>,
  options?: Record<string, unknown>,
): Record<string, unknown>

export function buildPromptMessages(
  compiled: Record<string, unknown> | null | undefined,
  historyMessages?: readonly Record<string, unknown>[],
  options?: Record<string, unknown>,
): Record<string, unknown>[]
