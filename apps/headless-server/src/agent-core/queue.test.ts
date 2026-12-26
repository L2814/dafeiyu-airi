import { describe, expect, it } from 'vitest'

import { SessionSerialQueue } from './queue.mjs'

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

describe('Stage C-1 (P1-2): SessionSerialQueue', () => {
  it('runs 10 messages in the same session strictly serially, in order, with zero drops', async () => {
    const q = new SessionSerialQueue({ maxDepth: 20 })
    let active = 0
    let maxActive = 0
    const order: number[] = []
    const tasks: Array<Promise<unknown>> = []

    for (let i = 1; i <= 10; i++) {
      const res = q.enqueue('group:1001', async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await sleep(i % 2 === 0 ? 5 : 2)
        order.push(i)
        active -= 1
      })
      expect(res.accepted).toBe(true)
      tasks.push(res.done)
    }

    await Promise.all(tasks)
    expect(maxActive).toBe(1)
    expect(order).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(q.depth('group:1001')).toBe(0)
    expect(q.pendingSessions()).toBe(0)
  })

  it('allows distinct sessions to run in parallel', async () => {
    const q = new SessionSerialQueue()
    let active = 0
    let maxActive = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })

    const a = q.enqueue('group:1', async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await gate
      active -= 1
    })
    const b = q.enqueue('group:2', async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await gate
      active -= 1
    })

    await sleep(10)
    expect(maxActive).toBe(2)
    release()
    await Promise.all([a.done, b.done])
  })

  it('enforces maxDepth, TTL expiry, and cancel cleanly', async () => {
    let clock = 1000
    const q = new SessionSerialQueue({ maxDepth: 2, ttlMs: 50, now: () => clock })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const ran: string[] = []

    const first = q.enqueue('s1', async () => { await gate; ran.push('first') })
    const second = q.enqueue('s1', async () => { ran.push('second') })
    const third = q.enqueue('s1', async () => { ran.push('third') })
    expect(first.accepted).toBe(true)
    expect(second.accepted).toBe(true)
    expect(third.accepted).toBe(false)
    expect(third.reason).toBe('queue_full')

    await sleep(5)
    clock = 1200 // expire second while first holds the slot
    release()
    await Promise.all([first.done, second.done])
    expect(ran).toEqual(['first'])
    expect((await second.done).reason).toBe('expired')

    let release2!: () => void
    const gate2 = new Promise<void>((resolve) => { release2 = resolve })
    const r2: string[] = []
    const p1 = q.enqueue('s2', async () => { await gate2; r2.push('p1') })
    const p2 = q.enqueue('s2', async () => { r2.push('p2') })
    q.cancel('s2')
    release2()
    const [o1, o2] = await Promise.all([p1.done, p2.done])
    expect(o1.reason).toBe('cancelled')
    expect(o2.reason).toBe('cancelled')
    expect(r2).toEqual([])
  })
})
