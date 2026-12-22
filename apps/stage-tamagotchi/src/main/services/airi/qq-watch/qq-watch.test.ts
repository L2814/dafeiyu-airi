import type { QqBridgeConversation, QqBridgeMessage } from '../../../../shared/eventa/qq-bridge'

import { describe, expect, it, vi } from 'vitest'

import { createQqWatcher, DEFAULT_OWNER_QUIET_MS, MAX_ATTENTION_PER_POLL, ownerActiveAtIn, startQqWatch } from './index'

const NOW = 1_800_000_000_000

function conversation(key: string, unreadCount: number, last?: Partial<QqBridgeMessage>): QqBridgeConversation {
  return {
    key,
    label: `label ${key}`,
    unreadCount,
    lastMessage: last
      ? { sender: last.sender ?? '群友', text: last.text ?? '你好', at: last.at ?? NOW }
      : undefined,
  }
}

function message(overrides: Partial<QqBridgeMessage> = {}): QqBridgeMessage {
  return { text: '你好', isSelf: false, isOwner: false, at: NOW, ...overrides }
}

/** A client whose answers the test rewrites between polls. */
function clientOf(conversations: QqBridgeConversation[], recent: QqBridgeMessage[] = [message()]) {
  return {
    conversations: vi.fn(async () => conversations),
    recent: vi.fn(async (_key: string, _limit?: number) => ({ messages: recent })),
  }
}

