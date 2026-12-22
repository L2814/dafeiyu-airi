import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHeadlessServer } from './server.mjs'
import { createXiaoaiController } from './xiaoai-speaker.mjs'
import { createXiaoaiVoiceLoop, matchVoiceTrigger, sanitizeSpokenReply } from './xiaoai-voice-loop.mjs'

const cleanups = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

describe('xiaoai-voice-loop (ears + mouth)', () => {
  it('filters prefix keywords, strips helper wrappers, handles continuous-mode toggles, and cleans spoken text', () => {
    expect(matchVoiceTrigger('客厅开灯', { mode: 'prefix' })).toEqual({ action: 'ignore', reason: 'no-keyword-match' })
    expect(matchVoiceTrigger('帮我问一下大肥鱼今天心情怎么样', { mode: 'prefix' })).toEqual({
      action: 'reply',
      prompt: '大肥鱼今天心情怎么样',
      matchedBy: 'keyword:大肥鱼',
    })
    expect(matchVoiceTrigger('大肥鱼', { mode: 'prefix' })).toMatchObject({
      action: 'reply',
      matchedBy: 'keyword:大肥鱼',
    })
    expect(matchVoiceTrigger('客厅开灯', { mode: 'prefix' }, { inContinuousMode: true })).toEqual({
      action: 'reply',
      prompt: '客厅开灯',
      matchedBy: 'continuous',
    })
    expect(matchVoiceTrigger('打开大肥鱼模式', { mode: 'prefix' })).toEqual({
      action: 'enter_continuous',
      query: '打开大肥鱼模式',
    })
    expect(matchVoiceTrigger('打开大飞鱼模式', { mode: 'prefix' })).toEqual({
      action: 'enter_continuous',
      query: '打开大肥鱼模式',
    })
    expect(matchVoiceTrigger('大非鱼今天吃啥', { mode: 'prefix' })).toEqual({
      action: 'reply',
      prompt: '大肥鱼今天吃啥',
      matchedBy: 'keyword:大肥鱼',
    })
    expect(matchVoiceTrigger('大肥鱼退下', { mode: 'prefix' })).toEqual({
      action: 'exit_continuous',
      query: '大肥鱼退下',
    })
    expect(sanitizeSpokenReply('**你好呀** `主人` 👋 看 https://example.com ！')).toBe('你好呀 主人 看 ！')
  })

  it('polls XiaoAi conversation history, interrupts native TTS, queries brain, and plays custom TTS back on that speaker', async () => {
    const dir = makeTempDir('airi-xiaoai-voice-')
    const wavBytes = Buffer.from('RIFF_VOICE_TEST_0123456789')
    const minaOps = []
    const seenPrompts = []
    let nowTs = Date.now() + 5000

    const mockVoiceServer = createServer((req, res) => {
      if ((req.url || '').startsWith('/v1/audio/speech')) {
        res.writeHead(200, { 'content-type': 'audio/wav' })
        return res.end(wavBytes)
      }
      res.writeHead(404).end()
    })
    await new Promise(r => mockVoiceServer.listen(0, '127.0.0.1', r))
    const vPort = mockVoiceServer.address().port
    cleanups.push(() => new Promise(r => mockVoiceServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_TTS_URL: `http://127.0.0.1:${vPort}`,
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())

    const fakeEngine = {
      async completeQqReply(_sys, msgs) {
        seenPrompts.push(msgs[msgs.length - 1]?.content)
        return '**大肥鱼**收到啦，今晚月色不错呢！'
      },
    }

    const records = [
      // Historical record from before startup — must be ignored!
      { time: Date.now() - 60_000, query: '大肥鱼昨天的问题', answers: [] },
      // Unrelated smart home command — must NOT interrupt or reply in prefix mode!
      { time: nowTs + 100, query: '打开卧室灯', answers: [] },
      // Real directed query for 大肥鱼 on L05B!
      { time: nowTs + 500, query: '帮我问大肥鱼现在开心吗', answers: [] },
    ]

    const mockFetch = async (url, init) => {
      const sUrl = String(url)
      if (sUrl.startsWith(`http://127.0.0.1:${started.port}`)) return await fetch(url, init)
      if (sUrl.includes('/admin/v2/device_list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: [{ deviceID: 'mina-l05b', miotDID: '2084285962', name: '小爱音箱Play', hardware: 'L05B', presence: 'online' }],
        }), { status: 200 })
      }
      if (sUrl.includes('userprofile.mina.mi.com/device_profile/v2/conversation')) {
        return new Response(JSON.stringify({
          code: 0,
          data: JSON.stringify({ records }),
        }), { status: 200 })
      }
      if (sUrl.includes('/remote/ubus')) {
        const params = new URLSearchParams(String(init?.body || ''))
        minaOps.push({
          deviceId: params.get('deviceId'),
          method: params.get('method'),
          message: JSON.parse(params.get('message') || '{}'),
        })
        return new Response(JSON.stringify({ code: 0, data: { code: 0 } }), { status: 200 })
      }
      throw new Error(`Unexpected fetch URL: ${sUrl}`)
    }

    const ctrl = createXiaoaiController(srv.cfg, { fetchImpl: mockFetch, ttsPort: started.port })
    cleanups.push(() => ctrl.dispose())
    ctrl.setManualToken({ userId: '10086', serviceToken: 'st-secret' })

    const loop = createXiaoaiVoiceLoop(srv.cfg, { xiaoaiController: ctrl, engine: fakeEngine })
    cleanups.push(() => loop.stop())

    const poll1 = await loop.pollOnce()
    expect(poll1.ok).toBe(true)
    expect(poll1.handled).toHaveLength(1)
    expect(poll1.handled[0]).toMatchObject({
      speaker: '小爱音箱Play',
      prompt: '大肥鱼现在开心吗',
      reply: '大肥鱼收到啦，今晚月色不错呢！',
    })
    expect(seenPrompts).toEqual(['大肥鱼现在开心吗'])
    expect(minaOps.some(op => op.method === 'player_play_operation' && op.message.action === 'pause')).toBe(true)
    expect(minaOps.some(op => op.method === 'player_play_music')).toBe(true)

    // Second poll with identical records must not double-trigger
    const poll2 = await loop.pollOnce()
    expect(poll2.handled).toHaveLength(0)

    // Enter continuous mode -> next non-prefixed utterance should also trigger
    records.unshift({ time: nowTs + 1000, query: '打开大肥鱼模式', answers: [] })
    const poll3 = await loop.pollOnce()
    expect(poll3.handled).toHaveLength(1)
    expect(poll3.handled[0].action).toBe('enter_continuous')

    records.unshift({ time: nowTs + 1500, query: '今天累不累呀', answers: [] })
    const poll4 = await loop.pollOnce()
    expect(poll4.handled).toHaveLength(1)
    expect(poll4.handled[0].matchedBy).toBe('continuous')
    expect(seenPrompts[1]).toBe('今天累不累呀')
  })
})
