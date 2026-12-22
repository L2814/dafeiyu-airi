import { createServer } from 'node:http'

import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createQqBridgeClient, isMediaRef, isValidSessionKey, normalizeAvatarRefs, onebotVoiceMedia, projectConversation, projectMessage, resolveClientConfig, validateBridgeBase } from './qq-bridge'
import { MAX_AVATAR_BATCH_SIZE } from './qq-avatar'

describe('qq bridge base URL guard', () => {
  it('normalizes a loopback origin', () => {
    expect(validateBridgeBase('http://127.0.0.1:3100')).toBe('http://127.0.0.1:3100')
    expect(validateBridgeBase(' http://localhost:3100/ ')).toBe('http://localhost:3100')
  })

  it('rejects anything that is not a bare loopback HTTP origin', () => {
    expect(() => validateBridgeBase('https://127.0.0.1:3100')).toThrow('loopback HTTP')
    expect(() => validateBridgeBase('http://example.com:3100')).toThrow('loopback HTTP')
    expect(() => validateBridgeBase('http://10.0.0.5:3100')).toThrow('loopback HTTP')
    expect(() => validateBridgeBase('http://user:pass@127.0.0.1:3100')).toThrow('must not contain credentials')
    expect(() => validateBridgeBase('http://127.0.0.1:3100/api')).toThrow('must not contain credentials')
    expect(() => validateBridgeBase('http://127.0.0.1:3100/?token=abc')).toThrow('must not contain credentials')
    expect(() => validateBridgeBase('not-a-url')).toThrow('Invalid QQ_BRIDGE_URL')
  })
})

describe('client configuration', () => {
  it('requires a console token in the environment', () => {
    expect(() => resolveClientConfig({ QQ_BRIDGE_URL: 'http://127.0.0.1:3100' })).toThrow('QDB_CONSOLE_TOKEN')
    expect(resolveClientConfig({ QQ_BRIDGE_URL: 'http://127.0.0.1:3100', QDB_CONSOLE_TOKEN: ' abc ' }))
      .toEqual({ base: 'http://127.0.0.1:3100', token: 'abc' })
  })

  it('falls back to the documented local default', () => {
    expect(resolveClientConfig({ QDB_CONSOLE_TOKEN: 'abc' }).base).toBe('http://127.0.0.1:3100')
  })
})

describe('QQ media references', () => {
  it('accepts OneBot record filenames and local audio paths but rejects path traversal and schemes', () => {
    expect(onebotVoiceMedia({ file: 'opaque_record_token' })).toEqual({ kind: 'voice', file: 'opaque_record_token' })
    expect(onebotVoiceMedia({ file: 'C:\\tmp\\airi-qq-onebot\\audio\\record.mp3' })).toEqual({ kind: 'voice', file: 'C:\\tmp\\airi-qq-onebot\\audio\\record.mp3' })
    expect(onebotVoiceMedia({ file: '..\\secret.silk' })).toBeUndefined()
    expect(isMediaRef('voice.silk')).toBe(true)
    expect(isMediaRef('record_20261128')).toBe(true)
    expect(isMediaRef('C:\\tmp\\airi-qq-onebot\\audio\\record.mp3')).toBe(true)
    expect(isMediaRef('..\\secret.silk')).toBe(false)
    expect(isMediaRef('file:///C:/secret.mp3')).toBe(false)
  })
})

describe('qq session keys', () => {
  it('accepts only group:/private: numeric keys', () => {
    expect(isValidSessionKey('group:123456')).toBe(true)
    expect(isValidSessionKey('private:42')).toBe(true)
    expect(isValidSessionKey('group:12/../x')).toBe(false)
    expect(isValidSessionKey('group:')).toBe(false)
    expect(isValidSessionKey('friend:42')).toBe(false)
    expect(isValidSessionKey(undefined)).toBe(false)
  })
})

describe('avatar reference projection', () => {
  it('accepts at most one batch of distinct numeric QQ ids and fixed ref kinds', () => {
    expect(normalizeAvatarRefs({ refs: [
      { kind: 'group', id: '123' },
      { kind: 'group', id: '123' },
      { kind: 'user', id: '456' },
      { kind: 'user', id: '1/evil' },
      { kind: 'remote', id: '789' },
      null,
    ] })).toEqual(new Map([
      ['group:123', { kind: 'group', id: '123' }],
      ['user:456', { kind: 'user', id: '456' }],
    ]))
    const refs = Array.from({ length: MAX_AVATAR_BATCH_SIZE + 4 }, (_, index) => ({ kind: 'user', id: String(index + 1) }))
    expect(normalizeAvatarRefs({ refs }).size).toBe(MAX_AVATAR_BATCH_SIZE)
    expect(normalizeAvatarRefs(null).size).toBe(0)
  })
})

