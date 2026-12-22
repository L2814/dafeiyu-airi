import { describe, expect, it, vi } from 'vitest'
import { classifyReplyPerformance, createLive2DPerformanceController } from './live2d-performance'
import { computeVoiceMouthLevel } from './voice'

describe('Live2D performance cue mapper & controller', () => {
  it('classifies ACT tags and Chinese/emoji cues into 大肥鱼 expressions & motions', () => {
    expect(classifyReplyPerformance('<|ACT {"emotion":"happy"}|>你好呀')).toMatchObject({
      kind: 'happy',
      motions: ['emo-happy.motion3.json'],
    })
    expect(classifyReplyPerformance('主人我也最喜欢你啦 💕')).toMatchObject({
      kind: 'affection',
      expressions: ['爱心眼', '脸红', '＞＜'],
    })
    expect(classifyReplyPerformance('原因排查下来是端口配置冲突导致日志报错，建议这样改')).toMatchObject({
      kind: 'explain',
      motions: ['motion-3.motion3.json', 'emo-think.motion3.json'],
      expressions: ['黑框眼镜', '竖食指开'],
      restoreMotion: 'motion-4.motion3.json',
    })
    expect(classifyReplyPerformance('拜拜，明天见啦~')).toMatchObject({
      kind: 'wave',
      restoreMotion: 'motion.motion3.json',
    })
    expect(classifyReplyPerformance('居然真的成功了？！')).toMatchObject({
      kind: 'surprise',
    })
  })

  it('plays matched motion/expression and settles back to restoreMotion when speaking stops', async () => {
    const executedMotions: string[] = []
    const executedExpressions: Array<{ name: string, duration?: number }> = []
    let resetCount = 0

    const availableSet = new Set([
      'motion-3.motion3.json',
      'motion-4.motion3.json',
      'IDLE.motion3.json',
    ])
    const mockLive2D = {
      motions: {
        resolve: (fileName: string) => (availableSet.has(fileName) ? { fileName, group: 'test', index: 0 } : undefined),
        execute: vi.fn(async (fileName: string) => {
          executedMotions.push(fileName)
          return true
        }),
      },
      expressions: {
        enabled: { value: [{ name: '黑框眼镜' }, { name: '＞＜' }] },
        execute: vi.fn(async (req: { name: string, duration?: number }) => {
          executedExpressions.push(req)
          return true
        }),
        resetExecution: vi.fn(async () => {
          resetCount += 1
          return true
        }),
      },
    } as any

    const controller = createLive2DPerformanceController(mockLive2D)
    await controller.performReply('排查下来这个bug的原因主要是端口冲突，所以要修改配置。', true)

    expect(executedMotions).toEqual(['motion-3.motion3.json'])
    expect(executedExpressions[0].name).toBe('黑框眼镜')
    expect(executedExpressions[0].duration).toBeGreaterThanOrEqual(18)

    controller.onSpeakingChange(false)
    await vi.waitFor(() => {
      expect(resetCount).toBe(1)
      expect(executedMotions).toEqual(['motion-3.motion3.json', 'motion-4.motion3.json'])
    })
    controller.dispose()
  })

  it('computes smooth syllable mouth level from speech-band energy', () => {
    const timeDomain = new Uint8Array(1024).fill(128)
    const freqData = new Uint8Array(512).fill(0)
    // Inject strong voice formant bin energy (~500 Hz - 1500 Hz)
    for (let i = 10; i < 45; i++) freqData[i] = 180
    for (let i = 0; i < timeDomain.length; i++) {
      timeDomain[i] = i % 2 === 0 ? 158 : 98
    }

    const active = computeVoiceMouthLevel({
      timeDomain,
      freqData,
      sampleRate: 48000,
      prevLevel: 0,
      dtSec: 0.03,
      fallbackElapsedSec: 0.1,
    })
    expect(active).toBeGreaterThan(0.9)
    expect(active).toBeLessThanOrEqual(2.6)

    // Decay smoothly rather than dropping straight to zero when sound pauses
    const silentTime = new Uint8Array(1024).fill(128)
    const silentFreq = new Uint8Array(512).fill(0)
    const decaying = computeVoiceMouthLevel({
      timeDomain: silentTime,
      freqData: silentFreq,
      sampleRate: 48000,
      prevLevel: active,
      dtSec: 0.016,
      fallbackElapsedSec: 0.12,
    })
    expect(decaying).toBeLessThan(active)
    expect(decaying).toBeGreaterThan(0.5)
  })
})
