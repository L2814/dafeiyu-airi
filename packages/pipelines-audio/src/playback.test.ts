import type { LiveAudioSource, PcmBlock, PlaybackClip, PlaybackReceipt, PlayedAudio, PlayingAudio } from './index'

import { createPushStream } from '@proj-airi/stream-kit'
import { describe, expect, it, vi } from 'vitest'

import { observeLevel, Playback } from './index'

describe('playback', () => {
  it('releases readable audio when the playback driver cannot start', async () => {
    const cancelled = vi.fn()
    const playback = new Playback({ nowMs: () => 0, play: () => {
      throw new Error('Audio device unavailable')
    } })
    const group = playback.openGroup('voice')
    expect(await group.enqueue({ id: 'clip', audio: new ReadableStream({ cancel: cancelled }) })).toBe('failed')
    expect(await group.finish()).toMatchObject({ status: 'failed', error: new Error('Audio device unavailable') })
    expect(group.label).toBe('voice')
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('cancels readable audio when a group rejects or discards a clip', async () => {
    const cancelled = vi.fn()
    const rejected = new ReadableStream({ cancel: cancelled })
    const queued = new ReadableStream({ cancel: cancelled })
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: new Promise(() => {}), stop: async () => ({ throughMs: 0 }) }) })
    const group = playback.openGroup('voice')
    void group.enqueue({ id: 'active', audio: new Blob() })
    void group.enqueue({ id: 'queued', audio: queued })
    await group.stop({ fadeMs: 0 })
    expect(await group.enqueue({ id: 'late', audio: rejected })).toBe('stopped')
    expect(cancelled).toHaveBeenCalledTimes(2)
  })

  it('waits for actual silence while dropping queued clips and isolating other groups', async () => {
    const silence = Promise.withResolvers<PlayedAudio>()
    const ended = Promise.withResolvers<PlayedAudio>()
    const play = vi.fn(() => ({ done: ended.promise, stop: () => silence.promise }))
    const playback = new Playback({ nowMs: () => 0, play })
    const group = playback.openGroup('alice')
    const first = group.enqueue({ id: 'one', audio: new Blob(['a']) })
    const second = group.enqueue({ id: 'two', audio: new Blob(['b']) })
    await expect.poll(() => play.mock.calls.length).toBe(1)
    const stopping = group.stop({ fadeMs: 100 })
    let silent = false
    void stopping.then(() => {
      silent = true
    })
    expect(await second).toBe('stopped')
    expect(await group.enqueue({ id: 'late', audio: new Blob() })).toBe('stopped')
    expect(silent).toBe(false)
    const other = playback.openGroup('bob')
    void other.enqueue({ id: 'other', audio: new Blob(['c']) })
    await expect.poll(() => play.mock.calls.length).toBe(2)
    silence.resolve({ throughMs: 125 })
    expect(await stopping).toEqual({ groupId: group.id, status: 'silent', played: [{ clipId: 'one', throughMs: 125 }] })
    expect(await first).toBe('stopped')
    ended.resolve({ throughMs: 500 })
    expect((await other.finish()).status).toBe('silent')
  })

  it('schedules a prepared blob at the active clip end before the active clip ends', async () => {
    const firstDone = Promise.withResolvers<PlayedAudio>()
    const secondDone = Promise.withResolvers<PlayedAudio>()
    let clockMs = 1000
    const play = vi.fn((clip: PlaybackClip) => ({
      done: clip.id === 'first' ? firstDone.promise : secondDone.promise,
      scheduledEndMs: (clip.startAtMs ?? clockMs) + 500,
      stop: async () => ({ throughMs: 0 }),
    }))
    const prepare = vi.fn(async (clip: PlaybackClip) => ({
      durationMs: 500,
      play: (scheduledClip: PlaybackClip) => play(scheduledClip),
    }))
    const group = new Playback({ nowMs: () => clockMs, play, prepare }).openGroup('voice')
    const first = group.enqueue({ id: 'first', audio: new Blob(['one']) })
    const second = group.enqueue({ id: 'second', audio: new Blob(['two']) })
    let firstSettled = false
    void first.then(() => {
      firstSettled = true
    })

    await expect.poll(() => play.mock.calls.length).toBe(1)
    await expect.poll(() => play.mock.calls.length).toBe(2)
    expect(play.mock.calls.map(([clip]) => clip.id)).toEqual(['first', 'second'])
    expect(play.mock.calls[1][0].startAtMs).toBe(1500)
    expect(firstSettled).toBe(false)
    expect(prepare.mock.calls.map(([clip]) => clip.id)).toEqual(['first', 'second'])

    firstDone.resolve({ throughMs: 500, interval: { startMs: 1000, endMs: 1500 } })
    expect(await first).toBe('ended')
    clockMs = 1500
    secondDone.resolve({ throughMs: 500, interval: { startMs: 1500, endMs: 2000 } })
    expect(await second).toBe('ended')
    expect((await group.finish()).played.map(clip => clip.interval)).toEqual([
      { startMs: 1000, endMs: 1500 },
      { startMs: 1500, endMs: 2000 },
    ])
  })

  it('does not start a prepared clip after abort, stop, or preparation failure', async () => {
    const preparation = Promise.withResolvers<{ durationMs: number, play: (clip: PlaybackClip) => { done: Promise<PlayedAudio>, scheduledEndMs: number, stop: () => Promise<PlayedAudio> } }>()
    const firstDone = Promise.withResolvers<PlayedAudio>()
    const play = vi.fn((clip: PlaybackClip) => ({ done: clip.id === 'first' ? firstDone.promise : Promise.resolve({ throughMs: 500 }), scheduledEndMs: 1500, stop: async () => ({ throughMs: 0 }) }))
    const prepare = vi.fn((clip: PlaybackClip) => clip.id === 'first'
      ? Promise.resolve({ durationMs: 500, play })
      : preparation.promise)
    const group = new Playback({ nowMs: () => 1000, play, prepare }).openGroup('voice')
    void group.enqueue({ id: 'first', audio: new Blob(['one']) })
    const abort = new AbortController()
    const second = group.enqueue({ id: 'second', audio: new Blob(['two']), signal: abort.signal })

    await expect.poll(() => prepare.mock.calls.length).toBe(2)
    abort.abort()
    expect(await second).toBe('stopped')
    preparation.resolve({ durationMs: 500, play })
    await Promise.resolve()
    expect(play).toHaveBeenCalledOnce()
    await group.stop({ fadeMs: 0 })

    const failedPrepare = vi.fn(async () => { throw new Error('Decode failed') })
    const failurePlayback = new Playback({ nowMs: () => 0, play: vi.fn(), prepare: failedPrepare }).openGroup('failure')
    expect(await failurePlayback.enqueue({ id: 'bad', audio: new Blob(['bad']) })).toBe('failed')
    expect(await failurePlayback.finish()).toMatchObject({ status: 'failed', error: new Error('Decode failed') })
  })

  it('keeps readable streams on the serial play path', async () => {
    const firstDone = Promise.withResolvers<PlayedAudio>()
    const secondDone = Promise.withResolvers<PlayedAudio>()
    const play = vi.fn((clip: PlaybackClip) => ({ done: clip.id === 'first' ? firstDone.promise : secondDone.promise, stop: async () => ({ throughMs: 0 }) }))
    const prepare = vi.fn(async () => ({ durationMs: 1, play }))
    const group = new Playback({ nowMs: () => 0, play, prepare }).openGroup('stream')
    const first = group.enqueue({ id: 'first', audio: new ReadableStream() })
    const second = group.enqueue({ id: 'second', audio: new ReadableStream() })

    expect(play).toHaveBeenCalledTimes(1)
    expect(prepare).not.toHaveBeenCalled()
    firstDone.resolve({ throughMs: 10 })
    expect(await first).toBe('ended')
    await expect.poll(() => play.mock.calls.length).toBe(2)
    secondDone.resolve({ throughMs: 10 })
    expect(await second).toBe('ended')
    await group.finish()
  })

  it('reports each clip on the driver clock so callers can align later output', async () => {
    const play = vi.fn((clip: PlaybackClip) => ({
      done: Promise.resolve({ throughMs: 500, interval: { startMs: clip.startAtMs ?? 1000, endMs: (clip.startAtMs ?? 1000) + 500 } }),
      stop: async () => ({ throughMs: 0 }),
    }))
    const playback = new Playback({ nowMs: () => 1000, play })
    const group = playback.openGroup('voice')
    const first = group.enqueue({ id: 'first', audio: new Blob(['a']) })
    expect(await first).toBe('ended')

    const receipt = await group.finish()
    const firstEnd = receipt.played[0].interval!.endMs
    const second = playback.openGroup('voice')
    void second.enqueue({ id: 'second', audio: new Blob(['b']), startAtMs: firstEnd + 2000 })

    expect(playback.nowMs()).toBe(1000)
    expect(receipt.played).toEqual([{ clipId: 'first', throughMs: 500, interval: { startMs: 1000, endMs: 1500 } }])
    expect(play).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'second', startAtMs: 3500 }))
    expect((await second.finish()).played).toEqual([{ clipId: 'second', throughMs: 500, interval: { startMs: 3500, endMs: 4000 } }])
  })

  it('rejects a clip start time that is not on the clock and releases its audio', () => {
    const cancelled = vi.fn()
    const group = new Playback({ nowMs: () => 0, play: vi.fn() }).openGroup('voice')

    expect(() => group.enqueue({ id: 'clip', audio: new ReadableStream({ cancel: cancelled }), startAtMs: Number.NaN })).toThrow('Clip start time must be finite')
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('exposes the driver output as a shared input that opens only while observed', async () => {
    let opened = 0
    let pushed: ReturnType<typeof createPushStream<PcmBlock>> | undefined
    const output: LiveAudioSource = {
      live: true,
      open: (signal) => {
        opened += 1
        pushed = createPushStream<PcmBlock>()
        signal.addEventListener('abort', () => pushed?.close(), { once: true })
        return pushed.stream
      },
    }
    const play = () => ({ done: new Promise<never>(() => {}), stop: async () => ({ throughMs: 0 }) })

    expect(new Playback({ nowMs: () => 0, play }).output).toBeUndefined()

    const playback = new Playback({ nowMs: () => 0, play, output })
    expect(opened).toBe(0)

    const abort = new AbortController()
    const levels: number[] = []
    const observer = observeLevel(playback.output!, abort.signal, level => levels.push(level))
    expect(opened).toBe(1)
    pushed!.write({ range: { sourceId: 'speech', startFrame: 0, endFrame: 50 }, sampleRate: 1000, channels: [new Float32Array(50).fill(1)] })
    await expect.poll(() => levels).toEqual([1])

    abort.abort()
    await observer.done
  })

  it('forwards graph connections to the driver', () => {
    const disconnect = vi.fn()
    const connect = vi.fn((_node: string) => disconnect)
    const play = () => ({ done: new Promise<never>(() => {}), stop: async () => ({ throughMs: 0 }) })

    expect(new Playback({ nowMs: () => 0, play }).connect).toBeUndefined()

    const playback = new Playback<string>({ nowMs: () => 0, play, connect })
    playback.connect!('lip-sync')()

    expect(connect).toHaveBeenCalledWith('lip-sync')
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('stops a clip that a reentrant onStart call stops before play returns', async () => {
    const silence = Promise.withResolvers<PlayedAudio>()
    const stop = vi.fn(() => silence.promise)
    let stopping: Promise<PlaybackReceipt> | undefined
    const group = new Playback({
      nowMs: () => 0,
      play: (clip) => {
        clip.onStart?.()
        return { done: new Promise<PlayedAudio>(() => {}), scheduledEndMs: 500, stop }
      },
    }).openGroup('voice')
    const clip = group.enqueue({ id: 'clip', audio: new Blob(['a']), onStart: () => {
      stopping = group.stop({ fadeMs: 20 })
    } })

    await expect.poll(() => stop.mock.calls.length).toBe(1)
    expect(stop).toHaveBeenCalledWith({ fadeMs: 20 })
    let silent = false
    void stopping!.then(() => {
      silent = true
    })
    await Promise.resolve()
    expect(silent).toBe(false)

    silence.resolve({ throughMs: 0 })
    expect(await stopping).toEqual({ groupId: group.id, status: 'silent', played: [{ clipId: 'clip', throughMs: 0 }] })
    expect(await clip).toBe('stopped')
  })

  it('starts a clip that a reentrant onStart call enqueues after the active clip ends', async () => {
    const firstDone = Promise.withResolvers<PlayedAudio>()
    const secondDone = Promise.withResolvers<PlayedAudio>()
    let clockMs = 1000
    const play = vi.fn((clip: PlaybackClip) => {
      clip.onStart?.()
      return {
        done: clip.id === 'first' ? firstDone.promise : secondDone.promise,
        stop: async () => ({ throughMs: 0 }),
      }
    })
    const group = new Playback({ nowMs: () => clockMs, play }).openGroup('voice')
    let second: Promise<'ended' | 'stopped' | 'failed'> | undefined
    const first = group.enqueue({ id: 'first', audio: new Blob(['one']), onStart: () => {
      second = group.enqueue({ id: 'second', audio: new Blob(['two']) })
    } })

    expect(play).toHaveBeenCalledOnce()
    expect(play.mock.calls[0][0].startAtMs).toBe(1000)

    clockMs = 1500
    firstDone.resolve({ throughMs: 500 })
    expect(await first).toBe('ended')
    await expect.poll(() => play.mock.calls.length).toBe(2)
    expect(play.mock.calls[1][0].startAtMs).toBeGreaterThanOrEqual(1500)

    secondDone.resolve({ throughMs: 500 })
    expect(await second).toBe('ended')
    expect((await group.finish()).played).toHaveLength(2)
  })

  it('moves a lookahead clip to the current clock when the active clip aborts', async () => {
    const clock = { ms: 1000 }
    const firstDone = Promise.withResolvers<PlayedAudio>()
    const secondDone = Promise.withResolvers<PlayedAudio>()
    const stop = vi.fn(async () => ({ throughMs: 0 }))
    const play = vi.fn((clip: PlaybackClip) => ({
      done: clip.id === 'first' ? firstDone.promise : secondDone.promise,
      scheduledEndMs: (clip.startAtMs ?? clock.ms) + 500,
      stop,
    }))
    const prepare = vi.fn(async () => ({
      durationMs: 500,
      play: (clip: PlaybackClip) => play(clip),
    }))
    const group = new Playback({ nowMs: () => clock.ms, play, prepare }).openGroup('voice')
    const abort = new AbortController()
    const first = group.enqueue({ id: 'first', audio: new Blob(['one']), signal: abort.signal })
    const second = group.enqueue({ id: 'second', audio: new Blob(['two']) })

    await expect.poll(() => play.mock.calls.length).toBe(2)
    expect(play.mock.calls[1][0].startAtMs).toBe(1500)

    clock.ms = 1200
    abort.abort()
    expect(await first).toBe('stopped')
    await expect.poll(() => play.mock.calls.length).toBe(3)
    expect(play.mock.calls[2][0]).toMatchObject({ id: 'second', startAtMs: 1200 })
    expect(stop).toHaveBeenCalledWith({ fadeMs: 0 })

    secondDone.resolve({ throughMs: 500, interval: { startMs: 1200, endMs: 1700 } })
    expect(await second).toBe('ended')
    expect((await group.finish()).played).toEqual([
      { clipId: 'first', throughMs: 0 },
      { clipId: 'second', throughMs: 500, interval: { startMs: 1200, endMs: 1700 } },
    ])
  })

  it('settles finish when a reentrant failure leaves a started clip without audio', async () => {
    const prepared = {
      durationMs: 100,
      play: (clip: PlaybackClip) => {
        clip.onStart?.()
        // A driver that violates the contract by starting nothing must fail the clip, not hang the group.
        return undefined as unknown as PlayingAudio
      },
    }
    const driver = {
      nowMs: () => 1000,
      play: () => {
        throw new Error('boom')
      },
      prepare: async () => prepared,
    }
    const group = new Playback(driver).openGroup('voice')
    const abort = new AbortController()
    const first = group.enqueue({ id: 'first', audio: new Blob(['a']), signal: abort.signal, onStart: () => abort.abort() })
    const second = group.enqueue({ id: 'second', audio: new ReadableStream() })
    let timer: ReturnType<typeof setTimeout> | undefined
    const hang = new Promise<'hang'>(resolve => timer = setTimeout(() => resolve('hang'), 500))
    const receipt = await Promise.race([group.finish(), hang])
    clearTimeout(timer)

    expect(receipt).not.toBe('hang')
    expect(await first).toBe('failed')
    expect(await second).toBe('failed')
  })
})
