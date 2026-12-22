/**
 * Watches what the model provider actually reports about prefix caching.
 *
 * Why this exists: the parsed usage object the generation layer hands back keeps
 * `inputTokens` / `outputTokens` and nothing else, so every round logged `cache: null`
 * and there was no way to tell a cache hit from a miss. DeepSeek reports the split in
 * `usage.prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`, which never survives
 * the trip into that object. Reading the response body itself is the only honest
 * measurement left, and it costs one clone per call.
 *
 * Streaming replies arrive as SSE, so the usage block is scraped out of the text
 * instead of parsed as JSON.
 */

const HOST_MARKERS = ['deepseek.com', 'api.deepseek']

interface CacheUsage {
  hit: number
  miss: number
  prompt: number
}

function usageFromBody(body: unknown): CacheUsage | null {
  const usage = (body as { usage?: Record<string, unknown> } | null)?.usage
  if (!usage || typeof usage.prompt_tokens !== 'number')
    return null
  const prompt = usage.prompt_tokens
  const hit = typeof usage.prompt_cache_hit_tokens === 'number' ? usage.prompt_cache_hit_tokens : 0
  const miss = typeof usage.prompt_cache_miss_tokens === 'number' ? usage.prompt_cache_miss_tokens : prompt - hit
  return { hit, miss, prompt }
}

/** Pulls the last `"usage": {...}` object out of an SSE (or plain JSON) body. */
export function usageFromText(text: string): CacheUsage | null {
  let cursor = text.lastIndexOf('"usage"')
  while (cursor >= 0) {
    const open = text.indexOf('{', cursor)
    if (open < 0)
      return null
    // Walk braces because the usage object has no strings that contain them today,
    // but nested objects (`prompt_tokens_details`) do.
    let depth = 0
    for (let i = open; i < text.length; i += 1) {
      const ch = text[i]
      if (ch === '{')
        depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(open, i + 1))
            const usage = usageFromBody({ usage: parsed })
            if (usage)
              return usage
          }
          catch {
            // keep looking further back
          }
          break
        }
      }
    }
    cursor = text.lastIndexOf('"usage"', cursor - 1)
  }
  return null
}

function report(usage: CacheUsage) {
  const rate = usage.prompt > 0 ? usage.hit / usage.prompt : 0
  // One line per call: hit/miss/prompt plus the ratio. Nothing else — prompts stay out of
  // the log on purpose, this file ends up in the user's data directory.
  console.info(`[cache] hit=${usage.hit} miss=${usage.miss} prompt=${usage.prompt} rate=${rate.toFixed(3)}`)
}

export function installCacheProbe(target: { fetch: typeof fetch } = window): () => void {
  const original = target.fetch
  if (typeof original !== 'function')
    return () => {}

  const patched: typeof fetch = async (input, init) => {
    const response = await original(input, init)
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
      if (method === 'POST' && HOST_MARKERS.some(marker => url.includes(marker))) {
        void response.clone().text().then((text) => {
          const usage = usageFromText(text)
          if (usage)
            report(usage)
        }).catch(() => {})
      }
    }
    catch {
      // A probe must never break the call it is watching.
    }
    return response
  }

  target.fetch = patched
  return () => { target.fetch = original }
}
