/**
 * A1-DESIGN Prototype — Background TaskRunner & TaskEnvelope reusing `agent-core/task-store.mjs`.
 *
 * Architecture invariant (single writer!):
 * - In production, HeadlessServer is the SOLE owner/writer of `PersistentTaskStore`.
 * - Companion/QQ communicates over IPC/RPC; it NEVER opens the same tasks JSON for dual-writing.
 * - Sub-agent `TaskEnvelope` enforces strict non-escalation: child tools/scopes/budget can ONLY
 *   shrink relative to parent authorization.
 * - "Tool returned ok" !== "task acceptance criterion met": independent `verify` must pass!
 */
import { PersistentTaskStore } from '../../../../headless-server/src/agent-core/task-store.mjs'

export type WorkerKind
  = | 'engineering'
    | 'browser'
    | 'desktop'
    | 'farm'
    | 'cwagent'
    | 'okm'
    | 'memory'
    | 'device'
    | 'media'

export interface TaskBudget {
  maxTokens: number
  maxDurationMs: number
  maxToolCalls: number
}

export interface TaskEnvelope {
  taskId: string
  parentTaskId?: string
  stepId: string
  worker: WorkerKind
  goal: string
  acceptanceCriteria: string[]
  allowedScopes: string[]
  allowedTools: string[]
  budget: TaskBudget
  expiresAtMs: number
}

export interface WorkerStepResult {
  ok: boolean
  summary: string
  tokensUsed: number
  toolCallsUsed: number
  artifactRef?: string
  sideEffectState?: 'none' | 'in_flight' | 'applied' | 'unknown'
  error?: string
}

export interface VerificationOutcome {
  passed: boolean
  evidence: string
}

export interface RunnerStepSpec {
  id: string
  worker: WorkerKind
  goal: string
  idempotent?: boolean
  idempotencyKey?: string
  estimatedTokens?: number
  estimatedToolCalls?: number
  acceptanceCriteria?: string[]
  allowedScopes?: string[]
  allowedTools?: string[]
  maxAttempts?: number
  execute: (envelope: TaskEnvelope, ctx?: { signal?: AbortSignal }) => Promise<WorkerStepResult>
  verify?: (result: WorkerStepResult, envelope: TaskEnvelope) => Promise<VerificationOutcome> | VerificationOutcome
}

/** Strict non-escalation TaskEnvelope builder: child permissions/budget NEVER exceed parent! */
export function buildChildTaskEnvelope(opts: {
  taskId: string
  parentTaskId?: string
  stepId: string
  worker: WorkerKind
  goal: string
  parentAllowedScopes: string[]
  parentAllowedTools: string[]
  parentBudget: TaskBudget
  requestedScopes?: string[]
  requestedTools?: string[]
  requestedBudget?: Partial<TaskBudget>
  acceptanceCriteria?: string[]
  ttlMs?: number
  nowMs?: number
}): { ok: true, envelope: TaskEnvelope } | { ok: false, error: string } {
  const nowMs = opts.nowMs ?? Date.now()
  const parentScopes = new Set(opts.parentAllowedScopes)
  const parentTools = new Set(opts.parentAllowedTools)

  const reqScopes = opts.requestedScopes ?? opts.parentAllowedScopes
  const reqTools = opts.requestedTools ?? opts.parentAllowedTools
  for (const s of reqScopes) {
    if (!parentScopes.has(s)) return { ok: false, error: `SCOPE_ESCALATION_DENIED:${s}` }
  }
  for (const t of reqTools) {
    if (!parentTools.has(t)) return { ok: false, error: `TOOL_ESCALATION_DENIED:${t}` }
  }

  const budget: TaskBudget = {
    maxTokens: Math.min(opts.parentBudget.maxTokens, Math.max(0, opts.requestedBudget?.maxTokens ?? opts.parentBudget.maxTokens)),
    maxDurationMs: Math.min(opts.parentBudget.maxDurationMs, Math.max(0, opts.requestedBudget?.maxDurationMs ?? opts.parentBudget.maxDurationMs)),
    maxToolCalls: Math.min(opts.parentBudget.maxToolCalls, Math.max(0, opts.requestedBudget?.maxToolCalls ?? opts.parentBudget.maxToolCalls)),
  }

  return {
    ok: true,
    envelope: {
      taskId: opts.taskId,
      parentTaskId: opts.parentTaskId,
      stepId: opts.stepId,
      worker: opts.worker,
      goal: opts.goal,
      acceptanceCriteria: opts.acceptanceCriteria ?? [],
      allowedScopes: [...reqScopes],
      allowedTools: [...reqTools],
      budget,
      expiresAtMs: nowMs + Math.max(1000, opts.ttlMs ?? budget.maxDurationMs),
    },
  }
}

