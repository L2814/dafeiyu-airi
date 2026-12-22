import { defineInvokeEventa } from '@moeru/eventa'

/**
 * Embeddings for long-term memory retrieval.
 *
 * The renderer ranks memory entries against the owner's message, but the key
 * that pays for the embedding stays in the main process: the renderer never
 * holds it, and the call keeps working when the window reloads.
 */
export interface MemoryEmbedRequest {
  texts: string[]
}

export interface MemoryEmbedResult {
  ok: boolean
  model?: string
  vectors?: number[][]
  error?: string
}

export const memoryEmbed = defineInvokeEventa<MemoryEmbedResult, MemoryEmbedRequest>('eventa:invoke:memory-embed:embed')
