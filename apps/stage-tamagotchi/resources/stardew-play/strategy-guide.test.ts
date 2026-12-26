import { describe, expect, it } from 'vitest'
import {
  buildSeasonalGuideCard,
  buildTurnGuideHint,
  checkSeedSeasonFit,
} from './strategy-guide.mjs'

describe('strategy-guide', () => {
  it('blocks seeds that cannot mature before season end and allows cross-season/feasible crops', () => {
    const tooLate = checkSeedSeasonFit({ item: '甜瓜种子', season: '夏', day: 20 })
    expect(tooLate.known).toBe(true)
    expect(tooLate.ok).toBe(false)
    expect(tooLate.reason).toContain('需 12 天')
    expect(tooLate.reason).toContain('剩余只有 8 天')

    const okMelon = checkSeedSeasonFit({ item: '甜瓜种子', season: '夏', day: 16 })
    expect(okMelon.ok).toBe(true)

    const okCorn = checkSeedSeasonFit({ item: '玉米种子', season: '夏', day: 20 })
    expect(okCorn.ok).toBe(true)

    const wrongSeason = checkSeedSeasonFit({ item: '防风草种子', season: '夏', day: 5 })
    expect(wrongSeason.known).toBe(true)
    expect(wrongSeason.ok).toBe(false)
    expect(wrongSeason.reason).toContain('春')

    const winterBlocked = checkSeedSeasonFit({ item: '小麦种子', season: '冬', day: 3 })
    expect(winterBlocked.ok).toBe(false)

    const treeSeedIgnored = checkSeedSeasonFit({ item: '橡子', season: '冬', day: 3 })
    expect(treeSeedIgnored.known).toBe(false)
    expect(treeSeedIgnored.ok).toBe(true)
  })

  it('builds a compact seasonal guide card and lean turn hint', () => {
    const card = buildSeasonalGuideCard({
      year: 1,
      season: '夏',
      dayOfSeason: 16,
      gold: 2500,
      bagSize: 12,
      unreadMail: 16,
    })
    expect(card).toContain('第1年夏16日')
    expect(card).toContain('本季剩12天')
    expect(card).toContain('SeedShop柜台蓝背包(7,18)')
    expect(card).toContain('未读信16封')
    expect(card).toContain('镰刀')
    expect(card.length).toBeLessThan(700)

    const hint = buildTurnGuideHint({
      season: '夏',
      dayOfSeason: 20,
      gold: 2400,
      bagSize: 12,
      unreadMail: 2,
      inMine: true,
    })
    expect(hint).toContain('SeedShop(7,18)')
    expect(hint).toContain('Farm(85,20)')
    expect(hint).toContain('矿洞策略')
    expect(hint).toContain('剩8天')

    const spring5Card = buildSeasonalGuideCard({
      year: 1,
      season: '春',
      dayOfSeason: 5,
      gold: 800,
      bagSize: 12,
      unreadMail: 1,
    })
    expect(spring5Card).toContain('春5+矿洞已开')
    expect(spring5Card).toContain('马龙')
    expect(spring5Card).toContain('草莓')

    const spring5Hint = buildTurnGuideHint({
      year: 1,
      season: '春',
      dayOfSeason: 6,
      gold: 800,
      bagSize: 12,
      unreadMail: 0,
      hasStrongWeapon: false,
      weakWeapon: '',
    })
    expect(spring5Hint).toContain('免费领剑')
  })
})
