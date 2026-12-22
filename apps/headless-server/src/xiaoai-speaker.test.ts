import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHeadlessServer } from './server.mjs'
import { createXiaoaiController, detectLanIpv4, pickSpeakerDevice } from './xiaoai-speaker.mjs'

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

describe('xiaoai-speaker MiNA & LAN TTS relay', () => {
  it('picks real 192.168/10 LAN IPv4 while skipping virtual 198.18 and VPN adapters', () => {
    const ip = detectLanIpv4({
      Clash: [{ family: 'IPv4', address: '198.18.0.1', internal: false }],
      'vEthernet (WSL)': [{ family: 'IPv4', address: '172.24.0.1', internal: false }],
      WLAN: [{ family: 'IPv4', address: '192.168.50.8', internal: false }],
      Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    })
    expect(ip).toBe('192.168.50.8')

    const speakers = [
      { deviceID: 'uuid-1', miotDID: '936255034', name: '小爱音箱Pro', hardware: 'LX06' },
      { deviceID: 'uuid-2', miotDID: '2084285962', name: '小爱音箱Play', hardware: 'L05B' },
    ]
    expect(pickSpeakerDevice(speakers, 'Play')?.deviceID).toBe('uuid-2')
    expect(pickSpeakerDevice(speakers, '936255034')?.deviceID).toBe('uuid-1')
    expect(pickSpeakerDevice(speakers, '')?.deviceID).toBe('uuid-1')
  })

  it('synthesizes TTS WAV, serves it over LAN HTTP with range support, and dispatches MiNA player_play_url', async () => {
    const dir = makeTempDir('airi-xiaoai-')
    const wavBytes = Buffer.from('RIFF_SYNTH_TEST_WAV_BYTES_0123456789')
    const minaCalls = []

    const mockVoiceServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      if (u.pathname === '/v1/audio/speech') {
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
    const base = `http://127.0.0.1:${started.port}`

    // Unit-test controller with mocked MiNA API + real local headless /tts endpoint
    const prevBase = process.env.AIRI_XIAOAI_PUBLIC_BASE
    process.env.AIRI_XIAOAI_PUBLIC_BASE = 'http://127.0.0.1'
    cleanups.push(() => {
      if (prevBase === undefined) delete process.env.AIRI_XIAOAI_PUBLIC_BASE
      else process.env.AIRI_XIAOAI_PUBLIC_BASE = prevBase
    })

    const mockFetch = async (url, init) => {
      const sUrl = String(url)
      if (sUrl.startsWith(base)) return await fetch(url, init)
      if (sUrl.includes('/admin/v2/device_list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: [{ deviceID: 'mina-lx06', miotDID: '936255034', name: '小爱音箱Pro', hardware: 'LX06', presence: 'online' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (sUrl.includes('/remote/ubus')) {
        const params = new URLSearchParams(String(init?.body || ''))
        minaCalls.push({
          deviceId: params.get('deviceId'),
          path: params.get('path'),
          method: params.get('method'),
          message: JSON.parse(params.get('message') || '{}'),
        })
        return new Response(JSON.stringify({ code: 0, data: { code: 0 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`Unexpected URL: ${sUrl}`)
    }

    const ctrl = createXiaoaiController({ dataDir: dir, port: started.port }, { fetchImpl: mockFetch, ttsPort: started.port })
    cleanups.push(() => ctrl.dispose())
    ctrl.setManualToken({ userId: '10086', serviceToken: 'st-secret' })

    // Adjust public base with dynamic audioPort after first bind or override host/port transparently:
    process.env.AIRI_XIAOAI_PUBLIC_BASE = ''
    const result = await ctrl.speakCustom({ text: '主人我用自己的声音说话啦', device: '小爱音箱Pro' })
    expect(result.ok).toBe(true)
    expect(result.speaker).toBe('小爱音箱Pro')
    expect(result.bytes).toBe(wavBytes.length)
    expect(minaCalls).toHaveLength(1)
    expect(minaCalls[0]).toMatchObject({
      deviceId: 'mina-lx06',
      path: 'mediaplayer',
      method: 'player_play_url',
    })
    const pushedUrl = minaCalls[0].message.url
    expect(pushedUrl).toMatch(/^http:\/\/.+:\d+\/audio\/[a-zA-Z0-9_-]+\.wav$/)

    // Verify the audio server actually serves full WAV and 206 Byte-Range to speakers
    const localFetchUrl = pushedUrl.replace(/^http:\/\/[^:]+:/, 'http://127.0.0.1:')
    const audioRes = await fetch(localFetchUrl)
    expect(audioRes.status).toBe(200)
    expect(audioRes.headers.get('accept-ranges')).toBe('bytes')
    expect(Buffer.from(await audioRes.arrayBuffer()).equals(wavBytes)).toBe(true)

    const rangeRes = await fetch(localFetchUrl, { headers: { Range: 'bytes=0-3' } })
    expect(rangeRes.status).toBe(206)
    expect(await rangeRes.text()).toBe('RIFF')

    // Verify HTTP /xiaoai/status on headless server picks up persisted auth
    const st = await fetch(`${base}/xiaoai/status`).then(r => r.json())
    expect(st.ok).toBe(true)
    expect(st.authorized).toBe(true)
    expect(st.userId).toBe('10086')
  })

  it('preserves 64-bit integer nonce precision when exchanging QR callback for serviceToken', async () => {
    const dir = makeTempDir('airi-xiaoai-nonce-')
    const exactNonce = '7234567890123456789' // > Number.MAX_SAFE_INTEGER (would corrupt bottom digits without string fix)
    const ssecurity = 'dGVzdC1zc2VjdXJpdHk='
    const expectedSign = createHash('sha1').update(`nonce=${exactNonce}&${ssecurity}`, 'utf8').digest('base64')
    let seenClientSign = ''

    const mockFetch = async (url) => {
      const sUrl = String(url)
      if (sUrl.includes('/pass/serviceLogin')) {
        return new Response('&&&START&&&{"code":70016,"qs":"%3Fsid%3Dmicoapi","_sign":"abc","callback":"https://api2.mina.mi.com/sts","serviceParam":"{}"}', { status: 200 })
      }
      if (sUrl.includes('/longPolling/loginUrl')) {
        return new Response('&&&START&&&{"code":0,"qr":"https://account.xiaomi.com/qr.png","loginUrl":"https://account.xiaomi.com/login","lp":"https://lp.xiaomi.com/lp/1"}', { status: 200 })
      }
      if (sUrl.startsWith('https://account.xiaomi.com/qr.png')) {
        return new Response(Buffer.from('PNG_BYTES'), { status: 200 })
      }
      if (sUrl.startsWith('https://lp.xiaomi.com/lp/1')) {
        return new Response(`&&&START&&&{"code":0,"userId":987654321,"passToken":"pt-xyz","ssecurity":"${ssecurity}","nonce":${exactNonce},"location":"https://api2.mina.mi.com/sts?d=1&ticket=t1"}`, { status: 200 })
      }
      if (sUrl.startsWith('https://api2.mina.mi.com/sts')) {
        seenClientSign = new URL(sUrl).searchParams.get('clientSign') || ''
        return new Response('', { status: 302, headers: { 'set-cookie': 'serviceToken=st-ok; Path=/; HttpOnly' } })
      }
      if (sUrl.includes('/admin/v2/device_list')) {
        return new Response(JSON.stringify({ code: 0, data: [] }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${sUrl}`)
    }

    const ctrl = createXiaoaiController({ dataDir: dir, port: 18810 }, { fetchImpl: mockFetch })
    cleanups.push(() => ctrl.dispose())
    const started = await ctrl.startQrLogin()
    expect(started.ok).toBe(true)

    for (let i = 0; i < 20 && ctrl.getStatus().qrLogin?.status === 'waiting'; i++) {
      await new Promise(r => setTimeout(r, 30))
    }
    expect(ctrl.getStatus().authorized).toBe(true)
    expect(ctrl.getStatus().qrLogin?.status).toBe('authorized')
    expect(seenClientSign).toBe(expectedSign)
  })

  it('stops paused track, uses player_play_music + MP3 transcoding for L05B, and records recentAudioHits', async () => {
    const dir = makeTempDir('airi-xiaoai-l05b-')
    const minaCalls = []

    // Construct a tiny valid 0.1s 16-bit mono PCM WAV buffer so ffmpeg converts it cleanly to MP3
    const samples = 2400
    const pcmLen = samples * 2
    const wavBuf = Buffer.alloc(44 + pcmLen)
    wavBuf.write('RIFF', 0)
    wavBuf.writeUInt32LE(36 + pcmLen, 4)
    wavBuf.write('WAVEfmt ', 8)
    wavBuf.writeUInt32LE(16, 16)
    wavBuf.writeUInt16LE(1, 20)
    wavBuf.writeUInt16LE(1, 22)
    wavBuf.writeUInt32LE(24000, 24)
    wavBuf.writeUInt32LE(48000, 28)
    wavBuf.writeUInt16LE(2, 32)
    wavBuf.writeUInt16LE(16, 34)
    wavBuf.write('data', 36)
    wavBuf.writeUInt32LE(pcmLen, 40)

    const mockVoiceServer = createServer((req, res) => {
      if ((req.url || '').startsWith('/v1/audio/speech')) {
        res.writeHead(200, { 'content-type': 'audio/wav' })
        return res.end(wavBuf)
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
    const base = `http://127.0.0.1:${started.port}`

    const mockFetch = async (url, init) => {
      const sUrl = String(url)
      if (sUrl.startsWith(base)) return await fetch(url, init)
      if (sUrl.includes('/admin/v2/device_list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: [
            { deviceID: 'mina-l05b', miotDID: '2084285962', name: '小爱音箱Play', hardware: 'L05B', presence: 'online' },
            { deviceID: 'mina-lx06', miotDID: '936255034', name: '小爱音箱Pro', hardware: 'LX06', presence: 'online' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (sUrl.includes('/remote/ubus')) {
        const params = new URLSearchParams(String(init?.body || ''))
        minaCalls.push({
          deviceId: params.get('deviceId'),
          path: params.get('path'),
          method: params.get('method'),
          message: JSON.parse(params.get('message') || '{}'),
        })
        return new Response(JSON.stringify({ code: 0, data: { code: 0 } }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${sUrl}`)
    }

    const ctrl = createXiaoaiController({ dataDir: dir, port: started.port }, { fetchImpl: mockFetch, ttsPort: started.port })
    cleanups.push(() => ctrl.dispose())
    ctrl.setManualToken({ userId: '10086', serviceToken: 'st-secret' })

    const res = await ctrl.speakCustom({ text: '测试Play音箱MP3播放', device: 'Play' })
    expect(res.ok).toBe(true)
    expect(res.ubusMethod).toBe('player_play_music')
    expect(res.durationSec).toBe(0.1)
    expect(res.contentType).toBe('audio/mpeg')
    expect(res.audioUrl).toMatch(/\.mp3$/)
    expect(minaCalls).toHaveLength(3)
    expect(minaCalls[0]).toMatchObject({ method: 'player_play_operation', message: { action: 'pause' } })
    expect(minaCalls[1]).toMatchObject({ method: 'player_play_operation', message: { action: 'stop' } })
    expect(minaCalls[2].method).toBe('player_play_music')
    const musicObj = JSON.parse(minaCalls[2].message.music)
    expect(musicObj.payload.audio_items[0].stream.url).toBe(res.audioUrl)

    const hitUrl = res.audioUrl.replace(/^http:\/\/[^:]+:/, 'http://127.0.0.1:')
    const audioRes = await fetch(hitUrl)
    expect(audioRes.status).toBe(200)
    expect(ctrl.getStatus().recentAudioHits.length).toBeGreaterThanOrEqual(1)
  })

  it('expires long L05B audio URLs shortly after first GET so loop #2 gets 404 with zero repeat syllables', async () => {
    const dir = makeTempDir('airi-xiaoai-oneshot-')
    // 2.2s silent 16-bit mono PCM WAV -> triggers singlePlayWindowMs (1500ms)
    const samples = 24000 * 2.2
    const pcmLen = Math.floor(samples) * 2
    const wavBuf = Buffer.alloc(44 + pcmLen)
    wavBuf.write('RIFF', 0)
    wavBuf.writeUInt32LE(36 + pcmLen, 4)
    wavBuf.write('WAVEfmt ', 8)
    wavBuf.writeUInt32LE(16, 16)
    wavBuf.writeUInt16LE(1, 20)
    wavBuf.writeUInt16LE(1, 22)
    wavBuf.writeUInt32LE(24000, 24)
    wavBuf.writeUInt32LE(48000, 28)
    wavBuf.writeUInt16LE(2, 32)
    wavBuf.writeUInt16LE(16, 34)
    wavBuf.write('data', 36)
    wavBuf.writeUInt32LE(pcmLen, 40)

    const mockVoiceServer = createServer((req, res) => {
      if ((req.url || '').startsWith('/v1/audio/speech')) {
        res.writeHead(200, { 'content-type': 'audio/wav' })
        return res.end(wavBuf)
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
    const base = `http://127.0.0.1:${started.port}`

    const mockFetch = async (url, init) => {
      const sUrl = String(url)
      if (sUrl.startsWith(base)) return await fetch(url, init)
      if (sUrl.includes('/admin/v2/device_list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: [{ deviceID: 'mina-l05b', miotDID: '2084285962', name: '小爱音箱Play', hardware: 'L05B', presence: 'online' }],
        }), { status: 200 })
      }
      if (sUrl.includes('/remote/ubus')) {
        return new Response(JSON.stringify({ code: 0, data: { code: 0 } }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${sUrl}`)
    }

    const ctrl = createXiaoaiController(srv.cfg, { fetchImpl: mockFetch, ttsPort: started.port })
    cleanups.push(() => ctrl.dispose())
    ctrl.setManualToken({ userId: '10086', serviceToken: 'st-secret' })

    const res = await ctrl.speakCustom({ text: '验证防复读窗口', device: 'Play' })
    const hitUrl = res.audioUrl.replace(/^http:\/\/[^:]+:/, 'http://127.0.0.1:')
    const first = await fetch(hitUrl)
    expect(first.status).toBe(200)
    await new Promise(r => setTimeout(r, 1650))
    const second = await fetch(hitUrl)
    expect(second.status).toBe(404)
  })
})
