import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { MemoryEmbedRequest, MemoryEmbedResult } from '../../../../shared/eventa/memory-embed'

import { readFile } from 'node:fs/promises'

import { defineInvokeHandler } from '@moeru/eventa'

import { memoryEmbed } from '../../../../shared/eventa/memory-embed'

/** One request carries the entries that changed, not the whole memory. */
const MAX_TEXTS = 64
/** A description plus body beyond this is shortened; an embedding of the first part is close enough. */
const MAX_CHARS = 4000
const TIMEOUT_MS = 20_000

interface EmbedBackend {
  baseUrl: string
  model: string
  apiKey: string
}

/**
 * Where embeddings come from.
 *
 * The launcher can name a backend outright. Otherwise this reuses the key the
 * QQ bridge already pays for (the same `config.json` the screen Q&A slice reads),
 * with the embedding model named separately — a chat model cannot embed, and the
 * shared config only names a chat model.
 */
async function resolveEmbedBackend(): Promise<EmbedBackend | undefined> {
  const fromEnv = {
    baseUrl: process.env.AIRI_EMBED_BASE_URL?.trim(),
    model: process.env.AIRI_EMBED_MODEL?.trim(),
    apiKey: process.env.AIRI_EMBED_API_KEY?.trim(),
  }
  if (fromEnv.baseUrl && fromEnv.model && fromEnv.apiKey)
    return { baseUrl: fromEnv.baseUrl, model: fromEnv.model, apiKey: fromEnv.apiKey }

  const configFile = process.env.AIRI_VISION_CONFIG_FILE?.trim()
  if (!configFile)
    return undefined
  try {
    const raw = await readFile(configFile, 'utf8')
    const parsed = JSON.parse(raw) as { socialV2?: { zhipu?: { baseUrl?: string, apiKey?: string } } }
    const zhipu = parsed.socialV2?.zhipu
    if (!zhipu?.baseUrl || !zhipu.apiKey)
      return undefined
    return { baseUrl: zhipu.baseUrl, model: fromEnv.model || 'embedding-3', apiKey: zhipu.apiKey }
  }
  catch {
    return undefined
  }
}

export function setupMemoryEmbed(context: ReturnType<typeof createContext>['context']) {
  defineInvokeHandler(context, memoryEmbed, async (request?: MemoryEmbedRequest): Promise<MemoryEmbedResult> => {
    const texts = (request?.texts ?? [])
      .map(text => (typeof text === 'string' ? text.trim().slice(0, MAX_CHARS) : ''))
      .filter(text => text.length > 0)
      .slice(0, MAX_TEXTS)
    if (!texts.length)
      return { ok: true, vectors: [] }

    const backend = await resolveEmbedBackend()
    if (!backend)
      return { ok: false, error: '没有可用的向量后端（AIRI_EMBED_* 或桥接配置里都没有 key）' }

    try {
      const response = await fetch(`${backend.baseUrl.replace(/\/$/, '')}/embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${backend.apiKey}`,
        },
        body: JSON.stringify({ model: backend.model, input: texts }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        return { ok: false, error: `HTTP ${response.status}: ${detail.slice(0, 200)}` }
      }
      const body = await response.json() as { data?: Array<{ embedding?: number[] }> }
      const vectors = (body.data ?? []).map(item => item.embedding ?? [])
      if (vectors.length !== texts.length || vectors.some(vector => !vector.length))
        return { ok: false, error: '向量条数与输入不一致' }
      return { ok: true, model: backend.model, vectors }
    }
    catch (error) {
      console.warn('[memory-embed] embedding request failed:', error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