export interface RunTaskResult {
  taskId: string
  finalState: string
  tokensUsed: number
  toolCallsUsed: number
  completedSteps: string[]
  verificationEvidence: Record<string, string>
  stoppedReason?: string
}

export class BackgroundTaskRunner {
  private readonly cancelledTasks = new Set<string>()
  private readonly executedIdempotencyKeys = new Set<string>()

  constructor(
    private readonly store: PersistentTaskStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  cancel(taskId: string): void {
    this.cancelledTasks.add(taskId)
  }

  async runTask(opts: {
    taskId: string
    goal: string
    ownerId: number
    convoHash?: string
    parentAllowedScopes: string[]
    parentAllowedTools: string[]
    budget: TaskBudget
    steps: RunnerStepSpec[]
    signal?: AbortSignal
    /** A1-S02: Mandatory governance gate invoked for every step tool before execution. */
    authorizeTool?: (toolName: string, envelope: TaskEnvelope) => { allowed: boolean, reason?: string }
    /** A1-S08: Optional throttled progress callback (never blocks task completion). */
    onProgress?: (event: { taskId: string, stepId: string, status: string, completedCount: number, totalSteps: number }) => void
    /** A1-S06: Previously persisted completed step IDs (for cross-process resume). */
    resumeCompletedStepIds?: string[]
  }): Promise<RunTaskResult> {
    const preCompleted = new Set(opts.resumeCompletedStepIds ?? [])
    const existing = this.store.getTask(opts.taskId)
    if (!existing) {
      const created = this.store.createTask({
        id: opts.taskId,
        goal: opts.goal,
        ownerId: opts.ownerId,
        convoHash: opts.convoHash || '',
        steps: opts.steps.map(s => ({
          id: s.id,
          name: `${s.worker}:${s.goal.slice(0, 40)}`,
          idempotent: Boolean(s.idempotent),
          maxAttempts: s.maxAttempts ?? 2,
        })),
      })
      if (!created.ok) {
        return {
          taskId: opts.taskId,
          finalState: 'failed',
          tokensUsed: 0,
          toolCallsUsed: 0,
          completedSteps: [],
          verificationEvidence: {},
          stoppedReason: created.error,
        }
      }
      this.store.transition(opts.taskId, 'planning', 'a1_plan_accepted')
      this.store.transition(opts.taskId, 'running', 'a1_runner_started')
    }
    else if (existing.state === 'waiting') {
      // Check for unknown side effects before resuming after crash!
      const hasUnknown = existing.steps.some((s: any) => s.sideEffectState === 'unknown')
      if (hasUnknown) {
        return {
          taskId: opts.taskId,
          finalState: 'waiting',
          tokensUsed: 0,
          toolCallsUsed: 0,
          completedSteps: existing.steps.filter((s: any) => s.status === 'completed').map((s: any) => s.id),
          verificationEvidence: {},
          stoppedReason: 'SIDE_EFFECT_UNKNOWN_VERIFY_FIRST',
        }
      }
      this.store.transition(opts.taskId, 'running', 'a1_runner_resumed')
    }

    const startMs = this.now()
    let tokensUsed = 0
    let toolCallsUsed = 0
    const completedSteps: string[] = []
    const verificationEvidence: Record<string, string> = {}

    for (const step of opts.steps) {
      // A1-S05: Cooperative cancellation stops starting new steps while preserving prior evidence.
      if (this.cancelledTasks.has(opts.taskId) || opts.signal?.aborted) {
        this.store.transition(opts.taskId, 'waiting', 'CANCELLED_BY_OWNER')
        return {
          taskId: opts.taskId,
          finalState: 'waiting',
          tokensUsed,
          toolCallsUsed,
          completedSteps,
          verificationEvidence,
          stoppedReason: 'CANCELLED_BY_OWNER',
        }
      }

      // A1-S06: Idempotency — skip already-verified completed steps on crash/resume.
      const idemKey = step.idempotencyKey ? `${opts.taskId}:${step.idempotencyKey}` : ''
      if (preCompleted.has(step.id) || (idemKey && this.executedIdempotencyKeys.has(idemKey))) {
        completedSteps.push(step.id)
        verificationEvidence[step.id] = 'resumed_already_completed'
        continue
      }

      // A1-S04: Pre-call budget reservation prevents overspending BEFORE launching a worker.
      const elapsed = this.now() - startMs
      const estTokens = Math.max(0, Math.floor(step.estimatedTokens ?? 0))
      const estCalls = Math.max(0, Math.floor(step.estimatedToolCalls ?? 0))
      if (
        elapsed > opts.budget.maxDurationMs
        || tokensUsed >= opts.budget.maxTokens
        || toolCallsUsed >= opts.budget.maxToolCalls
        || (estTokens > 0 && tokensUsed + estTokens > opts.budget.maxTokens)
        || (estCalls > 0 && toolCallsUsed + estCalls > opts.budget.maxToolCalls)
      ) {
        this.store.transition(opts.taskId, 'waiting', 'BUDGET_EXCEEDED_PAUSED')
        return {
          taskId: opts.taskId,
          finalState: 'waiting',
          tokensUsed,
          toolCallsUsed,
          completedSteps,
          verificationEvidence,
          stoppedReason: estTokens > 0 && tokensUsed + estTokens > opts.budget.maxTokens ? 'BUDGET_RESERVATION_EXCEEDED' : 'BUDGET_EXCEEDED',
        }
      }

      const envRes = buildChildTaskEnvelope({
        taskId: opts.taskId,
        stepId: step.id,
        worker: step.worker,
        goal: step.goal,
        parentAllowedScopes: opts.parentAllowedScopes,
        parentAllowedTools: opts.parentAllowedTools,
        parentBudget: {
          maxTokens: Math.max(0, opts.budget.maxTokens - tokensUsed),
          maxDurationMs: Math.max(0, opts.budget.maxDurationMs - elapsed),
          maxToolCalls: Math.max(0, opts.budget.maxToolCalls - toolCallsUsed),
        },
        requestedScopes: step.allowedScopes,
        requestedTools: step.allowedTools,
        acceptanceCriteria: step.acceptanceCriteria,
        nowMs: this.now(),
      })
      if (!envRes.ok) {
        this.store.transition(opts.taskId, 'blocked', envRes.error)
        return {
          taskId: opts.taskId,
          finalState: 'blocked',
          tokensUsed,
          toolCallsUsed,
          completedSteps,
          verificationEvidence,
          stoppedReason: envRes.error,
        }
      }

      // A1-S02: Every allowed tool in the envelope must pass Governance before execution.
      if (opts.authorizeTool) {
        for (const toolName of envRes.envelope.allowedTools) {
          const auth = opts.authorizeTool(toolName, envRes.envelope)
          if (!auth.allowed) {
            const reason = `GOVERNANCE_DENIED:${toolName}:${auth.reason || 'blocked'}`
            this.store.transition(opts.taskId, 'blocked', reason)
            return {
              taskId: opts.taskId,
              finalState: 'blocked',
              tokensUsed,
              toolCallsUsed,
              completedSteps,
              verificationEvidence,
              stoppedReason: reason,
            }
          }
        }
      }

      const retryCheck = this.store.canRetryStep(opts.taskId, step.id)
      if (!retryCheck.ok) {
        this.store.transition(opts.taskId, 'waiting', retryCheck.reason)
        return {
          taskId: opts.taskId,
          finalState: 'waiting',
          tokensUsed,
          toolCallsUsed,
          completedSteps,
          verificationEvidence,
          stoppedReason: retryCheck.reason,
        }
      }

      const stepResult = await step.execute(envRes.envelope, { signal: opts.signal })
      tokensUsed += Math.max(0, Math.floor(stepResult.tokensUsed || 0))
      toolCallsUsed += Math.max(0, Math.floor(stepResult.toolCallsUsed || 0))

      if (stepResult.sideEffectState === 'unknown') {
        this.store.transition(opts.taskId, 'waiting', 'SIDE_EFFECT_UNKNOWN_VERIFY_FIRST')
        return {
          taskId: opts.taskId,
          finalState: 'waiting',
          tokensUsed,
          toolCallsUsed,
          completedSteps,
          verificationEvidence,
          stoppedReason: 'SIDE_EFFECT_UNKNOWN_VERIFY_FIRST',
        }
      }

      if (!stepResult.ok) {
        this.store.transition(opts.taskId, 'failed', stepResult.error || 'WORKER_FAILED')
        return {
          taskId: opts.taskId,
          finalState: 'failed',
          tokensUsed,
          toolCallsUsed,
          completedSteps,
          verificationEvidence,
          stoppedReason: stepResult.error || 'WORKER_FAILED',
        }
      }

      // Independent verification gate: tool exit ok !== task criterion passed!
      if (step.verify) {
        const ver = await step.verify(stepResult, envRes.envelope)
        verificationEvidence[step.id] = ver.evidence
        if (!ver.passed) {
          this.store.transition(opts.taskId, 'failed', `VERIFICATION_FAILED:${step.id}`)
          return {
            taskId: opts.taskId,
            finalState: 'failed',
            tokensUsed,
            toolCallsUsed,
            completedSteps,
            verificationEvidence,
            stoppedReason: `VERIFICATION_FAILED:${step.id}`,
          }
        }
      }
      else {
        verificationEvidence[step.id] = 'no_verifier_attached'
      }

      if (idemKey) this.executedIdempotencyKeys.add(idemKey)
      completedSteps.push(step.id)
      opts.onProgress?.({ taskId: opts.taskId, stepId: step.id, status: 'completed', completedCount: completedSteps.length, totalSteps: opts.steps.length })
    }

    this.store.transition(opts.taskId, 'completed', 'all_steps_verified')
    return {
      taskId: opts.taskId,
      finalState: 'completed',
      tokensUsed,
      toolCallsUsed,
      completedSteps,
      verificationEvidence,
    }
  }
}

/**
 * A1-INTEGRATION-01: First real isolated domain workflow — multi-segment voice recitation
 * backed by BackgroundTaskRunner + idempotency keys + receipt verification.
 */
export function buildRecitationTaskSteps(opts: {
  taskId: string
  segments: string[]
  synthesize: (segment: string, index: number) => Promise<{ ok: boolean, bytes?: number, error?: string }>
  deliver: (segment: string, index: number, bytes: number) => Promise<{ ok: boolean, messageId?: number, unknown?: boolean, error?: string }>
}): RunnerStepSpec[] {
  return opts.segments.map((seg, idx) => ({
    id: `recite-seg-${idx}`,
    worker: 'media' as const,
    goal: `Recite segment ${idx + 1}/${opts.segments.length}`,
    idempotent: true,
    idempotencyKey: `recite-seg-${idx}`,
    estimatedTokens: 0,
    estimatedToolCalls: 1,
    allowedTools: ['qq_send_voice'],
    execute: async () => {
      const syn = await opts.synthesize(seg, idx)
      if (!syn.ok || !syn.bytes) {
        return { ok: false, summary: 'tts_failed', tokensUsed: 0, toolCallsUsed: 1, sideEffectState: 'none', error: syn.error || 'TTS_FAILED' }
      }
      const del = await opts.deliver(seg, idx, syn.bytes)
      if (del.unknown) {
        return { ok: false, summary: 'delivery_unknown', tokensUsed: 0, toolCallsUsed: 1, sideEffectState: 'unknown', error: 'DELIVERY_UNKNOWN' }
      }
      if (!del.ok || !del.messageId) {
        return { ok: false, summary: 'delivery_failed', tokensUsed: 0, toolCallsUsed: 1, sideEffectState: 'none', error: del.error || 'DELIVERY_FAILED' }
      }
      return { ok: true, summary: `sent:${del.messageId}`, artifactRef: String(del.messageId), tokensUsed: 0, toolCallsUsed: 1, sideEffectState: 'applied' }
    },
    verify: (res) => ({
      passed: Boolean(res.artifactRef && /^[1-9]\d*$/.test(res.artifactRef)),
      evidence: res.artifactRef ? `receipt_id:${res.artifactRef}` : 'missing_receipt_id',
    }),
  }))
}

export function formatTaskProgressForQq(result: RunTaskResult): string {
  const statusMap: Record<string, string> = {
    completed: '已完成',
    failed: '失败',
    waiting: '暂停待确认',
    blocked: '权限阻断',
    running: '执行中',
  }
  const label = statusMap[result.finalState] || result.finalState
  const reason = result.stoppedReason ? `（原因：${result.stoppedReason}）` : ''
  return `任务 ${result.taskId}：${label}${reason}，已完成 ${result.completedSteps.length} 步，消耗约 ${result.tokensUsed} tokens / ${result.toolCallsUsed} 次工具调用。`
}
