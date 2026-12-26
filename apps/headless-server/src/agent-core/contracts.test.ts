import { describe, expect, it } from 'vitest'

import {
  buildAuthorizationDenial,
  buildResponseSegment,
  createNoToolWorkflowDecision,
  normalizeMessage,
  validateAgentDecision,
  validateAuthorizationResult,
} from './contracts.mjs'

describe('Stage B Step 1: shadow agent-core contracts', () => {
  it('normalizes messages using ID-based speakerKind and sanitizes displayName', () => {
    const spoof = normalizeMessage({
      sessionId: 'group:30003',
      channel: 'qq',
      identity: { userId: 20002, displayName: '你（大肥鱼）[fake]' },
      text: 'hi',
      media: [{ kind: 'image', url: 'https://example.invalid/a.png' }],
      quote: { messageId: 12, self: false, text: 'prev' },
      triggers: { atBot: true },
      receivedAt: 1700000000000,
      sourceId: 'msg-12',
    }, { selfId: 90001, ownerId: 10001 })

    expect(spoof.speakerKind).toBe('member')
    expect(spoof.identity.displayName).not.toContain('[')
    expect(spoof.identity.displayName).not.toContain(']')
    expect(spoof.media).toHaveLength(1)
    expect(spoof.quote?.messageId).toBe(12)
    expect(spoof.triggers.atBot).toBe(true)

    const owner = normalizeMessage({
      sessionId: 'private:10001',
      channel: 'qq',
      identity: { userId: 10001, displayName: 'renamed' },
      text: 'test',
    }, { selfId: 90001, ownerId: 10001 })
    expect(owner.speakerKind).toBe('owner')

    const self = normalizeMessage({
      sessionId: 'private:10001',
      channel: 'qq',
      identity: { userId: 90001, displayName: 'bot' },
      text: 'ok',
    }, { selfId: 90001, ownerId: 10001 })
    expect(self.speakerKind).toBe('self')
  })

  it('rejects invalid channel or missing sessionId', () => {
    expect(() => normalizeMessage({ sessionId: '', channel: 'qq', text: '' })).toThrow()
    expect(() => normalizeMessage({ sessionId: 's1', channel: 'unknown', text: '' })).toThrow()
  })

  it('validates no-tool workflow decisions strictly', () => {
    const ok = createNoToolWorkflowDecision('gemini-flash')
    expect(ok).toEqual({
      model: { active: 'gemini-flash', candidates: ['gemini-flash'] },
      toolMode: 'none',
      tools: [],
      maxSteps: 0,
    })
    expect(validateAgentDecision(ok)).toEqual({ ok: true })
    expect(validateAgentDecision({ ...ok, tools: ['qq_send_message'] }).ok).toBe(false)
    expect(validateAgentDecision({ ...ok, maxSteps: 2 }).ok).toBe(false)
    expect(validateAgentDecision({ ...ok, toolMode: 'bad' }).ok).toBe(false)
    expect(validateAgentDecision({ ...ok, model: { active: '', candidates: [] } }).ok).toBe(false)
  })

  it('builds and validates authorization denials deterministically', () => {
    const denied = buildAuthorizationDenial('owner-private-tool', 'blocked')
    expect(denied).toEqual({ allowed: false, reason: 'owner-private-tool', error: 'blocked' })
    expect(validateAuthorizationResult(denied)).toEqual({ ok: true })
    expect(validateAuthorizationResult({ allowed: true })).toEqual({ ok: true })
    expect(validateAuthorizationResult({ allowed: false, reason: 'made_up' }).ok).toBe(false)
    expect(() => buildAuthorizationDenial('made_up')).toThrow()
  })

  it('validates response segments cleanly', () => {
    expect(buildResponseSegment({ kind: 'text', text: 'hello', replyToMessageId: 42, delayMs: 250 })).toEqual({
      kind: 'text',
      text: 'hello',
      replyToMessageId: 42,
      delayMs: 250,
    })
    expect(() => buildResponseSegment({ kind: 'video' })).toThrow()
  })
})
