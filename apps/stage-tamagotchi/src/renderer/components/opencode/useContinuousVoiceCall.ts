import { ref } from 'vue'
import { classifyBargeInPartial, isBackchannelUtterance } from './voice-backchannel'

export type ContinuousVoiceStatus = 'off' | 'listening' | 'recording' | 'ducking' | 'transcribing' | 'error'

export interface VadStateOptions {
  noiseFloorInit?: number
  minSpeechThreshold?: number
  speechFactor?: number
  minBargeInThreshold?: number
  bargeInFactor?: number
  speakerBoost?: number
  onsetHoldMs?: number
  bargeInHoldMs?: number
  silenceEndMs?: number
  streamingSilenceEndMs?: number
  maxUtteranceMs?: number
}

export type VadTransitionEvent =
  | { type: 'none' }
  | { type: 'speech_start', rms: number, threshold: number }
  | { type: 'barge_in', rms: number, threshold: number }
  | { type: 'utterance_end', reason: 'silence' | 'max-duration' }

const WHISPER_SILENCE_ARTIFACTS = new Set([
  '谢谢观看',
  '感谢观看',
  '感谢收看',
  '谢谢收看',
  '谢谢大家',
  '字幕由',
  '请订阅',
  'subtitles by',
  'thank you for watching',
  'thanks for watching',
])

export function computeRms(samples: Float32Array): number {
  if (!samples.length)
    return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    sum += s * s
  }
  return Math.sqrt(sum / samples.length)
}

export function downsampleFloatTo16kPcm(input: Float32Array, inputSampleRate: number): Int16Array {
  if (!input.length)
    return new Int16Array(0)
  const targetRate = 16000
  const safeRate = inputSampleRate > 0 ? inputSampleRate : targetRate
  if (Math.abs(safeRate - targetRate) < 1) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i++) {
      const clamped = Math.max(-1, Math.min(1, input[i]))
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    }
    return out
  }
  const ratio = safeRate / targetRate
  const outLen = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(outLen)
  let offsetBuffer = 0
  for (let i = 0; i < outLen; i++) {
    const nextOffset = Math.min(input.length, Math.round((i + 1) * ratio))
    let accum = 0
    let count = 0
    for (let j = offsetBuffer; j < nextOffset; j++) {
      accum += input[j]
      count++
    }
    const avg = count > 0 ? accum / count : 0
    const clamped = Math.max(-1, Math.min(1, avg))
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    offsetBuffer = nextOffset
  }
  return out
}

export function encodePcm16MonoWav(pcm: Int16Array, sampleRate = 16000): ArrayBuffer {
  const dataBytes = pcm.length * 2
  const buf = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buf)
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++)
      view.setUint8(offset + i, str.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk length
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // Mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byteRate = sampleRate * channels * bytesPerSample
  view.setUint16(32, 2, true) // blockAlign
  view.setUint16(34, 16, true) // bitsPerSample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  const outSamples = new Int16Array(buf, 44)
  outSamples.set(pcm)
  return buf
}

