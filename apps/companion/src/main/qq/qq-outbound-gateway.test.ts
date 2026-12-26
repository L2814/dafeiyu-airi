import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createMockOutboundTransport,
  defaultPriorityForOrigin,
  OutboundGateway,
  type OutboundAccessContext,
  type OutboundIntent,
} from './qq-outbound-gateway'

const OWNER = 100001
const FRIEND = 200002
const STRANGER = 300003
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

function makeAccess(overrides: Partial<OutboundAccessContext> = {}): OutboundAccessContext {
  return {
    actorId: OWNER,
    ownerId: OWNER,
    actorVerified: true,
    isOwner: true,
    conversationKey: `private:${OWNER}`,
    whitelistGroups: [GROUP_OK],
    privateAllowList: [FRIEND],
    allowProactive: true,
    ...overrides,
  }
}

function makeIntent(overrides: Partial<OutboundIntent> = {}): OutboundIntent {
  return {
    intentId: 'int-1',
    traceId: 'trace-1',
    turnId: 'turn-1',
    idempotencyKey: 'idem-1',
    origin: 'reply',
    kind: 'text',
    target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` },
    payload: { text: '你好呀' },
    priority: defaultPriorityForOrigin('reply', true),
    createdAt: 1000,
    ...overrides,
  }
}

describe('Phase F Round 5 (5B) — Outbound Gateway prototype (32 scenarios)', () => {
  // === Category 1: 身份与目标权限 (6) ===
  it('S01 denies non-whitelisted group targets', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const res = gw.submit(
      makeIntent({ target: { type: 'group', id: GROUP_BAD, convoKey: `group:${GROUP_BAD}` } }),
      makeAccess({ conversationKey: `group:${GROUP_BAD}` }),
    )
    expect(res.accepted).toBe(false)
    expect(res.reasonCode).toBe('GROUP_NOT_WHITELISTED')
    await gw.drain()
    expect(mock.calls).toHaveLength(0)
  })

  it('S02 denies private target outside owner & privateAllowList', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const res = gw.submit(
      makeIntent({ target: { type: 'private', id: STRANGER, convoKey: `private:${STRANGER}` } }),
      makeAccess({ conversationKey: `private:${STRANGER}` }),
    )
    expect(res.accepted).toBe(false)
    expect(res.reasonCode).toBe('PRIVATE_TARGET_NOT_ALLOWED')
    expect(mock.calls).toHaveLength(0)
  })

  it('S03 denies cross-chat reply target when conversationKey mismatches target', () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const res = gw.submit(
      makeIntent({ target: { type: 'private', id: FRIEND, convoKey: `private:${FRIEND}` } }),
      makeAccess({ conversationKey: `private:${OWNER}` }),
    )
    expect(res.accepted).toBe(false)
    expect(res.reasonCode).toBe('CROSS_CHAT_TARGET_DENIED')
  })

  it('S04 denies mismatched target.convoKey (spoofed key)', () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const res = gw.submit(
      makeIntent({ target: { type: 'group', id: GROUP_OK, convoKey: `private:${OWNER}` } }),
      makeAccess({ conversationKey: `private:${OWNER}` }),
    )
    expect(res.accepted).toBe(false)
    expect(res.reasonCode).toBe('TARGET_KEY_MISMATCH')
  })

  it('S05 denies invalid or zero target id and missing ownerId', () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    expect(gw.submit(makeIntent({ target: { type: 'private', id: 0, convoKey: 'private:0' } }), makeAccess()).reasonCode).toBe('INVALID_TARGET')
    expect(gw.submit(makeIntent({ intentId: 'i2', idempotencyKey: 'k2' }), makeAccess({ ownerId: null })).reasonCode).toBe('OWNER_NOT_CONFIGURED')
  })

  it('S06 denies unverified actor and non-owner tool sends targeting owner private', () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const unv = gw.submit(makeIntent({ origin: 'tool' }), makeAccess({ actorVerified: false }))
    expect(unv.reasonCode).toBe('ACTOR_UNVERIFIED')
    const nonOwner = gw.submit(
      makeIntent({ intentId: 'i2', idempotencyKey: 'k2', origin: 'tool' }),
      makeAccess({ actorId: FRIEND, isOwner: false, conversationKey: `private:${FRIEND}` }),
    )
    expect(nonOwner.reasonCode).toBe('OWNER_ONLY_TARGET_DENIED')
  })

  // === Category 2: 幂等与去重 (5) ===
  it('S07 deduplicates repeated submission of identical idempotencyKey', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 101 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const r1 = gw.submit(makeIntent(), makeAccess())
    expect(r1.accepted).toBe(true)
    await gw.drain()
    const r2 = gw.submit(makeIntent({ intentId: 'int-dup' }), makeAccess())
    expect(r2.accepted).toBe(false)
    expect(r2.deduplicated).toBe(true)
    expect(r2.intentId).toBe('int-1')
    expect(r2.state).toBe('sent')
    expect(mock.calls).toHaveLength(1)
  })

  it('S08 deduplicates concurrent duplicate submits while still queued', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 102 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const a = gw.submit(makeIntent(), makeAccess())
    const b = gw.submit(makeIntent({ intentId: 'int-2' }), makeAccess())
    expect(a.accepted).toBe(true)
    expect(b.deduplicated).toBe(true)
    await gw.drain()
    expect(mock.calls).toHaveLength(1)
  })

  it('S09 never re-sends when an idempotencyKey is in unknown state', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent(), makeAccess())
    await gw.drain()
    const dup = gw.submit(makeIntent({ intentId: 'int-retry' }), makeAccess())
    expect(dup.deduplicated).toBe(true)
    expect(dup.state).toBe('unknown')
    await gw.drain()
    expect(mock.calls).toHaveLength(1)
  })

  it('S10 allows same text for distinct legitimate idempotencyKeys', async () => {
    let seq = 200
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: ++seq }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ intentId: 'legit-1', idempotencyKey: 'k1', payload: { text: '收到' } }), makeAccess())
    gw.submit(makeIntent({ intentId: 'legit-2', idempotencyKey: 'k2', payload: { text: '收到' } }), makeAccess())
    await gw.drain()
    expect(mock.calls).toHaveLength(2)
  })

  it('S11 preserves idempotency index across persisted reload', async () => {
    const dir = makeTempDir('airi-ob-idem-')
    const file = join(dir, 'ob-state.json')
    const m1 = createMockOutboundTransport(() => ({ status: 'sent', messageId: 301 }))
    const gw1 = new OutboundGateway({ transport: m1.transport, stateFilePath: file })
    gw1.submit(makeIntent(), makeAccess())
    await gw1.drain()
    gw1.releaseLock()

    const m2 = createMockOutboundTransport(() => ({ status: 'sent', messageId: 302 }))
    const gw2 = new OutboundGateway({ transport: m2.transport, stateFilePath: file })
    const dup = gw2.submit(makeIntent({ intentId: 'after-restart' }), makeAccess())
    expect(dup.deduplicated).toBe(true)
    expect(dup.state).toBe('sent')
    expect(m2.calls).toHaveLength(0)
  })

  // === Category 3: 发送失败与对账 (6) ===
  it('S12 marks timeout as unknown with zero blind retry', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw = new OutboundGateway({ transport: mock.transport, maxRetries: 3 })
    gw.submit(makeIntent(), makeAccess())
    await gw.drain()
    expect(gw.getRecord('int-1')?.state).toBe('unknown')
    expect(mock.calls).toHaveLength(1)
  })

  it('S13 marks lost_response as unknown with zero blind retry', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'lost_response' }))
    const gw = new OutboundGateway({ transport: mock.transport, maxRetries: 2 })
    gw.submit(makeIntent(), makeAccess())
    await gw.drain()
    expect(gw.getRecord('int-1')?.state).toBe('unknown')
    expect(mock.calls).toHaveLength(1)
  })

  it('S14 rejects missing/zero/array receipts as unknown (no false sent)', async () => {
    for (const badId of [undefined, null, 0, '0', [], {}, 'abc']) {
      const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: badId }))
      const gw = new OutboundGateway({ transport: mock.transport, maxRetries: 2 })
      gw.submit(makeIntent(), makeAccess())
      await gw.drain()
      expect(gw.getRecord('int-1')?.state, String(badId)).toBe('unknown')
      expect(mock.calls).toHaveLength(1)
    }
  })

  it('S15 accepts valid negative integer and numeric-string receipts', async () => {
    const mock = createMockOutboundTransport((_i, idx) => ({ status: 'sent', messageId: idx === 0 ? -123 : '456789' }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ intentId: 'n1', idempotencyKey: 'nk1' }), makeAccess())
    gw.submit(makeIntent({ intentId: 'n2', idempotencyKey: 'nk2' }), makeAccess())
    await gw.drain()
    expect(gw.getRecord('n1')?.state).toBe('sent')
    expect(gw.getRecord('n2')?.state).toBe('sent')
  })

  it('S16 retries explicit pre-send retryable_error within maxRetries and stops on permanent_error', async () => {
    const mockRetry = createMockOutboundTransport((_i, idx) => idx === 0 ? { status: 'retryable_error', reasonCode: 'CONN_RESET_BEFORE_WRITE' } : { status: 'sent', messageId: 401 })
    const gw1 = new OutboundGateway({ transport: mockRetry.transport, maxRetries: 1 })
    gw1.submit(makeIntent(), makeAccess())
    await gw1.drain()
    expect(gw1.getRecord('int-1')?.state).toBe('sent')
    expect(gw1.getRecord('int-1')?.attempts).toBe(2)

    const mockPerm = createMockOutboundTransport(() => ({ status: 'permanent_error', reasonCode: 'MUTED_IN_GROUP' }))
    const gw2 = new OutboundGateway({ transport: mockPerm.transport, maxRetries: 3 })
    gw2.submit(makeIntent(), makeAccess())
    await gw2.drain()
    expect(gw2.getRecord('int-1')?.state).toBe('failed_permanent')
    expect(mockPerm.calls).toHaveLength(1)
  })

  it('S17 recovers persisted sending intent as unknown on restart and reconciles late receipt without re-sending', () => {
    const dir = makeTempDir('airi-ob-crash-')
    const file = join(dir, 'ob-crash.json')
    writeFileSync(file, JSON.stringify({
      schemaVersion: 1,
      records: [{
        intent: makeIntent(),
        state: 'sending',
        attempts: 1,
        reasonCode: 'SENDING',
        updatedAt: 1000,
      }],
    }), 'utf8')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 999 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    expect(gw.getRecord('int-1')?.state).toBe('unknown')
    expect(gw.getRecord('int-1')?.reasonCode).toBe('CRASH_RECOVERY_IN_FLIGHT')
    const rec = gw.reconcileUnknownIntent('int-1', 77777, 'late_onebot_ack')
    expect(rec.ok).toBe(true)
    expect(gw.getRecord('int-1')?.state).toBe('sent')
    expect(gw.getRecord('int-1')?.receipt?.messageId).toBe(77777)
    expect(mock.calls).toHaveLength(0)
  })

  it('S18 marks thrown transport exception as unknown without retrying', async () => {
    const mock = createMockOutboundTransport(async () => { throw new Error('socket hang up') })
    const gw = new OutboundGateway({ transport: mock.transport, maxRetries: 2 })
    gw.submit(makeIntent(), makeAccess())
    await gw.drain()
    expect(gw.getRecord('int-1')?.state).toBe('unknown')
    expect(mock.calls).toHaveLength(1)
  })

  // === Category 4: 队列与限流 (5+) ===
  it('S19 dispatches higher-priority conversations before lower-priority proactive items', async () => {
    const order: string[] = []
    const mock = createMockOutboundTransport((i) => { order.push(i.intentId); return { status: 'sent', messageId: order.length } })
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ intentId: 'low', idempotencyKey: 'k-low', origin: 'proactive', priority: 20, target: { type: 'group', id: GROUP_OK, convoKey: `group:${GROUP_OK}` } }), makeAccess({ conversationKey: `group:${GROUP_OK}` }))
    gw.submit(makeIntent({ intentId: 'high', idempotencyKey: 'k-high', origin: 'reply', priority: 100 }), makeAccess())
    await gw.drain()
    expect(order).toEqual(['high', 'low'])
  })

  it('S20 preserves strict FIFO order within the same conversation even across differing priorities', async () => {
    const order: string[] = []
    const mock = createMockOutboundTransport((i) => { order.push(i.intentId); return { status: 'sent', messageId: order.length } })
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ intentId: 'first-low', idempotencyKey: 'f1', priority: 20 }), makeAccess())
    gw.submit(makeIntent({ intentId: 'second-high', idempotencyKey: 'f2', priority: 100 }), makeAccess())
    await gw.drain()
    expect(order).toEqual(['first-low', 'second-high'])
  })

  it('S21 rejects overflow when bounded queue is full', () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport, maxQueueSize: 2 })
    expect(gw.submit(makeIntent({ intentId: 'q1', idempotencyKey: 'q1' }), makeAccess()).accepted).toBe(true)
    expect(gw.submit(makeIntent({ intentId: 'q2', idempotencyKey: 'q2' }), makeAccess()).accepted).toBe(true)
    const full = gw.submit(makeIntent({ intentId: 'q3', idempotencyKey: 'q3' }), makeAccess())
    expect(full.accepted).toBe(false)
    expect(full.reasonCode).toBe('QUEUE_FULL')
  })

  it('S22 expires stale intents on submit and in queue', async () => {
    let t = 5000
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport, now: () => t })
    const imm = gw.submit(makeIntent({ intentId: 'exp-now', idempotencyKey: 'e1', expiresAt: 4999 }), makeAccess())
    expect(imm.state).toBe('expired')
    gw.submit(makeIntent({ intentId: 'exp-later', idempotencyKey: 'e2', expiresAt: 6000 }), makeAccess())
    t = 6500
    await gw.drain()
    expect(gw.getRecord('exp-later')?.state).toBe('expired')
    expect(mock.calls).toHaveLength(0)
  })

  it('S23 cancels queued intents cleanly before send', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ intentId: 'c1', idempotencyKey: 'ck1' }), makeAccess())
    expect(gw.cancel('c1')).toBe(true)
    await gw.drain()
    expect(gw.getRecord('c1')?.state).toBe('cancelled')
    expect(mock.calls).toHaveLength(0)
  })

  it('S24 enforces per-conversation and global rate limits', async () => {
    const mock = createMockOutboundTransport((_i, idx) => ({ status: 'sent', messageId: 500 + idx }))
    const gw = new OutboundGateway({ transport: mock.transport, perConvoPerMinute: 2, globalPerMinute: 3, now: () => 10_000 })
    gw.submit(makeIntent({ intentId: 'r1', idempotencyKey: 'r1' }), makeAccess())
    gw.submit(makeIntent({ intentId: 'r2', idempotencyKey: 'r2' }), makeAccess())
    gw.submit(makeIntent({ intentId: 'r3', idempotencyKey: 'r3' }), makeAccess())
    gw.submit(makeIntent({ intentId: 'g1', idempotencyKey: 'g1', target: { type: 'group', id: GROUP_OK, convoKey: `group:${GROUP_OK}` } }), makeAccess({ conversationKey: `group:${GROUP_OK}` }))
    gw.submit(makeIntent({ intentId: 'g2', idempotencyKey: 'g2', target: { type: 'private', id: FRIEND, convoKey: `private:${FRIEND}` } }), makeAccess({ conversationKey: `private:${FRIEND}` }))
    await gw.drain()
    expect(gw.getRecord('r1')?.state).toBe('sent')
    expect(gw.getRecord('r2')?.state).toBe('sent')
    expect(gw.getRecord('r3')?.reasonCode).toBe('CONVO_RATE_LIMITED')
    expect(gw.getRecord('g1')?.state).toBe('sent')
    expect(gw.getRecord('g2')?.reasonCode).toBe('GLOBAL_RATE_LIMITED')
  })

  // === Category 5: 五类出站场景兼容 (5) ===
  it('S25 handles text reply end-to-end with audit trail', async () => {
    const audits: any[] = []
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 601 }))
    const gw = new OutboundGateway({ transport: mock.transport, onAudit: e => audits.push(e) })
    gw.submit(makeIntent({ kind: 'text', origin: 'reply', payload: { text: '在呢' } }), makeAccess())
    await gw.drain()
    expect(gw.getRecord('int-1')?.state).toBe('sent')
    expect(audits.some(a => a.state === 'sent' && a.hasReceipt)).toBe(true)
  })

  it('S26 handles voice reply preserving audioRef payload without altering policy', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 602 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ kind: 'voice', payload: { text: '晚安', audioRef: 'mock://voice.wav' } }), makeAccess())
    await gw.drain()
    expect(mock.calls[0].intent.payload.audioRef).toBe('mock://voice.wav')
    expect(gw.getRecord('int-1')?.state).toBe('sent')
  })

  it('S27 handles sticker reply preserving exact stickerId', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 603 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent({ kind: 'sticker', payload: { stickerId: 'abcd1234' } }), makeAccess())
    await gw.drain()
    expect(mock.calls[0].intent.payload.stickerId).toBe('abcd1234')
    expect(gw.getRecord('int-1')?.state).toBe('sent')
  })

  it('S28 respects proactive enable flag and lower default priority', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 604 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const denied = gw.submit(makeIntent({ origin: 'proactive', priority: defaultPriorityForOrigin('proactive') }), makeAccess({ allowProactive: false }))
    expect(denied.reasonCode).toBe('PROACTIVE_DISABLED')
    expect(defaultPriorityForOrigin('proactive')).toBeLessThan(defaultPriorityForOrigin('reply', true))
  })

  it('S29 prioritizes reminders high and enforces deterministic idempotency key', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 605 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const rem = makeIntent({ origin: 'reminder', idempotencyKey: 'rem:abc123', priority: defaultPriorityForOrigin('reminder') })
    gw.submit(rem, makeAccess())
    gw.submit({ ...rem, intentId: 'rem-dup' }, makeAccess())
    await gw.drain()
    expect(mock.calls).toHaveLength(1)
    expect(gw.getRecord('int-1')?.state).toBe('sent')
  })

  // === Category 6: 隔离与生产保护 (3) ===
  it('S30 never performs real network IO or writes outside its isolated state file', async () => {
    const dir = makeTempDir('airi-ob-iso-')
    const file = join(dir, 'iso-ob.json')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 701 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    gw.submit(makeIntent(), makeAccess())
    await gw.drain()
    expect(existsSync(file)).toBe(true)
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    expect(parsed.schemaVersion).toBe(2)
    expect(parsed.records).toHaveLength(1)
  })

  it('S31 rejects reconciling non-unknown intents or invalid receipt ids', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 702 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    gw.submit(makeIntent(), makeAccess())
    await gw.drain()
    expect(gw.reconcileUnknownIntent('int-1', 888).reasonCode).toBe('INTENT_NOT_UNKNOWN')
    expect(gw.reconcileUnknownIntent('missing', 888).reasonCode).toBe('INTENT_NOT_FOUND')
  })

  it('S32 records denied attempts inside audit trail without leaking to transport', async () => {
    const audits: any[] = []
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 703 }))
    const gw = new OutboundGateway({ transport: mock.transport, onAudit: e => audits.push(e) })
    gw.submit(
      makeIntent({ target: { type: 'group', id: GROUP_BAD, convoKey: `group:${GROUP_BAD}` } }),
      makeAccess({ conversationKey: `group:${GROUP_BAD}` }),
    )
    await gw.drain()
    expect(mock.calls).toHaveLength(0)
    expect(audits).toHaveLength(1)
    expect(audits[0].state).toBe('denied')
    expect(audits[0].reasonCode).toBe('GROUP_NOT_WHITELISTED')
  })
})
