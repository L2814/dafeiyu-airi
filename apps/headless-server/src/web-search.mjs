import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_RESULTS = 6
const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE_MAX_ENTRIES = 64
const DEEPSEEK_ANTHROPIC_URL = 'https://api.deepseek.com/anthropic/v1/messages'
const DEEPSEEK_SEARCH_MODEL = 'deepseek-v4-flash'

const SEARCH_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const searchCache = new Map()

/** Strip CQ tokens, control chars, and clamp length so malformed chat payloads never poison queries. */
export function sanitizeSearchQuery(raw) {
  return String(raw ?? '')
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

function decodeBingRedirectUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    if (!/(^|\.)bing\.com$/i.test(parsed.hostname) || parsed.pathname !== '/ck/a')
      return rawUrl
    const u = parsed.searchParams.get('u') || ''
    if (!u.startsWith('a1') || u.length <= 2)
      return rawUrl
    const b64 = u.slice(2).replace(/-/g, '+').replace(/_/g, '/')
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
    const decoded = Buffer.from(padded, 'base64').toString('utf8').trim()
    return /^https?:\/\//i.test(decoded) ? decoded : rawUrl
  }
  catch {
    return rawUrl
  }
}

function normalizeSearchUrl(raw) {
  const s = String(raw ?? '').trim()
  if (!/^https?:\/\//i.test(s)) return ''
  try {
    const unwrapped = decodeBingRedirectUrl(s)
    const url = new URL(unwrapped.replace(/#\d+$/, ''))
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    if (url.username || url.password) return ''
    return url.toString()
  }
  catch {
    return ''
  }
}

export function decodeHtmlEntities(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Convert raw HTML document into readable plain text while stripping scripts/styles/markup. */
export function htmlToReadableText(html, maxChars = 24_000) {
  const cleaned = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|br)\b[^>]*>/gi, '\n')
  return decodeHtmlEntities(cleaned)
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, maxChars)
}

function pickTag(block, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block)
  return m ? decodeHtmlEntities(m[1]) : ''
}

export function resolveDeepSeekSearchApiKey(env = process.env, dshHome = env.DSH_HOME || join(homedir(), '.dsh')) {
  const direct = String(env.DEEPSEEK_API_KEY || '').trim()
  if (direct) return direct
  try {
    const raw = readFileSync(join(dshHome, '.credentials.yaml'), 'utf8')
    const match = raw.match(/^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^"'\r\n]+)["']?/m)
    return match ? match[1].trim() : ''
  }
  catch {
    return ''
  }
}

export function mapDeepSeekSearchResponse(response, maxResults = DEFAULT_MAX_RESULTS) {
  const blocks = Array.isArray(response?.content) ? response.content : []
  const resultBlocks = blocks.filter(b => b?.type === 'web_search_tool_result')
  if (!resultBlocks.length)
    return { results: [], summary: '' }

  const snippets = new Map()
  const textParts = []
  for (const block of blocks) {
    if (block?.type !== 'text') continue
    if (typeof block.text === 'string' && block.text.trim())
      textParts.push(block.text.trim())
    for (const cite of block.citations ?? []) {
      const url = normalizeSearchUrl(cite?.url)
      if (!url || snippets.has(url)) continue
      const cited = String(cite?.cited_text ?? '').trim()
      if (cited) snippets.set(url, cited)
    }
  }

  const seen = new Set()
  const results = []
  for (const block of resultBlocks) {
    for (const item of block?.content ?? []) {
      if (item?.type !== 'web_search_result') continue
      const url = normalizeSearchUrl(item.url)
      if (!url || seen.has(url)) continue
      seen.add(url)
      const title = String(item.title ?? '').trim().slice(0, 200)
      const snippet = String(snippets.get(url) ?? '').trim().slice(0, 500)
      results.push({
        title: title || url,
        url,
        ...(snippet ? { snippet } : {}),
        ...(item.page_age ? { publishedAt: String(item.page_age).slice(0, 60) } : {}),
      })
      if (results.length >= maxResults)
        return { results, summary: textParts.join('\n').slice(0, 1200) }
    }
  }
  return { results, summary: textParts.join('\n').slice(0, 1200) }
}

export function parseBingRss(xml, maxResults = DEFAULT_MAX_RESULTS) {
  const results = []
  const seen = new Set()
  for (const m of String(xml ?? '').matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const block = m[1]
    const url = normalizeSearchUrl(pickTag(block, 'link'))
    if (!url || seen.has(url)) continue
    seen.add(url)
    const title = pickTag(block, 'title').slice(0, 200)
    const snippet = pickTag(block, 'description').slice(0, 500)
    const publishedAt = pickTag(block, 'pubDate').slice(0, 60)
    results.push({
      title: title || url,
      url,
      ...(snippet ? { snippet } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    })
    if (results.length >= maxResults) break
  }
  return results
}

export function parseBingHtml(html, maxResults = DEFAULT_MAX_RESULTS) {
  const results = []
  const seen = new Set()
  const blocks = String(html ?? '').split('<li class="b_algo"').slice(1)
  for (const block of blocks) {
    const hrefMatch = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/i)
    if (!hrefMatch) continue
    const url = normalizeSearchUrl(decodeHtmlEntities(hrefMatch[1]))
    if (!url || seen.has(url)) continue
    seen.add(url)
    const titleMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)
    const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 200) : ''
    const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)
    const snippet = snippetMatch ? decodeHtmlEntities(snippetMatch[1]).slice(0, 500) : ''
    results.push({
      title: title || url,
      url,
      ...(snippet ? { snippet } : {}),
    })
    if (results.length >= maxResults) break
  }
  return results
}

