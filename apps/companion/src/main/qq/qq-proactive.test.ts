import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ENGINEER_BUS = 'C:\\tmp\\engineer-comm\\bus.jsonl'
const ENGINEER_CURSOR = 'C:\\tmp\\airi-qq-onebot\\engineer-cursor.json'
const SELFTEST_PROACTIVE = 'C:\\tmp\\airi-qq-onebot\\selftest-proactive.txt'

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
    || (path === SELFTEST_PROACTIVE && fixture.selftestProactive !== ''),
  statSync: () => ({ mtimeMs: 1 }),
  readFileSync: (path: string) => {
    if (path === '/home/user/config') return JSON.stringify(fixture.config)
    if (path === ENGINEER_BUS) return fixture.engineerBus
    if (path === ENGINEER_CURSOR) return fixture.engineerCursor
    if (path === SELFTEST_PROACTIVE) return fixture.selftestProactive
    if (path.endsWith('local-stickers.json')) return JSON.stringify([])
    if (path.endsWith('mcp.json')) return JSON.stringify({ mcpServers: { 'stardew-play': { env: { PLANNER_BASE_URL: 'https://example.com/model', QWEN4_API_KEY: 'example-key', PLANNER_MODEL: 'example-model' } } } })
    return '{}'
  },
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn((path: string, data: string) => {
    if (path === ENGINEER_CURSOR) fixture.engineerCursor = String(data)
    if (path === SELFTEST_PROACTIVE) fixture.selftestProactive = ''
  }),
  renameSync: vi.fn(),
  unlinkSync: vi.fn(),
}))

type QqConfig = Parameters<typeof import('./qq-onebot').proState>[1]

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
let models: number
let failModel: boolean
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

function baseConfig(overrides: Record<string, unknown> = {}) {
  return {
    ownerId: 10002,
    enable: true,
    quietAll: false,
    quietHours: null,
    unsolicitedQuietHours: null,
    proactive: {
      enabled: true,
      minIdleMs: 0,
      minGapMs: 0,
      maxGapMs: 0,
      perDayCap: 3,
      probability: 1,
      privateEnabled: true,
      privateTargets: [] as number[],
      privateMinIdleMs: 0,
      privateMinGapMs: 0,
      privateMaxGapMs: 0,
      privatePerDayCap: 2,
      privateProbability: 1,
    },
    ...overrides,
  } as unknown as QqConfig
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
})

