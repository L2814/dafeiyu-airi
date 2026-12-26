import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PersistentTaskStore } from './task-store.mjs'

const tempDirs: string[] = []

function makeStorePath(filename = 'tasks.json') {
  const dir = mkdtempSync(join(tmpdir(), 'airi-task-store-'))
  tempDirs.push(dir)
  return join(dir, filename)
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('agent-core/task-store (Stage C-4 / P1-5)', () => {
  it('supports full lifecycle transitions, pause/resume/cancel, checkpoint, and progress query', () => {
    const file = makeStorePath()
    const store = new PersistentTaskStore(file)
    const created = store.createTask({
      id: 't-life',
      goal: 'Organize weekly summary',
      steps: [
        { id: 's1', title: 'Collect logs', idempotent: true },
        { id: 's2', title: 'Draft note', idempotent: false },
      ],
    })
    expect(created.ok).toBe(true)
    expect(store.transition('t-life', 'planning', 'start planning').ok).toBe(true)
    expect(store.transition('t-life', 'running', 'execute').ok).toBe(true)
    expect(store.updateCheckpoint('t-life', { stepIndex: 0 }).ok).toBe(true)
    expect(store.recordStepResult('t-life', 's1', { status: 'completed', result: { count: 3 } }).ok).toBe(true)
    expect(store.pauseTask('t-life', 'await user').ok).toBe(true)
    expect(store.resumeTask('t-life', 'user replied').ok).toBe(true)
    expect(store.recordStepResult('t-life', 's2', { status: 'completed', sideEffectApplied: true }).ok).toBe(true)
    expect(store.transition('t-life', 'completed', 'done').ok).toBe(true)

    const progress = store.getProgress('t-life')
    expect(progress).toMatchObject({
      id: 't-life',
      state: 'completed',
      totalSteps: 2,
      completedSteps: 2,
      ratio: 1,
    })

    // Terminal state rejects further transitions
    const invalid = store.transition('t-life', 'running', 'illegal reopen')
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error).toBe('invalid_transition')
  })

  it('recovers crashed running tasks on restart and prevents blind duplicate side-effect retries', () => {
    const file = makeStorePath()
    const first = new PersistentTaskStore(file)
    expect(first.createTask({
      id: 't-crash',
      goal: 'Send summary notification',
      steps: [
        { id: 'read', title: 'Read data', idempotent: true, maxAttempts: 2 },
        { id: 'notify', title: 'Notify external', idempotent: false, maxAttempts: 2 },
      ],
    }).ok).toBe(true)
    expect(first.transition('t-crash', 'running').ok).toBe(true)
    expect(first.recordStepResult('t-crash', 'read', { status: 'completed' }).ok).toBe(true)
    expect(first.recordStepResult('t-crash', 'notify', {
      status: 'running',
      sideEffectApplied: true,
      sideEffectNote: 'webhook dispatched',
    }).ok).toBe(true)

    // Simulated process restart: fresh store instance loads persisted JSON
    const restarted = new PersistentTaskStore(file)
    const loaded = restarted.load()
    expect(loaded).toEqual({ ok: true, count: 1, recovered: false })

    const rec = restarted.recoverRunningTasks()
    expect(rec).toEqual({ ok: true, recoveredIds: ['t-crash'] })

    const task = restarted.getTask('t-crash')!
    expect(task.state).toBe('waiting')
    expect(task.recoveredFromCrash).toBe(true)
    expect(task.steps.find(s => s.id === 'notify')?.status).toBe('waiting')

    // Non-idempotent step with sideEffectApplied=true MUST NOT be blindly retried
    expect(restarted.canRetryStep('t-crash', 'notify')).toEqual({
      ok: false,
      reason: 'side_effect_already_applied',
    })
    // Idempotent step under maxAttempts may retry
    expect(restarted.canRetryStep('t-crash', 'read')).toEqual({ ok: true })
  })

  it('fails closed on corrupted JSON and never overwrites the damaged file', () => {
    const file = makeStorePath('broken.json')
    writeFileSync(file, '{not valid json', 'utf8')
    const store = new PersistentTaskStore(file)
    const loaded = store.load()
    expect(loaded.ok).toBe(false)
    if (!loaded.ok) expect(loaded.error).toContain('corrupted_json')
    expect(readFileSync(file, 'utf8')).toBe('{not valid json')
  })
})
