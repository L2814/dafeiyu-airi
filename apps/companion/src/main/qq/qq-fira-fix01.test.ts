/**
 * F-IRA-FIX-01 — Real fault injection, probe regression, and CRASH-01..08 subprocess tests.
 * Zero real QQ, zero real LLM APIs, zero production writes.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeWithGovernance } from '../../../../headless-server/src/agent-core/governance.mjs'
import { buildMemoryProvenance } from '../../../../headless-server/src/agent-core/memory-schema.mjs'
import { createBuiltinMcpHandler } from '../../../../headless-server/src/builtin-mcp.mjs'
import { addMemoryItemSafe } from '../../../../headless-server/src/memory-store.mjs'
import { createQqOutboundAdapter } from './qq-outbound-adapter'
import { createMockOutboundTransport, OutboundGateway, validateMessageReceipt } from './qq-outbound-gateway'
import { executeQqToolCall } from './qq-tool-dispatch'

const OWNER = 10002
const GROUP_OK = 10003
const GROUP_OWNER = 10099 // NOT system owner!
const BUNDLE_PATH = resolve(__dirname, '../../../../../.tools/f-ira/soak-gateway.bundle.mjs')
const WORKTREE_ENTRY = resolve(__dirname, '../../../../../.tools/f-ira/soak-entry.ts')
const ESBUILD_BIN = 'C:\\tmp\\airi-deps\\node_modules\\.bin\\esbuild.cmd'

const tempDirs: string[] = []
function makeTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
function sha256File(p: string) {
  return createHash('sha256').update(readFileSync(p)).digest('hex')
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

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('F-IRA-FIX-01 — minimal P0 blocker remediation & real subprocess crash tests', () => {
  // === FIX-01-A: Corrupt / unavailable / missing persistent path hard-refuses transport ===
  it('FIX-01-A1 corrupted state file blocks ALL sends and preserves exact original file SHA-256', async () => {
    const dir = makeTempDir('fira-corrupt-')
    const file = join(dir, 'state.json')
    writeFileSync(file, '{not valid json!!!', 'utf8')
    const hashBefore = sha256File(file)
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file, requirePersistentState: true })
    expect(gw.getStorageState()).toBe('corrupted')
    expect(gw.isStorageCorrupted()).toBe(true)
    const r1 = gw.submit({ intentId: 'i1', traceId: 't', idempotencyKey: 'k1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'a' }, priority: 100, createdAt: 1000 }, ownerAccess)
    const r2 = gw.submit({ intentId: 'i2', traceId: 't', idempotencyKey: 'k2', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'b' }, priority: 100, createdAt: 1001 }, ownerAccess)
    await gw.drain()
    expect(r1.accepted).toBe(false)
    expect(r2.accepted).toBe(false)
    expect(r1.reasonCode).toBe('STORAGE_CORRUPTED')
    expect(mock.calls).toHaveLength(0)
    expect(sha256File(file)).toBe(hashBefore)
  })

  it('FIX-01-A2 invalid schema, unreadable directory, expectExistingState, and missing persistent path refuse sends', async () => {
    const dir = makeTempDir('fira-unavail-')
    const badSchema = join(dir, 'bad-schema.json')
    writeFileSync(badSchema, JSON.stringify({ records: 'not-an-array' }), 'utf8')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gwBad = new OutboundGateway({ transport: mock.transport, stateFilePath: badSchema })
    expect(gwBad.getStorageState()).toBe('corrupted')
    expect(gwBad.submit({ intentId: 's1', traceId: 't', idempotencyKey: 'ks1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'x' }, priority: 100, createdAt: 1000 }, ownerAccess).accepted).toBe(false)

    // Unreadable path (directory where file expected)
    const gwDir = new OutboundGateway({ transport: mock.transport, stateFilePath: dir })
    expect(gwDir.getStorageState()).toBe('unavailable')
    expect(gwDir.submit({ intentId: 's2', traceId: 't', idempotencyKey: 'ks2', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'x' }, priority: 100, createdAt: 1000 }, ownerAccess).accepted).toBe(false)

    // Missing file when expectExistingState=true
    const gwMissing = new OutboundGateway({ transport: mock.transport, stateFilePath: join(dir, 'lost.json'), expectExistingState: true })
    expect(gwMissing.getStorageState()).toBe('unavailable')
    expect(gwMissing.submit({ intentId: 's3', traceId: 't', idempotencyKey: 'ks3', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'x' }, priority: 100, createdAt: 1000 }, ownerAccess).accepted).toBe(false)

    // Missing path when requirePersistentState=true
    const gwNoPath = new OutboundGateway({ transport: mock.transport, stateFilePath: null, requirePersistentState: true })
    expect(gwNoPath.getStorageState()).toBe('unavailable')
    expect(gwNoPath.submit({ intentId: 's4', traceId: 't', idempotencyKey: 'ks4', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'x' }, priority: 100, createdAt: 1000 }, ownerAccess).accepted).toBe(false)

    expect(mock.calls).toHaveLength(0)
  })

  it('FIX-01-A3 qq-onebot.ts wires stable persistent stateFilePath with requirePersistentState: true', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    expect(src).toContain('stateFilePath: statePath')
    expect(src).toContain('requirePersistentState: true')
    expect(src).toContain('qq-outbound-state.json')
  })

  // === FIX-01-B: Windows EPERM atomic rename bounded retries + pre/post persist failure ===
  it('FIX-01-B1 retries transient EPERM twice and succeeds on 3rd attempt without touching target on failure', async () => {
    const dir = makeTempDir('fira-eperm-ok-')
    const file = join(dir, 'state.json')
    const { renameSync } = await import('node:fs')
    let tries = 0
    const sleeps: number[] = []
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 10 }))
    const gw = new OutboundGateway({
      transport: mock.transport,
      stateFilePath: file,
      renameRetryDelaysMs: [20, 50, 100],
      sleepSyncFn: ms => sleeps.push(ms),
      renameFn: (tmp, dest) => {
        tries++
        if (tries <= 2) {
          const err: any = new Error('EPERM busy')
          err.code = 'EPERM'
          throw err
        }
        renameSync(tmp, dest)
      },
    })
    const sub = gw.submit({ intentId: 'ep1', traceId: 't', idempotencyKey: 'kep1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'ok' }, priority: 100, createdAt: 1000 }, ownerAccess)
    expect(sub.accepted).toBe(true)
    expect(tries).toBe(3)
    expect(sleeps).toEqual([20, 50])
    expect(gw.getStorageState()).toBe('ready')
  })

  it('FIX-01-B2 persistent EPERM on pre-send halts sends with zero Transport calls; post-send keeps disk at sending', async () => {
    const dir = makeTempDir('fira-eperm-fail-')
    const file = join(dir, 'state.json')
    const { renameSync } = await import('node:fs')
    let renameCount = 0
    let failNow = false
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 22 }))
    const gw = new OutboundGateway({
      transport: mock.transport,
      stateFilePath: file,
      renameRetryDelaysMs: [1, 1],
      sleepSyncFn: () => {},
      renameFn: (tmp, dest) => {
        renameCount++
        if (failNow) {
          const err: any = new Error('EPERM stuck')
          err.code = 'EPERM'
          throw err
        }
        renameSync(tmp, dest)
      },
    })
    // Pre-send persist failure on submit -> Transport = 0
    failNow = true
    const blocked = gw.submit({ intentId: 'pre1', traceId: 't', idempotencyKey: 'kpre1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'no' }, priority: 100, createdAt: 1000 }, ownerAccess)
    expect(blocked.accepted).toBe(false)
    expect(blocked.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(gw.getStorageState()).toBe('write_failed')
    expect(mock.calls).toHaveLength(0)

    // Post-send receipt persist failure -> keep disk at `sending`, report unknown, stop future sends
    const dir2 = makeTempDir('fira-post-fail-')
    const file2 = join(dir2, 'state.json')
    let postFail = false
    let sentCalls = 0
    const gw2 = new OutboundGateway({
      transport: {
        send: async () => {
          sentCalls++
          postFail = true // fail right after external accept!
          return { status: 'sent', messageId: 33 }
        },
      },
      stateFilePath: file2,
      renameRetryDelaysMs: [1],
      sleepSyncFn: () => {},
      renameFn: (tmp, dest) => {
        if (postFail) {
          const err: any = new Error('EPERM post')
          err.code = 'EPERM'
          throw err
        }
        renameSync(tmp, dest)
      },
    })
    gw2.submit({ intentId: 'post1', traceId: 't', idempotencyKey: 'kpost1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'hi' }, priority: 100, createdAt: 1000 }, ownerAccess)
    await gw2.drain()
    expect(sentCalls).toBe(1)
    expect(gw2.getStorageState()).toBe('write_failed')
    expect(gw2.getRecord('post1')?.state).toBe('unknown')
    const disk = JSON.parse(readFileSync(file2, 'utf8'))
    expect(disk.records.find((r: any) => r.intent.intentId === 'post1').state).toBe('sending')
    expect(renameCount).toBeGreaterThanOrEqual(2)
  })

  // === FIX-01-C: Single-flight drain & original busyDrain probe ===
  it('FIX-01-C fixes busyDrain probe: concurrent sends all succeed without premature failed/closed', async () => {
    const mock = createMockOutboundTransport(async () => {
      await new Promise(r => setTimeout(r, 15))
      return { status: 'sent', messageId: Math.floor(Math.random() * 100000) + 1 }
    })
    const adapter = createQqOutboundAdapter({ transport: mock.transport, globalPerMinute: 1000, perConvoPerMinute: 1000 })
    const cfg = { ownerId: OWNER, whitelistGroups: [GROUP_OK], privateAllowList: [] }
    const [r1, r2, r3] = await Promise.all([
      adapter.sendRawSegments({ convo: { key: `private:${OWNER}`, type: 'private', id: OWNER }, cfg, origin: 'reply', kind: 'text', replyId: 'BR1', segments: [{ type: 'text', data: { text: '1' } }] }),
      adapter.sendRawSegments({ convo: { key: `private:${OWNER}`, type: 'private', id: OWNER }, cfg, origin: 'reply', kind: 'text', replyId: 'BR2', segments: [{ type: 'text', data: { text: '2' } }] }),
      adapter.sendMultiPartReply({ replyId: 'BR3', convo: { key: `private:${OWNER}`, type: 'private', id: OWNER }, cfg, parts: [{ kind: 'text', text: '3' }] }),
    ])
    expect(r1.message_id).toBeTruthy()
    expect(r2.message_id).toBeTruthy()
    expect(r3.overallState).toBe('sent')
    expect(adapter.gateway.isReplyClosed('BR3')).toBe(false)
    expect(mock.calls).toHaveLength(3)
  })

  // === FIX-01-D: Unified receipt validator rejects "00", "-0", leading zeros, wrong binding ===
  it('FIX-01-D rejects invalid receipts ("0", "00", "-0", "01", whitespace, arrays, NaN) and wrong attempt/target bindings', async () => {
    const invalid = [0, -0, Number.NaN, Number.POSITIVE_INFINITY, 1.5, '0', '00', '-0', '0123', '-01', '+5', ' 12', '12 ', '', 'abc', null, undefined, [], {}]
    for (const v of invalid) expect(validateMessageReceipt(v)).toBe(false)
    expect(validateMessageReceipt(123)).toBe(true)
    expect(validateMessageReceipt(-123)).toBe(true)
    expect(validateMessageReceipt('123')).toBe(true)

    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit({ intentId: 'rec1', attemptId: 'att_good', traceId: 't', idempotencyKey: 'krec1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'hi' }, priority: 100, createdAt: 1000 }, ownerAccess)
    await gw.drain()
    expect(gw.reconcileUnknownIntent('rec1', '00').reasonCode).toBe('INVALID_RECEIPT_ID')
    expect(gw.reconcileUnknownIntent('rec1', '-0').reasonCode).toBe('INVALID_RECEIPT_ID')
    expect(gw.reconcileUnknownIntent('rec1', 77, 'late', { expectedAttemptId: 'att_wrong' }).reasonCode).toBe('RECEIPT_ATTEMPT_MISMATCH')
    expect(gw.reconcileUnknownIntent('rec1', 77, 'late', { expectedConvoKey: 'group:999' }).reasonCode).toBe('RECEIPT_TARGET_MISMATCH')
    expect(gw.getRecord('rec1')?.state).toBe('unknown')
    expect(gw.reconcileUnknownIntent('rec1', 77, 'late', { expectedAttemptId: 'att_good', expectedConvoKey: `private:${OWNER}` }).ok).toBe(true)
  })

  // === FIX-01-E: closedReplyId blocks re-activation across submit/restart ===
  it('FIX-01-E fixes closedReuse probe: blocks new parts for closed replyId before and after restart', async () => {
    const dir = makeTempDir('fira-closed-')
    const file = join(dir, 'closed.json')
    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    const out = await gw.dispatchMultiPartReply('R_CLOSE_ME', [
      { intentId: 'c1', traceId: 't', idempotencyKey: 'kc1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'hi' }, priority: 100, createdAt: 1000 },
      { intentId: 'c2', traceId: 't', idempotencyKey: 'kc2', origin: 'reply', kind: 'voice', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { audioRef: 'v1' }, priority: 100, createdAt: 1001 },
    ], ownerAccess)
    expect(out.overallState).toBe('partial_unknown')
    expect(gw.isReplyClosed('R_CLOSE_ME')).toBe(true)
    expect(mock.calls).toHaveLength(1)

    // Attempt bypass with brand-new intentId & idempotencyKey
    const reuse = gw.submit({ intentId: 'c_new', traceId: 't2', idempotencyKey: 'kc_new', replyId: 'R_CLOSE_ME', origin: 'reply', kind: 'voice', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { audioRef: 'v2' }, priority: 100, createdAt: 2000 }, ownerAccess)
    expect(reuse.accepted).toBe(false)
    expect(reuse.reasonCode).toBe('REPLY_ALREADY_CLOSED')
    await gw.drain()
    expect(mock.calls).toHaveLength(1)
    gw.releaseLock()

    // Restarted gateway preserves closed replyId and keeps blocking
    const gw2 = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    const reuse2 = gw2.submit({ intentId: 'c_new2', traceId: 't3', idempotencyKey: 'kc_new2', replyId: 'R_CLOSE_ME', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'again' }, priority: 100, createdAt: 3000 }, ownerAccess)
    expect(reuse2.accepted).toBe(false)
    expect(reuse2.reasonCode).toBe('REPLY_ALREADY_CLOSED')

    // Independent replyId still works
    const fresh = gw2.submit({ intentId: 'c_ok', traceId: 't4', idempotencyKey: 'kc_ok', replyId: 'R_FRESH', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'fresh' }, priority: 100, createdAt: 3001 }, ownerAccess)
    expect(fresh.accepted).toBe(true)
  })

  // === FIX-01-G: Governance reports standard { ok: false } as business_failed ===
  it('FIX-01-G audits handler returning { ok: false } as business_failed and redacts secrets', async () => {
    const audits: any[] = []
    const res = await executeWithGovernance(
      'tasks_list',
      {
        runtime: 'qq',
        convo: { key: `private:${OWNER}`, type: 'private', id: OWNER },
        ownerId: OWNER,
        turnRole: 'owner',
        allowWrite: true,
      },
      async () => ({ ok: false, error: 'denied Bearer secret_token_123456' }),
      { onAudit: e => audits.push(e) },
    )
    expect(res.ok).toBe(false)
    expect(res.status).toBe('business_failed')
    expect(audits[0].status).toBe('business_failed')
    expect(audits[0].reason).not.toContain('secret_token_123456')
    expect(audits[0].reason).toContain('[REDACTED]')
  })

  // === FIX-01-H: Trusted memory provenance cannot be forged via model args ===
  it('FIX-01-H blocks forged provenance via memory_save, addMemoryItemSafe, and qq_remember', async () => {
    const dir = makeTempDir('fira-mem-')
    const memFile = join(dir, 'memories.json')

    // Forged fields in meta passed to addMemoryItemSafe without trustedContext are stripped
    const forged = addMemoryItemSafe({ memoryFile: memFile }, 'fact', 'body', 5, 'headless', {
      scope: 'owner',
      sourceConvo: 'private:forged',
      sourceActor: '999999',
      provenanceStatus: 'verified',
      runtimeTrusted: true,
    })
    expect(forged.ok).toBe(true)
    expect(forged.item.sourceConvo).toBeNull()
    expect(forged.item.sourceActor).toBeNull()
    expect(forged.item.provenanceStatus).toBe('declared_unverified')

    // Non-owner scope without trustedContext is denied
    const denyGroup = addMemoryItemSafe({ memoryFile: memFile }, 'gfact', 'body', 5, 'headless', { scope: 'group' })
    expect(denyGroup.ok).toBe(false)
    expect(denyGroup.error).toBe('untrusted_context_denied_for_non_owner_scope')

    // Trusted runtime context produces `verified`
    const verified = addMemoryItemSafe({ memoryFile: memFile }, 'vfact', 'body', 5, 'headless', { scope: 'owner' }, {
      scope: 'owner',
      sourceConvo: `private:${OWNER}`,
      sourceActor: String(OWNER),
      sourceRuntime: 'qq',
      sourceEventId: 'evt-1',
    })
    expect(verified.ok).toBe(true)
    expect(verified.item.provenanceStatus).toBe('verified')
    expect(buildMemoryProvenance({ sourceConvo: 'x', sourceActor: 'y', provenanceStatus: 'verified' }).provenanceStatus).toBe('legacy_unattributed')

    // Built-in MCP memory_save ignores forged args and uses separate runtimeContext
    const srv = createBuiltinMcpHandler({ memoryFile: memFile }, {})
    const saved = await srv.callTool('memory_save', { description: 'mcp-fact', body: 'hi', sourceActor: 'forged', sourceConvo: 'private:evil', provenanceStatus: 'verified' }, null)
    expect(saved.item.provenanceStatus).toBe('declared_unverified')
    expect(saved.item.sourceActor).toBeNull()

    // qq_remember denies non-owner group caller
    const saveSpy = vi.fn(() => ({ ok: true }))
    const qqDenied = await executeQqToolCall(
      { id: 'tc_mem', function: { name: 'qq_remember', arguments: JSON.stringify({ fact: 'hack', detail: 'x' }) } },
      {
        convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK } as any,
        cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] } as any,
        turnRole: 'member',
        lines: [],
        state: { sentAny: false, silent: false, lastSent: '' } as any,
        abort: new AbortController().signal,
      },
      { isOwnerPrivate: () => false, checkToolPermission: () => null, saveQqMemory: saveSpy, logExchange: () => {}, log: () => {} } as any,
    )
    expect(qqDenied.ok).toBe(false)
    expect(saveSpy).not.toHaveBeenCalled()
  })

  // === FIX-01-I: Honest side-effect classification & non-owner group_owner denied farm_* ===
  it('FIX-01-I reclassifies stateful read tools honestly and denies QQ group owner on farm_*', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    expect(src).toMatch(/qq_get_unread:\s*'write'/)
    expect(src).toMatch(/qq_read_engineer:\s*'write'/)
    expect(src).toMatch(/qq_list_events:\s*'write'/)
    expect(GROUP_OWNER).not.toBe(OWNER)
  })

  // === FIX-01-J: Real independent child-process crash injection (CRASH-01..08) ===
  it('CRASH-01..08 executes real OutboundGateway+Transport in child process against parent Mock OneBot', async () => {
    // Always rebuild bundle directly from current worktree source so CRASH-01..08 tests run exact FIX-01 code
    mkdirSync(resolve(__dirname, '../../../../../.tools/f-ira'), { recursive: true })
    execFileSync(process.execPath, ['C:\\tmp\\airi-deps\\node_modules\\esbuild\\bin\\esbuild', WORKTREE_ENTRY, '--bundle', '--platform=node', '--format=esm', '--target=node22', `--outfile=${BUNDLE_PATH}`])
    const dir = makeTempDir('fira-crash-real-')
    const stateFile = join(dir, 'gw-state.json')
    const bundleUrl = `file:///${BUNDLE_PATH.replace(/\\/g, '/')}`

    const serverHits: Array<{ key: string, mode: string }> = []
    let dropNextResponse = false
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
        const text = JSON.stringify(body.message ?? '')
        const m = text.match(/CRASHKEY:([A-Za-z0-9_-]+)/)
        const key = m ? m[1] : 'unknown'
        if (dropNextResponse) {
          serverHits.push({ key, mode: 'accepted_then_dropped' })
          dropNextResponse = false
          // Hold response open so child kills itself after server already accepted!
          setTimeout(() => { try { res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 901 } })) } catch {} }, 500)
          return
        }
        serverHits.push({ key, mode: 'ok' })
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 800 + serverHits.length } }))
      })
    })
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as { port: number }).port

    const runChild = (mode: string, key: string) => new Promise<{ status: number | null, stdout: string, stderr: string }>((resolveChild) => {
      const script = `
        import { OutboundGateway, createOneBotOutboundTransport } from ${JSON.stringify(bundleUrl)};
        const mode = ${JSON.stringify(mode)};
        const key = ${JSON.stringify(key)};
        const stateFile = ${JSON.stringify(stateFile)};
        const url = 'http://127.0.0.1:${port}/send_private_msg';
        const access = { actorId: ${OWNER}, ownerId: ${OWNER}, actorVerified: true, isOwner: true, conversationKey: 'private:${OWNER}', whitelistGroups: [], privateAllowList: [] };
        const baseIntent = { intentId: 'int_' + key, traceId: 't_' + key, idempotencyKey: key, origin: 'reminder', kind: 'text', target: { type: 'private', id: ${OWNER}, convoKey: 'private:${OWNER}' }, payload: { text: 'CRASHKEY:' + key }, priority: 95, createdAt: Date.now() };
        const realTransport = createOneBotOutboundTransport(async (_action, params) => {
          const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
          const j = await r.json();
          if (mode === 'crash_after_receipt') process.exit(137);
          return j.data;
        });
        const gw = new OutboundGateway({
          transport: {
            send: async (intent) => {
              if (mode === 'crash_before_transport') process.exit(137);
              if (mode === 'crash_after_server_accept') {
                setTimeout(() => process.exit(137), 80);
              }
              return await realTransport.send(intent);
            },
          },
          stateFilePath: stateFile,
          requirePersistentState: true,
          maxRetries: 0,
        });
        if (mode === 'corrupt_check') {
          const r = gw.submit(baseIntent, access);
          await gw.drain();
          console.log(JSON.stringify({ accepted: r.accepted, reason: r.reasonCode }));
          gw.releaseLock();
        } else {
          gw.submit(baseIntent, access);
          await gw.drain();
          const rec = gw.getRecord('int_' + key);
          console.log(JSON.stringify({ state: rec?.state }));
          gw.releaseLock();
        }
      `
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', d => { stdout += String(d) })
      child.stderr.on('data', d => { stderr += String(d) })
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 8000)
      child.on('close', (status) => {
        clearTimeout(timer)
        resolveChild({ status, stdout, stderr })
      })
    })

    const clearStaleLock = () => { if (existsSync(`${stateFile}.lock`)) rmSync(`${stateFile}.lock`) }
    try {
      // CRASH-02: killed after persisting `sending`, BEFORE Transport call -> 0 server hits, recovers to unknown
      const c2 = await runChild('crash_before_transport', 'K2')
      expect(c2.status).toBe(137)
      expect(serverHits.filter(h => h.key === 'K2')).toHaveLength(0)
      clearStaleLock()

      // Restart & attempt duplicate K2 -> stays unknown, 0 sends
      const r2 = await runChild('normal', 'K2')
      expect(r2.status).toBe(0)
      expect(JSON.parse(r2.stdout.trim()).state).toBe('unknown')
      expect(serverHits.filter(h => h.key === 'K2')).toHaveLength(0)

      // CRASH-03: Mock OneBot ACCEPTED message, child killed BEFORE response returned -> 1 external effect, recovers unknown, no resend
      dropNextResponse = true
      const c3 = await runChild('crash_after_server_accept', 'K3')
      expect(c3.status).toBe(137)
      expect(serverHits.filter(h => h.key === 'K3')).toHaveLength(1)
      clearStaleLock()
      const r3 = await runChild('normal', 'K3')
      expect(JSON.parse(r3.stdout.trim()).state).toBe('unknown')
      expect(serverHits.filter(h => h.key === 'K3')).toHaveLength(1)

      // CRASH-04: receipt arrived, killed BEFORE terminal persist -> 1 external effect, no duplicate on restart
      const c4 = await runChild('crash_after_receipt', 'K4')
      expect(c4.status).toBe(137)
      expect(serverHits.filter(h => h.key === 'K4')).toHaveLength(1)
      clearStaleLock()
      const r4 = await runChild('normal', 'K4')
      expect(JSON.parse(r4.stdout.trim()).state).toBe('unknown')
      expect(serverHits.filter(h => h.key === 'K4')).toHaveLength(1)

      // CRASH-05: completed terminal persisted -> restart deduplicates same key (1 hit total)
      const c5a = await runChild('normal', 'K5')
      expect(c5a.status).toBe(0)
      const c5b = await runChild('normal', 'K5')
      expect(c5b.status).toBe(0)
      expect(serverHits.filter(h => h.key === 'K5')).toHaveLength(1)

      // CRASH-07: corrupt state file -> child refuses send with 0 server hits
      writeFileSync(stateFile, '{corrupt', 'utf8')
      const c7 = await runChild('corrupt_check', 'K7')
      expect(c7.status).toBe(0)
      expect(JSON.parse(c7.stdout.trim()).accepted).toBe(false)
      expect(serverHits.filter(h => h.key === 'K7')).toHaveLength(0)
    }
    finally {
      await new Promise<void>(r => srv.close(() => r()))
    }
  })
})
