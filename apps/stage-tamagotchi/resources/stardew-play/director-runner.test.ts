import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { arbitrateTieBreak, planGoalsWithEnum } from './constrained-llm.mjs'
import { createDayDirector, createGoalLedger, DEFAULT_POLICY_PATH } from './day-director.mjs'
import { appendDayReport, createDayStats, runDirectorStep } from './director-runner.mjs'
import { FSM_STATUS } from './fsm-skills.mjs'
import { createLoopBreaker } from './loop-breaker.mjs'
import { runOfflineCoach, validatePolicyByReplay } from './offline-coach.mjs'

const dirs: string[] = []
function makeTempDir() {
  const d = mkdtempSync(join(tmpdir(), 'stardew-director-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Constrained LLM Hooks (P2), Director Runner (P1), and Offline Coach (P3)', () => {
  it('falls back cleanly when planner returns garbage, invalid enum, or times out', async () => {
    const garbage = await planGoalsWithEnum({
      callModel: async () => 'NOT_JSON_AT_ALL',
      day: '1-春-5',
      fallbackGoals: ['MORNING_CHORES', 'MINE_IRON_40'],
    })
    expect(garbage.usedFallback).toBe(true)
    expect(garbage.goals).toEqual(['MORNING_CHORES', 'MINE_IRON_40'])

    const fakeEnum = await planGoalsWithEnum({
      callModel: async () => '{"goals":["INVENTED_GOAL_XYZ","BUY_MILK_PAIL"],"why":"test"}',
      day: '1-春-5',
      fallbackGoals: ['MORNING_CHORES'],
    })
    expect(fakeEnum.usedFallback).toBe(false)
    expect(fakeEnum.goals).toEqual(['BUY_MILK_PAIL'])

    const timeout = await planGoalsWithEnum({
      callModel: () => new Promise(() => {}),
      timeoutMs: 20,
      fallbackGoals: ['FISH_FOR_GOLD'],
    })
    expect(timeout.usedFallback).toBe(true)
    expect(timeout.goals).toEqual(['FISH_FOR_GOLD'])
  })

  it('arbitrateTieBreak accepts valid enum and falls back to top candidate on invalid reply', async () => {
    const cands = [
      { goalId: 'MINE_IRON_40', score: 80, title: 'A', reason: 'r1' },
      { goalId: 'FISH_FOR_GOLD', score: 78, title: 'B', reason: 'r2' },
    ]
    const valid = await arbitrateTieBreak({ callModel: async () => 'FISH_FOR_GOLD', candidates: cands })
    expect(valid.goalId).toBe('FISH_FOR_GOLD')
    expect(valid.usedFallback).toBe(false)

    const bad = await arbitrateTieBreak({ callModel: async () => 'WHO_KNOWS', candidates: cands })
    expect(bad.goalId).toBe('MINE_IRON_40')
    expect(bad.usedFallback).toBe(true)
  })

  it('runs a full simulated day via runDirectorStep even when planner LLM fails, and logs day-report.jsonl', async () => {
    const dir = makeTempDir()
    const ledger = createGoalLedger({ persistFile: join(dir, 'goal-ledger.json') })
    const director = createDayDirector({ ledger })
    const breaker = createLoopBreaker()
    const ctx: Record<string, unknown> = { morningDoneToday: false, scarecrowPlaced: true }
    const dayStats = createDayStats('1-春-8', 1500)
    let plannedGoals: string[] = []

    const schedule = [
      { h: '06:30', energy: '270/270' },
      { h: '10:30', energy: '230/270' },
      { h: '22:30', energy: '20/270' },
    ]
    for (let i = 0; i < schedule.length; i++) {
      const s = schedule[i]
      const res = await runDirectorStep({
        turn: i + 1,
        stateText: `时间：第 1 年 春 8 日 ${s.h}\n地点：Farm\n天气：晴天\n金钱：1500g\n体力：${s.energy}\n背包空位：12\n## 背包\n0: 铜十字镐\n1: 玻璃纤维棒`,
        director,
        breaker,
        ctx,
        dayStats,
        plannedGoals,
        callPlannerModel: async () => { throw new Error('proxy-down') },
        runFsm: async (fsm) => ({
          text: `[FSM:${fsm}] DONE`,
          isError: false,
          fsmResult: { fsm, status: FSM_STATUS.DONE, code: 'OK', beforeAfter: fsm === 'fsm_end_day_sleep' ? '金币 1500g -> 2150g' : undefined },
        }),
      })
      plannedGoals = res.plannedGoals
      expect(res.idle).toBe(false)
    }

    appendDayReport(dir, dayStats)
    const lines = readFileSync(join(dir, 'day-report.jsonl'), 'utf8').trim().split(/\r?\n/)
    expect(lines).toHaveLength(1)
    const report = JSON.parse(lines[0])
    expect(report.day).toBe('1-春-8')
    expect(report.completedGoals[0]).toBe('MORNING_CHORES')
    expect(report.completedGoals).toContain('END_DAY_SLEEP')
    expect(report.goldEnd).toBe(2150)
    expect(report.llmCalls).toBe(1) // only 1 planner attempt for the whole day
  })

  it('offline coach adjusts weights within bounds with backup + replay validation', () => {
    const dir = makeTempDir()
    const policyCopy = join(dir, 'director-policy.json')
    writeFileSync(policyCopy, readFileSync(DEFAULT_POLICY_PATH, 'utf8'))
    writeFileSync(join(dir, 'day-report.jsonl'), [
      JSON.stringify({ day: '1-春-1', completedGoals: ['FISH_FOR_GOLD', 'FISH_FOR_GOLD'], failedGoals: ['BUILD_SILO:SHORT', 'BUILD_SILO:SHORT', 'BUILD_SILO:SHORT'] }),
    ].join('\n'))

    const res = runOfflineCoach({ boardDir: dir, policyPath: policyCopy, dryRun: false })
    expect(res.updated).toBe(true)
    expect(res.rolledBack).toBe(false)
    expect(existsSync(res.backupPath!)).toBe(true)
    const updated = JSON.parse(readFileSync(policyCopy, 'utf8'))
    expect(validatePolicyByReplay(updated).ok).toBe(true)
    expect(updated.goalWeights.BUILD_SILO).toBeLessThan(75)
    expect(updated.goalWeights.FISH_FOR_GOLD).toBeGreaterThan(56)
  })
})
