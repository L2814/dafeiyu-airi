import { describe, expect, it } from 'vitest'
import {
  daysLeftInSeason,
  estimateBagFoodEnergy,
  evaluateSeasonCrops,
  formatEconomyBoard,
  harvestsWithinDays,
} from './economy-calc.mjs'
import { parseStardewState } from './fsm-skills.mjs'

describe('economy-calc (deterministic calculator board)', () => {
  it('computes exact remaining days and multi-harvest counts', () => {
    expect(daysLeftInSeason(1)).toBe(27)
    expect(daysLeftInSeason(24)).toBe(4)
    expect(daysLeftInSeason(28)).toBe(0)

    const blueberry = { growDays: 13, regrowDays: 4 }
    expect(harvestsWithinDays(blueberry, 12)).toBe(0)
    expect(harvestsWithinDays(blueberry, 13)).toBe(1)
    expect(harvestsWithinDays(blueberry, 17)).toBe(2)
    expect(harvestsWithinDays(blueberry, 21)).toBe(3)
    expect(harvestsWithinDays(blueberry, 27)).toBe(4)
  })

  it('ranks spring crops by daily profit and excludes crops that cannot mature before season end', () => {
    const earlySpring = evaluateSeasonCrops({ season: '春', dayOfSeason: 5, gold: 1000 })
    expect(earlySpring.crops.length).toBeGreaterThanOrEqual(3)
    // Potato has 25% bonus yield and 6-day grow cycle -> beats parsnip in profit/day
    expect(earlySpring.crops[0].name).toBe('土豆')
    expect(earlySpring.crops[0].affordable).toBe(20)

    const lateSpring = evaluateSeasonCrops({ season: '春', dayOfSeason: 24, gold: 500 })
    expect(lateSpring.daysLeft).toBe(4)
    expect(lateSpring.crops.map(c => c.name)).toEqual(['防风草'])

    const tooLate = evaluateSeasonCrops({ season: '春', dayOfSeason: 26, gold: 500 })
    expect(tooLate.crops).toEqual([])
  })

  it('estimates edible energy and renders opportunity cost + deadlines', () => {
    const food = estimateBagFoodEnergy([
      { name: '奶酪', count: 2 },
      { name: '黑莓', count: 4 },
      { name: '红蘑菇', count: 3 },
      { name: '铜矿石', count: 20 },
    ])
    expect(food.totalEnergy).toBe(2 * 125 + 4 * 25)

    const parsed = parseStardewState([
      '时间：第 1 年 春 10 日 16:20',
      '地点：Farm (64, 15)',
      '天气：晴天',
      '金钱：600g',
      '体力：150/270',
      '生命：100/100',
      '背包空位：10',
      '## 作物',
      '空耕地 8 格',
      '生长中：防风草 x3',
      '## 背包（36 格）',
      '0: 十字镐',
      '1: 奶酪 x2',
    ].join('\n'))

    const board = formatEconomyBoard(parsed)
    expect(board).toContain('代码算账面板')
    expect(board).toContain('18 天')
    expect(board).toContain('土豆')
    expect(board).toContain('空耕地 **8 格**')
    expect(board).toContain('17:00 打烊')
    expect(board).toContain('合计≈400')
  })

  it('warns against buying seeds when season is ending or in winter', () => {
    const endSpring = parseStardewState('时间：第 1 年 春 26 日 10:00\n地点：Farm\n金钱：1200g\n体力：200/270\n背包空位：10')
    expect(formatEconomyBoard(endSpring)).toContain('无任何普通作物能成熟')

    const winter = parseStardewState('时间：第 1 年 冬 5 日 10:00\n地点：MineShaft\n金钱：1200g\n体力：20/270\n背包空位：10')
    const wBoard = formatEconomyBoard(winter)
    expect(wBoard).toContain('冬季室外无法种普通作物')
    expect(wBoard).toContain('下矿预警')
  })
})