describe('proactive config merge and keys', () => {
  it('fills new proactive fields with safe defaults when config omits them', async () => {
    const { mergeProactiveConfig } = await import('./qq-onebot')
    const old = mergeProactiveConfig({ enabled: true, minIdleMs: 1, minGapMs: 2, maxGapMs: 3, perDayCap: 4 })
    expect(old).toMatchObject({ enabled: true, minIdleMs: 1, minGapMs: 2, maxGapMs: 3, perDayCap: 4 })
    expect(old.privateEnabled).toBe(false)
    expect(old.privateTargets).toEqual([])
    expect(old.probability).toBe(1)
    expect(old.privateProbability).toBe(1)
    expect(old.privateMinIdleMs).toBeGreaterThan(0)
    const empty = mergeProactiveConfig(undefined)
    expect(empty.enabled).toBe(false)
    expect(empty.privateEnabled).toBe(false)
  })

  it('keeps privateTargets a deduped list of positive QQ ids', async () => {
    const { mergeProactiveConfig } = await import('./qq-onebot')
    const merged = mergeProactiveConfig({ privateTargets: [10005, 10005, 0, -1, Number.NaN, 10006] as number[] })
    expect(merged.privateTargets).toEqual([10005, 10006])
  })

  it('drops the bot itself from private targets and clamps probabilities and gaps', async () => {
    const { mergeProactiveConfig, proactivePrivateTargets } = await import('./qq-onebot')
    expect(proactivePrivateTargets({
      ownerId: 10002,
      selfId: 10001,
      aiBotIds: [10007],
      proactive: { privateEnabled: true, privateTargets: [10001, 10007, 10005] },
    })).toEqual([10002, 10005])
    const merged = mergeProactiveConfig({ probability: 5, privateProbability: -1, privateMinGapMs: 3000, privateMaxGapMs: 1000 })
    expect(merged.probability).toBe(1)
    expect(merged.privateProbability).toBe(0)
    expect(merged.privateMinGapMs).toBe(3000)
    expect(merged.privateMaxGapMs).toBe(3000)
  })

  it('only returns private targets when privateEnabled is true and always includes the owner', async () => {
    const { proactivePrivateTargets } = await import('./qq-onebot')
    expect(proactivePrivateTargets({ ownerId: 10002, proactive: { privateEnabled: false, privateTargets: [10005] } })).toEqual([])
    expect(proactivePrivateTargets({ ownerId: 10002, proactive: { privateEnabled: true, privateTargets: [] } })).toEqual([10002])
    expect(proactivePrivateTargets({ ownerId: 10002, proactive: { privateEnabled: true, privateTargets: [10005, 10002, 10005] } })).toEqual([10002, 10005])
    expect(proactivePrivateTargets({ ownerId: 10002 })).toEqual([])
  })

  it('keeps a group and a private chat with the same numeric id apart', async () => {
    const { proactiveStateKey, proState, noteHuman, noteBotSpoke } = await import('./qq-onebot')
    expect(proactiveStateKey('group', 10002)).toBe('group:10002')
    expect(proactiveStateKey('private', 10002)).toBe('private:10002')
    const cfg = baseConfig()
    const groupKey = proactiveStateKey('group', 10002)
    const privateKey = proactiveStateKey('private', 10002)
    const groupState = proState(groupKey, cfg)
    const privateState = proState(privateKey, cfg)
    expect(groupState).not.toBe(privateState)
    noteBotSpoke(groupKey)
    expect(groupState.lastBotTs).toBeGreaterThan(0)
    expect(privateState.lastBotTs).toBe(0)
    vi.advanceTimersByTime(5000)
    noteHuman(privateKey)
    expect(privateState.lastHumanTs).toBe(groupState.lastBotTs + 5000)
    expect(groupState.lastHumanTs).not.toBe(privateState.lastHumanTs)
  })
})

describe('proactive gate', () => {
  const baseState = { lastHumanTs: 1_000, lastBotTs: 0, nextDueTs: 0, count: 0 }
  const baseInput = {
    now: 1_000 + 60 * 60 * 1000,
    st: baseState,
    minIdleMs: 30 * 60 * 1000,
    perDayCap: 3,
    probability: 1,
    rateOk: true,
    minGapMs: 1000,
    maxGapMs: 2000,
  }

  it('fires after the idle time has passed', async () => {
    const { evaluateProactiveGate } = await import('./qq-onebot')
    expect(evaluateProactiveGate(baseInput)).toEqual({ fire: true })
  })

  it('does not fire before the idle time has passed', async () => {
    const { evaluateProactiveGate } = await import('./qq-onebot')
    const result = evaluateProactiveGate({ ...baseInput, now: 1_000 + 60 * 1000 })
    expect(result).toMatchObject({ fire: false, reason: 'not-idle' })
  })

  it('skips when the bot spoke last, when the daily cap is reached and when rate limited', async () => {
    const { evaluateProactiveGate } = await import('./qq-onebot')
    expect(evaluateProactiveGate({ ...baseInput, st: { ...baseState, lastBotTs: 2_000, lastHumanTs: 1_000 } })).toMatchObject({ fire: false, reason: 'bot-spoke-last' })
    expect(evaluateProactiveGate({ ...baseInput, st: { ...baseState, count: 3 } })).toMatchObject({ fire: false, reason: 'per-day-cap' })
    expect(evaluateProactiveGate({ ...baseInput, rateOk: false })).toMatchObject({ fire: false, reason: 'rate-limited' })
    expect(evaluateProactiveGate({ ...baseInput, now: 999, st: { ...baseState, nextDueTs: 5_000 } })).toMatchObject({ fire: false, reason: 'not-due' })
  })

  it('does not fire when probability is 0 and defers by a gap when the roll fails', async () => {
    const { evaluateProactiveGate } = await import('./qq-onebot')
    expect(evaluateProactiveGate({ ...baseInput, probability: 0 })).toMatchObject({ fire: false, reason: 'probability' })
    const rolled = evaluateProactiveGate({ ...baseInput, probability: 0.4, random: () => 0.9 })
    expect(rolled).toMatchObject({ fire: false, reason: 'probability' })
    expect((rolled as { nextDueTs?: number }).nextDueTs).toBeGreaterThanOrEqual(baseInput.now + baseInput.minGapMs)
    expect((rolled as { nextDueTs?: number }).nextDueTs).toBeLessThanOrEqual(baseInput.now + baseInput.maxGapMs)
    expect(evaluateProactiveGate({ ...baseInput, probability: 0.4, random: () => 0.1 })).toEqual({ fire: true })
  })

  it('skips inside quiet hours and unsolicited night quiet', async () => {
    const { inQuietHours, isUnsolicitedNightQuiet } = await import('./qq-onebot')
    // 12:00 UTC is 20:00 in Asia/Shanghai.
    expect(inQuietHours(baseConfig({ quietHours: { start: '19:00', end: '23:00' } }))).toBe(true)
    expect(inQuietHours(baseConfig({ quietHours: { start: '08:00', end: '18:00' } }))).toBe(false)
    expect(isUnsolicitedNightQuiet(baseConfig({ quietHours: { start: '19:00', end: '23:00' } }))).toBe(true)
    expect(isUnsolicitedNightQuiet(baseConfig({ unsolicitedQuietHours: { start: '19:00', end: '23:00' } }))).toBe(true)
    expect(isUnsolicitedNightQuiet(baseConfig({ quietAll: true }))).toBe(true)
    expect(isUnsolicitedNightQuiet(baseConfig())).toBe(false)
  })
})

