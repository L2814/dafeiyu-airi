import type { LiveAudioSource, PcmBlock } from './audio-input'

import { nanoid } from 'nanoid/non-secure'

import { AudioInput } from './audio-input'

/**
 * How much of one clip was rendered, and when, on the driver clock.
 *
 * A caller aligns later output with `interval`, for example a clip that starts 2 seconds after this one ends.
 * Estimated rendered position is not proof of perception or an exact spoken word boundary.
 */
export interface PlayedAudio {
  readonly throughMs: number
  /** Driver clock milliseconds of the first and last rendered sample. Undefined when no audio was rendered. */
  readonly interval?: { readonly startMs: number, readonly endMs: number }
}

/** The group's output state when it settled, with the rendered audio of each clip that started. */
export type PlaybackReceipt = {
  readonly groupId: string
  readonly played: readonly ({ readonly clipId: string } & PlayedAudio)[]
} & ({ readonly status: 'silent' } | { readonly status: 'failed', readonly error: Error })

/** Clip cancellation stops only its audio and preserves the containing group's remaining queue. */
export interface PlaybackClip {
  readonly id: string
  readonly audio: Blob | ReadableStream<PcmBlock>
  readonly signal?: AbortSignal
  /**
   * Earliest driver clock time, in milliseconds, for the first sample. Omission starts when audio is ready.
   * A group still starts clips in order, so a clip never starts before the previous clip ends.
   */
  readonly startAtMs?: number
  /** The driver calls this when the first audio is scheduled for playback. */
  readonly onStart?: () => void
}

/** Stop resolves only after silence. Driver failure rejects instead of reporting false silence. */
export interface PlayingAudio {
  readonly done: Promise<PlayedAudio>
  /** Scheduled end on the driver's audio clock, available before the source renders. */
  readonly scheduledEndMs?: number
  stop: (options: { fadeMs: number }) => Promise<PlayedAudio>
}

/** A prepared clip can create a fresh playback node without decoding again. */
export interface PreparedPlayback {
  readonly durationMs: number
  play: (clip: PlaybackClip) => PlayingAudio
}

/**
 * The platform owns the audio clock, decoding, audio-clock fades, and owned node cleanup.
 *
 * `TNode` is the node type of the platform audio graph, for example `AudioNode` in a browser. A driver without a graph keeps `never`.
 */
export interface PlaybackDriver<TNode = never> {
  /** Current audio clock time in milliseconds. `startAtMs` and `PlayedAudio.interval` use this clock. */
  nowMs: () => number
  play: (clip: PlaybackClip) => PlayingAudio
  /** Prepares a clip's reusable playback resources without starting audio. */
  prepare?: (clip: PlaybackClip) => Promise<PreparedPlayback>
  /**
   * The mixed audio of every clip that this driver plays, as it leaves the driver.
   * A driver that cannot read its own output leaves it out.
   */
  readonly output?: LiveAudioSource
  /**
   * Connects a node of the platform graph to the mixed audio, after the fades of each clip. Returns the disconnection.
   * Use it for consumers that need a graph node, such as a lip sync worklet. A driver without a graph leaves it out.
   */
  connect?: (node: TNode) => () => void
}

/** Group identity is fresh even when labels match. Finished and stopped groups cannot reopen. */
export interface PlaybackGroup {
  readonly id: string
  /** The caller's name for diagnostics, for example a conversation turn. It does not affect playback. */
  readonly label: string
  enqueue: (clip: PlaybackClip) => Promise<'ended' | 'stopped' | 'failed'>
  finish: () => Promise<PlaybackReceipt>
  stop: (options: { fadeMs: number }) => Promise<PlaybackReceipt>
}

/** Conversation ownership stays outside this audio-only contract. */
export interface AudioPlayback<TNode = never> {
  /** Current driver clock time in milliseconds, for callers that compute `startAtMs`. */
  nowMs: () => number
  openGroup: (label: string) => PlaybackGroup
  /** The played audio as a shared input. Undefined when the driver cannot read its output. */
  readonly output?: AudioInput
  /** Connects a platform graph node to the played audio, see {@link PlaybackDriver.connect}. */
  readonly connect?: (node: TNode) => () => void
}

interface PendingClip {
  readonly clip: PlaybackClip
  readonly result: ReturnType<typeof Promise.withResolvers<'ended' | 'stopped' | 'failed'>>
  release: () => void
  preparation?: Promise<PreparedPlayback>
  prepared?: PreparedPlayback
  audio?: PlayingAudio
  /** Driver clock time of the first sample that the group requested for this clip. */
  startAtMs?: number
  /** True while the driver creates the playback and can call back into the group. */
  launching?: boolean
  /** True for a clip that the group scheduled after the active clip instead of waiting for its turn. */
  ahead?: boolean
  /** A stop that arrived while the clip was launching, applied when the audio exists. */
  stopOptions?: { fadeMs: number }
  stopStatus?: 'stopped' | 'failed'
  stopped?: boolean
  resolved?: boolean
}

