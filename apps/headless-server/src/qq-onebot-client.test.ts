import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessConfig } from './config.mjs'
import { createHeadlessQqClient } from './qq-onebot-client.mjs'
import { appendQqHistory, saveQqConfig } from './memory-store.mjs'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('headless QQ model nickname projection', () => {
  it('cleans model-visible nicknames while preserving raw history and one-message behavior', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'airi-qq-core-consumer-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const sent: Array<{ path: string, body: Record<string, unknown> }> = []
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      sent.push({ path: req.url || '', body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: sent.length } }))
      sendSignal?.resolve(sent.length)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))

    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_PORT: '0', AIRI_NO_DESKTOP_AUTODETECT: '1' })
    const baseUrl = `http://127.0.0.1:${server.address()?.port}`
    saveQqConfig(cfg, { httpUrl: baseUrl, token: 'local-test-token', selfId: 999, whitelistGroups: [7001] })
    writeFileSync(cfg.regexRulesFile, JSON.stringify([{
      id: 'test-user-name-substitution',
      name: 'Test user-name substitution',
      enabled: true,
      scope: 'persona',
      placement: ['output'],
      channels: ['qq'],
      pattern: '^MARK$',
      replacement: '{{user}}',
    }]), 'utf8')

    appendQqHistory(cfg, {
      convo: 'group:7001', type: 'group', id: 7001, userId: 444,
      nick: '舊<員>\n 朋友', text: 'old context', isSelf: false, kind: 'chat', source: 'onebot',
    })

    const calls: Array<{ systemPrompt: string, messages: Array<{ role: string, content: string }> }> = []
    let completionSignal = deferred<number>()
    let sendSignal: ReturnType<typeof deferred<number>> | undefined
    const engine = {
      async completeQqReply(systemPrompt: string, messages: Array<{ role: string, content: string }>) {
        const index = calls.push({ systemPrompt, messages })
        completionSignal.resolve(index)
        return index === 5 ? 'SILENT' : 'MARK'
      },
    }
    const client = createHeadlessQqClient(cfg, engine, {})
    const input = (userId: number, nickname: string, text: string) => ({
      post_type: 'message',
      message_type: 'group',
      group_id: 7001,
      user_id: userId,
      self_id: 999,
      message_id: 100 + calls.length,
      sender: { nickname },
      message: [{ type: 'at', data: { qq: '999' } }, { type: 'text', data: { text } }],
    })

    const invoke = async (event: ReturnType<typeof input>, expectSend: boolean) => {
      completionSignal = deferred<number>()
      sendSignal = expectSend ? deferred<number>() : undefined
      const handled = await client.handleEvent(event)
      expect(handled.handled).toBe(true)
      const callIndex = await completionSignal.promise
      if (expectSend) await sendSignal?.promise
      return calls[callIndex - 1]
    }

    const ordinary = await invoke(input(111, '小林🌸', 'hello ordinary'), true)
    expect(ordinary.systemPrompt).toContain('小林🌸')
    expect(ordinary.messages.some(message => message.content.includes('小林🌸: @999hello ordinary'))).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.path).toBe('/send_group_msg')
    expect(sent[0]?.body.message).toBe('小林🌸')

    const rawNick = '汪"<script>\n  fish & co'
    const malicious = await invoke(input(222, rawNick, 'hello sanitized'), true)
    const cleanNick = '汪script fish co'
    expect(malicious.systemPrompt).toContain(cleanNick)
    expect(malicious.systemPrompt).not.toContain(rawNick)
    expect(malicious.messages.some(message => message.content.includes(`${cleanNick}: @999hello sanitized`))).toBe(true)
    expect(malicious.messages.some(message => message.content.includes(rawNick))).toBe(false)
    expect(malicious.messages.some(message => message.content.includes('舊員 朋友: old context'))).toBe(true)
    expect(sent).toHaveLength(2)
    expect(sent[1]?.body.message).toBe(cleanNick)

    const emptyNick = await invoke(input(333, '<>\n\t', 'hello fallback'), true)
    expect(emptyNick.systemPrompt).toContain('333')
    expect(emptyNick.messages.some(message => message.content.includes('333: @999hello fallback'))).toBe(true)
    expect(sent).toHaveLength(3)
    expect(sent[2]?.body.message).toBe('333')

    const invalidIdNick = await invoke(input(0, '<>\n\t', 'hello no-id'), true)
    expect(invalidIdNick.systemPrompt).toContain('「用户」')
    expect(invalidIdNick.messages.some(message => message.content.includes('用户: @999hello no-id'))).toBe(true)
    expect(sent).toHaveLength(4)
    expect(sent[3]?.body.message).toBe('用户')

    const silent = await invoke(input(444, '静音测试', 'please stay silent'), false)
    expect(silent.systemPrompt).toContain('静音测试')
    expect(sent).toHaveLength(4)
    expect(calls).toHaveLength(5)
    expect(sent.filter(item => item.body.message === 'SILENT')).toHaveLength(0)

    const history = readFileSync(cfg.qqHistoryFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { userId?: number, nick?: string, isSelf?: boolean, source?: string })
    expect(history.find(item => item.userId === 222)?.nick).toBe(rawNick)
    expect(history.filter(item => item.source === 'onebot' && !item.isSelf)).toHaveLength(6)
    expect(sent).toHaveLength(4)
  })
})
