/**
 * Stage D-2 (P2 / §5.2) — Tiered model capability registry & deterministic task router.
 *
 * Security boundary:
 *   Model routing chooses cost/latency/capability tiers ONLY.
 *   Authorization and privacy boundaries are ALWAYS enforced by deterministic code (`policy.mjs` / `governance.mjs`).
 */

export const MODEL_TIERS = Object.freeze(['local', 'flash', 'reasoning'])
export const TASK_KINDS = Object.freeze([
  'classify',
  'extract',
  'intent',
  'chat',
  'plan_simple',
  'tool_standard',
  'plan_complex',
  'code_analysis',
  'multi_agent',
  'diagnose',
])

const TIER_SET = new Set(MODEL_TIERS)

const TASK_TIER_PREFERENCES = Object.freeze({
  classify: Object.freeze(['local', 'flash', 'reasoning']),
  extract: Object.freeze(['local', 'flash', 'reasoning']),
  intent: Object.freeze(['local', 'flash', 'reasoning']),
  chat: Object.freeze(['flash', 'reasoning', 'local']),
  plan_simple: Object.freeze(['flash', 'reasoning', 'local']),
  tool_standard: Object.freeze(['flash', 'reasoning']),
  plan_complex: Object.freeze(['reasoning', 'flash']),
  code_analysis: Object.freeze(['reasoning', 'flash']),
  multi_agent: Object.freeze(['reasoning', 'flash']),
  diagnose: Object.freeze(['reasoning', 'flash']),
})

function numOr(val, fallback) {
  const n = Number(val)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function unitOrNull(val) {
  if (val === null || val === undefined) return null
  const n = Number(val)
  if (!Number.isFinite(n)) return null
  return Math.min(1, Math.max(0, n))
}

/**
 * Validate and normalize one model capability profile.
 */
export function registerModelProfile(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('registerModelProfile: input must be an object')
  }
  const id = String(input.id ?? '').trim()
  if (!id) throw new TypeError('registerModelProfile: id is required')
  if (!TIER_SET.has(input.tier)) {
    throw new TypeError(`registerModelProfile: invalid tier "${String(input.tier)}"`)
  }
  return Object.freeze({
    id,
    tier: input.tier,
    provider: String(input.provider || 'custom').trim(),
    contextWindow: Math.max(1024, Math.floor(numOr(input.contextWindow, 32_768))),
    supportsTools: Boolean(input.supportsTools),
    supportsVision: Boolean(input.supportsVision),
    costPer1kInput: numOr(input.costPer1kInput, 0),
    costPer1kOutput: numOr(input.costPer1kOutput, 0),
    avgLatencyMs: Math.round(numOr(input.avgLatencyMs, 0)),
    toolSuccessRate: unitOrNull(input.toolSuccessRate),
    taskSuccessRate: unitOrNull(input.taskSuccessRate),
    measured: Boolean(input.measured),
    measuredAt: typeof input.measuredAt === 'string' && input.measuredAt ? input.measuredAt : null,
    benchmarkSource: typeof input.benchmarkSource === 'string' && input.benchmarkSource
      ? input.benchmarkSource
      : (input.measured ? 'benchmark' : 'default_placeholder'),
    enabled: input.enabled !== false,
  })
}

/**
 * Create a Map-backed model registry.
 */
export function createModelRegistry(profiles = []) {
  const map = new Map()
  for (const p of profiles) {
    const norm = registerModelProfile(p)
    map.set(norm.id, norm)
  }
  return map
}

/**
 * Default placeholder catalog illustrating the 3-tier pool without fabricating benchmark numbers.
 * All entries start with `measured: false` until real benchmark results are recorded.
 */
