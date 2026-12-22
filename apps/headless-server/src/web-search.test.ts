import { describe, expect, it } from 'vitest'
import {
  clearWebSearchCache,
  htmlToReadableText,
  mapDeepSeekSearchResponse,
  parseBingHtml,
  parseBingRss,
  sanitizeSearchQuery,
  webSearch,
} from './web-search.mjs'

describe('web-search', () => {
  it('sanitizes queries, parses Bing RSS/HTML (decoding /ck/a), and strips HTML cleanly', () => {
    expect(sanitizeSearchQuery('  [CQ:at,qq=123]  GPT-6.3\u0007  ASTRA  ')).toBe('GPT-6.3 ASTRA')

    const rss = `<?xml version="1.0"?><rss><channel>
      <item>
        <title>GPT-6.3 Astra 发布 | OpenAI</title>
        <link>https://openai.com/index/introducing-gpt-6-3-astra/</link>
        <description>OpenAI 正式推出 &amp; 介绍 GPT-6.3 Astra。</description>
        <pubDate>Wed, 16 Dec 2026 01:44:00 GMT</pubDate>
      </item>
    </channel></rss>`
    const parsedRss = parseBingRss(rss, 5)
    expect(parsedRss).toHaveLength(1)
    expect(parsedRss[0]).toMatchObject({
      title: 'GPT-6.3 Astra 发布 | OpenAI',
      url: 'https://openai.com/index/introducing-gpt-6-3-astra/',
      snippet: 'OpenAI 正式推出 & 介绍 GPT-6.3 Astra。',
    })

    const encodedUrl = Buffer.from('https://openai.com/index/introducing-gpt-6-3-astra/', 'utf8').toString('base64url')
    const html = `<ul><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;u=a1${encodedUrl}&amp;ntb=1">GPT-6.3 Astra</a></h2><p>Desc A</p></li></ul>`
    expect(parseBingHtml(html, 5)).toEqual([{
      title: 'GPT-6.3 Astra',
      url: 'https://openai.com/index/introducing-gpt-6-3-astra/',
      snippet: 'Desc A',
    }])

    const mapped = mapDeepSeekSearchResponse({
      content: [
        {
          type: 'web_search_tool_result',
          content: [{ type: 'web_search_result', title: 'Astra Docs', url: 'https://openai.com/astra#1', page_age: '2026-12-16' }],
        },
        {
          type: 'text',
          text: 'GPT-6.3 Astra is a new flagship model.',
          citations: [{ url: 'https://openai.com/astra#1', cited_text: 'Flagship coding and design model.' }],
        },
      ],
    }, 5)
    expect(mapped.results[0]).toMatchObject({
      title: 'Astra Docs',
      url: 'https://openai.com/astra',
      snippet: 'Flagship coding and design model.',
    })
    expect(mapped.summary).toContain('GPT-6.3 Astra')

    const plain = htmlToReadableText('<html><head><style>.x{}</style><script>alert(1)</script></head><body><h1>Hello</h1><p>World</p></body></html>')
    expect(plain).toContain('Hello')
    expect(plain).toContain('World')
    expect(plain).not.toContain('alert(1)')
  })

  it('prefers DeepSeek search when configured, falls back to www.bing.com RSS/HTML, and caches results', async () => {
    clearWebSearchCache()
    const calls = []
    const mockFetch = async (url) => {
      calls.push(url)
      if (url.includes('api.deepseek.com')) {
        return new Response(JSON.stringify({
          content: [
            { type: 'web_search_tool_result', content: [{ type: 'web_search_result', title: 'GPT-6.3 Astra', url: 'https://openai.com/astra' }] },
            { type: 'text', text: 'Official release.' },
          ],
        }), { status: 200 })
      }
      if (url.includes('format=rss')) {
        return new Response('<?xml version="1.0"?><rss><channel></channel></rss>', { status: 200 })
      }
      return new Response('<ul><li class="b_algo"><h2><a href="https://openai.com/astra">GPT-6.3 Astra</a></h2><p>Reasoning frontier</p></li></ul>', { status: 200 })
    }

    const ds = await webSearch('GPT-6.3 ASTRA', { fetchImpl: mockFetch, apiKey: 'sk-test' })
    expect(ds.provider).toBe('deepseek')
    expect(ds.results[0].url).toBe('https://openai.com/astra')
    expect(calls).toHaveLength(1)

    clearWebSearchCache()
    calls.length = 0
    const first = await webSearch('GPT-6.3 ASTRA model', { fetchImpl: mockFetch, apiKey: '' })
    expect(first.ok).toBe(true)
    expect(first.provider).toBe('bing-html')
    expect(calls.every(u => u.includes('www.bing.com'))).toBe(true)
    expect(calls).toHaveLength(2)

    const second = await webSearch('GPT-6.3 ASTRA model', { fetchImpl: mockFetch, apiKey: '' })
    expect(second).toEqual(first)
    expect(calls).toHaveLength(2)
  })
})
