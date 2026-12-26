/**
 * Stage C-4 (P1-5) — Persistent long-running task state machine with atomic JSON persistence,
 * crash recovery, and side-effect duplicate-execution guard.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const TASK_STATES = Object.freeze([
  'pending',
  'planning',
  'running',
  'waiting',
  'blocked',
  'failed',
  'completed',
  'cancelled',
])

export const STEP_STATUSES = Object.freeze([
  'pending',
  'running',
  'waiting',
  'completed',
  'failed',
  'skipped',
])

export const SIDE_EFFECT_STATES = Object.freeze([
  'not_started',
  'prepared',
  'in_flight',
  'applied',
  'not_applied',
  'unknown',
  'compensated',
])

export const CANCEL_OUTCOMES = Object.freeze([
  'none',
  'cancel_requested',
  'cancelled',
  'cancelled_with_side_effects',
  'outcome_unknown',
])

const TASK_STATE_SET = new Set(TASK_STATES)
const STEP_STATUS_SET = new Set(STEP_STATUSES)
const SIDE_EFFECT_STATE_SET = new Set(SIDE_EFFECT_STATES)
const CANCEL_OUTCOME_SET = new Set(CANCEL_OUTCOMES)
const TERMINAL_STATES = new Set(['completed', 'cancelled'])

export const TASK_TRANSITIONS = Object.freeze({
  pending: Object.freeze(['planning', 'running', 'waiting', 'blocked', 'failed', 'cancelled']),
  planning: Object.freeze(['running', 'waiting', 'blocked', 'failed', 'cancelled']),
  running: Object.freeze(['waiting', 'blocked', 'failed', 'completed', 'cancelled']),
  waiting: Object.freeze(['planning', 'running', 'blocked', 'failed', 'cancelled']),
  blocked: Object.freeze(['planning', 'waiting', 'running', 'failed', 'cancelled']),
  failed: Object.freeze(['pending', 'planning', 'waiting', 'cancelled']),
  completed: Object.freeze([]),
  cancelled: Object.freeze([]),
})

const MAX_HISTORY_ENTRIES = 100

function isValidTransition(from, to) {
  const allowed = TASK_TRANSITIONS[from]
  return Array.isArray(allowed) && allowed.includes(to)
}

function normalizeStep(raw, nowMs) {
  const id = String(raw?.id || randomUUID()).trim()
  const title = String(raw?.title ?? '').trim() || id
  const status = STEP_STATUS_SET.has(raw?.status) ? raw.status : 'pending'
  const attempts = Number.isFinite(Number(raw?.attempts)) && Number(raw.attempts) >= 0 ? Math.floor(Number(raw.attempts)) : 0
  const maxAttempts = Number.isFinite(Number(raw?.maxAttempts)) && Number(raw.maxAttempts) > 0 ? Math.floor(Number(raw.maxAttempts)) : 3
  return {
    id,
    title,
    ...(typeof raw?.toolName === 'string' && raw.toolName ? { toolName: raw.toolName } : {}),
    status,
    attempts,
    maxAttempts,
    idempotent: Boolean(raw?.idempotent),
    sideEffectApplied: Boolean(raw?.sideEffectApplied),
    sideEffectState: SIDE_EFFECT_STATE_SET.has(raw?.sideEffectState)
      ? raw.sideEffectState
      : (raw?.sideEffectApplied ? 'applied' : 'not_started'),
    ...(typeof raw?.sideEffectNote === 'string' && raw.sideEffectNote ? { sideEffectNote: raw.sideEffectNote } : {}),
    ...(raw?.result !== undefined ? { result: raw.result } : {}),
    ...(typeof raw?.error === 'string' && raw.error ? { error: raw.error } : {}),
    updatedAt: Number.isFinite(Number(raw?.updatedAt)) ? Number(raw.updatedAt) : nowMs,
  }
}

function atomicWriteJson(filePath, data) {
  const dir = dirname(filePath)
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmpPath, filePath)
    return { ok: true }
  }
  catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    }
    catch {
      // Ignore cleanup failure when surfacing original write error.
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Persistent task store supporting atomic JSON snapshots, strict 8-state transitions,
 * restart recovery (`running` -> `waiting`), and side-effect retry guards.
 */
export class PersistentTaskStore {
  /**
   * @param {string} filePath
   * @param {{ now?: () => number, autoPersist?: boolean }} [options]
   */
  constructor(filePath, options = {}) {
    if (!filePath || typeof filePath !== 'string') {
      throw new TypeError('PersistentTaskStore: filePath is required')
    }
    this.filePath = filePath
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.autoPersist = options.autoPersist !== false
    this.tasks = new Map()
  }

