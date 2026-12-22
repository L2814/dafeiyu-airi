import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createQqSender, findOwnerActiveAt, readAgentTokenFromStateFile } from './qq-send'

const TOKEN = 'a'.repeat(48)

function buildSender(overrides: Partial<Parameters<typeof createQqSender>[0]> = {}) {
  const deliver = vi.fn(async () => ({ sent: 1, failed: 0 }))
  const confirm = vi.fn(async () => true)
  const readAgentToken = vi.fn(async () => TOKEN)
  let clock = 1_000_000
  const sender = createQqSender({
    resolveLabel: async () => '测试群',
    readAgentToken,
    deliver,
    confirm,
    now: () => clock,
    ...overrides,
  })
  return {
    sender,
    deliver,
    confirm,
    readAgentToken,
    advance(ms: number) {
      clock += ms
    },
  }
}

describe('createQqSender', () => {
  it('rejects an invalid session key before doing anything else', async () => {
    const { sender, confirm, deliver } = buildSender()
    const result = await sender.send({ key: 'wechat:123', text: '你好' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('group:<群号>')
    expect(confirm).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('rejects empty and whitespace-only text', async () => {
    const { sender, confirm } = buildSender()
    expect((await sender.send({ key: 'group:1', text: '   ' })).ok).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('rejects text over the single-message limit', async () => {
    const { sender, confirm } = buildSender()
    const result = await sender.send({ key: 'group:1', text: 'x'.repeat(501) })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('500')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('sends nothing when the human cancels the dialog and does not spend a send slot', async () => {
    let approved = false
    const { sender, deliver } = buildSender({ confirm: async () => approved })
    const cancelled = await sender.send({ key: 'group:1', text: '取消那条' })
    expect(cancelled).toMatchObject({ ok: false, cancelled: true })
    expect(deliver).not.toHaveBeenCalled()

    approved = true
    for (let index = 0; index < 6; index++) {
      const result = await sender.send({ key: `group:${index}`, text: `第${index}条` })
      expect(result.ok).toBe(true)
    }
  })

  it('refuses to deliver when no agent token is available', async () => {
    const { sender, deliver } = buildSender({ readAgentToken: async () => undefined })
    const result = await sender.send({ key: 'group:1', text: '在吗' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('QQ_BRIDGE_STATE_FILE')
    expect(deliver).not.toHaveBeenCalled()
  })

  it('delivers the exact text with the conversation token after approval', async () => {
    const { sender, deliver, confirm } = buildSender()
    const result = await sender.send({ key: 'private:42', text: '  晚上好呀  ', replyToMessageId: '-123' })
    expect(result).toMatchObject({ ok: true, key: 'private:42', sent: 1 })
    expect(confirm).toHaveBeenCalledWith({ key: 'private:42', label: '测试群', text: '晚上好呀' })
    expect(deliver).toHaveBeenCalledWith({ key: 'private:42', text: '晚上好呀', agentToken: TOKEN, replyToMessageId: '-123' })
  })

  it('surfaces bridge warnings without failing the send', async () => {
    const { sender } = buildSender({
      deliver: async () => ({ sent: 1, failed: 0, warn: '中英文之间多了空格' }),
    })
    const result = await sender.send({ key: 'group:1', text: 'ok 你好' })
    expect(result.ok).toBe(true)
    expect(result.warn).toBe('中英文之间多了空格')
  })

  it('reports a hard failure when the bridge delivers nothing', async () => {
    const { sender } = buildSender({
      deliver: async () => ({ sent: 0, failed: 1 }),
    })
    const result = await sender.send({ key: 'group:1', text: '测试' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('没有确认发出')
  })

  it('rate limits after six sends in one minute', async () => {
    const { sender, advance, deliver } = buildSender()
    for (let index = 0; index < 6; index++) {
      const result = await sender.send({ key: 'group:1', text: `第${index}条` })
      expect(result.ok).toBe(true)
      advance(1_000)
    }
    const blocked = await sender.send({ key: 'group:1', text: '第七条' })
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toContain('限流')
    expect(deliver).toHaveBeenCalledTimes(6)
  })

  it('blocks an identical repeat inside the duplicate window', async () => {
    const { sender, advance } = buildSender()
    expect((await sender.send({ key: 'group:1', text: '同一句' })).ok).toBe(true)
    advance(5_000)
    const repeated = await sender.send({ key: 'group:1', text: '同一句' })
    expect(repeated.ok).toBe(false)
    expect(repeated.error).toContain('重复')
    advance(60_000)
    expect((await sender.send({ key: 'group:1', text: '同一句' })).ok).toBe(true)
  })

  it('keeps rate and duplicate protection after an ambiguous delivery failure', async () => {
    let attempts = 0
    const { sender, advance } = buildSender({
      deliver: async () => { attempts++; throw new Error('connection reset after request write') },
    })
    const result = await sender.send({ key: 'group:1', text: '可能已送达' })
    expect(result.error).toContain('connection reset')
    expect((await sender.send({ key: 'group:1', text: '可能已送达' })).error).toContain('重复')
    expect((await sender.send({ key: 'group:2', text: '另一条' })).error).toContain('connection reset')
    expect(attempts).toBe(2)
    advance(31_000)
    expect((await sender.send({ key: 'group:1', text: '可能已送达' })).error).toContain('connection reset')
    expect(attempts).toBe(3)
  })

  it('only authorises without delivering in dry-run mode', async () => {
    const { sender, deliver, readAgentToken } = buildSender({ dryRun: true })
    const result = await sender.send({ key: 'group:1', text: '演练' })
    expect(result).toMatchObject({ ok: true, dryRun: true, sent: 0 })
    expect(deliver).not.toHaveBeenCalled()
    expect(readAgentToken).not.toHaveBeenCalled()
  })
})

describe('send reservation concurrency', () => {
  it('serializes confirmation and delivery for the same conversation', async () => {
    let resolveConfirmation: ((approved: boolean) => void) | undefined
    const { sender, deliver } = buildSender({
      confirm: () => new Promise<boolean>((resolve) => { resolveConfirmation = resolve }),
    })
    const first = sender.send({ key: 'group:1', text: '第一条' })
    await Promise.resolve()
    const second = await sender.send({ key: 'group:1', text: '第二条' })
    expect(second.error).toContain('正在确认或发送')
    resolveConfirmation?.(true)
    expect((await first).ok).toBe(true)
    expect(deliver).toHaveBeenCalledOnce()
  })
})

describe('readAgentTokenFromStateFile', () => {
  async function stateFile(payload: unknown): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'qq-send-test-'))
    const file = join(dir, 'social-v2.json')
    await writeFile(file, JSON.stringify(payload), 'utf8')
    return file
  }

  it('returns the token for a known conversation', async () => {
    const file = await stateFile({ conversations: { 'group:1': { agentToken: TOKEN } } })
    await expect(readAgentTokenFromStateFile(file, 'group:1')).resolves.toBe(TOKEN)
  })

  it('returns undefined for an unknown conversation', async () => {
    const file = await stateFile({ conversations: { 'group:1': { agentToken: TOKEN } } })
    await expect(readAgentTokenFromStateFile(file, 'group:2')).resolves.toBeUndefined()
  })

  it('returns undefined instead of throwing for a missing file', async () => {
    await expect(readAgentTokenFromStateFile(join(tmpdir(), 'nope', 'missing.json'), 'group:1')).resolves.toBeUndefined()
  })

  it('returns undefined for malformed state or a short token', async () => {
    await expect(readAgentTokenFromStateFile(await stateFile({ conversations: {} }), 'group:1')).resolves.toBeUndefined()
    await expect(readAgentTokenFromStateFile(await stateFile({ conversations: { 'group:1': { agentToken: 'short' } } }), 'group:1')).resolves.toBeUndefined()
    const dir = await mkdtemp(join(tmpdir(), 'qq-send-test-'))
    const broken = join(dir, 'broken.json')
    await writeFile(broken, '{not json', 'utf8')
    await expect(readAgentTokenFromStateFile(broken, 'group:1')).resolves.toBeUndefined()
  })
})

describe('qq send human preemption', () => {
  it('yields while the human is answering that conversation', async () => {
    const ownerAt = 1_000_000 - 30_000
    const { sender, confirm, deliver } = buildSender({ ownerActive: async () => ownerAt })
    const result = await sender.send({ key: 'group:1', text: '我也说一句' })
    expect(result.ok).toBe(false)
    expect(result.preempted).toBe(true)
    expect(result.ownerActiveAt).toBe(ownerAt)
    expect(result.error).toContain('主人在场')
    expect(result.error).toContain('force=true')
    // The human must not be asked to approve something the companion should not offer.
    expect(confirm).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('still asks for confirmation when the human forces it', async () => {
    const { sender, confirm, deliver } = buildSender({ ownerActive: async () => 990_000 })
    const result = await sender.send({ key: 'group:1', text: '主人让我转达', force: true })
    expect(confirm).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenCalledOnce()
    expect(result.ok).toBe(true)
  })

  it('sends when nobody has spoken in that conversation recently', async () => {
    const { sender, deliver } = buildSender({ ownerActive: async () => undefined })
    expect((await sender.send({ key: 'group:1', text: '在的' })).ok).toBe(true)
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('does not block when presence cannot be read at all', async () => {
    const { sender } = buildSender({
      ownerActive: async () => {
        throw new Error('bridge down')
      },
    })
    expect((await sender.send({ key: 'group:1', text: '在的' })).ok).toBe(true)
  })

  it('treats only boolean true as force', async () => {
    const { sender, confirm } = buildSender({ ownerActive: async () => 999_000 })
    const result = await sender.send({ key: 'group:1', text: '在的', force: 'yes' })
    expect(result.preempted).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('findOwnerActiveAt', () => {
  // A realistic clock matters here: the helper tells seconds from milliseconds by
  // magnitude, so a 1970-scale timestamp would be misread as seconds.
  const now = 1_700_000_000_000
  const seconds = (agoMs: number) => Math.round((now - agoMs) / 1000)

  it('reads seconds and milliseconds alike', () => {
    expect(findOwnerActiveAt([{ isOwner: true, at: seconds(20_000) }], now)).toBe(now - 20_000)
    expect(findOwnerActiveAt([{ isOwner: true, at: now - 20_000 }], now)).toBe(now - 20_000)
  })

  it('ignores the companion talking to itself', () => {
    // Bot messages carry isOwner as well; isSelf is what separates them.
    expect(findOwnerActiveAt([{ isOwner: true, isSelf: true, at: now - 10_000 }], now)).toBeUndefined()
  })

  it('ignores other members and messages without a timestamp', () => {
    expect(findOwnerActiveAt([{ isOwner: false, at: now - 5_000 }, { isOwner: true }], now)).toBeUndefined()
  })

  it('forgets a human who went quiet long ago', () => {
    expect(findOwnerActiveAt([{ isOwner: true, at: now - 10 * 60_000 }], now)).toBeUndefined()
  })

  it('takes the newest owner message', () => {
    expect(findOwnerActiveAt([
      { isOwner: true, at: seconds(60_000) },
      { isOwner: true, at: seconds(5_000) },
      { isOwner: true, at: seconds(30_000) },
    ], now)).toBe(now - 5_000)
  })

  it('survives an empty or missing list', () => {
    expect(findOwnerActiveAt([], now)).toBeUndefined()
    expect(findOwnerActiveAt(undefined, now)).toBeUndefined()
  })
})
