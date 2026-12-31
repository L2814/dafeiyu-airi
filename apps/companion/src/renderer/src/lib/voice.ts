import { ref } from 'vue'
import { getCompanionBrainUrl } from './brain'

/** True while her voice is actually coming out of the speakers. */
export const speaking = ref(false)
/** 0..1 mouth opening, driven by the loudness of the playing audio. */
export const mouthLevel = ref(0)
/** Real playback/synthesis lifecycle for UI-UX-01 status capsule & voice bar. */
export type VoicePhase = 'idle' | 'synthesizing' | 'playing' | 'error'
export const voicePhase = ref<VoicePhase>('idle')
export const voiceError = ref('')
export const voiceProgress = ref<{ currentSec: number, durationSec: number }>({ currentSec: 0, durationSec: 0 })

function loadInitialVolume(): number {
  try {
    const raw = localStorage.getItem('companion/voice-level')
    if (raw !== null) {
      const n = Number(raw)
      if (Number.isFinite(n)) return Math.min(1, Math.max(0, n))
    }
    if (localStorage.getItem('companion/voice-volume') === 'mute') return 0
  }
  catch {}
  return 1
}

export const voiceVolume = ref<number>(loadInitialVolume())

let audio: HTMLAudioElement | null = null
let ctx: AudioContext | null = null
let raf = 0
let objectUrl: string | null = null
let speechCounter = 0
let speechGen = 0
let activeAbort: AbortController | null = null
let activeSpeechId: string | null = null
let activeSpeechSeq = 0
let lastMilltinaPushMs = 0

export const MAX_SPEAK_CHARS = 1200
export const lastVoiceMetrics = ref<{
  mode: 'stream' | 'blob-fallback' | 'none'
  firstAudioMs: number | null
  totalMs: number | null
  interrupted: boolean
}>({ mode: 'none', firstAudioMs: null, totalMs: null, interrupted: false })

function buildTtsStreamUrl(text: string, voice?: string): string {
  const params = new URLSearchParams({ text })
  if (voice) params.set('voice', voice)
  return `${getCompanionBrainUrl()}/tts?${params.toString()}`
}

async function attachAndPlay(
  el: HTMLAudioElement,
  gen: number,
  startedAt: number,
  mode: 'stream' | 'blob-fallback',
) {
  if (gen !== speechGen) {
    el.pause()
    el.src = ''
    return
  }
  el.volume = localStorage.getItem('companion/voice-volume') === 'mute' ? 0 : voiceVolume.value
  el.addEventListener('timeupdate', () => {
    if (gen !== speechGen || audio !== el) return
    voiceProgress.value = {
      currentSec: Number.isFinite(el.currentTime) ? el.currentTime : 0,
      durationSec: Number.isFinite(el.duration) ? el.duration : 0,
    }
  })
  el.addEventListener('playing', () => {
    if (gen !== speechGen || audio !== el) {
      el.pause()
      el.src = ''
      return
    }
    if (lastVoiceMetrics.value.firstAudioMs === null) {
      lastVoiceMetrics.value = {
        ...lastVoiceMetrics.value,
        mode,
        firstAudioMs: Math.round(performance.now() - startedAt),
      }
    }
    speaking.value = true
    voicePhase.value = 'playing'
  }, { once: true })
  el.addEventListener('ended', () => {
    if (gen !== speechGen) return
    lastVoiceMetrics.value = {
      ...lastVoiceMetrics.value,
      totalMs: Math.round(performance.now() - startedAt),
    }
    stopSpeaking('stop')
  }, { once: true })

  audio = el
  ctx = ctx ?? new AudioContext()
  if (ctx.state === 'suspended')
    await ctx.resume()
  if (gen !== speechGen) {
    el.pause()
    el.src = ''
    return
  }
  const src = ctx.createMediaElementSource(el)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.72
  src.connect(analyser)
  analyser.connect(ctx.destination)
  activeSpeechId = `voice-${Date.now()}-${++speechCounter}`
  activeSpeechSeq = 0
  lastMilltinaPushMs = 0
  pushMilltinaSpeech('start', activeSpeechId, 0, 0)
  speaking.value = true
  voicePhase.value = 'playing'
  animate(analyser, ctx.sampleRate)
  await el.play()
  if (gen !== speechGen) {
    el.pause()
    el.src = ''
  }
}

/**
 * Ask the local brain to synthesize `text` and stream-play it directly so the first
 * PCM frames play while GPT-SoVITS is still generating the rest of the sentence.
 * Falls back to buffered POST /tts only if streaming fails before any audio played.
 * Every step is guarded by `speechGen` + `AbortController` so stale audio can NEVER resurrect.
 */
