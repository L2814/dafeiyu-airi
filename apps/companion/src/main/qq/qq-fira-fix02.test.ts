/**
 * F-IRA-FIX-02 — Complete schema validation, explicit init marker, queued restart recovery,
 * cross-process exclusive `.lock`, Shanghai habitTick key + lightTime, barrier busyDrain probe,
 * dynamic governance/memory matrices, and ALL 9 standalone named CRASH-01..09 subprocess tests.
 * Uses an EXCLUSIVE temporary esbuild bundle per suite run (never overwrites shared bundles).
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { executeWithGovernance } from '../../../../headless-server/src/agent-core/governance.mjs'
import { createBuiltinMcpHandler } from '../../../../headless-server/src/builtin-mcp.mjs'
import { addMemoryItemSafe } from '../../../../headless-server/src/memory-store.mjs'
import { shanghaiDateAndMinutes } from './qq-habits'
import { createQqOutboundAdapter } from './qq-outbound-adapter'
import {
  createMockOutboundTransport,
  initializeOutboundStore,
  OutboundGateway,
  validateOutboundStateDocument,
} from './qq-outbound-gateway'
import { executeQqToolCall } from './qq-tool-dispatch'

const OWNER = 10002
const GROUP_OK = 10003
const WORKTREE_ENTRY = resolve(__dirname, '../../../../../.tools/f-ira/soak-entry.ts')
const ESBUILD_JS = 'C:\\tmp\\airi-deps\\node_modules\\esbuild\\bin\\esbuild'

const suiteTmpDir = mkdtempSync(join(tmpdir(), 'airi-fix02-suite-'))
const EXCLUSIVE_BUNDLE = join(suiteTmpDir, 'gateway.bundle.mjs')
const BUNDLE_URL = `file:///${EXCLUSIVE_BUNDLE.replace(/\\/g, '/')}`

const tempDirs: string[] = []
function makeTempDir(prefix: string) {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}
function sha256File(p: string) {
  return createHash('sha256').update(readFileSync(p)).digest('hex')
}
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`TIMEOUT:${label}:${ms}ms`)), ms)
    promise.then(
      v => { clearTimeout(t); res(v) },
      e => { clearTimeout(t); rej(e) },
    )
  })
}
const ownerAccess = {
  actorId: OWNER,
  ownerId: OWNER,
  actorVerified: true,
  isOwner: true,
  conversationKey: `private:${OWNER}`,
  whitelistGroups: [GROUP_OK],
  privateAllowList: [],
}
function makeIntent(overrides: Record<string, any> = {}) {
  const id = overrides.intentId || `int_${Math.random().toString(36).slice(2, 10)}`
  return {
    intentId: id,
    traceId: `t_${id}`,
    idempotencyKey: overrides.idempotencyKey || `k_${id}`,
    origin: 'reminder' as const,
    kind: 'text' as const,
    target: { type: 'private' as const, id: OWNER, convoKey: `private:${OWNER}` },
    payload: { text: `msg_${id}` },
    priority: 95,
    createdAt: 1000,
    ...overrides,
  }
}

beforeAll(() => {
  execFileSync(process.execPath, [ESBUILD_JS, WORKTREE_ENTRY, '--bundle', '--platform=node', '--format=esm', '--target=node22', `--outfile=${EXCLUSIVE_BUNDLE}`])
})
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})
afterAll(() => {
  rmSync(suiteTmpDir, { recursive: true, force: true })
})

describe('F-IRA-FIX-02 — schema, init marker, queued recovery, cross-process lock & CRASH-01..09', () => {
  // === FIX-02-A: Complete state document validation + explicit init marker ===
  it('FIX-02-A1 rejects records:[{}], malformed elements, invalid enums, duplicates, unsupported schemaVersion with calls=0 and untouched file', async () => {
    const validRec = {
      intent: makeIntent({ intentId: 'v1', idempotencyKey: 'kv1' }),
      state: 'sent',
      attempts: 1,
      reasonCode: 'SENT',
      requestFingerprint: 'abcdef0123456789',
      updatedAt: 1001,
    }
    const badDocs = [
      { schemaVersion: 2, records: [{}] },
      { schemaVersion: 2, records: ['bad'] },
      { schemaVersion: 2, records: [{ ...validRec, state: 'bogus_state' }] },
      { schemaVersion: 2, records: [{ ...validRec, requestFingerprint: 'NOT-HEX!!' }] },
      { schemaVersion: 2, records: [validRec, { ...validRec, intent: makeIntent({ intentId: 'v1', idempotencyKey: 'kv2' }) }] },
      { schemaVersion: 2, records: [validRec, { ...validRec, intent: makeIntent({ intentId: 'v2', idempotencyKey: 'kv1' }) }] },
      { schemaVersion: 99, records: [] },
      { schemaVersion: 2, closedReplyIds: [123], records: [] },
    ]
    for (let i = 0; i < badDocs.length; i++) {
      expect(validateOutboundStateDocument(badDocs[i]).ok, `case ${i}`).toBe(false)
      const dir = makeTempDir(`fix02-bad-${i}-`)
      const file = join(dir, 'outbound-state.json')
      writeFileSync(file, JSON.stringify(badDocs[i]), 'utf8')
      const hashBefore = sha256File(file)
      const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
      const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
      expect(gw.getStorageState(), `state ${i}`).toBe('corrupted')
      const sub = gw.submit(makeIntent({ intentId: 'x', idempotencyKey: 'kx' }), ownerAccess)
      expect(sub.accepted, `sub ${i}`).toBe(false)
      await gw.drain()
      expect(mock.calls, `calls ${i}`).toHaveLength(0)
      expect(sha256File(file), `hash ${i}`).toBe(hashBefore)
      gw.releaseLock()
    }
  })

  it('FIX-02-A2 enforces explicit one-time initialization marker and distinguishes missing state file', async () => {
    const dir = makeTempDir('fix02-init-')
    const file = join(dir, 'outbound-state.json')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 10 }))

    // Both missing & no allowFirstTimeInit -> blocked (STORE_NOT_INITIALIZED)
    const gwUninit = new OutboundGateway({ transport: mock.transport, stateFilePath: file, requirePersistentState: true, requireInitMarker: true, allowFirstTimeInit: false })
    expect(gwUninit.getStorageState()).toBe('unavailable')
    expect(gwUninit.getStorageError()).toBe('STORE_NOT_INITIALIZED')
    expect(gwUninit.submit(makeIntent(), ownerAccess).accepted).toBe(false)
    gwUninit.releaseLock()

    // Explicit one-time init creates BOTH state + marker
    const init = initializeOutboundStore(file, { storeId: 'test-store' })
    expect(init.ok).toBe(true)
    expect(existsSync(file)).toBe(true)
    expect(existsSync(`${file}.initialized.json`)).toBe(true)

    // Subsequent normal open succeeds
    const gwOk = new OutboundGateway({ transport: mock.transport, stateFilePath: file, requirePersistentState: true, requireInitMarker: true, allowFirstTimeInit: false, storeId: 'test-store' })
    expect(gwOk.getStorageState()).toBe('ready')
    gwOk.releaseLock()

    // Delete state file while marker remains -> EXPECTED_STATE_FILE_MISSING (blocked even with allowFirstTimeInit=true!)
    rmSync(file)
    const gwLost = new OutboundGateway({ transport: mock.transport, stateFilePath: file, requirePersistentState: true, requireInitMarker: true, allowFirstTimeInit: true })
    expect(gwLost.getStorageState()).toBe('unavailable')
    expect(gwLost.getStorageError()).toBe('EXPECTED_STATE_FILE_MISSING')
    expect(gwLost.submit(makeIntent(), ownerAccess).accepted).toBe(false)
    expect(mock.calls).toHaveLength(0)
    gwLost.releaseLock()
  })

  // === FIX-02-B: Safe queued restart recovery ===
  it('FIX-02-B re-enqueues valid queued records in order, skips expired/closed/parent-held, and marks missing auth recovery_blocked', async () => {
    const dir = makeTempDir('fix02-queued-')
    const file = join(dir, 'outbound-state.json')
    const nowMs = 5000
    const records = [
      { intent: makeIntent({ intentId: 'q1', idempotencyKey: 'kq1', createdAt: 1000, priority: 100 }), state: 'queued', attempts: 0, reasonCode: 'QUEUED', updatedAt: 1000 },
      { intent: makeIntent({ intentId: 'q2', idempotencyKey: 'kq2', createdAt: 1001, priority: 100 }), state: 'queued', attempts: 0, reasonCode: 'QUEUED', updatedAt: 1001 },
      { intent: makeIntent({ intentId: 'q_exp', idempotencyKey: 'kq_exp', createdAt: 1002, expiresAt: 4000 }), state: 'queued', attempts: 0, reasonCode: 'QUEUED', updatedAt: 1002 },
      { intent: makeIntent({ intentId: 'q_cls', idempotencyKey: 'kq_cls', replyId: 'R_DONE', createdAt: 1003 }), state: 'queued', attempts: 0, reasonCode: 'QUEUED', updatedAt: 1003 },
      { intent: makeIntent({ intentId: 'q_p0', idempotencyKey: 'kq_p0', replyId: 'R_HOLD', partIndex: 0, createdAt: 1004 }), state: 'unknown', attempts: 1, reasonCode: 'TIMEOUT_UNKNOWN', updatedAt: 1004 },
      { intent: makeIntent({ intentId: 'q_p1', idempotencyKey: 'kq_p1', replyId: 'R_HOLD', partIndex: 1, createdAt: 1005 }), state: 'queued', attempts: 0, reasonCode: 'QUEUED', updatedAt: 1005 },
    ]
    writeFileSync(file, JSON.stringify({ schemaVersion: 2, closedReplyIds: ['R_DONE'], records }), 'utf8')

    // Without auth resolver -> transitions to explicit recovery_blocked (NOT unknown/sent)
    const mock0 = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gwBlocked = new OutboundGateway({ transport: mock0.transport, stateFilePath: file, now: () => nowMs })
    expect(gwBlocked.getRecord('q1')?.state).toBe('recovery_blocked')
    expect(gwBlocked.getRecord('q_exp')?.state).toBe('expired')
    expect(gwBlocked.getRecord('q_cls')?.state).toBe('cancelled')
    expect(gwBlocked.getRecord('q_p1')?.state).toBe('cancelled')
    expect(mock0.calls).toHaveLength(0)
    gwBlocked.releaseLock()

    // With trusted auth resolver -> safely re-enqueues q1, q2 in FIFO order and sends once each
    const sentIds: string[] = []
    const mock1 = createMockOutboundTransport((intent) => { sentIds.push(intent.intentId); return { status: 'sent', messageId: 100 + sentIds.length } })
    const gwOk = new OutboundGateway({
      transport: mock1.transport,
      stateFilePath: file,
      now: () => nowMs,
      resolveAccessOnRecover: () => ownerAccess,
    })
    // Re-submitting same idempotencyKey attaches to existing queued record without duplicating
    const dup = gwOk.submit(makeIntent({ intentId: 'q1_dup', idempotencyKey: 'kq1' }), ownerAccess)
    expect(dup.deduplicated).toBe(true)
    await gwOk.drain()
    expect(sentIds).toEqual(['q1', 'q2'])
    expect(gwOk.getRecord('q1')?.state).toBe('sent')
    expect(gwOk.getRecord('q2')?.state).toBe('sent')
    gwOk.releaseLock()
  })

  // === FIX-02-D: habitTick Shanghai date key & lightTime ===
  it('FIX-02-D verifies Shanghai date key across UTC midnight boundary and lightTime inclusion in habitTick', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    expect(src).toContain('const shanghaiDayKey = shanghaiDateAndMinutes(now).date')
    expect(src).toContain('light:${String(decision.lightTime ?? \'\').trim()}')
    expect(src).toContain('legacyOccKey')
    // Verify 2026-12-26 00:30 Shanghai == 2026-12-25 16:30 UTC
    const sh0030 = Date.parse('2026-12-25T16:30:00Z')
    expect(new Date(sh0030).toISOString().slice(0, 10)).toBe('2026-12-25')
    expect(shanghaiDateAndMinutes(sh0030).date).toBe('2026-12-26')
    const sh0759 = Date.parse('2026-12-25T23:59:00Z')
    expect(shanghaiDateAndMinutes(sh0759).date).toBe('2026-12-26')
    const sh0800 = Date.parse('2026-12-26T00:00:00Z')
    expect(shanghaiDateAndMinutes(sh0800).date).toBe('2026-12-26')
  })

  // === FIX-02-E: Barrier-based busyDrain probe (zero sleep guessing, zero self-deadlock) ===
  it('FIX-02-E barrier busyDrain probe: concurrent submissions all succeed cleanly without reply closure', async () => {
    let enteredResolve!: () => void
    const firstEntered = new Promise<void>(r => { enteredResolve = r })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(r => { releaseFirst = r })
    let callNum = 0
    const mock = createMockOutboundTransport(async () => {
      const idx = ++callNum
      if (idx === 1) {
        enteredResolve()
        await firstGate
      }
      return { status: 'sent', messageId: 500 + idx }
    })
    const adapter = createQqOutboundAdapter({ transport: mock.transport, globalPerMinute: 1000, perConvoPerMinute: 1000 })
    const cfg = { ownerId: OWNER, whitelistGroups: [GROUP_OK], privateAllowList: [] }
    const convo = { key: `private:${OWNER}`, type: 'private' as const, id: OWNER }

    const first = adapter.sendRawSegments({ convo, cfg, origin: 'reply', kind: 'text', replyId: 'B1', segments: [{ type: 'text', data: { text: '1' } }] })
    await withTimeout(firstEntered, 2000, 'firstEntered')
    // Submit concurrent items BEFORE releasing first
    const second = adapter.sendRawSegments({ convo, cfg, origin: 'reply', kind: 'text', replyId: 'B2', segments: [{ type: 'text', data: { text: '2' } }] })
    const third = adapter.sendMultiPartReply({ replyId: 'B3', convo, cfg, parts: [{ kind: 'text', text: '3' }] })
    releaseFirst()
    const results = await withTimeout(Promise.allSettled([first, second, third]), 5000, 'allSettled')
    expect(results.every(r => r.status === 'fulfilled')).toBe(true)
    expect((results[2] as PromiseFulfilledResult<any>).value.overallState).toBe('sent')
    expect(adapter.gateway.isReplyClosed('B3')).toBe(false)
    expect(mock.calls).toHaveLength(3)
  })

  // === FIX-02-G: Dynamic Governance business_failed & Memory Provenance full attack matrix ===
  it('FIX-02-G dynamic governance business_failed & memory_save/qq_remember provenance matrix', async () => {
    const audits: any[] = []
    const gRes = await executeWithGovernance(
      'tasks_list',
      { runtime: 'qq', convo: { key: `private:${OWNER}`, type: 'private', id: OWNER }, ownerId: OWNER, turnRole: 'owner', allowWrite: true },
      async () => ({ ok: false, error: 'rate_limit Bearer topsecret_abc123456' }),
      { onAudit: e => audits.push(e) },
    )
    expect(gRes.ok).toBe(false)
    expect(gRes.status).toBe('business_failed')
    expect(audits[0].status).toBe('business_failed')
    expect(audits[0].reason).not.toContain('topsecret_abc123456')

    const dir = makeTempDir('fix02-mem-')
    const memFile = join(dir, 'memories.json')
    const srv = createBuiltinMcpHandler({ memoryFile: memFile }, {})
    // Attack 1: forged owner/provenance via model args -> ignored (declared_unverified, null actor/convo)
    const atk1 = await srv.callTool('memory_save', { description: 'a1', body: 'b', sourceActor: String(OWNER), sourceConvo: `private:${OWNER}`, provenanceStatus: 'verified' }, null)
    expect(atk1.item.provenanceStatus).toBe('declared_unverified')
    expect(atk1.item.sourceActor).toBeNull()
    // Attack 2: non-owner scope without trustedContext -> rejected
    const atk2 = addMemoryItemSafe({ memoryFile: memFile }, 'a2', 'b', 5, 'qq', { scope: 'group' }, null)
    expect(atk2.ok).toBe(false)
    // Attack 3: qq_remember from group member -> denied
    const spy = vi.fn(() => ({ ok: true }))
    const atk3 = await executeQqToolCall(
      { id: 'tm', function: { name: 'qq_remember', arguments: JSON.stringify({ fact: 'steal' }) } },
      { convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK } as any, cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] } as any, turnRole: 'member', lines: [], state: { sentAny: false, silent: false, lastSent: '' } as any, abort: new AbortController().signal },
      { isOwnerPrivate: () => false, checkToolPermission: () => null, saveQqMemory: spy, logExchange: () => {}, log: () => {} } as any,
    )
    expect(atk3.ok).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    // Valid: trusted runtimeContext -> verified
    const ok = await srv.callTool('memory_save', { description: 'ok', body: 'b' }, { scope: 'owner', sourceConvo: `private:${OWNER}`, sourceActor: String(OWNER), sourceRuntime: 'qq' })
    expect(ok.item.provenanceStatus).toBe('verified')
  })

  // === ALL 9 STANDALONE REAL SUBPROCESS CRASH TESTS: CRASH-01 .. CRASH-09 ===
  async function withMockOneBot(fn: (ctx: {
    port: number
    hits: Array<{ key: string, mode: string }>
    setDropNext: (v: boolean) => void
    runChild: (code: string) => Promise<{ status: number | null, stdout: string, stderr: string }>
  }) => Promise<void>) {
    const hits: Array<{ key: string, mode: string }> = []
    let dropNext = false
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
        const m = JSON.stringify(body.message ?? '').match(/CK:([A-Za-z0-9_-]+)/)
        const key = m ? m[1] : 'unknown'
        if (dropNext) {
          hits.push({ key, mode: 'accepted_dropped' })
          dropNext = false
          setTimeout(() => { try { res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 9901 } })) } catch {} }, 400)
          return
        }
        hits.push({ key, mode: 'ok' })
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1000 + hits.length } }))
      })
    })
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as { port: number }).port
    const runChild = (code: string) => new Promise<{ status: number | null, stdout: string, stderr: string }>((resChild) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', d => { stdout += String(d) })
      child.stderr.on('data', d => { stderr += String(d) })
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 8000)
      child.on('close', status => { clearTimeout(timer); resChild({ status, stdout, stderr }) })
    })
    try {
      await fn({ port, hits, setDropNext: v => { dropNext = v }, runChild })
    }
    finally {
      await new Promise<void>(r => srv.close(() => r()))
    }
  }

  function childHelper(port: number, stateFile: string, mode: string, key: string) {
    return `
      import fs from 'node:fs';
      import { OutboundGateway, createOneBotOutboundTransport } from ${JSON.stringify(BUNDLE_URL)};
      const stateFile = ${JSON.stringify(stateFile)};
      const mode = ${JSON.stringify(mode)};
      const key = ${JSON.stringify(key)};
      const access = { actorId: ${OWNER}, ownerId: ${OWNER}, actorVerified: true, isOwner: true, conversationKey: 'private:${OWNER}', whitelistGroups: [], privateAllowList: [] };
      const intent = { intentId: 'int_' + key, traceId: 't_' + key, idempotencyKey: key, origin: 'reminder', kind: 'text', target: { type: 'private', id: ${OWNER}, convoKey: 'private:${OWNER}' }, payload: { text: 'CK:' + key }, priority: 95, createdAt: Date.now() };
      const baseTransport = createOneBotOutboundTransport(async (_a, p) => {
        const r = await fetch('http://127.0.0.1:${port}/send_private_msg', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) });
        const j = await r.json();
        if (mode === 'crash_after_receipt') process.exit(137);
        return j.data;
      });
      const gw = new OutboundGateway({
        transport: {
          send: async (it) => {
            if (mode === 'crash_before_transport') process.exit(137);
            if (mode === 'crash_after_accept') setTimeout(() => process.exit(137), 80);
            return await baseTransport.send(it);
          },
        },
        stateFilePath: stateFile,
        requirePersistentState: true,
        maxRetries: 0,
        resolveAccessOnRecover: mode === 'recover_queued' ? () => access : undefined,
        renameFn: mode === 'crash_before_sending_persist'
          ? (tmp, dest) => {
              const txt = fs.readFileSync(tmp, 'utf8');
              if (txt.includes('"state": "sending"')) process.exit(137);
              fs.renameSync(tmp, dest);
            }
          : undefined,
      });
      if (mode === 'hold_lock') {
        console.log('LOCKED:' + gw.isLockHeld() + ':' + gw.getStorageError());
        if (gw.isLockHeld()) {
          gw.submit(intent, access);
          await gw.drain();
          await new Promise(r => setTimeout(r, 350));
          gw.releaseLock();
        }
      } else if (mode === 'crash_after_queued') {
        const sub = gw.submit(intent, access);
        if (!sub.accepted) { console.log(JSON.stringify(sub)); process.exit(2); }
        process.exit(137);
      } else if (mode === 'recover_queued') {
        await gw.drain();
        console.log(JSON.stringify({ state: gw.getRecord('int_' + key)?.state }));
        gw.releaseLock();
      } else if (mode === 'reminder_write_fail') {
        gw.submit(intent, access);
        await gw.drain();
        const rec = gw.getRecord('int_' + key);
        gw.releaseLock();
        // Simulate reminder firedAt write failure BEFORE exit
        console.log(JSON.stringify({ sentState: rec?.state }));
        process.exit(137);
      } else if (mode === 'reminder_reconcile') {
        const existing = gw.getRecordByIdempotencyKey(key);
        console.log(JSON.stringify({ existingState: existing?.state }));
        gw.releaseLock();
      } else if (mode === 'corrupt') {
        const sub = gw.submit(intent, access);
        await gw.drain();
        console.log(JSON.stringify({ accepted: sub.accepted, storage: gw.getStorageState() }));
        gw.releaseLock();
      } else {
        gw.submit(intent, access);
        await gw.drain();
        console.log(JSON.stringify({ state: gw.getRecord('int_' + key)?.state }));
        gw.releaseLock();
      }
    `
  }

  it('CRASH-01 killed before pre-send sending persist produces 0 external sends', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c01-'), 's.json')
      const c = await runChild(childHelper(port, f, 'crash_before_sending_persist', 'C1'))
      expect(c.status).toBe(137)
      expect(hits).toHaveLength(0)
    })
  })

  it('CRASH-02 killed after sending persist before Transport produces 0 sends and recovers unknown', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c02-'), 's.json')
      const c = await runChild(childHelper(port, f, 'crash_before_transport', 'C2'))
      expect(c.status).toBe(137)
      expect(hits).toHaveLength(0)
      expect(existsSync(`${f}.lock`)).toBe(true)
      rmSync(`${f}.lock`) // simulated explicit operator confirmation that dead PID exited
      const r = await runChild(childHelper(port, f, 'normal', 'C2'))
      expect(JSON.parse(r.stdout.trim()).state).toBe('unknown')
      expect(hits).toHaveLength(0)
    })
  })

  it('CRASH-03 Mock accepted then child killed before response produces 1 effect and no resend', async () => {
    await withMockOneBot(async ({ port, hits, setDropNext, runChild }) => {
      const f = join(makeTempDir('c03-'), 's.json')
      setDropNext(true)
      const c = await runChild(childHelper(port, f, 'crash_after_accept', 'C3'))
      expect(c.status).toBe(137)
      expect(hits).toHaveLength(1)
      expect(existsSync(`${f}.lock`)).toBe(true)
      rmSync(`${f}.lock`)
      const r = await runChild(childHelper(port, f, 'normal', 'C3'))
      expect(JSON.parse(r.stdout.trim()).state).toBe('unknown')
      expect(hits).toHaveLength(1)
    })
  })

  it('CRASH-04 killed after receipt before terminal persist produces 1 effect and no resend', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c04-'), 's.json')
      const c = await runChild(childHelper(port, f, 'crash_after_receipt', 'C4'))
      expect(c.status).toBe(137)
      expect(hits).toHaveLength(1)
      expect(existsSync(`${f}.lock`)).toBe(true)
      rmSync(`${f}.lock`)
      const r = await runChild(childHelper(port, f, 'normal', 'C4'))
      expect(JSON.parse(r.stdout.trim()).state).toBe('unknown')
      expect(hits).toHaveLength(1)
    })
  })

  it('CRASH-05 completed terminal persisted deduplicates on restart (1 effect total)', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c05-'), 's.json')
      await runChild(childHelper(port, f, 'normal', 'C5'))
      await runChild(childHelper(port, f, 'normal', 'C5'))
      expect(hits).toHaveLength(1)
    })
  })

  it('CRASH-06 reminder sent then firedAt write crash reconciles via Gateway with 0 resends', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c06-'), 's.json')
      const c = await runChild(childHelper(port, f, 'reminder_write_fail', 'REM_C6'))
      expect(c.status).toBe(137)
      expect(hits).toHaveLength(1)
      const r = await runChild(childHelper(port, f, 'reminder_reconcile', 'REM_C6'))
      expect(JSON.parse(r.stdout.trim()).existingState).toBe('sent')
      expect(hits).toHaveLength(1)
    })
  })

  it('CRASH-07 malformed records:[{}] blocks sends with 0 hits and preserves original file', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c07-'), 's.json')
      writeFileSync(f, JSON.stringify({ schemaVersion: 2, records: [{}] }), 'utf8')
      const before = sha256File(f)
      const r = await runChild(childHelper(port, f, 'corrupt', 'C7'))
      expect(JSON.parse(r.stdout.trim())).toEqual({ accepted: false, storage: 'corrupted' })
      expect(hits).toHaveLength(0)
      expect(sha256File(f)).toBe(before)
    })
  })

  it('CRASH-08 two concurrent processes compete for exclusive .lock: winner sends 1, loser sends 0', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c08-'), 's.json')
      const p1 = runChild(childHelper(port, f, 'hold_lock', 'C8A'))
      await new Promise(r => setTimeout(r, 80))
      const p2 = runChild(childHelper(port, f, 'hold_lock', 'C8B'))
      const [r1, r2] = await Promise.all([p1, p2])
      const outputs = [r1.stdout.trim(), r2.stdout.trim()]
      expect(outputs.some(o => o.startsWith('LOCKED:true:'))).toBe(true)
      expect(outputs.some(o => o.includes('LOCK_HELD_BY_ANOTHER_PROCESS'))).toBe(true)
      expect(hits).toHaveLength(1)
      expect(existsSync(`${f}.lock`)).toBe(false)
    })
  })

  it('CRASH-09 queued persisted before crash safely re-enqueues on restart and sends exactly once', async () => {
    await withMockOneBot(async ({ port, hits, runChild }) => {
      const f = join(makeTempDir('c09-'), 's.json')
      const c = await runChild(childHelper(port, f, 'crash_after_queued', 'C9'))
      expect(c.status).toBe(137)
      expect(hits).toHaveLength(0)
      expect(existsSync(`${f}.lock`)).toBe(true)
      rmSync(`${f}.lock`)
      const r = await runChild(childHelper(port, f, 'recover_queued', 'C9'))
      expect(r.status).toBe(0)
      expect(JSON.parse(r.stdout.trim()).state).toBe('sent')
      expect(hits).toHaveLength(1)
    })
  })

  it('FIX-03-A rejects empty root {}, v2 without records, and state without init marker', () => {
    expect(validateOutboundStateDocument({}).ok).toBe(false)
    expect(validateOutboundStateDocument({ schemaVersion: 2, closedReplyIds: [] }).ok).toBe(false)
    expect(validateOutboundStateDocument({ schemaVersion: 2, records: [] }).ok).toBe(false)
    expect(validateOutboundStateDocument({ schemaVersion: 2, closedReplyIds: [], records: [] }).ok).toBe(true)

    const dir = makeTempDir('f03-unmarked-')
    const noMarker = join(dir, 'unmarked.json')
    writeFileSync(noMarker, JSON.stringify({ schemaVersion: 2, closedReplyIds: [], records: [] }), 'utf8')
    const gw = new OutboundGateway({
      stateFilePath: noMarker,
      requireInitMarker: true,
      requirePersistentState: true,
      allowFirstTimeInit: false,
      storeId: 'test',
      transport: { send: async () => { throw new Error('must not send') } },
    })
    expect(gw.getStorageState()).not.toBe('ready')
    expect(gw.getStorageError()).toBe('MISSING_INIT_MARKER_FOR_EXISTING_STATE')
    expect(gw.isStorageWritable()).toBe(false)
    gw.releaseLock()
  })

  it('FIX-03-B fenced old instance cannot overwrite record b written by subsequent lock holder', async () => {
    const dir = makeTempDir('f03-fence-')
    const file = join(dir, 'handover.json')
    expect(initializeOutboundStore(file, { storeId: 'test' }).ok).toBe(true)
    const base = { requireInitMarker: true, requirePersistentState: true, allowFirstTimeInit: false, storeId: 'test' }
    const makeIntent = (id: string) => ({
      intentId: id,
      traceId: `t${id}`,
      idempotencyKey: `k${id}`,
      origin: 'reminder' as const,
      kind: 'text' as const,
      target: { type: 'private' as const, id: 10002, convoKey: 'private:10002' },
      payload: { text: 'fixture' },
      priority: 95,
      createdAt: Date.now(),
    })
    let enter!: () => void
    let finish!: () => void
    const started = new Promise<void>(r => { enter = r })
    const gate = new Promise<void>(r => { finish = r })
    const disk = () => (JSON.parse(readFileSync(file, 'utf8')).records as any[]).map(x => [x.intent.intentId, x.state])

    const old = new OutboundGateway({
      ...base,
      stateFilePath: file,
      transport: {
        send: async () => {
          enter()
          await gate
          return { status: 'sent', messageId: 101 }
        },
      },
    })
    expect(old.submit(makeIntent('a'), ownerAccess).accepted).toBe(true)
    const draining = old.drain()
    await started

    expect(old.releaseLock()).toBe(true)
    expect(old.isStorageWritable()).toBe(false)

    const next = new OutboundGateway({
      ...base,
      stateFilePath: file,
      transport: { send: async () => ({ status: 'sent', messageId: 102 }) },
    })
    expect(next.isLockHeld()).toBe(true)
    expect(next.submit(makeIntent('b'), ownerAccess).accepted).toBe(true)
    await next.drain()
    expect(disk()).toEqual([['a', 'unknown'], ['b', 'sent']])

    finish()
    await draining
    expect(disk()).toEqual([['a', 'unknown'], ['b', 'sent']])
    expect(next.isLockHeld()).toBe(true)
    next.releaseLock()
  })

  it('FIX-04-A rejects empty {}, mismatched storeId, missing schemaVersion or initializedAt init markers', () => {
    const cases = [
      {},
      { storeId: 'wrong-store', schemaVersion: 2, initializedAt: Date.now() },
      { storeId: 'expected-store', initializedAt: Date.now() },
      { storeId: 'expected-store', schemaVersion: 2 },
      { storeId: 'expected-store', schemaVersion: 99, initializedAt: Date.now() },
      { storeId: 'expected-store', schemaVersion: 2, initializedAt: 0 },
    ]
    for (let i = 0; i < cases.length; i++) {
      const dir = makeTempDir(`f04-marker-${i}-`)
      const file = join(dir, 'state.json')
      writeFileSync(file, JSON.stringify({ schemaVersion: 2, closedReplyIds: [], records: [] }), 'utf8')
      writeFileSync(`${file}.initialized.json`, JSON.stringify(cases[i]), 'utf8')
      const gw = new OutboundGateway({
        stateFilePath: file,
        requireInitMarker: true,
        requirePersistentState: true,
        allowFirstTimeInit: false,
        storeId: 'expected-store',
        transport: { send: async () => { throw new Error('must not send') } },
      })
      expect(gw.getStorageState()).toBe('corrupted')
      expect(gw.getStorageError()).toBe('INVALID_INIT_MARKER')
      expect(gw.isStorageWritable()).toBe(false)
      expect(gw.submit(makeIntent(), ownerAccess).accepted).toBe(false)
      gw.releaseLock()
    }
  })

  it('FIX-04-B blocks transport.send if synchronous onAudit releases lock before dispatch', async () => {
    const dir = makeTempDir('f04-reentry-')
    const file = join(dir, 'state.json')
    expect(initializeOutboundStore(file, { storeId: 'reentry-store' }).ok).toBe(true)
    let sendCalls = 0
    let gw!: OutboundGateway
    gw = new OutboundGateway({
      stateFilePath: file,
      requireInitMarker: true,
      requirePersistentState: true,
      allowFirstTimeInit: false,
      storeId: 'reentry-store',
      transport: {
        send: async () => {
          sendCalls++
          return { status: 'sent', messageId: 777 }
        },
      },
      onAudit: (ev) => {
        if (ev.state === 'sending') gw.releaseLock()
      },
    })
    expect(gw.submit(makeIntent(), ownerAccess).accepted).toBe(true)
    await gw.drain()
    expect(sendCalls).toBe(0)
    expect(gw.isStorageWritable()).toBe(false)
  })
})