describe('createQqWatcher', () => {
  it('records a baseline on the first poll and reports nothing', async () => {
    const client = clientOf([conversation('group:1', 5)])
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW })

    expect(await watcher.poll()).toEqual([])
    expect(emit).not.toHaveBeenCalled()
    expect(watcher.snapshot()).toEqual({ 'group:1': 5 })
  })

  it('suppresses an in-flight poll after the watcher is stopped', async () => {
    let finishRecent!: (result: { messages: QqBridgeMessage[] }) => void
    const client = clientOf([conversation('group:1', 0)])
    const emit = vi.fn()
    const notify = vi.fn()
    const watcher = startQqWatch({
      client,
      emit,
      notify,
      isHumanPresent: () => false,
      now: () => NOW,
    }, 60_000)
    await watcher.poll()
    client.conversations.mockResolvedValue([conversation('group:1', 1, { text: '看这个' })])
    client.recent.mockImplementation(() => new Promise(resolve => { finishRecent = resolve }))
    const inFlight = watcher.poll()
    await vi.waitFor(() => expect(finishRecent).toBeTypeOf('function'))

    watcher.stop()
    finishRecent({ messages: [message({ seq: 1, text: '看这个' })] })
    await expect(inFlight).resolves.toEqual([])
    expect(emit).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    await expect(watcher.poll()).resolves.toEqual([])
  })

  it('reports a conversation whose unread count grew', async () => {
    const client = clientOf([conversation('group:1', 5)])
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 7, { text: '在吗' })])
    const attentions = await watcher.poll()

    expect(attentions).toHaveLength(1)
    expect(attentions[0]).toMatchObject({ key: 'group:1', count: 2, preview: '在吗' })
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when the count did not grow', async () => {
    const client = clientOf([conversation('group:1', 5)])
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW })
    await watcher.poll()
    expect(await watcher.poll()).toEqual([])
    expect(emit).not.toHaveBeenCalled()
  })

  it('treats a smaller count as read elsewhere, not as news', async () => {
    const client = clientOf([conversation('group:1', 5)])
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 1)])
    expect(await watcher.poll()).toEqual([])
    expect(watcher.snapshot()).toEqual({ 'group:1': 1 })
  })

  it('yields while the owner is answering in that conversation', async () => {
    const client = clientOf([conversation('group:1', 5)], [message({ isOwner: true, isSelf: false, at: NOW - 5_000 })])
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 6)])
    expect(await watcher.poll()).toEqual([])
    expect(emit).not.toHaveBeenCalled()
  })

  it('reports again once the owner has been quiet long enough', async () => {
    const client = clientOf(
      [conversation('group:1', 5)],
      [message({ isOwner: true, isSelf: false, at: NOW - DEFAULT_OWNER_QUIET_MS - 1_000 })],
    )
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 6)])
    expect(await watcher.poll()).toHaveLength(1)
  })

  it('ignores growth caused by a message the companion sent itself', async () => {
    const client = clientOf([conversation('group:1', 5)])
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 6, { sender: '我' })])
    expect(await watcher.poll()).toEqual([])
  })

  it('stays quiet when the conversation cannot be inspected', async () => {
    const client = clientOf([conversation('group:1', 5)])
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 6)])
    client.recent.mockRejectedValue(new Error('HTTP 500'))
    expect(await watcher.poll()).toEqual([])
  })

  it('defers overflow notices and emits them on later polls without losing or misreporting them', async () => {
    const many = Array.from({ length: MAX_ATTENTION_PER_POLL + 2 }, (_, index) => conversation(`group:${index}`, 0))
    const client = clientOf(many)
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW, rateLimit: { maxPerMinute: 10, maxPerHour: 100 } })
    await watcher.poll()

    client.conversations.mockResolvedValue(many.map(item => ({ ...item, unreadCount: 1 })))
    const first = await watcher.poll()
    expect(first).toHaveLength(MAX_ATTENTION_PER_POLL)
    expect(emit).toHaveBeenCalledTimes(MAX_ATTENTION_PER_POLL)

    const second = await watcher.poll()
    expect(second).toHaveLength(2)
    expect(second.map(item => item.key)).toEqual(['group:3', 'group:4'])
    expect(emit).toHaveBeenCalledTimes(MAX_ATTENTION_PER_POLL + 2)

    expect(await watcher.poll()).toEqual([])
    expect(emit).toHaveBeenCalledTimes(MAX_ATTENTION_PER_POLL + 2)
  })

  it('merges later growth into an already deferred conversation notice', async () => {
    const many = Array.from({ length: MAX_ATTENTION_PER_POLL + 1 }, (_, index) => conversation(`group:${index}`, 0))
    const client = clientOf(many)
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW, rateLimit: { maxPerMinute: 10, maxPerHour: 100 } })
    await watcher.poll()

    client.conversations.mockResolvedValue(many.map(item => ({ ...item, unreadCount: 1 })))
    await watcher.poll()
    client.conversations.mockResolvedValue(many.map(item => item.key === 'group:3' ? { ...item, unreadCount: 3 } : { ...item, unreadCount: 1 }))
    const emitted = await watcher.poll()
    expect(emitted).toMatchObject([{ key: 'group:3', count: 3 }])
    expect(emit).toHaveBeenCalledTimes(MAX_ATTENTION_PER_POLL + 1)
  })

  it('preserves an older queued attention when a later burst is irrelevant', async () => {
    const conversations = [conversation('group:0', 0), conversation('group:1', 0), conversation('group:2', 0), conversation('group:3', 0)]
    const recentByKey = new Map<string, QqBridgeMessage[]>([['group:3', [message({ seq: 10, text: '点我' })]]])
    const client = clientOf(conversations)
    client.recent.mockImplementation(async key => ({ messages: recentByKey.get(key) ?? [message({ seq: 1, text: '嗯' })] }))
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW, keywords: ['点我'], rateLimit: { maxPerMinute: 10, maxPerHour: 100 } })
    await watcher.poll()

    client.conversations.mockResolvedValue(conversations.map(item => item.key === 'group:3' ? { ...item, unreadCount: 1, lastMessage: { sender: '群友', text: '点我', at: NOW } } : { ...item, unreadCount: 1 }))
    await watcher.poll()
    client.conversations.mockResolvedValue(conversations.map(item => item.key === 'group:3' ? { ...item, unreadCount: 2, lastMessage: { sender: '群友', text: '新消息', at: NOW + 1 } } : { ...item, unreadCount: 1 }))
    recentByKey.set('group:3', [message({ seq: 11, text: '我刚发的', isSelf: true })])
    const deferred = await watcher.poll()
    expect(deferred).toMatchObject([{ key: 'group:3', count: 1, preview: '点我' }])
  })

  it('drops a deferred notice if the owner starts replying before it is delivered', async () => {
    const conversations = Array.from({ length: MAX_ATTENTION_PER_POLL + 1 }, (_, index) => conversation(`group:${index}`, 0))
    let recentMessages: QqBridgeMessage[] = [message()]
    const client = clientOf(conversations, recentMessages)
    client.recent.mockImplementation(async () => ({ messages: recentMessages }))
    const emit = vi.fn()
    const watcher = createQqWatcher({ client, emit, now: () => NOW, rateLimit: { maxPerMinute: 10, maxPerHour: 100 } })
    await watcher.poll()

    client.conversations.mockResolvedValue(conversations.map(item => ({ ...item, unreadCount: 1 })))
    await watcher.poll()

    recentMessages = [message({ isOwner: true, isSelf: false, at: NOW - 1000 })]
    client.conversations.mockResolvedValue(conversations.map(item => ({ ...item, unreadCount: 1 })))
    expect(await watcher.poll()).toEqual([])
    expect(emit).toHaveBeenCalledTimes(MAX_ATTENTION_PER_POLL)
  })

  it('notifies only while the human is not looking at the app', async () => {
    const client = clientOf([conversation('group:1', 0)])
    const notify = vi.fn()
    const watcher = createQqWatcher({ client, emit: vi.fn(), notify, isHumanPresent: () => true, now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 1, { text: '看这个' })])
    await watcher.poll()
    expect(notify).not.toHaveBeenCalled()

    const background = createQqWatcher({ client, emit: vi.fn(), notify, isHumanPresent: () => false, now: () => NOW })
    await background.poll()
    client.conversations.mockResolvedValue([conversation('group:1', 2, { text: '看这个' })])
    await background.poll()
    expect(notify).toHaveBeenCalledWith({ title: 'label group:1', body: '看这个' })
  })

  it('trims a long preview instead of pasting the whole message', async () => {
    const client = clientOf([conversation('group:1', 0)])
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 1, { text: '长'.repeat(200) })])
    const [attention] = await watcher.poll()
    expect(attention.preview.endsWith('…')).toBe(true)
    expect(attention.preview.length).toBeLessThanOrEqual(81)
  })

  it('serialises overlapping polls so counts are not compared out of order', async () => {
    const client = clientOf([conversation('group:1', 0)])
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })

    const [first, second] = await Promise.all([watcher.poll(), watcher.poll()])
    expect(first).toEqual([])
    expect(second).toEqual([])
    expect(client.conversations).toHaveBeenCalledTimes(2)
  })
})

