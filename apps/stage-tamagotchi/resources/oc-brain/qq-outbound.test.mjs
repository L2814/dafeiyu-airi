import assert from 'node:assert/strict'
import test from 'node:test'
import { parseExplicitVoice, sendQqMessage } from './qq-outbound.mjs'

function okJson(data) {
  return new Response(JSON.stringify({ status: 'ok', data }), { status: 200, headers: { 'content-type': 'application/json' } })
}

test('only a leading explicit voice tag changes the transport kind', () => {
  assert.deepEqual(parseExplicitVoice('[语音] 你好呀'), { kind: 'voice', text: '你好呀' })
  assert.deepEqual(parseExplicitVoice('[语音]直接说'), { kind: 'voice', text: '直接说' })
  assert.deepEqual(parseExplicitVoice('这句里有[语音]标记'), { kind: 'text', text: '这句里有[语音]标记' })
  assert.deepEqual(parseExplicitVoice('[语音]'), { kind: 'invalid', text: '' })
})

test('plain text remains a OneBot text message without calling TTS', async () => {
  const calls = []
  const out = await sendQqMessage({
    convo: { kind: 'private', id: 123456 },
    text: '普通文字',
    cfg: { httpUrl: 'http://onebot.test', token: 'test-token' },
    ttsUrl: 'http://tts.test',
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return okJson({ message_id: 42 })
    },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://onebot.test/send_private_msg')
  assert.deepEqual(JSON.parse(calls[0].init.body), { user_id: 123456, message: '普通文字' })
  assert.equal(out.kind, 'text')
  assert.equal(out.messageId, 42)
})

test('explicit voice tag synthesizes then sends an actual record segment', async () => {
  const calls = []
  const audio = Buffer.from('RIFF-test-audio')
  const out = await sendQqMessage({
    convo: { kind: 'group', id: 987654 },
    text: '[语音] 晚安呀',
    cfg: { httpUrl: 'http://onebot.test' },
    ttsUrl: 'http://tts.test/',
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (url === 'http://tts.test/v1/audio/speech')
        return new Response(audio, { status: 200, headers: { 'content-type': 'audio/wav' } })
      return okJson({ message_id: 43 })
    },
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'http://tts.test/v1/audio/speech')
  assert.deepEqual(JSON.parse(calls[0].init.body), { input: '晚安呀', voice: 'tribbie' })
  assert.equal(calls[1].url, 'http://onebot.test/send_group_msg')
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    group_id: 987654,
    message: [{ type: 'record', data: { file: `base64://${audio.toString('base64')}` } }],
  })
  assert.equal(out.kind, 'voice')
  assert.equal(out.messageId, 43)
})

test('voice accepts signed nonzero ids and rejects zero or explicit failure', async () => {
  const run = async (recordResponse) => sendQqMessage({
    convo: { kind: 'private', id: 123456 },
    text: '[语音] 不要记成已发送',
    cfg: { httpUrl: 'http://onebot.test' },
    ttsUrl: 'http://tts.test',
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/audio/speech'))
        return new Response(Buffer.from('RIFF-audio'), { status: 200 })
      return new Response(JSON.stringify(recordResponse), { status: 200 })
    },
  })
  assert.equal((await run({ status: 'ok', data: { message_id: -12 } })).messageId, -12)
  await assert.rejects(() => run({ status: 'ok', data: { message_id: 0 } }), /no valid message_id/)
  await assert.rejects(() => run({ status: 'failed', retcode: 0, data: { message_id: 8 } }), /OneBot HTTP/)
})

test('TTS failure stops before OneBot and cannot become fake voice text', async () => {
  const urls = []
  await assert.rejects(() => sendQqMessage({
    convo: { kind: 'private', id: 123456 },
    text: '[语音] 不能回退成文字',
    cfg: { httpUrl: 'http://onebot.test' },
    ttsUrl: 'http://tts.test',
    fetchImpl: async (url) => {
      urls.push(url)
      return new Response('offline', { status: 503 })
    },
  }), /TTS HTTP 503/)
  assert.deepEqual(urls, ['http://tts.test/v1/audio/speech'])
})
