import { describe, expect, it } from 'vitest'
import { createLoopBreaker } from './loop-breaker.mjs'

const tool = (name: string) => ({ type: 'function', function: { name } })

describe('Loop Breaker (replays of real 2026-12-03 trace loops)', () => {
  it('stops the fsm_morning_chores NEED_HAY x42 loop after the 2nd PARTIAL', () => {
    const b = createLoopBreaker()
    let executed = 0
    let turn = 900
    for (let i = 0; i < 42; i++) {
      b.beginTurn(turn)
      if (b.allow('fsm_morning_chores', turn).ok) {
        executed++
        b.record({ fsm: 'fsm_morning_chores', status: 'PARTIAL', code: 'NEED_HAY', turn })
      }
      turn++
    }
    // 42 turns: run 2, cool 5, run 2, cool 5 ... => far fewer than 42
    expect(executed).toBeLessThanOrEqual(12)
    b.beginTurn(902)
    const fresh = createLoopBreaker()
    fresh.beginTurn(1)
    fresh.allow('fsm_morning_chores', 1)
    fresh.record({ fsm: 'fsm_morning_chores', status: 'PARTIAL', code: 'NEED_HAY', turn: 1 })
    fresh.beginTurn(2)
    fresh.allow('fsm_morning_chores', 2)
    const r = fresh.record({ fsm: 'fsm_morning_chores', status: 'PARTIAL', code: 'NEED_HAY', turn: 2 })
    expect(r.cooldownStarted).toBe(true)
    expect(fresh.isCooling('fsm_morning_chores', 3)).toBe(true)
    expect(fresh.filterTools([tool('fsm_morning_chores'), tool('fsm_fishing')], 3).map(t => t.function.name)).toEqual(['fsm_fishing'])
    expect(fresh.cockpitNote(3)).toContain('fsm_morning_chores: [COOLDOWN')
    expect(fresh.isCooling('fsm_morning_chores', 8)).toBe(false)
  })

  it('caps calls of the same FSM within a single turn', () => {
    const b = createLoopBreaker({ maxPerTurn: 2 })
    b.beginTurn(5)
    expect(b.allow('fsm_ship_and_tidy').ok).toBe(true)
    expect(b.allow('fsm_ship_and_tidy').ok).toBe(true)
    expect(b.allow('fsm_ship_and_tidy').ok).toBe(false)
    b.beginTurn(6)
    expect(b.allow('fsm_ship_and_tidy').ok).toBe(true)
  })

  it('DONE resets the streak and different codes do not chain', () => {
    const b = createLoopBreaker()
    b.record({ fsm: 'fsm_farm_plot', status: 'BLOCKED', code: 'NO_LIVE_DIFF', turn: 1 })
    b.record({ fsm: 'fsm_farm_plot', status: 'DONE', code: 'FARM_PLOT_VERIFIED', turn: 2 })
    expect(b.record({ fsm: 'fsm_farm_plot', status: 'BLOCKED', code: 'NO_LIVE_DIFF', turn: 3 }).cooldownStarted).toBe(false)
    expect(b.record({ fsm: 'fsm_farm_plot', status: 'BLOCKED', code: 'PAVE_ZERO_TILES', turn: 4 }).cooldownStarted).toBe(false)
  })

  it('STATE_UNAVAILABLE x147 across FSMs => backoff 5s/10s then waitForGame, never cools the FSM', () => {
    const b = createLoopBreaker()
    const fsms = ['fsm_farm_plot', 'fsm_smelt_and_machines', 'fsm_sprinkler_upgrade']
    const results = []
    for (let i = 0; i < 147; i++) {
      results.push(b.record({ fsm: fsms[i % 3], status: 'BLOCKED', code: 'STATE_UNAVAILABLE', turn: i }))
    }
    expect(results[0].backoffMs).toBe(5000)
    expect(results[1].backoffMs).toBe(10000)
    expect(results[2].waitForGame).toBe(true)
    // every 3rd consecutive system failure escalates to waitForGame; no call is free of delay
    expect(results.every(r => r.backoffMs > 0 || r.waitForGame)).toBe(true)
    expect(b.isCooling('fsm_farm_plot', 148)).toBe(false)
  })
})
