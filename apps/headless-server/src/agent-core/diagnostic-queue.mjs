import { dirname } from 'node:path'
import { collectRead, decodePlan, planGoal, validRead } from './read-plan.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { PersistentTaskStore } from './task-store.mjs'

const plans = new Map([['check', ['runtime', 'clock']], ['report', ['runtime', 'clock', 'counts']]])
const validId = /^[0-9a-f]{24}$/

function requireSaved(result) {
  if (!result.ok) throw new Error('Diagnostic store unavailable')
  return result
}

export function createDiagnosticQueue(file, deps, timeoutMs = 2500) {
  const store = new PersistentTaskStore(file)
  const pending = new Map()
  let ready = false
  let tail = Promise.resolve()

  async function collect(step) {
    if (step === 'runtime') {
      const engine = deps.engine.getInfo().engineType
      const tools = deps.mcpHandler.listAllTools().length
      if (!engine || !tools) throw new Error('No engine')
      return { engine, tools }
    }
    if (step === 'clock') {
      const clock = await deps.mcpHandler.callTool('helper_now', {})
      if (!clock?.ok || !clock.iso) throw new Error('No clock')
      return { checkedAt: Date.now() }
    }
    if (step !== 'counts') throw new Error('Unknown step')
    const tasks = deps.engine.taskStore.listTasks({})
    const workers = deps.conductor.listWorkers('')
    const { schedules } = await deps.mcpHandler.callTool('schedule_list', {})
    if (![tasks, workers, schedules].every(Array.isArray)) throw new Error('Missing counts')
    return {
      tasks: tasks.length, workers: workers.length, schedules: schedules.length,
      running: workers.filter(w => w.status === 'running').length,
      failed: workers.filter(w => w.status === 'failed').length,
    }
  }

  function snapshot(id) {
    const t = id === 'latest' ? store.listTasks().at(-1) : store.getTask(id)
    if (!t) return null
    const result = { id: t.id, kind: t.goal, state: t.state, recovered: t.recoveredFromCrash,
      done: t.steps.filter(s => s.status === 'completed').length, total: t.steps.length, updatedAt: t.updatedAt }
    const plan = decodePlan(t.goal)
    if (plan) {
      result.kind = 'plan'
      result.gate = plan.gate
      result.steps = t.steps.map(s => ({
        id: s.id, status: s.status, attempts: s.attempts,
        ...(s.status === 'completed' && validRead(s.id, s.result) ? { data: s.result } : {}),
      }))
      return result
    }
    if (t.state === 'completed') {
      const data = Object.assign({}, ...t.steps.map(s => s.result))
      result.data = Object.fromEntries(['engine', 'tools', 'checkedAt', 'tasks', 'workers', 'running', 'failed', 'schedules']
        .filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]]))
    }
    return result
  }

  async function run(id) {
    const task = store.getTask(id)
    if (!['pending', 'waiting'].includes(task.state)) return
    requireSaved(store.transition(id, 'running', 'diagnostic_start'))
    const plan = decodePlan(task.goal)
    for (const step of task.steps) {
      if (step.status === 'completed' || step.status === 'skipped') continue
      if (plan?.conditional.includes(step.id)) {
        const gate = store.getTask(id).steps.find(s => s.id === plan.gate)
        if (gate.status !== 'completed' || gate.result.failed === 0) {
          requireSaved(store.recordStepResult(id, step.id, { status: 'skipped', incrementAttempt: false,
            error: gate.status === 'completed' ? 'condition_false' : 'condition_unknown' }))
          continue
        }
      }
      // A restart alone is not evidence that the primary source failed.
      let fallback = step.status === 'failed' && step.attempts === 1
      while (true) {
        if (!store.canRetryStep(id, step.id).ok) {
          if (plan) {
            requireSaved(store.recordStepResult(id, step.id, { status: 'failed', incrementAttempt: false, error: 'retry_denied' }))
            break
          }
          requireSaved(store.transition(id, 'failed', 'retry_denied'))
          return
        }
        const current = requireSaved(store.recordStepResult(id, step.id, { status: 'running', error: '' }))
        let timer
        let result
        try {
          const read = plan ? collectRead(step.id, deps, dirname(file), fallback) : collect(step.id)
          result = await Promise.race([read, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
          })])
          if (plan && !validRead(step.id, result)) throw new Error('Invalid step receipt')
        }
        catch {
          requireSaved(store.recordStepResult(id, step.id, { status: 'failed', incrementAttempt: false, error: 'read_failed' }))
          fallback = current.step.attempts === 1
          if (store.canRetryStep(id, step.id).ok) await delay(150)
          continue
        }
        finally { clearTimeout(timer) }
        requireSaved(store.recordStepResult(id, step.id, { status: 'completed', result, incrementAttempt: false, error: '' }))
        break
      }
    }
    const failed = store.getTask(id).steps.some(s => s.status === 'failed')
    requireSaved(failed ? store.transition(id, 'failed', 'incomplete_plan') : store.transition(id, 'completed', 'all_steps_saved'))
  }

  function schedule(id) {
    const job = tail.then(() => {
      if (!ready) throw new Error('Queue stopped')
      return run(id)
    })
    pending.set(id, job)
    tail = job.catch(() => { ready = false }).finally(() => pending.delete(id))
  }

  function start() {
    if (ready) return
    requireSaved(store.load())
    const jobs = store.listTasks()
    for (const t of jobs) {
      const dynamic = decodePlan(t.goal)
      const plan = dynamic?.steps || plans.get(t.goal)
      if (!Number.isSafeInteger(t.createdAt) || !Number.isSafeInteger(t.updatedAt) || !Array.isArray(t.history) || !validId.test(t.id) || !plan || !Array.isArray(t.steps) || t.steps.length !== plan.length
        || t.steps.some((s, i) => s.id !== plan[i] || s.idempotent !== true || s.maxAttempts !== 3
          || !Number.isInteger(s.attempts) || s.attempts < 0 || s.attempts > 3 || !(s.status === 'skipped' && dynamic?.conditional.includes(s.id)) && !['pending', 'running', 'waiting', 'failed', 'completed'].includes(s.status)
          || (dynamic && s.status === 'completed' && !validRead(s.id, s.result)) || s.sideEffectState !== 'not_started'))
        throw new Error('Invalid diagnostic record')
    }
    requireSaved(store.recoverRunningTasks())
    ready = true
    for (const task of store.listTasks()) {
      if (['pending', 'waiting'].includes(task.state)) schedule(task.id)
    }
  }

  async function handle(method, key, body) {
    if (!ready) return [503, { ok: false }]
    if (method === 'GET' && (key === 'latest' || validId.test(key)))
      return [200, { ok: true, task: snapshot(key) }]
    if (method !== 'POST' || key !== 'submit' || typeof body?.id !== 'string' || !validId.test(body.id)
      || !Object.hasOwn(body, 'kind') || Object.keys(body).length !== (body.kind === 'plan' ? 3 : 2)) return [400, { ok: false }]
    const { id } = body
    const kind = body.kind === 'plan' ? planGoal(body.goal) : body.kind
    const steps = body.kind === 'plan' ? decodePlan(kind)?.steps : plans.get(kind)
    if (!steps) return [400, { ok: false, error: 'unsupported_goal' }]
    const existing = store.getTask(id)
    if (existing && existing.goal !== kind) return [409, { ok: false }]
    if (!existing) {
      const records = store.listTasks()
      if (records.length >= 256) {
        const old = records.find(t => ['completed', 'failed'].includes(t.state))
        if (!old) return [429, { ok: false }]
        store.tasks.delete(old.id)
        if (!store.persist().ok) {
          store.tasks.set(old.id, old)
          ready = false
          return [503, { ok: false }]
        }
      }
      requireSaved(store.createTask({ id, goal: kind, steps: steps.map(step => ({
        id: step, title: step, idempotent: true, maxAttempts: 3,
      })) }))
      schedule(id)
    }
    if (pending.has(id)) await Promise.race([pending.get(id), delay(900, null, { ref: false })])
    if (!ready) return [503, { ok: false }]
    return [200, { ok: true, duplicate: Boolean(existing), task: snapshot(id) }]
  }

  return { start, handle, drain: () => tail }
}