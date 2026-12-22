import { describe, expect, it } from 'vitest'

import { base64Of, sniffAudioFormat, voiceFormatOf } from './qq-bridge'

describe('voiceFormatOf', () => {
  it('maps the containers the speech providers emit', () => {
    expect(voiceFormatOf('audio/mpeg')).toBe('mp3')
    expect(voiceFormatOf('audio/mp3')).toBe('mp3')
    expect(voiceFormatOf('audio/wav')).toBe('wav')
    expect(voiceFormatOf('audio/ogg')).toBe('ogg')
    expect(voiceFormatOf('audio/mp4')).toBe('m4a')
    expect(voiceFormatOf('audio/aac')).toBe('m4a')
    expect(voiceFormatOf('audio/opus')).toBe('opus')
  })

  it('rejects anything the bridge cannot parse', () => {
    expect(voiceFormatOf('video/webm')).toBeUndefined()
    expect(voiceFormatOf('')).toBeUndefined()
  })
})

describe('base64Of', () => {
  it('round-trips small clips', async () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 255])
    const encoded = await base64Of(new Blob([bytes]))
    expect(Buffer.from(encoded, 'base64')).toEqual(Buffer.from(bytes))
  })

  it('survives clips longer than one chunk', async () => {
    // 0x8000 is the chunk size inside base64Of; go past it to exercise the loop.
    const bytes = new Uint8Array(100_000).map((_, index) => index % 256)
    const decoded = Buffer.from(await base64Of(new Blob([bytes])), 'base64')
    expect(decoded.length).toBe(bytes.length)
    expect(decoded[0]).toBe(0)
    expect(decoded[99_999]).toBe(99_999 % 256)
  })
})

describe('sniffAudioFormat', () => {
  const bytes = (...values: number[]) => new Uint8Array(values)
  const ascii = (text: string, offset = 0) => {
    const out = Array.from({ length: offset + text.length }).fill(0) as number[]
    for (let i = 0; i < text.length; i++)
      out[offset + i] = text.charCodeAt(i)
    return new Uint8Array(out)
  }

  it('reads a RIFF/WAVE header as wav', () => {
    const header = bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45)
    expect(sniffAudioFormat(header)).toBe('wav')
  })

  it('reads an ID3 tag as mp3', () => {
    expect(sniffAudioFormat(ascii('ID3'))).toBe('mp3')
  })

  it('reads a bare mpeg frame sync as mp3', () => {
    expect(sniffAudioFormat(bytes(0xFF, 0xFB, 0x90, 0x00))).toBe('mp3')
  })

  it('reads OggS as ogg and OggOpus as opus', () => {
    expect(sniffAudioFormat(ascii('OggS'))).toBe('ogg')
    const opus = ascii('OggS')
    const head = new Uint8Array(40)
    head.set(opus)
    head.set(ascii('OpusHead'), 28)
    expect(sniffAudioFormat(head)).toBe('opus')
  })

  it('reads an ISO base media header as m4a', () => {
    const header = new Uint8Array(12)
    header.set(ascii('ftyp'), 4)
    expect(sniffAudioFormat(header)).toBe('m4a')
  })

  it('refuses bytes it does not recognise instead of guessing', () => {
    expect(sniffAudioFormat(bytes(0x00, 0x01, 0x02, 0x03))).toBeUndefined()
    expect(sniffAudioFormat(new Uint8Array(0))).toBeUndefined()
  })
})
