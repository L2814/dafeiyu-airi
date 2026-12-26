/*!
 * UI-UX-01 (hardened in UI-UX-03) lightweight runtime overlay for #/opencode ("直播间").
 *
 * Security & Stability Guarantees:
 * - Fixed trusted loopback endpoints (no ?brainUrl= query param override).
 * - Zero /qq/sessions fetch (does not pull full QQ session list into renderer memory).
 * - Status popover built once; all dynamic fields written strictly via textContent (no DOM XSS).
 * - AbortController + generationId eliminates TTS stop/rapid-click race conditions.
 * - WeakSet registration + activeAudios Set + full cleanup prevents audio/listener/Blob leaks.
 * - Audio volume/stop strictly scoped to owned overlay audio & explicit loopback TTS audio
 *   (never touches VRC previews, game SFX, or unknown media elements).
 * - MutationObserver ignores #uiux01-root to prevent self-trigger render loops.
 * - Secondary desktop-window=1#/ pet window is strictly skipped.
 * - Rollback: remove <script defer src="./ui-ux-01.js"></script> from index.html and reload.
 */
(() => {
  'use strict'

  if (window.__airiUiUx01Loaded) return
  if (location.search.includes('desktop-window=1')) return
  window.__airiUiUx01Loaded = true

  const BRAIN_BASE = 'http://127.0.0.1:18810'
  const BRAIN_ORIGIN = 'http://127.0.0.1:18810'
  const TTS_BASE = 'http://127.0.0.1:8931'
  const TTS_ORIGIN = 'http://127.0.0.1:8931'
  const TTS_HEALTH_URL = `${TTS_BASE}/health`
  const BRAIN_HEALTH_URL = `${BRAIN_BASE}/health`

  const LS_VOLUME = 'airi-uiux01/volume'
  const LS_COMPACT = 'airi-uiux01/compact'

  // Lightweight diagnostic counters (read-only, zero PII)
  const diag = {
    renderCount: 0,
    popoverUpdateCount: 0,
    observerCallbackCount: 0,
    unexpectedErrorCount: 0,
    lastDiagErrorAt: 0,
  }

  function safeObserve(fn) {
    try {
      fn()
    } catch {
      diag.unexpectedErrorCount++
      const now = Date.now()
      if (now - diag.lastDiagErrorAt > 30000) {
        diag.lastDiagErrorAt = now
      }
    }
  }

  function setTextIfChanged(el, value) {
    const next = String(value ?? '')
    if (el && el.textContent !== next) el.textContent = next
  }

  function setAttrIfChanged(el, name, value) {
    const next = String(value ?? '')
    if (el && el.getAttribute(name) !== next) el.setAttribute(name, next)
  }

  function clampVol(v) {
    const n = Number(v)
    if (!Number.isFinite(n)) return 0.85
    return Math.max(0, Math.min(1, n))
  }

  function loadVolume() {
    try {
      const raw = localStorage.getItem(LS_VOLUME)
      return raw === null ? 0.85 : clampVol(raw)
    } catch { return 0.85 }
  }

  function saveVolume(v) {
    try { localStorage.setItem(LS_VOLUME, String(clampVol(v))) } catch {}
  }

  function loadCompact() {
    try { return localStorage.getItem(LS_COMPACT) === '1' } catch { return false }
  }

  function saveCompact(val) {
    try { localStorage.setItem(LS_COMPACT, val ? '1' : '0') } catch {}
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00'
    const s = Math.floor(sec)
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

  function fmtUptime(msOrSec) {
    const n = Number(msOrSec)
    if (!Number.isFinite(n) || n <= 0) return '—'
    const sec = n > 10000 ? Math.floor(n / 1000) : Math.floor(n)
    if (sec < 60) return `${sec}s`
    const m = Math.floor(sec / 60)
    if (m < 60) return `${m}m`
    return `${Math.floor(m / 60)}h ${m % 60}m`
  }

  function parseHttpUrl(input) {
    try {
      const raw = typeof input === 'string'
        ? input
        : (input && typeof input.url === 'string' ? input.url : '')
      if (!raw) return null
      return new URL(raw, location.href)
    } catch {
      return null
    }
  }

  function isExplicitTtsUrl(urlStr) {
    const u = parseHttpUrl(urlStr)
    if (!u) return false
    if (u.origin === BRAIN_ORIGIN && u.pathname === '/tts') return true
    if (u.origin === TTS_ORIGIN && (u.pathname.startsWith('/tts') || u.pathname.startsWith('/speak') || u.pathname.startsWith('/audio'))) return true
    return false
  }

  function extractTextFromTtsUrl(urlStr) {
    const u = parseHttpUrl(urlStr)
    if (!u || !isExplicitTtsUrl(urlStr)) return ''
    return (u.searchParams.get('text') || '').trim()
  }

  function extractTextFromFetchBody(init) {
    try {
      if (!init || typeof init.body !== 'string') return ''
      const obj = JSON.parse(init.body)
      return String(obj?.text ?? obj?.input ?? '').trim()
    } catch { return '' }
  }

  // Runtime state
  const state = {
    volume: loadVolume(),
    thinkingCount: 0,
    preparingCount: 0,
    listeningCount: 0,
    micActive: false,
    speaking: false,
    errorText: '',
    errorUntil: 0,
    lastSpokenText: '',
    activeAudio: null,
    audioElapsed: 0,
    audioDuration: 0,
    popoverOpen: false,
    voiceBarPinned: false,
    statusCache: null,
    statusCacheAt: 0,
    statusLoading: false,
    compactDesired: loadCompact(),
    compactAppliedOnce: false,
    stageVisible: false,
    overlayAudio: null,
    overlayBlobUrl: null,
    overlayCleanup: null,
    toastText: '',
    toastTimer: null,
    errorTimer: null,
  }

  // Audio ownership & leak-free tracking
  const registeredAudios = new WeakSet()
  const activeAudios = new Set()
  const ownedAudios = new WeakSet()
  const activeMicTracks = new Set()

  // TTS cancellation state (prevents stop/rapid-click race)
  let speechGeneration = 0
  let speechController = null
  let pendingOverlayTts = 0
  let inFlightStatusPromise = null

  function pruneMicTracks() {
    for (const t of [...activeMicTracks]) {
      try {
        if (!t || t.readyState !== 'live') activeMicTracks.delete(t)
      } catch {
        activeMicTracks.delete(t)
      }
    }
    const next = activeMicTracks.size > 0
    if (next !== state.micActive) {
      state.micActive = next
      return true
    }
    return false
  }

  function isOnOpencodeLive() {
    if (!location.hash.startsWith('#/opencode')) return false
    const stageCanvas = document.querySelector('.opencode-page canvas')
    if (!stageCanvas) return false
    const layer = stageCanvas.closest('.opencode-page > div')
    if (!layer) return false
    const cs = getComputedStyle(layer)
    if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.2) return false
    const r = stageCanvas.getBoundingClientRect()
    return r.width > 120 && r.height > 120
  }

  function findSidebarToggleButton() {
    const btns = document.querySelectorAll('.opencode-page button')
    for (const b of btns) {
      if ((b.innerText || '').trim().includes('侧栏')) return b
    }
    return null
  }

  function isSidebarCurrentlyOpen() {
    const aside = document.querySelector('.opencode-page aside')
    if (!aside) return false
    const r = aside.getBoundingClientRect()
    return r.width > 60 && r.height > 60
  }

  function findThemeButton() {
    const btns = document.querySelectorAll('.opencode-page button')
    for (const b of btns) {
      const t = (b.innerText || '').trim()
      if (t.includes('清透海蓝') || t.includes('樱粉') || t.includes('夜空') || t.includes('柔雾') || t.includes('▾')) {
        const r = b.getBoundingClientRect()
        if (r.top >= 44 && r.top < 110 && r.width > 60) return b
      }
    }
    return null
  }

  function findGazeButton() {
    const btns = document.querySelectorAll('.opencode-page button')
    for (const b of btns) {
      if ((b.innerText || '').trim().includes('眼神跟随')) {
        const r = b.getBoundingClientRect()
        if (r.width > 30 && r.height > 15) return b
      }
    }
    return null
  }

  function findComposerInput() {
    const el = document.querySelector('.opencode-page input[type="text"], .opencode-page input:not([type]), .opencode-page textarea')
    if (!el) return null
    return el.getBoundingClientRect().width > 80 ? el : null
  }

  function findComposerBar() {
    const inp = findComposerInput()
    if (!inp) return null
    let cur = inp.parentElement
    while (cur && cur !== document.body) {
      const r = cur.getBoundingClientRect()
      if (r.width > 400 && r.height >= 44 && r.height <= 90) return cur
      cur = cur.parentElement
    }
    return null
  }

  function setNativeInputValue(input, value) {
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(input, value)
    else input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function computeStatus() {
    const now = Date.now()
    if (state.errorText && now < state.errorUntil) {
      return { key: 'error', label: '声音暂时出了点问题' }
    }
    if (state.errorText && now >= state.errorUntil) {
      state.errorText = ''
    }
    if (state.speaking) return { key: 'speaking', label: '正在说话' }
    if (state.preparingCount > 0 || pendingOverlayTts > 0) return { key: 'preparing', label: '准备开口…' }
    if (state.listeningCount > 0 || state.micActive) return { key: 'listening', label: '正在听你说话' }
    if (state.thinkingCount > 0) return { key: 'thinking', label: '让我想想…' }
    return { key: 'idle', label: '在陪你' }
  }

  function isControllableTtsAudio(audio) {
    if (!audio) return false
    if (ownedAudios.has(audio)) return true
    const src = String(audio.currentSrc || audio.src || '')
    return isExplicitTtsUrl(src)
  }

  function applyVolumeToAudio(audio) {
    if (!isControllableTtsAudio(audio)) return
    try {
      if (!audio.muted) audio.volume = state.volume
    } catch {}
  }

  function applyVolumeToActive() {
    for (const a of [...activeAudios]) applyVolumeToAudio(a)
    if (state.overlayAudio) applyVolumeToAudio(state.overlayAudio)
  }

  function cleanupOverlayAudio() {
    if (typeof state.overlayCleanup === 'function') {
      try { state.overlayCleanup() } catch {}
      state.overlayCleanup = null
    }
    if (state.overlayAudio) {
      try {
        state.overlayAudio.pause()
        state.overlayAudio.currentTime = 0
        state.overlayAudio.removeAttribute('src')
        state.overlayAudio.load()
      } catch {}
      activeAudios.delete(state.overlayAudio)
      state.overlayAudio = null
    }
    if (state.overlayBlobUrl) {
      try { URL.revokeObjectURL(state.overlayBlobUrl) } catch {}
      state.overlayBlobUrl = null
    }
  }

  function cancelPendingSpeech() {
    speechGeneration++
    if (speechController) {
      try { speechController.abort() } catch {}
      speechController = null
    }
  }

  function clearErrorTimer() {
    if (state.errorTimer) {
      clearTimeout(state.errorTimer)
      state.errorTimer = null
    }
  }

  function stopAllAudio() {
    cancelPendingSpeech()
    for (const a of [...activeAudios]) {
      if (!isControllableTtsAudio(a)) continue
      try {
        if (!a.paused) {
          a.pause()
          a.currentTime = 0
        }
      } catch {}
      activeAudios.delete(a)
    }
    cleanupOverlayAudio()
    state.speaking = false
    state.activeAudio = null
    state.audioElapsed = 0
    state.audioDuration = 0
    state.errorText = ''
    state.errorUntil = 0
    clearErrorTimer()
    render()
  }

  function setError(msg) {
    state.errorText = String(msg || '语音合成失败').slice(0, 80)
    state.errorUntil = Date.now() + 12000
    clearErrorTimer()
    state.errorTimer = setTimeout(() => {
      state.errorTimer = null
      if (Date.now() >= state.errorUntil) {
        state.errorText = ''
        render()
      }
    }, 12100)
    render()
  }

  function showToast(msg) {
    state.toastText = String(msg || '')
    if (state.toastTimer) clearTimeout(state.toastTimer)
    render()
    state.toastTimer = setTimeout(() => {
      state.toastTimer = null
      state.toastText = ''
      render()
    }, 1800)
  }

  function registerAudio(audio, isOwned = false) {
    if (!audio) return
    if (isOwned) ownedAudios.add(audio)
    if (!isControllableTtsAudio(audio)) return
    if (registeredAudios.has(audio)) {
      applyVolumeToAudio(audio)
      return
    }
    registeredAudios.add(audio)
    applyVolumeToAudio(audio)

    const onPlay = () => {
      if (!isControllableTtsAudio(audio)) return
      activeAudios.add(audio)
      applyVolumeToAudio(audio)
      const txt = extractTextFromTtsUrl(audio.currentSrc || audio.src || '')
      if (txt) state.lastSpokenText = txt
      state.activeAudio = audio
      state.speaking = true
      state.errorText = ''
      state.errorUntil = 0
      clearErrorTimer()
      render()
    }
    const onTime = () => {
      if (state.activeAudio === audio) {
        state.audioElapsed = audio.currentTime || 0
        state.audioDuration = Number.isFinite(audio.duration) ? audio.duration : 0
        updateVoiceBarProgress()
      }
    }
    const onStop = () => {
      activeAudios.delete(audio)
      if (state.activeAudio === audio) {
        state.activeAudio = activeAudios.size > 0 ? [...activeAudios][activeAudios.size - 1] : null
        state.speaking = !!state.activeAudio
        if (!state.speaking) {
          state.audioElapsed = 0
          state.audioDuration = 0
        }
        render()
      }
    }
    const onErr = () => {
      activeAudios.delete(audio)
      if (isControllableTtsAudio(audio)) {
        if (state.activeAudio === audio) state.activeAudio = null
        state.speaking = activeAudios.size > 0
        setError('音频播放失败，可点重试')
      }
    }

    audio.addEventListener('play', onPlay)
    audio.addEventListener('playing', onPlay)
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('loadedmetadata', onTime)
    audio.addEventListener('pause', onStop)
    audio.addEventListener('ended', onStop)
    audio.addEventListener('error', onErr)

    if (isOwned) {
      return () => {
        audio.removeEventListener('play', onPlay)
        audio.removeEventListener('playing', onPlay)
        audio.removeEventListener('timeupdate', onTime)
        audio.removeEventListener('loadedmetadata', onTime)
        audio.removeEventListener('pause', onStop)
        audio.removeEventListener('ended', onStop)
        audio.removeEventListener('error', onErr)
        activeAudios.delete(audio)
      }
    }
  }

  // Strictly scoped play() hook: only tracks explicit loopback TTS audio elements (ignores VRC/game/other media!)
  if (!HTMLAudioElement.prototype.__uiux01Patched) {
    const origPlay = HTMLAudioElement.prototype.play
    HTMLAudioElement.prototype.__uiux01Patched = true
    HTMLAudioElement.prototype.play = function (...args) {
      safeObserve(() => {
        if (isControllableTtsAudio(this)) registerAudio(this, false)
      })
      return origPlay.apply(this, args)
    }
  }

  document.addEventListener('play', (ev) => {
    if (ev.target instanceof HTMLAudioElement) {
      safeObserve(() => {
        if (isControllableTtsAudio(ev.target)) registerAudio(ev.target, false)
      })
    }
  }, true)

  // Strictly scoped, fail-safe fetch observer (exact origin + pathname + method; never alters app request/response)
  const origFetch = window.fetch.bind(window)
  if (!window.fetch.__uiux01Patched) {
    const wrappedFetch = function (input, init) {
      let kind = ''
      safeObserve(() => {
        if (!isOnOpencodeLive()) return
        const u = parseHttpUrl(input)
        if (!u) return
        const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
        if (u.origin === BRAIN_ORIGIN && u.pathname === '/tts' && (method === 'GET' || method === 'POST')) {
          kind = 'preparing'
          const txt = extractTextFromTtsUrl(u.href) || extractTextFromFetchBody(init)
          if (txt) state.lastSpokenText = txt
        } else if (u.origin === TTS_ORIGIN && u.pathname.startsWith('/tts') && (method === 'GET' || method === 'POST')) {
          kind = 'preparing'
        } else if (u.origin === 'http://127.0.0.1:8932' && method === 'POST' && !u.pathname.startsWith('/v1/speaker/status')) {
          kind = 'listening'
        } else if (u.origin === BRAIN_ORIGIN && method === 'POST' && (/^\/chat(\/|$)/.test(u.pathname) || /^\/session\/[^/]+\/(prompt_async|message)$/.test(u.pathname))) {
          kind = 'thinking'
        }
        if (kind) {
          state[`${kind}Count`]++
          render()
        }
      })

      const p = origFetch(input, init)
      if (kind) {
        let settled = false
        const settle = (errOrRes, isErr) => {
          if (settled) return
          settled = true
          safeObserve(() => {
            state[`${kind}Count`] = Math.max(0, state[`${kind}Count`] - 1)
            if (kind === 'preparing') {
              if (isErr) setError('无法连接语音服务')
              else if (errOrRes && errOrRes.status >= 400) setError(`TTS 返回 ${errOrRes.status}`)
            }
            render()
          })
        }
        p.then(
          (res) => settle(res, false),
          () => settle(null, true)
        )
      }
      return p
    }
    wrappedFetch.__uiux01Patched = true
    window.fetch = wrappedFetch
  }

  // Observe mic tracks safely with readyState pruning (handles JS track.stop() without needing ended event!)
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function' && !navigator.mediaDevices.getUserMedia.__uiux01Patched) {
    const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    const wrappedGum = function (constraints) {
      const p = origGum(constraints)
      if (constraints && constraints.audio) {
        p.then((stream) => {
          safeObserve(() => {
            const tracks = stream && typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : []
            for (const t of tracks) {
              if (t && t.readyState === 'live') {
                activeMicTracks.add(t)
                t.addEventListener('ended', () => {
                  safeObserve(() => {
                    if (pruneMicTracks()) render()
                  })
                }, { once: true })
              }
            }
            if (pruneMicTracks()) render()
          })
        }, () => {})
      }
      return p
    }
    wrappedGum.__uiux01Patched = true
    navigator.mediaDevices.getUserMedia = wrappedGum
  }

  // Direct /tts playback with AbortController + generationId + single finally settlement (zero Brain tokens!)
  async function speakDirect(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim()
    if (!clean) return
    stopAllAudio()

    const generation = ++speechGeneration
    const controller = new AbortController()
    speechController = controller

    state.lastSpokenText = clean
    pendingOverlayTts++
    state.voiceBarPinned = true
    render()

    try {
      const res = await origFetch(`${BRAIN_BASE}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify({
          text: clean.slice(0, 600),
          channel: 'studio',
          voice: 'tribbie',
        }),
      })
      if (generation !== speechGeneration) return
      if (!res.ok) {
        setError(`语音合成失败 (${res.status})`)
        return
      }
      const blob = await res.blob()
      if (generation !== speechGeneration) return
      if (!blob || blob.size < 200) {
        setError('返回音频为空，可重试')
        return
      }
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      state.overlayBlobUrl = url
      state.overlayAudio = audio
      const detach = registerAudio(audio, true)
      const onEnd = () => {
        if (state.overlayAudio === audio) cleanupOverlayAudio()
      }
      audio.addEventListener('ended', onEnd, { once: true })
      state.overlayCleanup = () => {
        audio.removeEventListener('ended', onEnd)
        if (detach) detach()
      }
      if (generation !== speechGeneration) {
        cleanupOverlayAudio()
        return
      }
      await audio.play()
    } catch (err) {
      if (err && err.name === 'AbortError') return
      if (generation !== speechGeneration) return
      cleanupOverlayAudio()
      setError('语音服务暂不可用')
    } finally {
      pendingOverlayTts = Math.max(0, pendingOverlayTts - 1)
      if (speechController === controller) speechController = null
      render()
    }
  }

  // Read-only health fetch (strict timeout covering r.json(), schema validation, in-flight dedup, NO /qq/sessions!)
  async function fetchJsonStrict(url, timeoutMs = 3000) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const r = await origFetch(url, {
        signal: ctrl.signal,
        credentials: 'omit',
        redirect: 'error',
      })
      if (!r.ok) return { ok: false, status: r.status }
      const data = await r.json()
      if (!data || typeof data !== 'object' || data.ok !== true) {
        return { ok: false, status: r.status }
      }
      return { ok: true, data }
    } catch {
      return { ok: false, status: 0 }
    } finally {
      clearTimeout(timer)
    }
  }

  function fetchSystemStatus(force = false) {
    const now = Date.now()
    if (!force && state.statusCache && now - state.statusCacheAt < 5000) {
      return Promise.resolve(state.statusCache)
    }
    if (inFlightStatusPromise) return inFlightStatusPromise

    state.statusLoading = true
    updatePopoverContent()

    inFlightStatusPromise = Promise.all([
      fetchJsonStrict(BRAIN_HEALTH_URL),
      fetchJsonStrict(TTS_HEALTH_URL),
    ]).then(([brain, tts]) => {
      const brainData = brain.ok ? brain.data : null
      const ttsData = tts.ok ? tts.data : null
      state.statusCache = {
        brainOk: !!brain.ok,
        model: brainData && typeof brainData.model === 'string' ? brainData.model.slice(0, 80) : '',
        uptime: brainData && brainData.uptime != null ? fmtUptime(brainData.uptime) : '—',
        ttsOk: !!tts.ok,
        ttsBackend: ttsData && typeof ttsData.backend === 'string' ? ttsData.backend.slice(0, 40) : '',
        ttsCache: ttsData && Number.isFinite(ttsData?.cache?.tracked) ? ttsData.cache.tracked : null,
        checkedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      }
      state.statusCacheAt = Date.now()
      return state.statusCache
    }).finally(() => {
      inFlightStatusPromise = null
      state.statusLoading = false
      updatePopoverContent()
    })
    return inFlightStatusPromise
  }

  // Scoped styles matching "清透海蓝"
  const style = document.createElement('style')
  style.id = 'uiux01-style'
  style.textContent = `
    #uiux01-root {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 95;
      font-family: "Microsoft YaHei UI", "PingFang SC", system-ui, -apple-system, sans-serif;
      color: #22354f;
    }
    #uiux01-root.uiux01-hidden { display: none !important; }
    .uiux01-pill {
      pointer-events: auto;
      position: fixed;
      height: 30px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 0 11px;
      border-radius: 9999px;
      border: 1px solid #d5e1f0;
      background: rgba(255, 255, 255, 0.88);
      color: #365070;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      white-space: nowrap;
      box-shadow: 0 2px 8px rgba(17, 58, 125, 0.07);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      cursor: pointer;
      transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.12s ease;
      user-select: none;
    }
    .uiux01-pill:hover { background: rgba(255, 255, 255, 0.98); border-color: #b7cde8; color: #122645; }
    .uiux01-pill:active { transform: scale(0.97); }
    .uiux01-dot { width: 7px; height: 7px; border-radius: 9999px; flex-shrink: 0; background: #14b886; }
    .uiux01-dot[data-state="thinking"] { background: #3b82f6; animation: uiux01-pulse 1.3s ease-in-out infinite; }
    .uiux01-dot[data-state="listening"] { background: #0ea5e9; animation: uiux01-pulse 1.0s ease-in-out infinite; }
    .uiux01-dot[data-state="preparing"] { background: #f59e0b; animation: uiux01-pulse 0.9s ease-in-out infinite; }
    .uiux01-dot[data-state="speaking"] { background: #1d5fb8; animation: uiux01-pulse 0.75s ease-in-out infinite; }
    .uiux01-dot[data-state="error"] { background: #e11d48; }
    @keyframes uiux01-pulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.32); opacity: 0.65; } }
    .uiux01-pill[data-state="error"] { border-color: #fecdd3; background: rgba(255, 241, 242, 0.95); color: #be123c; }
    .uiux01-pill[data-state="speaking"] { border-color: #9ec5f7; background: rgba(238, 245, 255, 0.96); color: #1d5fb8; }
    .uiux01-popover {
      pointer-events: auto;
      position: fixed;
      width: 268px;
      border-radius: 14px;
      border: 1px solid #d5e1f0;
      background: rgba(255, 255, 255, 0.97);
      box-shadow: 0 12px 30px rgba(17, 58, 125, 0.14);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      padding: 12px 13px;
      font-size: 12px;
      color: #22354f;
      z-index: 98;
    }
    .uiux01-popover-head {
      display: flex; align-items: center; justify-content: space-between;
      padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid #edf2f8;
      font-weight: 700; color: #16243b; font-size: 12.5px;
    }
    .uiux01-pop-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; }
    .uiux01-pop-label { color: #647a98; font-size: 11.5px; }
    .uiux01-pop-val { font-weight: 600; color: #193152; font-size: 11.5px; display: inline-flex; align-items: center; gap: 5px; max-width: 155px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .uiux01-badge-ok { color: #0f766e; }
    .uiux01-badge-bad { color: #be123c; }
    .uiux01-mini-btn {
      border: 1px solid #d5e1f0; background: #f5f8fd; color: #365070;
      border-radius: 8px; padding: 2px 8px; font-size: 11px; font-weight: 500; cursor: pointer;
    }
    .uiux01-mini-btn:hover:not(:disabled) { background: #e8f1fd; border-color: #aac8f0; color: #1d5fb8; }
    .uiux01-mini-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .uiux01-voicebar {
      pointer-events: auto;
      position: fixed;
      display: inline-flex; align-items: center; gap: 9px;
      padding: 7px 12px; border-radius: 9999px;
      border: 1px solid #d5e1f0; background: rgba(255, 255, 255, 0.95);
      box-shadow: 0 8px 24px rgba(17, 58, 125, 0.12);
      backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
      font-size: 11.5px; color: #22354f; z-index: 96;
      max-width: min(560px, calc(100vw - 380px));
    }
    .uiux01-voicebar.uiux01-vb-compact { max-width: min(560px, calc(100vw - 40px)); }
    .uiux01-vb-progress { width: 68px; height: 4px; border-radius: 9999px; background: #e2ebf7; overflow: hidden; flex-shrink: 0; }
    .uiux01-vb-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #3b82f6, #1d5fb8); border-radius: 9999px; transition: width 0.15s linear; }
    .uiux01-vb-slider { width: 66px; accent-color: #1d5fb8; cursor: pointer; }
    .uiux01-vb-time { font-variant-numeric: tabular-nums; color: #647a98; font-size: 11px; min-width: 62px; text-align: center; }
    .uiux01-toast {
      pointer-events: none; position: fixed; left: 50%; transform: translateX(-50%); bottom: 122px;
      padding: 5px 12px; border-radius: 9999px; background: rgba(22, 36, 59, 0.88);
      color: #ffffff; font-size: 11.5px; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18); z-index: 120;
    }
    .uiux01-msg-host { position: relative; }
    .uiux01-msg-actions {
      position: absolute; top: 6px; right: 6px; display: inline-flex; align-items: center; gap: 3px;
      padding: 2px 4px; border-radius: 8px; border: 1px solid #d5e1f0;
      background: rgba(255, 255, 255, 0.97); box-shadow: 0 2px 8px rgba(17, 58, 125, 0.08);
      opacity: 0; pointer-events: none; transition: opacity 0.14s ease; z-index: 5;
    }
    .uiux01-msg-host:hover .uiux01-msg-actions,
    .uiux01-msg-host:focus-within .uiux01-msg-actions { opacity: 1; pointer-events: auto; }
    .uiux01-act-btn {
      border: none; background: transparent; color: #365070;
      font-size: 10.5px; font-weight: 600; padding: 2px 5px; border-radius: 5px; cursor: pointer; line-height: 1.2;
    }
    .uiux01-act-btn:hover { background: #e8f1fd; color: #1d5fb8; }
    .uiux01-compact-btn { font-size: 11.5px; padding: 0 10px; }
    .uiux01-vol-trigger { font-size: 11.5px; padding: 0 10px; gap: 4px; font-variant-numeric: tabular-nums; line-height: 1; }
    .uiux01-vol-icon { font-size: 11px; line-height: 1; display: inline-flex; align-items: center; }
  `
  document.head.appendChild(style)

  const root = document.createElement('div')
  root.id = 'uiux01-root'

  // Status pill
  const statusPill = document.createElement('button')
  statusPill.type = 'button'
  statusPill.id = 'uiux01-status-pill'
  statusPill.className = 'uiux01-pill'
  statusPill.title = '查看系统状态（点击展开/收起）'
  statusPill.innerHTML = '<span class="uiux01-dot" data-state="idle"></span><span class="uiux01-status-label">在陪你</span>'
  const statusDot = statusPill.querySelector('.uiux01-dot')
  const statusLabel = statusPill.querySelector('.uiux01-status-label')
  statusPill.addEventListener('click', (e) => {
    e.stopPropagation()
    state.popoverOpen = !state.popoverOpen
    render()
    if (state.popoverOpen) void fetchSystemStatus(true)
  })
  root.appendChild(statusPill)

  // Volume trigger
  const volTrigger = document.createElement('button')
  volTrigger.type = 'button'
  volTrigger.id = 'uiux01-vol-trigger'
  volTrigger.className = 'uiux01-pill uiux01-vol-trigger'
  volTrigger.title = '打开/收起语音控制条（仅控制大肥鱼 TTS）'
  volTrigger.innerHTML = '<span class="uiux01-vol-icon">🔊</span><span class="uiux01-vol-pct">85%</span>'
  const volIcon = volTrigger.querySelector('.uiux01-vol-icon')
  const volPct = volTrigger.querySelector('.uiux01-vol-pct')
  volTrigger.addEventListener('click', (e) => {
    e.stopPropagation()
    state.voiceBarPinned = !state.voiceBarPinned
    render()
  })
  root.appendChild(volTrigger)

  // Pure-companion toggle
  const compactPill = document.createElement('button')
  compactPill.type = 'button'
  compactPill.id = 'uiux01-compact-pill'
  compactPill.className = 'uiux01-pill uiux01-compact-btn'
  compactPill.title = '切换纯净陪伴模式（收起/展开右侧对话栏，自动记忆）'
  compactPill.textContent = '收起'
  compactPill.addEventListener('click', (e) => {
    e.stopPropagation()
    const nativeBtn = findSidebarToggleButton()
    if (!nativeBtn) {
      showToast('未找到侧栏切换按钮')
      return
    }
    const willCompact = isSidebarCurrentlyOpen()
    saveCompact(willCompact)
    state.compactDesired = willCompact
    setTextIfChanged(compactPill, willCompact ? '展开' : '收起')
    nativeBtn.click()
    requestAnimationFrame(() => requestAnimationFrame(() => {
      positionElements()
      render()
    }))
    setTimeout(() => {
      positionElements()
      render()
    }, 150)
  })
  root.appendChild(compactPill)

  // Popover DOM built ONCE — all dynamic values strictly updated via textContent (zero XSS, zero Observer loop!)
  const popover = document.createElement('div')
  popover.id = 'uiux01-popover'
  popover.className = 'uiux01-popover'
  popover.style.display = 'none'
  popover.innerHTML = `
    <div class="uiux01-popover-head">
      <span>大肥鱼状态面板</span>
      <button type="button" class="uiux01-mini-btn" id="uiux01-pop-refresh">刷新</button>
    </div>
    <div class="uiux01-pop-row">
      <span class="uiux01-pop-label">当前状态</span>
      <span class="uiux01-pop-val"><span class="uiux01-dot" id="uiux01-pop-dot" data-state="idle"></span><span id="uiux01-pop-status">在陪你</span></span>
    </div>
    <div class="uiux01-pop-row">
      <span class="uiux01-pop-label">大脑服务 (18810)</span>
      <span class="uiux01-pop-val" id="uiux01-pop-brain">—</span>
    </div>
    <div class="uiux01-pop-row">
      <span class="uiux01-pop-label">当前模型</span>
      <span class="uiux01-pop-val" id="uiux01-pop-model">—</span>
    </div>
    <div class="uiux01-pop-row">
      <span class="uiux01-pop-label">运行时长</span>
      <span class="uiux01-pop-val" id="uiux01-pop-uptime">—</span>
    </div>
    <div class="uiux01-pop-row">
      <span class="uiux01-pop-label">语音引擎 (8931)</span>
      <span class="uiux01-pop-val" id="uiux01-pop-tts">—</span>
    </div>
    <div class="uiux01-pop-row">
      <span class="uiux01-pop-label">语音缓存</span>
      <span class="uiux01-pop-val" id="uiux01-pop-cache">—</span>
    </div>
    <div class="uiux01-pop-row" style="padding-top:6px;margin-top:4px;border-top:1px solid #edf2f8;">
      <span class="uiux01-pop-label">上次检查</span>
      <span class="uiux01-pop-val" id="uiux01-pop-checked" style="color:#7a8da8;font-weight:500;">—</span>
    </div>
  `
  const popRefs = {
    refreshBtn: popover.querySelector('#uiux01-pop-refresh'),
    dot: popover.querySelector('#uiux01-pop-dot'),
    status: popover.querySelector('#uiux01-pop-status'),
    brain: popover.querySelector('#uiux01-pop-brain'),
    model: popover.querySelector('#uiux01-pop-model'),
    uptime: popover.querySelector('#uiux01-pop-uptime'),
    tts: popover.querySelector('#uiux01-pop-tts'),
    cache: popover.querySelector('#uiux01-pop-cache'),
    checked: popover.querySelector('#uiux01-pop-checked'),
  }
  popRefs.refreshBtn.addEventListener('click', (ev) => {
    ev.stopPropagation()
    void fetchSystemStatus(true)
  })
  popover.addEventListener('click', (e) => e.stopPropagation())
  root.appendChild(popover)

  // Voice control bar
  const voiceBar = document.createElement('div')
  voiceBar.id = 'uiux01-voicebar'
  voiceBar.className = 'uiux01-voicebar'
  voiceBar.style.display = 'none'
  voiceBar.innerHTML = `
    <span class="uiux01-dot" id="uiux01-vb-dot" data-state="idle"></span>
    <span id="uiux01-vb-label" style="font-weight:600;color:#193152;white-space:nowrap;">语音就绪</span>
    <div class="uiux01-vb-progress"><div class="uiux01-vb-fill" id="uiux01-vb-fill"></div></div>
    <span class="uiux01-vb-time" id="uiux01-vb-time">0:00 / 0:00</span>
    <input type="range" min="0" max="100" class="uiux01-vb-slider" id="uiux01-vb-slider" title="大肥鱼 TTS 音量（自动记忆）" />
    <span id="uiux01-vb-voltxt" style="font-variant-numeric:tabular-nums;min-width:32px;color:#365070;">85%</span>
    <button type="button" class="uiux01-mini-btn" id="uiux01-vb-stop" title="停止当前朗读（取消未返回请求）">停止</button>
    <button type="button" class="uiux01-mini-btn" id="uiux01-vb-retry" title="重新合成并播放上一句（不消耗大脑Token）">重试</button>
    <button type="button" class="uiux01-act-btn" id="uiux01-vb-close" title="收起控制条" style="font-size:13px;padding:0 4px;">×</button>
  `
  const vbRefs = {
    dot: voiceBar.querySelector('#uiux01-vb-dot'),
    label: voiceBar.querySelector('#uiux01-vb-label'),
    fill: voiceBar.querySelector('#uiux01-vb-fill'),
    time: voiceBar.querySelector('#uiux01-vb-time'),
    slider: voiceBar.querySelector('#uiux01-vb-slider'),
    voltxt: voiceBar.querySelector('#uiux01-vb-voltxt'),
    stop: voiceBar.querySelector('#uiux01-vb-stop'),
    retry: voiceBar.querySelector('#uiux01-vb-retry'),
    close: voiceBar.querySelector('#uiux01-vb-close'),
  }
  vbRefs.slider.value = String(Math.round(state.volume * 100))
  vbRefs.slider.addEventListener('input', () => {
    state.volume = clampVol(Number(vbRefs.slider.value) / 100)
    saveVolume(state.volume)
    applyVolumeToActive()
    render()
  })
  vbRefs.stop.addEventListener('click', () => stopAllAudio())
  vbRefs.retry.addEventListener('click', () => {
    if (state.lastSpokenText) void speakDirect(state.lastSpokenText)
    else showToast('暂无可重试的上一句')
  })
  vbRefs.close.addEventListener('click', () => {
    state.voiceBarPinned = false
    render()
  })
  root.appendChild(voiceBar)

  // Toast
  const toastEl = document.createElement('div')
  toastEl.id = 'uiux01-toast'
  toastEl.className = 'uiux01-toast'
  toastEl.style.display = 'none'
  root.appendChild(toastEl)

  document.body.appendChild(root)

  document.addEventListener('click', () => {
    if (state.popoverOpen) {
      state.popoverOpen = false
      render()
    }
  })

  function updatePopoverContent() {
    if (!state.popoverOpen) return
    diag.popoverUpdateCount++
    const st = computeStatus()
    const c = state.statusCache
    const loading = state.statusLoading

    popRefs.refreshBtn.disabled = loading
    setTextIfChanged(popRefs.refreshBtn, loading ? '刷新中…' : '刷新')
    setAttrIfChanged(popRefs.dot, 'data-state', st.key)
    setTextIfChanged(popRefs.status, st.label)

    if (!c) {
      setTextIfChanged(popRefs.brain, loading ? '检测中…' : '—')
      setTextIfChanged(popRefs.model, '—')
      setTextIfChanged(popRefs.uptime, '—')
      setTextIfChanged(popRefs.tts, loading ? '检测中…' : '—')
      setTextIfChanged(popRefs.cache, '—')
      setTextIfChanged(popRefs.checked, '—')
      popRefs.brain.className = 'uiux01-pop-val'
      popRefs.tts.className = 'uiux01-pop-val'
      return
    }
    setTextIfChanged(popRefs.brain, c.brainOk ? '在线' : '离线')
    popRefs.brain.className = `uiux01-pop-val ${c.brainOk ? 'uiux01-badge-ok' : 'uiux01-badge-bad'}`
    setTextIfChanged(popRefs.model, c.model || '—')
    setTextIfChanged(popRefs.uptime, c.uptime || '—')
    setTextIfChanged(popRefs.tts, c.ttsOk ? `在线 (${c.ttsBackend || 'gsv'})` : '离线')
    popRefs.tts.className = `uiux01-pop-val ${c.ttsOk ? 'uiux01-badge-ok' : 'uiux01-badge-bad'}`
    setTextIfChanged(popRefs.cache, c.ttsCache != null ? `${c.ttsCache} 条` : '—')
    setTextIfChanged(popRefs.checked, c.checkedAt || '—')
  }

  function updateVoiceBarProgress() {
    const dur = state.audioDuration > 0 ? state.audioDuration : 0
    const cur = state.audioElapsed > 0 ? state.audioElapsed : 0
    const pct = dur > 0 ? Math.min(100, Math.round((cur / dur) * 100)) : (state.speaking ? 35 : 0)
    const widthVal = `${pct}%`
    if (vbRefs.fill.style.width !== widthVal) vbRefs.fill.style.width = widthVal
    setTextIfChanged(vbRefs.time, dur > 0 ? `${fmtTime(cur)} / ${fmtTime(dur)}` : (state.speaking ? `${fmtTime(cur)} / —` : '0:00 / 0:00'))
  }

  function positionElements() {
    const visible = isOnOpencodeLive()
    state.stageVisible = visible
    root.classList.toggle('uiux01-hidden', !visible)
    if (!visible) return

    const gaze = findGazeButton()
    const gRect = gaze ? gaze.getBoundingClientRect() : { left: 16, right: 102, top: 58 }
    const pillTop = Math.round(gRect.top)
    const statusLeft = Math.round(gRect.right + 8)
    statusPill.style.top = `${pillTop}px`
    statusPill.style.left = `${statusLeft}px`

    const sRect = statusPill.getBoundingClientRect()
    volTrigger.style.top = `${pillTop}px`
    volTrigger.style.left = `${Math.round((sRect.right || statusLeft + 80) + 6)}px`

    const themeBtn = findThemeButton()
    const tRect = themeBtn ? themeBtn.getBoundingClientRect() : { left: 567, top: 58 }
    compactPill.style.top = `${Math.round(tRect.top)}px`
    const cWidth = compactPill.getBoundingClientRect().width || 52
    compactPill.style.left = `${Math.max(260, Math.round(tRect.left - cWidth - 8))}px`

    if (state.popoverOpen) {
      popover.style.top = `${pillTop + 36}px`
      popover.style.left = `${Math.max(12, Math.min(window.innerWidth - 280, Math.round(gRect.left)))}px`
    }

    const composer = findComposerBar()
    if (composer) {
      const cr = composer.getBoundingClientRect()
      voiceBar.style.left = `${Math.round(cr.left + cr.width / 2)}px`
      voiceBar.style.transform = 'translateX(-50%)'
      voiceBar.style.bottom = `${Math.round(window.innerHeight - cr.top + 10)}px`
      voiceBar.classList.toggle('uiux01-vb-compact', !isSidebarCurrentlyOpen())
    } else {
      voiceBar.style.left = '50%'
      voiceBar.style.transform = 'translateX(-50%)'
      voiceBar.style.bottom = '78px'
    }
  }

  function render() {
    diag.renderCount++
    const st = computeStatus()
    setAttrIfChanged(statusDot, 'data-state', st.key)
    setTextIfChanged(statusLabel, st.label)
    setAttrIfChanged(statusPill, 'data-state', st.key)

    const pct = Math.round(state.volume * 100)
    setTextIfChanged(volIcon, pct === 0 ? '🔇' : (pct < 50 ? '🔉' : '🔊'))
    setTextIfChanged(volPct, `${pct}%`)
    setTextIfChanged(compactPill, isSidebarCurrentlyOpen() ? '收起' : '展开')

    const nextPopDisp = state.popoverOpen ? 'block' : 'none'
    if (popover.style.display !== nextPopDisp) popover.style.display = nextPopDisp
    if (state.popoverOpen) updatePopoverContent()

    const showVb = state.voiceBarPinned || state.speaking || state.preparingCount > 0 || pendingOverlayTts > 0 || (state.errorText && Date.now() < state.errorUntil)
    const nextVbDisp = showVb ? 'inline-flex' : 'none'
    if (voiceBar.style.display !== nextVbDisp) voiceBar.style.display = nextVbDisp
    if (showVb) {
      setAttrIfChanged(vbRefs.dot, 'data-state', st.key)
      setTextIfChanged(
        vbRefs.label,
        st.key === 'error'
          ? (state.errorText || '语音出错')
          : st.key === 'speaking'
            ? '正在播放'
            : st.key === 'preparing'
              ? '合成中…'
              : '语音控制'
      )
      setTextIfChanged(vbRefs.voltxt, `${pct}%`)
      if (document.activeElement !== vbRefs.slider && vbRefs.slider.value !== String(pct)) {
        vbRefs.slider.value = String(pct)
      }
      vbRefs.retry.disabled = !state.lastSpokenText
      updateVoiceBarProgress()
    }

    const nextToastDisp = state.toastText ? 'block' : 'none'
    if (toastEl.style.display !== nextToastDisp) toastEl.style.display = nextToastDisp
    setTextIfChanged(toastEl, state.toastText)

    positionElements()
  }

  // Hover quick actions on assistant messages — reads current .md-body dynamically at click time (never stale closure!)
  function decorateAssistantMessages() {
    const feed = document.querySelector('.opencode-page aside .overflow-y-auto')
    if (!feed) return
    for (const card of feed.children) {
      if (!(card instanceof HTMLElement)) continue
      if (card.querySelector('.uiux01-msg-actions')) continue
      const cls = typeof card.className === 'string' ? card.className : ''
      const isAssistant = cls.includes('e4ecf7') || (!!card.querySelector('.text-\\[\\#1d5fb8\\]') && !cls.includes('c9dffb') && !cls.includes('f7cdd8'))
      if (!isAssistant) continue
      const bodyEl = card.querySelector('.md-body')
      if (!bodyEl || !(bodyEl.textContent || '').trim()) continue

      const getCurrentText = () => {
        const cur = card.querySelector('.md-body')
        return cur ? (cur.innerText || cur.textContent || '').trim() : ''
      }

      card.classList.add('uiux01-msg-host')
      const bar = document.createElement('div')
      bar.className = 'uiux01-msg-actions'

      const btnSpeak = document.createElement('button')
      btnSpeak.type = 'button'
      btnSpeak.className = 'uiux01-act-btn'
      btnSpeak.textContent = '朗读'
      btnSpeak.title = '直接调用本地语音朗读（不消耗大脑Token）'
      btnSpeak.addEventListener('click', (e) => {
        e.stopPropagation()
        const t = getCurrentText()
        if (t) void speakDirect(t)
      })

      const btnCopy = document.createElement('button')
      btnCopy.type = 'button'
      btnCopy.className = 'uiux01-act-btn'
      btnCopy.textContent = '复制'
      btnCopy.title = '复制这段话'
      btnCopy.addEventListener('click', (e) => {
        e.stopPropagation()
        const t = getCurrentText()
        if (!t) return
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(t).then(() => showToast('已复制到剪贴板'), () => showToast('复制失败'))
        } else {
          showToast('当前环境不支持自动复制')
        }
      })

      const btnQuote = document.createElement('button')
      btnQuote.type = 'button'
      btnQuote.className = 'uiux01-act-btn'
      btnQuote.textContent = '引用'
      btnQuote.title = '引用到输入框'
      btnQuote.addEventListener('click', (e) => {
        e.stopPropagation()
        const inp = findComposerInput()
        if (!inp) return
        const t = getCurrentText()
        if (!t) return
        const snippet = t.replace(/\s+/g, ' ').slice(0, 80)
        const next = `「${snippet}」 `
        setNativeInputValue(inp, inp.value ? `${inp.value} ${next}` : next)
        inp.focus()
        showToast('已引用到输入框')
      })

      bar.appendChild(btnSpeak)
      bar.appendChild(btnCopy)
      bar.appendChild(btnQuote)
      card.appendChild(bar)
    }
  }

  function maybeApplyInitialCompact() {
    if (state.compactAppliedOnce) return
    if (!isOnOpencodeLive()) return
    const btn = findSidebarToggleButton()
    if (!btn) return
    state.compactAppliedOnce = true
    if (state.compactDesired && isSidebarCurrentlyOpen()) {
      btn.click()
      setTimeout(render, 80)
    }
  }

  function isIgnoredMutation(record) {
    const el = record.target instanceof Element ? record.target : record.target?.parentElement
    if (!el) return false
    return !!el.closest('#uiux01-root') || !!el.closest('[data-uiux02-injected]')
  }

  let moTimer = null
  const observer = new MutationObserver((records) => {
    diag.observerCallbackCount++
    if (records.every(isIgnoredMutation)) return
    if (moTimer) return
    moTimer = setTimeout(() => {
      moTimer = null
      safeObserve(() => {
        maybeApplyInitialCompact()
        if (isOnOpencodeLive()) decorateAssistantMessages()
        pruneMicTracks()
        render()
      })
    }, 150)
  })
  observer.observe(document.body, { childList: true, subtree: true })

  let rafPos = 0
  const schedulePosition = () => {
    if (rafPos) return
    rafPos = requestAnimationFrame(() => {
      rafPos = 0
      safeObserve(() => positionElements())
    })
  }
  window.addEventListener('resize', schedulePosition)
  window.addEventListener('hashchange', () => {
    state.popoverOpen = false
    render()
  })

  // Low-frequency housekeeping (checks mic readyState + route visibility; zero innerHTML churn!)
  setInterval(() => {
    safeObserve(() => {
      const micChanged = pruneMicTracks()
      const vis = isOnOpencodeLive()
      if (micChanged || vis !== state.stageVisible) {
        render()
      } else if (vis) {
        positionElements()
      }
    })
  }, 2000)

  // Minimal public interface for verification & diagnostics
  window.__airiUiUx01 = {
    version: '1.1.0-uiux03',
    getState: () => ({
      status: computeStatus(),
      volume: state.volume,
      compact: !isSidebarCurrentlyOpen(),
      stageVisible: state.stageVisible,
      popoverOpen: state.popoverOpen,
      hasLastSpokenText: !!state.lastSpokenText,
      activeAudioCount: activeAudios.size,
      pendingTtsCount: pendingOverlayTts + state.preparingCount,
      activeMicTrackCount: activeMicTracks.size,
    }),
    getDiagnostics: () => ({
      ...diag,
      activeAudioCount: activeAudios.size,
      pendingTtsCount: pendingOverlayTts + state.preparingCount,
      activeMicTrackCount: activeMicTracks.size,
    }),
    openPopover: () => { state.popoverOpen = true; render(); return fetchSystemStatus(true) },
    closePopover: () => { state.popoverOpen = false; render() },
    toggleVoiceBar: (on) => { state.voiceBarPinned = typeof on === 'boolean' ? on : !state.voiceBarPinned; render() },
    toggleCompact: () => compactPill.click(),
    speakDirect,
    stopAudio: () => stopAllAudio(),
    refreshStatus: (force = true) => fetchSystemStatus(force),
    // Read-only test hook for verifying owned audio registration/cleanup without touching app media
    _testTrackOwnedAudio: (audio) => registerAudio(audio, true),
    _testInjectStatusCache: (cache) => { state.statusCache = cache; state.statusCacheAt = Date.now(); updatePopoverContent() },
  }

  setTimeout(() => {
    safeObserve(() => {
      maybeApplyInitialCompact()
      decorateAssistantMessages()
      render()
    })
  }, 250)
})()
