import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ENGINEER_BUS = 'C:\\tmp\\engineer-comm\\bus.jsonl'
const ENGINEER_CURSOR = 'C:\\tmp\\airi-qq-onebot\\engineer-cursor.json'
const SELFTEST_PROACTIVE = 'C:\\tmp\\airi-qq-onebot\\selftest-proactive.txt'
const EVENTS_FILE = 'C:\\tmp\\airi-qq-context\\qq-proactive-events.json'

const fixture = vi.hoisted(() => ({
  config: {
    enable: true,
    selfId: 10001,
    ownerId: 10002,
    wsUrl: 'ws://example.com',
    httpUrl: 'https://example.com',
    token: '',
    whitelistGroups: [10003],
    privateAllowList: [],
    batchWindowMs: 10,
    rateLimitPerMinute: 100,
    quietHours: null,
    unsolicitedQuietHours: null,
    voicePolicy: { enabled: false },
    proactive: { enabled: false },
    observe: { enabled: false },
    tracks: { draft: 'example-model', deep: 'example-model' },
  } as Record<string, unknown>,
  engineerBus: '',
  engineerCursor: '0',
  selftestProactive: '',
  eventsFile: '',
}))
vi.mock('electron', () => ({ app: { getPath: () => '/home/user' }, nativeImage: {}, net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) }, Notification: class {} }))
vi.mock('../ipc/brain', () => ({ getActiveBrainUrl: () => 'https://example.com/brain' }))
vi.mock('../ipc/storage', () => ({
  airiProfileDir: () => '/home/user',
  resolveQqExchangesPath: () => '/home/user/exchanges',
  resolveQqGroupNamesPath: () => '/home/user/groups',
  resolveQqHistoryPath: () => '/home/user/history',
  resolveQqOnebotConfigPath: () => '/home/user/config',
}))
vi.mock('node:fs', () => ({
  existsSync: (path: string) => path === '/home/user/config' || path === '/home/user/sticker.png'
    || (path === ENGINEER_BUS && fixture.engineerBus !== '')
    || path === ENGINEER_CURSOR
    || (path === SELFTEST_PROACTIVE && fixture.selftestProactive !== '')
    || (path === EVENTS_FILE && fixture.eventsFile !== ''),
  statSync: () => ({ mtimeMs: 1 }),
  readFileSync: (path: string) => {
    if (path === '/home/user/config') return JSON.stringify(fixture.config)
    if (path === ENGINEER_BUS) return fixture.engineerBus
    if (path === ENGINEER_CURSOR) return fixture.engineerCursor
    if (path === SELFTEST_PROACTIVE) return fixture.selftestProactive
    if (path === EVENTS_FILE) return fixture.eventsFile
    if (path.endsWith('local-stickers.json')) return JSON.stringify([])
    if (path.endsWith('mcp.json')) return JSON.stringify({ mcpServers: { 'stardew-play': { env: { PLANNER_BASE_URL: 'https://example.com/model', QWEN4_API_KEY: 'example-key', PLANNER_MODEL: 'example-model' } } } })
    return '{}'
  },
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn((path: string, data: string) => {
    if (path === ENGINEER_CURSOR) fixture.engineerCursor = String(data)
    if (path === SELFTEST_PROACTIVE) fixture.selftestProactive = ''
    if (path === EVENTS_FILE || path === `${EVENTS_FILE}.tmp`) fixture.eventsFile = String(data)
  }),
  renameSync: vi.fn(),
  unlinkSync: vi.fn(),
}))

class Socket {
  static OPEN = 1
  static CLOSED = 3
  static latest: Socket
  readyState = 1
  onmessage?: (event: { data: string }) => void
  onclose?: () => void
  constructor() { Socket.latest = this }
  close() { this.readyState = 3 }
}

let sends: Array<{ user_id?: number, group_id?: number, message: Array<{ type: string, data: Record<string, string> }> }>
let modelRequests: Array<{ messages: Array<{ role?: string, content?: string }> }>
let responseTools: Array<{ id: string, type: string, function: { name: string, arguments: string } }>
let service: ReturnType<typeof import('./qq-onebot').createQqOnebotService>

