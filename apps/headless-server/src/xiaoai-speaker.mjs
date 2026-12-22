import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import { dirname, join } from 'node:path'

const XIAOAI_AUTH_FILENAME = 'xiaoai-auth.json'
const XIAOAI_QR_FILENAME = 'xiaoai-qr.png'
const AUDIO_TTL_MS = 5 * 60_000
const AUDIO_MAX_ITEMS = 24
const AUDIO_HITS_MAX = 20
const USER_AGENT = 'APP/com.xiaomi.mico APPV/2.1.17 iosPassportSDK/3.9.0 iOS/14.4 miHSTS'
// Models matching MiService `_USE_PLAY_MUSIC_API`: `player_play_url` ignores/drops URLs on L05B/LX05/etc.; they require `player_play_music`.
const USE_PLAY_MUSIC_API_MODELS = new Set([
  'LX04',
  'LX05',
  'L05B',
  'L05C',
  'L06',
  'L06A',
  'X08A',
  'X10A',
  'X08C',
  'X08E',
  'X8F',
  'X4B',
  'OH2',
  'OH2P',
  'X6A',
])

// MIoT `Intelligent Speaker -> Wake Up` action coordinates per hardware model (for hands-free continuous conversation).
const WAKEUP_ACTION_BY_HARDWARE = {
  L05B: { siid: 5, aiid: 1 },
  L05C: { siid: 5, aiid: 1 },
  LX06: { siid: 5, aiid: 3 },
  L06A: { siid: 5, aiid: 3 },
  LX04: { siid: 5, aiid: 3 },
}

function estimateWavDurationSec(wavBuf) {
  if (!Buffer.isBuffer(wavBuf) || wavBuf.length < 44) return 0
  if (wavBuf.toString('ascii', 0, 4) !== 'RIFF') return 0
  const byteRate = wavBuf.readUInt32LE(28)
  if (!byteRate) return 0
  return Math.max(0, (wavBuf.length - 44) / byteRate)
}

async function transcodeWavToMp3(wavBuf) {
  return await new Promise((resolve) => {
    try {
      const ff = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        'pipe:0',
        '-codec:a',
        'libmp3lame',
        '-ar',
        '24000',
        '-ac',
        '1',
        '-b:a',
        '96k',
        '-f',
        'mp3',
        'pipe:1',
      ], { windowsHide: true })
      const chunks = []
      let settled = false
      const finish = (out) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(out)
      }
      const timer = setTimeout(() => {
        try {
          ff.kill()
        }
        catch {}
        finish(null)
      }, 10_000)
      ff.stdout.on('data', c => chunks.push(c))
      ff.on('error', () => finish(null))
      ff.on('close', (code) => {
        if (code !== 0) return finish(null)
        const mp3 = Buffer.concat(chunks)
        finish(mp3.length > 0 ? mp3 : null)
      })
      ff.stdin.on('error', () => {})
      ff.stdin.end(wavBuf)
    }
    catch {
      resolve(null)
    }
  })
}

function randomAlphaNum(len = 16) {
  return randomBytes(Math.ceil(len * 0.75)).toString('base64url').slice(0, len)
}

function parseXiaomiJson(text) {
  const clean = String(text || '')
    .replace(/^&&&START&&&/, '')
    .trim()
    // Preserve >53-bit signed 64-bit integers (`nonce` is 19 digits!) as strings before JSON.parse
    // so JS float64 rounding never breaks sha1(`nonce=${nonce}&${ssecurity}`).
    .replace(/"(nonce|userId|cUserId)"\s*:\s*(-?\d+)/g, '"$1":"$2"')
  return JSON.parse(clean)
}

function extractSetCookieMap(headers) {
  const map = {}
  const rawList = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('set-cookie') ? [headers.get('set-cookie')] : [])
  for (const item of rawList) {
    const first = String(item || '').split(';')[0]
    const eq = first.indexOf('=')
    if (eq > 0) {
      map[first.slice(0, eq).trim()] = first.slice(eq + 1).trim()
    }
  }
  return map
}

