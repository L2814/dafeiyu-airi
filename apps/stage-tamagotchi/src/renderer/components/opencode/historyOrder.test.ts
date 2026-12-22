import { describe, expect, it } from 'vitest'

import { mapBrainMessagesToEntries, normalizeStateMessagesChronological } from './historyOrder'

describe('normalizeStateMessagesChronological', () => {
  it('reverses newest-first /state messages from OpenCode so latest messages render at the bottom', () => {
    const raw = [
      { id: 'msg_22bab5818001', role: 'assistant' as const, text: '最新一条回复' },
      { id: 'msg_22bab3fb6001', role: 'user' as const, text: '最新问题' },
      { id: 'msg_22ba81314001', role: 'user' as const, text: '最早问题' },
    ]

    const entries = mapBrainMessagesToEntries(raw, '大肥鱼小姐')
    expect(entries.map(e => e.text)).toEqual(['最早问题', '最新问题', '最新一条回复'])
    expect(entries[entries.length - 1]?.sender).toBe('大肥鱼小姐')
  })

  it('preserves already-chronological messages without reversing twice', () => {
    const ordered = [
      { id: 'msg_22ba81314001', role: 'user' as const, text: '最早问题' },
      { id: 'msg_22bab5818001', role: 'assistant' as const, text: '最新回复' },
    ]

    expect(normalizeStateMessagesChronological(ordered).map(m => m.text)).toEqual([
      '最早问题',
      '最新回复',
    ])
  })
})