describe('bridge payload projection', () => {
  it('drops console internals from a conversation summary', () => {
    const projected = projectConversation({
      key: 'group:123',
      label: '测试群',
      unreadCount: 3,
      recentCount: 40,
      wakeConfig: { mode: 'active', keywords: ['秘密'] },
      lastMessage: { sender: '小王', text: '晚上打本吗', at: 1_700_000_000_000 },
    })
    expect(projected).toEqual({
      key: 'group:123',
      label: '测试群',
      unreadCount: 3,
      lastMessage: { sender: '小王', text: '晚上打本吗', at: 1_700_000_000_000 },
    })
  })

  it('rejects conversations without a usable key', () => {
    expect(projectConversation({ key: 'nonsense' })).toBeNull()
    expect(projectConversation(null)).toBeNull()
  })

  it('keeps numeric sender IDs for avatars but drops malformed IDs', () => {
    expect(projectMessage({ sender: '小王', userId: '123456', text: '你好' }))
      .toMatchObject({ sender: '小王', userId: '123456', text: '你好' })
    expect(projectMessage({ sender: '小王', user_id: '123456', text: '你好' })?.userId).toBe('123456')
    expect(projectMessage({ sender: '小王', userId: '123/evil', text: '你好' })?.userId).toBeUndefined()
  })

  it('falls back to the raw text and keeps self and owner apart', () => {
    // The bridge stores its own outgoing messages as owner+self and the human's
    // messages as owner only, so the two flags must not collapse into one.
    expect(projectMessage({ seq: 7, sender: '我', plain: '[图片]', isOwner: true }))
      .toEqual({ seq: 7, sender: '我', isSelf: false, isOwner: true, text: '[图片]' })
    expect(projectMessage({ seq: 8, sender: '我', text: '收到', isOwner: true, isSelf: true }))
      .toEqual({ seq: 8, sender: '我', isSelf: true, text: '收到' })
    expect(projectMessage({ text: '   ' })).toBeNull()
  })

  it('caps very long message text', () => {
    const projected = projectMessage({ text: 'x'.repeat(5000) })
    expect(projected?.text.length).toBe(2001)
    expect(projected?.text.endsWith('…')).toBe(true)
  })
})

describe('client against a stub bridge', () => {
  const TOKEN = 'test-console-token'
  const seen: Array<{ url: string, token: string | undefined }> = []
  let base = ''
  let server: ReturnType<typeof createServer>

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ url: req.url || '', token: req.headers['x-console-token'] as string | undefined })
      if (req.headers['x-console-token'] !== TOKEN) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: '未授权：请提供控制台访问令牌' }))
        return
      }
      if (req.url?.startsWith('/api/socialV2/states')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          conversations: [
            { key: 'group:111', label: '群一', unreadCount: 2, wakeConfig: { mode: 'active' }, lastMessage: { sender: '甲', text: '在吗', at: 1 } },
            { key: 'broken-key', label: '坏数据' },
            { key: 'private:222', label: '私聊二', unreadCount: 0 },
          ],
        }))
        return
      }
      if (req.url?.startsWith('/api/socialV2/recent')) {
        const url = new URL(req.url, 'http://127.0.0.1')
        const limit = Number(url.searchParams.get('limit'))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          key: url.searchParams.get('key'),
          messages: Array.from({ length: 60 }, (_, index) => ({ seq: index, sender: '甲', text: `m${index}` }))
            .slice(-limit),
        }))
        return
      }
      res.writeHead(404)
      res.end('{}')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('sends the console token and projects only whitelisted conversation fields', async () => {
    const client = createQqBridgeClient({ base, token: TOKEN })
    const conversations = await client.conversations()
    expect(conversations).toHaveLength(2)
    expect(conversations[0]).toEqual({
      key: 'group:111',
      label: '群一',
      unreadCount: 2,
      lastMessage: { sender: '甲', text: '在吗', at: 1 },
    })
    expect(conversations[0]).not.toHaveProperty('wakeConfig')
    expect(seen.at(-1)?.token).toBe(TOKEN)
  })

  it('clamps the recent-message limit and strips extra fields', async () => {
    const client = createQqBridgeClient({ base, token: TOKEN })
    const recent = await client.recent('group:111', 500)
    expect(recent.messages).toHaveLength(50)
    expect(recent.messages.at(-1)).toEqual({ seq: 59, sender: '甲', isSelf: false, text: 'm59' })
    expect(seen.at(-1)?.url).toContain('limit=50')
  })

  it('never issues a write request and refuses bad keys before fetching', async () => {
    const client = createQqBridgeClient({ base, token: TOKEN })
    const before = seen.length
    await expect(client.recent('group:1/../admin', 10)).rejects.toThrow('Invalid QQ session key')
    expect(seen.length).toBe(before)
    expect(seen.every(entry => entry.url.startsWith('/api/socialV2/'))).toBe(true)
  })

  it('surfaces an unauthorized bridge without leaking message content', async () => {
    const client = createQqBridgeClient({ base, token: 'wrong-token' })
    await expect(client.conversations()).rejects.toThrow('HTTP 401: 未授权')
  })
})

describe('events and voice survive the projection', () => {
  it('keeps a voice-only message and its playable file reference', () => {
    const message = projectMessage({
      seq: 7,
      media: [{ kind: 'voice', file: 'voice-note.silk' }],
    })
    expect(message).toMatchObject({
      text: '[语音]',
      media: [{ kind: 'voice', file: 'voice-note.silk' }],
    })
  })

  it('keeps a poke as an event with its target still attached to it', () => {
    const message = projectMessage({
      seq: 4966,
      sender: '仿身泪滴',
      text: '[拍一拍] 仿身泪滴 拍了拍 1612935900',
      kind: 'poke',
      poke: { targetId: '1612935900', targetIsSelf: true, groupId: '200000002' },
    })
    expect(message).not.toBeNull()
    expect(message?.kind).toBe('poke')
    expect(message?.poke).toEqual({ targetId: '1612935900', atSelf: true })
  })

  it('rejects a poke target that is not a number', () => {
    const message = projectMessage({ text: '[拍一拍] x', kind: 'poke', poke: { targetId: 'not-a-number' } })
    expect(message).not.toBeNull()
    expect(message?.kind).toBe('poke')
    expect(message?.poke).toEqual({})
  })

  it('marks system notices without inventing a poke', () => {
    const message = projectMessage({ text: '[系统消息] 某人 加入了群聊', kind: 'system' })
    expect(message).not.toBeNull()
    expect(message?.kind).toBe('system')
    expect(message?.poke).toBeUndefined()
  })

})