export async function speak(text: string, voice?: string) {
  const clean = text.trim()
  if (!clean)
    return
  stopSpeaking('cancel')
  const gen = ++speechGen
  const startedAt = performance.now()
  const clipped = clean.slice(0, MAX_SPEAK_CHARS)
  voicePhase.value = 'synthesizing'
  voiceError.value = ''
  voiceProgress.value = { currentSec: 0, durationSec: 0 }
  lastVoiceMetrics.value = { mode: 'stream', firstAudioMs: null, totalMs: null, interrupted: false }

  try {
    // Primary path: direct GET streaming (matches opencode.vue:785-801; saves ~3s on long lines).
    const streamAudio = new Audio()
    streamAudio.crossOrigin = 'anonymous'
    streamAudio.preload = 'auto'
    streamAudio.src = buildTtsStreamUrl(clipped, voice)
    try {
      await attachAndPlay(streamAudio, gen, startedAt, 'stream')
      return
    }
    catch (streamErr) {
      if (gen !== speechGen) return
      // Clean up failed stream element before fallback (only if nothing started playing).
      if (streamAudio.currentTime > 0) throw streamErr
      streamAudio.pause()
      streamAudio.src = ''
      if (audio === streamAudio) audio = null
      stopAnimation()
    }

    // Fallback path: buffered POST /tts with AbortController so stopSpeaking cancels the fetch.
    const ctrl = new AbortController()
    activeAbort = ctrl
    const res = await fetch(`${getCompanionBrainUrl()}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: clipped, voice }),
      signal: ctrl.signal,
    })
    if (gen !== speechGen) return
    if (!res.ok)
      throw new Error(`TTS HTTP ${res.status}`)
    const blob = await res.blob()
    if (gen !== speechGen) return
    if (!blob.size)
      throw new Error('TTS returned empty audio')
    const url = URL.createObjectURL(blob)
    if (gen !== speechGen) {
      URL.revokeObjectURL(url)
      return
    }
    objectUrl = url
    const fallbackAudio = new Audio(url)
    await attachAndPlay(fallbackAudio, gen, startedAt, 'blob-fallback')
  }
  catch (err) {
    if (gen !== speechGen) return
    if (err instanceof Error && err.name === 'AbortError') return
    stopSpeaking('cancel')
    voicePhase.value = 'error'
    voiceError.value = String(err instanceof Error ? err.message : err).slice(0, 120)
    throw err
  }
  finally {
    if (gen === speechGen) activeAbort = null
  }
}

export function stopSpeaking(reason?: 'stop' | 'cancel' | unknown) {
  // Bump generation FIRST so any in-flight stream/fetch/playing listener immediately self-aborts.
  speechGen++
  if (activeAbort) {
    try { activeAbort.abort() } catch {}
    activeAbort = null
  }
  if (reason !== 'stop' && (speaking.value || voicePhase.value === 'synthesizing')) {
    lastVoiceMetrics.value = { ...lastVoiceMetrics.value, interrupted: true }
  }
  if (activeSpeechId) {
    const safeReason = reason === 'stop' ? 'stop' : 'cancel'
    pushMilltinaSpeech(safeReason, activeSpeechId, ++activeSpeechSeq, 0)
    activeSpeechId = null
    activeSpeechSeq = 0
  }
  speaking.value = false
  if (voicePhase.value === 'playing' || voicePhase.value === 'synthesizing')
    voicePhase.value = 'idle'
  voiceProgress.value = { currentSec: 0, durationSec: 0 }
  mouthLevel.value = 0
  stopAnimation()
  if (audio) {
    audio.pause()
    audio.src = ''
    audio = null
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

;(globalThis as any).__companionVoice = { mouthLevel, speaking, voicePhase, voiceVolume, voiceProgress, lastVoiceMetrics, setVoiceVolume, speak, stopSpeaking, transcribe }

/** Send a recorded clip to the local brain's whisper endpoint. */
export async function transcribe(blob: Blob, filename = 'mic.webm'): Promise<string> {
  const res = await fetch(`${getCompanionBrainUrl()}/stt?filename=${encodeURIComponent(filename)}`, {
    method: 'POST',
    headers: { 'content-type': blob.type || 'audio/webm' },
    body: blob,
  })
  const raw = await res.text()
  if (!res.ok)
    throw new Error(`STT HTTP ${res.status}: ${raw.slice(0, 120)}`)
  try {
    const parsed = JSON.parse(raw)
    return String(parsed.text ?? parsed.transcript ?? '').trim()
  }
  catch {
    return raw.trim()
  }
}
