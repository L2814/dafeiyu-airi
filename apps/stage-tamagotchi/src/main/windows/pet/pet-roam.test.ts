import { describe, expect, it } from 'vitest'
import { leashBounds } from './pet-roam'

const track = { minX: 0, maxX: 2240 }

describe('leashBounds', () => {
  it('centres the leash on her', () => {
    expect(leashBounds(1000, 200, track)).toEqual({ minX: 800, maxX: 1200 })
  })

  it('stops at the left edge of the track', () => {
    expect(leashBounds(50, 200, track)).toEqual({ minX: 0, maxX: 250 })
  })

  it('stops at the right edge of the track', () => {
    expect(leashBounds(2200, 200, track)).toEqual({ minX: 2000, maxX: 2240 })
  })

  it('keeps a walking width even when the track is tiny', () => {
    const narrow = { minX: 500, maxX: 510 }
    const leash = leashBounds(505, 200, narrow)
    expect(leash.minX).toBe(500)
    expect(leash.maxX - leash.minX).toBeGreaterThanOrEqual(10)
  })
})