function releaseClip(clip: PlaybackClip) {
  if (clip.audio instanceof ReadableStream)
    return clip.audio.cancel('Playback discarded the clip').catch(() => {})
}

class OutputGroup implements PlaybackGroup {
  readonly id = nanoid()
  private readonly completion = Promise.withResolvers<PlaybackReceipt>()
  /** Clips that wait for their turn. */
  private readonly pending: PendingClip[] = []
  /** Clips that wait for preparation before they start. */
  private readonly starting: PendingClip[] = []
  /** Clips that the driver started, oldest first. */
  private readonly scheduled: PendingClip[] = []
  private readonly played = new Map<string, PlayedAudio>()
  private readonly ids = new Set<string>()
  private sealed = false
  private stopping = false
  private settled = false
  private stoppingAudio = 0
  private launching = 0
  private fatalError: Error | undefined

  constructor(private readonly driver: PlaybackDriver, readonly label: string) {}

  enqueue(clip: PlaybackClip) {
    if (clip.startAtMs !== undefined && !Number.isFinite(clip.startAtMs)) {
      void releaseClip(clip)
      throw new Error('Clip start time must be finite')
    }
    if (this.sealed || this.stopping || clip.signal?.aborted) {
      void releaseClip(clip)
      return Promise.resolve('stopped' as const)
    }
    if (this.ids.has(clip.id)) {
      void releaseClip(clip)
      return Promise.resolve('failed' as const)
    }
    this.ids.add(clip.id)
    const entry: PendingClip = {
      clip,
      result: Promise.withResolvers<'ended' | 'stopped' | 'failed'>(),
      release: () => {},
    }
    this.pending.push(entry)
    this.listenForAbort(entry)
    this.prepare(entry)
    this.pump()
    return entry.result.promise
  }

  finish() {
    this.sealed = true
    this.pump()
    return this.completion.promise
  }

  stop(options: { fadeMs: number }) {
    if (!Number.isFinite(options.fadeMs) || options.fadeMs < 0)
      throw new Error('Fade duration must be finite and nonnegative')
    if (this.stopping || this.settled)
      return this.completion.promise
    this.sealed = true
    this.stopping = true
    for (const entry of this.pending.splice(0))
      this.discard(entry, 'stopped')
    for (const entry of this.starting.splice(0))
      this.discard(entry, 'stopped')
    for (const entry of this.scheduled.splice(0))
      this.stopEntry(entry, options, 'stopped')
    this.settleWhenQuiet()
    return this.completion.promise
  }

  private listenForAbort(entry: PendingClip) {
    const abort = () => {
      if (entry.resolved || this.settled)
        return
      const pendingIndex = this.pending.indexOf(entry)
      if (pendingIndex !== -1) {
        this.pending.splice(pendingIndex, 1)
        this.discard(entry, 'stopped')
        this.pump()
        return
      }
      const startingIndex = this.starting.indexOf(entry)
      if (startingIndex !== -1) {
        this.starting.splice(startingIndex, 1)
        this.discard(entry, 'stopped')
        this.pump()
        return
      }
      const scheduledIndex = this.scheduled.indexOf(entry)
      if (scheduledIndex === -1)
        return
      this.scheduled.splice(scheduledIndex, 1)
      this.stopEntry(entry, { fadeMs: 0 }, 'stopped')
      this.rescheduleNext()
      this.pump()
    }
    entry.release = () => entry.clip.signal?.removeEventListener('abort', abort)
    entry.clip.signal?.addEventListener('abort', abort, { once: true })
    if (entry.clip.signal?.aborted)
      abort()
  }

  /** Starts preparation at enqueue, so a Blob decodes while an earlier clip renders. */
  private prepare(entry: PendingClip) {
    if (!this.driver.prepare || !(entry.clip.audio instanceof Blob))
      return
    let preparation: Promise<PreparedPlayback>
    try {
      preparation = this.driver.prepare(entry.clip)
    }
    catch (cause) {
      preparation = Promise.reject(cause)
    }
    entry.preparation = preparation
    // A clip that leaves the queue before preparation settles keeps its rejection handled.
    preparation.catch(() => {})
  }

