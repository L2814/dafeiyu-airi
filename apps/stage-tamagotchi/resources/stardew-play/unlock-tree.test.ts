import { describe, expect, it } from 'vitest'
import { computeNextUnlocks, formatUnlockBanner, parseAnchorsJson, parseUnlocksJson } from './unlock-tree.mjs'

describe('unlock-tree & dynamic anchors parsing', () => {
  it('parses ANCHORS_JSON and UNLOCKS_JSON lines cleanly', () => {
    const a = parseAnchorsJson('摘要行\nANCHORS_JSON={"saveId":"01_457602343","mailbox":{"x":68,"y":16},"chestTiles":[{"x":69,"y":17}]}')
    expect(a?.mailbox).toEqual({ x: 68, y: 16 })
    expect(a?.chestTiles).toHaveLength(1)

    const u = parseUnlocksJson('摘要行\nUNLOCKS_JSON={"totalDays":5,"timeOfDay":800,"raining":false,"hasFishingRod":false,"hasWeapon":false,"ccUnlocked":false,"scarecrowRecipeKnown":false,"farmingLevel":0}')
    expect(u?.totalDays).toBe(5)
    expect(u?.ccUnlocked).toBe(false)
  })

  it('orders Spring 5 sunny unlock dependencies properly', () => {
    const next = computeNextUnlocks({
      totalDays: 5,
      timeOfDay: 830,
      raining: false,
      unreadMail: 1,
      mailbox: { x: 68, y: 16 },
      hasFishingRod: false,
      hasWeapon: false,
      ccUnlocked: false,
      scarecrowRecipeKnown: false,
      farmingLevel: 0,
    })
    expect(next.map(x => x.id)).toEqual(['read_mail', 'willy_rod', 'cc_unlock', 'mine_sword', 'scarecrow_recipe'])
    expect(formatUnlockBanner({ totalDays: 5, timeOfDay: 830, raining: false, hasFishingRod: false })).toContain('Beach')
  })

  it('skips cc_unlock on rainy days or outside 08:00-13:00', () => {
    const rainy = computeNextUnlocks({ totalDays: 5, timeOfDay: 900, raining: true, ccUnlocked: false, hasFishingRod: true, hasWeapon: true })
    expect(rainy.some(x => x.id === 'cc_unlock')).toBe(false)
    const late = computeNextUnlocks({ totalDays: 5, timeOfDay: 1400, raining: false, ccUnlocked: false, hasFishingRod: true, hasWeapon: true })
    expect(late.some(x => x.id === 'cc_unlock')).toBe(false)
  })
})
