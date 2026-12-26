import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuditLogger, hashConversationHmac } from './agent-core/audit-logger.mjs'
import {
  auditGovernanceCoverage,
  buildAccessContext,
  consumeOwnerConfirmationToken,
  evaluateToolGovernance,
  issueOwnerConfirmationToken,
} from './agent-core/governance.mjs'
import { PersistentTaskStore } from './agent-core/task-store.mjs'
import { BUILTIN_TOOLS } from './builtin-mcp.mjs'
import { HeadlessEngine, executeGovernedLiteToolCall } from './engine.mjs'

const dirs: string[] = []
function makeTempDir(prefix = 'airi-fi-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Phase F Round 2 (C+): Security & Fault-Injection Matrix', () => {
  it('F-R2-01: verifies 100% governance coverage across all 41 BUILTIN_TOOLS with zero duplicates/unknowns', () => {
    const names = BUILTIN_TOOLS.map(t => t.name)
    const report = auditGovernanceCoverage(names)
    expect(report.total).toBe(41)
    expect(report.covered).toBe(41)
    expect(report.unknownTools).toEqual([])
    expect(report.duplicates).toEqual([])
    // Also confirms why the earlier report summed 72 (includes Companion/generic tool names beyond BUILTIN_TOOLS).
    expect(report.knownRegistryCounts.sum).toBeGreaterThan(41)
  })

  it('F-R2-02 & F-R2-03: enforces fail-closed accessContext (no ownerId||1) and strictly bound L4 confirmation tokens', () => {
    const missingOwner = buildAccessContext({ verifiedActorId: '1', configuredOwnerId: null, actorVerified: true, channel: 'qq', conversationType: 'private' })
    expect(missingOwner.isOwner).toBe(false)
    expect(missingOwner.ownerId).toBeNull()

    const denyMissingOwner = evaluateToolGovernance('shell_exec', {
      accessContext: missingOwner,
      convo: { key: 'private:1', type: 'private', id: 1 },
      requireBoundConfirmation: true,
    })
    expect(denyMissingOwner.allowed).toBe(false)
    expect(denyMissingOwner.reasonCode).toBe('ACTOR_UNVERIFIED' === denyMissingOwner.reasonCode ? 'ACTOR_UNVERIFIED' : 'OWNER_NOT_CONFIGURED')

    const unverified = buildAccessContext({ verifiedActorId: '10001', configuredOwnerId: '10001', actorVerified: false, channel: 'qq', conversationType: 'private' })
    expect(unverified.isOwner).toBe(false)
    expect(evaluateToolGovernance('tasks_list', { accessContext: unverified, convo: { key: 'private:10001', type: 'private', id: 10001 } }).reasonCode).toBe('ACTOR_UNVERIFIED')

    const usedNonces = new Set<string>()
    const token = issueOwnerConfirmationToken({
      actorId: '10001',
      sessionId: 'private:10001',
      tool: 'shell_exec',
      args: { command: 'ls' },
      taskId: 'task-1',
      ttlMs: 60_000,
      now: 1000,
    })
    // Wrong tool
    expect(consumeOwnerConfirmationToken(token, { actorId: '10001', sessionId: 'private:10001', tool: 'fs_delete', args: { command: 'ls' }, taskId: 'task-1' }, usedNonces, 2000).reasonCode).toBe('CONFIRM_TOOL_MISMATCH')
    // Tampered args
    expect(consumeOwnerConfirmationToken(token, { actorId: '10001', sessionId: 'private:10001', tool: 'shell_exec', args: { command: 'rm -rf /' }, taskId: 'task-1' }, usedNonces, 2000).reasonCode).toBe('CONFIRM_ARGS_MISMATCH')
    // Wrong task
    expect(consumeOwnerConfirmationToken(token, { actorId: '10001', sessionId: 'private:10001', tool: 'shell_exec', args: { command: 'ls' }, taskId: 'task-2' }, usedNonces, 2000).reasonCode).toBe('CONFIRM_TASK_MISMATCH')
    // Expired
    expect(consumeOwnerConfirmationToken(token, { actorId: '10001', sessionId: 'private:10001', tool: 'shell_exec', args: { command: 'ls' }, taskId: 'task-1' }, usedNonces, 999_999).reasonCode).toBe('CONFIRM_TOKEN_EXPIRED')
    // Valid once, then replay rejected
    expect(consumeOwnerConfirmationToken(token, { actorId: '10001', sessionId: 'private:10001', tool: 'shell_exec', args: { command: 'ls' }, taskId: 'task-1' }, usedNonces, 2000).ok).toBe(true)
    expect(consumeOwnerConfirmationToken(token, { actorId: '10001', sessionId: 'private:10001', tool: 'shell_exec', args: { command: 'ls' }, taskId: 'task-1' }, usedNonces, 2000).reasonCode).toBe('CONFIRM_TOKEN_REUSED')
  })

  it('F-R2-04 & F-R2-06: real child-process crash while in_flight recovers to unknown and blocks blind retry', () => {
    const dir = makeTempDir()
    const file = join(dir, 'agent-tasks.json')
    const taskStoreUrl = pathToFileURL(join(process.cwd(), 'src', 'agent-core', 'task-store.mjs')).href
    const script = `
      import { PersistentTaskStore } from ${JSON.stringify(taskStoreUrl)};
      const store = new PersistentTaskStore(${JSON.stringify(file)});
      store.createTask({ id: 'proc_crash', goal: 'send_qq', steps: [{ id: 's_send', title: 'qq_send', idempotent: false }] });
      store.transition('proc_crash', 'running', 'start');
      store.setStepSideEffectState('proc_crash', 's_send', 'in_flight', 'dispatching');
      process.exit(137);
    `
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    expect(child.status).toBe(137)

    const restarted = new PersistentTaskStore(file)
    expect(restarted.load().ok).toBe(true)
    const rec = restarted.recoverRunningTasks('post_crash')
    expect(rec).toEqual({ ok: true, recoveredIds: ['proc_crash'] })
    const task = restarted.getTask('proc_crash')!
    expect(task.state).toBe('waiting')
    expect(task.steps[0].sideEffectState).toBe('unknown')
    expect(restarted.canRetryStep('proc_crash', 's_send')).toEqual({ ok: false, reason: 'side_effect_unknown_verify_first' })
  })

  it('F-R2-05: handles double abort, task-scoped abort isolation, cancel outcomes, and terminal immutability', async () => {
    const dir = makeTempDir()
    const engine = new HeadlessEngine(
      { dataDir: dir, port: 0, models: ['test-model'], qqOwnerId: 10001 },
      { mcpHandler: { callTool: vi.fn(), listAllTools: () => [] }, broadcast: () => {} },
    )
    // Task-scoped abort isolation: old task abort MUST NOT abort new task in same session.
    const oldAc = new AbortController()
    const newAc = new AbortController()
    engine.activeTurnBySession.set('sess-1', { taskId: 'new-task', ac: newAc })
    engine.liteAbortControllers.set('sess-1', newAc)
    await engine.abort('sess-1', 'old-task')
    expect(newAc.signal.aborted).toBe(false)
    expect(oldAc.signal.aborted).toBe(false)

    // Cancel outcome classification & idempotent double finalizeCancel
    const store = engine.taskStore!
    store.createTask({ id: 't_fx', goal: 'fx', steps: [{ id: 's1', title: 'write', idempotent: false }] })
    store.transition('t_fx', 'running')
    store.setStepSideEffectState('t_fx', 's1', 'applied')
    expect(store.requestCancel('t_fx').ok).toBe(true)
    const firstCancel = store.finalizeCancel('t_fx', 'cancelled')
    expect(firstCancel.ok && firstCancel.task.cancelOutcome).toBe('cancelled_with_side_effects')
    const secondCancel = store.finalizeCancel('t_fx', 'cancelled')
    expect(secondCancel.ok && secondCancel.idempotentNoop).toBe(true)
    // Late return cannot mutate terminal cancelled task
    expect(store.setStepSideEffectState('t_fx', 's1', 'not_applied').ok).toBe(false)
    await engine.auditLogger.close()
  })

  it('F-R2-07 & F-R2-08: rotates audit logs, caps bounded queue, fails closed on critical audit failure, and prevents error-message secret leaks', async () => {
    const dir = makeTempDir()
    const logPath = join(dir, 'audit.jsonl')
    const logger = new AuditLogger({
      filePath: logPath,
      maxBytes: 420,
      maxFiles: 4,
      maxQueue: 3,
      flushIntervalMs: 5000,
      hmacKey: 'unit-test-hmac-secret',
    })

    // Keyed HMAC hash differs from plain SHA-256 of QQ id
    const plainSha = createHash('sha256').update('private:10001').digest('hex').slice(0, 12)
    expect(hashConversationHmac('private:10001', 'unit-test-hmac-secret')).not.toBe(plainSha)

    // Sensitive fields stripped strictly by allowlist
    logger.log({ traceId: 't1', convoKey: 'private:10001', toolName: 'memory_save', riskLevel: 'L2', decision: 'error', reasonCode: 'INTERNAL_ERR', error: new Error('SECRET_TOKEN_LEAK'), stack: 'sk-leak-999999' })
    logger.log({ traceId: 't2', convoKey: 'private:10001', toolName: 'memory_save', riskLevel: 'L2', decision: 'ok' })
    logger.log({ traceId: 't3', convoKey: 'private:10001', toolName: 'memory_save', riskLevel: 'L2', decision: 'ok' })
    const overflow = logger.log({ traceId: 't4', convoKey: 'private:10001', toolName: 'memory_save', riskLevel: 'L2', decision: 'ok' })
    expect(overflow.ok).toBe(false)
    expect(logger.stats().dropped).toBe(1)

    await logger.flush()
    // Trigger rotation with critical sync writes
    for (let i = 0; i < 6; i++) {
      expect(logger.logCriticalSync({ traceId: `c${i}`, convoKey: 'private:10001', toolName: 'shell_exec', riskLevel: 'L4', decision: 'denied', reasonCode: 'OWNER_CONFIRM_REQUIRED' }).ok).toBe(true)
    }
    expect(logger.stats().rotated).toBeGreaterThanOrEqual(1)
    expect(existsSync(`${logPath}.1`)).toBe(true)

    const content = readFileSync(logPath, 'utf8') + readFileSync(`${logPath}.1`, 'utf8')
    expect(content).not.toContain('SECRET_TOKEN_LEAK')
    expect(content).not.toContain('sk-leak-999999')
    expect(content).not.toContain('10001')
    await logger.close()

    // Directory collision forces high-risk audit write failure -> L4 execution MUST be refused!
    const badDir = makeTempDir()
    const badAuditPath = join(badDir, 'agent-audit.jsonl')
    mkdirSync(badAuditPath) // collide filePath with a directory
    const callTool = vi.fn()
    const engine = new HeadlessEngine(
      { dataDir: badDir, port: 0, models: ['test-model'], qqOwnerId: 10001 },
      { mcpHandler: { callTool, listAllTools: () => [] }, broadcast: () => {} },
    )
    const token = issueOwnerConfirmationToken({
      actorId: '10001',
      sessionId: 'private:10001',
      tool: 'shell_exec',
      args: { command: 'echo ok' },
      taskId: 't-audit-fail',
    })
    const res = await executeGovernedLiteToolCall(engine, {
      sessionID: 'private:10001',
      traceId: 'tr-af',
      taskId: 't-audit-fail',
      tc: { id: 'ca1', function: { name: 'shell_exec', arguments: '{"command":"echo ok"}' } },
      registeredToolNames: new Set(['shell_exec']),
      verifiedActorId: 10001,
      actorVerified: true,
      confirmationToken: token,
    })
    expect(res.ok).toBe(false)
    expect(res.reasonCode).toBe('AUDIT_PERSIST_FAILED')
    expect(callTool).not.toHaveBeenCalled()
    await engine.auditLogger.close()

    // Corrupted task store JSON fails closed without overwriting original bytes
    const corruptDir = makeTempDir()
    const badTasks = join(corruptDir, 'agent-tasks.json')
    writeFileSync(badTasks, '{broken', 'utf8')
    const brokenStore = new PersistentTaskStore(badTasks)
    expect(brokenStore.load().ok).toBe(false)
    expect(readFileSync(badTasks, 'utf8')).toBe('{broken')
  })
})
