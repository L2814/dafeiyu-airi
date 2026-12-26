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
let activeSpeechId: string | null = null
let activeSpeechSeq = 0
let lastMilltinaPushMs = 0

export function setVoiceVolume(level: number) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 1))
  voiceVolume.value = clamped
  try {
    localStorage.setItem('companion/voice-level', String(clamped))
  }
  catch {}
  if (audio) audio.volume = clamped
}

function pushMilltinaSpeech(state: 'start' | 'frame' | 'stop' | 'cancel', speechId: string, seq: number, v: number) {
  try {
    void fetch(`${getCompanionBrainUrl()}/milltina/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        speechId,
        seq,
        state,
        v: Math.min(1, Math.max(0, Number(v) || 0)),
      }),
    }).catch(() => {})
  }
  catch {}
}

function stopAnimation() {
  if (raf)
    cancelAnimationFrame(raf)
  raf = 0
}

/** Compute syllable-responsive mouth opening (`0..2.6`) using both RMS and 250–3400Hz speech-band energy. */
export function computeVoiceMouthLevel(opts: {
  timeDomain: Uint8Array
  freqData: Uint8Array
  sampleRate: number
  prevLevel: number
  dtSec: number
  fallbackElapsedSec: number
}): number {
  const { timeDomain, freqData, sampleRate, prevLevel, dtSec, fallbackElapsedSec } = opts
  let sum = 0
  for (let i = 0; i < timeDomain.length; i++) {
    const v = (timeDomain[i] - 128) / 128
    sum += v * v
  }
  const rms = timeDomain.length > 0 ? Math.sqrt(sum / timeDomain.length) : 0
  const rmsNorm = Math.min(1, Math.max(0, (rms - 0.008) * 6.0))

  // Focus on speech formant/vowel bins (~250 Hz .. 3400 Hz) so background hum does not hold the jaw open.
  let bandNorm = 0
  if (freqData.length > 0 && sampleRate > 0) {
    const nyquist = sampleRate / 2
    const minBin = Math.max(1, Math.floor((250 / nyquist) * freqData.length))
    const maxBin = Math.min(freqData.length - 1, Math.ceil((3400 / nyquist) * freqData.length))
    if (maxBin >= minBin) {
      let bandSum = 0
      for (let i = minBin; i <= maxBin; i++)
        bandSum += freqData[i] / 255
      const meanBand = bandSum / (maxBin - minBin + 1)
      bandNorm = Math.min(1, Math.max(0, (meanBand - 0.04) * 2.15))
    }
  }

  const rawCombined = rmsNorm * 0.45 + bandNorm * 0.55
  const compressed = rawCombined > 0.015 ? Math.pow(Math.min(1, rawCombined), 0.78) : 0
  const envelope = 0.18 + 0.42 * Math.abs(Math.sin(fallbackElapsedSec * 7.1)) * (0.65 + 0.35 * Math.sin(fallbackElapsedSec * 2.3))
  const target = Math.min(2.6, (compressed > 0.015 ? compressed : Math.min(1, envelope)) * 2.6)

  const safeDt = Math.min(0.1, Math.max(0.001, dtSec))
  const tau = target > prevLevel ? 0.028 : 0.085
  const alpha = 1 - Math.exp(-safeDt / tau)
  return prevLevel + (target - prevLevel) * alpha
}

function animate(analyser: AnalyserNode, sampleRate: number) {
  const timeDomain = new Uint8Array(analyser.fftSize)
  const freqData = new Uint8Array(analyser.frequencyBinCount)
  const started = performance.now()
  let last = started
  const tick = () => {
    const now = performance.now()
    const dtSec = (now - last) / 1000
    last = now
    analyser.getByteTimeDomainData(timeDomain)
    analyser.getByteFrequencyData(freqData)
    mouthLevel.value = computeVoiceMouthLevel({
      timeDomain,
      freqData,
      sampleRate,
      prevLevel: mouthLevel.value,
      dtSec,
      fallbackElapsedSec: (now - started) / 1000,
    })
    if (activeSpeechId && now - lastMilltinaPushMs >= 80) {
      lastMilltinaPushMs = now
      pushMilltinaSpeech('frame', activeSpeechId, ++activeSpeechSeq, mouthLevel.value / 1.8)
    }
    if (speaking.value)
      raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
}

/** Ask the local brain to synthesize `text` and play it, driving the mouth. */
export async function speak(text: string, voice?: string) {
  const clean = text.trim()
  if (!clean)
    return
  stopSpeaking()
  voicePhase.value = 'synthesizing'
  voiceError.value = ''
  voiceProgress.value = { currentSec: 0, durationSec: 0 }
  try {
    const res = await fetch(`${getCompanionBrainUrl()}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: clean.slice(0, 400), voice }),
    })
    if (!res.ok)
      throw new Error(`TTS HTTP ${res.status}`)
    const blob = await res.blob()
    if (!blob.size)
      throw new Error('TTS returned empty audio')
    objectUrl = URL.createObjectURL(blob)
    audio = new Audio(objectUrl)
    // Respect persisted slider volume (and legacy mute flag).
    audio.volume = localStorage.getItem('companion/voice-volume') === 'mute' ? 0 : voiceVolume.value
    audio.addEventListener('timeupdate', () => {
      if (!audio) return
      voiceProgress.value = {
        currentSec: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        durationSec: Number.isFinite(audio.duration) ? audio.duration : 0,
      }
    })
    ctx = ctx ?? new AudioContext()
    if (ctx.state === 'suspended')
      await ctx.resume()
    const src = ctx.createMediaElementSource(audio)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.72
    src.connect(analyser)
    analyser.connect(ctx.destination)
    speaking.value = true
    voicePhase.value = 'playing'
    activeSpeechId = `voice-${Date.now()}-${++speechCounter}`
    activeSpeechSeq = 0
    lastMilltinaPushMs = 0
    pushMilltinaSpeech('start', activeSpeechId, 0, 0)
    animate(analyser, ctx.sampleRate)
    audio.addEventListener('ended', () => stopSpeaking('stop'), { once: true })
    await audio.play()
  }
  catch (err) {
    stopSpeaking('cancel')
    voicePhase.value = 'error'
    voiceError.value = String(err instanceof Error ? err.message : err).slice(0, 120)
    throw err
  }
}

export function stopSpeaking(reason?: 'stop' | 'cancel' | unknown) {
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

;(globalThis as any).__companionVoice = { mouthLevel, speaking, voicePhase, voiceVolume, voiceProgress, setVoiceVolume, speak, stopSpeaking, transcribe }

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
