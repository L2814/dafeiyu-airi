import type { LiveAudioSource, PlaybackClip, PlaybackDriver, PlayingAudio, PreparedPlayback } from '@proj-airi/pipelines-audio'

import type { AudioOutputSource } from './audio-output'

import { AudioOutput } from './audio-output'
import { audioNodeSource } from './sources'

/**
 * Plays owned nodes in a borrowed context. The context clock is the playback clock.
 * Fade completion follows source ended events on that clock.
 *
 * Every clip plays into one mix node, which connects to `destination`. `output` reads that mix and `connect` attaches a
 * node to it, so an observer hears what this playback plays, after the clip fades and before any volume after `destination`.
 */
export class BrowserPlayback implements PlaybackDriver<AudioNode> {
  readonly output: LiveAudioSource
  private readonly mix: GainNode
  private readonly decoding = new WeakMap<Blob, Promise<AudioBuffer>>()
  private readonly decoded = new WeakMap<Blob, AudioBuffer>()

  constructor(private readonly context: AudioContext, options?: { destination?: AudioNode }) {
    this.mix = context.createGain()
    this.mix.connect(options?.destination ?? context.destination)
    this.output = audioNodeSource(this.mix, context)
  }

  connect(node: AudioNode) {
    this.mix.connect(node)
    return () => {
      try {
        this.mix.disconnect(node)
      }
      catch {
        // The node already left the graph, for example because its context closed.
      }
    }
  }

  nowMs() {
    return this.context.currentTime * 1000
  }

  /**
   * Decodes a Blob before its turn, so the next clip reaches the audio clock while the active clip renders.
   *
   * The decoded buffer stays while the Blob is alive. A ReadableStream has no preparation and keeps the serial path.
   */
  async prepare(clip: PlaybackClip): Promise<PreparedPlayback> {
    if (!(clip.audio instanceof Blob))
      throw new Error('Only Blob clips can be prepared')
    const buffer = await this.decode(clip.audio)
    return {
      durationMs: buffer.duration * 1000,
      play: scheduled => this.createOutput(scheduled, buffer),
    }
  }

  play(clip: PlaybackClip): PlayingAudio {
    if (clip.audio instanceof Blob)
      return this.createOutput(clip, this.decoded.get(clip.audio) ?? this.decode(clip.audio))
    return this.createOutput(clip, clip.audio)
  }

  private createOutput(clip: PlaybackClip, audio: AudioOutputSource) {
    return new AudioOutput(this.context, audio, this.mix, { startAtMs: clip.startAtMs, onStart: clip.onStart })
  }

  /** Decodes one Blob once, also when prepare and play ask for the same Blob. */
  private decode(blob: Blob) {
    const decoding = this.decoding.get(blob)
    if (decoding)
      return decoding
    const pending = blob.arrayBuffer()
      .then(data => this.context.decodeAudioData(data))
      .then((buffer) => {
        this.decoded.set(blob, buffer)
        return buffer
      })
    const attempt = pending.catch((cause) => {
      // A failed decode must not block a later attempt for the same Blob.
      if (this.decoding.get(blob) === attempt)
        this.decoding.delete(blob)
      throw cause
    })
    this.decoding.set(blob, attempt)
    return attempt
  }
}
