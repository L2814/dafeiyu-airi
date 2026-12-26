import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { issueOwnerConfirmationToken } from './agent-core/governance.mjs'
import { PersistentTaskStore } from './agent-core/task-store.mjs'
import { HeadlessEngine, executeGovernedLiteToolCall } from './engine.mjs'

const dirs: string[] = []

function makeDataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'airi-engine-core-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Phase F Round 1/2: engine.mjs production wiring to agent-core', () => {
  it('blocks unconfirmed L4 shell_exec, allows single-use bound token, and records redacted audit events with traceId', async () => {
    const dataDir = makeDataDir()
    const callTool = vi.fn(async () => ({ ok: true, out: 'ran' }))
    const engine = new HeadlessEngine(
      { dataDir, port: 0, models: ['test-model'], qqOwnerId: 10001 },
      { mcpHandler: { callTool, listAllTools: () => [] }, broadcast: () => {} },
    )
    const registered = new Set(['shell_exec', 'memory_save'])

    const blocked = await executeGovernedLiteToolCall(engine, {
      sessionID: 'private:10001',
      traceId: 'tr-block',
      taskId: 'lite_1',
      tc: { id: 'c1', function: { name: 'shell_exec', arguments: '{"command":"echo secret_token"}' } },
      registeredToolNames: registered,
      verifiedActorId: 10001,
      actorVerified: true,
      ownerConfirmed: true, // bare boolean MUST NOT bypass Round 2 bound token requirement for L4
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.status).toBe('denied')
    expect(callTool).not.toHaveBeenCalled()

    const args = { command: 'git status' }
    const token = issueOwnerConfirmationToken({
      actorId: '10001',
      sessionId: 'private:10001',
      tool: 'shell_exec',
      args,
      taskId: 'lite_1',
    })
    const allowed = await executeGovernedLiteToolCall(engine, {
      sessionID: 'private:10001',
      traceId: 'tr-allow',
      taskId: 'lite_1',
      tc: { id: 'c2', function: { name: 'shell_exec', arguments: JSON.stringify(args) } },
      registeredToolNames: registered,
      verifiedActorId: 10001,
      actorVerified: true,
      confirmationToken: token,
    })
    expect(allowed.ok).toBe(true)
    expect(callTool).toHaveBeenCalledTimes(1)

    // Replay of the exact same confirmation token MUST be rejected
    const replay = await executeGovernedLiteToolCall(engine, {
      sessionID: 'private:10001',
      traceId: 'tr-replay',
      taskId: 'lite_1',
      tc: { id: 'c2b', function: { name: 'shell_exec', arguments: JSON.stringify(args) } },
      registeredToolNames: registered,
      verifiedActorId: 10001,
      actorVerified: true,
      confirmationToken: token,
    })
    expect(replay.ok).toBe(false)
    expect(replay.reasonCode).toBe('CONFIRM_TOKEN_REUSED')
    expect(callTool).toHaveBeenCalledTimes(1)

    await engine.auditLogger.close()
    const rawAudit = readFileSync(join(dataDir, 'agent-audit.jsonl'), 'utf8')
    expect(rawAudit).not.toContain('10001')
    expect(rawAudit).not.toContain('secret_token')
    expect(rawAudit).toContain('tr-block')
    expect(rawAudit).toContain('tr-allow')
    expect(rawAudit).toContain('CONFIRM_TOKEN_REUSED')
  })

  it('recovers interrupted running tasks on engine startup and enforces AbortSignal cancellation + timeout', async () => {
    const dataDir = makeDataDir()
    const seed = new PersistentTaskStore(join(dataDir, 'agent-tasks.json'))
    seed.createTask({ id: 'crash_task', goal: 'studio_turn' })
    seed.transition('crash_task', 'running', 'before_crash')

    const callTool = vi.fn(async () => await new Promise(r => setTimeout(() => r({ ok: true }), 200)))
    const engine = new HeadlessEngine(
      { dataDir, port: 0, models: ['test-model'], qqOwnerId: 10001 },
      { mcpHandler: { callTool, listAllTools: () => [] }, broadcast: () => {} },
    )
    const recovered = engine.taskStore?.getTask('crash_task')
    expect(recovered?.state).toBe('waiting')
    expect(recovered?.recoveredFromCrash).toBe(true)

    const ac = new AbortController()
    const p = executeGovernedLiteToolCall(engine, {
      sessionID: 's1',
      traceId: 'tr-cancel',
      taskId: 'lite_2',
      tc: { id: 'c3', function: { name: 'memory_save', arguments: '{"description":"t","body":"b"}' } },
      registeredToolNames: new Set(['memory_save']),
      verifiedActorId: 10001,
      actorVerified: true,
      signal: ac.signal,
    })
    setTimeout(() => ac.abort(), 15)
    const cancelled = await p
    expect(cancelled.ok).toBe(false)
    expect(cancelled.status).toBe('cancelled')

    const timedOut = await executeGovernedLiteToolCall(engine, {
      sessionID: 's1',
      traceId: 'tr-timeout',
      taskId: 'lite_3',
      tc: { id: 'c4', function: { name: 'memory_save', arguments: '{"description":"t","body":"b"}' } },
      registeredToolNames: new Set(['memory_save']),
      verifiedActorId: 10001,
      actorVerified: true,
      timeoutMs: 25,
    })
    expect(timedOut.ok).toBe(false)
    expect(timedOut.status).toBe('timeout')
    await engine.auditLogger.close()
  })

  it('rejects malformed arguments before reaching governance execution and logs redacted denial', async () => {
    const dataDir = makeDataDir()
    const callTool = vi.fn()
    const engine = new HeadlessEngine(
      { dataDir, port: 0, models: ['test-model'], qqOwnerId: 10001 },
      { mcpHandler: { callTool, listAllTools: () => [] }, broadcast: () => {} },
    )
    const bad = await executeGovernedLiteToolCall(engine, {
      sessionID: 's1',
      traceId: 'tr-bad',
      taskId: 'lite_4',
      tc: { id: 'c5', function: { name: 'memory_save', arguments: '{not-json' } },
      registeredToolNames: new Set(['memory_save']),
    })
    expect(bad.ok).toBe(false)
    expect(bad.status).toBe('denied')
    expect(callTool).not.toHaveBeenCalled()
    expect(engine.recentAuditEvents[0]).toMatchObject({ traceId: 'tr-bad', decision: 'denied', reasonCode: 'INVALID_TOOL_ARGUMENTS' })
    await engine.auditLogger.close()
  })
})
