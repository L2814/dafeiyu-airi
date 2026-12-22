import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

import {
  computeGiftPileFillRatio,
  solveDropPairCollisions,
  useGiftCollisionPhysics,
} from './useGiftCollisionPhysics'

describe('useGiftCollisionPhysics piling & burial', () => {
  let fakeNow = 1000
  let queuedFrame: FrameRequestCallback | null = null

  beforeEach(() => {
    fakeNow = 1000
    queuedFrame = null
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      queuedFrame = cb
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {
      queuedFrame = null
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stepFrames(count: number, dtMs = 20) {
    for (let i = 0; i < count; i += 1) {
      if (!queuedFrame)
        break
      const cb = queuedFrame
      queuedFrame = null
      fakeNow += dtMs
      cb(fakeNow)
    }
  }

  it('stacks falling gifts on the floor and solves pairwise overlap cleanly', () => {
    const sample = Array.from({ length: 180 }, () => ({ size: 58 }))
    expect(computeGiftPileFillRatio(sample, 820, 560)).toBeGreaterThan(0.95)

    const a = {
      id: 'a',
      giftId: 'fish',
      name: '鱼干',
      iconUrl: '',
      x: 200,
      y: 450,
      vx: 0,
      vy: 0,
      size: 60,
      rotation: 0,
      vr: 0,
      mass: 1,
      restitution: 0.4,
      hitCount: 0,
      opacity: 1,
      colors: ['#fff'],
      createdAt: 0,
      settled: true,
    }
    const b = { ...a, id: 'b', y: 446, settled: false }
    solveDropPairCollisions([a, b])
    expect(Math.abs(a.y - b.y)).toBeGreaterThan(20)
  })

  it('piles large gifts full-screen, pushes Live2D deep underneath, then springs back on clear', () => {
    const stageEl = {
      getBoundingClientRect: () => ({ width: 820, height: 560 }),
    } as unknown as HTMLElement
    const stageRef = ref<HTMLElement | null>(stageEl)

    const scope = effectScope()
    const physics = scope.run(() => useGiftCollisionPhysics(stageRef))!

    const heavyGift = { id: 'whale', name: '肥鱼抱枕', emoji: '🐳', badge: '抱枕', promptHint: '抱枕' }
    for (let wave = 0; wave < 4; wave += 1) {
      physics.spawnGiftDrops(heavyGift, 20)
      stepFrames(18, 20)
    }
    // Let the mountain settle onto the floor & Live2D sink underneath the weight.
    stepFrames(70, 20)

    expect(physics.pileFillRatio.value).toBeGreaterThanOrEqual(0.95)
    expect(physics.isScreenFull.value).toBe(true)
    expect(physics.isBuried.value).toBe(true)
    expect(physics.offsetY.value).toBeGreaterThan(150)

    // Erupting/clearing lets the mountain scatter away, clears queue, and springs Live2D back up to rest.
    physics.eruptionClear()
    stepFrames(160, 20)

    expect(physics.drops.value.length).toBe(0)
    expect(physics.queuedGiftCount.value).toBe(0)
    expect(physics.isBuried.value).toBe(false)
    expect(Math.abs(physics.offsetY.value)).toBeLessThan(2)

    scope.stop()
  })

  it('pauses new drops once screen-full and releases queued batches only after bottom gifts drain', () => {
    const stageEl = {
      getBoundingClientRect: () => ({ width: 820, height: 560 }),
    } as unknown as HTMLElement
    const stageRef = ref<HTMLElement | null>(stageEl)

    const scope = effectScope()
    const physics = scope.run(() => useGiftCollisionPhysics(stageRef))!

    const gift = { id: 'charm', name: '不炸护符', emoji: '🧿', badge: '护符', promptHint: '护符' }
    for (let wave = 0; wave < 4; wave += 1) {
      physics.spawnGiftDrops(gift, 24)
      stepFrames(12, 20)
    }
    expect(physics.isScreenFull.value).toBe(true)
    const capCount = physics.drops.value.length

    // Further clicks while full-screen are queued instead of overloading/jittering the pile.
    physics.spawnGiftDrops(gift, 15)
    expect(physics.drops.value.length).toBe(capCount)
    expect(physics.queuedGiftCount.value).toBeGreaterThan(0)
    const initialQueue = physics.queuedGiftCount.value

    // Advance past peak hold + bottom batch drain until queued gifts resume dropping.
    let queueReleased = false
    for (let step = 0; step < 320; step += 1) {
      stepFrames(1, 30)
      if (physics.queuedGiftCount.value < initialQueue)
        queueReleased = true
    }
    expect(queueReleased).toBe(true)

    // Continue until all waves finish draining completely.
    for (let step = 0; step < 500; step += 1)
      stepFrames(1, 35)

    expect(physics.drops.value.length).toBe(0)
    expect(physics.queuedGiftCount.value).toBe(0)
    expect(physics.isBuried.value).toBe(false)
    expect(Math.abs(physics.offsetY.value)).toBeLessThan(3)

    scope.stop()
  })

  it('settles stacked piles calmly without frame-to-frame jitter', () => {
    const stageEl = {
      getBoundingClientRect: () => ({ width: 820, height: 560 }),
    } as unknown as HTMLElement
    const stageRef = ref<HTMLElement | null>(stageEl)

    const scope = effectScope()
    const physics = scope.run(() => useGiftCollisionPhysics(stageRef))!

    const fish = { id: 'fish', name: '脆脆鱼干', emoji: '🐟', badge: '鱼干', promptHint: '鱼干' }
    physics.spawnGiftDrops(fish, 24)
    stepFrames(160, 20)

    const settledDrops = physics.drops.value.filter(d => d.settled && !d.draining)
    expect(settledDrops.length).toBeGreaterThan(10)
    const snapshot = settledDrops.map(d => ({ id: d.id, x: d.x, y: d.y }))

    stepFrames(30, 20)
    let maxDrift = 0
    for (const prev of snapshot) {
      const cur = physics.drops.value.find(d => d.id === prev.id)
      if (cur && !cur.draining)
        maxDrift = Math.max(maxDrift, Math.hypot(cur.x - prev.x, cur.y - prev.y))
    }
    expect(maxDrift).toBeLessThan(0.25)

    scope.stop()
  })
})
