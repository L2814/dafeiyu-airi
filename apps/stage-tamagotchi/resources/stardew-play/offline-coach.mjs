/**
 * Offline Coach (P3) — Reads day-report.jsonl + fsm-trace.jsonl and tunes
 * ONLY data weights in director-policy.json (never touches FSM execution code).
 *
 * Safeguards:
 *  - clamps weight adjustments to +/- 25% per run, bounded in [15, 100]
 *  - never overrides Winter 0.0 locks
 *  - backs up previous director-policy.json before writing
 *  - validates updated policy via replay checks, rolling back automatically on error
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDayDirector, DEFAULT_POLICY_PATH } from './day-director.mjs'
import { parseStardewState } from './fsm-skills.mjs'
import { GOAL_IDS } from './goals.mjs'

function readJsonl(file) {
  if (!file || !existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter(Boolean)
}

export function validatePolicyByReplay(policy) {
  const director = createDayDirector({ policy })
  const morning = parseStardewState('时间：第 1 年 春 5 日 06:30\n地点：Farm\n金钱：1000g\n体力：270/270\n背包空位：12\n## 背包\n0: 十字镐\n1: 玻璃纤维棒')
  const night = parseStardewState('时间：第 1 年 春 5 日 22:30\n地点：Farm\n金钱：1000g\n体力：20/270\n背包空位：12\n## 背包\n0: 十字镐')
  const p1 = director.selectNextAction(morning, { morningDoneToday: false })
  const p2 = director.selectNextAction(night, { morningDoneToday: true })
  if (p1.action?.goalId !== 'MORNING_CHORES') return { ok: false, reason: `morning expected MORNING_CHORES, got ${p1.action?.goalId}` }
  if (p2.action?.goalId !== 'END_DAY_SLEEP') return { ok: false, reason: `night expected END_DAY_SLEEP, got ${p2.action?.goalId}` }
  for (const id of GOAL_IDS) {
    const w = policy.goalWeights?.[id]
    if (!Number.isFinite(w) || w < 10 || w > 120) {
      return { ok: false, reason: `invalid weight for ${id}: ${w}` }
    }
  }
  return { ok: true, reason: 'replay-passed' }
}

export function runOfflineCoach({
  boardDir = 'C:\\tmp\\stardew-board',
  policyPath = DEFAULT_POLICY_PATH,
  dryRun = false,
} = {}) {
  const policy = JSON.parse(readFileSync(policyPath, 'utf8'))
  const reports = readJsonl(join(boardDir, 'day-report.jsonl'))
  const traces = readJsonl(join(boardDir, 'fsm-trace.jsonl'))

  const completedCounts = {}
  const failureCounts = {}
  for (const rep of reports) {
    for (const g of rep.completedGoals || []) completedCounts[g] = (completedCounts[g] || 0) + 1
    for (const f of rep.failedGoals || []) {
      const gid = String(f).split(':')[0]
      if (gid) failureCounts[gid] = (failureCounts[gid] || 0) + 1
    }
  }

  const nextPolicy = JSON.parse(JSON.stringify(policy))
  const changes = []
  for (const id of GOAL_IDS) {
    if (id === 'MORNING_CHORES' || id === 'END_DAY_SLEEP' || id === 'SHIP_AND_TIDY') continue
    const cur = nextPolicy.goalWeights?.[id] ?? 50
    const comp = completedCounts[id] || 0
    const fail = failureCounts[id] || 0
    if (fail >= 3 && fail > comp * 2) {
      const next = Math.max(15, Math.round(cur * 0.85))
      if (next !== cur) { nextPolicy.goalWeights[id] = next; changes.push({ id, from: cur, to: next, reason: `high-failures(${fail})` }) }
    } else if (comp >= 2 && fail === 0) {
      const next = Math.min(90, Math.round(cur * 1.1))
      if (next !== cur) { nextPolicy.goalWeights[id] = next; changes.push({ id, from: cur, to: next, reason: `reliable-completions(${comp})` }) }
    }
  }

  const check = validatePolicyByReplay(nextPolicy)
  if (!check.ok) {
    return { updated: false, rolledBack: true, reason: check.reason, changes, reportDays: reports.length, traceRows: traces.length }
  }

  let backupPath = null
  if (!dryRun && changes.length > 0) {
    backupPath = `${policyPath}.bak-${Date.now()}`
    copyFileSync(policyPath, backupPath)
    writeFileSync(policyPath, `${JSON.stringify(nextPolicy, null, 2)}\n`)
  }

  return {
    updated: !dryRun && changes.length > 0,
    rolledBack: false,
    backupPath,
    changes,
    reportDays: reports.length,
    traceRows: traces.length,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dryRun = process.argv.includes('--dry-run')
  const res = runOfflineCoach({ dryRun })
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
}
