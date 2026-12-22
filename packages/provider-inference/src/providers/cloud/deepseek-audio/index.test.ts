import { describe, expect, it, vi } from 'vitest'

import { deepSeekBilledCharacterCount, providerDeepSeekAudioSpeech } from './index'

describe('DeepSeek TTS provider', () => {
  it('counts CJK characters as two billed characters', () => {
    expect(deepSeekBilledCharacterCount('你好 world')).toBe(10)
  })

  it('posts the official DeepSeek tools/tts payload and returns audio', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    const provider = await providerDeepSeekAudioSpeech.createProvider({ apiKey: 'test-key', baseUrl: 'https://example.test/v1/', voice: 'tide', format: 'wav', filterMarkdown: true })
    const response = await provider.speech('deepseek-tts').fetch!('https://ignored.test', {
      method: 'POST',
      body: JSON.stringify({ input: '你好', voice: 'tide', response_format: 'wav' }),
    })
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/v1/tools/tts', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer test-key' }) }))
    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    expect(request).toEqual({ text: '你好', voice_id: 'tide', format: 'wav', filter_markdown: true })
    expect(response.headers.get('Content-Type')).toBe('audio/wav')
    fetchMock.mockRestore()
  })

  it('rejects text beyond the official billed-character limit', async () => {
    const provider = await providerDeepSeekAudioSpeech.createProvider({ apiKey: 'test-key' })
    await expect(provider.speech('deepseek-tts').fetch!('https://ignored.test', { body: JSON.stringify({ input: '中'.repeat(5001) }) })).rejects.toThrow('exceeds 10000 billed characters')
  })
})
