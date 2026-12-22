import { describe, expect, it, vi } from 'vitest'
import {
  buildInterruptionPromptContext,
  createClauseStreamTracker,
  createStreamingSpeechQueue,
  isLikelySelfEcho,
  splitSpeakableClauses,
} from './streaming-speech-queue'

describe('streaming-speech-queue', () => {
  it('slices streaming text at punctuation and <= 42-char limits while holding unclosed markdown', () => {
    // Holds incomplete markdown link until closing paren arrives
    const partial = splitSpeakableClauses('好呀，先看看 [这个文件](file:///tmp', false)
    expect(partial.clauses).toEqual([])

    const closed = splitSpeakableClauses('好呀，先看看 [这个文件](file:///tmp/a.ts)。然后继续测试吧！', false)
    expect(closed.clauses).toEqual(['好呀，先看看 [这个文件](file:///tmp/a.ts)。', '然后继续测试吧！'])
    expect(closed.rest).toBe('')

    // Tiny interjection (< 6 spoken chars) stays merged into the following sentence for clean TTS synthesis
    const interjection = splitSpeakableClauses('呜哇！你终于来啦！', true)
    expect(interjection.clauses).toEqual(['呜哇！你终于来啦！'])

    // Long clause with commas splits cleanly below 42 chars
    const longBuf = '第一部分其实已经写好了，接下来我们直接测试一下语音合成速度，最后再看下效果。'
    const sliced = splitSpeakableClauses(longBuf, true)
    expect(sliced.clauses.length).toBeGreaterThanOrEqual(2)
    for (const c of sliced.clauses)
      expect(Array.from(c).length).toBeLessThanOrEqual(42)
  })

  it('tracks incremental deltas cleanly and preserves leading tone tags', () => {
    const tracker = createClauseStreamTracker()
    const step1 = tracker.pushText('[开心] 你好呀，')
    expect(step1).toEqual([])

    const step2 = tracker.pushText('[开心] 你好呀，我已经准备好啦！接下来我们')
    expect(step2.length).toBe(1)
    expect(step2[0].plain).toBe('你好呀，我已经准备好啦！')
    expect(step2[0].forBrain).toBe('[开心] 你好呀，我已经准备好啦！')

    const step3 = tracker.pushText('[开心] 你好呀，我已经准备好啦！接下来我们继续测试', true)
    expect(step3.length).toBe(1)
    expect(step3[0].plain).toBe('接下来我们继续测试')
    expect(step3[0].forBrain).toBe('[开心] 接下来我们继续测试')
  })

  it('prefetches lookahead TTS blobs and captures spoken/unspoken progress on interruption', async () => {
    const synthCalls: string[] = []
    let releaseFirstAudio!: () => void

    const queue = createStreamingSpeechQueue({
      maxPrefetch: 2,
      synthesizeBlob: async (_forBrain, plain) => {
        synthCalls.push(plain)
        return new Blob(['RIFF'], { type: 'audio/wav' })
      },
      playAudio: async () => {
        await new Promise<void>((resolve) => {
          releaseFirstAudio = resolve
        })
      },
      onSpeakingChange: () => {},
    })

    // Polyfill minimal browser globals for Node vitest environment
    const origUrl = globalThis.URL
    const origAudio = (globalThis as any).Audio
    ;(globalThis as any).URL = {
      ...origUrl,
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {},
    }
    ;(globalThis as any).Audio = class extends EventTarget {
      duration = 4
      currentTime = 2
      pause() {}
      removeAttribute() {}
      load() {}
    }

    try {
      queue.startTurn()
      queue.enqueue([
        { raw: '第一句说四字。', forBrain: '第一句说四字', plain: '第一句说四字' },
        { raw: '第二句还没说完。', forBrain: '第二句还没说完', plain: '第二句还没说完' },
      ])

      // Wait a microtask tick for prefetch & playback to enter playAudio on item 1
      await vi.waitFor(() => {
        expect(synthCalls).toEqual(['第一句说四字', '第二句还没说完'])
      })

      const snap = queue.interruptAndSnapshot(10_000)
      expect(snap).not.toBeNull()
      expect(snap?.spokenText).toBe('第一句')
      expect(snap?.unspokenText).toContain('说四字')
      expect(snap?.unspokenText).toContain('第二句还没说完')

      const prompt = buildInterruptionPromptContext('先停一下', snap, 12_000)
      expect(prompt).toContain('第一句')
      expect(prompt).toContain('第二句还没说完')
      expect(prompt).toContain('先停一下')

      // Expired interruption snapshot should not pollute later turns
      expect(buildInterruptionPromptContext('你好', snap, 50_000)).toBe('你好')
      releaseFirstAudio?.()
    }
    finally {
      globalThis.URL = origUrl
      ;(globalThis as any).Audio = origAudio
    }
  })

  it('recovers immediately when startTurn() and enqueue() interrupt an unended playAudio promise in the same tick', async () => {
    const played: string[] = []
    const speakingHistory: boolean[] = []

    const queue = createStreamingSpeechQueue({
      maxPrefetch: 2,
      synthesizeBlob: async (_forBrain, plain) => new Blob([plain], { type: 'audio/wav' }),
      playAudio: async (_audio, _blobUrl, signal) => {
        if (played.length === 0) {
          played.push('turn1-hang')
          // Deliberately never resolve on its own (simulates audio element paused before playback)
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
          return
        }
        played.push('turn2-ok')
      },
      onSpeakingChange: s => speakingHistory.push(s),
    })

    const origUrl = globalThis.URL
    const origAudio = (globalThis as any).Audio
    ;(globalThis as any).URL = { ...origUrl, createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} }
    ;(globalThis as any).Audio = class extends EventTarget { duration = 2; currentTime = 0; pause() {}; removeAttribute() {}; load() {} }

    try {
      queue.startTurn()
      queue.enqueue([{ raw: '第一轮。', forBrain: '第一轮', plain: '第一轮' }])
      await vi.waitFor(() => expect(played).toEqual(['turn1-hang']))

      // Replace turn synchronously in the same tick: must NOT deadlock pumping!
      queue.startTurn()
      queue.enqueue([{ raw: '第二轮。', forBrain: '第二轮', plain: '第二轮' }])

      await vi.waitFor(() => expect(played).toEqual(['turn1-hang', 'turn2-ok']))
      expect(speakingHistory.at(-1)).toBe(false)
    }
    finally {
      globalThis.URL = origUrl
      ;(globalThis as any).Audio = origAudio
    }
  })

  it('detects assistant self-echo transcripts without blocking real user replies', () => {
    const spoken = ['哼本鲸鱼本来就可爱嘛', '再多夸两句嘛人家超爱听']
    expect(isLikelySelfEcho('本来就可爱嘛', spoken)).toBe(true)
    expect(isLikelySelfEcho('本金鱼本来就可爱吗', spoken)).toBe(true)
    expect(isLikelySelfEcho('好呀', spoken)).toBe(false)
    expect(isLikelySelfEcho('帮我查一下今天天气', spoken)).toBe(false)
  })
})
