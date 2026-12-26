import { describe, expect, it, vi } from 'vitest'
import {
  classifyOpenerIntent,
  findClauseSplit,
  lookupTtsCache,
  normalizeVoiceSplitPolicy,
  openerCandidates,
  OPENER_BANK,
  planVoiceSplit,
  runVoiceSplit,
  splitRestChunks,
  type VoiceSplitPlan,
  type VoiceSplitPolicy,
} from './qq-voice-split'

const policy: VoiceSplitPolicy = normalizeVoiceSplitPolicy(undefined)

function hitSet(hits: string[]) {
  const set = new Set(hits)
  return vi.fn(async (text: string) => set.has(text))
}

describe('voice split policy', () => {
  it('fills defaults for old configs and clamps bad numbers', () => {
    expect(normalizeVoiceSplitPolicy(undefined)).toEqual({
      splitFirst: true,
      openerInjection: true,
      firstMaxChars: 16,
      restChunkChars: 25,
      maxRestChunks: 2,
    })
    expect(normalizeVoiceSplitPolicy({ splitFirst: false, firstMaxChars: 0, restChunkChars: Number.NaN, maxRestChunks: -3 }))
      .toEqual({ splitFirst: false, openerInjection: true, firstMaxChars: 2, restChunkChars: 25, maxRestChunks: 1 })
  })
})

describe('clause and chunk splitting', () => {
  it('finds the first punctuated clause and keeps its punctuation', () => {
    expect(findClauseSplit('今天天气真不错呀，我出门散步了', 16)).toEqual({ first: '今天天气真不错呀，', rest: '我出门散步了' })
    const tooLong = findClauseSplit('这一句话真的实在是太长太长太长太长太长了，后面还有内容', 16)
    expect(tooLong).toBeNull()
    expect(findClauseSplit('没有标点的句子', 16)).toBeNull()
    expect(findClauseSplit('好的。', 16)).toBeNull()
  })
  it('splits the rest at punctuation and folds overflow into the last chunk', () => {
    const rest = '第一句话大概有十来个字，第二句话也有十来个字，第三句话同样还有十来个字'
    const chunks = splitRestChunks(rest, 25, 2)
    expect(chunks.length).toBe(2)
    expect(chunks[0].length).toBeLessThanOrEqual(25)
    expect(chunks.join('')).toBe(rest)
    expect(splitRestChunks('短句子', 25, 2)).toEqual(['短句子'])
    expect(splitRestChunks('', 25, 2)).toEqual([])
  })
})

describe('planVoiceSplit', () => {
  it('keeps a single voice message when the whole sentence is cached', async () => {
    const lookupHit = hitSet(['今天天气真不错呀，我出门散步了'])
    const plan = await planVoiceSplit({ text: '今天天气真不错呀，我出门散步了', policy, lookupHit })
    expect(plan.firstSource).toBe('full-cache')
    expect(plan.bubbles).toHaveLength(1)
    expect(plan.restChunks).toEqual([])
  })

  it('sends the cached first clause first and splits the rest', async () => {
    const lookupHit = hitSet(['今天天气真不错呀，'])
    const plan = await planVoiceSplit({ text: '今天天气真不错呀，我出门散步了，顺便买了杯奶茶', policy, lookupHit })
    expect(plan.firstSource).toBe('clause-hit')
    expect(plan.firstText).toBe('今天天气真不错呀，')
    expect(plan.bubbles[0]).toBe('今天天气真不错呀，')
    expect(plan.bubbles.slice(1).join('')).toBe('我出门散步了，顺便买了杯奶茶')
    expect(plan.bubbles.length).toBeLessThanOrEqual(3)
  })

  it('injects a cached opener and keeps the whole text as the rest', async () => {
    const lookupHit = hitSet(['辛苦啦'])
    const plan = await planVoiceSplit({ text: '今天忙了一整天真的好辛苦，晚上终于可以休息一下了', policy, lookupHit })
    expect(plan.firstSource).toBe('opener')
    expect(plan.firstText).toBe('辛苦啦')
    expect(plan.opener).toBe('辛苦啦')
    expect(plan.bubbles[0]).toBe('辛苦啦')
    expect(plan.bubbles.slice(1).join('')).toBe('今天忙了一整天真的好辛苦，晚上终于可以休息一下了')
    expect(plan.bubbles[0]).not.toContain(plan.fullText.slice(1))
  })

  it('falls back to one full synthesis when every opener misses', async () => {
    const lookupHit = hitSet([])
    const plan = await planVoiceSplit({ text: '今晚的月亮特别亮，我拍了一张照片给你看看', policy, lookupHit })
    expect(plan.firstSource).toBe('none')
    expect(plan.bubbles).toEqual(['今晚的月亮特别亮，我拍了一张照片给你看看'])
  })

  it('does not split short messages even when the cache misses', async () => {
    const lookupHit = hitSet(['嗯嗯'])
    const plan = await planVoiceSplit({ text: '在干嘛呢', policy, lookupHit })
    expect(plan.firstSource).toBe('none')
    expect(plan.bubbles).toEqual(['在干嘛呢'])
    expect(lookupHit).toHaveBeenCalledTimes(1)
  })

  it('respects splitFirst and openerInjection switches', async () => {
    const lookupHit = hitSet(['今天天气真不错呀，', '嗯嗯'])
    const noSplit = await planVoiceSplit({ text: '今天天气真不错呀，我出门散步了', policy: { ...policy, splitFirst: false }, lookupHit })
    expect(noSplit.firstSource).toBe('none')
    expect(noSplit.bubbles).toEqual(['今天天气真不错呀，我出门散步了'])
    const noOpener = await planVoiceSplit({ text: '今天天气真不错呀，我出门散步了', policy: { ...policy, openerInjection: false }, lookupHit: hitSet(['嗯嗯']) })
    expect(noOpener.firstSource).toBe('none')
  })

  it('rotates openers so the same opener is not picked twice in a row', async () => {
    const first = await planVoiceSplit({ text: '今天忙了一整天真的好辛苦，晚上终于可以休息一下了', policy, lookupHit: hitSet(OPENER_BANK.comfort) })
    expect(first.opener).toBe('辛苦啦')
    const second = await planVoiceSplit({ text: '今天忙了一整天真的好辛苦，晚上终于可以休息一下了', policy, lastOpener: first.opener, lookupHit: hitSet(OPENER_BANK.comfort) })
    expect(second.opener).not.toBe(first.opener)
    expect(openerCandidates('comfort', '辛苦啦')[0]).toBe('别急嘛')
    expect(classifyOpenerIntent('晚安早点休息')).toBe('goodnight')
    expect(classifyOpenerIntent('你在吗')).toBe('greeting')
    expect(classifyOpenerIntent('随便说说')).toBe('default')
  })
})

