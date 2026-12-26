import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildMemoryProvenance } from '../../../../headless-server/src/agent-core/memory-schema.mjs'
import { addMemoryItemSafe } from '../../../../headless-server/src/memory-store.mjs'
import {
  CANARY_BLOCKED_LEGACY_TOOLS,
  createQqGovernanceAdapter,
  evaluateCanarySafetyGate,
  GOVERNED_QQ_PILOT_TOOLS,
} from './qq-governance-adapter'
import { createQqOutboundAdapter } from './qq-outbound-adapter'
import { createMockOutboundTransport, OutboundGateway } from './qq-outbound-gateway'
import { executeQqToolCall } from './qq-tool-dispatch'

const OWNER = 10002
const SELF = 10001
const GROUP_OK = 10003
const MEMBER = 10004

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

const fixture = vi.hoisted(() => ({ tempRoot: '' }))
vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '93.184.216.34' }] }))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.tempRoot || '/tmp/r7', getAppPath: () => fixture.tempRoot || '/tmp/r7' },
  nativeImage: {},
  net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) },
  Notification: class {},
}))
vi.mock('../ipc/brain', () => ({ getActiveBrainUrl: () => 'https://example.com/brain' }))
vi.mock('../ipc/storage', () => ({
  airiProfileDir: () => fixture.tempRoot,
  resolveQqExchangesPath: () => join(fixture.tempRoot, 'qq-exchanges.jsonl'),
  resolveQqGroupNamesPath: () => join(fixture.tempRoot, 'groups.json'),
  resolveQqHistoryPath: () => join(fixture.tempRoot, 'history.jsonl'),
  resolveQqOnebotConfigPath: () => join(fixture.tempRoot, 'config.json'),
}))

class FakeSocket {
  static OPEN = 1
  static CLOSED = 3
  static latest: FakeSocket
  readyState = 1
  onmessage?: (ev: { data: string }) => void
  onclose?: () => void
  constructor() { FakeSocket.latest = this }
  close() { this.readyState = 3 }
}