export function createDefaultModelRegistry() {
  return createModelRegistry([
    {
      id: 'local-small-router',
      tier: 'local',
      provider: 'local',
      contextWindow: 8192,
      supportsTools: false,
      supportsVision: false,
      costPer1kInput: 0,
      costPer1kOutput: 0,
      avgLatencyMs: 0,
      measured: false,
    },
    {
      id: 'cloud-flash-default',
      tier: 'flash',
      provider: 'cloud',
      contextWindow: 128_000,
      supportsTools: true,
      supportsVision: true,
      costPer1kInput: 0,
      costPer1kOutput: 0,
      avgLatencyMs: 0,
      measured: false,
    },
    {
      id: 'cloud-reasoning-default',
      tier: 'reasoning',
      provider: 'cloud',
      contextWindow: 200_000,
      supportsTools: true,
      supportsVision: true,
      costPer1kInput: 0,
      costPer1kOutput: 0,
      avgLatencyMs: 0,
      measured: false,
    },
  ])
}

/**
 * Record measured benchmark metrics for a registered model profile.
 */
export function recordModelBenchmark(registry, modelId, metrics = {}) {
  if (!(registry instanceof Map)) {
    throw new TypeError('recordModelBenchmark: registry must be a Map')
  }
  const existing = registry.get(String(modelId ?? ''))
  if (!existing) {
    return { ok: false, error: 'model_not_found' }
  }
  const updated = registerModelProfile({
    ...existing,
    costPer1kInput: metrics.costPer1kInput ?? existing.costPer1kInput,
    costPer1kOutput: metrics.costPer1kOutput ?? existing.costPer1kOutput,
    avgLatencyMs: metrics.avgLatencyMs ?? existing.avgLatencyMs,
    toolSuccessRate: metrics.toolSuccessRate ?? existing.toolSuccessRate,
    taskSuccessRate: metrics.taskSuccessRate ?? existing.taskSuccessRate,
    measured: true,
    measuredAt: typeof metrics.measuredAt === 'string' && metrics.measuredAt
      ? metrics.measuredAt
      : new Date().toISOString(),
    benchmarkSource: String(metrics.benchmarkSource || 'local_benchmark'),
  })
  registry.set(updated.id, updated)
  return { ok: true, profile: updated }
}

function estimateCost(profile, estInputTokens, estOutputTokens) {
  const inCost = (numOr(estInputTokens, 1000) / 1000) * profile.costPer1kInput
  const outCost = (numOr(estOutputTokens, 500) / 1000) * profile.costPer1kOutput
  return Number((inCost + outCost).toFixed(6))
}

/**
 * Deterministically route a task request to the best eligible model + fallback chain.
 * Never grants or modifies security permissions.
 */
export function routeModelForTask(req = {}, registry) {
  const reg = registry instanceof Map ? registry : createDefaultModelRegistry()
  const taskKind = String(req.taskKind || 'chat').trim()
  const preferredTiers = TASK_TIER_PREFERENCES[taskKind] || TASK_TIER_PREFERENCES.chat
  const estInputTokens = numOr(req.estInputTokens, 1000)
  const estOutputTokens = numOr(req.estOutputTokens, 500)
  const requiresTools = Boolean(req.requiresTools)
  const requiresVision = Boolean(req.requiresVision)
  const minContextWindow = numOr(req.minContextWindow, 0)
  const maxLatencyMs = req.maxLatencyMs !== undefined ? numOr(req.maxLatencyMs, 0) : null
  const minToolSuccessRate = req.minToolSuccessRate !== undefined ? unitOrNull(req.minToolSuccessRate) : null

  const candidates = []
  for (const profile of reg.values()) {
    if (!profile.enabled) continue
    const tierRank = preferredTiers.indexOf(profile.tier)
    if (tierRank === -1) continue
    if (requiresTools && !profile.supportsTools) continue
    if (requiresVision && !profile.supportsVision) continue
    if (minContextWindow > 0 && profile.contextWindow < minContextWindow) continue
    if (maxLatencyMs !== null && profile.measured && profile.avgLatencyMs > maxLatencyMs) continue
    if (minToolSuccessRate !== null && profile.measured && profile.toolSuccessRate !== null && profile.toolSuccessRate < minToolSuccessRate) continue

    candidates.push({
      profile,
      tierRank,
      estimatedCost: estimateCost(profile, estInputTokens, estOutputTokens),
    })
  }

  candidates.sort((a, b) => {
    if (a.tierRank !== b.tierRank) return a.tierRank - b.tierRank
    // Prefer measured profiles over unmeasured placeholders inside the same tier.
    if (a.profile.measured !== b.profile.measured) return a.profile.measured ? -1 : 1
    if (a.profile.measured && b.profile.measured) {
      const aScore = a.profile.taskSuccessRate ?? -1
      const bScore = b.profile.taskSuccessRate ?? -1
      if (aScore !== bScore) return bScore - aScore
    }
    if (a.estimatedCost !== b.estimatedCost) return a.estimatedCost - b.estimatedCost
    if (a.profile.avgLatencyMs !== b.profile.avgLatencyMs) return a.profile.avgLatencyMs - b.profile.avgLatencyMs
    return a.profile.id.localeCompare(b.profile.id)
  })

  if (candidates.length === 0) {
    return {
      ok: false,
      error: 'no_eligible_model',
      taskKind,
      preferredTiers,
      selected: null,
      fallbackChain: [],
      authorizationNote: 'enforced_by_policy_not_model',
    }
  }

  return {
    ok: true,
    taskKind,
    preferredTiers,
    selected: candidates[0].profile,
    estimatedCost: candidates[0].estimatedCost,
    fallbackChain: candidates.slice(1).map(c => c.profile.id),
    authorizationNote: 'enforced_by_policy_not_model',
  }
}

