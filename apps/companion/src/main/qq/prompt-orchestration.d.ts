declare module '../../../../headless-server/src/prompt-orchestration.mjs' {
  export interface CompiledPromptPack {
    channel: string
    charName: string
    userName: string
    sanitizedInput: string
    systemPrompt: string
    exampleMessages: Array<{ role: string, content: string }>
    depthInjections?: Array<Record<string, any>>
    topDynamicContextBlock?: string
    dynamicContextBlock: string
    promptRegexRules?: NormalizedRegexRule[]
    sampling?: {
      temperature?: number
      top_p?: number
      frequency_penalty?: number
      presence_penalty?: number
    }
    trace?: Record<string, unknown>
  }

  export type NormalizedRegexRule = Record<string, any>

  export interface PersonaPackSuite {
    personaCard: {
      id: string
      name: string
      description: string
      personality: string
      scenario: string
      systemPrompt: string
      postHistoryInstructions: string
      firstMessage: string
      alternateGreetings: string[]
      examples: Array<{ user: string, assistant: string }>
    }
    worldEntries: Array<Record<string, any>>
    regexRules: Array<Record<string, any>>
  }

  export function ensurePersonaPack(cfg: { dataDir: string, personaCardFile?: string, worldbookFile?: string, regexRulesFile?: string }): PersonaPackSuite

  export function compilePromptPack(pack: PersonaPackSuite, options?: {
    channel?: string
    tier?: 'surface' | 'deep'
    userInput?: string
    recentMessages?: Array<{ role?: string, content?: string, text?: string }>
    memoriesText?: string
    userName?: string
    capabilityBlock?: string
  }): CompiledPromptPack

  export function applyRegexPipeline(text: string, rules: Array<Record<string, any>>, options?: {
    placement?: string | string[]
    target?: 'prompt' | 'outgoing'
    channel?: string
    userName?: string
    charName?: string
    depthFromEnd?: number
  }): { text: string, applied: string[] }

  export function buildPromptMessages(compiled: CompiledPromptPack | Record<string, any>, historyMessages?: Array<{ role: string, content: string }>, options?: Record<string, any>): Array<{ role: string, content: string }>

  export function sanitizeSpeechText(rawText: string, options?: {
    regexRules?: Array<Record<string, any>>
    channel?: string
    charName?: string
    preserveToneMarker?: boolean
    maxChars?: number
  }): string
}
