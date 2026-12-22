/**
 * Day Director (P1) — Deterministic Utility + Time-Slot + HTN + Cross-Day Ledger.
 *
 * Replaces per-turn LLM guessing with reproducible code-driven scheduling:
 *  - evaluates GOAL preconditions & completion checks from goals.mjs
 *  - applies time-slot boosts, season multipliers, and planner boosts from director-policy.json
 *  - penalizes recently failing goals and cross-day stalled goals (>= 3 days -> boost prereqs)
 *  - respects LoopBreaker cooldowns so cooled FSMs are never picked
 *  - surfaces `tieBreakNeeded` when top-2 feasible goals are within `tieBreakThreshold`
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GOAL_IDS, GOALS } from './goals.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_POLICY_PATH = join(HERE, 'director-policy.json')

export function loadDirectorPolicy(policyPath = DEFAULT_POLICY_PATH) {
  return JSON.parse(readFileSync(policyPath, 'utf8'))
}

function activeTimeSlotBoosts(hour, policy) {
  const h = Number.isFinite(hour) ? hour : 6
  for (const slot of Object.values(policy.timeSlots || {})) {
    if (h >= slot.startHour && h < slot.endHour) return slot.boosts || {}
  }
  return {}
}

export function createGoalLedger({ persistFile = '' } = {}) {
  let state = { currentDay: '', goals: {} }
  if (persistFile && existsSync(persistFile)) {
    try {
      const parsed = JSON.parse(readFileSync(persistFile, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        state = { currentDay: String(parsed.currentDay || ''), goals: parsed.goals || {} }
      }
    } catch { /* corrupt ledger resets cleanly */ }
  }

  function save() {
    if (!persistFile) return
    try {
      mkdirSync(dirname(persistFile), { recursive: true })
      writeFileSync(persistFile, JSON.stringify(state, null, 2))
    } catch { /* best effort */ }
  }

  function ensure(goalId) {
    if (!state.goals[goalId]) {
      state.goals[goalId] = {
        firstDay: '',
        lastAttemptDay: '',
        lastCompletedDay: '',
        stalledDays: 0,
        attempts: 0,
        recentFailures: 0,
        lastBlocker: '',
      }
    }
    return state.goals[goalId]
  }

  function advanceDay(day) {
    if (!day || day === state.currentDay) return
    if (state.currentDay) {
      for (const g of Object.values(state.goals)) {
        if (g.lastAttemptDay && g.lastCompletedDay !== g.lastAttemptDay && g.lastAttemptDay !== day) {
          g.stalledDays = (g.stalledDays || 0) + 1
        }
      }
    }
    state.currentDay = day
    save()
  }

  function recordOutcome({ goalId, status, code = '', day = state.currentDay, completed = false }) {
    const g = ensure(goalId)
    if (!g.firstDay && day) g.firstDay = day
    if (day) g.lastAttemptDay = day
    g.attempts = (g.attempts || 0) + 1

    if (completed || status === 'DONE') {
      g.recentFailures = 0
      g.lastBlocker = ''
      if (completed) {
        g.stalledDays = 0
        if (day) g.lastCompletedDay = day
      }
    } else {
      g.recentFailures = (g.recentFailures || 0) + 1
      g.lastBlocker = code || status
    }
    save()
  }

  function snapshot() {
    return JSON.parse(JSON.stringify(state))
  }

  return { advanceDay, recordOutcome, ensure, snapshot }
}