function textOf(body: typeof sends[number]) {
  return body.message.filter(x => x.type === 'text').map(x => x.data.text).join('')
}
function tool(name: string, args: Record<string, unknown>) {
  return { id: `tool-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}
async function settle(ms = 5000) { await vi.advanceTimersByTimeAsync(ms) }

/** A pending event that is already due (well inside its lifetime). */
function seedDueEvent(overrides: Partial<Record<string, unknown>> = {}) {
  const now = Date.now()
  fixture.eventsFile = JSON.stringify({
    version: 1,
    events: [{
      id: 'ev_test_1',
      convoKey: 'private:10002',
      text: '今天上午十点面试',
      dueAt: now - 60_000,
      expiresAt: now + 24 * 60 * 60 * 1000,
      status: 'pending',
      attempts: 0,
      createdAt: now - 2 * 60 * 60 * 1000,
      ...overrides,
    }],
  })
}
function storedEvents(): Array<Record<string, unknown>> {
  const parsed = JSON.parse(fixture.eventsFile || '{"events":[]}') as { events?: Array<Record<string, unknown>> }
  return parsed.events ?? []
}

describe('proactive event store', () => {
  it('adds an event with a default expiry of due + 24h and parses ISO and epoch input', async () => {
    const { addProactiveEvent } = await import('./qq-proactive-events')
    const now = Date.parse('2026-01-01T12:00:00+08:00')
    const added = addProactiveEvent([], { convoKey: 'private:10002', text: ' 下午面试 ', dueAt: '2026-01-01T15:00:00+08:00', now })
    expect(added.events).toHaveLength(1)
    expect(added.event.text).toBe('下午面试')
    expect(added.event.status).toBe('pending')
    expect(added.event.dueAt).toBe(Date.parse('2026-01-01T15:00:00+08:00'))
    expect(added.event.expiresAt).toBe(Date.parse('2026-01-02T15:00:00+08:00'))
    const epoch = addProactiveEvent([], { convoKey: 'group:10003', text: '明天考试', dueAt: Date.parse('2026-01-01T15:00:00+08:00'), now })
    expect(epoch.event.dueAt).toBe(Date.parse('2026-01-01T15:00:00+08:00'))
  })

  it('rejects empty text, a bad convo key, a bad time and a due time too far in the past', async () => {
    const { addProactiveEvent } = await import('./qq-proactive-events')
    const now = Date.parse('2026-01-01T12:00:00+08:00')
    expect(() => addProactiveEvent([], { convoKey: 'private:10002', text: '   ', dueAt: now, now })).toThrow()
    expect(() => addProactiveEvent([], { convoKey: 'user:10002', text: 'x', dueAt: now, now })).toThrow()
    expect(() => addProactiveEvent([], { convoKey: 'private:10002', text: 'x', dueAt: 'not a date', now })).toThrow()
    expect(() => addProactiveEvent([], { convoKey: 'private:10002', text: 'x', dueAt: now - 24 * 60 * 60 * 1000, now })).toThrow()
    expect(() => addProactiveEvent([], { convoKey: 'private:10002', text: 'x', dueAt: now, expiresAt: now - 1000, now })).not.toThrow()
  })

  it('degrades bad JSON, junk rows and duplicate ids to a usable list', async () => {
    const { parseProactiveEvents } = await import('./qq-proactive-events')
    expect(parseProactiveEvents('not json')).toEqual([])
    expect(parseProactiveEvents('{"events": "nope"}')).toEqual([])
    const now = Date.now()
    const parsed = parseProactiveEvents({
      version: 1,
      events: [
        { id: 'a', convoKey: 'private:10002', text: 'ok', dueAt: now, expiresAt: now + 1000, status: 'pending' },
        { id: 'a', convoKey: 'private:10002', text: 'dup', dueAt: now, expiresAt: now + 1000, status: 'pending' },
        { id: 'b', convoKey: 'bad-key', text: 'bad', dueAt: now, expiresAt: now + 1000, status: 'pending' },
        { id: 'c', convoKey: 'group:10003', text: 'bad status', dueAt: now, expiresAt: now + 1000, status: 'weird' },
        'junk',
      ],
    })
    expect(parsed).toHaveLength(1)
    expect(parsed[0].id).toBe('a')
  })

  it('treats due, retry timing, expiry, cancellation and done as a lifecycle', async () => {
    const { addProactiveEvent, dueProactiveEvents, expireProactiveEvents, cancelProactiveEvent, markProactiveEventDone, recordProactiveEventAttempt } = await import('./qq-proactive-events')
    const now = Date.parse('2026-01-01T12:00:00+08:00')
    const { events, event } = addProactiveEvent([], { convoKey: 'private:10002', text: '面试', dueAt: now + 60_000, now })
    expect(dueProactiveEvents(events, now + 30_000)).toHaveLength(0)
    expect(dueProactiveEvents(events, now + 60_000)).toHaveLength(1)

    const afterSilent = recordProactiveEventAttempt(events, event.id, now + 60_000, { maxAttempts: 2, retryMs: 10_000 })
    expect(afterSilent[0].attempts).toBe(1)
    expect(afterSilent[0].status).toBe('pending')
    expect(dueProactiveEvents(afterSilent, now + 65_000)).toHaveLength(0)
    expect(dueProactiveEvents(afterSilent, now + 60_000 + 10_000)).toHaveLength(1)

    const givenUp = recordProactiveEventAttempt(afterSilent, event.id, now + 60_000 + 10_000, { maxAttempts: 2, retryMs: 10_000 })
    expect(givenUp[0].status).toBe('expired')
    expect(dueProactiveEvents(givenUp, now + 60_000 + 10_000)).toHaveLength(0)

    expect(markProactiveEventDone(events, event.id)[0].status).toBe('done')
    expect(cancelProactiveEvent(events, event.id, now).cancelled).toBe(true)
    expect(cancelProactiveEvent(markProactiveEventDone(events, event.id), event.id, now).cancelled).toBe(false)
    expect(expireProactiveEvents(events, now + 60_000 + 24 * 60 * 60 * 1000 + 1000)[0].status).toBe('expired')
  })

  it('reads an empty list when the store file is missing and persists through the atomic path', async () => {
    const { loadProactiveEvents, saveProactiveEvents } = await import('./qq-proactive-events')
    fixture.eventsFile = ''
    expect(loadProactiveEvents()).toEqual([])
    saveProactiveEvents([
      { id: 'x', convoKey: 'private:10002', text: '面试', dueAt: 1, expiresAt: 2, status: 'pending', attempts: 0, createdAt: 1 },
    ])
    expect(JSON.parse(fixture.eventsFile).events[0].id).toBe('x')
  })

  it('collapses newlines and rejects text longer than 80 characters', async () => {
    const { addProactiveEvent } = await import('./qq-proactive-events')
    const now = Date.parse('2026-01-01T12:00:00+08:00')
    const added = addProactiveEvent([], { convoKey: 'private:10002', text: '下午\n三点   面试', dueAt: now + 60_000, now })
    expect(added.event.text).toBe('下午 三点 面试')
    expect(() => addProactiveEvent([], { convoKey: 'private:10002', text: '字'.repeat(81), dueAt: now + 60_000, now })).toThrow(/80/)
  })

  it('marks pending events at the attempt cap as expired on load and prunes stale terminal events', async () => {
    const { loadProactiveEvents, pruneProactiveEvents } = await import('./qq-proactive-events')
    const now = Date.now()
    fixture.eventsFile = JSON.stringify({
      version: 1,
      events: [
        { id: 'at-cap', convoKey: 'private:10002', text: 'a', dueAt: now, expiresAt: now + 86_400_000, status: 'pending', attempts: 3, createdAt: now },
        { id: 'under-cap', convoKey: 'private:10002', text: 'b', dueAt: now, expiresAt: now + 86_400_000, status: 'pending', attempts: 2, createdAt: now },
      ],
    })
    const loaded = loadProactiveEvents(undefined, { maxAttempts: 3 })
    expect(loaded.find(e => e.id === 'at-cap')?.status).toBe('expired')
    expect(loaded.find(e => e.id === 'under-cap')?.status).toBe('pending')

    const pool = [
      { id: 'old', convoKey: 'private:10002', text: 'o', dueAt: now - 8 * 86_400_000, expiresAt: now - 7 * 86_400_000, status: 'done' as const, attempts: 0, createdAt: now - 8 * 86_400_000 },
      { id: 'recent', convoKey: 'private:10002', text: 'n', dueAt: now - 3_600_000, expiresAt: now + 86_400_000, status: 'done' as const, attempts: 0, createdAt: now - 3_600_000 },
      { id: 'pending', convoKey: 'private:10002', text: 'p', dueAt: now - 3_600_000, expiresAt: now + 86_400_000, status: 'pending' as const, attempts: 0, createdAt: now - 3_600_000 },
    ]
    expect(pruneProactiveEvents(pool, now).map(e => e.id)).toEqual(['recent', 'pending'])
  })
})

describe('proactive event prompts and targets', () => {
  it('picks the event prompt for both chat types and keeps the normal proactive prompt without an event', async () => {
    const { proactivePromptFor, proactiveEventPrivateRules, proactiveEventGroupRules, PROACTIVE_PRIVATE_RULES, PROACTIVE_RULES } = await import('./qq-onebot')
    expect(proactivePromptFor('private')).toBe(PROACTIVE_PRIVATE_RULES)
    expect(proactivePromptFor('group')).toBe(PROACTIVE_RULES)
    expect(proactivePromptFor('private', '今天上午十点面试')).toBe(proactiveEventPrivateRules('今天上午十点面试'))
    expect(proactivePromptFor('group', '今晚聚会')).toBe(proactiveEventGroupRules('今晚聚会'))
    const privatePrompt = proactiveEventPrivateRules('今天上午十点面试')
    expect(privatePrompt).toContain('今天上午十点面试')
    expect(privatePrompt).toContain('到点提一句之前的事')
    expect(privatePrompt).toContain('qq_stay_silent')
    expect(proactiveEventGroupRules('今晚聚会')).toContain('今晚聚会')
  })

  it('only fires events for the whitelisted groups and configured private targets, once per conversation', async () => {
    const { proactiveEventTargets } = await import('./qq-onebot')
    const cfg = {
      ownerId: 10002,
      whitelistGroups: [10003],
      proactive: { privateEnabled: true, privateTargets: [10005] },
    }
    const events = [
      { convoKey: 'private:10002' },
      { convoKey: 'private:10005' },
      { convoKey: 'private:10009' },
      { convoKey: 'group:10003' },
      { convoKey: 'group:10004' },
      { convoKey: 'private:10002' },
    ]
    expect(proactiveEventTargets(cfg as Parameters<typeof import('./qq-onebot').proactiveEventTargets>[0], events, Date.now())).toEqual([
      'private:10002',
      'private:10005',
      'group:10003',
    ])
    expect(proactiveEventTargets({ ownerId: 10002, whitelistGroups: [], proactive: { privateEnabled: false, privateTargets: [10005] } } as Parameters<typeof import('./qq-onebot').proactiveEventTargets>[0], events, Date.now())).toEqual(['private:10002'])
  })

  it('refuses to record events in conversations that can never be reminded and accepts owner DM / whitelisted group', async () => {
    const { isProactiveEventTarget, noteProactiveEventTool } = await import('./qq-onebot')
    const cfg = { ownerId: 10002, selfId: 10001, whitelistGroups: [10003], proactive: { privateEnabled: true, privateTargets: [10005] } }
    expect(isProactiveEventTarget(cfg as Parameters<typeof isProactiveEventTarget>[0], 'private:10002')).toBe(true)
    expect(isProactiveEventTarget(cfg as Parameters<typeof isProactiveEventTarget>[0], 'private:10005')).toBe(true)
    expect(isProactiveEventTarget(cfg as Parameters<typeof isProactiveEventTarget>[0], 'private:10009')).toBe(false)
    expect(isProactiveEventTarget(cfg as Parameters<typeof isProactiveEventTarget>[0], 'group:10003')).toBe(true)
    expect(isProactiveEventTarget(cfg as Parameters<typeof isProactiveEventTarget>[0], 'group:10004')).toBe(false)

    fixture.eventsFile = ''
    const dueAt = Date.now() + 60 * 60 * 1000
    const rejected = noteProactiveEventTool(
      cfg as unknown as Parameters<typeof noteProactiveEventTool>[0],
      { key: 'private:10009' } as unknown as Parameters<typeof noteProactiveEventTool>[1],
      { text: '面试', dueAt },
    )
    expect(rejected.ok).toBe(false)
    expect(String(rejected.error)).toContain('收不到到点提醒')
    expect(fixture.eventsFile).toBe('')

    const ownerOk = noteProactiveEventTool(
      cfg as unknown as Parameters<typeof noteProactiveEventTool>[0],
      { key: 'private:10002' } as unknown as Parameters<typeof noteProactiveEventTool>[1],
      { text: '面试', dueAt },
    )
    expect(ownerOk.ok).toBe(true)
    const groupOk = noteProactiveEventTool(
      cfg as unknown as Parameters<typeof noteProactiveEventTool>[0],
      { key: 'group:10003' } as unknown as Parameters<typeof noteProactiveEventTool>[1],
      { text: '聚餐', dueAt },
    )
    expect(groupOk.ok).toBe(true)
    expect(storedEvents().map(e => e.convoKey)).toEqual(['private:10002', 'group:10003'])
  })
})

describe('proactive event tick through the service', () => {
  beforeEach(async () => {
    process.env.AIRI_QQ_ALLOW_STORE_INIT = '1'
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
    vi.stubGlobal('WebSocket', Socket)
    sends = []
    modelRequests = []
    responseTools = []
    fixture.engineerBus = ''
    fixture.engineerCursor = '0'
    fixture.selftestProactive = ''
    fixture.eventsFile = ''
    fixture.config = {
      enable: true,
      selfId: 10001,
      ownerId: 10002,
      wsUrl: 'ws://example.com',
      httpUrl: 'https://example.com',
      token: '',
      whitelistGroups: [10003],
      privateAllowList: [],
      batchWindowMs: 10,
      rateLimitPerMinute: 100,
      quietHours: null,
      unsolicitedQuietHours: null,
      voicePolicy: { enabled: false },
      proactive: { enabled: false },
      observe: { enabled: false },
      tracks: { draft: 'example-model', deep: 'example-model' },
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url)
      const body = JSON.parse(String(init?.body || '{}'))
      if (path.includes('/get_login_info')) return Response.json({ retcode: 0, data: { user_id: 10001 } })
      if (path.includes('/get_group_list')) return Response.json({ retcode: 0, data: [] })
      if (/\/send_(private|group)_msg/.test(path)) {
        sends.push(body)
        return Response.json({ retcode: 0, data: { message_id: 80000 + sends.length } })
      }
      if (path.endsWith('/chat/completions')) {
        modelRequests.push(body)
        const hasToolResult = Array.isArray(body.messages) && body.messages.some((m: { role?: string }) => m.role === 'tool')
        const useTools = responseTools.length > 0 && !hasToolResult
        return Response.json({ choices: [{ message: useTools ? { role: 'assistant', tool_calls: responseTools } : { role: 'assistant', content: '' }, finish_reason: 'stop' }] })
      }
      if (path.endsWith('/transform-output')) return Response.json({ text: body.text })
      return Response.json({})
    }))
    vi.resetModules()
  })
  afterEach(() => {
    service?.stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function startEvents(proactive: Record<string, unknown> = {}) {
    fixture.config = {
      ...fixture.config,
      proactive: {
        enabled: true,
        // Ordinary proactive stays out of the way; only the event path may fire in these tests.
        minIdleMs: 3_600_000,
        minGapMs: 3_600_000,
        maxGapMs: 3_600_000,
        perDayCap: 3,
        probability: 0,
        privateEnabled: false,
        privateTargets: [],
        privateMinIdleMs: 3_600_000,
        privateMinGapMs: 3_600_000,
        privateMaxGapMs: 3_600_000,
        privatePerDayCap: 0,
        privateProbability: 0,
        eventsEnabled: true,
        eventCooldownMs: 0,
        eventRetryMs: 1000,
        eventMaxAttempts: 2,
        ...proactive,
      },
    }
    const mod = await import('./qq-onebot')
    service = mod.createQqOnebotService()
    service.start()
    await settle(0)
  }

  it('fires a due private event, sends one message and marks the event done', async () => {
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents()
    await settle(2 * 60 * 1000)
    const privateSends = sends.filter(x => x.user_id === 10002)
    expect(privateSends).toHaveLength(1)
    expect(textOf(privateSends[0])).toContain('今天面试怎么样啦')
    expect(modelRequests.some(r => JSON.stringify(r.messages).includes('到点提一句之前的事'))).toBe(true)
    expect(storedEvents()[0].status).toBe('done')
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toHaveLength(1)
  })

  it('keeps the event pending and retries after a silent turn, then gives up at the attempt cap', async () => {
    seedDueEvent()
    responseTools = [tool('qq_stay_silent', {})]
    await startEvents()
    await settle(70 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    const afterSilent = storedEvents()[0]
    expect(afterSilent.status).toBe('pending')
    expect(afterSilent.attempts).toBe(1)

    // Second silent turn reaches the cap (eventMaxAttempts: 2) and the event is dropped.
    await settle(5 * 60 * 1000)
    const afterGiveUp = storedEvents()[0]
    expect(afterGiveUp.status).toBe('expired')
    expect(afterGiveUp.attempts).toBe(2)
    const turns = modelRequests.filter(r => JSON.stringify(r.messages).includes('到点提一句之前的事')).length
    expect(turns).toBe(2)
    await settle(10 * 60 * 1000)
    expect(modelRequests.filter(r => JSON.stringify(r.messages).includes('到点提一句之前的事')).length).toBe(2)
  })

  it('does not fire a due event inside quiet hours', async () => {
    fixture.config = { ...fixture.config, quietHours: { start: '00:00', end: '23:59' } }
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents()
    await settle(5 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    expect(storedEvents()[0].status).toBe('pending')
  })

  it('fires a due event for a whitelisted group and never for a group outside the whitelist', async () => {
    const now = Date.now()
    fixture.eventsFile = JSON.stringify({
      version: 1,
      events: [
        { id: 'ev_group_ok', convoKey: 'group:10003', text: '今晚聚餐', dueAt: now - 60_000, expiresAt: now + 86_400_000, status: 'pending', attempts: 0, createdAt: now - 1000 },
        { id: 'ev_group_bad', convoKey: 'group:10004', text: '不该发的群', dueAt: now - 60_000, expiresAt: now + 86_400_000, status: 'pending', attempts: 0, createdAt: now - 1000 },
      ],
    })
    responseTools = [tool('qq_send_message', { messages: ['大家今晚的聚餐别忘了'] })]
    await startEvents()
    await settle(2 * 60 * 1000)
    expect(sends.filter(x => x.group_id === 10003).length).toBeGreaterThan(0)
    expect(sends.filter(x => x.group_id === 10004)).toEqual([])
    const events = storedEvents()
    expect(events.find(e => e.id === 'ev_group_ok')?.status).toBe('done')
    expect(events.find(e => e.id === 'ev_group_bad')?.status).toBe('pending')
  })

  it('does not fire when eventsEnabled is false', async () => {
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents({ eventsEnabled: false })
    await settle(5 * 60 * 1000)
    expect(modelRequests.filter(r => JSON.stringify(r.messages).includes('到点提一句之前的事'))).toEqual([])
    expect(storedEvents()[0].status).toBe('pending')
  })

  it('expires a pending event whose lifetime has passed without firing it', async () => {
    const now = Date.now()
    seedDueEvent({ dueAt: now - 2 * 86_400_000, expiresAt: now - 60_000 })
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents()
    await settle(2 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    expect(storedEvents()[0].status).toBe('expired')
  })

  it('lets the model record, list and cancel events through the tools', async () => {
    const now = Date.now()
    const due = now + 60 * 60 * 1000
    responseTools = [tool('qq_note_event', { text: '下午三点面试', dueAt: due })]
    await startEvents()
    // A plain private message from the owner triggers a normal turn; the model records the event.
    Socket.latest.onmessage?.({
      data: JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10002,
        message_id: 9001,
        raw_message: '我下午三点要面试',
        message: [{ type: 'text', data: { text: '我下午三点要面试' } }],
        sender: { nickname: '主人' },
        time: Math.floor(Date.now() / 1000),
      }),
    })
    await settle(2000)
    const recorded = storedEvents()
    expect(recorded).toHaveLength(1)
    expect(recorded[0].text).toBe('下午三点面试')
    expect(recorded[0].convoKey).toBe('private:10002')
    expect(recorded[0].status).toBe('pending')

    const id = String(recorded[0].id)
    responseTools = [tool('qq_list_events', {})]
    Socket.latest.onmessage?.({
      data: JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10002,
        message_id: 9002,
        raw_message: '我记了啥',
        message: [{ type: 'text', data: { text: '我记了啥' } }],
        sender: { nickname: '主人' },
        time: Math.floor(Date.now() / 1000),
      }),
    })
    await settle(2000)
    expect(modelRequests.some(r => JSON.stringify(r.messages).includes('下午三点面试'))).toBe(true)

    responseTools = [tool('qq_cancel_event', { id })]
    Socket.latest.onmessage?.({
      data: JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10002,
        message_id: 9003,
        raw_message: '不用了',
        message: [{ type: 'text', data: { text: '不用了' } }],
        sender: { nickname: '主人' },
        time: Math.floor(Date.now() / 1000),
      }),
    })
    await settle(2000)
    expect(storedEvents()[0].status).toBe('cancelled')
  })

  function ownerPrivate(text: string, messageId: number) {
    Socket.latest.onmessage?.({
      data: JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10002,
        message_id: messageId,
        raw_message: text,
        message: [{ type: 'text', data: { text } }],
        sender: { nickname: '主人' },
        time: Math.floor(Date.now() / 1000),
      }),
    })
  }

  it('does not fire events when the proactive master switch is off', async () => {
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents({ enabled: false })
    await settle(5 * 60 * 1000)
    expect(modelRequests.filter(r => JSON.stringify(r.messages).includes('到点提一句之前的事'))).toEqual([])
    expect(storedEvents()[0].status).toBe('pending')
  })

  it('does not fire an event for a conversation muted by /stop', async () => {
    responseTools = [tool('qq_stay_silent', {})]
    await startEvents()
    ownerPrivate('/stop', 31)
    await settle(2000)
    seedDueEvent()
    sends = []
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await settle(5 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    expect(storedEvents()[0].status).toBe('pending')
  })

  it('waits out the event cooldown after the conversation was active', async () => {
    responseTools = []
    await startEvents({ eventCooldownMs: 30 * 60 * 1000 })
    ownerPrivate('在吗', 32)
    await settle(2000)
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await settle(5 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    expect(storedEvents()[0].status).toBe('pending')
  })

  it('does not fire events when the rate limiter is exhausted', async () => {
    fixture.config = { ...fixture.config, rateLimitPerMinute: 0 }
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents()
    await settle(5 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    expect(storedEvents()[0].status).toBe('pending')
  })

  it('does not spend the ordinary proactive day quota when an event fires', async () => {
    seedDueEvent()
    responseTools = [tool('qq_send_message', { messages: ['今天面试怎么样啦'] })]
    await startEvents()
    await settle(2 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toHaveLength(1)
    expect(storedEvents()[0].status).toBe('done')
    const mod = await import('./qq-onebot')
    expect(mod.proState('private:10002', fixture.config as unknown as Parameters<typeof mod.proState>[1]).count).toBe(0)
  })
})
