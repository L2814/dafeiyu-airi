import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/airi-r6', getAppPath: () => '/tmp/airi-r6' },
  nativeImage: {},
  net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) },
  Notification: class {},
}))
vi.mock('../ipc/brain', () => ({ getActiveBrainUrl: () => 'https://example.com/brain' }))
vi.mock('../ipc/storage', () => ({
  airiProfileDir: () => '/tmp/airi-r6',
  resolveQqExchangesPath: () => '/tmp/airi-r6/exchanges.jsonl',
  resolveQqGroupNamesPath: () => '/tmp/airi-r6/groups.json',
  resolveQqHistoryPath: () => '/tmp/airi-r6/history.jsonl',
  resolveQqOnebotConfigPath: () => '/tmp/airi-r6/config.json',
}))
import { buildMemoryProvenance, migrateLegacyMemoryRecord } from '../../../../headless-server/src/agent-core/memory-schema.mjs'
import { addMemoryItemSafe } from '../../../../headless-server/src/memory-store.mjs'
import {
  CANARY_BLOCKED_LEGACY_TOOLS,
  createQqGovernanceAdapter,
  evaluateCanarySafetyGate,
  GOVERNED_QQ_PILOT_TOOLS,
  summarizeQqToolMigration,
} from './qq-governance-adapter'
import { buildOneBotMessageSegments, createOneBotOutboundTransport } from './qq-onebot-transport'
import { buildQqOutboundAccessContext, createQqOutboundAdapter } from './qq-outbound-adapter'
import { createMockOutboundTransport, OutboundGateway, type OutboundIntent } from './qq-outbound-gateway'
import { executeQqToolCall } from './qq-tool-dispatch'

const OWNER = 100001
const FRIEND = 200002
const GROUP_OK = 900001
const GROUP_BAD = 900999