  /** Starts the head clip. Schedules one prepared lookahead clip while the active clip renders. */
  private pump() {
    if (this.settled || this.stopping)
      return
    if (!this.scheduled.length) {
      if (this.starting.length)
        return
      const entry = this.pending.shift()
      if (entry)
        this.startHead(entry)
      else if (this.sealed)
        this.settleWhenQuiet()
      return
    }
    if (this.starting.length || this.scheduled.length > 1 || !this.pending.length)
      return
    const previous = this.scheduled[0]
    const next = this.pending[0]
    if (!this.driver.prepare || !(previous.clip.audio instanceof Blob) || !(next.clip.audio instanceof Blob))
      return
    const earliestStartMs = this.scheduledEnd(previous)
    if (earliestStartMs === undefined)
      return
    this.pending.shift()
    next.ahead = true
    this.startPrepared(next, earliestStartMs)
  }

  /** Starts the head clip. A Blob starts from its preparation, other audio starts at once. */
  private startHead(entry: PendingClip) {
    const earliestStartMs = this.driver.nowMs()
    if (entry.preparation) {
      this.startPrepared(entry, earliestStartMs)
      return
    }
    const startAtMs = this.startTime(entry.clip, earliestStartMs)
    this.startEntry(entry, startAtMs, () => this.driver.play({ ...entry.clip, startAtMs }))
  }

  private startPrepared(entry: PendingClip, earliestStartMs: number) {
    this.starting.push(entry)
    void this.prepareAndPlay(entry, earliestStartMs)
  }

  private async prepareAndPlay(entry: PendingClip, earliestStartMs: number) {
    let prepared: PreparedPlayback
    try {
      prepared = await entry.preparation!
    }
    catch (cause) {
      this.removeStarting(entry)
      if (!entry.stopped)
        this.failEntry(entry, cause)
      return
    }
    this.removeStarting(entry)
    if (entry.stopped || this.settled || this.stopping)
      return
    entry.prepared = prepared
    // A lookahead clip that lost its predecessor starts now instead of at the old end.
    const earliest = this.scheduled.length ? earliestStartMs : this.driver.nowMs()
    const startAtMs = this.startTime(entry.clip, earliest)
    this.startEntry(entry, startAtMs, () => prepared.play({ ...entry.clip, startAtMs }))
  }

  /**
   * Starts one clip and records it before the driver runs. The driver can call back into the
   * group from play, so the entry is visible to stop, abort, and failure at that point.
   */
  private startEntry(entry: PendingClip, startAtMs: number, play: () => PlayingAudio) {
    entry.startAtMs = startAtMs
    entry.launching = true
    this.launching += 1
    if (this.scheduled.indexOf(entry) === -1)
      this.scheduled.push(entry)
    let audio: PlayingAudio | undefined
    try {
      audio = play()
    }
    catch (cause) {
      this.endLaunch(entry)
      this.failEntry(entry, cause)
      return
    }
    if (!audio) {
      this.endLaunch(entry)
      this.failEntry(entry, new Error('Playback driver did not start the clip'))
      return
    }
    entry.audio = audio
    this.endLaunch(entry)
    if (entry.stopped) {
      // A reentrant onStart call stopped this clip before play returned. Stop the audio it created.
      this.stopEntry(entry, entry.stopOptions ?? { fadeMs: 0 }, entry.stopStatus ?? 'stopped')
      return
    }
    void audio.done.then(
      receipt => this.audioFinished(entry, receipt, audio),
      cause => this.audioFailed(entry, audio, cause),
    )
    this.pump()
  }

  private endLaunch(entry: PendingClip) {
    entry.launching = false
    this.launching -= 1
  }

  /** Moves a lookahead clip to the current clock after the active clip leaves the queue. */
  private rescheduleNext() {
    const next = this.scheduled[0]
    if (!next?.ahead || !next.prepared || !next.audio)
      return
    const previous = next.audio
    next.ahead = false
    next.audio = undefined
    void previous.stop({ fadeMs: 0 }).catch(() => {})
    const startAtMs = this.startTime(next.clip, this.driver.nowMs())
    const prepared = next.prepared
    this.startEntry(next, startAtMs, () => prepared.play({ ...next.clip, startAtMs }))
  }

  private startTime(clip: PlaybackClip, earliestStartMs: number) {
    return Math.max(earliestStartMs, clip.startAtMs ?? earliestStartMs)
  }

  private scheduledEnd(entry: PendingClip) {
    if (entry.audio?.scheduledEndMs !== undefined)
      return entry.audio.scheduledEndMs
    if (entry.prepared && entry.startAtMs !== undefined)
      return entry.startAtMs + entry.prepared.durationMs
    return undefined
  }

  private audioFinished(entry: PendingClip, receipt: PlayedAudio, audio: PlayingAudio) {
    if (entry.audio !== audio || entry.stopped || this.settled)
      return
    const index = this.scheduled.indexOf(entry)
    if (index === -1)
      return
    this.scheduled.splice(index, 1)
    entry.release()
    this.played.set(entry.clip.id, receipt)
    this.resolveEntry(entry, 'ended')
    this.pump()
  }

