import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  net: { fetch: undefined },
}))

import {
  applyQqBotConfigPatch,
  extractProvidersFromOpenCodeConfig,
  maskSecret,
  mergeQqTrackAssignments,
  probeProviderEndpoint,
  slugifyProviderSlug,
} from './settings-hub'

describe('settings hub provider & QQ config helpers', () => {
  it('masks API keys cleanly without leaking secrets', () => {
    expect(maskSecret('')).toBe('')
    expect(maskSecret('123456')).toBe('••••')
    expect(maskSecret('sk-abc123456789xyz9')).toBe('sk-a••••xyz9')
  })

  it('imports providers from opencode.json and generates collision-free slugs', () => {
    const imported = extractProvidersFromOpenCodeConfig({
      provider: {
        o2a: {
          npm: '@ai-sdk/openai-compatible',
          name: 'o2a',
          options: { baseURL: 'http://127.0.0.1:7864/v1/', apiKey: 'oc2api-local-key' },
          models: { 'hy4-flash-free': {}, 'deepseek-v4.1-flash-free': {} },
        },
        anthropic: {
          name: 'Claude Relay',
          options: { baseURL: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-123456' },
          models: { 'claude-sonnet-4': {} },
        },
      },
    })
    expect(imported).toHaveLength(2)
    expect(imported[0].protocol).toBe('o2a')
    expect(imported[0].baseUrl).toBe('http://127.0.0.1:7864/v1')
    expect(imported[1].protocol).toBe('anthropic')
    expect(imported[1].models).toEqual(['claude-sonnet-4'])

    const existing = new Set(['deepseek', 'deepseek-2'])
    expect(slugifyProviderSlug('DeepSeek!!', existing)).toBe('deepseek-3')
  })

  it('probes OpenAI-compatible and Ollama model endpoints cleanly', async () => {
    const mockOpenAiFetch = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }), { status: 200 }),
    ) as any
    const openaiRes = await probeProviderEndpoint({
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1/',
      apiKey: 'sk-test-key',
    }, mockOpenAiFetch)
    expect(openaiRes.ok).toBe(true)
    expect(openaiRes.models).toEqual(['deepseek-chat', 'deepseek-reasoner'])

    const mockOllamaFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/api/tags'))
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:14b' }] }), { status: 200 })
      return new Response('not found', { status: 404 })
    }) as any
    const ollamaRes = await probeProviderEndpoint({
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
    }, mockOllamaFetch)
    expect(ollamaRes.ok).toBe(true)
    expect(ollamaRes.models).toEqual(['qwen2.5:14b'])
  })

  it('merges QQ OneBot config patches while preserving omitted secrets and clamping limits', () => {
    const prev = {
      enable: true,
      token: 'existing-secret-token',
      selfId: 100000002,
      ownerId: 100000001,
      whitelistGroups: [200000003],
      tracks: { judge: 'hy4-flash-free', draft: 'hy4-flash-free', deep: 'gpt-6.2-sol', review: 'deepseek-v4-pro' },
    }
    const merged = applyQqBotConfigPatch(prev, {
      quietAll: true,
      groupProbability: 2.5,
      whitelistGroups: [200000003, 200000002],
      token: '',
      tracks: { judge: 'deepseek-chat', draft: 'hy4-flash-free', review: '' },
    })

    expect(merged.token).toBe('existing-secret-token')
    expect(merged.quietAll).toBe(true)
    expect(merged.groupProbability).toBe(1)
    expect(merged.whitelistGroups).toEqual([200000003, 200000002])
    expect(merged.tracks.judge).toBe('deepseek-chat')
    // Track keys the UI never sends must survive the merge untouched.
    expect(merged.tracks.deep).toBe('gpt-6.2-sol')
    expect(merged.tracks.review).toBe('')
  })

  it('syncs judge/draft from assignments without dropping deep or rewriting review', () => {
    const prevTracks = {
      judge: 'deepseek-v4-pro',
      draft: 'gpt-6.2-sol',
      deep: 'gpt-6.2-sol',
      review: 'deepseek-v4-pro',
    }
    const next = mergeQqTrackAssignments(prevTracks, {
      qqJudge: 'deepseek-v4.1-flash-free',
      qqDraft: 'deepseek-v4.1-flash-free',
      qqReview: 'deepseek-v4-pro',
    })
    expect(next.judge).toBe('deepseek-v4.1-flash-free')
    expect(next.draft).toBe('deepseek-v4.1-flash-free')
    // `deep` is not owned by assignments: it must be carried over as-is.
    expect(next.deep).toBe('gpt-6.2-sol')
    expect(next.review).toBe('deepseek-v4-pro')
  })

  it('keeps review and deep when assignments only clear the QQ draft track', () => {
    const next = mergeQqTrackAssignments(
      { judge: 'a', draft: 'b', deep: 'c', review: 'r' },
      { qqJudge: '', qqDraft: '', qqReview: '' },
    )
    // Empty assignment falls back to the stored track instead of blanking it.
    expect(next.judge).toBe('a')
    expect(next.draft).toBe('b')
    expect(next.deep).toBe('c')
    expect(next.review).toBe('')
  })
})