function computeClientSign(nonce, ssecurity) {
  const raw = `nonce=${nonce}&${ssecurity}`
  return createHash('sha1').update(raw, 'utf8').digest('base64')
}

/** Pick the primary private LAN IPv4 address reachable by Wi-Fi speakers (skip Clash/VPN 198.18.* and loopback). */
export function detectLanIpv4(interfaces = os.networkInterfaces()) {
  const candidates = []
  for (const [ifaceName, addrs] of Object.entries(interfaces || {})) {
    for (const addr of addrs || []) {
      if (!addr || addr.family !== 'IPv4' || addr.internal) continue
      const ip = String(addr.address || '')
      if (!ip || ip.startsWith('127.') || ip.startsWith('169.254.') || ip.startsWith('198.18.'))
        continue
      const lower = ifaceName.toLowerCase()
      const isVirtual = /(vethernet|hyper-v|vmware|virtualbox|docker|wsl|loopback|tailscale|wireguard|clash|mihomo|tun|tap)/i.test(lower)
      const isPrivateLan = ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
      const priority = (isPrivateLan ? 10 : 0) + (ip.startsWith('192.168.') ? 5 : 0) - (isVirtual ? 20 : 0)
      candidates.push({ ip, ifaceName, priority })
    }
  }
  candidates.sort((a, b) => b.priority - a.priority)
  return candidates[0]?.ip || ''
}

export function pickSpeakerDevice(devices, query) {
  const list = Array.isArray(devices) ? devices : []
  if (!list.length) return null
  const q = String(query || '').trim().toLowerCase()
  if (!q) return list[0]
  return (
    list.find(d => String(d.deviceID || '').toLowerCase() === q || String(d.miotDID || '').toLowerCase() === q)
    || list.find(d => String(d.name || '').trim().toLowerCase() === q)
    || list.find(d => String(d.name || '').toLowerCase().includes(q) || String(d.hardware || '').toLowerCase().includes(q))
    || null
  )
}