export function isLikelySttNoiseArtifact(raw: string): boolean {
  const trimmed = String(raw || '').trim()
  if (!trimmed)
    return true
  const noPunct = trimmed.replace(/[。，、！？!?,.;:~～\s…·'"“”‘’()（）[\]【】]/g, '')
  if (!noPunct)
    return true
  const lower = noPunct.toLowerCase()
  if (WHISPER_SILENCE_ARTIFACTS.has(lower))
    return true
  return false
}

export function concatInt16Arrays(chunks: Int16Array[]): { pcm: Int16Array, peak: number } {
  let total = 0
  for (const c of chunks)
    total += c.length
  const pcm = new Int16Array(total)
  let offset = 0
  let peak = 0
  for (const c of chunks) {
    pcm.set(c, offset)
    for (let i = 0; i < c.length; i++) {
      const abs = Math.abs(c[i])
      if (abs > peak)
        peak = abs
    }
    offset += c.length
  }
  return { pcm, peak }
}

export function createVadStateMachine(opts: VadStateOptions = {}) {
  const minSpeechThreshold = opts.minSpeechThreshold ?? 0.02
  const speechFactor = opts.speechFactor ?? 2.6
  const minBargeInThreshold = opts.minBargeInThreshold ?? 0.055
  const bargeInFactor = opts.bargeInFactor ?? 4.2
  const speakerBoost = opts.speakerBoost ?? 0.14
  const onsetHoldMs = opts.onsetHoldMs ?? 120
  const bargeInHoldMs = opts.bargeInHoldMs ?? 180
  const silenceEndMs = opts.silenceEndMs ?? 820
  const streamingSilenceEndMs = opts.streamingSilenceEndMs ?? Math.min(silenceEndMs, 420)
  const maxUtteranceMs = opts.maxUtteranceMs ?? 18_000

  let noiseFloor = Math.max(0.004, Math.min(0.05, opts.noiseFloorInit ?? 0.008))
  let active = false
  let onsetMs = 0
  let silenceMs = 0
  let utteranceMs = 0

  function resetUtterance() {
    active = false
    onsetMs = 0
    silenceMs = 0
    utteranceMs = 0
  }

  function step(frame: {
    rms: number
    dtMs: number
    assistantSpeaking?: boolean
    speakerLevel?: number
    hasStreamingText?: boolean
  }): VadTransitionEvent {
    const dt = Math.max(1, Math.min(250, frame.dtMs || 32))
    const rms = Math.max(0, frame.rms || 0)
    const assistantSpeaking = Boolean(frame.assistantSpeaking)

    if (!active) {
      const speakerLift = assistantSpeaking ? Math.max(0, Math.min(1, frame.speakerLevel || 0)) * speakerBoost : 0
      const threshold = assistantSpeaking
        ? Math.max(minBargeInThreshold, noiseFloor * bargeInFactor) + speakerLift
        : Math.max(minSpeechThreshold, noiseFloor * speechFactor)
      const requiredHoldMs = assistantSpeaking ? bargeInHoldMs : onsetHoldMs

      if (rms >= threshold) {
        onsetMs += dt
        if (onsetMs >= requiredHoldMs) {
          active = true
          onsetMs = 0
          silenceMs = 0
          utteranceMs = requiredHoldMs
          return assistantSpeaking
            ? { type: 'barge_in', rms, threshold }
            : { type: 'speech_start', rms, threshold }
        }
      }
      else {
        onsetMs = Math.max(0, onsetMs - dt * 0.5)
        // Adapt noise floor slowly only during quiet ambient frames (not while TTS echo is loud)
        if (!assistantSpeaking)
          noiseFloor = Math.max(0.004, Math.min(0.045, noiseFloor * 0.96 + rms * 0.04))
      }
      return { type: 'none' }
    }

    utteranceMs += dt
    const keepThreshold = Math.max(minSpeechThreshold * 0.72, noiseFloor * (speechFactor * 0.7))
    if (rms >= keepThreshold) {
      silenceMs = 0
    }
    else {
      silenceMs += dt
    }

    if (utteranceMs >= maxUtteranceMs) {
      resetUtterance()
      return { type: 'utterance_end', reason: 'max-duration' }
    }
    const targetSilenceMs = frame.hasStreamingText ? streamingSilenceEndMs : silenceEndMs
    if (silenceMs >= targetSilenceMs) {
      resetUtterance()
      return { type: 'utterance_end', reason: 'silence' }
    }
    return { type: 'none' }
  }

  return {
    step,
    resetUtterance,
    getState: () => ({ active, noiseFloor, onsetMs, silenceMs, utteranceMs }),
  }
}

export interface AudioDeviceOption {
  deviceId: string
  label: string
}

export interface UseContinuousVoiceCallOptions {
  isAssistantSpeaking: () => boolean
  isAssistantBusy: () => boolean
  getAssistantOutputLevel?: () => number
  streamingUrl?: string
  transcribeWav: (blob: Blob) => Promise<{ text: string, level?: { peak?: number }, isSelf?: boolean, speakerScore?: number }>
  onRecognized: (text: string) => Promise<void> | void
  onBargeIn?: () => void
  onDuckChange?: (ducked: boolean) => void
  shouldIgnoreTranscript?: (text: string) => boolean
  onSelfEchoDetected?: (blob: Blob) => void
  onApplyOutputDevice?: (deviceId: string) => Promise<void> | void
  onError?: (message: string) => void
  onStatusHint?: (hint: string) => void
  vadOptions?: VadStateOptions
  postTtsCooldownMs?: number
  maxDuckHoldMs?: number
}

interface PendingUtteranceJob {
  chunks: Int16Array[]
  streamId: number
  wasDuckProbe: boolean
  alreadyCommittedBargeIn: boolean
  latestPartial: string
}

export function useContinuousVoiceCall(options: UseContinuousVoiceCallOptions) {
  const active = ref(false)
  const status = ref<ContinuousVoiceStatus>('off')
  const micLevel = ref(0)
  const micLabel = ref('')
  const partialTranscript = ref('')
  const ducking = ref(false)
  const streamingConnected = ref(false)
  const audioInputs = ref<AudioDeviceOption[]>([])
  const audioOutputs = ref<AudioDeviceOption[]>([])
  const selectedMicId = ref(readStored('settings/audio/input') || 'default')
  const selectedSpeakerId = ref(readStored('settings/audio/output') || 'default')

  let stream: MediaStream | null = null
  let procCtx: AudioContext | null = null
  let sourceNode: MediaStreamAudioSourceNode | null = null
  let processorNode: ScriptProcessorNode | null = null
  let muteGainNode: GainNode | null = null
  let vad = createVadStateMachine({ silenceEndMs: 650, ...(options.vadOptions || {}) })
  let preRollChunks: Int16Array[] = []
  let utteranceChunks: Int16Array[] = []
  let transcribeQueue: PendingUtteranceJob[] = []
  let capturingUtterance = false
  let inFlightTranscribe = false
  let ttsBargeInGuardUntil = 0
  let postTtsCooldownUntil = 0
  let lastSpeakingFlag = false
  let lastAssistantAudioAt = 0

  let duckingProbeActive = false
  let duckProbeStartedAt = 0
  let committedBargeInThisUtterance = false

  let streamWs: WebSocket | null = null
  let streamWsReady = false
  let streamWsReconnectTimer: ReturnType<typeof setTimeout> | null = null
  let nextStreamId = 0
  let activeStreamId = 0
  const pendingStreamFinals = new Map<number, (res: { text: string, isSelf: boolean, speakerScore: number }) => void>()

  function readStored(key: string): string {
    try {
      return localStorage.getItem(key)?.trim() || ''
    }
    catch {
      return ''
    }
  }

  function writeStored(key: string, val: string) {
    try {
      localStorage.setItem(key, val)
    }
    catch {}
  }

  async function refreshDevices() {
    try {
      const devs = await navigator.mediaDevices?.enumerateDevices?.()
      if (!devs)
        return
      audioInputs.value = devs
        .filter(d => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `麦克风 ${idx + 1} (${d.deviceId.slice(0, 6)})`,
        }))
      audioOutputs.value = devs
        .filter(d => d.kind === 'audiooutput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `扬声器 ${idx + 1} (${d.deviceId.slice(0, 6)})`,
        }))
    }
    catch {}
  }

  function setDuckState(next: boolean) {
    if (ducking.value === next)
      return
    ducking.value = next
    options.onDuckChange?.(next)
  }

  function closeStreamWs() {
    if (streamWsReconnectTimer) {
      clearTimeout(streamWsReconnectTimer)
      streamWsReconnectTimer = null
    }
    streamWsReady = false
    streamingConnected.value = false
    for (const [, resolve] of pendingStreamFinals)
      resolve({ text: '', isSelf: false, speakerScore: 0 })
    pendingStreamFinals.clear()
    if (streamWs) {
      try {
        streamWs.onopen = null
        streamWs.onmessage = null
        streamWs.onerror = null
        streamWs.onclose = null
        streamWs.close()
      }
      catch {}
      streamWs = null
    }
  }

  function sendStreamBinary(pcm: Int16Array) {
    if (!streamWs || !streamWsReady || streamWs.readyState !== WebSocket.OPEN || !activeStreamId || !pcm.length)
      return
    try {
      const slice = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)
      streamWs.send(slice)
    }
    catch {}
  }

  function startStreamUtterance(preRoll: Int16Array[]): number {
    if (!streamWs || !streamWsReady || streamWs.readyState !== WebSocket.OPEN)
      return 0
    const id = ++nextStreamId
    activeStreamId = id
    try {
      streamWs.send(JSON.stringify({ type: 'start', id }))
      for (const c of preRoll)
        sendStreamBinary(c)
      return id
    }
    catch {
      activeStreamId = 0
      return 0
    }
  }

  function sendStreamCancel() {
    if (!streamWs || !streamWsReady || streamWs.readyState !== WebSocket.OPEN)
      return
    try {
      streamWs.send(JSON.stringify({ type: 'cancel' }))
    }
    catch {}
  }

  function recoverFromSelfEcho(reasonHint: string) {
    duckingProbeActive = false
    committedBargeInThisUtterance = false
    capturingUtterance = false
    utteranceChunks = []
    partialTranscript.value = ''
    activeStreamId = 0
    vad.resetUtterance()
    setDuckState(false)
    status.value = active.value ? 'listening' : 'off'
    sendStreamCancel()
    options.onStatusHint?.(reasonHint)
  }

  function finishStreamUtterance(id: number, timeoutMs = 1200): Promise<{ text: string, isSelf: boolean, speakerScore: number }> {
    const empty = { text: '', isSelf: false, speakerScore: 0 }
    if (!id || !streamWs || !streamWsReady || streamWs.readyState !== WebSocket.OPEN)
      return Promise.resolve(empty)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingStreamFinals.delete(id)
        resolve(empty)
      }, timeoutMs)
      pendingStreamFinals.set(id, (res) => {
        clearTimeout(timer)
        resolve(res)
      })
      try {
        streamWs!.send(JSON.stringify({ type: 'finish', id }))
      }
      catch {
        clearTimeout(timer)
        pendingStreamFinals.delete(id)
        resolve(empty)
      }
    })
  }

  function commitDuckingToBargeIn(hintText?: string) {
    duckingProbeActive = false
    committedBargeInThisUtterance = true
    setDuckState(false)
    status.value = 'recording'
    options.onBargeIn?.()
    options.onStatusHint?.(hintText ? `听见打断：${hintText}` : '听见打断，正在听你说…')
  }

  function connectStreamWs() {
    const url = options.streamingUrl?.trim()
    if (!url || typeof WebSocket === 'undefined' || !active.value)
      return
    if (streamWs && (streamWs.readyState === WebSocket.OPEN || streamWs.readyState === WebSocket.CONNECTING))
      return
    try {
      const ws = new WebSocket(url)
      streamWs = ws
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string')
          return
        let msg: any
        try {
          msg = JSON.parse(ev.data)
        }
        catch {
          return
        }
        if (msg.type === 'ready') {
          streamWsReady = true
          streamingConnected.value = true
        }
        else if (msg.type === 'speaker' && Number(msg.id) === activeStreamId) {
          const spkScore = Number(msg.speakerScore || 0)
          if (capturingUtterance && duckingProbeActive && (msg.isSelf === true || spkScore >= 0.18)) {
            recoverFromSelfEcho(`🔇 声纹认出是大肥鱼自身声音 (${spkScore.toFixed(2)})，继续说…`)
          }
        }
        else if (msg.type === 'partial' && Number(msg.id) === activeStreamId) {
          const text = String(msg.text || '').trim()
          if (capturingUtterance && duckingProbeActive && (msg.isSelf === true || (text && options.shouldIgnoreTranscript?.(text)))) {
            recoverFromSelfEcho('🔇 认出大肥鱼自身声音，未打断…')
            return
          }
          partialTranscript.value = text
          if (capturingUtterance) {
            if (duckingProbeActive) {
              const decision = classifyBargeInPartial(text, performance.now() - duckProbeStartedAt, {
                maxDuckHoldMs: options.maxDuckHoldMs ?? 1100,
              })
              if (decision === 'interrupt') {
                commitDuckingToBargeIn(text)
              }
              else if (decision === 'backchannel') {
                options.onStatusHint?.(`👂 听到附和「${text}」…`)
              }
              else if (text) {
                options.onStatusHint?.(`👂 听音分辨：「${text}」`)
              }
            }
            else if (text) {
              options.onStatusHint?.(`正在听：${text}`)
            }
          }
        }
        else if (msg.type === 'final') {
          const id = Number(msg.id || 0)
          const resolver = pendingStreamFinals.get(id)
          if (resolver) {
            pendingStreamFinals.delete(id)
            resolver({
              text: String(msg.text || '').trim(),
              isSelf: Boolean(msg.isSelf),
              speakerScore: Number(msg.speakerScore || 0),
            })
          }
        }
      }
      ws.onclose = () => {
        if (streamWs === ws) {
          streamWs = null
          streamWsReady = false
          streamingConnected.value = false
          for (const [, resolve] of pendingStreamFinals)
            resolve({ text: '', isSelf: false, speakerScore: 0 })
          pendingStreamFinals.clear()
          if (active.value && !streamWsReconnectTimer) {
            streamWsReconnectTimer = setTimeout(() => {
              streamWsReconnectTimer = null
              connectStreamWs()
            }, 2500)
          }
        }
      }
      ws.onerror = () => {}
    }
    catch {}
  }

  function teardownPipeline() {
    capturingUtterance = false
    duckingProbeActive = false
    committedBargeInThisUtterance = false
    activeStreamId = 0
    partialTranscript.value = ''
    setDuckState(false)
    utteranceChunks = []
    preRollChunks = []
    transcribeQueue = []
    micLevel.value = 0
    closeStreamWs()
    try {
      processorNode?.disconnect()
    }
    catch {}
    try {
      sourceNode?.disconnect()
    }
    catch {}
    try {
      muteGainNode?.disconnect()
    }
    catch {}
    if (processorNode)
      processorNode.onaudioprocess = null
    processorNode = null
    sourceNode = null
    muteGainNode = null
    if (procCtx) {
      void procCtx.close().catch(() => {})
      procCtx = null
    }
    if (stream) {
      stream.getTracks().forEach(t => t.stop())
      stream = null
    }
  }

  async function drainTranscribeQueue() {
    if (inFlightTranscribe)
      return
    inFlightTranscribe = true
    try {
      while (active.value && transcribeQueue.length > 0) {
        const job = transcribeQueue.shift()!
        const { pcm, peak } = concatInt16Arrays(job.chunks)
        const durationSec = pcm.length / 16000
        if (durationSec < 0.35 || peak < 400) {
          if (job.wasDuckProbe && !job.alreadyCommittedBargeIn)
            setDuckState(false)
          continue
        }
        status.value = 'transcribing'
        options.onStatusHint?.(job.latestPartial ? `识别收尾：${job.latestPartial}` : '识别语音中…')
        try {
          let recognized = ''
          let detectedSelf = false
          let detectedScore = 0
          let cachedWavBlob: Blob | null = null
          const getWavBlob = () => {
            if (!cachedWavBlob) {
              const wavBuf = encodePcm16MonoWav(pcm, 16000)
              cachedWavBlob = new Blob([wavBuf], { type: 'audio/wav' })
            }
            return cachedWavBlob
          }

          if (job.streamId > 0) {
            const wsRes = await finishStreamUtterance(job.streamId)
            recognized = wsRes.text
            detectedSelf = wsRes.isSelf
            detectedScore = wsRes.speakerScore
          }

          if (!recognized) {
            const res = await options.transcribeWav(getWavBlob())
            recognized = String(res?.text || '').trim()
            if (typeof res?.isSelf === 'boolean')
              detectedSelf = res.isSelf
            if (typeof res?.speakerScore === 'number')
              detectedScore = res.speakerScore
          }

          const nearAssistantSpeech = job.wasDuckProbe || (Date.now() - lastAssistantAudioAt < 4000)
          const isEchoBySpeaker = (nearAssistantSpeech && (detectedSelf || detectedScore >= 0.18))
            || detectedScore >= 0.38
          if (isEchoBySpeaker) {
            partialTranscript.value = ''
            if (job.wasDuckProbe && !job.alreadyCommittedBargeIn)
              setDuckState(false)
            options.onStatusHint?.(`🔇 声纹认出大肥鱼自己说话 (${detectedScore.toFixed(2)})，已忽略…`)
            continue
          }

          if (!recognized || isLikelySttNoiseArtifact(recognized)) {
            partialTranscript.value = ''
            if (job.wasDuckProbe && !job.alreadyCommittedBargeIn) {
              setDuckState(false)
              options.onStatusHint?.('')
            }
            continue
          }

          if (options.shouldIgnoreTranscript?.(recognized)) {
            partialTranscript.value = ''
            if (job.wasDuckProbe && !job.alreadyCommittedBargeIn)
              setDuckState(false)
            options.onSelfEchoDetected?.(getWavBlob())
            options.onStatusHint?.('🔇 已过滤大肥鱼自身回声，继续听你说…')
            continue
          }

          if (job.wasDuckProbe && !job.alreadyCommittedBargeIn) {
            setDuckState(false)
            if (isBackchannelUtterance(recognized)) {
              partialTranscript.value = ''
              options.onStatusHint?.(`👂 收到附和「${recognized}」，继续听大肥鱼说…`)
              continue
            }
            options.onBargeIn?.()
          }

          partialTranscript.value = ''
          await options.onRecognized(recognized)
        }
        catch (err) {
          if (job.wasDuckProbe && !job.alreadyCommittedBargeIn)
            setDuckState(false)
          const msg = err instanceof Error ? err.message : String(err)
          options.onError?.(`连续语音识别失败: ${msg}`)
        }
      }
    }
    finally {
      inFlightTranscribe = false
      if (active.value)
        status.value = duckingProbeActive ? 'ducking' : (capturingUtterance ? 'recording' : 'listening')
    }
  }

  function enqueueUtterance(job: PendingUtteranceJob) {
    if (!job.chunks.length)
      return
    // Keep up to 3 buffered utterances so rapid follow-ups never drop frames during STT HTTP
    if (transcribeQueue.length >= 3)
      transcribeQueue.shift()
    transcribeQueue.push(job)
    void drainTranscribeQueue()
  }

  async function start() {
    if (active.value)
      return
    if (!navigator.mediaDevices?.getUserMedia) {
      status.value = 'error'
      options.onError?.('当前环境不支持麦克风采集')
      return
    }
    try {
      const prefMic = selectedMicId.value
      const baseConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: prefMic && prefMic !== 'default'
            ? { ...baseConstraints, deviceId: { exact: prefMic } }
            : baseConstraints,
        })
      }
      catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: baseConstraints })
      }
      micLabel.value = stream.getAudioTracks()[0]?.label || '默认麦克风'
      void refreshDevices()
      active.value = true
      status.value = 'listening'
      connectStreamWs()
      await options.onApplyOutputDevice?.(selectedSpeakerId.value).catch(() => {})

      procCtx = new AudioContext()
      if (procCtx.state === 'suspended')
        await procCtx.resume()

      vad = createVadStateMachine({ silenceEndMs: 650, ...(options.vadOptions || {}) })
      preRollChunks = []
      utteranceChunks = []
      transcribeQueue = []
      capturingUtterance = false
      duckingProbeActive = false
      committedBargeInThisUtterance = false
      partialTranscript.value = ''
      postTtsCooldownUntil = 0
      lastSpeakingFlag = false

      sourceNode = procCtx.createMediaStreamSource(stream)
      // 2048 frames (~42ms @ 48kHz): reliable cross-platform Electron capture without external worklet URL issues on file://
      processorNode = procCtx.createScriptProcessor(2048, 1, 1)
      muteGainNode = procCtx.createGain()
      muteGainNode.gain.value = 0

      const postTtsCooldownMs = Math.max(0, options.postTtsCooldownMs ?? 550)
      const maxDuckHoldMs = Math.max(400, options.maxDuckHoldMs ?? 1100)

      processorNode.onaudioprocess = (ev) => {
        if (!active.value)
          return
        const input = ev.inputBuffer.getChannelData(0)
        const rate = ev.inputBuffer.sampleRate || procCtx?.sampleRate || 48000
        const dtMs = (input.length / rate) * 1000
        const rms = computeRms(input)
        micLevel.value = Math.min(1, rms * 10)

        const now = performance.now()
        const assistantActive = Boolean(options.isAssistantSpeaking())
        if (assistantActive)
          lastAssistantAudioAt = Date.now()
        if (assistantActive && !lastSpeakingFlag) {
          ttsBargeInGuardUntil = now + 320
          if (!capturingUtterance)
            preRollChunks = []
        }
        else if (!assistantActive && lastSpeakingFlag) {
          postTtsCooldownUntil = now + postTtsCooldownMs
          // Drop residual assistant speaker echo from pre-roll so it cannot trigger a false utterance tail
          if (!capturingUtterance)
            preRollChunks = []
        }
        lastSpeakingFlag = assistantActive

        const inPostTtsTail = !assistantActive && now < postTtsCooldownUntil
        const pcm16k = downsampleFloatTo16kPcm(input, rate)
        if (!inPostTtsTail) {
          preRollChunks.push(pcm16k)
          if (preRollChunks.length > 10) // ~450ms pre-roll
            preRollChunks.shift()
        }

        // Ignore speaker-start transient and trailing room echo unless human already started capturing
        if ((assistantActive && now < ttsBargeInGuardUntil && !capturingUtterance) || (inPostTtsTail && !capturingUtterance))
          return

        const speakerLevel = assistantActive ? Number(options.getAssistantOutputLevel?.() || 0) : 0
        const evVad = vad.step({
          rms,
          dtMs,
          assistantSpeaking: assistantActive,
          speakerLevel,
          hasStreamingText: Array.from(partialTranscript.value.trim()).length >= 2,
        })
        if (evVad.type === 'barge_in') {
          capturingUtterance = true
          utteranceChunks = [...preRollChunks]
          partialTranscript.value = ''
          startStreamUtterance(utteranceChunks)
          if (options.onDuckChange) {
            duckingProbeActive = true
            duckProbeStartedAt = now
            committedBargeInThisUtterance = false
            setDuckState(true)
            status.value = 'ducking'
            options.onStatusHint?.('听到开口，正在分辨附和或打断…')
          }
          else {
            duckingProbeActive = false
            committedBargeInThisUtterance = true
            status.value = 'recording'
            options.onBargeIn?.()
            options.onStatusHint?.('听见打断，正在听你说…')
          }
        }
        else if (evVad.type === 'speech_start') {
          capturingUtterance = true
          duckingProbeActive = false
          committedBargeInThisUtterance = false
          utteranceChunks = [...preRollChunks]
          partialTranscript.value = ''
          startStreamUtterance(utteranceChunks)
          status.value = 'recording'
          options.onStatusHint?.('正在听你说话…')
        }
        else if (capturingUtterance) {
          utteranceChunks.push(pcm16k)
          sendStreamBinary(pcm16k)
          if (duckingProbeActive && (now - duckProbeStartedAt >= maxDuckHoldMs)) {
            const curPartial = partialTranscript.value
            if (curPartial && options.shouldIgnoreTranscript?.(curPartial)) {
              recoverFromSelfEcho('🔇 认出大肥鱼自身回声，未打断…')
            }
            else {
              const decision = classifyBargeInPartial(curPartial, now - duckProbeStartedAt, { maxDuckHoldMs })
              if (decision === 'interrupt') {
                commitDuckingToBargeIn(curPartial)
              }
              else if (!curPartial.trim() && (now - duckProbeStartedAt >= Math.max(2000, maxDuckHoldMs + 900))) {
                // No partial decoded after extended hold (e.g. ambient noise or offline WS); un-duck and let utterance_end decide
                setDuckState(false)
              }
            }
          }
        }

        if (evVad.type === 'utterance_end') {
          const captured = utteranceChunks
          const uid = activeStreamId
          const wasDuck = duckingProbeActive
          const alreadyCommitted = committedBargeInThisUtterance
          const latestPartial = partialTranscript.value
          utteranceChunks = []
          capturingUtterance = false
          activeStreamId = 0
          duckingProbeActive = false
          committedBargeInThisUtterance = false
          if (wasDuck)
            setDuckState(false)
          enqueueUtterance({
            chunks: captured,
            streamId: uid,
            wasDuckProbe: wasDuck,
            alreadyCommittedBargeIn: alreadyCommitted,
            latestPartial,
          })
        }
      }

      sourceNode.connect(processorNode)
      processorNode.connect(muteGainNode)
      muteGainNode.connect(procCtx.destination)

      if (!active.value)
        active.value = true
      if (status.value === 'off')
        status.value = 'listening'
      connectStreamWs()
    }
    catch (err) {
      teardownPipeline()
      active.value = false
      status.value = 'error'
      options.onError?.(`连续语音开启失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  function stop() {
    active.value = false
    status.value = 'off'
    options.onStatusHint?.('')
    teardownPipeline()
  }

  async function toggle() {
    if (active.value) {
      stop()
      return
    }
    await start()
  }

  async function setMicDevice(deviceId: string) {
    selectedMicId.value = deviceId || 'default'
    writeStored('settings/audio/input', selectedMicId.value)
    if (active.value) {
      stop()
      await start()
    }
  }

  async function setSpeakerDevice(deviceId: string) {
    selectedSpeakerId.value = deviceId || 'default'
    writeStored('settings/audio/output', selectedSpeakerId.value)
    await options.onApplyOutputDevice?.(selectedSpeakerId.value)
  }

  return {
    active,
    status,
    micLevel,
    micLabel,
    partialTranscript,
    ducking,
    streamingConnected,
    audioInputs,
    audioOutputs,
    selectedMicId,
    selectedSpeakerId,
    refreshDevices,
    start,
    stop,
    toggle,
    setMicDevice,
    setSpeakerDevice,
    dispose: stop,
  }
}
