import { describe, expect, it } from 'vitest'

import { boundsForWidth, PET_SIZE_LIMITS, scaleBounds } from './size'

const sitting = { x: 507, y: 972, width: 420, height: 560 }

describe('scaleBounds', () => {
  it('grows upwards and from the middle, so her feet stay where they were', () => {
    const bigger = scaleBounds(sitting, 1.1)
    expect(bigger.width).toBe(462)
    expect(bigger.height).toBe(616)
    // The bottom edge is unchanged: 972 + 560 = 1532 = 916 + 616.
    expect(bigger.y + bigger.height).toBe(sitting.y + sitting.height)
    // The centre is unchanged: 507 + 210 = 717 = 486 + 231.
    expect(bigger.x + bigger.width / 2).toBe(sitting.x + sitting.width / 2)
  })

  it('shrinks the same way', () => {
    const smaller = scaleBounds(sitting, 0.5)
    expect(smaller.width).toBe(240)
    expect(smaller.height).toBe(PET_SIZE_LIMITS.minHeight)
    expect(smaller.y + smaller.height).toBe(sitting.y + sitting.height)
  })

  it('stops at the limits instead of shrinking her into a smear', () => {
    expect(scaleBounds(sitting, 0.01).width).toBe(PET_SIZE_LIMITS.minWidth)
    expect(scaleBounds(sitting, 100).width).toBe(PET_SIZE_LIMITS.maxWidth)
    expect(scaleBounds(sitting, 100).height).toBe(PET_SIZE_LIMITS.maxHeight)
  })

  it('returns the same bounds when the step changes nothing', () => {
    expect(scaleBounds(sitting, 1)).toBe(sitting)
    expect(scaleBounds(sitting, 0)).toBe(sitting)
    expect(scaleBounds(sitting, Number.NaN)).toBe(sitting)
  })
})

describe('boundsForWidth', () => {
  it('keeps the aspect ratio and the bottom edge', () => {
    const wider = boundsForWidth(sitting, 560)
    expect(wider.width).toBe(560)
    expect(wider.height).toBe(Math.round(560 / 420 * 560))
    expect(wider.y + wider.height).toBe(sitting.y + sitting.height)
  })

  it('clamps the width and then the height it implies', () => {
    expect(boundsForWidth(sitting, 10).width).toBe(PET_SIZE_LIMITS.minWidth)
    expect(boundsForWidth(sitting, 5000).width).toBe(PET_SIZE_LIMITS.maxWidth)
  })
})
