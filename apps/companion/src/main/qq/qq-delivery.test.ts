import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  config: { enable: true, selfId: 10001, ownerId: 10002, wsUrl: 'ws://example.com', httpUrl: 'https://example.com', token: '', whitelistGroups: [10003], privateAllowList: [], batchWindowMs: 10, rateLimitPerMinute: 100, quietHours: null, unsolicitedQuietHours: null, voicePolicy: { enabled: false }, proactive: { enabled: false }, observe: { enabled: false }, tracks: { draft: 'example-model', deep: 'example-model' } },
  logs: [] as string[],
}))
vi.mock('electron', () => ({ app: { getPath: () => '/home/user' }, nativeImage: {}, net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) }, Notification: class {} }))
vi.mock('../ipc/brain', () => ({ getActiveBrainUrl: () => 'https://example.com/brain' }))
vi.mock('../ipc/storage', () => ({
  airiProfileDir: () => '/home/user', resolveQqExchangesPath: () => '/home/user/exchanges', resolveQqGroupNamesPath: () => '/home/user/groups', resolveQqHistoryPath: () => '/home/user/history', resolveQqOnebotConfigPath: () => '/home/user/config',
}))
vi.mock('node:fs', () => ({
  existsSync: (path: string) => path === '/home/user/config' || path === '/home/user/sticker.png', statSync: () => ({ mtimeMs: 1 }),
  readFileSync: (path: string) => {
    if (path === '/home/user/config') return JSON.stringify(fixture.config)
    if (path.endsWith('local-stickers.json')) return JSON.stringify([{ id: 'example-sticker', localPath: '/home/user/sticker.png', desc: '比心', uses: 0, at: 0 }])
    if (path === '/home/user/sticker.png') return Buffer.alloc(250)
    if (path.endsWith('mcp.json')) return JSON.stringify({ mcpServers: { 'stardew-play': { env: { PLANNER_BASE_URL: 'https://example.com/model', QWEN4_API_KEY: 'example-key', PLANNER_MODEL: 'example-model' } } } })
    return '{}'
  },
  appendFileSync: (_path: string, value: string) => fixture.logs.push(value), mkdirSync: vi.fn(), writeFileSync: vi.fn(), renameSync: vi.fn(), unlinkSync: vi.fn(),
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
let service: ReturnType<typeof import('./qq-onebot').createQqOnebotService>
let sends: Array<{ user_id?: number, group_id?: number, message: Array<{ type: string, data: Record<string, string> }> }>
let models: number
let responseTools: Array<{ id: string, type: string, function: { name: string, arguments: string } }>
let failSend: number
let missingId: boolean
let receiptOverride: unknown
let sendAttempts: number
let reactCalls: number
let seq = 0
function incoming(text: string, group = false, userId = 10002) {
  Socket.latest.onmessage?.({ data: JSON.stringify({ post_type: 'message', message_type: group ? 'group' : 'private', user_id: userId, group_id: group ? 10003 : undefined, message_id: ++seq, raw_message: text, message: [{ type: 'text', data: { text } }], sender: { nickname: 'Example' } }) })
}
function tool(name: string, args: Record<string, unknown>) {
  return { id: `tool-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}
async function settle(ms = 5000) { await vi.advanceTimersByTimeAsync(ms) }
function textOf(body: typeof sends[number]) { return body.message.filter(x => x.type === 'text').map(x => x.data.text).join('') }

beforeEach(async () => {
  process.env.AIRI_QQ_ALLOW_STORE_INIT = '1'
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  vi.stubGlobal('WebSocket', Socket)
  sends = []
  models = 0
  failSend = 0
  missingId = false
  receiptOverride = undefined
  sendAttempts = 0
  reactCalls = 0
  responseTools = []
  fixture.logs.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url)
    const body = JSON.parse(String(init?.body || '{}'))
    if (path.includes('/get_login_info')) return Response.json({ retcode: 0, data: { user_id: 10001 } })
    if (path.includes('/get_group_list')) return Response.json({ retcode: 0, data: [] })
    if (/\/send_(private|group)_msg/.test(path)) {
      sends.push(body)
      sendAttempts++
      if (sendAttempts === failSend) throw new TypeError('connection lost')
      return Response.json({ retcode: 0, data: missingId ? {} : { message_id: receiptOverride ?? 80000 + sends.length } })
    }
    if (path.includes('/set_msg_emoji_like')) {
      reactCalls++
      if (failSend) throw new TypeError('connection lost')
      return Response.json({ retcode: 0, data: {} })
    }
    if (path.endsWith('/chat/completions')) {
      models++
      return Response.json({ choices: [{ message: models === 1 ? { role: 'assistant', tool_calls: responseTools } : { role: 'assistant', content: '不该追加的解释' }, finish_reason: 'stop' }] })
    }
    if (path.endsWith('/transform-output')) return Response.json({ text: body.text })
    return Response.json({})
  }))
  vi.resetModules()
  const mod = await import('./qq-onebot')
  service = mod.createQqOnebotService()
  service.start()
  await settle(0)
})
afterEach(() => { service?.stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('QQ production delivery through the service network boundary', () => {
  it('keeps every emoji whole and never exceeds the bubble limit', async () => {
    const text = 'a'.repeat(279) + '😀' + 'b'.repeat(290)
    incoming('/say ' + text)
    await settle()
    expect(sends.every(x => textOf(x).length <= 280)).toBe(true)
    expect(sends.map(textOf).join('')).toBe(text)
    expect(sends.every(x => !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(textOf(x)))).toBe(true)
  })
  it('preserves ordered nonempty messages and applies a quote only to the first bubble', async () => {
    responseTools = [tool('qq_send_message', { messages: ['', '甲', ' ', '乙'], replyToMessageId: seq + 1, atUserId: '10002' })]
    incoming('这是一个新话题')
    await settle()
    expect(sends.map(textOf)).toEqual(['甲', '乙'])
    expect(sends[0].message.filter(x => x.type === 'reply')).toHaveLength(1)
    expect(sends[1].message.filter(x => x.type === 'reply')).toHaveLength(0)
  })
  it('waits for the upcoming bubble length without delaying the first bubble', async () => {
    responseTools = [tool('qq_send_message', { messages: ['起点', '长'.repeat(100)] })]
    incoming('节奏测试')
    await settle(100)
    expect(sends.map(textOf)).toEqual(['起点'])
    await settle(1600)
    expect(sends).toHaveLength(1)
    await settle(200)
    expect(sends.map(textOf)).toEqual(['起点', '长'.repeat(100)])
  })
  it('treats a missing receipt as unknown rather than confirmed delivery', async () => {
    missingId = true
    responseTools = [tool('qq_send_message', { messages: ['收据检查', '不能继续'] })]
    incoming('检查一下')
    await settle()
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(true)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(false)
  })
  it('isolates a second conversation while another bubble is waiting', async () => {
    responseTools = [tool('qq_send_message', { messages: ['同会话一', '同会话二'.repeat(20)] })]
    incoming('第一个会话')
    await settle(100)
    incoming('/say 另一个会话', true)
    await settle(100)
    expect(sends.some(x => x.group_id === 10003 && textOf(x) === '另一个会话')).toBe(true)
    await settle(2000)
    expect(sends.filter(x => x.user_id === 10002).map(textOf)).toEqual(['同会话一', '同会话二'.repeat(20)])
  })
  it('does not suppress another action in a mixed reaction batch', async () => {
    responseTools = [tool('qq_react_emoji', { emoji: '76' }), tool('qq_send_message', { text: '还有正事' })]
    incoming('一起处理')
    await settle()
    expect(reactCalls).toBe(1)
    expect(sends.map(textOf)).toEqual(['还有正事'])
  })
  it('does not claim reaction success after a network failure', async () => {
    failSend = 1
    responseTools = [tool('qq_react_emoji', { emoji: '76' })]
    incoming('表态失败检查')
    await settle()
    expect(reactCalls).toBe(1)
    expect(fixture.logs.some(x => x.includes('"event":"react-emoji"'))).toBe(false)
    expect(models).toBeGreaterThan(1)
  })
  it('retains partial delivery and does not append or retry the first bubble', async () => {
    failSend = 2
    responseTools = [tool('qq_send_message', { messages: ['第一句', '第二句'] })]
    incoming('你好呀')
    await settle()
    expect(sends.map(textOf)).toEqual(['第一句', '第二句'])
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(true)
    expect(fixture.logs.some(x => x.includes('"messageId":80001'))).toBe(true)
  })
  it('finishes a reaction-only reply without extra words', async () => {
    responseTools = [tool('qq_react_emoji', { emoji: '76' })]
    incoming('你好呀')
    await settle()
    expect(models).toBe(1)
    expect(sends).toEqual([])
  })
  it('finishes a saved-sticker reply and does not claim cooldown success', async () => {
    responseTools = [tool('qq_send_sticker', { stickerId: 'example-sticker', hint: '比心' })]
    incoming('发张表情')
    await settle()
    expect(sends).toHaveLength(1)
    expect(sends[0].message.some(x => x.type === 'image')).toBe(true)
    expect(models).toBe(1)
    models = 0
    sends = []
    incoming('再来一次')
    await settle()
    expect(fixture.logs.filter(x => x.includes('"event":"send-sticker"'))).toHaveLength(1)
    expect(models).toBeGreaterThan(1)
  })
  it('does not claim a face-only reply after an unconfirmed send', async () => {
    failSend = 1
    responseTools = [tool('qq_send_message', { text: '[赞]' })]
    incoming('表情失败')
    await settle()
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(false)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(true)
  })
  it('stops after the first sticker with a missing receipt in the same tool batch', async () => {
    missingId = true
    responseTools = [tool('qq_send_sticker', { stickerId: 'example-sticker', hint: '比心' }), tool('qq_send_sticker', { stickerId: 'example-sticker', hint: '比心' })]
    incoming('发张表情')
    await settle()
    expect(sendAttempts).toBe(1)
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(true)
  })
  it('does not retry a sticker whose OneBot send throws', async () => {
    failSend = 1
    responseTools = [tool('qq_send_sticker', { stickerId: 'example-sticker', hint: '比心' }), tool('qq_send_sticker', { stickerId: 'example-sticker', hint: '比心' })]
    incoming('发张表情')
    await settle()
    expect(sendAttempts).toBe(1)
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"retry_safe":false'))).toBe(true)
  })
  it('rejects a boolean OneBot receipt without confirming delivery', async () => {
    receiptOverride = true
    responseTools = [tool('qq_send_message', { messages: ['回执类型', '不能再发'] })]
    incoming('检查回执')
    await settle()
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"messageId":true'))).toBe(false)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(false)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(true)
  })
  it('continues a model round after a face and tool-index batch', async () => {
    responseTools = [tool('qq_send_message', { text: '[赞]' }), tool('qq_tool_index', { query: '查资料' })]
    incoming('查资料并回应')
    await settle()
    expect(sends).toHaveLength(1)
    expect(sends[0].message.some(x => x.type === 'face')).toBe(true)
    expect(models).toBeGreaterThan(1)
  })
  it('finishes a face-only reply without extra model turns', async () => {
    responseTools = [tool('qq_send_message', { text: '[赞]' })]
    incoming('你好呀')
    await settle()
    expect(models).toBe(1)
    expect(sends[0].message.some(x => x.type === 'face')).toBe(true)
  })
  it('accepts numeric-string and negative integer OneBot receipts', async () => {
    receiptOverride = '-42'
    responseTools = [tool('qq_send_message', { text: '负数回执正常' })]
    incoming('测试负数回执')
    await settle()
    expect(sends).toHaveLength(1)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(false)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(true)
  })
  it('rejects array and zero OneBot receipts without confirming delivery', async () => {
    receiptOverride = [1]
    responseTools = [tool('qq_send_message', { messages: ['数组回执', '不能再发'] })]
    incoming('测试数组回执')
    await settle()
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(true)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(false)

    receiptOverride = 0
    sends = []
    models = 0
    fixture.logs.length = 0
    responseTools = [tool('qq_send_message', { messages: ['零回执', '也不能再发'] })]
    incoming('测试零回执')
    await settle()
    expect(sends).toHaveLength(1)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"delivery":"unknown"'))).toBe(true)
    expect(fixture.logs.some(x => x.includes('"sent":true'))).toBe(false)
  })
  it('retains confirmed text message_id when an inline sticker send fails', async () => {
    failSend = 2
    responseTools = [tool('qq_send_message', { text: '先发文字 [[sticker:比心]]' })]
    incoming('文字配表情失败')
    await settle()
    expect(sendAttempts).toBe(2)
    expect(sends).toHaveLength(2)
    expect(models).toBe(1)
    expect(fixture.logs.some(x => x.includes('"event":"send-incomplete"') && x.includes('80001') && x.includes('"retry_safe":false'))).toBe(true)
  })
})
