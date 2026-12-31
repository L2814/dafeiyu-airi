import type { GroupTurn } from './qq-group-turn'
import { describe, expect, it } from 'vitest'
import { GroupSocial, sensitiveContext, socialBubbles } from './qq-social'

const turn: GroupTurn = { mode: 'direct', started: 1_000_000, target: { text: '我又上线打游戏了', userId: 7, ts: 999_999 } }

describe('group social cues', () => {
  it('splits deliberate short beats and leaves technical formatting intact', () => {
    expect(socialBubbles('最后一把\n是按赛季算的吧', turn)).toEqual(['最后一把', '是按赛季算的吧'])
    for (const text of ['一\n二\n三', '1. a\n2. b', '看这个\nhttps://example.com', '好\n好', 'a\n\nb'])
      expect(socialBubbles(text, turn)).toEqual([text])
    expect(socialBubbles('a\nb')).toEqual(['a\nb'])
  })

  it('limits callbacks to the same group, person, time and subject', () => {
    const group = new GroupSocial()
    group.observe(7, '我戒游戏了', 100)
    expect(group.hint(turn)).toContain('收手')
    expect(new GroupSocial().hint(turn)).toBe('')
    expect(group.hint({ ...turn, target: { ...turn.target, userId: 8 } })).toBe('')
    expect(group.hint({ ...turn, target: { ...turn.target, text: '我在改模' } })).toBe('')
    expect(group.hint({ ...turn, target: { ...turn.target, ts: 101 } })).toBe('')
    expect(group.hint({ ...turn, started: 900_000_000 })).toBe('')
  })

  it('ignores quoted and third-party commitments', () => {
    const group = new GroupSocial()
    group.observe(7, '[引用] 我戒游戏了', 100)
    group.observe(7, '他说要戒游戏', 101)
    expect(group.hint(turn)).toBe('')
  })

  it('carries the acknowledged reaction briefly and only to the right speaker', () => {
    const group = new GroupSocial()
    expect(group.hint(turn)).toBe('')
    expect(group.delivered(turn, '抱胸不屑', turn.started)).toBe('smirk')
    expect(group.hint(turn)).toContain('得意')
    expect(group.hint({ ...turn, target: { ...turn.target, userId: 8 } })).toBe('')
    expect(group.hint({ ...turn, started: turn.started + 180_000 })).toBe('')
    expect(group.delivered(turn, '心虚', turn.started)).toBe('wink')
    expect(group.delivered(turn, '开心', turn.started)).toBe('happy')
    expect(group.delivered(turn, '震惊', turn.started)).toBe('surprise')
  })

  it('takes nearby distress into account even when the newest line is casual', () => {
    const sensitive = sensitiveContext([{ text: '家人在住院' }, { text: '睡不着' }])
    expect(sensitive).toBe(true)
    const group = new GroupSocial()
    expect(group.delivered({ ...turn, sensitiveContext: sensitive }, '得意', turn.started)).toBeUndefined()
  })

  it('drops the joke during distress', () => {
    const group = new GroupSocial()
    group.delivered(turn, '得意', turn.started)
    const grief = { ...turn, target: { ...turn.target, text: '我家人住院了' } }
    expect(group.hint(grief)).toContain('认真')
    expect(socialBubbles('a\nb', grief)).toEqual(['a\nb'])
    expect(group.delivered(grief, '得意', turn.started)).toBeUndefined()
    expect(group.hint(turn)).toBe('')
  })
})
