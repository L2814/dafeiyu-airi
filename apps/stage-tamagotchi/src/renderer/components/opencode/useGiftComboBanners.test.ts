import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

import { useGiftComboBanners } from './useGiftComboBanners'

const FISH = { id: 'fish', name: '脆脆鱼干', emoji: '🐟', badge: '免费', promptHint: '鱼干' }
const BOBA = { id: 'boba', name: '波波奶茶', emoji: '🧋', badge: '免费', promptHint: '奶茶' }

describe('useGiftComboBanners', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('accumulates counts per gift independently without duplicate entries and expires cleanly', () => {
    const settledCalls: Array<Array<{ giftId: string, count: number }>> = []
    const scope = effectScope()
    const combos = scope.run(() => useGiftComboBanners({
      lingerMs: 5000,
      reactionDebounceMs: 2000,
      onSettledReaction: items => settledCalls.push(items.map(i => ({ giftId: i.giftId, count: i.count }))),
    }))!

    combos.pushGift(FISH, { now: 1000 })
    combos.pushGift(FISH, { now: 1200 })
    combos.pushGift(FISH, { now: 1500 })
    combos.pushGift(BOBA, { now: 1800 })
    combos.pushGift(FISH, { now: 2100 })
    combos.pushGift(BOBA, { now: 2400 })

    expect(combos.banners.value).toHaveLength(2)
    expect(combos.banners.value[0]).toMatchObject({ giftName: '脆脆鱼干', count: 4, bumpTick: 4 })
    expect(combos.banners.value[1]).toMatchObject({ giftName: '波波奶茶', count: 2, bumpTick: 2 })
    expect(settledCalls).toHaveLength(0)

    vi.advanceTimersByTime(2100)
    expect(settledCalls).toHaveLength(1)
    expect(settledCalls[0]).toEqual([
      { giftId: 'fish', count: 4 },
      { giftId: 'boba', count: 2 },
    ])

    combos.tickExpiry(7300)
    expect(combos.banners.value[0]?.giftName).toBe('波波奶茶')
    combos.tickExpiry(7500)
    expect(combos.banners.value).toHaveLength(0)

    scope.stop()
  })

  it('triggers Bilibili spotlight ribbon on combo milestones and gift rain', () => {
    const scope = effectScope()
    const combos = scope.run(() => useGiftComboBanners())!

    for (let i = 0; i < 4; i += 1)
      combos.pushGift(FISH)
    expect(combos.spotlightBanner.value).toBeNull()

    combos.pushGift(FISH)
    expect(combos.spotlightBanner.value).toMatchObject({ giftName: '脆脆鱼干', count: 5 })

    combos.pushGift(BOBA, { increment: 36, isRain: true })
    expect(combos.spotlightBanner.value).toMatchObject({ giftName: '波波奶茶', count: 36, tier: 'rain' })

    scope.stop()
  })
})