/**
 * Evaluate a list of routing test cases and produce a structured summary table.
 */
export function evaluateRoutingTable(cases = [], registry) {
  const rows = cases.map((c, idx) => {
    const decision = routeModelForTask(c, registry)
    return {
      taskId: String(c.taskId || `case_${idx + 1}`),
      taskKind: decision.taskKind,
      ok: decision.ok,
      selectedModel: decision.selected ? decision.selected.id : null,
      tier: decision.selected ? decision.selected.tier : null,
      measured: decision.selected ? decision.selected.measured : false,
      estimatedCost: decision.ok ? decision.estimatedCost : null,
      avgLatencyMs: decision.selected ? decision.selected.avgLatencyMs : null,
      toolSuccessRate: decision.selected ? decision.selected.toolSuccessRate : null,
      taskSuccessRate: decision.selected ? decision.selected.taskSuccessRate : null,
      fallbackChain: decision.fallbackChain,
      error: decision.ok ? null : decision.error,
    }
  })
  const matched = rows.filter(r => r.ok).length
  const measuredCount = rows.filter(r => r.measured).length
  return {
    total: rows.length,
    matched,
    unmatched: rows.length - matched,
    measuredCount,
    authorizationNote: 'enforced_by_policy_not_model',
    rows,
  }
}

export function formatRoutingTableMarkdown(report) {
  const lines = [
    '| Task ID | Kind | Model | Tier | Measured | Est. Cost | Latency (ms) | Tool Rate | Task Rate | Fallback |',
    '|---|---|---|---|---|---:|---:|---:|---:|---|',
  ]
  for (const r of report.rows || []) {
    const cost = r.estimatedCost === null ? '-' : r.estimatedCost.toFixed(6)
    const lat = r.avgLatencyMs === null ? '-' : String(r.avgLatencyMs)
    const toolR = r.toolSuccessRate === null ? '-' : `${(r.toolSuccessRate * 100).toFixed(1)}%`
    const taskR = r.taskSuccessRate === null ? '-' : `${(r.taskSuccessRate * 100).toFixed(1)}%`
    const fb = r.fallbackChain?.length ? r.fallbackChain.join(' -> ') : '-'
    lines.push(`| ${r.taskId} | ${r.taskKind} | ${r.selectedModel || 'NONE'} | ${r.tier || '-'} | ${r.measured ? 'yes' : 'no'} | ${cost} | ${lat} | ${toolR} | ${taskR} | ${fb} |`)
  }
  return lines.join('\n')
}