export function createXiaoaiController(cfg, { fetchImpl = fetch, ttsPort = 0 } = {}) {
  const authPath = join(cfg.dataDir, XIAOAI_AUTH_FILENAME)
  const qrPath = join(cfg.dataDir, XIAOAI_QR_FILENAME)
  const audioStore = new Map()
  const recentAudioHits = []
  const autoStopTimers = new Map()
  let disposed = false
  let audioServer = null
  let audioPort = 0
  let cachedSpeakers = []
  let activeQrLogin = null
  let customTtsBaseUrl = ttsPort ? `http://127.0.0.1:${ttsPort}` : ''

  function recordAudioHit(hit) {
    recentAudioHits.push({ at: new Date().toISOString(), ...hit })
    if (recentAudioHits.length > AUDIO_HITS_MAX) {
      recentAudioHits.splice(0, recentAudioHits.length - AUDIO_HITS_MAX)
    }
    console.warn(`[xiaoai-audio] ${hit.method} ${hit.path} -> ${hit.status} (${hit.bytes}B) from ${hit.remoteAddress || '-'}`)
  }

  function setTtsBaseUrl(url) {
    customTtsBaseUrl = String(url || '').trim().replace(/\/+$/, '')
  }

  function loadAuth() {
    try {
      if (!existsSync(authPath)) return {}
      return JSON.parse(readFileSync(authPath, 'utf8').replace(/^\uFEFF/, '')) || {}
    }
    catch {
      return {}
    }
  }

  function saveAuth(next) {
    mkdirSync(dirname(authPath), { recursive: true })
    const merged = { ...loadAuth(), ...next, updatedAt: new Date().toISOString() }
    writeFileSync(authPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
    return merged
  }

  function pruneAudioStore() {
    const now = Date.now()
    for (const [k, v] of audioStore) {
      if (v.expiresAt <= now) audioStore.delete(k)
    }
    while (audioStore.size >= AUDIO_MAX_ITEMS) {
      audioStore.delete(audioStore.keys().next().value)
    }
  }

  async function ensureAudioServer() {
    if (audioServer && audioPort > 0) return audioPort
    const bindHost = String(process.env.AIRI_XIAOAI_AUDIO_HOST || '0.0.0.0').trim()
    const preferredPort = Number(process.env.AIRI_XIAOAI_AUDIO_PORT || 0) || 0
    audioServer = createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0]
      const remoteAddress = req.socket?.remoteAddress || ''
      const userAgent = String(req.headers['user-agent'] || '').slice(0, 120)
      const m = urlPath.match(/^\/audio\/([a-zA-Z0-9_-]+)\.(wav|mp3)$/)
      if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) {
        recordAudioHit({ remoteAddress, method: req.method || 'GET', path: urlPath, status: 404, bytes: 0, userAgent })
        res.writeHead(404).end('not found')
        return
      }
      const entry = audioStore.get(m[1])
      if (!entry || entry.expiresAt <= Date.now()) {
        audioStore.delete(m[1])
        recordAudioHit({ remoteAddress, method: req.method, path: urlPath, status: 404, bytes: 0, userAgent })
        res.writeHead(404).end('expired')
        return
      }
      const buf = entry.buf
      const total = buf.length
      if (req.method === 'GET' && entry.singlePlayWindowMs > 0 && !entry.firstServedAt) {
        entry.firstServedAt = Date.now()
        entry.expiresAt = Math.min(entry.expiresAt, entry.firstServedAt + entry.singlePlayWindowMs)
      }
      const rangeHeader = String(req.headers.range || '').trim()
      if (rangeHeader) {
        const rm = rangeHeader.match(/^bytes=(\d*)-(\d*)$/)
        if (rm) {
          const start = rm[1] ? Number(rm[1]) : 0
          const end = rm[2] ? Math.min(total - 1, Number(rm[2])) : total - 1
          if (start >= 0 && start <= end && end < total) {
            const chunk = buf.subarray(start, end + 1)
            res.writeHead(206, {
              'content-type': entry.contentType,
              'content-length': chunk.length,
              'content-range': `bytes ${start}-${end}/${total}`,
              'accept-ranges': 'bytes',
              'cache-control': 'no-store',
            })
            recordAudioHit({ remoteAddress, method: req.method, path: urlPath, status: 206, bytes: req.method === 'HEAD' ? 0 : chunk.length, userAgent, range: rangeHeader })
            return res.end(req.method === 'HEAD' ? undefined : chunk)
          }
        }
      }
      res.writeHead(200, {
        'content-type': entry.contentType,
        'content-length': total,
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      })
      recordAudioHit({ remoteAddress, method: req.method, path: urlPath, status: 200, bytes: req.method === 'HEAD' ? 0 : total, userAgent })
      return res.end(req.method === 'HEAD' ? undefined : buf)
    })
    await new Promise((resolveListen, rejectListen) => {
      audioServer.once('error', rejectListen)
      audioServer.listen(preferredPort, bindHost, () => {
        const addr = audioServer.address()
        audioPort = typeof addr === 'object' && addr ? addr.port : preferredPort
        resolveListen()
      })
    })
    return audioPort
  }

  function resolveLanBaseUrl(port) {
    const override = String(process.env.AIRI_XIAOAI_PUBLIC_BASE || '').trim().replace(/\/+$/, '')
    if (override) return override
    const ip = detectLanIpv4()
    if (!ip) throw new Error('未能检测到本机局域网 IPv4 地址（192.168.x.x / 10.x.x.x），请设置 AIRI_XIAOAI_PUBLIC_BASE')
    return `http://${ip}:${port}`
  }

  async function exchangeLocationForServiceToken(locationUrl, nonce, ssecurity) {
    const hasClientSign = /[?&]clientSign=/.test(String(locationUrl || ''))
    let fullUrl = String(locationUrl || '')
    if (!hasClientSign) {
      const clientSign = computeClientSign(String(nonce), String(ssecurity))
      const sep = fullUrl.includes('?') ? '&' : '?'
      fullUrl = `${fullUrl}${sep}clientSign=${encodeURIComponent(clientSign)}`
    }
    const res = await fetchImpl(fullUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(12_000),
    })
    const cookies = extractSetCookieMap(res.headers)
    if (!cookies.serviceToken) {
      const body = await res.text().catch(() => '')
      throw new Error(`小米授权回调未返回 serviceToken (HTTP ${res.status}): ${body.slice(0, 120)}`)
    }
    return cookies.serviceToken
  }

  async function refreshServiceTokenWithPassToken(auth = loadAuth()) {
    if (!auth.userId || !auth.passToken) return null
    const res = await fetchImpl('https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_json=true', {
      method: 'GET',
      headers: {
        'user-agent': USER_AGENT,
        'cookie': `userId=${auth.userId}; passToken=${auth.passToken}`,
      },
      signal: AbortSignal.timeout(12_000),
    })
    const text = await res.text()
    const data = parseXiaomiJson(text)
    if (data.code !== 0 || !data.location || !data.ssecurity || data.nonce === undefined) {
      throw new Error(`passToken 续期失败 (${data.code}: ${data.description || data.desc || 'unknown'})`)
    }
    const serviceToken = await exchangeLocationForServiceToken(data.location, data.nonce, data.ssecurity)
    const cookies = extractSetCookieMap(res.headers)
    return saveAuth({
      userId: String(data.userId || auth.userId),
      passToken: cookies.passToken || auth.passToken,
      ssecurity: String(data.ssecurity),
      serviceToken,
    })
  }

  async function ensureAuthorizedAuth() {
    let auth = loadAuth()
    if (!auth.serviceToken && auth.userId && auth.passToken) {
      auth = await refreshServiceTokenWithPassToken(auth)
    }
    if (!auth.userId || !auth.serviceToken) {
      throw new Error('小爱音箱 MiNA 未授权：请先调 /xiaoai/auth/qr 扫码登录，或用 /xiaoai/auth/token 填入 userId 与 passToken/serviceToken')
    }
    return auth
  }

  async function requestMina(pathAndQuery, { method = 'GET', form = null, retryAuth = true } = {}) {
    const auth = await ensureAuthorizedAuth()
    const url = `https://api2.mina.mi.com${pathAndQuery}`
    const headers = {
      'user-agent': USER_AGENT,
      'cookie': `userId=${auth.userId}; serviceToken=${auth.serviceToken}`,
    }
    let body = undefined
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
      body = new URLSearchParams(form).toString()
    }
    const res = await fetchImpl(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status === 401 && retryAuth && auth.passToken) {
      await refreshServiceTokenWithPassToken(auth)
      return await requestMina(pathAndQuery, { method, form, retryAuth: false })
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok || (data.code !== undefined && data.code !== 0)) {
      throw new Error(`MiNA API 错误 (HTTP ${res.status}, code=${data.code}): ${data.message || JSON.stringify(data).slice(0, 200)}`)
    }
    return data
  }

  async function listSpeakers({ refresh = false } = {}) {
    if (cachedSpeakers.length && !refresh) return cachedSpeakers
    const reqId = `app_ios_${randomAlphaNum(16)}`
    const out = await requestMina(`/admin/v2/device_list?master=0&requestId=${reqId}`)
    const list = Array.isArray(out.data) ? out.data : []
    cachedSpeakers = list.map(d => ({
      deviceID: String(d.deviceID || ''),
      miotDID: String(d.miotDID || ''),
      name: String(d.name || ''),
      hardware: String(d.hardware || ''),
      mac: String(d.mac || ''),
      presence: String(d.presence || ''),
    }))
    return cachedSpeakers
  }

  async function startQrLogin() {
    // First fetch serviceLogin metadata so longPolling binds explicitly to sid=micoapi (`api2.mina.mi.com/sts`).
    const slRes = await fetchImpl('https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_json=true', {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    })
    const sl = parseXiaomiJson(await slRes.text())
    const lpParams = new URLSearchParams({
      _group: 'DEFAULT',
      _qrsize: '240',
      qs: String(sl.qs || '%3Fsid%3Dmicoapi%26_json%3Dtrue'),
      bizType: '',
      callback: String(sl.callback || 'https://api2.mina.mi.com/sts'),
      ...(sl._sign ? { _sign: String(sl._sign) } : {}),
      ...(sl.serviceParam ? { serviceParam: String(sl.serviceParam) } : {}),
      sid: 'micoapi',
      _locale: 'zh_CN',
    })
    const infoRes = await fetchImpl(`https://account.xiaomi.com/longPolling/loginUrl?${lpParams.toString()}`, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    })
    const info = parseXiaomiJson(await infoRes.text())
    if (info.code !== 0 || !info.qr || !info.lp) {
      throw new Error(`获取小米登录二维码失败: ${info.description || info.desc || JSON.stringify(info)}`)
    }
    // Download QR image locally so user can open it directly on desktop.
    let localQrPath = ''
    try {
      const qrImg = await fetchImpl(info.qr, { signal: AbortSignal.timeout(10_000) })
      if (qrImg.ok) {
        mkdirSync(dirname(qrPath), { recursive: true })
        writeFileSync(qrPath, Buffer.from(await qrImg.arrayBuffer()))
        localQrPath = qrPath
      }
    }
    catch {}

    const session = {
      status: 'waiting',
      qrUrl: info.qr,
      loginUrl: info.loginUrl,
      localQrPath,
      startedAt: new Date().toISOString(),
      error: '',
      userId: '',
    }
    activeQrLogin = session

    // Poll `lp` asynchronously in background so caller gets the QR URL immediately.
    void (async () => {
      try {
        const deadline = Date.now() + 290_000
        while (activeQrLogin === session && Date.now() < deadline) {
          const lpRes = await fetchImpl(info.lp, {
            headers: { 'user-agent': USER_AGENT },
            signal: AbortSignal.timeout(120_000),
          }).catch(() => null)
          if (!lpRes) continue
          const raw = await lpRes.text()
          let data = null
          try { data = parseXiaomiJson(raw) } catch { continue }
          if (data?.code === 0 && data.location && data.ssecurity && data.nonce !== undefined) {
            const cookies = extractSetCookieMap(lpRes.headers)
            const uid = String(data.userId || cookies.userId || '')
            const ptok = String(data.passToken || cookies.passToken || '')
            if (uid && ptok) {
              saveAuth({ userId: uid, passToken: ptok, ssecurity: String(data.ssecurity) })
            }
            const serviceToken = await exchangeLocationForServiceToken(data.location, data.nonce, data.ssecurity)
            const saved = saveAuth({
              userId: uid,
              passToken: ptok,
              ssecurity: String(data.ssecurity),
              serviceToken,
            })
            session.status = 'authorized'
            session.userId = saved.userId
            await listSpeakers({ refresh: true }).catch(() => {})
            return
          }
          if (data?.code && data.code !== 70016 && data.code !== 0) {
            session.status = 'failed'
            session.error = `${data.code}: ${data.description || data.desc || 'qr failed'}`
            return
          }
        }
        if (session.status === 'waiting') {
          session.status = 'expired'
          session.error = '二维码超时未扫描'
        }
      }
      catch (err) {
        session.status = 'failed'
        session.error = err instanceof Error ? err.message : String(err)
      }
    })()

    return {
      ok: true,
      status: 'waiting',
      qrUrl: info.qr,
      loginUrl: info.loginUrl,
      localQrPath: localQrPath || null,
      tips: info.qrTips || '请用小米手机或米家/微信扫码确认授权小爱音箱 MiNA 通道。',
    }
  }

  function setManualToken({ userId, passToken, serviceToken, ssecurity } = {}) {
    const uid = String(userId || '').trim()
    if (!uid) throw new Error('userId 不能为空')
    if (!passToken && !serviceToken) throw new Error('至少需要提供 passToken 或 serviceToken')
    const saved = saveAuth({
      userId: uid,
      ...(passToken ? { passToken: String(passToken).trim() } : {}),
      ...(serviceToken ? { serviceToken: String(serviceToken).trim() } : {}),
      ...(ssecurity ? { ssecurity: String(ssecurity).trim() } : {}),
    })
    return {
      ok: true,
      authorized: Boolean(saved.userId && (saved.serviceToken || saved.passToken)),
      userId: saved.userId,
    }
  }

  async function synthesizeTtsBuffer(text, { voice = 'tribbie', speed, channel = 'qq', baseTtsUrl } = {}) {
    const ttsBase = String(baseTtsUrl || customTtsBaseUrl || `http://127.0.0.1:${ttsPort || cfg.port || 18810}`).replace(/\/+$/, '')
    const res = await fetchImpl(`${ttsBase}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: String(text || '').trim(),
        voice,
        channel,
        ...(speed !== undefined ? { speed } : {}),
      }),
      signal: AbortSignal.timeout(45_000),
    })
    if (!res.ok) {
      const msg = await res.text().catch(() => '')
      throw new Error(`本地 TTS 合成失败 (HTTP ${res.status}): ${msg.slice(0, 160)}`)
    }
    const contentType = String(res.headers.get('content-type') || 'audio/wav').split(';')[0].trim()
    const rawBuf = Buffer.from(await res.arrayBuffer())
    if (!rawBuf.length) throw new Error('本地 TTS 返回了空音频')
    const rawExt = contentType.includes('mpeg') || contentType.includes('mp3') ? 'mp3' : 'wav'
    const wavDurationSec = rawExt === 'wav' ? estimateWavDurationSec(rawBuf) : 0
    if (rawExt === 'wav') {
      const mp3Buf = await transcodeWavToMp3(rawBuf)
      if (mp3Buf) {
        const durationSec = wavDurationSec || (mp3Buf.length * 8) / 96_000
        return { buf: mp3Buf, contentType: 'audio/mpeg', ext: 'mp3', durationSec }
      }
    }
    return { buf: rawBuf, contentType, ext: rawExt, durationSec: wavDurationSec }
  }

  function clearAutoStopTimer(deviceID) {
    const existing = autoStopTimers.get(deviceID)
    if (existing) {
      clearTimeout(existing)
      autoStopTimers.delete(deviceID)
    }
  }

  async function sendPlayOperation(deviceID, action) {
    return await requestMina('/remote/ubus', {
      method: 'POST',
      form: {
        deviceId: deviceID,
        path: 'mediaplayer',
        method: 'player_play_operation',
        message: JSON.stringify({ action, media: 'app_ios' }),
        requestId: `app_ios_${randomAlphaNum(16)}`,
      },
    })
  }

  async function stopPlayback(deviceID) {
    clearAutoStopTimer(deviceID)
    await sendPlayOperation(deviceID, 'pause').catch(() => {})
    await sendPlayOperation(deviceID, 'stop').catch(() => {})
  }

  async function wakeupSpeaker(speaker) {
    const dev = typeof speaker === 'string'
      ? pickSpeakerDevice(await listSpeakers({ refresh: !cachedSpeakers.length }), speaker)
      : speaker
    if (!dev?.miotDID) return { ok: false, skipped: 'no-miot-did' }
    const spec = WAKEUP_ACTION_BY_HARDWARE[String(dev.hardware || '').trim().toUpperCase()]
    if (!spec) return { ok: false, skipped: 'unsupported-hardware' }
    const feyaUrl = String(process.env.AIRI_FEYAGATE_URL || 'http://127.0.0.1:38081/mcp').trim()
    try {
      const res = await fetchImpl(feyaUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'xiaomi/execute_action',
            arguments: { device_id: String(dev.miotDID), siid: spec.siid, aiid: spec.aiid, in_params: [] },
          },
        }),
        signal: AbortSignal.timeout(6_000),
      })
      return { ok: res.ok, deviceID: dev.deviceID, miotDID: dev.miotDID, ...spec }
    }
    catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async function fetchConversation(speaker, { limit = 2, retryAuth = true } = {}) {
    const dev = typeof speaker === 'string'
      ? pickSpeakerDevice(await listSpeakers({ refresh: !cachedSpeakers.length }), speaker)
      : speaker
    if (!dev || !dev.hardware || !dev.deviceID) return []
    const auth = await ensureAuthorizedAuth()
    const qs = new URLSearchParams({
      source: 'dialogu',
      hardware: String(dev.hardware),
      timestamp: String(Date.now()),
      limit: String(Math.max(1, Math.min(10, Number(limit) || 2))),
    })
    const res = await fetchImpl(`https://userprofile.mina.mi.com/device_profile/v2/conversation?${qs.toString()}`, {
      method: 'GET',
      headers: {
        'user-agent': USER_AGENT,
        'cookie': `deviceId=${dev.deviceID}; serviceToken=${auth.serviceToken}; userId=${auth.userId}`,
      },
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 401 && retryAuth && auth.passToken) {
      await refreshServiceTokenWithPassToken(auth)
      return await fetchConversation(dev, { limit, retryAuth: false })
    }
    const payload = await res.json().catch(() => ({}))
    if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
      throw new Error(`拉取小爱对话记录失败 (HTTP ${res.status}, code=${payload.code}): ${payload.message || ''}`)
    }
    const inner = typeof payload.data === 'string' ? JSON.parse(payload.data || '{}') : (payload.data || {})
    const records = Array.isArray(inner.records) ? inner.records : []
    return records
      .map((r) => {
        const ans = Array.isArray(r.answers) && r.answers[0] ? r.answers[0] : null
        const ansText = String(ans?.tts?.text || ans?.llm?.text || '').trim()
        return {
          time: Number(r.time || 0),
          query: String(r.query || '').trim(),
          requestId: String(r.requestId || ''),
          answer: ansText,
          deviceID: dev.deviceID,
          miotDID: dev.miotDID,
          speakerName: dev.name,
          hardware: dev.hardware,
        }
      })
      .filter(r => r.time > 0 && r.query)
  }

  async function speakCustom({ text, device, voice = 'tribbie', speed, channel = 'qq', baseTtsUrl, autoWakeup = false } = {}) {
    const cleanText = String(text || '').trim()
    if (!cleanText) throw new Error('text 不能为空')
    const speakers = await listSpeakers({ refresh: !cachedSpeakers.length })
    const target = pickSpeakerDevice(speakers, device)
    if (!target) {
      const available = speakers.map(s => `${s.name}(${s.hardware})`).join('、') || '无'
      throw new Error(`未找到音箱「${device || '默认'}」，当前账号下音箱：${available}`)
    }

    const { buf, contentType, ext, durationSec } = await synthesizeTtsBuffer(cleanText, { voice, speed, channel, baseTtsUrl })
    const port = await ensureAudioServer()
    const baseUrl = resolveLanBaseUrl(port)
    pruneAudioStore()
    const token = randomAlphaNum(18)
    const hardwareUpper = String(target.hardware || '').trim().toUpperCase()
    const useMusicApi = USE_PLAY_MUSIC_API_MODELS.has(hardwareUpper)
    // `player_play_music` causes L05B (`Lavf`) to re-GET the MP3 ~0.1s before clip #1 ends for loop #2.
    // Expiring the token 1.5s-2.5s after clip #1 begins downloading makes loop #2 hit 404 with 0 repeat syllables.
    const singlePlayWindowMs = useMusicApi && durationSec >= 2
      ? Math.max(1500, Math.min(2500, Math.floor(durationSec * 500)))
      : 0
    audioStore.set(token, {
      buf,
      contentType,
      expiresAt: Date.now() + AUDIO_TTL_MS,
      singlePlayWindowMs,
      firstServedAt: 0,
    })
    const audioUrl = `${baseUrl}/audio/${token}.${ext}`

    clearAutoStopTimer(target.deviceID)
    const reqId = `app_ios_${randomAlphaNum(16)}`
    let ubusMethod = 'player_play_url'
    let ubusMessage
    if (useMusicApi) {
      // Clear any paused cloud track before pushing `REPLACE_ALL`, otherwise L05B stays in `status: 2` (paused).
      await stopPlayback(target.deviceID)

      ubusMethod = 'player_play_music'
      const audioId = '1582971365183456177'
      const music = {
        payload: {
          audio_type: '',
          audio_items: [
            {
              item_id: {
                audio_id: audioId,
                cp: {
                  album_id: '-1',
                  episode_index: 0,
                  id: '355454500',
                  name: 'xiaowei',
                },
              },
              stream: { url: audioUrl },
            },
          ],
          list_params: {
            listId: '-1',
            loadmore_offset: 0,
            origin: 'xiaowei',
            type: 'MUSIC',
          },
        },
        play_behavior: 'REPLACE_ALL',
      }
      ubusMessage = JSON.stringify({ startaudioid: audioId, music: JSON.stringify(music) })
    }
    else {
      ubusMessage = JSON.stringify({ url: audioUrl, type: 2, media: 'app_ios' })
    }

    const ubusRes = await requestMina('/remote/ubus', {
      method: 'POST',
      form: {
        deviceId: target.deviceID,
        path: 'mediaplayer',
        method: ubusMethod,
        message: ubusMessage,
        requestId: reqId,
      },
    })

    // Single-track `player_play_music` loops indefinitely on L05B/etc.; pause+stop after clip finishes
    // (L05B ignores bare `action: 'stop'` while playing; `action: 'pause'` transitions status 1 -> 2 cleanly).
    if (durationSec > 0 && !disposed && (useMusicApi || autoWakeup)) {
      const stopDelayMs = Math.min(180_000, Math.max(1_800, Math.ceil(durationSec * 1000) + 600))
      const timer = setTimeout(async () => {
        autoStopTimers.delete(target.deviceID)
        if (disposed) return
        try {
          if (useMusicApi) {
            await sendPlayOperation(target.deviceID, 'pause')
            await sendPlayOperation(target.deviceID, 'stop')
          }
          if (autoWakeup) {
            await new Promise(r => setTimeout(r, 250))
            if (!disposed) await wakeupSpeaker(target).catch(() => {})
          }
        }
        catch {}
      }, stopDelayMs)
      timer.unref?.()
      autoStopTimers.set(target.deviceID, timer)
    }

    return {
      ok: true,
      speaker: target.name,
      hardware: target.hardware,
      deviceID: target.deviceID,
      voice,
      ubusMethod,
      durationSec: Number(durationSec.toFixed(2)),
      bytes: buf.length,
      contentType,
      audioUrl,
      ubus: ubusRes,
    }
  }

  function getStatus() {
    const auth = loadAuth()
    return {
      authorized: Boolean(auth.userId && (auth.serviceToken || auth.passToken)),
      userId: auth.userId || null,
      hasPassToken: Boolean(auth.passToken),
      hasServiceToken: Boolean(auth.serviceToken),
      speakersCount: cachedSpeakers.length,
      speakers: cachedSpeakers,
      lanIpv4: detectLanIpv4() || null,
      audioPort: audioPort || null,
      recentAudioHits: recentAudioHits.slice(-10),
      qrLogin: activeQrLogin ? { ...activeQrLogin } : null,
    }
  }

  async function dispose() {
    disposed = true
    for (const timer of autoStopTimers.values()) {
      clearTimeout(timer)
    }
    autoStopTimers.clear()
    audioStore.clear()
    if (audioServer) {
      await new Promise(resolve => audioServer.close(() => resolve()))
      audioServer = null
      audioPort = 0
    }
  }

  return {
    setTtsBaseUrl,
    getStatus,
    startQrLogin,
    setManualToken,
    listSpeakers,
    fetchConversation,
    stopPlayback,
    wakeupSpeaker,
    speakCustom,
    dispose,
  }
}
