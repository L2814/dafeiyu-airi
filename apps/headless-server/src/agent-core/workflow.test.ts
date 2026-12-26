import { describe, expect, it, vi } from 'vitest'

import { runNoToolAgentTurn } from './workflow.mjs'

describe('Stage B Step 5: shared no-tool agent workflow', () => {
  it('runs exactly one completion with toolMode=none and emits one text segment', async () => {
    const complete = vi.fn(async () => 'RAW')
    const transformOutput = vi.fn((raw: string, ctx: any) => `${ctx.message.identity.displayName}:${raw}`)

    const res = await runNoToolAgentTurn({
      message: {
        sessionId: 'group:7001',
        channel: 'qq',
        identity: { userId: 20002, displayName: '你<测试>' },
        text: 'hello',
        triggers: { atBot: true },
      },
      ids: { selfId: 90001, ownerId: 10001 },
      isOwnerPrivate: false,
      activeModel: 'headless-qq',
      complete,
      transformOutput,
    })

    expect(complete).toHaveBeenCalledTimes(1)
    expect(transformOutput).toHaveBeenCalledTimes(1)
    expect(res.message.speakerKind).toBe('member')
    expect(res.turnRole).toBe('member')
    expect(res.decision).toEqual({
      model: { active: 'headless-qq', candidates: ['headless-qq'] },
      toolMode: 'none',
      tools: [],
      maxSteps: 0,
    })
    expect(res.toolResults).toEqual([])
    expect(res.response.segments).toEqual([{ kind: 'text', text: '你测试:RAW' }])
    expect(res.response.finished).toBe(true)
  })

  it('produces zero segments for SILENT, 沉默, or empty output before and after transform', async () => {
    for (const reply of ['', '   ', 'SILENT', '沉默']) {
      const transformOutput = vi.fn(() => 'should-not-run')
      const res = await runNoToolAgentTurn({
        message: { sessionId: 'private:10001', channel: 'qq', identity: { userId: 10001 }, text: 'hi' },
        ids: { selfId: 90001, ownerId: 10001 },
        isOwnerPrivate: true,
        complete: async () => reply,
        transformOutput,
      })
      expect(res.turnRole).toBe('owner')
      expect(res.response.segments).toEqual([])
      expect(transformOutput).not.toHaveBeenCalled()
    }

    const afterTransform = await runNoToolAgentTurn({
      message: { sessionId: 'group:7001', channel: 'qq', identity: { userId: 20002 }, text: 'hi' },
      ids: { selfId: 90001, ownerId: 10001 },
      complete: async () => 'draft',
      transformOutput: () => 'SILENT',
    })
    expect(afterTransform.response.segments).toEqual([])
  })
})
