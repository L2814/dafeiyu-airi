/**
 * Director Runtime Stepper & Daily Report Logger (P1 + P2 + P3).
 *
 * Separates deterministic Day Director execution from stdio/MCP boilerplate so
 * full-day simulations and failure fallbacks run cleanly in Vitest.
 */

import { join } from 'node:path'
import { appendRotatingJsonl } from '../game-core/log-rotate.mjs'
import { arbitrateTieBreak, planGoalsWithEnum } from './constrained-llm.mjs'
import { parseStardewState } from './fsm-skills.mjs'

export function appendDayReport(boardDir, report) {
  if (!boardDir || !report) return
  try {
    appendRotatingJsonl(join(boardDir, 'day-report.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...report }))
  } catch { /* best effort telemetry */ }
}

export function createDayStats(day, gold = 0) {
  return {
    day,
    goldStart: gold,
    goldEnd: gold,
    completedGoals: [],
    failedGoals: [],
    fsmStatusCounts: {},
    cooldowns: 0,
    llmCalls: 0,
    steps: 0,
  }
}

/**
 * Executes one deterministic Director turn:
 *  1. Optional once-per-day enum planner call (never blocks on error/garbage)
 *  2. Day Director scores feasible goals (respecting LoopBreaker & cross-day ledger)
 *  3. Optional tie-break LLM call ONLY if top-2 feasible goals are within threshold
 *  4. Executes chosen FSM skill and updates ledger, breaker, flags, and dayStats
 */
export async function runDirectorStep({
  turn,
  stateText,
  boardText = '',
  director,
  breaker,
  ctx,
  dayStats,
  plannedGoals = [],
  callPlannerModel = null,
  callTieBreakModel = null,
  runFsm,
} = {}) {
  const parsed = parseStardewState(stateText)
  breaker.beginTurn(turn)

  // 1. Optional once-per-day enum planning
  let nextPlannedGoals = plannedGoals
  let planResult = null
  if (ctx.plannedDay !== parsed.day) {
    ctx.plannedDay = parsed.day
    const pre = director.scoreGoals(parsed, ctx, { breaker, turn })
    const fallbackIds = pre.candidates.slice(0, 3).map(c => c.goalId)
    planResult = await planGoalsWithEnum({
      callModel: callPlannerModel,
      day: parsed.day,
      stateSummary: stateText.slice(0, 1100),
      boardText,
      fallbackGoals: fallbackIds,
    })
    nextPlannedGoals = planResult.goals
    if (typeof callPlannerModel === 'function') dayStats.llmCalls++
  }

  // 2. Score goals
  let decision = director.selectNextAction(parsed, ctx, {
    breaker,
    turn,
    plannedGoals: nextPlannedGoals,
  })

  // 3. Optional tie-break arbitration
  if (decision.tieBreakNeeded && typeof callTieBreakModel === 'function' && decision.topCandidates.length >= 2) {
    dayStats.llmCalls++
    const arb = await arbitrateTieBreak({
      callModel: callTieBreakModel,
      stateSummary: `时间:${parsed.timeStr} 金币:${parsed.gold}g 体力:${parsed.energy}/${parsed.energyMax} 空位:${parsed.freeSlots}`,
      candidates: decision.topCandidates,
    })
    if (arb.goalId) {
      decision = director.selectNextAction(parsed, ctx, {
        breaker,
        turn,
        plannedGoals: nextPlannedGoals,
        overrideGoalId: arb.goalId,
      })
    }
  }

  if (!decision.action) {
    return {
      idle: true,
      parsed,
      plannedGoals: nextPlannedGoals,
      planResult,
      decision,
      fsmOut: null,
    }
  }

  const chosen = decision.action
  const gate = breaker.allow(chosen.fsm, turn)
  if (!gate.ok) {
    return {
      idle: true,
      parsed,
      plannedGoals: nextPlannedGoals,
      planResult,
      decision,
      fsmOut: { text: gate.reason, isError: true },
    }
  }

  const fsmOut = await runFsm(chosen.fsm, chosen.args, parsed)
  const fsr = fsmOut?.fsmResult || { fsm: chosen.fsm, status: fsmOut?.isError ? 'BLOCKED' : 'DONE', code: fsmOut?.isError ? 'ERROR' : 'OK' }
  const brk = breaker.record({ fsm: fsr.fsm, status: fsr.status, code: fsr.code, turn })

  dayStats.steps++
  const afterGoldM = String(fsr.beforeAfter || '').match(/金币\s*\d+\s*g\s*->\s*(\d+)\s*g/i)
  dayStats.goldEnd = afterGoldM ? Number(afterGoldM[1]) : parsed.gold
  dayStats.fsmStatusCounts[fsr.status] = (dayStats.fsmStatusCounts[fsr.status] || 0) + 1
  if (brk.cooldownStarted) dayStats.cooldowns++

  const completed = fsr.status === 'DONE'
  director.recordOutcome({
    goalId: chosen.goalId,
    status: fsr.status,
    code: fsr.code,
    day: parsed.day,
    completed,
  })

  if (completed) {
    if (!dayStats.completedGoals.includes(chosen.goalId)) dayStats.completedGoals.push(chosen.goalId)
    if (chosen.goalId === 'MORNING_CHORES' || fsr.fsm === 'fsm_morning_chores') ctx.morningDoneToday = true
    if (chosen.goalId === 'FORAGE_AND_CC') ctx.foragedToday = true
    if (chosen.goalId === 'CLEAR_FARM_ZONE') ctx.farmCleanDoneToday = true
    if (chosen.goalId === 'SMELT_CYCLE') ctx.machinesCycledToday = true
    if (chosen.goalId === 'SOCIAL_FESTIVAL_GIFT') ctx.socialCheckedToday = true
    if (chosen.goalId === 'BUILD_PLOT_CROP') ctx.plotBuiltToday = true
    if (chosen.goalId === 'PAVE_MAIN_PATH') ctx.pathPavedToday = true
    if (chosen.goalId === 'QUALITY_SPRINKLER_GRID') ctx.sprinklerUpgradedToday = true
    if (chosen.goalId === 'REARRANGE_MACHINES') ctx.machinesRearrangedToday = true
  } else {
    dayStats.failedGoals.push(`${chosen.goalId}:${fsr.code}`)
  }

  return {
    idle: false,
    parsed,
    plannedGoals: nextPlannedGoals,
    planResult,
    decision,
    fsmOut,
    fsr,
    brk,
  }
}
