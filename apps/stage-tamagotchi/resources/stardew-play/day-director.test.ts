import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDayDirector, createGoalLedger } from './day-director.mjs'
import { parseStardewState } from './fsm-skills.mjs'
import { createLoopBreaker } from './loop-breaker.mjs'

function stateFixture({
  day = '第 1 年 夏 12 日 09:30',
  gold = 2500,
  energy = '220/270',
  location = 'Farm (70, 20)',
  weather = '晴天',
  freeSlots = 12,
  bagLines = ['0: 铜十字镐', '1: 玻璃纤维棒', '2: 铁矿石 x6', '3: 煤炭 x3'],
} = {}) {
  return [
    `时间：${day}`,
    `地点：${location}`,
    `天气：${weather}`,
    `金钱：${gold}g`,
    `体力：${energy}`,
    '生命：100/100',
    `背包空位：${freeSlots}`,
    '最深矿层：50',
    '',
    '## 背包（36 格）',
    ...bagLines,
  ].join('\n')
}

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Day Director (P1 Utility + TimeSlot + HTN + Cross-Day Stall Ledger)', () => {
  it('picks MORNING_CHORES at 06:30, SHIP_AND_TIDY when bag is full, and END_DAY_SLEEP at 22:30', () => {
    const d = createDayDirector()

    const morning = parseStardewState(stateFixture({ day: '第 1 年 春 5 日 06:30' }))
    const pickMorning = d.selectNextAction(morning, { morningDoneToday: false })
    expect(pickMorning.action?.goalId).toBe('MORNING_CHORES')
    expect(pickMorning.action?.fsm).toBe('fsm_morning_chores')

    const fullBag = parseStardewState(stateFixture({ day: '第 1 年 春 5 日 14:00', freeSlots: 2 }))
    const pickShip = d.selectNextAction(fullBag, { morningDoneToday: true })
    expect(pickShip.action?.goalId).toBe('SHIP_AND_TIDY')

    const night = parseStardewState(stateFixture({ day: '第 1 年 春 5 日 22:30', energy: '20/270' }))
    const pickSleep = d.selectNextAction(night, { morningDoneToday: true })
    expect(pickSleep.action?.goalId).toBe('END_DAY_SLEEP')
  })

  it('respects season multipliers (disables seeds/scarecrow in Winter and prioritizes mining/upgrades)', () => {
    const d = createDayDirector()
    const winter = parseStardewState(stateFixture({ day: '第 1 年 冬 4 日 10:30', gold: 3500 }))
    const scored = d.scoreGoals(winter, { morningDoneToday: true, scarecrowPlaced: false })
    const ids = scored.candidates.map(c => c.goalId)
    expect(ids).not.toContain('BUY_SEASON_SEEDS')
    expect(ids).not.toContain('CRAFT_SCARECROW')
    expect(ids).toContain('UPGRADE_PICKAXE')
  })

  it('demotes goals stalled >= 3 days and boosts their prerequisite goals', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stardew-ledger-'))
    dirs.push(dir)
    const ledger = createGoalLedger({ persistFile: join(dir, 'goal-ledger.json') })
    const d = createDayDirector({ ledger })

    for (let dayNum = 1; dayNum <= 4; dayNum++) {
      ledger.advanceDay(`1-夏-${dayNum}`)
      ledger.recordOutcome({ goalId: 'BUILD_SILO', status: 'PRECHECK_FAIL', code: 'SHORT_BUILD_MATS', day: `1-夏-${dayNum}` })
    }
    ledger.advanceDay('1-夏-5')

    const st = parseStardewState(stateFixture({ day: '第 1 年 夏 5 日 10:30', gold: 1200 }))
    const scored = d.scoreGoals(st, { morningDoneToday: true, hasSilo: false })
    const silo = scored.candidates.find(c => c.goalId === 'BUILD_SILO')
    const clear = scored.candidates.find(c => c.goalId === 'CLEAR_FARM_ZONE')
    expect(silo?.stalled).toBe(true)
    expect(clear?.prereqBoosted).toBe(true)
    expect(clear!.score).toBeGreaterThan(silo!.score)
  })

  it('skips goals whose FSM is cooling in LoopBreaker', () => {
    const d = createDayDirector()
    const breaker = createLoopBreaker({ threshold: 2, cooldownTurns: 5 })
    breaker.record({ fsm: 'fsm_morning_chores', status: 'PARTIAL', code: 'NEED_HAY', turn: 1 })
    breaker.record({ fsm: 'fsm_morning_chores', status: 'PARTIAL', code: 'NEED_HAY', turn: 2 })

    const st = parseStardewState(stateFixture({ day: '第 1 年 春 5 日 07:00' }))
    const pick = d.selectNextAction(st, { morningDoneToday: false }, { breaker, turn: 3 })
    expect(pick.action?.goalId).not.toBe('MORNING_CHORES')
  })

  it('simulates a full mock day cleanly from 06:00 morning to 22:00 sleep without repeating walls', () => {
    const d = createDayDirector()
    const breaker = createLoopBreaker()
    const ctx = { morningDoneToday: false, scarecrowPlaced: true, foragedToday: false, socialCheckedToday: false, farmCleanDoneToday: false, machinesCycledToday: false }
    const hours = [6, 9, 12, 16, 19, 22]
    const trace: string[] = []

    hours.forEach((h, idx) => {
      const turn = idx + 1
      breaker.beginTurn(turn)
      const st = parseStardewState(stateFixture({
        day: `第 1 年 春 6 日 ${String(h).padStart(2, '0')}:15`,
        energy: h >= 22 ? '20/270' : '180/270',
      }))
      const pick = d.selectNextAction(st, ctx, { breaker, turn })
      expect(pick.action).toBeTruthy()
      trace.push(pick.action!.goalId)
      if (pick.action!.goalId === 'MORNING_CHORES') ctx.morningDoneToday = true
      if (pick.action!.goalId === 'FORAGE_AND_CC') ctx.foragedToday = true
      if (pick.action!.goalId === 'CLEAR_FARM_ZONE') ctx.farmCleanDoneToday = true
      if (pick.action!.goalId === 'SMELT_CYCLE') ctx.machinesCycledToday = true
      if (pick.action!.goalId === 'SOCIAL_FESTIVAL_GIFT') ctx.socialCheckedToday = true
      d.recordOutcome({ goalId: pick.action!.goalId, status: 'DONE', day: st.day, completed: true })
    })

    expect(trace[0]).toBe('MORNING_CHORES')
    expect(trace[trace.length - 1]).toBe('END_DAY_SLEEP')
  })
})