  private audioFailed(entry: PendingClip, audio: PlayingAudio, cause: unknown) {
    if (entry.audio !== audio || entry.stopped || this.settled)
      return
    this.fail(cause)
  }

  private stopEntry(entry: PendingClip, options: { fadeMs: number }, status: 'stopped' | 'failed') {
    entry.stopped = true
    if (entry.launching) {
      // The driver has not returned the audio yet. The launch path stops it when play returns.
      entry.stopOptions = options
      entry.stopStatus = status
      return
    }
    const audio = entry.audio
    if (!audio) {
      this.discard(entry, status)
      return
    }
    this.stoppingAudio += 1
    let stopping: Promise<PlayedAudio>
    try {
      stopping = audio.stop(options)
    }
    catch (cause) {
      stopping = Promise.reject(cause)
    }
    void stopping.then((receipt) => {
      this.played.set(entry.clip.id, receipt)
      entry.release()
      this.resolveEntry(entry, status)
    }, (cause) => {
      entry.release()
      this.resolveEntry(entry, 'failed')
      this.fail(cause)
    }).finally(() => {
      this.stoppingAudio -= 1
      this.settleWhenQuiet()
    })
  }

  private discard(entry: PendingClip, status: 'stopped' | 'failed') {
    entry.stopped = true
    entry.release()
    void releaseClip(entry.clip)
    this.resolveEntry(entry, status)
  }

  private failEntry(entry: PendingClip, cause: unknown) {
    entry.stopped = true
    this.removePending(entry)
    this.removeStarting(entry)
    this.removeScheduled(entry)
    entry.release()
    void releaseClip(entry.clip)
    this.resolveEntry(entry, 'failed')
    this.fail(cause)
  }

  private resolveEntry(entry: PendingClip, status: 'ended' | 'stopped' | 'failed') {
    if (entry.resolved)
      return
    entry.resolved = true
    entry.result.resolve(status)
  }

  private removePending(entry: PendingClip) {
    const index = this.pending.indexOf(entry)
    if (index !== -1)
      this.pending.splice(index, 1)
  }

  private removeStarting(entry: PendingClip) {
    const index = this.starting.indexOf(entry)
    if (index !== -1)
      this.starting.splice(index, 1)
  }

  private removeScheduled(entry: PendingClip) {
    const index = this.scheduled.indexOf(entry)
    if (index !== -1)
      this.scheduled.splice(index, 1)
  }

  private fail(cause: unknown) {
    if (this.settled)
      return
    if (this.fatalError) {
      // A later failure can be the last launch that kept the group from settling. Retry the check
      // so finish() cannot hang after a reentrant failure.
      this.settleWhenQuiet()
      return
    }
    this.fatalError = cause instanceof Error ? cause : new Error('Playback failed', { cause })
    this.sealed = true
    this.stopping = true
    for (const entry of this.pending.splice(0))
      this.discard(entry, 'failed')
    for (const entry of this.starting.splice(0))
      this.discard(entry, 'failed')
    for (const entry of this.scheduled.splice(0))
      this.stopEntry(entry, { fadeMs: 0 }, 'failed')
    this.settleWhenQuiet()
  }

  private settleWhenQuiet() {
    if (this.settled || this.launching || this.stoppingAudio || this.pending.length || this.starting.length || this.scheduled.length)
      return
    if (!this.sealed)
      return
    this.complete(this.fatalError)
  }

  private complete(error?: Error) {
    if (this.settled)
      return
    this.settled = true
    const played = [...this.played].map(([clipId, audio]) => ({ clipId, ...audio }))
    this.completion.resolve(error ? { groupId: this.id, played, status: 'failed', error } : { groupId: this.id, played, status: 'silent' })
  }
}

/** Keeps group queues independent. It does not interpret speech signals or notify an agent. */
export class Playback<TNode = never> implements AudioPlayback<TNode> {
  /**
   * The played audio as a shared input, for observers such as a level meter. Undefined when the driver cannot read its output.
   *
   * The first subscriber opens the tap of the driver and the last one closes it, so an unobserved playback costs nothing.
   */
  readonly output: AudioInput | undefined
  readonly connect: ((node: TNode) => () => void) | undefined

  constructor(private readonly driver: PlaybackDriver<TNode>) {
    this.output = driver.output ? new AudioInput(driver.output) : undefined
    this.connect = driver.connect ? node => driver.connect!(node) : undefined
  }

  nowMs() {
    return this.driver.nowMs()
  }

  openGroup(label: string): PlaybackGroup {
    return new OutputGroup(this.driver, label)
  }
}