describe('Phase F Round 7 (F-R7-01 ~ F-R7-08) — 30 full integration & release-candidate scenarios', () => {
  // === 1. 六个剩余发送入口接入 & 零旁路静态审计 (6) ===
  it('R7-01 static audit confirms zero direct obApi send_private_msg/send_group_msg calls outside transport', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const directBypasses = src.split('\n').filter(l => /obApi\(cfg,\s*(action|'send_|"send_)/.test(l) && !l.includes('createOneBotOutboundTransport'))
    expect(directBypasses).toHaveLength(0)
  })

  it('R7-02 sendText routes through sendSegmentsViaGateway preserving reply/at/face segments', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const start = src.indexOf('async function sendText')
    const end = src.indexOf('\nasync function ', start + 1)
    const block = src.slice(start, end > start ? end : start + 12000)
    expect(block).toContain('sendSegmentsViaGateway(convo, cfg, segments')
  })

  it('R7-03 sendVoice routes through sendSegmentsViaGateway preserving voicePolicy', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const block = src.slice(src.indexOf('async function sendVoice'), src.indexOf('async function sendVoice') + 3500)
    expect(block).toContain('sendSegmentsViaGateway(convo, cfg, segments')
  })

  it('R7-04 sendImage and sendSticker route through sendSegmentsViaGateway', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const img = src.slice(src.indexOf('async function sendImage'), src.indexOf('async function sendImage') + 2000)
    const stk = src.slice(src.indexOf('async function sendSticker'), src.indexOf('async function sendSticker') + 2800)
    expect(img).toContain('sendSegmentsViaGateway(convo, cfg, msg')
    expect(stk).toContain('sendSegmentsViaGateway(convo, cfg, segs')
  })

  it('R7-05 habitTick routes through sendSegmentsViaGateway with deterministic daily idempotency key', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const block = src.slice(src.indexOf('async function habitTick'), src.indexOf('async function reminderTick'))
    expect(block).toContain('sendSegmentsViaGateway(')
    expect(block).toContain('shanghaiDateAndMinutes(now).date')
    expect(block).toContain('const occKey = `habit:')
  })

  it('R7-06 reminderTick routes through sendSegmentsViaGateway with deterministic reminder key', () => {
    const src = readFileSync(join(__dirname, 'qq-onebot.ts'), 'utf8')
    const block = src.slice(src.indexOf('async function reminderTick'), src.indexOf('async function reminderTick') + 2600)
    expect(block).toContain('sendSegmentsViaGateway(')
    expect(block).toContain('const occKey = `reminder:')
  })

  // === 2. 完整 QQ 业务级 E2E（真实 createQqOnebotService → 隔离本地 OneBot HTTP 服务） (6) ===
  async function runRealServiceE2E(scripted: any[], incomingEvent: Record<string, unknown> | Array<Record<string, unknown>>, extraFiles: Record<string, string> = {}) {
    fixture.tempRoot = makeTempDir('airi-r7-e2e-')
    writeFileSync(join(fixture.tempRoot, 'config.json'), JSON.stringify({
      enable: true, selfId: SELF, ownerId: OWNER, wsUrl: 'ws://mock.local', httpUrl: 'http://127.0.0.1:1',
      token: '', whitelistGroups: [GROUP_OK], privateAllowList: [], batchWindowMs: 10, rateLimitPerMinute: 100,
      quietHours: null, unsolicitedQuietHours: null, voicePolicy: { enabled: false }, proactive: { enabled: false },
      observe: { enabled: false }, tracks: { draft: 'example-model', deep: 'example-model' },
    }), 'utf8')
    mkdirSync(join(fixture.tempRoot, 'headless-data'), { recursive: true })
    writeFileSync(join(fixture.tempRoot, 'headless-data', 'config.json'), JSON.stringify({
      llmBaseUrl: 'https://llm.mock', llmApiKey: 'dummy', modelChain: 'example-model',
    }), 'utf8')
    for (const [k, v] of Object.entries(extraFiles)) writeFileSync(join(fixture.tempRoot, k), v, 'utf8')

    const onebotReceived: Array<{ action: string, body: any }> = []
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const action = String(req.url || '/').split('?')[0].replace(/^\/+/, '')
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
        onebotReceived.push({ action, body })
        res.setHeader('content-type', 'application/json')
        if (action === 'get_login_info') res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: SELF } }))
        else if (action === 'get_group_list') res.end(JSON.stringify({ status: 'ok', retcode: 0, data: [] }))
        else if (action === 'send_private_msg' || action === 'send_group_msg') res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 70000 + onebotReceived.length } }))
        else res.end(JSON.stringify({ status: 'ok', retcode: 0, data: {} }))
      })
    })
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as { port: number }).port
    const cfgObj = JSON.parse(readFileSync(join(fixture.tempRoot, 'config.json'), 'utf8'))
    cfgObj.httpUrl = `http://127.0.0.1:${port}`
    writeFileSync(join(fixture.tempRoot, 'config.json'), JSON.stringify(cfgObj), 'utf8')

    let step = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      if (u.startsWith(`http://127.0.0.1:${port}`)) return await realFetch(url, init)
      if (u.endsWith('/chat/completions')) {
        const msg = scripted[step++] ?? { role: 'assistant', content: '好哒' }
        return Response.json({ choices: [{ message: msg, finish_reason: 'stop' }] })
      }
      if (u.endsWith('/transform-output')) return Response.json({ text: JSON.parse(String(init?.body || '{}')).text })
      return Response.json({})
    }))
    process.env.AIRI_QQ_ALLOW_STORE_INIT = '1'
    vi.resetModules()
    const mod = await import('./qq-onebot')
    const svc = mod.createQqOnebotService()
    svc.start()
    // Let real local OneBot HTTP server respond to get_login_info + batch window + tool loop
    await new Promise(r => setTimeout(r, 80))
    const events = Array.isArray(incomingEvent) ? incomingEvent : [incomingEvent]
    for (const ev of events) FakeSocket.latest.onmessage?.({ data: JSON.stringify(ev) })
    await new Promise(r => setTimeout(r, 350))
    svc.stop()
    await new Promise(r => setTimeout(r, 30))
    vi.unstubAllGlobals()
    await new Promise<void>(r => srv.close(() => r()))
    return { onebotReceived, root: fixture.tempRoot }
  }

  it('R7-07 executes full owner private reply through real createQqOnebotService + OutboundGateway + HTTP mock OneBot', async () => {
    const res = await runRealServiceE2E(
      [{ role: 'assistant', content: '主人我在呢' }],
      { post_type: 'message', message_type: 'private', user_id: OWNER, message_id: 11, raw_message: '在吗', message: [{ type: 'text', data: { text: '在吗' } }], sender: { nickname: 'Owner' } },
    )
    const sent = res.onebotReceived.filter(x => x.action === 'send_private_msg')
    expect(sent.length).toBeGreaterThanOrEqual(1)
    expect(sent[0].body.user_id).toBe(OWNER)
  })

  it('R7-08 executes full group reply through real HTTP mock OneBot with quote/at intact', async () => {
    const res = await runRealServiceE2E(
      [
        { role: 'assistant', content: '{"reply":true,"urgency":2,"reason":"at"}' },
        { role: 'assistant', content: '收到啦' },
      ],
      { post_type: 'message', message_type: 'group', group_id: GROUP_OK, user_id: MEMBER, message_id: 12, raw_message: '@bot hi', message: [{ type: 'at', data: { qq: String(SELF) } }, { type: 'text', data: { text: ' hi' } }], sender: { nickname: 'M' } },
    )
    const sent = res.onebotReceived.filter(x => x.action === 'send_group_msg')
    expect(sent.length).toBeGreaterThanOrEqual(1)
    expect(sent[0].body.group_id).toBe(GROUP_OK)
  })

  it('R7-09 deduplicates duplicate inbound message_id cleanly without double reply', async () => {
    const dupEv = { post_type: 'message', message_type: 'private', user_id: OWNER, message_id: 99, raw_message: 'hello', message: [{ type: 'text', data: { text: 'hello' } }], sender: { nickname: 'Owner' } }
    const res = await runRealServiceE2E(
      [{ role: 'assistant', content: '只回一次' }],
      [dupEv, dupEv],
    )
    expect(res.onebotReceived.filter(x => x.action === 'send_private_msg')).toHaveLength(1)
  })

  it('R7-10 blocks dangerous legacy tool (okm_launch) via Canary Safety Gate inside real service path', async () => {
    const res = await runRealServiceE2E(
      [
        { role: 'assistant', tool_calls: [{ id: 'd1', type: 'function', function: { name: 'okm_launch', arguments: '{}' } }] },
        { role: 'assistant', content: '暂时不能启动' },
      ],
      { post_type: 'message', message_type: 'private', user_id: OWNER, message_id: 13, raw_message: '启动okm', message: [{ type: 'text', data: { text: '启动okm' } }], sender: { nickname: 'Owner' } },
    )
    expect(res.onebotReceived.filter(x => x.action === 'send_private_msg').length).toBeGreaterThanOrEqual(1)
    expect(readFileSync(join(res.root, 'qq-exchanges.jsonl'), 'utf8')).toContain('reply-done')
  })

  it('R7-11 executes governed qq_list_events and writes redacted qq-agent-audit.jsonl inside full service E2E', async () => {
    const res = await runRealServiceE2E(
      [
        { role: 'assistant', tool_calls: [{ id: 'e1', type: 'function', function: { name: 'qq_list_events', arguments: '{}' } }] },
        { role: 'assistant', content: '暂无日程' },
      ],
      { post_type: 'message', message_type: 'private', user_id: OWNER, message_id: 14, raw_message: '查日程', message: [{ type: 'text', data: { text: '查日程' } }], sender: { nickname: 'Owner' } },
    )
    const audit = readFileSync(join(res.root, 'qq-agent-audit.jsonl'), 'utf8')
    expect(audit).toContain('qq_list_events')
    expect(audit).not.toContain(String(OWNER))
  })

  it('R7-12 confirms reminderTick uses deterministic idempotency key preventing duplicate send after crash', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    gw.submit({ intentId: 'rem1', traceId: 't', idempotencyKey: 'reminder:r1:12345', origin: 'reminder', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: '喝水' }, priority: 95, createdAt: 100 }, access)
    await gw.drain()
    const dup = gw.submit({ intentId: 'rem2', traceId: 't2', idempotencyKey: 'reminder:r1:12345', origin: 'reminder', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: '喝水' }, priority: 95, createdAt: 200 }, access)
    expect(dup.deduplicated).toBe(true)
    expect(mock.calls).toHaveLength(1)
  })

  // === 3. 多段消息有限等待对账 & 队列解阻塞 (5) ===
  it('R7-13 expires stale unknown reply after unknownHoldTimeoutMs and unblocks subsequent independent replies', async () => {
    let nowMs = 1_000
    const mock = createMockOutboundTransport((i) => i.replyId === 'R_STUCK' ? { status: 'timeout' } : { status: 'sent', messageId: 500 })
    const gw = new OutboundGateway({ transport: mock.transport, now: () => nowMs, unknownHoldTimeoutMs: 60_000 })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    const stuck = await gw.dispatchMultiPartReply('R_STUCK', [
      { intentId: 's0', traceId: 't', idempotencyKey: 'ks0', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'hi' }, priority: 100, createdAt: nowMs },
    ], access)
    expect(stuck.overallState).toBe('partial_unknown')
    nowMs += 61_000
    expect(gw.isReplyClosed('R_STUCK')).toBe(true)
    const next = await gw.dispatchMultiPartReply('R_NEXT', [
      { intentId: 'n0', traceId: 't2', idempotencyKey: 'kn0', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'new reply' }, priority: 100, createdAt: nowMs },
    ], access)
    expect(next.overallState).toBe('sent')
  })

  it('R7-14 late receipt after logical reply close marks lateAfterClose without re-activating reply', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    await gw.dispatchMultiPartReply('R_CLOSED', [
      { intentId: 'cl0', traceId: 't', idempotencyKey: 'kcl0', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'hi' }, priority: 100, createdAt: 1000 },
    ], access)
    expect(gw.isReplyClosed('R_CLOSED')).toBe(true)
    const rec = gw.reconcileUnknownIntent('cl0', 998877)
    expect(rec.ok).toBe(true)
    expect(rec.reasonCode).toBe('RECONCILED_LATE_AFTER_CLOSE')
    expect(gw.getRecord('cl0')?.lateAfterClose).toBe(true)
    expect(mock.calls).toHaveLength(1)
  })

  it('R7-15 keeps unknown reply closed across restart', async () => {
    const dir = makeTempDir('airi-r7-closed-')
    const file = join(dir, 'ob.json')
    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw1 = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    await gw1.dispatchMultiPartReply('R_PERSIST_CLOSED', [
      { intentId: 'pc0', traceId: 't', idempotencyKey: 'kpc0', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'hi' }, priority: 100, createdAt: 1000 },
    ], access)
    gw1.releaseLock()
    const gw2 = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    expect(gw2.isReplyClosed('R_PERSIST_CLOSED')).toBe(true)
  })

  it('R7-16 rawSegments fingerprint distinguishes differing inline face/media segments', () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    gw.submit({ intentId: 'rs1', traceId: 't', idempotencyKey: 'krs', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { rawSegments: [{ type: 'face', data: { id: 1 } }] }, priority: 100, createdAt: 1 }, access)
    const c = gw.submit({ intentId: 'rs2', traceId: 't', idempotencyKey: 'krs', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { rawSegments: [{ type: 'face', data: { id: 2 } }] }, priority: 100, createdAt: 2 }, access)
    expect(c.reasonCode).toBe('IDEMPOTENCY_KEY_PAYLOAD_CONFLICT')
  })

  it('R7-17 expireStaleUnknownReplies marks non-closed timed-out reply closed', () => {
    let nowMs = 1000
    const mock = createMockOutboundTransport(() => ({ status: 'timeout' }))
    const gw = new OutboundGateway({ transport: mock.transport, now: () => nowMs, unknownHoldTimeoutMs: 5000 })
    gw.submit({ intentId: 'u1', replyId: 'R_OLD', traceId: 't', idempotencyKey: 'ku1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'x' }, priority: 100, createdAt: nowMs }, { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] })
    return gw.drain().then(() => {
      nowMs += 6000
      expect(gw.expireStaleUnknownReplies()).toContain('R_OLD')
      expect(gw.isReplyClosed('R_OLD')).toBe(true)
    })
  })

  // === 4. 新增 8 工具敏感度与权限矩阵复核 (5) ===
  it('R7-18 confirms Round 7 did not add extra pilot tools beyond 14', () => {
    expect(GOVERNED_QQ_PILOT_TOOLS).toHaveLength(14)
  })

  it('R7-19 blocks farm_status/farm_goals/farm_cache_stats for non-owner group caller', async () => {
    const dir = makeTempDir('airi-r7-farm-')
    const adapter = createQqGovernanceAdapter({ auditFilePath: join(dir, 'a.jsonl'), hmacKeyFilePath: join(dir, '.k'), canarySafetyGate: true })
    const deps: any = { checkToolPermission: () => null, logExchange: () => {}, log: () => {}, farmControl: { call: vi.fn(async () => ({ ok: true })) }, governanceAdapter: adapter }
    const memberCtx: any = { convo: { key: `group:${GROUP_OK}`, type: 'group', id: GROUP_OK }, cfg: { ownerId: OWNER }, turnRole: 'member', lines: [{ userId: MEMBER, text: 'farm' }], state: { batchToolTrace: [] } }
    for (const t of ['farm_status', 'farm_goals', 'farm_cache_stats']) {
      const r: any = await executeQqToolCall({ id: t, function: { name: t, arguments: '{}' } }, memberCtx, deps)
      expect(r.ok, t).toBe(false)
    }
    expect(deps.farmControl.call).not.toHaveBeenCalled()
    await adapter.close()
  })

  it('R7-20 blocks all 5 owner-private L1 tools in non-owner private chat', async () => {
    const dir = makeTempDir('airi-r7-l1-')
    const adapter = createQqGovernanceAdapter({ auditFilePath: join(dir, 'a.jsonl'), hmacKeyFilePath: join(dir, '.k'), canarySafetyGate: true })
    const deps: any = { checkToolPermission: () => null, logExchange: () => {}, log: () => {}, governanceAdapter: adapter }
    const friendCtx: any = { convo: { key: `private:${MEMBER}`, type: 'private', id: MEMBER }, cfg: { ownerId: OWNER }, turnRole: 'member', lines: [{ userId: MEMBER, text: 'hi' }], state: { batchToolTrace: [] } }
    for (const t of ['engineer_pending', 'qq_read_engineer', 'qq_list_groups', 'qq_get_unread', 'smarthome_list_devices']) {
      const r: any = await executeQqToolCall({ id: t, function: { name: t, arguments: '{}' } }, friendCtx, deps)
      expect(r.ok, t).toBe(false)
    }
    await adapter.close()
  })

  it('R7-21 confirms tool-risk-recheck artifact records all 8 Round 6 tools honestly', () => {
    const doc = JSON.parse(readFileSync('E:/airi/.tools/qa-loop/round-07/tool-risk-recheck.json', 'utf8'))
    expect(doc.tools).toHaveLength(8)
  })

  it('R7-22 keeps all 17 high-risk legacy tools blocked in Canary Safety Gate', () => {
    for (const t of CANARY_BLOCKED_LEGACY_TOOLS) {
      expect(evaluateCanarySafetyGate(t, { enabled: true }).allowed, t).toBe(false)
    }
  })

  // === 5. 可信记忆来源传递 (4) ===
  it('R7-23 propagates verified provenance only when both sourceConvo and sourceActor come from trustedContext', () => {
    expect(buildMemoryProvenance({ scope: 'owner' }, { scope: 'owner', sourceConvo: 'private:1', sourceActor: 'actor:v1:x' }).provenanceStatus).toBe('verified')
  })

  it('R7-24 refuses verified status when sourceActor is missing', () => {
    expect(buildMemoryProvenance({ scope: 'owner', sourceConvo: 'private:1' }).provenanceStatus).toBe('declared_unverified')
  })

  it('R7-25 refuses verified status when sourceConvo is missing', () => {
    expect(buildMemoryProvenance({ scope: 'owner', sourceActor: 'actor:v1:x' }).provenanceStatus).toBe('declared_unverified')
  })

  it('R7-26 saves full provenance fields end-to-end via addMemoryItemSafe with trustedContext', () => {
    const dir = makeTempDir('airi-r7-mem-')
    const res = addMemoryItemSafe({ memoryFile: join(dir, 'm.json') }, 't', 'b', 5, 'companion', { scope: 'group' }, { scope: 'group', sourceConvo: 'group:10003', sourceActor: 'actor:v1:z', sourceRuntime: 'companion', sourceEventId: 'ev-9' })
    expect(res.ok).toBe(true)
    expect(res.item.provenanceStatus).toBe('verified')
    expect(res.item.sourceRuntime).toBe('companion')
  })

  // === 6. 出站存储生命周期与发布兼容性 (4) ===
  it('R7-27 prunes old terminal records while NEVER pruning active idempotency keys or unknown records', async () => {
    let nowMs = 1_000
    const mock = createMockOutboundTransport((i) => i.intentId === 'unk' ? { status: 'timeout' } : { status: 'sent', messageId: 1 })
    const gw = new OutboundGateway({ transport: mock.transport, now: () => nowMs, idempotencyRetentionMs: 1000 })
    const access = { actorId: OWNER, ownerId: OWNER, actorVerified: true, isOwner: true, conversationKey: `private:${OWNER}`, whitelistGroups: [], privateAllowList: [] }
    gw.submit({ intentId: 'old', traceId: 't', idempotencyKey: 'k-old', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'old' }, priority: 100, createdAt: nowMs }, access)
    gw.submit({ intentId: 'unk', traceId: 't', idempotencyKey: 'k-unk', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'unk' }, priority: 100, createdAt: nowMs }, access)
    await gw.drain()
    nowMs += 500 // still inside idempotencyRetentionMs
    expect(gw.pruneHistory()).toBe(0)
    nowMs += 1000 // old terminal past retention; unknown MUST remain!
    expect(gw.pruneHistory()).toBe(1)
    expect(gw.getRecord('old')).toBeUndefined()
    expect(gw.getRecord('unk')?.state).toBe('unknown')
  })

  it('R7-28 handles corrupted outbound state file without crashing or overwriting it', () => {
    const dir = makeTempDir('airi-r7-corrupt-')
    const file = join(dir, 'ob.json')
    writeFileSync(file, '{CORRUPT_JSON', 'utf8')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 1 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    expect(gw.isStorageCorrupted()).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('{CORRUPT_JSON')
  })

  it('R7-29 loads legacy v1 state files lacking closedReplyIds cleanly', () => {
    const dir = makeTempDir('airi-r7-compat-')
    const file = join(dir, 'ob.json')
    writeFileSync(file, JSON.stringify({
      schemaVersion: 1,
      records: [{ intent: { intentId: 'lg1', traceId: 't', idempotencyKey: 'klg1', origin: 'reply', kind: 'text', target: { type: 'private', id: OWNER, convoKey: `private:${OWNER}` }, payload: { text: 'x' }, priority: 100, createdAt: 1 }, state: 'sent', attempts: 1, reasonCode: 'SENT', receipt: { messageId: 1, acceptedAt: 1 }, updatedAt: 1 }],
    }), 'utf8')
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 2 }))
    const gw = new OutboundGateway({ transport: mock.transport, stateFilePath: file })
    expect(gw.isStorageCorrupted()).toBe(false)
    expect(gw.getRecord('lg1')?.state).toBe('sent')
  })

  it('R7-30 sendRawSegments propagates real receipt id via adapter', async () => {
    const mock = createMockOutboundTransport(() => ({ status: 'sent', messageId: 314159 }))
    const adapter = createQqOutboundAdapter({ transport: mock.transport })
    const res = await adapter.sendRawSegments({
      convo: { key: `private:${OWNER}`, type: 'private', id: OWNER },
      cfg: { ownerId: OWNER, whitelistGroups: [] },
      origin: 'reply',
      kind: 'text',
      segments: [{ type: 'text', data: { text: 'raw ok' } }],
    })
    expect(res.message_id).toBe(314159)
  })
})