  /**
   * Load persisted tasks from disk.
   * Fails closed on corrupted JSON or non-array/invalid schema (never overwrites disk).
   */
  load() {
    if (!existsSync(this.filePath)) {
      this.tasks.clear()
      return { ok: true, count: 0, recovered: false }
    }
    let raw
    try {
      raw = readFileSync(this.filePath, 'utf8')
    }
    catch (err) {
      return { ok: false, error: `read_failed:${err instanceof Error ? err.message : String(err)}` }
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    }
    catch (err) {
      return { ok: false, error: `corrupted_json:${err instanceof Error ? err.message : String(err)}` }
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tasks)) {
      return { ok: false, error: 'invalid_store_schema' }
    }
    const next = new Map()
    for (const item of parsed.tasks) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim()) {
        return { ok: false, error: 'invalid_task_record' }
      }
      if (!TASK_STATE_SET.has(item.state)) {
        return { ok: false, error: `invalid_task_state:${String(item.state)}` }
      }
      next.set(item.id, structuredClone(item))
    }
    this.tasks = next
    return { ok: true, count: next.size, recovered: false }
  }

  persist() {
    const payload = {
      version: 1,
      savedAt: this.now(),
      tasks: Array.from(this.tasks.values()),
    }
    return atomicWriteJson(this.filePath, payload)
  }

  _maybePersist() {
    if (!this.autoPersist) return { ok: true }
    return this.persist()
  }

  createTask(input) {
    if (!input || typeof input !== 'object') {
      return { ok: false, error: 'invalid_task_input' }
    }
    const goal = String(input.goal ?? '').trim()
    if (!goal) {
      return { ok: false, error: 'goal_required' }
    }
    const id = String(input.id || `task_${randomUUID()}`).trim()
    if (this.tasks.has(id)) {
      return { ok: false, error: 'task_already_exists' }
    }
    const ts = this.now()
    const steps = Array.isArray(input.steps) ? input.steps.map(s => normalizeStep(s, ts)) : []
    const task = {
      id,
      goal,
      state: 'pending',
      ownerId: Number.isFinite(Number(input.ownerId)) ? Number(input.ownerId) : 0,
      convoHash: typeof input.convoHash === 'string' ? input.convoHash : '',
      steps,
      checkpoint: input.checkpoint !== undefined ? structuredClone(input.checkpoint) : null,
      history: [{ ts, from: null, to: 'pending', reason: 'created' }],
      recoveredFromCrash: false,
      createdAt: ts,
      updatedAt: ts,
    }
    this.tasks.set(id, task)
    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.delete(id)
      return saved
    }
    return { ok: true, task: structuredClone(task) }
  }

  getTask(taskId) {
    const task = this.tasks.get(String(taskId ?? ''))
    return task ? structuredClone(task) : null
  }

  listTasks(filter = {}) {
    const out = []
    for (const task of this.tasks.values()) {
      if (filter.state && task.state !== filter.state) continue
      out.push(structuredClone(task))
    }
    return out
  }

  transition(taskId, nextState, reason = '') {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    if (!TASK_STATE_SET.has(nextState)) return { ok: false, error: `invalid_state:${String(nextState)}` }
    if (!isValidTransition(task.state, nextState)) {
      return { ok: false, error: 'invalid_transition', from: task.state, to: nextState }
    }
    const prevSnapshot = structuredClone(task)
    const ts = this.now()
    task.history.push({ ts, from: task.state, to: nextState, reason: String(reason || '') })
    if (task.history.length > MAX_HISTORY_ENTRIES) {
      task.history.splice(0, task.history.length - MAX_HISTORY_ENTRIES)
    }
    task.state = nextState
    task.updatedAt = ts
    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.set(task.id, prevSnapshot)
      return saved
    }
    return { ok: true, task: structuredClone(task) }
  }

  pauseTask(taskId, reason = 'paused') {
    return this.transition(taskId, 'waiting', reason)
  }

  resumeTask(taskId, reason = 'resumed') {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    const res = this.transition(taskId, 'running', reason)
    if (!res.ok) return res
    const live = this.tasks.get(task.id)
    if (live && live.recoveredFromCrash) {
      live.recoveredFromCrash = false
      const saved = this._maybePersist()
      if (!saved.ok) return saved
      return { ok: true, task: structuredClone(live) }
    }
    return res
  }

  cancelTask(taskId, reason = 'cancelled') {
    return this.transition(taskId, 'cancelled', reason)
  }

  /**
   * Explicitly track fine-grained cancellation semantics (F-R2-05).
   * Single-writer note: one owner process (`HeadlessEngine`) should mutate `agent-tasks.json`.
   */
  requestCancel(taskId, reason = 'cancel_requested') {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    if (TERMINAL_STATES.has(task.state)) return { ok: false, error: 'task_terminal', state: task.state }
    const prevSnapshot = structuredClone(task)
    task.cancelOutcome = 'cancel_requested'
    task.updatedAt = this.now()
    task.history.push({ ts: task.updatedAt, from: task.state, to: task.state, reason: String(reason) })
    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.set(task.id, prevSnapshot)
      return saved
    }
    return { ok: true, task: structuredClone(task) }
  }

  finalizeCancel(taskId, outcome = 'cancelled', reason = '') {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    if (task.state === 'cancelled') return { ok: true, task: structuredClone(task), idempotentNoop: true }
    if (task.state === 'completed') return { ok: false, error: 'task_terminal', state: 'completed' }
    const resolvedOutcome = CANCEL_OUTCOME_SET.has(outcome) ? outcome : 'outcome_unknown'
    const hasApplied = task.steps.some(s => s.sideEffectApplied || s.sideEffectState === 'applied')
    const hasUnknown = task.steps.some(s => s.sideEffectState === 'unknown' || s.sideEffectState === 'in_flight')
    const finalOutcome = resolvedOutcome === 'cancelled' && hasApplied
      ? 'cancelled_with_side_effects'
      : (resolvedOutcome === 'cancelled' && hasUnknown ? 'outcome_unknown' : resolvedOutcome)
    const res = this.transition(taskId, 'cancelled', reason || finalOutcome)
    if (!res.ok) return res
    const live = this.tasks.get(task.id)
    if (live) {
      live.cancelOutcome = finalOutcome
      const saved = this._maybePersist()
      if (!saved.ok) return saved
      return { ok: true, task: structuredClone(live) }
    }
    return res
  }

  /**
   * Update a step's independent side-effect lifecycle state (F-R2-04).
   * Prevents late returns from mutating terminal tasks.
   */
  setStepSideEffectState(taskId, stepId, nextState, note = '') {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    if (TERMINAL_STATES.has(task.state)) return { ok: false, error: 'task_terminal' }
    if (!SIDE_EFFECT_STATE_SET.has(nextState)) return { ok: false, error: `invalid_side_effect_state:${String(nextState)}` }
    const step = task.steps.find(s => s.id === stepId)
    if (!step) return { ok: false, error: 'step_not_found' }
    const prevSnapshot = structuredClone(task)
    step.sideEffectState = nextState
    if (nextState === 'applied') step.sideEffectApplied = true
    if (note) step.sideEffectNote = String(note)
    step.updatedAt = this.now()
    task.updatedAt = step.updatedAt
    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.set(task.id, prevSnapshot)
      return saved
    }
    return { ok: true, step: structuredClone(step), task: structuredClone(task) }
  }

  updateCheckpoint(taskId, checkpoint) {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    if (TERMINAL_STATES.has(task.state)) return { ok: false, error: 'task_terminal' }
    const prevSnapshot = structuredClone(task)
    task.checkpoint = structuredClone(checkpoint)
    task.updatedAt = this.now()
    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.set(task.id, prevSnapshot)
      return saved
    }
    return { ok: true, task: structuredClone(task) }
  }

  recordStepResult(taskId, stepId, update = {}) {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    if (TERMINAL_STATES.has(task.state)) return { ok: false, error: 'task_terminal' }
    const step = task.steps.find(s => s.id === stepId)
    if (!step) return { ok: false, error: 'step_not_found' }

    const prevSnapshot = structuredClone(task)
    const ts = this.now()
    if (update.status !== undefined) {
      if (!STEP_STATUS_SET.has(update.status)) return { ok: false, error: `invalid_step_status:${String(update.status)}` }
      step.status = update.status
    }
    if (update.incrementAttempt !== false && (update.status === 'running' || update.status === 'failed' || update.status === 'completed')) {
      step.attempts += 1
    }
    if (update.idempotent !== undefined) step.idempotent = Boolean(update.idempotent)
    if (update.sideEffectState !== undefined && SIDE_EFFECT_STATE_SET.has(update.sideEffectState)) {
      step.sideEffectState = update.sideEffectState
      if (update.sideEffectState === 'applied') step.sideEffectApplied = true
    }
    if (update.sideEffectApplied === true) {
      step.sideEffectApplied = true
      if (!step.sideEffectState || step.sideEffectState === 'not_started' || step.sideEffectState === 'prepared' || step.sideEffectState === 'in_flight') {
        step.sideEffectState = 'applied'
      }
    }
    if (typeof update.sideEffectNote === 'string') step.sideEffectNote = update.sideEffectNote
    if (update.result !== undefined) step.result = structuredClone(update.result)
    if (typeof update.error === 'string') step.error = update.error
    step.updatedAt = ts
    task.updatedAt = ts

    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.set(task.id, prevSnapshot)
      return saved
    }
    return { ok: true, step: structuredClone(step), task: structuredClone(task) }
  }

  /**
   * Record late external side-effect reconciliation evidence WITHOUT reopening or mutating
   * a terminal task's lifecycle state (F-R3-10: task ending does not freeze the external world).
   */
  recordLateSideEffectEvidence(taskId, stepId, evidence = {}) {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, error: 'task_not_found' }
    const step = task.steps.find(s => s.id === stepId)
    if (!step) return { ok: false, error: 'step_not_found' }
    const nextState = SIDE_EFFECT_STATE_SET.has(evidence.sideEffectState) ? evidence.sideEffectState : 'applied'
    const prevSnapshot = structuredClone(task)
    step.sideEffectState = nextState
    if (nextState === 'applied') step.sideEffectApplied = true
    step.reconciliationStatus = String(evidence.reconciliationStatus || 'verified')
    step.reconciliationSource = String(evidence.reconciliationSource || 'late_tool_receipt')
    step.reconciledAt = this.now()
    if (typeof evidence.note === 'string' && evidence.note) step.sideEffectNote = evidence.note
    if (!Array.isArray(task.reconciliationLog)) task.reconciliationLog = []
    task.reconciliationLog.push({
      ts: step.reconciledAt,
      stepId,
      sideEffectState: nextState,
      reconciliationStatus: step.reconciliationStatus,
      reconciliationSource: step.reconciliationSource,
      taskStatePreserved: task.state,
    })
    const saved = this._maybePersist()
    if (!saved.ok) {
      this.tasks.set(task.id, prevSnapshot)
      return saved
    }
    return { ok: true, taskState: task.state, step: structuredClone(step) }
  }

  /**
   * Guard against blind retries that would duplicate already-applied non-idempotent side effects.
   */
  canRetryStep(taskId, stepId) {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return { ok: false, reason: 'task_not_found' }
    if (TERMINAL_STATES.has(task.state)) return { ok: false, reason: 'task_terminal' }
    const step = task.steps.find(s => s.id === stepId)
    if (!step) return { ok: false, reason: 'step_not_found' }
    if (step.sideEffectState === 'in_flight') {
      return { ok: false, reason: 'side_effect_in_flight' }
    }
    if (step.sideEffectState === 'unknown') {
      return { ok: false, reason: 'side_effect_unknown_verify_first' }
    }
    if ((step.sideEffectApplied || step.sideEffectState === 'applied') && !step.idempotent) {
      return { ok: false, reason: 'side_effect_already_applied' }
    }
    if (step.attempts >= step.maxAttempts) {
      return { ok: false, reason: 'max_attempts_reached' }
    }
    return { ok: true }
  }

  /**
   * Crash/restart recovery: move any task left in `running` to `waiting` with `recoveredFromCrash: true`
   * so callers inspect `sideEffectApplied` flags before resuming or retrying.
   */
  recoverRunningTasks(reason = 'process_restart_recovery') {
    const recoveredIds = []
    const prevAll = new Map()
    const ts = this.now()
    for (const task of this.tasks.values()) {
      if (task.state === 'running') {
        prevAll.set(task.id, structuredClone(task))
        task.history.push({ ts, from: 'running', to: 'waiting', reason })
        if (task.history.length > MAX_HISTORY_ENTRIES) {
          task.history.splice(0, task.history.length - MAX_HISTORY_ENTRIES)
        }
        task.state = 'waiting'
        task.recoveredFromCrash = true
        task.updatedAt = ts
        for (const step of task.steps) {
          if (step.sideEffectState === 'in_flight') {
            step.sideEffectState = 'unknown'
            step.sideEffectNote = step.sideEffectNote || 'process_crashed_while_in_flight'
          }
          if (step.status === 'running') {
            step.status = 'waiting'
            step.updatedAt = ts
          }
        }
        recoveredIds.push(task.id)
      }
    }
    if (recoveredIds.length === 0) {
      return { ok: true, recoveredIds }
    }
    const saved = this.persist()
    if (!saved.ok) {
      for (const [id, snap] of prevAll) this.tasks.set(id, snap)
      return saved
    }
    return { ok: true, recoveredIds }
  }

  getProgress(taskId) {
    const task = this.tasks.get(String(taskId ?? ''))
    if (!task) return null
    const totalSteps = task.steps.length
    const completedSteps = task.steps.filter(s => s.status === 'completed' || s.status === 'skipped').length
    const failedSteps = task.steps.filter(s => s.status === 'failed').length
    const pendingSteps = task.steps.filter(s => s.status === 'pending' || s.status === 'waiting' || s.status === 'running').length
    return {
      id: task.id,
      goal: task.goal,
      state: task.state,
      totalSteps,
      completedSteps,
      failedSteps,
      pendingSteps,
      ratio: totalSteps > 0 ? completedSteps / totalSteps : (task.state === 'completed' ? 1 : 0),
      recoveredFromCrash: Boolean(task.recoveredFromCrash),
      checkpoint: task.checkpoint !== null ? structuredClone(task.checkpoint) : null,
      updatedAt: task.updatedAt,
    }
  }
}
