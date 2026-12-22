import { describe, expect, it } from 'vitest'
import { classifyReplyPerformance, computeNormalizedSpeechMouth } from './live2d-performance'

describe('stage-tamagotchi Live2D cue & lip-sync helpers', () => {
  it('detects leading tone tags and text cues cleanly', () => {
    expect(classifyReplyPerformance('[认真] 先排查一下端口监听情况')).toMatchObject({
      kind: 'explain',
      expressions: ['黑框眼镜', '竖食指开'],
      restoreMotion: 'motion-4.motion3.json',
    })
    expect(classifyReplyPerformance('[笑] 太好啦')).toMatchObject({
      kind: 'happy',
    })
    expect(classifyReplyPerformance('喜欢！谢谢主人的波波奶茶 💕')).toMatchObject({
      kind: 'affection',
      expressions: ['爱心眼', '脸红', '＞＜'],
    })
  })

  it('normalizes speech mouth within [0, 1] using formant-band energy', () => {
    const timeDomain = new Uint8Array(1024).fill(128)
    const freqData = new Uint8Array(512).fill(0)
    for (let i = 10; i < 45; i++) freqData[i] = 175
    for (let i = 0; i < timeDomain.length; i++) timeDomain[i] = i % 2 === 0 ? 156 : 100

    const mouth = computeNormalizedSpeechMouth({
      timeDomain,
      freqData,
      sampleRate: 48000,
      prevMouth: 0,
      dtSec: 0.03,
      fallbackElapsedSec: 0.1,
    })
    expect(mouth).toBeGreaterThan(0.35)
    expect(mouth).toBeLessThanOrEqual(1)
  })
})