export function clearWebSearchCache() {
  searchCache.clear()
}

/**
 * Search the public web cleanly:
 *   1. DeepSeek native web_search_20250305 when DEEPSEEK_API_KEY is available (returns high-signal results + summary);
 *   2. Global Bing RSS (`www.bing.com/search?format=rss`, avoiding `cn.bing.com` regional spam/pollution);
 *   3. Global Bing HTML (`www.bing.com/search`) with `/ck/a` URL decoding.
 * Uses standard `fetch` so local Clash/TUN fake-ip environments work without DNS rejection.
 */
export async function webSearch(rawQuery, {
  maxResults = DEFAULT_MAX_RESULTS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  apiKey,
} = {}) {
  const query = sanitizeSearchQuery(rawQuery)
  if (!query) throw new Error('query 不能为空')

  const limit = Math.min(10, Math.max(1, Math.trunc(Number(maxResults) || DEFAULT_MAX_RESULTS)))
  const cacheKey = `${limit}|${query}`
  const cached = searchCache.get(cacheKey)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value

  const headers = {
    'user-agent': SEARCH_USER_AGENT,
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  }

  let provider = ''
  let results = []
  let summary = ''
  const errors = []

  const dsKey = apiKey !== undefined ? String(apiKey).trim() : resolveDeepSeekSearchApiKey()
  if (dsKey) {
    try {
      const dsRes = await fetchImpl(DEEPSEEK_ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'x-api-key': dsKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: DEEPSEEK_SEARCH_MODEL,
          max_tokens: 1024,
          messages: [{ role: 'user', content: [{ type: 'text', text: `Perform a web search and concisely summarize key verified facts for: ${query}` }] }],
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (dsRes.ok) {
        const mapped = mapDeepSeekSearchResponse(await dsRes.json(), limit)
        if (mapped.results.length > 0) {
          provider = 'deepseek'
          results = mapped.results
          summary = mapped.summary
        }
        else {
          errors.push('DeepSeek 未返回检索条目')
        }
      }
      else {
        errors.push(`DeepSeek HTTP ${dsRes.status}`)
      }
    }
    catch (err) {
      errors.push(`DeepSeek ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (results.length === 0) {
    const rssUrl = new URL('https://www.bing.com/search')
    rssUrl.searchParams.set('q', query)
    rssUrl.searchParams.set('format', 'rss')
    rssUrl.searchParams.set('count', String(Math.min(20, limit)))
    try {
      const res = await fetchImpl(rssUrl.toString(), { headers, signal: AbortSignal.timeout(Math.min(timeoutMs, 12_000)) })
      if (res.ok) {
        results = parseBingRss(await res.text(), limit)
        if (results.length > 0) provider = 'bing-rss'
      }
      else {
        errors.push(`Bing RSS HTTP ${res.status}`)
      }
    }
    catch (err) {
      errors.push(`Bing RSS ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (results.length === 0) {
    const htmlUrl = new URL('https://www.bing.com/search')
    htmlUrl.searchParams.set('q', query)
    htmlUrl.searchParams.set('count', String(Math.min(20, limit)))
    try {
      const res = await fetchImpl(htmlUrl.toString(), { headers, signal: AbortSignal.timeout(Math.min(timeoutMs, 12_000)) })
      if (!res.ok) throw new Error(`Bing HTML HTTP ${res.status}`)
      results = parseBingHtml(await res.text(), limit)
      provider = 'bing-html'
    }
    catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
      if (errors.length > 0 && results.length === 0) {
        throw new Error(`联网搜索失败（${errors.join('；')}）`)
      }
    }
  }

  const out = {
    ok: true,
    query,
    provider: provider || 'bing-rss',
    results,
    ...(summary ? { summary } : {}),
    ...(results.length === 0 ? { note: '没有搜到相关结果，可换关键词重试一次，仍无结果则如实告知用户。' } : {}),
  }

  searchCache.set(cacheKey, { at: Date.now(), value: out })
  if (searchCache.size > CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next().value
    if (oldest) searchCache.delete(oldest)
  }
  return out
}
