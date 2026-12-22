import { describe, expect, it } from 'vitest'
import {
  concatInt16Arrays,
  createVadStateMachine,
  downsampleFloatTo16kPcm,
  encodePcm16MonoWav,
  isLikelySttNoiseArtifact,
} from './useContinuousVoiceCall'

describe('useContinuousVoiceCall VAD & WAV helpers', () => {
  it('downsamples 48kHz float audio to 16kHz Int16 PCM and writes a valid 44-byte WAV header', () => {
    const inSamples = new Float32Array(4800) // 100ms @ 48kHz
    for (let i = 0; i < inSamples.length; i++)
      inSamples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000)

    const pcm = downsampleFloatTo16kPcm(inSamples, 48000)
    expect(pcm.length).toBe(1600)

    const wav = encodePcm16MonoWav(pcm, 16000)
    const view = new DataView(wav)
    const ascii = (start: number, len: number) =>
      String.fromCharCode(...new Uint8Array(wav, start, len))

    expect(ascii(0, 4)).toBe('RIFF')
    expect(ascii(8, 8)).toBe('WAVEfmt ')
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint32(28, true)).toBe(32000)
    expect(view.getUint32(40, true)).toBe(3200)
    expect(wav.byteLength).toBe(44 + 3200)

    const merged = concatInt16Arrays([pcm.subarray(0, 800), pcm.subarray(800)])
    expect(merged.pcm.length).toBe(1600)
    expect(merged.peak).toBeGreaterThan(10000)
  })

  it('filters blank/punctuation/whisper hallucination strings', () => {
    expect(isLikelySttNoiseArtifact('')).toBe(true)
    expect(isLikelySttNoiseArtifact('。。？ ')).toBe(true)
    expect(isLikelySttNoiseArtifact('谢谢观看。')).toBe(true)
    expect(isLikelySttNoiseArtifact('大肥鱼今天吃什么？')).toBe(false)
  })

  it('detects sustained speech onset, emits utterance_end after silence, and gates barge-in cleanly', () => {
    const vad = createVadStateMachine({ noiseFloorInit: 0.008 })

    // Short 40ms transient spike must NOT start recording
    expect(vad.step({ rms: 0.06, dtMs: 40 })).toEqual({ type: 'none' })
    expect(vad.step({ rms: 0.005, dtMs: 40 })).toEqual({ type: 'none' })

    // Sustained speech (~160ms total) triggers speech_start
    const events: string[] = []
    for (let i = 0; i < 4; i++) {
      const ev = vad.step({ rms: 0.08, dtMs: 42 })
      if (ev.type !== 'none')
        events.push(ev.type)
    }
    expect(events).toEqual(['speech_start'])

    // Trailing silence >= 820ms ends utterance
    let endReason = ''
    for (let i = 0; i < 22; i++) {
      const ev = vad.step({ rms: 0.005, dtMs: 42 })
      if (ev.type === 'utterance_end')
        endReason = ev.reason
    }
    expect(endReason).toBe('silence')

    // While assistant is speaking, low echo leak (0.03) must NOT barge in, loud speech (0.12) must barge in
    for (let i = 0; i < 6; i++) {
      expect(vad.step({ rms: 0.03, dtMs: 42, assistantSpeaking: true })).toEqual({ type: 'none' })
    }
    const bargeEvents: string[] = []
    for (let i = 0; i < 5; i++) {
      const ev = vad.step({ rms: 0.12, dtMs: 42, assistantSpeaking: true })
      if (ev.type !== 'none')
        bargeEvents.push(ev.type)
    }
    expect(bargeEvents).toEqual(['barge_in'])

    // High speakerLevel lifts barge-in threshold above measured speaker echo (0.0904)
    vad.resetUtterance()
    for (let i = 0; i < 6; i++) {
      expect(vad.step({ rms: 0.095, dtMs: 42, assistantSpeaking: true, speakerLevel: 0.6 })).toEqual({ type: 'none' })
    }

    // Streaming ASR shortens trailing silence wait cleanly (<= 450ms when hasStreamingText=true)
    const fastVad = createVadStateMachine({ noiseFloorInit: 0.008, silenceEndMs: 650, streamingSilenceEndMs: 420 })
    for (let i = 0; i < 4; i++)
      fastVad.step({ rms: 0.08, dtMs: 42 })
    let fastEnd = ''
    for (let i = 0; i < 11; i++) {
      const ev = fastVad.step({ rms: 0.005, dtMs: 42, hasStreamingText: true })
      if (ev.type === 'utterance_end')
        fastEnd = ev.reason
    }
    expect(fastEnd).toBe('silence')
  })
})
