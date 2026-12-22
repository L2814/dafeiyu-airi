import { afterEach, describe, expect, it, vi } from 'vitest'

import { fetchQqAvatar, isValidQqId, qqAvatarUrl } from './qq-avatar'

afterEach(() => vi.restoreAllMocks())

describe('QQ avatar URL guard', () => {
  it('accepts only numeric QQ IDs and uses fixed HTTPS Tencent hosts', () => {
    expect(isValidQqId('123456')).toBe(true)
    expect(isValidQqId('0')).toBe(true)
    for (const id of ['', ' 1', '1/../x', 'https://evil.test', '1'.repeat(21)])
      expect(isValidQqId(id)).toBe(false)
    expect(qqAvatarUrl('user', '123456')).toBe('https://q1.qlogo.cn/g?b=qq&nk=123456&s=100')
    expect(qqAvatarUrl('group', '200000004')).toBe('https://p.qlogo.cn/gh/200000004/200000004/100')
    expect(qqAvatarUrl('user', '1/evil')).toBeUndefined()
  })
})

describe('QQ avatar fetch and cache', () => {
  it('fetches a fixed image and returns a data URL', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg', 'content-length': '3' },
    }))
    const result = await fetchQqAvatar('user', `avatar-test-${Date.now()}`.replace(/\D/g, '').slice(0, 18), fetcher)
    expect(result).toMatch(/^data:image\/jpeg;base64,/)
    expect(fetcher).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/q1\.qlogo\.cn\//), expect.objectContaining({ redirect: 'error' }))
  })

  it('caches the avatar for six hours and coalesces concurrent fetches', async () => {
    const id = `${Date.now()}`
    let releaseFetch!: (response: Response) => void
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(new Promise<Response>((resolve) => {
      releaseFetch = resolve
    }))
    const first = fetchQqAvatar('user', id, fetcher, 10_000)
    const second = fetchQqAvatar('user', id, fetcher, 11_000)
    releaseFetch(new Response(new Uint8Array([4, 5]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    }))
    const [firstResult, secondResult] = await Promise.all([first, second])
    const cached = await fetchQqAvatar('user', id, fetcher, 12_000)
    expect(firstResult).toBe(secondResult)
    expect(cached).toBe(firstResult)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('rejects non-image and oversized responses', async () => {
    const html = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html/>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }))
    await expect(fetchQqAvatar('user', `${Date.now()}1`, html)).rejects.toThrow('not an image')

    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(262_145), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    }))
    await expect(fetchQqAvatar('group', `${Date.now()}2`, large)).rejects.toThrow('too large')
  })
})
