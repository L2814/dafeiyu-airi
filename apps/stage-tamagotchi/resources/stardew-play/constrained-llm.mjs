/**
 * Constrained LLM Hooks (P2) for the Stardew Day Director.
 *
 * All prompts use only `user` role messages (`STARDEW_FOLD_SYSTEM=1` compatible)
 * and enforce strict enum whitelisting + timeouts with deterministic fallbacks:
 *  - planGoalsWithEnum: once per game day, pick 1..3 GOAL_IDS from the menu
 *  - arbitrateTieBreak: only when Day Director reports top-2 score gap <= 10%
 */

import { GOAL_IDS, GOALS } from './goals.mjs'

const GOAL_SET = new Set(GOAL_IDS)

function extractJsonObject(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch { return null }
}

/**
 * Once-per-day constrained planner: outputs validated GOAL_ENUM list or falls back.
 */
export async function planGoalsWithEnum({
  callModel,
  day = '',
  stateSummary = '',
  boardText = '',
  fallbackGoals = [],
  timeoutMs = 15_000,
} = {}) {
  const validFallback = fallbackGoals.filter(id => GOAL_SET.has(id)).slice(0, 3)
  if (typeof callModel !== 'function') {
    return { goals: validFallback, why: 'no-model-fallback', usedFallback: true }
  }

  const menuLines = GOAL_IDS.map(id => `${id}: ${GOALS[id].title}`).join('\n')
  const prompt = [
    `你是星露谷战略规划器。今天是 ${day || '新的一天'}。只能从下面菜单挑选 1~3 个最高优先级目标，严禁自造编号。`,
    '',
    '【可选 GOAL 菜单】',
    menuLines,
    '',
    '【当前状态摘要】',
    String(stateSummary || '').slice(0, 1100),
    '',
    '【信息板摘要】',
    String(boardText || '无').slice(0, 600),
    '',
    '只输出严格 JSON（不要解释文字）：{"goals":["GOAL_ID_1","GOAL_ID_2"],"why":"一句理由"}',
  ].join('\n')

  let timer = null
  try {
    const raw = await Promise.race([
      callModel([{ role: 'user', content: prompt }]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('planner-timeout')), timeoutMs) }),
    ])
    const parsed = extractJsonObject(raw)
    const picked = Array.isArray(parsed?.goals)
      ? [...new Set(parsed.goals.map(x => String(x || '').trim()).filter(id => GOAL_SET.has(id)))].slice(0, 3)
      : []
    if (picked.length === 0) {
      return { goals: validFallback, why: 'invalid-enum-fallback', usedFallback: true }
    }
    return { goals: picked, why: String(parsed?.why || '').slice(0, 120), usedFallback: false }
  } catch (err) {
    return { goals: validFallback, why: `error-fallback:${String(err?.message || err).slice(0, 60)}`, usedFallback: true }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Abnormal tie-breaker: invoked ONLY when top-2 feasible goals are within 10% score.
 */
export async function arbitrateTieBreak({
  callModel,
  stateSummary = '',
  candidates = [],
  timeoutMs = 10_000,
} = {}) {
  const top = Array.isArray(candidates) ? candidates.slice(0, 3) : []
  if (top.length === 0) return { goalId: null, usedFallback: true }
  const defaultId = top[0].goalId
  if (top.length === 1 || typeof callModel !== 'function') {
    return { goalId: defaultId, usedFallback: true }
  }

  const allowed = new Set(top.map(c => c.goalId))
  const optionsText = top.map(c => `- ${c.goalId} (score=${c.score}): ${c.title} -> ${c.reason}`).join('\n')
  const prompt = [
    '当前有多个可执行目标得分接近，请只选 1 个最值得现在立刻执行的目标 ID：',
    optionsText,
    '',
    `现状：${String(stateSummary || '').slice(0, 500)}`,
    '只输出单个 GOAL_ID（例如 UPGRADE_PICKAXE），不要多余文字。',
  ].join('\n')

  let timer = null
  try {
    const raw = await Promise.race([
      callModel([{ role: 'user', content: prompt }]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('tiebreak-timeout')), timeoutMs) }),
    ])
    const cleaned = String(raw || '').trim()
    const match = top.find(c => cleaned === c.goalId || cleaned.includes(c.goalId))
    if (match && allowed.has(match.goalId)) {
      return { goalId: match.goalId, usedFallback: false }
    }
    return { goalId: defaultId, usedFallback: true }
  } catch {
    return { goalId: defaultId, usedFallback: true }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