export function createDayDirector({
  policy = loadDirectorPolicy(),
  ledger = createGoalLedger(),
} = {}) {
  function scoreGoals(parsed, ctx = {}, { breaker = null, turn = 0, plannedGoals = [] } = {}) {
    if (parsed?.day) ledger.advanceDay(parsed.day)
    const snap = ledger.snapshot()
    const stallCfg = policy.stallPolicy || {}
    const maxStalledDays = stallCfg.maxStalledDays ?? 3
    const stallPenalty = stallCfg.stallPenalty ?? 0.45
    const prereqBoost = stallCfg.prereqBoost ?? 1.5
    const failureStep = stallCfg.failurePenaltyStep ?? 0.25
    const maxFailPenalty = stallCfg.maxFailurePenalty ?? 0.75

    const slotBoosts = activeTimeSlotBoosts(parsed?.hour ?? 6, policy)
    const seasonBoosts = (policy.seasonMultipliers || {})[parsed?.season || ''] || {}
    const weights = policy.goalWeights || {}
    const plannedSet = new Set(Array.isArray(plannedGoals) ? plannedGoals : [])

    // Collect prereq boosts from any stalled goals
    const boostedPrereqs = new Set()
    for (const id of GOAL_IDS) {
      const entry = snap.goals[id]
      if (entry && entry.stalledDays >= maxStalledDays) {
        for (const pId of GOALS[id].prereqGoals || []) boostedPrereqs.add(pId)
      }
    }

    const candidates = []
    for (const id of GOAL_IDS) {
      const goal = GOALS[id]
      if (!goal) continue
      if (goal.done(parsed, ctx)) continue
      if (!goal.precondition(parsed, ctx)) continue

      const steps = goal.plan(parsed, ctx)
      if (!Array.isArray(steps) || steps.length === 0) continue
      const firstStep = steps[0]
      if (breaker && breaker.isCooling(firstStep.fsm, turn)) continue

      const base = weights[id] ?? 50
      const timeMult = slotBoosts[id] ?? 1.0
      const seasonMult = seasonBoosts[id] ?? 1.0
      if (seasonMult <= 0) continue

      const planMult = plannedSet.has(id) ? 1.35 : 1.0
      const urgentMult = (id === 'SHIP_AND_TIDY' && (parsed?.freeSlots ?? 99) <= 3) ? 2.0 : 1.0
      const entry = snap.goals[id]
      const isStalled = Boolean(entry && entry.stalledDays >= maxStalledDays)
      const stallFactor = isStalled ? stallPenalty : (boostedPrereqs.has(id) ? prereqBoost : 1.0)
      const failCount = entry?.recentFailures || 0
      const failureFactor = Math.max(1 - maxFailPenalty, 1 - failCount * failureStep)

      const score = Number((base * timeMult * seasonMult * planMult * urgentMult * stallFactor * failureFactor).toFixed(2))
      candidates.push({
        goalId: id,
        title: goal.title,
        category: goal.category,
        score,
        fsm: firstStep.fsm,
        args: firstStep.args || {},
        reason: firstStep.reason || goal.title,
        chainLength: steps.length,
        stalled: isStalled,
        prereqBoosted: boostedPrereqs.has(id),
      })
    }

    candidates.sort((a, b) => b.score - a.score)
    const best = candidates[0] || null
    const second = candidates[1] || null
    const threshold = policy.tieBreakThreshold ?? 0.10
    const tieBreakNeeded = Boolean(
      best && second && best.score > 0 && ((best.score - second.score) / best.score) <= threshold,
    )

    return { candidates, best, tieBreakNeeded }
  }

  function selectNextAction(parsed, ctx = {}, opts = {}) {
    const scored = scoreGoals(parsed, ctx, opts)
    const chosenId = opts.overrideGoalId
      && scored.candidates.find(c => c.goalId === opts.overrideGoalId)
      ? opts.overrideGoalId
      : scored.best?.goalId
    const chosen = scored.candidates.find(c => c.goalId === chosenId) || null
    return {
      action: chosen,
      tieBreakNeeded: scored.tieBreakNeeded,
      topCandidates: scored.candidates.slice(0, 4),
    }
  }

  function recordOutcome(payload) {
    ledger.recordOutcome(payload)
  }

  return { scoreGoals, selectNextAction, recordOutcome, ledger }
}