describe('proactive prompts', () => {
  it('selects the private prompt for private chats and keeps the group prompt for groups', async () => {
    const { proactivePromptFor, PROACTIVE_PRIVATE_RULES, PROACTIVE_RULES } = await import('./qq-onebot')
    expect(proactivePromptFor('private')).toBe(PROACTIVE_PRIVATE_RULES)
    expect(proactivePromptFor('group')).toBe(PROACTIVE_RULES)
    expect(PROACTIVE_PRIVATE_RULES).not.toBe(PROACTIVE_RULES)
    expect(PROACTIVE_PRIVATE_RULES).toContain('qq_stay_silent')
    expect(PROACTIVE_PRIVATE_RULES).toContain('qq_search_history')
    expect(PROACTIVE_PRIVATE_RULES).toContain('qq_recent_history')
    expect(PROACTIVE_PRIVATE_RULES).not.toContain('qq_list_memories')
    expect(PROACTIVE_PRIVATE_RULES).toContain('10-40')
  })
})

describe('private proactive tick through the service', () => {
  beforeEach(async () => {
    process.env.AIRI_QQ_ALLOW_STORE_INIT = '1'
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
    vi.stubGlobal('WebSocket', Socket)
    sends = []
    models = 0
    failModel = false
    modelRequests = []
    responseTools = []
    fixture.engineerBus = ''
    fixture.engineerCursor = '0'
    fixture.selftestProactive = ''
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
        models++
        modelRequests.push(body)
        if (failModel) return new Response('upstream error', { status: 500 })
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

  async function startWithProactive(proactive: Record<string, unknown>) {
    fixture.config = { ...fixture.config, proactive: { enabled: true, minIdleMs: 0, minGapMs: 0, maxGapMs: 0, perDayCap: 3, probability: 1, ...proactive } }
    const mod = await import('./qq-onebot')
    service = mod.createQqOnebotService()
    service.start()
    await settle(0)
  }

  it('does not message the owner when privateEnabled is false', async () => {
    await startWithProactive({ privateEnabled: false, privateTargets: [] })
    await settle(15 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
  })

  it('messages the owner once privateEnabled is on and idle time has passed', async () => {
    responseTools = [tool('qq_send_message', { messages: ['想起你上次说的事了'] })]
    await startWithProactive({ privateEnabled: true, privateTargets: [], privateMinIdleMs: 1000, privateMinGapMs: 0, privateMaxGapMs: 0, privatePerDayCap: 2, privateProbability: 1 })
    await settle(15 * 60 * 1000)
    const privateSends = sends.filter(x => x.user_id === 10002)
    expect(privateSends.length).toBeGreaterThan(0)
    expect(privateSends.map(textOf).join('')).toContain('想起你上次说的事了')
    expect(sends.filter(x => x.group_id === 10003)).toEqual([])
  })

  it('never messages a private id outside the owner and privateTargets', async () => {
    responseTools = [tool('qq_send_message', { messages: ['在忙吗'] })]
    await startWithProactive({ privateEnabled: true, privateTargets: [10005], privateMinIdleMs: 1000, privateMinGapMs: 0, privateMaxGapMs: 0, privatePerDayCap: 1, privateProbability: 1 })
    await settle(15 * 60 * 1000)
    const targets = new Set(sends.filter(x => x.user_id).map(x => x.user_id))
    expect([...targets].sort()).toEqual([10002, 10005])
  })

  it('does not spend quota or lock the gate when the model stays silent', async () => {
    responseTools = [tool('qq_stay_silent', {})]
    await startWithProactive({ privateEnabled: true, privateTargets: [], privateMinIdleMs: 0, privateMinGapMs: 60_000, privateMaxGapMs: 60_000, privatePerDayCap: 2, privateProbability: 1 })
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    const mod = await import('./qq-onebot')
    const st = mod.proState('private:10002', baseConfig())
    expect(st.count).toBe(0)
    expect(st.lastBotTs).toBe(0)

    responseTools = [tool('qq_send_message', { messages: ['想起你上次说的事了'] })]
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002).length).toBeGreaterThan(0)
    expect(st.count).toBe(1)
  })

  it('does not spend quota when the model call fails and retries later', async () => {
    failModel = true
    await startWithProactive({ privateEnabled: true, privateTargets: [], privateMinIdleMs: 0, privateMinGapMs: 60_000, privateMaxGapMs: 60_000, privatePerDayCap: 1, privateProbability: 1 })
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    const mod = await import('./qq-onebot')
    const st = mod.proState('private:10002', baseConfig())
    expect(st.count).toBe(0)
    expect(st.lastBotTs).toBe(0)

    failModel = false
    responseTools = [tool('qq_send_message', { messages: ['想起你上次说的事了'] })]
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002).length).toBeGreaterThan(0)
  })

  it('delivers the engineer block only to the owner and keeps other private targets clean', async () => {
    fixture.engineerBus = `${JSON.stringify({ id: 7, category: 'task', message: 'ENGINEER_SECRET_7' })}\n`
    responseTools = [tool('qq_send_message', { messages: ['收到，我来办'] })]
    await startWithProactive({ privateEnabled: true, privateTargets: [10005], privateMinIdleMs: 0, privateMinGapMs: 0, privateMaxGapMs: 0, privatePerDayCap: 1, privateProbability: 1 })
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002).length).toBeGreaterThan(0)
    const serialized = modelRequests.map(r => JSON.stringify(r.messages))
    expect(serialized.some(text => text.includes('ENGINEER_SECRET_7'))).toBe(true)
    const nonOwner = serialized.filter(text => text.includes('当前私聊对象不是主人'))
    expect(nonOwner.length).toBeGreaterThan(0)
    expect(nonOwner.every(text => !text.includes('ENGINEER_SECRET_7'))).toBe(true)
  })

  it('still runs the group proactive path for whitelisted groups', async () => {
    responseTools = [tool('qq_stay_silent', {})]
    await startWithProactive({ privateEnabled: false, privateTargets: [], minIdleMs: 1000, minGapMs: 0, maxGapMs: 0, perDayCap: 3, probability: 1 })
    Socket.latest.onmessage?.({
      data: JSON.stringify({
        post_type: 'message',
        message_type: 'group',
        group_id: 10003,
        user_id: 10009,
        message_id: 1,
        raw_message: 'hello',
        message: [{ type: 'text', data: { text: 'hello' } }],
        sender: { nickname: '群友', card: '' },
        time: Math.floor(Date.now() / 1000),
      }),
    })
    await settle(2000)
    responseTools = [tool('qq_send_message', { messages: ['接一句'] })]
    await settle(10 * 60 * 1000)
    expect(sends.filter(x => x.group_id === 10003).length).toBeGreaterThan(0)
    expect(modelRequests.some(r => JSON.stringify(r.messages).includes('群里已经很久没人说话了'))).toBe(true)
  })

  it('stays quiet after /stop and proactively speaks again after /resume', async () => {
    responseTools = [tool('qq_stay_silent', {})]
    await startWithProactive({ privateEnabled: true, privateTargets: [], privateMinIdleMs: 1000, privateMinGapMs: 0, privateMaxGapMs: 0, privatePerDayCap: 5, privateProbability: 1 })
    const sendPrivate = (text: string, messageId: number) => {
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
    sendPrivate('/stop', 11)
    await settle(2000)

    responseTools = [tool('qq_send_message', { messages: ['在忙吗'] })]
    await settle(10 * 60 * 1000)
    const afterStop = sends.filter(x => x.user_id === 10002)
    expect(afterStop.length).toBe(1)
    expect(textOf(afterStop[0])).toContain('闭嘴')

    sendPrivate('/resume', 12)
    await settle(2000)
    await settle(10 * 60 * 1000)
    const afterResume = sends.filter(x => x.user_id === 10002)
    expect(afterResume.some(x => textOf(x).includes('在忙吗'))).toBe(true)
  })

  it('keeps the engineer cursor until the lead message is delivered, then stops pushing it', async () => {
    fixture.engineerBus = `${JSON.stringify({ id: 7, category: 'task', message: 'ENGINEER_SECRET_7' })}\n`
    responseTools = [tool('qq_stay_silent', {})]
    await startWithProactive({ privateEnabled: false, privateTargets: [] })
    await settle(3 * 60 * 1000)
    expect(fixture.engineerCursor).toBe('0')
    const silentPrompts = modelRequests.filter(r => JSON.stringify(r.messages).includes('ENGINEER_SECRET_7'))
    expect(silentPrompts.length).toBeGreaterThanOrEqual(2)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])

    failModel = true
    await settle(2 * 60 * 1000)
    expect(fixture.engineerCursor).toBe('0')

    failModel = false
    responseTools = [tool('qq_send_message', { messages: ['收到，我来办'] })]
    await settle(3 * 60 * 1000)
    expect(fixture.engineerCursor).toBe('7')
    expect(sends.filter(x => x.user_id === 10002).length).toBeGreaterThan(0)

    const deliveredPrompts = modelRequests.filter(r => JSON.stringify(r.messages).includes('ENGINEER_SECRET_7')).length
    await settle(3 * 60 * 1000)
    expect(modelRequests.filter(r => JSON.stringify(r.messages).includes('ENGINEER_SECRET_7')).length).toBe(deliveredPrompts)
  })

  it('skips private proactive inside quiet hours', async () => {
    fixture.config = { ...fixture.config, quietHours: { start: '00:00', end: '23:59' } }
    responseTools = [tool('qq_send_message', { messages: ['在吗'] })]
    await startWithProactive({ privateEnabled: true, privateTargets: [], privateMinIdleMs: 1000, privateMinGapMs: 0, privateMaxGapMs: 0, privatePerDayCap: 2, privateProbability: 1 })
    await settle(15 * 60 * 1000)
    expect(sends.filter(x => x.user_id === 10002)).toEqual([])
    expect(modelRequests.some(r => JSON.stringify(r.messages).includes('主动找'))).toBe(false)
  })

  it('only lets the selftest private trigger reach configured private targets', async () => {
    responseTools = [tool('qq_stay_silent', {})]
    await startWithProactive({ privateEnabled: true, privateTargets: [10005], privateMinIdleMs: 1000, privateMinGapMs: 0, privateMaxGapMs: 0, privatePerDayCap: 2, privateProbability: 1 })

    fixture.selftestProactive = 'private:10001'
    await settle(60 * 1000)
    fixture.selftestProactive = 'private:10009'
    await settle(60 * 1000)
    expect(modelRequests.some(r => JSON.stringify(r.messages).includes('主动找'))).toBe(false)

    fixture.selftestProactive = 'private:10005'
    await settle(60 * 1000)
    expect(modelRequests.some(r => JSON.stringify(r.messages).includes('主动找'))).toBe(true)
  })
})
