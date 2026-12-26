export type ModelTier = 'local' | 'flash' | 'reasoning'
export type TaskKind
  = | 'classify'
    | 'extract'
    | 'intent'
    | 'chat'
    | 'plan_simple'
    | 'tool_standard'
    | 'plan_complex'
    | 'code_analysis'
    | 'multi_agent'
    | 'diagnose'

export const MODEL_TIERS: readonly ModelTier[]
export const TASK_KINDS: readonly TaskKind[]

export interface ModelProfileInput {
  id: string
  tier: ModelTier
  provider?: string
  contextWindow?: number
  supportsTools?: boolean
  supportsVision?: boolean
  costPer1kInput?: number
  costPer1kOutput?: number
  avgLatencyMs?: number
  toolSuccessRate?: number | null
  taskSuccessRate?: number | null
  measured?: boolean
  measuredAt?: string | null
  benchmarkSource?: string
  enabled?: boolean
}

export interface ModelProfile {
  readonly id: string
  readonly tier: ModelTier
  readonly provider: string
  readonly contextWindow: number
  readonly supportsTools: boolean
  readonly supportsVision: boolean
  readonly costPer1kInput: number
  readonly costPer1kOutput: number
  readonly avgLatencyMs: number
  readonly toolSuccessRate: number | null
  readonly taskSuccessRate: number | null
  readonly measured: boolean
  readonly measuredAt: string | null
  readonly benchmarkSource: string
  readonly enabled: boolean
}

export interface ModelRouteRequest {
  taskId?: string
  taskKind?: TaskKind | string
  estInputTokens?: number
  estOutputTokens?: number
  requiresTools?: boolean
  requiresVision?: boolean
  minContextWindow?: number
  maxLatencyMs?: number
  minToolSuccessRate?: number
}

export type ModelRouteDecision
  = | {
      ok: true
      taskKind: string
      preferredTiers: readonly ModelTier[]
      selected: ModelProfile
      estimatedCost: number
      fallbackChain: string[]
      authorizationNote: 'enforced_by_policy_not_model'
    }
    | {
      ok: false
      error: 'no_eligible_model'
      taskKind: string
      preferredTiers: readonly ModelTier[]
      selected: null
      fallbackChain: []
      authorizationNote: 'enforced_by_policy_not_model'
    }

export interface RoutingEvalRow {
  taskId: string
  taskKind: string
  ok: boolean
  selectedModel: string | null
  tier: ModelTier | null
  measured: boolean
  estimatedCost: number | null
  avgLatencyMs: number | null
  toolSuccessRate: number | null
  taskSuccessRate: number | null
  fallbackChain: string[]
  error: string | null
}

export interface RoutingEvalReport {
  total: number
  matched: number
  unmatched: number
  measuredCount: number
  authorizationNote: 'enforced_by_policy_not_model'
  rows: RoutingEvalRow[]
}

export function registerModelProfile(input: ModelProfileInput): ModelProfile
export function createModelRegistry(profiles?: readonly ModelProfileInput[]): Map<string, ModelProfile>
export function createDefaultModelRegistry(): Map<string, ModelProfile>
export function recordModelBenchmark(
  registry: Map<string, ModelProfile>,
  modelId: string,
  metrics?: Partial<Pick<ModelProfileInput, 'costPer1kInput' | 'costPer1kOutput' | 'avgLatencyMs' | 'toolSuccessRate' | 'taskSuccessRate' | 'measuredAt' | 'benchmarkSource'>>,
): { ok: true, profile: ModelProfile } | { ok: false, error: 'model_not_found' }
export function routeModelForTask(req?: ModelRouteRequest, registry?: Map<string, ModelProfile>): ModelRouteDecision
export function evaluateRoutingTable(cases?: readonly ModelRouteRequest[], registry?: Map<string, ModelProfile>): RoutingEvalReport
export function formatRoutingTableMarkdown(report: RoutingEvalReport): string