describe('TTS lookup resilience', () => {
  it('treats non-200, ok=false, malformed and thrown errors as miss', async () => {
    const base = { baseUrl: 'http://127.0.0.1:8931', input: '在吗', voice: 'tribbie' }
    const mockFetch = (res: Response): typeof fetch => (async () => res) as unknown as typeof fetch
    expect((await lookupTtsCache({ ...base, fetchImpl: mockFetch(new Response('{}', { status: 500 })) })).hit).toBe(false)
    expect((await lookupTtsCache({ ...base, fetchImpl: mockFetch(new Response(JSON.stringify({ ok: false, hit: true }), { status: 200 })) })).hit).toBe(false)
    expect((await lookupTtsCache({ ...base, fetchImpl: mockFetch(new Response(JSON.stringify({ ok: true, hit: false }), { status: 200 })) })).hit).toBe(false)
    expect((await lookupTtsCache({ ...base, fetchImpl: mockFetch(new Response('not-json', { status: 200 })) })).hit).toBe(false)
    const thrower = (async () => { throw new Error('aborted') }) as unknown as typeof fetch
    expect((await lookupTtsCache({ ...base, fetchImpl: thrower })).hit).toBe(false)
    const okHit = mockFetch(new Response(JSON.stringify({ ok: true, hit: true, key: 'k', bytes: 4096, ext: 'wav', voice: 'tribbie' }), { status: 200 }))
    expect(await lookupTtsCache({ ...base, fetchImpl: okHit })).toMatchObject({ hit: true, key: 'k', bytes: 4096, ext: 'wav', voice: 'tribbie' })
  })
})

describe('runVoiceSplit', () => {
  function makePlan(): VoiceSplitPlan {
    return {
      firstSource: 'clause-hit',
      firstText: '今天天气真不错呀，',
      bubbles: ['今天天气真不错呀，', '我出门散步了', '顺便买了杯奶茶'],
      restChunks: ['我出门散步了', '顺便买了杯奶茶'],
      fullText: '今天天气真不错呀，我出门散步了，顺便买了杯奶茶',
    }
  }

  it('attaches reply and at only to the first voice message', async () => {
    const sent: Array<{ text: string, hasReply: boolean, hasAt: boolean }> = []
    const logs: Array<Record<string, unknown>> = []
    const result = await runVoiceSplit({
      plan: makePlan(),
      convoKey: 'group:1',
      synthesize: async () => ({ buf: Buffer.alloc(2000) }),
      send: async ({ text, first }) => {
        sent.push({ text, hasReply: first, hasAt: first })
        return 100 + sent.length
      },
      log: entry => logs.push(entry),
    })
    expect(result.messageId).toBe(101)
    expect(result.sent).toBe(3)
    expect(result.chunkCount).toBe(2)
    expect(sent).toEqual([
      { text: '今天天气真不错呀，', hasReply: true, hasAt: true },
      { text: '我出门散步了', hasReply: false, hasAt: false },
      { text: '顺便买了杯奶茶', hasReply: false, hasAt: false },
    ])
    const voiceSplit = logs.find(entry => entry.event === 'voice-split')
    expect(voiceSplit).toMatchObject({ convo: 'group:1', firstSource: 'clause-hit', bubbles: 3, chunkCount: 2 })
    expect(String(voiceSplit?.preview).length).toBeLessThanOrEqual(80)
  })

  it('keeps the first voice message when a later chunk fails', async () => {
    const logs: Array<Record<string, unknown>> = []
    const result = await runVoiceSplit({
      plan: makePlan(),
      convoKey: 'private:1',
      synthesize: async text => ({ buf: Buffer.alloc(2000, text.length) }),
      send: async ({ index }) => {
        if (index === 1) throw new Error('OneBot send failed')
        return 500 + index
      },
      log: entry => logs.push(entry),
    })
    expect(result.messageId).toBe(500)
    expect(result.sent).toBe(1)
    expect(result.restFailed).toBe(true)
    expect(logs.some(entry => entry.event === 'voice-split-rest-failed')).toBe(true)
    expect(logs.some(entry => entry.event === 'voice-split' && entry.bubbles === 1)).toBe(true)
  })

  it('throws when the first voice message cannot be synthesized', async () => {
    await expect(runVoiceSplit({
      plan: makePlan(),
      convoKey: 'private:1',
      synthesize: async () => { throw new Error('TTS HTTP 500') },
      send: async () => 1,
      log: () => {},
    })).rejects.toThrow('TTS HTTP 500')
  })
})
