import {
  CHANNEL_POLICIES,
  applyRegexPipeline,
  buildPromptMessages,
  compilePromptPack,
  estimateTokens,
  sanitizeSpeechText,
  selectWorldEntries,
} from './agent-core/prompt-compiler.mjs'

export {
  CHANNEL_POLICIES,
  applyRegexPipeline,
  buildPromptMessages,
  compilePromptPack,
  estimateTokens,
  sanitizeSpeechText,
  selectWorldEntries,
}

export interface NormalizedRegexRule {
  id?: string
  name?: string
  enabled?: boolean
  scope?: string
  pattern?: string
  flags?: string
  replace?: string
  placement?: string | string[]
  channels?: string[]
  order?: number
  [key: string]: unknown
}

export interface CompiledPromptPack {
  channel?: string
  charName?: string
  userName?: string
  systemPrompt?: string
  exampleMessages?: Array<Record<string, unknown>>
  depthInjections?: Array<Record<string, unknown>>
  promptRegexRules?: NormalizedRegexRule[]
  outputRegexRules?: NormalizedRegexRule[]
  ttsRegexRules?: NormalizedRegexRule[]
  sampling?: {
    temperature?: number
    frequency_penalty?: number
    presence_penalty?: number
    [key: string]: unknown
  }
  [key: string]: unknown
}

export function encodePngTextChunk(keyword: string, textValue: string): Buffer
export function extractCardJsonFromPng(pngBuf: Buffer): Record<string, unknown> | null
export function parseExampleDialogues(rawExamples: unknown): Array<Record<string, unknown>>
export function normalizeWorldEntry(raw: unknown, idx?: number, source?: string): Record<string, unknown>
export function normalizeRegexRule(raw: unknown, idx?: number, scope?: string): NormalizedRegexRule
export function normalizePersonaCard(raw: unknown): Record<string, unknown>
export function createDefaultBigFatFishSuite(legacyCardPath?: string): Record<string, unknown>
export interface PersonaCard {
  name: string
  [key: string]: unknown
}

export interface PersonaPack {
  personaCard: PersonaCard
  worldbook: Array<Record<string, unknown>>
  regexRules: NormalizedRegexRule[]
  [key: string]: unknown
}

export function resolvePersonaFilePaths(cfg: Record<string, unknown>): Record<string, string>
export function ensurePersonaPack(cfg: Record<string, unknown>): PersonaPack
export function setPersonaEntryEnabled(cfg: Record<string, unknown>, kind: string, id: string, enabled: boolean): Record<string, unknown>
export function importSillyTavernArtifact(
  cfg: Record<string, unknown>,
  input?: { kind?: string, rawBuffer?: Buffer | null, jsonBody?: unknown },
): Record<string, unknown>
