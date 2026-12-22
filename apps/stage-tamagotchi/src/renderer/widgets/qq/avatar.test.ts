import { describe, expect, it } from 'vitest'

import type { QqBridgeConversation, QqBridgeMessage } from '../../../shared/eventa/qq-bridge'

import { avatarKey, collectAvatarRefs, conversationAvatarRef, isSafeAvatarDataUrl } from './avatar'

describe('QQ avatar view helpers', () => {
  it('maps session keys and rejects malformed IDs', () => {
    expect(conversationAvatarRef('group:123')).toEqual({ kind: 'group', id: '123' })
    expect(conversationAvatarRef('private:456')).toEqual({ kind: 'user', id: '456' })
    expect(conversationAvatarRef('group:12/evil')).toBeUndefined()
    expect(avatarKey('user', '456')).toBe('user:456')
  })

  it('deduplicates visible conversation and participant IDs and caps refs', () => {
    const rows = [
      { userId: '123', text: 'a', isSelf: false },
      { userId: '456', text: 'b', isSelf: false },
      { userId: 'bad/id', text: 'c', isSelf: false },
    ] as QqBridgeMessage[]
    const conversations = [
      { key: 'group:123', label: 'one', unreadCount: 0 },
      { key: 'private:789', label: 'two', unreadCount: 0 },
      { key: 'group:bad/id', label: 'bad', unreadCount: 0 },
    ] as QqBridgeConversation[]

    expect([...collectAvatarRefs('group:123', rows, conversations)]).toEqual([
      ['group:123', { kind: 'group', id: '123' }],
      ['user:123', { kind: 'user', id: '123' }],
      ['user:456', { kind: 'user', id: '456' }],
      ['user:789', { kind: 'user', id: '789' }],
    ])
    expect(collectAvatarRefs('group:1', [], conversations, 2).size).toBe(2)
  })

  it('accepts only small base64 image data URLs', () => {
    expect(isSafeAvatarDataUrl('data:image/jpeg;base64,YWJj')).toBe(true)
    expect(isSafeAvatarDataUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false)
    expect(isSafeAvatarDataUrl('data:image/jpeg;base64,not base64')).toBe(false)
    expect(isSafeAvatarDataUrl(`data:image/jpeg;base64,${'A'.repeat(360_000)}`)).toBe(false)
  })
})