describe('ownerActiveAtIn', () => {
  it('ignores companion messages even though they carry isOwner', () => {
    expect(ownerActiveAtIn([message({ isOwner: true, isSelf: true, at: NOW })], NOW, 60_000)).toBeUndefined()
  })

  it('returns the newest owner message inside the window', () => {
    const messages = [
      message({ isOwner: true, isSelf: false, at: NOW - 30_000 }),
      message({ isOwner: true, isSelf: false, at: NOW - 10_000 }),
      message({ at: NOW - 1_000 }),
    ]
    expect(ownerActiveAtIn(messages, NOW, 60_000)).toBe(NOW - 10_000)
  })

  it('ignores timestamps that are not numbers', () => {
    expect(ownerActiveAtIn([{ text: 'x', isSelf: false, isOwner: true }], NOW, 60_000)).toBeUndefined()
  })

  it('says why she is looking, and prefers being named', async () => {
    const recent = [
      message({ seq: 10, sender: '群友', text: '今天好热' }),
      message({ seq: 11, sender: '阿岚', text: '伊喵你在吗' }),
    ]
    const client = clientOf([conversation('group:1', 5)], recent)
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW, botNames: ['伊喵'] })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 7, { text: '伊喵你在吗' })])
    const attentions = await watcher.poll()

    expect(attentions[0]).toMatchObject({ reason: 'mention' })
    expect(attentions[0]!.reasonText).toContain('阿岚')
  })

  it('falls back to plain growth when the bridge sends no sequence numbers', async () => {
    const client = clientOf([conversation('group:1', 5)], [message({ text: '嗯嗯' })])
    const watcher = createQqWatcher({ client, emit: vi.fn(), now: () => NOW })
    await watcher.poll()

    client.conversations.mockResolvedValue([conversation('group:1', 6, { text: '嗯嗯' })])
    const attentions = await watcher.poll()
    expect(attentions[0]).toMatchObject({ reason: 'growth' })
  })

  it('delays a wake over the rate limit instead of dropping it', async () => {
    const client = clientOf([conversation('group:1', 5)], [message({ seq: 10, text: '嗯' })])
    const emit = vi.fn()
    let clock = NOW
    const watcher = createQqWatcher({
      client,
      emit,
      now: () => clock,
      rateLimit: { maxPerMinute: 1, maxPerHour: 5 },
    })

    await watcher.poll()
    client.conversations.mockResolvedValue([conversation('group:1', 6, { text: '嗯' })])
    const first = await watcher.poll()
    expect(first).toHaveLength(1)

    // The message is queued even though the limiter is closed, and the baseline never moves backwards.
    client.conversations.mockResolvedValue([conversation('group:1', 8, { text: '嗯' })])
    expect(await watcher.poll()).toEqual([])
    expect(emit).toHaveBeenCalledTimes(1)
    expect(watcher.snapshot()).toEqual({ 'group:1': 8 })

    clock += 61_000
    client.conversations.mockResolvedValue([conversation('group:1', 8, { text: '嗯' })])
    const delayed = await watcher.poll()
    expect(delayed).toMatchObject([{ key: 'group:1', count: 2 }])
    expect(emit).toHaveBeenCalledTimes(2)
  })

})
