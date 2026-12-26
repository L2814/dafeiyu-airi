import { describe, expect, it } from 'vitest'
import {
  detectHabitCheckIn,
  evaluateHabitTick,
  formatHabitReminderMessage,
  recordHabitCheckIn,
  type DailyHabitState,
} from './qq-habits'

function shMs(isoLocal: string): number {
  return Date.parse(`${isoLocal}+08:00`)
}

function makeDuolingo(): DailyHabitState {
  return {
    id: 'duolingo',
    name: '多邻国',
    enabled: true,
    convoType: 'private',
    convoId: 100000004,
    lightTimes: ['12:30'],
    strictStart: '21:30',
    followUpIntervalMin: 45,
    maxStrictPings: 3,
    cutoffTime: '23:00',
    streak: 0,
    totalCheckIns: 0,
  }
}

describe('qq-habits daily Duolingo supervisor', () => {
  it('fires 12:30 light reminder once, then strict pings at 21:30 and 22:15, and stops before 23:00', () => {
    let h = makeDuolingo()

    // Before 12:30 -> none
    expect(evaluateHabitTick(h, shMs('2026-12-20T12:29:00')).action).toBe('none')

    // 12:30 -> light once
    const r1 = evaluateHabitTick(h, shMs('2026-12-20T12:30:00'))
    expect(r1.action).toBe('light')
    h = r1.updatedHabit
    expect(evaluateHabitTick(h, shMs('2026-12-20T12:45:00')).action).toBe('none')

    // 21:29 -> none
    expect(evaluateHabitTick(h, shMs('2026-12-20T21:29:00')).action).toBe('none')

    // 21:30 -> strict ping #1
    const s1 = evaluateHabitTick(h, shMs('2026-12-20T21:30:00'))
    expect(s1.action).toBe('strict')
    expect(s1.pingNumber).toBe(1)
    h = s1.updatedHabit

    // 22:14 -> too soon (44m < 45m)
    expect(evaluateHabitTick(h, shMs('2026-12-20T22:14:00')).action).toBe('none')

    // 22:15 -> strict ping #2
    const s2 = evaluateHabitTick(h, shMs('2026-12-20T22:15:00'))
    expect(s2.action).toBe('strict')
    expect(s2.pingNumber).toBe(2)
    h = s2.updatedHabit

    // 23:00 -> hard cutoff (must not fire!)
    expect(evaluateHabitTick(h, shMs('2026-12-20T23:00:00')).action).toBe('none')
    expect(evaluateHabitTick(h, shMs('2026-12-20T23:30:00')).action).toBe('none')

    // Next day resets counters automatically and fires 12:30 again
    const nextNoon = evaluateHabitTick(h, shMs('2026-12-21T12:30:00'))
    expect(nextNoon.action).toBe('light')
    expect(nextNoon.updatedHabit.strictPingsSent).toBe(0)
  })

  it('tracks check-in streak accurately, suppresses remaining pings for the day, and ignores negations', () => {
    let h = makeDuolingo()
    const noon = shMs('2026-12-20T12:30:00')
    h = evaluateHabitTick(h, noon).updatedHabit

    // Negations must NOT count as check-in
    expect(detectHabitCheckIn(h, '还没打卡呢', noon)).toBe(false)
    expect(detectHabitCheckIn(h, '多邻国晚点再学', noon)).toBe(false)
    expect(detectHabitCheckIn(h, '今天好累不想学多邻国', noon)).toBe(false)

    // Explicit & short post-reminder confirmations count
    expect(detectHabitCheckIn(h, '多邻国打卡啦', noon)).toBe(true)
    expect(detectHabitCheckIn(h, '学完了', noon)).toBe(true)
    expect(detectHabitCheckIn(h, '小绿鸟刷完了！', noon)).toBe(true)

    const c1 = recordHabitCheckIn(h, shMs('2026-12-20T13:00:00'))
    expect(c1.alreadyDone).toBe(false)
    expect(c1.streak).toBe(1)
    expect(c1.totalCheckIns).toBe(1)
    h = c1.updatedHabit

    // Once checked in, 21:30 must stay silent
    expect(evaluateHabitTick(h, shMs('2026-12-20T21:30:00')).action).toBe('none')

    // Duplicate check-in same day keeps streak unchanged
    const dup = recordHabitCheckIn(h, shMs('2026-12-20T22:00:00'))
    expect(dup.alreadyDone).toBe(true)
    expect(dup.streak).toBe(1)

    // Next day check-in increments streak to 2
    const c2 = recordHabitCheckIn(h, shMs('2026-12-21T21:35:00'))
    expect(c2.streak).toBe(2)
    expect(c2.totalCheckIns).toBe(2)
    expect(formatHabitReminderMessage(c2.updatedHabit, 'light')).toContain('连续 2 天')

    // Skipping a day resets streak back to 1 while totalCheckIns continues
    const c3 = recordHabitCheckIn(c2.updatedHabit, shMs('2026-12-23T12:35:00'))
    expect(c3.streak).toBe(1)
    expect(c3.totalCheckIns).toBe(3)
  })
})
