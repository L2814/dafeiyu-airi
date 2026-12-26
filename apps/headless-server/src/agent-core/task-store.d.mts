export type TaskState
  = | 'pending'
    | 'planning'
    | 'running'
    | 'waiting'
    | 'blocked'
    | 'failed'
    | 'completed'
    | 'cancelled'

export type StepStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'skipped'
export type SideEffectState = 'not_started' | 'prepared' | 'in_flight' | 'applied' | 'not_applied' | 'unknown' | 'compensated'
export type CancelOutcome = 'none' | 'cancel_requested' | 'cancelled' | 'cancelled_with_side_effects' | 'outcome_unknown'

export const TASK_STATES: readonly TaskState[]
export const STEP_STATUSES: readonly StepStatus[]
export const SIDE_EFFECT_STATES: readonly SideEffectState[]
export const CANCEL_OUTCOMES: readonly CancelOutcome[]
export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>>

export interface TaskStep {
  id: string
  title: string
  toolName?: string
  status: StepStatus
  attempts: number
  maxAttempts: number
  idempotent: boolean
  sideEffectApplied: boolean
  sideEffectState?: SideEffectState
  sideEffectNote?: string
  result?: unknown
  error?: string
  updatedAt: number
}

export interface TaskHistoryEntry {
  ts: number
  from: TaskState | null
  to: TaskState
  reason: string
}

export interface TaskRecord {
  id: string
  goal: string
  state: TaskState
  ownerId: number
  convoHash: string
  steps: TaskStep[]
  checkpoint: unknown
  history: TaskHistoryEntry[]
  recoveredFromCrash: boolean
  createdAt: number
  updatedAt: number
}

export interface TaskProgress {
  id: string
  goal: string
  state: TaskState
  totalSteps: number
  completedSteps: number
  failedSteps: number
  pendingSteps: number
  ratio: number
  recoveredFromCrash: boolean
  checkpoint: unknown
  updatedAt: number
}

export interface CreateTaskInput {
  id?: string
  goal: string
  ownerId?: number
  convoHash?: string
  steps?: Array<Partial<TaskStep> & { title?: string }>
  checkpoint?: unknown
}

export interface StepUpdateInput {
  status?: StepStatus
  incrementAttempt?: boolean
  idempotent?: boolean
  sideEffectApplied?: boolean
  sideEffectState?: SideEffectState
  sideEffectNote?: string
  result?: unknown
  error?: string
}

export interface TaskStoreOptions {
  now?: () => number
  autoPersist?: boolean
}

export type TaskMutationResult = { ok: true, task: TaskRecord } | { ok: false, error: string, from?: TaskState, to?: TaskState }
export type StepMutationResult = { ok: true, step: TaskStep, task: TaskRecord } | { ok: false, error: string }
export type LoadResult = { ok: true, count: number, recovered: boolean } | { ok: false, error: string }
export type RecoverResult = { ok: true, recoveredIds: string[] } | { ok: false, error: string }
export type RetryCheckResult = { ok: true } | { ok: false, reason: string }

export class PersistentTaskStore {
  filePath: string
  constructor(filePath: string, options?: TaskStoreOptions)
  load(): LoadResult
  persist(): { ok: true } | { ok: false, error: string }
  createTask(input: CreateTaskInput): TaskMutationResult
  getTask(taskId: string): TaskRecord | null
  listTasks(filter?: { state?: TaskState }): TaskRecord[]
  transition(taskId: string, nextState: TaskState, reason?: string): TaskMutationResult
  pauseTask(taskId: string, reason?: string): TaskMutationResult
  resumeTask(taskId: string, reason?: string): TaskMutationResult
  cancelTask(taskId: string, reason?: string): TaskMutationResult
  requestCancel(taskId: string, reason?: string): TaskMutationResult
  finalizeCancel(taskId: string, outcome?: CancelOutcome, reason?: string): TaskMutationResult & { idempotentNoop?: boolean }
  setStepSideEffectState(taskId: string, stepId: string, nextState: SideEffectState, note?: string): StepMutationResult
  recordLateSideEffectEvidence(
    taskId: string,
    stepId: string,
    evidence?: {
      sideEffectState?: SideEffectState
      reconciliationStatus?: string
      reconciliationSource?: string
      note?: string
    },
  ): { ok: true, taskState: TaskState, step: TaskStep } | { ok: false, error: string }
  updateCheckpoint(taskId: string, checkpoint: unknown): TaskMutationResult
  recordStepResult(taskId: string, stepId: string, update?: StepUpdateInput): StepMutationResult
  canRetryStep(taskId: string, stepId: string): RetryCheckResult
  recoverRunningTasks(reason?: string): RecoverResult
  getProgress(taskId: string): TaskProgress | null
}
