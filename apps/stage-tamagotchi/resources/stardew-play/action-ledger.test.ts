import { describe, expect, it } from 'vitest'
import {
  captureStateSnapshot,
  diffSnapshots,
  formatReconcileBanner,
  reconcileAction,
} from './action-ledger.mjs'
import { parseStardewState } from './fsm-skills.mjs'

function snap(overrides: string) {
  return captureStateSnapshot(parseStardewState(overrides))
}

describe('action-ledger (expected vs actual reconciliation)', () => {
  it('flags false-success planting on Farm when crop count and bag items stay unchanged', () => {
    const before = snap([
      '时间：第 1 年 春 6 日 09:00',
      '地点：Farm (64, 15)',
      '金钱：500g',
      '体力：200/270',
      '背包空位：10',
      '## 作物',
      '生长中：防风草 x3',
      '## 背包（36 格）',
      '0: 土豆种子 x10',
    ].join('\n'))
    const after = snap([
      '时间：第 1 年 春 6 日 09:30',
      '地点：Farm (64, 15)',
      '金钱：500g',
      '体力：200/270',
      '背包空位：10',
      '## 作物',
      '生长中：防风草 x3',
      '## 背包（36 格）',
      '0: 土豆种子 x10',
    ].join('\n'))

    const rec = reconcileAction({ toolName: 'plant_crops', toolStatus: 'DONE', before, after })
    expect(rec.status).toBe('mismatch')
    expect(rec.pitfallReason).toContain('[对账偏差]')
    expect(rec.pitfallReason).toContain('在种=3->3')
    expect(formatReconcileBanner([rec.pitfallReason])).toContain('假成功提醒')
  })

  it('accepts planting when crop count increases or seeds are consumed', () => {
    const before = snap('时间：第 1 年 春 6 日 09:00\n地点：Farm\n金钱：500g\n体力：200/270\n背包空位：10\n## 作物\n生长中：防风草 x3\n## 背包\n0: 土豆种子 x10')
    const after = snap('时间：第 1 年 春 6 日 09:30\n地点：Farm\n金钱：500g\n体力：180/270\n背包空位：10\n## 作物\n生长中：防风草 x3\n生长中：土豆 x5\n## 背包\n0: 土豆种子 x5')

    const delta = diffSnapshots(before, after)
    expect(delta?.cropsDelta).toBe(5)
    expect(delta?.bagItemsDelta).toBe(-5)

    const rec = reconcileAction({ toolName: 'plant_crops', toolStatus: 'DONE', before, after })
    expect(rec.status).toBe('ok')
  })

  it('flags buy claiming success when neither gold nor bag items changed, and skips non-DONE or day-shift', () => {
    const before = snap('时间：第 1 年 春 6 日 10:00\n地点：SeedShop\n金钱：500g\n体力：200/270\n背包空位：10\n## 背包\n0: 十字镐')
    const same = snap('时间：第 1 年 春 6 日 10:10\n地点：SeedShop\n金钱：500g\n体力：200/270\n背包空位：10\n## 背包\n0: 十字镐')
    const nextDay = snap('时间：第 1 年 春 7 日 06:00\n地点：Farm\n金钱：500g\n体力：270/270\n背包空位：10\n## 背包\n0: 十字镐')

    expect(reconcileAction({ toolName: 'buy', toolStatus: 'DONE', before, after: same }).status).toBe('mismatch')
    expect(reconcileAction({ toolName: 'buy', toolStatus: 'BLOCKED', before, after: same }).status).toBe('skipped')
    expect(reconcileAction({ toolName: 'buy', toolStatus: 'DONE', before, after: nextDay }).status).toBe('skipped')
  })
})
