/**
 * Policy-filtered AIRI -> MilltinaLive (Unity :18840) bridge.
 *
 * Responsibilities:
 * - Graceful reconnect / offline state (never crashes AIRI when Unity overlay isn't running).
 * - Strict policy allowlist: `qq` source can only emit benign reaction intents (no raw text,
 *   no private memory, no hide/cancel/quit/auto control).
 * - Ordered lip-sync session forwarding (`speechId` + monotonic `seq` + `start|frame|stop|cancel`),
 *   keeping only the latest amplitude sample when backpressured.
 */

const QQ_ALLOWED_INTENTS = new Set(['wave', 'smile', 'happy', 'surprise', 'smirk', 'wink'])
const DESKTOP_ALLOWED_INTENTS = new Set(['peek', 'wave', 'smile', 'happy', 'surprise', 'smirk', 'wink', 'hide', 'cancel'])
const FORBIDDEN_FIELDS = ['rawText', 'memory', 'prompt', 'messages', 'history', 'systemPrompt']

export function createMilltinaBridge(options = {}) {
  const baseUrl = String(options.baseUrl || process.env.AIRI_MILLTINA_URL || 'http://127.0.0.1:18840').replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl || fetch
  const timeoutMs = Math.max(200, Number(options.timeoutMs) || 1200)

  let lastStatus = { online: false, checkedAt: 0, health: null, error: 'not_checked' }
  let activeSpeech = { id: null, seq: 0, active: false }

  async function requestJson(path, init = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(`${baseUrl}${path}`, { ...init, signal: controller.signal })
      const data = await res.json().catch(() => ({}))
      return { ok: res.ok, status: res.status, data }
    }
    catch (err) {
      return { ok: false, status: 0, data: { ok: false, error: err?.name === 'AbortError' ? 'timeout' : String(err?.message || err) } }
    }
    finally {
      clearTimeout(timer)
    }
  }

  async function getStatus(force = false) {
    const now = Date.now()
    if (!force && now - lastStatus.checkedAt < 1500) {
      return { ...lastStatus, activeSpeech: { ...activeSpeech }, baseUrl }
    }
    const r = await requestJson('/health')
    lastStatus = r.ok
      ? { online: true, checkedAt: now, health: r.data, error: null }
      : { online: false, checkedAt: now, health: null, error: r.data?.error || `http_${r.status}` }
    return { ...lastStatus, activeSpeech: { ...activeSpeech }, baseUrl }
  }

  async function sendIntent(payload = {}) {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: 400, error: 'invalid_payload' }
    }
    for (const field of FORBIDDEN_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(payload, field)) {
        return { ok: false, status: 400, error: `forbidden_field:${field}` }
      }
    }
    const source = String(payload.source || 'desktop').trim().toLowerCase()
    const intent = String(payload.intent || '').trim().toLowerCase()
    if (!intent) return { ok: false, status: 400, error: 'missing_intent' }
    if (source === 'qq' && !QQ_ALLOWED_INTENTS.has(intent)) {
      return { ok: false, status: 403, error: `intent_forbidden_for_qq:${intent}` }
    }
    if (source !== 'qq' && source !== 'desktop' && source !== 'system') {
      return { ok: false, status: 400, error: `invalid_source:${source}` }
    }
    if (!DESKTOP_ALLOWED_INTENTS.has(intent)) {
      return { ok: false, status: 400, error: `unknown_intent:${intent}` }
    }

    const body = { source, intent }
    if (payload.anchor) body.anchor = String(payload.anchor).trim().toLowerCase()
    if (payload.dur !== undefined) body.dur = Number(payload.dur)

    const r = await requestJson('/intent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    lastStatus.online = r.status > 0
    lastStatus.checkedAt = Date.now()
    return { ok: r.ok, status: r.status || 503, ...r.data }
  }

  async function sendSpeechEvent(payload = {}) {
    const state = String(payload.state || 'frame').trim().toLowerCase()
    if (!['start', 'frame', 'stop', 'cancel'].includes(state)) {
      return { ok: false, status: 400, error: `invalid_speech_state:${state}` }
    }
    let speechId = String(payload.speechId || '').trim()
    if (state === 'start') {
      speechId = speechId || `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      activeSpeech = { id: speechId, seq: 0, active: true }
    }
    else if (state === 'stop' || state === 'cancel') {
      speechId = speechId || activeSpeech.id || 'legacy'
      const seq = Number.isInteger(payload.seq) ? payload.seq : activeSpeech.seq + 1
      if (!activeSpeech.id || activeSpeech.id === speechId || state === 'cancel') {
        activeSpeech = { id: null, seq: 0, active: false }
      }
      const r = await requestJson('/mouth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ speechId, seq, state, v: 0 }),
      })
      return { ok: r.ok, status: r.status || 503, ...r.data }
    }
    else {
      if (!speechId) speechId = activeSpeech.id || 'legacy'
      if (activeSpeech.id !== speechId) {
        activeSpeech = { id: speechId, seq: 0, active: true }
      }
      const nextSeq = Number.isInteger(payload.seq) ? payload.seq : activeSpeech.seq + 1
      if (nextSeq <= activeSpeech.seq && Number.isInteger(payload.seq)) {
        return { ok: true, status: 200, applied: false, reason: 'dropped_stale_seq_local', speechId, seq: nextSeq }
      }
      activeSpeech.seq = Math.max(activeSpeech.seq, nextSeq)
    }

    const v = Math.min(1, Math.max(0, Number(payload.v) || 0))
    const seq = Number.isInteger(payload.seq) ? payload.seq : activeSpeech.seq
    const r = await requestJson('/mouth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ speechId, seq, state, v }),
    })
    return { ok: r.ok, status: r.status || 503, ...r.data }
  }

  return {
    baseUrl,
    getStatus,
    sendIntent,
    sendSpeechEvent,
  }
}