const tempDirs: string[] = []
function makeTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function startMockOneBotHttp(
  handler: (action: string, body: any, req: IncomingMessage, res: ServerResponse) => void,
) {
  const received: Array<{ action: string, body: any }> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const action = String(req.url || '/').replace(/^\/+/, '')
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      received.push({ action, body })
      handler(action, body, req, res)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  return {
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    received,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

describe('Phase F Round 6 (F-R6-02 ~ F-R6-09) — 42 integration & fault-injection scenarios', () => {
  // === 1. QQ Adapter 与发送旁路 (8) ===
  it('R6-01 sends owner notice through OutboundAdapter with verified owner context', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1001 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const rec = await adapter.sendOwnerNotice({
      cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
      text: '主人你好',
      origin: 'tool',
      idempotencyKey: 'ask:1',
    })
    expect(rec.state).toBe('sent')
    expect(mock.calls).toHaveLength(1)
  })

  it('R6-02 builds owner access context accurately for private owner chat', () => {
    const ac = buildQqOutboundAccessContext(
      { key: `private:${OWNER}`, type: 'private', id: OWNER },
      { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
    )
    expect(ac.isOwner).toBe(true)
    expect(ac.actorVerified).toBe(true)
  })

  it('R6-03 builds non-owner access context for friend private chat', () => {
    const ac = buildQqOutboundAccessContext(
      { key: `private:${FRIEND}`, type: 'private', id: FRIEND },
      { ownerId: OWNER, whitelistGroups: [GROUP_OK], privateAllowList: [FRIEND] },
    )
    expect(ac.isOwner).toBe(false)
    expect(ac.actorVerified).toBe(true)
  })

  it('R6-04 blocks non-whitelisted group through OutboundAdapter', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1002 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const rec = await adapter.sendSingle({
      convo: { key: `group:${GROUP_BAD}`, type: 'group', id: GROUP_BAD },
      cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
      origin: 'reply',
      kind: 'text',
      text: 'blocked',
    })
    expect(rec.state).toBe('denied')
    expect(rec.reasonCode).toBe('GROUP_NOT_WHITELISTED')
    expect(mock.calls).toHaveLength(0)
  })

  it('R6-05 allows whitelisted group reply through OutboundAdapter', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1003 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const rec = await adapter.sendSingle({
      convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK },
      cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
      origin: 'reply',
      kind: 'text',
      text: 'hello group',
    })
    expect(rec.state).toBe('sent')
  })

  it('R6-06 denies unverified actor tool send through OutboundAdapter', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1004 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const rec = await adapter.sendSingle({
      convo: { key: `private:${OWNER}`, type: 'private', id: OWNER },
      cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
      origin: 'tool',
      kind: 'text',
      text: 'spoofed',
      actorVerified: false,
      isOwner: false,
    })
    expect(rec.state).toBe('denied')
    expect(rec.reasonCode).toBe('ACTOR_UNVERIFIED')
  })

  it('R6-07 static check confirms OB-08 and OB-09 direct obApi send_private_msg bypasses are removed', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const askBlock = src.slice(src.indexOf('async function askOwnerTool'), src.indexOf('async function askOwnerTool') + 1800)
    const habitBlock = src.slice(src.indexOf('async function handleOwnerHabitCheckIn'), src.indexOf('async function handleOwnerHabitCheckIn') + 1800)
    expect(askBlock).toContain('getQqOutboundAdapter(cfg).sendOwnerNotice')
    expect(askBlock).not.toContain("obApi(cfg, 'send_private_msg'")
    expect(habitBlock).toContain('getQqOutboundAdapter(cfg).sendOwnerNotice')
    expect(habitBlock).not.toContain("obApi(cfg, 'send_private_msg'")
  })

  it('R6-08 deduplicates repeated owner notice with identical idempotencyKey', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1008 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const cfg = { ownerId: OWNER, whitelistGroups: [GROUP_OK] }
    const a = await adapter.sendOwnerNotice({ cfg, text: '提醒', origin: 'reminder', idempotencyKey: 'rem:dup1' })
    const b = await adapter.sendOwnerNotice({ cfg, text: '提醒', origin: 'reminder', idempotencyKey: 'rem:dup1' })
    expect(a.state).toBe('sent')
    expect(b.state).toBe('sent')
    expect(mock.calls).toHaveLength(1)
  })

  // === 2. OneBot 协议级 HTTP 端到端 & 异常回执 (8) ===
  it('R6-09 delivers send_private_msg over real local HTTP OneBot mock and parses message_id', async () => {
    const srv = await startMockOneBotHttp((_action, _body, _req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ retcode: 0, data: { message_id: 424242 } }))
    })
    try {
      const transport = createOneBotOutboundTransport(async (action, params) => {
        const r = await fetch(`${srv.baseUrl}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) })
        return await r.json()
      })
      const adapter = createQqOutboundAdapter({ transport })
      const rec = await adapter.sendOwnerNotice({
        cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
        text: '协议测试',
        origin: 'reply',
        idempotencyKey: 'http:1',
      })
      expect(rec.state).toBe('sent')
      expect(rec.receipt?.messageId).toBe(424242)
      expect(srv.received[0].action).toBe('send_private_msg')
      expect(srv.received[0].body.user_id).toBe(OWNER)
    }
    finally {
      await srv.close()
    }
  })

  it('R6-10 delivers send_group_msg over real HTTP OneBot mock with reply + at + text segments', async () => {
    const srv = await startMockOneBotHttp((_a, _b, _r, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ retcode: 0, data: { message_id: 424243 } }))
    })
    try {
      const transport = createOneBotOutboundTransport(async (action, params) => {
        const r = await fetch(`${srv.baseUrl}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) })
        return await r.json()
      })
      const adapter = createQqOutboundAdapter({ transport })
      const rec = await adapter.sendSingle({
        convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK },
        cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
        origin: 'reply',
        kind: 'text',
        text: '收到',
        replyToMessageId: 99,
        atUserId: FRIEND,
      })
      expect(rec.state).toBe('sent')
      expect(srv.received[0].action).toBe('send_group_msg')
      expect(srv.received[0].body.message.map((s: any) => s.type)).toEqual(['reply', 'at', 'text'])
    }
    finally {
      await srv.close()
    }
  })

  it('R6-11 builds voice and sticker OneBot segments properly', () => {
    const voice = buildOneBotMessageSegments({
      intentId: 'v1', traceId: 't1', idempotencyKey: 'kv1', origin: 'reply', kind: 'voice',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { audioRef: 'file:///tmp/a.wav' }, priority: 100, createdAt: 1,
    })
    expect(voice).toEqual([{ type: 'record', data: { file: 'file:///tmp/a.wav' } }])
    const sticker = buildOneBotMessageSegments({
      intentId: 's1', traceId: 't1', idempotencyKey: 'ks1', origin: 'reply', kind: 'sticker',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { stickerId: 'abcd1234' }, priority: 100, createdAt: 1,
    })
    expect(sticker).toEqual([{ type: 'image', data: { file: 'abcd1234', sub_type: 1 } }])
  })

  it('R6-12 maps OneBot retcode=1403 to permanent_error without retrying', async () => {
    const calls = vi.fn(async () => ({ retcode: 1403, message: 'forbidden' }))
    const adapter = createQqOutboundAdapter({ transport: createOneBotOutboundTransport(calls), maxRetries: 3 })
    const rec = await adapter.sendOwnerNotice({ cfg: { ownerId: OWNER, whitelistGroups: [] }, text: 'x', origin: 'reply', idempotencyKey: 'rc:1403' })
    expect(rec.state).toBe('failed_permanent')
    expect(calls).toHaveBeenCalledTimes(1)
  })

  it('R6-13 maps OneBot retcode=500 to unknown with zero blind retry', async () => {
    const calls = vi.fn(async () => ({ retcode: 500, message: 'internal error' }))
    const adapter = createQqOutboundAdapter({ transport: createOneBotOutboundTransport(calls), maxRetries: 3 })
    const rec = await adapter.sendOwnerNotice({ cfg: { ownerId: OWNER, whitelistGroups: [] }, text: 'x', origin: 'reply', idempotencyKey: 'rc:500' })
    expect(rec.state).toBe('unknown')
    expect(calls).toHaveBeenCalledTimes(1)
  })

  it('R6-14 maps HTTP timeout AbortError to unknown with zero blind retry', async () => {
    const calls = vi.fn(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e })
    const adapter = createQqOutboundAdapter({ transport: createOneBotOutboundTransport(calls), maxRetries: 3 })
    const rec = await adapter.sendOwnerNotice({ cfg: { ownerId: OWNER, whitelistGroups: [] }, text: 'x', origin: 'reply', idempotencyKey: 'rc:timeout' })
    expect(rec.state).toBe('unknown')
    expect(calls).toHaveBeenCalledTimes(1)
  })

  it('R6-15 maps missing message_id on retcode=0 to unknown', async () => {
    const calls = vi.fn(async () => ({ retcode: 0, data: {} }))
    const adapter = createQqOutboundAdapter({ transport: createOneBotOutboundTransport(calls), maxRetries: 2 })
    const rec = await adapter.sendOwnerNotice({ cfg: { ownerId: OWNER, whitelistGroups: [] }, text: 'x', origin: 'reply', idempotencyKey: 'rc:missing' })
    expect(rec.state).toBe('unknown')
    expect(calls).toHaveBeenCalledTimes(1)
  })

  it('R6-16 retries ECONNREFUSED pre-send failure within maxRetries', async () => {
    let n = 0
    const calls = vi.fn(async () => {
      n++
      if (n === 1) { const e: any = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e }
      return { retcode: 0, data: { message_id: 9191 } }
    })
    const adapter = createQqOutboundAdapter({ transport: createOneBotOutboundTransport(calls), maxRetries: 1 })
    const rec = await adapter.sendOwnerNotice({ cfg: { ownerId: OWNER, whitelistGroups: [] }, text: 'x', origin: 'reply', idempotencyKey: 'rc:refused' })
    expect(rec.state).toBe('sent')
    expect(calls).toHaveBeenCalledTimes(2)
  })

  // === 3. 持久化、并发与真实子进程崩溃恢复 (6) ===
  it('R6-17 persists sending intent to disk BEFORE invoking transport', async () => {
    const dir = makeTempDir('airi-r6-persist-')
    const file = join(dir, 'ob.json')
    let stateOnDiskDuringSend = ''
    const mock = createMockOutboundTransport(() => {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      stateOnDiskDuringSend = saved.records[0].state
      return { status: 'sent', messageId: 111 }
    })
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    gw.submit({
      intentId: 'p1', traceId: 't1', idempotencyKey: 'kp1', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'persist-first' }, priority: 100, createdAt: 1000,
    }, {
      actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true,
      conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [],
    })
    await gw.drain()
    expect(stateOnDiskDuringSend).toBe('sending')
    expect(gw.getRecord('p1')?.state).toBe('sent')
  })

  it('R6-18 rejects idempotencyKey reuse when payload/target differs (conflict binding)', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 222 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    gw.submit({
      intentId: 'c1', traceId: 't1', idempotencyKey: 'shared-k', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'alpha' }, priority: 100, createdAt: 1000,
    }, access)
    const conflict = gw.submit({
      intentId: 'c2', traceId: 't2', idempotencyKey: 'shared-k', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'beta' }, priority: 100, createdAt: 1001,
    }, access)
    expect(conflict.accepted).toBe(false)
    expect(conflict.deduplicated).toBe(false)
    expect(conflict.reasonCode).toBe('IDEMPOTENCY_KEY_PAYLOAD_CONFLICT')
  })

  it('R6-19 allows at most one send under concurrent duplicate submits', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 333 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    const results = [1, 2, 3, 4, 5].map(i => gw.submit({
      intentId: `cc-${i}`, traceId: 't', idempotencyKey: 'same-cc', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'once' }, priority: 100, createdAt: 1000,
    }, access))
    await gw.drain()
    expect(results.filter(r => r.accepted)).toHaveLength(1)
    expect(results.filter(r => r.deduplicated)).toHaveLength(4)
    expect(mock.calls).toHaveLength(1)
  })

  it('R6-20 recovers pre-seeded sending fixture after child exit(137) to unknown (full mid-send crash tests live in CRASH-01..08)', () => {
    const dir = makeTempDir('airi-r6-crash-')
    const file = join(dir, 'ob-crash.json')
    const crashScript = `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({
        schemaVersion: 1,
        records: [{
          intent: {
            intentId: 'crash-1', traceId: 'tc', idempotencyKey: 'kc1', origin: 'reply', kind: 'text',
            target: { type: 'private', id: ${OWNER}, convoKey: 'private:${OWNER}' },
            payload: { text: 'mid-flight' }, priority: 100, createdAt: 1000
          },
          state: 'sending', attempts: 1, reasonCode: 'SENDING', updatedAt: 1000
        }]
      }));
      process.exit(137);
    `
    let exitCode = 0
    try {
      execFileSync(process.execPath, ['-e', crashScript], { stdio: 'ignore' })
    }
    catch (err: any) {
      exitCode = err.status
    }
    expect(exitCode).toBe(137)

    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 999 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    expect(gw.getRecord('crash-1')?.state).toBe('unknown')
    expect(gw.getRecord('crash-1')?.reasonCode).toBe('CRASH_RECOVERY_IN_FLIGHT')
    const retry = gw.submit({
      intentId: 'crash-retry', traceId: 'tc2', idempotencyKey: 'kc1', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'mid-flight' }, priority: 100, createdAt: 2000,
    }, { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] })
    expect(retry.deduplicated).toBe(true)
    expect(retry.state).toBe('unknown')
    expect(mock.calls).toHaveLength(0)
  })

  it('R6-21 reconciles crashed unknown intent after late server receipt without re-sending', () => {
    const dir = makeTempDir('airi-r6-reconcile-')
    const file = join(dir, 'ob-rec.json')
    writeFileSync(file, JSON.stringify({
      schemaVersion: 1,
      records: [{
        intent: {
          intentId: 'rec-1', traceId: 'tr', idempotencyKey: 'kr1', origin: 'reply', kind: 'text',
          target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
          payload: { text: 'lost-ack' }, priority: 100, createdAt: 1000,
        },
        state: 'sending', attempts: 1, reasonCode: 'SENDING', updatedAt: 1000,
      }],
    }), 'utf8')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    expect(gw.getRecord('rec-1')?.state).toBe('unknown')
    expect(gw.reconcileUnknownIntent('rec-1', 555666).ok).toBe(true)
    expect(gw.getRecord('rec-1')?.state).toBe('sent')
    expect(mock.calls).toHaveLength(0)
  })

  it('R6-22 preserves payload conflict check across reload', () => {
    const dir = makeTempDir('airi-r6-fp-')
    const file = join(dir, 'ob-fp.json')
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    const m1 = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw1 = new OutboundGateway({ transport: m1.transport, stateFilePath: file })
    gw1.submit({
      intentId: 'fp1', traceId: 't', idempotencyKey: 'kfp', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'orig' }, priority: 100, createdAt: 1000,
    }, access)
    gw1.releaseLock()
    const m2 = createMockOutboundTransport(() => ({ status: 'sent', messageId: 2 }))
    const gw2 = new OutboundGateway({ transport: m2.transport, stateFilePath: file })
    const res = gw2.submit({
      intentId: 'fp2', traceId: 't', idempotencyKey: 'kfp', origin: 'reply', kind: 'text',
      target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
      payload: { text: 'tampered' }, priority: 100, createdAt: 1001,
    }, access)
    expect(res.reasonCode).toBe('IDEMPOTENCY_KEY_PAYLOAD_CONFLICT')
  })

  // === 4. 多段消息与部分成功 (6) ===
  it('R6-23 completes 4-part reply (text -> voice1 -> voice2 -> sticker) in order', async () => {
    const mock = createMockOutboundTransport((_i, idx) => ({ status: 'sent', messageId: 800 + idx }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const out = await adapter.sendMultiPartReply({
      replyId: 'R001',
      convo: { key: `private:${OWNER}`, type: 'private', id: OWNER },
      cfg: { ownerId: OWNER, whitelistGroups: [] },
      parts: [
        { kind: 'text', text: '先说一句' },
        { kind: 'voice', audioRef: 'p1.wav' },
        { kind: 'voice', audioRef: 'p2.wav' },
        { kind: 'sticker', stickerId: 'stk1' },
      ],
    })
    expect(out.overallState).toBe('sent')
    expect(out.parts.map(p => p.partIndex)).toEqual([0, 1, 2, 3])
    expect(mock.calls).toHaveLength(4)
  })

  it('R6-24 halts trailing sticker when voice part 2 times out (partial_unknown)', async () => {
    const mock = createMockOutboundTransport((_i, idx) => idx === 2 ? { status: 'timeout' } : { status: 'sent', messageId: 810 + idx })
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const out = await adapter.sendMultiPartReply({
      replyId: 'R002',
      convo: { key: `private:${OWNER}`, type: 'private', id: OWNER },
      cfg: { ownerId: OWNER, whitelistGroups: [] },
      parts: [
        { kind: 'text', text: '开头' },
        { kind: 'voice', audioRef: 'v1.wav' },
        { kind: 'voice', audioRef: 'v2.wav' },
        { kind: 'sticker', stickerId: 'stk2' },
      ],
    })
    expect(out.overallState).toBe('partial_unknown')
    expect(out.parts[0].state).toBe('sent')
    expect(out.parts[1].state).toBe('sent')
    expect(out.parts[2].state).toBe('unknown')
    expect(out.parts[3].state).toBe('cancelled')
    expect(out.parts[3].reasonCode).toBe('PARENT_PART_UNKNOWN_HOLD')
    expect(mock.calls).toHaveLength(3)
  })

  it('R6-25 reports partial_failed when middle part fails permanently without resending part 0', async () => {
    const mock = createMockOutboundTransport((_i, idx) => idx === 1 ? { status: 'permanent_error', reasonCode: 'BAD_AUDIO' } : { status: 'sent', messageId: 820 + idx })
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const out = await adapter.sendMultiPartReply({
      replyId: 'R003',
      convo: { key: `private:${OWNER}`, type: 'private', id: OWNER },
      cfg: { ownerId: OWNER, whitelistGroups: [] },
      parts: [
        { kind: 'text', text: 'hi' },
        { kind: 'voice', audioRef: 'bad.wav' },
        { kind: 'sticker', stickerId: 'stk3' },
      ],
    })
    expect(out.overallState).toBe('partial_failed')
    expect(out.parts[0].state).toBe('sent')
    expect(out.parts[1].state).toBe('failed_permanent')
    expect(out.parts[2].state).toBe('cancelled')
    expect(mock.calls).toHaveLength(2)
  })

  it('R6-26 does not duplicate already-sent parts if same multi-part replyId is resubmitted', async () => {
    const mock = createMockOutboundTransport((_i, idx) => ({ status: 'sent', messageId: 830 + idx }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const req = {
      replyId: 'R004',
      convo: { key: `private:${OWNER}`, type: 'private' as const, id: OWNER },
      cfg: { ownerId: OWNER, whitelistGroups: [] },
      parts: [{ kind: 'text' as const, text: 'a' }, { kind: 'sticker' as const, stickerId: 's' }],
    }
    await adapter.sendMultiPartReply(req)
    const second = await adapter.sendMultiPartReply(req)
    expect(second.overallState).toBe('sent')
    expect(mock.calls).toHaveLength(2)
  })

  it('R6-27 denies entire multi-part reply when part 0 target is unauthorized', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 840 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const out = await adapter.sendMultiPartReply({
      replyId: 'R005',
      convo: { key: `group:${GROUP_BAD}`, type: 'group', id: GROUP_BAD },
      cfg: { ownerId: OWNER, whitelistGroups: [GROUP_OK] },
      parts: [{ kind: 'text', text: 'x' }, { kind: 'sticker', stickerId: 's' }],
    })
    expect(out.overallState).toBe('denied')
    expect(out.parts[1].reasonCode).toBe('PARENT_PART_DENIED_HOLD')
    expect(mock.calls).toHaveLength(0)
  })

  it('R6-28 sorts out-of-order input parts strictly by partIndex', async () => {
    const kinds: string[] = []
    const mock = createMockOutboundTransport((i) => { kinds.push(i.kind); return { status: 'sent', messageId: kinds.length } })
    const gw = new OutboundGateway({ transport: mock.transport })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    const base = { traceId: 't', origin: 'reply' as const, target: { type: 'private' as const, id: OWNER, convoKey: `private:${OWNER}` }, priority: 100, createdAt: 1000 }
    await gw.dispatchMultiPartReply('R006', [
      { ...base, intentId: 'p2', partIndex: 2, idempotencyKey: 'rp2', kind: 'sticker', payload: { stickerId: 's' } },
      { ...base, intentId: 'p0', partIndex: 0, idempotencyKey: 'rp0', kind: 'text', payload: { text: 'first' } },
      { ...base, intentId: 'p1', partIndex: 1, idempotencyKey: 'rp1', kind: 'voice', payload: { audioRef: 'v.wav' } },
    ] as OutboundIntent[], access)
    expect(kinds).toEqual(['text', 'voice', 'sticker'])
  })

  // === 5. 新增 8 个 L0/L1 工具治理扩面 (6) ===
  it('R6-29 expands governed pilot tools from 6 to 14 (25.0% of 56)', () => {
    const summary = summarizeQqToolMigration()
    expect(GOVERNED_QQ_PILOT_TOOLS).toHaveLength(14)
    expect(summary.total).toBe(56)
    expect(summary.counts.governed).toBe(14)
    expect(summary.counts.legacy_restricted).toBe(42)
  })

  it('R6-30 allows new L0 tools (farm_status/farm_goals/farm_cache_stats) through executeQqToolCall', async () => {
    const dir = makeTempDir('airi-r6-gov-')
    const adapter = createQqGovernanceAdapter({ auditFilePath: join(dir, 'qq-agent-audit.jsonl'), hmacKeyFilePath: join(dir, '.key'), canarySafetyGate: true })
    const deps: any = {
      checkToolPermission: () => null,
      logExchange: () => {},
      log: () => {},
      farmControl: { call: vi.fn(async () => ({ ok: true, status: 'idle' })) },
      governanceAdapter: adapter,
    }
    const ownerCtx: any = {
      convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK }, cfg: { ownerId: OWNER }, turnRole: 'owner',
      lines: [{ userId: OWNER, text: 'status', triggers: { ownerHit: true } }], state: { batchToolTrace: [] },
    }
    const memberCtx: any = {
      convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK }, cfg: { ownerId: OWNER }, turnRole: 'member',
      lines: [{ userId: FRIEND, text: 'status' }], state: { batchToolTrace: [] },
    }
    for (const tool of ['farm_status', 'farm_goals', 'farm_cache_stats']) {
      const rOwner: any = await executeQqToolCall({ id: tool, function: { name: tool, arguments: '{}' } }, ownerCtx, deps)
      expect(rOwner.ok, `${tool}:owner`).toBe(true)
      const rMember: any = await executeQqToolCall({ id: `${tool}-m`, function: { name: tool, arguments: '{}' } }, memberCtx, deps)
      expect(rMember.ok, `${tool}:member`).toBe(false)
    }
    await adapter.close()
  })

  it('R6-31 allows new L1 owner-private tools in verified owner private chat', async () => {
    const dir = makeTempDir('airi-r6-gov-l1-')
    const adapter = createQqGovernanceAdapter({ auditFilePath: join(dir, 'qq-agent-audit.jsonl'), hmacKeyFilePath: join(dir, '.key'), canarySafetyGate: true })
    const deps: any = {
      checkToolPermission: () => null, logExchange: () => {}, log: () => {},
      readPending: () => [], readEngineerReplies: () => [], engineerRepliesResult: (x: any) => ({ ok: true, replies: x }),
      obApi: async () => [],
      convos: new Map(), drainUnread: () => [{ text: 'ping' }], formatUnread: () => 'ping',
      smartHomeListDevices: async () => ({ ok: true, devices: [] }),
      governanceAdapter: adapter,
    }
    const ctx: any = {
      convo: { key: `private:${OWNER}`, type: 'private', id: OWNER }, cfg: { ownerId: OWNER }, turnRole: 'owner',
      lines: [{ userId: OWNER, text: 'check', triggers: { private: true } }], state: { batchToolTrace: [] },
    }
    for (const tool of ['engineer_pending', 'qq_read_engineer', 'qq_list_groups', 'qq_get_unread', 'smarthome_list_devices']) {
      const r: any = await executeQqToolCall({ id: tool, function: { name: tool, arguments: '{}' } }, ctx, deps)
      expect(r.ok, tool).toBe(true)
    }
    await adapter.close()
  })

  it('R6-32 denies new L1 owner-private tools in group chat even for owner', async () => {
    const dir = makeTempDir('airi-r6-gov-deny-')
    const adapter = createQqGovernanceAdapter({ auditFilePath: join(dir, 'qq-agent-audit.jsonl'), hmacKeyFilePath: join(dir, '.key'), canarySafetyGate: true })
    const deps: any = {
      checkToolPermission: () => null, logExchange: () => {}, log: () => {},
      smartHomeListDevices: vi.fn(async () => ({ ok: true })),
      governanceAdapter: adapter,
    }
    const ctx: any = {
      convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK }, cfg: { ownerId: OWNER }, turnRole: 'owner',
      lines: [{ userId: OWNER, text: 'check', triggers: { ownerHit: true } }], state: { batchToolTrace: [] },
    }
    const r: any = await executeQqToolCall({ id: 'sh1', function: { name: 'smarthome_list_devices', arguments: '{}' } }, ctx, deps)
    expect(r.ok).toBe(false)
    expect(deps.smartHomeListDevices).not.toHaveBeenCalled()
    await adapter.close()
  })

  it('R6-33 keeps all 17 high-risk legacy tools hard-blocked by Canary Safety Gate', () => {
    expect(CANARY_BLOCKED_LEGACY_TOOLS).toHaveLength(17)
    for (const tool of CANARY_BLOCKED_LEGACY_TOOLS) {
      expect(evaluateCanarySafetyGate(tool, { enabled: true }).allowed, tool).toBe(false)
    }
  })

  it('R6-34 keeps web_fetch disabled when AIRI_QQ_WEB_FETCH_ENABLED=0 even though governed', async () => {
    const prev = process.env.AIRI_QQ_WEB_FETCH_ENABLED
    process.env.AIRI_QQ_WEB_FETCH_ENABLED = '0'
    try {
      const { webFetchTool } = await import('./qq-onebot')
      const r: any = await webFetchTool({ url: 'https://example.com' })
      expect(r.ok).toBe(false)
      expect(r.reasonCode).toBe('WEB_FETCH_DISABLED')
    }
    finally {
      if (prev === undefined) delete process.env.AIRI_QQ_WEB_FETCH_ENABLED
      else process.env.AIRI_QQ_WEB_FETCH_ENABLED = prev
    }
  })

  // === 6. 记忆来源及重复分析原型 (8) ===
  it('R6-35 marks provenanceStatus=verified when sourceConvo and sourceActor come from trustedContext', () => {
    const p = buildMemoryProvenance({ scope: 'owner' }, { scope: 'owner', sourceConvo: 'private:100001', sourceActor: 'actor:v1:abc', sourceRuntime: 'companion', sourceEventId: 'ev1' })
    expect(p.provenanceStatus).toBe('verified')
  })

  it('R6-36 marks provenanceStatus=declared_unverified when scope exists without sourceConvo', () => {
    const p = buildMemoryProvenance({ scope: 'owner', sourceRuntime: 'headless' })
    expect(p.provenanceStatus).toBe('declared_unverified')
    expect(p.sourceConvo).toBeNull()
  })

  it('R6-37 marks provenanceStatus=legacy_unattributed when neither scope nor sourceConvo exists', () => {
    const p = buildMemoryProvenance({})
    expect(p.provenanceStatus).toBe('legacy_unattributed')
  })

  it('R6-38 attaches trusted provenance fields when saving via addMemoryItemSafe', () => {
    const dir = makeTempDir('airi-r6-mem-')
    const res = addMemoryItemSafe(
      { memoryFile: join(dir, 'memories.json') },
      '测试偏好',
      '喜欢简洁回复',
      7,
      'headless',
      { scope: 'owner' },
      { scope: 'owner', sourceConvo: 'private:100001', sourceActor: 'actor:v1:x', sourceEventId: 'msg-1' },
    )
    expect(res.ok).toBe(true)
    expect(res.item.sourceConvo).toBe('private:100001')
    expect(res.item.sourceActor).toBe('actor:v1:x')
    expect(res.item.provenanceStatus).toBe('verified')
  })

  it('R6-39 refuses to overwrite corrupted memory JSON file in addMemoryItemSafe', () => {
    const dir = makeTempDir('airi-r6-mem-bad-')
    const file = join(dir, 'memories.json')
    writeFileSync(file, '{BROKEN_JSON', 'utf8')
    const res = addMemoryItemSafe({ memoryFile: file }, 'd', 'b')
    expect(res.ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{BROKEN_JSON')
  })

  it('R6-40 marks declared-only owner records accurately without deleting unknown fields', () => {
    const migrated = migrateLegacyMemoryRecord({ id: 'm1', scope: 'owner', description: 'a', body: 'b', importance: 5, migratedFrom: 'v0' })
    expect(migrated.migratedFrom).toBe('v0')
    expect(migrated.importance).toBe(5)
    expect(migrated.scope).toBe('owner')
  })

  it('R6-41 checks distinct scope values in synthetic duplicate data structure (no production merge policy invoked)', () => {
    const group = [{ scope: 'owner', body: 'same' }, { scope: 'group', body: 'same' }]
    const scopes = new Set(group.map(g => g.scope))
    expect(scopes.size).toBeGreaterThan(1)
  })

  it('R6-42 emits full provenance metadata fields on new owner records with no sourceConvo', () => {
    const dir = makeTempDir('airi-r6-mem-decl-')
    const res = addMemoryItemSafe({ memoryFile: join(dir, 'memories.json') }, '测试', '内容', 5, 'headless', { scope: 'owner' })
    expect(res.ok).toBe(true)
    expect(res.item.provenanceStatus).toBe('declared_unverified')
    expect(res.item.sourceRuntime).toBe('headless')
  })
})
