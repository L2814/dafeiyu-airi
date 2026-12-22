import type { Live2DContext } from '@proj-airi/stage-ui-live2d'
import { computed, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import {
  createLive2DCommandRunner,
  listLive2DCatalog,
  resolveLive2DExpressionName,
  resolveLive2DMotionFile,
} from './live2d-command'
import { createLive2DPerformanceController } from './live2d-performance'

function createMockLive2D(): Live2DContext & {
  calls: { expressions: any[], motions: string[], resets: number }
} {
  const calls = { expressions: [] as any[], motions: [] as string[], resets: 0 }
  const exprList = ref([
    { name: '开心脸', fileName: 'happy.exp3.json', parameters: [] },
    { name: 'AngryFace', fileName: 'angry.exp3.json', parameters: [] },
  ])
  const motList = ref([
    { group: 'IDLE', fileName: 'IDLE.motion3.json', index: 0 },
    { group: 'Angry', fileName: 'Angry_0.motion3.json', index: 0 },
    { group: '狗尾草切换出来', fileName: 'tail_on.motion3.json', index: 0 },
  ])

  const live2d = {
    calls,
    expressions: {
      enabled: computed(() => exprList.value),
      available: computed(() => exprList.value),
      execute: vi.fn(async (req: any) => {
        calls.expressions.push(req)
        return true
      }),
      resetExecution: vi.fn(async () => {
        calls.resets += 1
        return true
      }),
    },
    motions: {
      enabled: computed(() => motList.value),
      available: computed(() => motList.value),
      resolve: vi.fn((fileName: string) => motList.value.find(m => m.fileName === fileName)),
      execute: vi.fn(async (fileName: string) => {
        if (!motList.value.some(m => m.fileName === fileName))
          return false
        calls.motions.push(fileName)
        return true
      }),
    },
  } as unknown as Live2DContext & { calls: { expressions: any[], motions: string[], resets: number } }

  return live2d
}

describe('live2d-command', () => {
  it('resolves expressions and motions flexibly and lists live catalog', () => {
    const live2d = createMockLive2D()
    const cat = listLive2DCatalog(live2d)
    expect(cat.expressions).toHaveLength(2)
    expect(cat.motions).toHaveLength(3)

    expect(resolveLive2DExpressionName(live2d, 'angryface')).toBe('AngryFace')
    expect(resolveLive2DExpressionName(live2d, 'happy.exp3.json')).toBe('开心脸')
    expect(resolveLive2DMotionFile(live2d, 'angry')).toBe('Angry_0.motion3.json')
    expect(resolveLive2DMotionFile(live2d, '狗尾草切换出来')).toBe('tail_on.motion3.json')
  })

  it('deduplicates commandId and plays demo sequence excluding IDLE, restoring IDLE cleanly', async () => {
    const live2d = createMockLive2D()
    const runner = createLive2DCommandRunner(live2d)

    const dup1 = await runner.execute({ commandId: 'cmd-1', action: 'expression', name: '开心脸', durationSeconds: 2 })
    const dup2 = await runner.execute({ commandId: 'cmd-1', action: 'expression', name: '开心脸', durationSeconds: 2 })
    expect(dup1.executed).toBe(true)
    expect(dup2.executed).toBe(false)
    expect(live2d.calls.expressions).toHaveLength(1)

    const demo = await runner.execute({
      commandId: 'cmd-demo',
      action: 'demo',
      mode: 'all',
      durationSeconds: 0.5,
    })
    expect(demo.executed).toBe(true)
    expect(demo.stepsRun).toBe(4)
    expect(live2d.calls.motions).toEqual(['Angry_0.motion3.json', 'tail_on.motion3.json', 'IDLE.motion3.json'])
    expect(live2d.calls.resets).toBeGreaterThanOrEqual(1)
  })

  it('defaults expression hold to 15s, supports duration=0 persistent hold, and guards settleToIdle while held', async () => {
    const live2d = createMockLive2D()
    const runner = createLive2DCommandRunner(live2d)
    const performer = createLive2DPerformanceController(live2d, {
      shouldHoldExternalPose: () => Date.now() < runner.getActiveHoldUntil(),
    })

    // Default duration -> 15s
    await runner.execute({ commandId: 'def-exp', action: 'expression', name: '开心脸' })
    expect(live2d.calls.expressions.at(-1)).toEqual({ name: '开心脸', duration: 15 })
    expect(runner.getActiveHoldUntil()).toBeGreaterThan(Date.now() + 14_000)

    // TTS finishing must NOT reset an externally commanded pose while held
    performer.onSpeakingChange(true)
    performer.onSpeakingChange(false)
    await Promise.resolve()
    expect(live2d.calls.resets).toBe(0)

    // Explicit persistent hold (durationSeconds=0) holds until reset
    await runner.execute({ commandId: 'persist-exp', action: 'expression', name: 'AngryFace', durationSeconds: 0 })
    expect(live2d.calls.expressions.at(-1)).toEqual({ name: 'AngryFace', duration: 0 })
    expect(runner.getActiveHoldUntil()).toBe(Number.POSITIVE_INFINITY)

    await runner.execute({ commandId: 'reset-exp', action: 'reset' })
    expect(runner.getActiveHoldUntil()).toBe(0)
    expect(live2d.calls.resets).toBe(1)
  })
})
