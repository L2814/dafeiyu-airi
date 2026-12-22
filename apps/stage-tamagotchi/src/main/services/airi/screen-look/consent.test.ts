import { describe, expect, it, vi } from 'vitest'

import { createScreenConsent } from './consent'

describe('screen consent', () => {
  it('does not allow a renderer request to claim human consent', async () => {
    const ask = vi.fn(async () => 'deny' as const)
    const consent = createScreenConsent(ask)

    await expect(consent.allow('renderer says this came from a click')).resolves.toBe(false)
    expect(ask).toHaveBeenCalledOnce()
    expect(consent.granted).toBe(false)
  })

  it('asks before a model-requested capture and denies when the human says no', async () => {
    const ask = vi.fn(async () => 'deny' as const)
    const consent = createScreenConsent(ask)

    await expect(consent.allow('想看你正在玩的游戏')).resolves.toBe(false)
    expect(ask).toHaveBeenCalledWith('想看你正在玩的游戏')
    expect(consent.granted).toBe(false)
  })

  it('allows one capture per request and asks again the next time', async () => {
    const ask = vi.fn(async () => 'once' as const)
    const consent = createScreenConsent(ask)

    await expect(consent.allow()).resolves.toBe(true)
    await expect(consent.allow()).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(consent.granted).toBe(false)
  })

  it('remembers a session grant until it is revoked', async () => {
    const ask = vi.fn(async () => 'session' as const)
    const consent = createScreenConsent(ask)

    await expect(consent.allow()).resolves.toBe(true)
    expect(consent.granted).toBe(true)
    await expect(consent.allow()).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)

    expect(consent.revoke()).toBe(true)
    expect(consent.granted).toBe(false)
    await expect(consent.allow()).resolves.toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('fills in a default reason when the model sends none', async () => {
    const ask = vi.fn(async () => 'deny' as const)
    const consent = createScreenConsent(ask)

    await consent.allow('   ')
    expect(ask).toHaveBeenCalledWith('想看一下你的屏幕，好回答你现在的问题。')
  })
})
