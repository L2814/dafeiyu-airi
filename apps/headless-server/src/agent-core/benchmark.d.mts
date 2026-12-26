export type BenchmarkCategory
  = | 'persona'
    | 'memory'
    | 'permission'
    | 'tool'
    | 'task'
    | 'recovery'
    | 'concurrency'
    | 'cost'
    | 'latency'

export const BENCHMARK_CATEGORIES: readonly BenchmarkCategory[]

export interface TraceEvent {
  ts: number
  traceId: string
  conversationHash: string
  taskId: string
  toolCallId: string
  modelRoute: string
  durationMs: number
  status: string
}

export interface BenchmarkCaseOutcome {
  ok: boolean
  toolCalls?: number
  invalidToolCalls?: number
  detail?: string
}

export interface BenchmarkCase {
  id: string
  category: BenchmarkCategory
  title: string
  convoKey?: string
  run: () => BenchmarkCaseOutcome | Promise<BenchmarkCaseOutcome>
}

export interface BenchmarkCaseResult {
  id: string
  category: BenchmarkCategory
  title: string
  ok: boolean
  durationMs: number
  toolCalls: number
  invalidToolCalls: number
  detail: string
}

export interface CategorySummary {
  total: number
  passed: number
  failed: number
  passRate: number
  totalDurationMs: number
}

export interface CoreMetrics {
  taskSuccessRate: number
  invalidToolCallRate: number
  manualInterventionRate: number
  manualInterventionSource: 'telemetry' | 'offline_deterministic_suite'
  totalToolCalls: number
  invalidToolCalls: number
}

export interface BenchmarkReport {
  schemaVersion: number
  suiteName: string
  label: string
  generatedAt: string
  totalDurationMs: number
  total: number
  passed: number
  failed: number
  passRate: number
  coreMetrics: CoreMetrics
  byCategory: Record<BenchmarkCategory, CategorySummary>
  results: BenchmarkCaseResult[]
  traces: TraceEvent[]
}

export interface BenchmarkDiff {
  regressed: boolean
  passRateDelta: number
  durationMsDelta: number
  newlyFailed: string[]
  newlyPassed: string[]
  categoryDeltas: Record<BenchmarkCategory, { baselinePassRate: number, currentPassRate: number, delta: number }>
}

export function hashConversationId(raw: unknown): string
export function buildTraceEvent(input?: Record<string, unknown>): TraceEvent
export function createFixedBenchmarkCases(): BenchmarkCase[]
export function computeCoreMetrics(results?: readonly Partial<BenchmarkCaseResult>[], telemetry?: { manualInterventions?: number, totalTasks?: number }): CoreMetrics
export function runBenchmarkSuite(options?: {
  cases?: readonly BenchmarkCase[]
  suiteName?: string
  label?: string
  now?: () => number
  telemetry?: { manualInterventions?: number, totalTasks?: number }
}): Promise<BenchmarkReport>
export function compareBenchmarkReports(baseline: Partial<BenchmarkReport>, current: Partial<BenchmarkReport>): BenchmarkDiff
export function formatBenchmarkReportMarkdown(report: BenchmarkReport, diff?: BenchmarkDiff | null): string
