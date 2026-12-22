import { describe, expect, it } from 'vitest'
import { createGazeSmoother, screenGaze } from './gaze'

const workArea = { x: 0, y: 0, width: 2560, height: 1440 }
const gazeAt = (x: number, y: number) => screenGaze({ cursor: { x, y }, workArea })

describe('screenGaze', () => {
  it('reads straight ahead when the pointer rests in the middle of the screen', () => {
    expect(gazeAt(1280, 720)).toEqual({ x: 0, y: 0, still: true })
  })

  it('reads the far edges as a full turn, not as a clamp that never moves', () => {
    expect(gazeAt(0, 720).x).toBe(-1)
    expect(gazeAt(2560, 720).x).toBe(1)
    expect(gazeAt(1280, 0).y).toBe(1)
    expect(gazeAt(1280, 1440).y).toBe(-1)
  })

  it('gives the middle of the screen half the range, so small hand movements still read', () => {
    // A quarter of the way out is sqrt(0.5) after the curve, not 0.25 and not 1.
    expect(gazeAt(1920, 720).x).toBeCloseTo(0.707, 2)
    expect(gazeAt(640, 720).x).toBeCloseTo(-0.707, 2)
  })

  it('treats a pointer near the centre as a rest, so she does not twitch', () => {
    expect(gazeAt(1330, 730).still).toBe(true)
    expect(gazeAt(1330, 730).x).toBe(0)
  })

  it('keeps reading past the screen edge instead of wrapping', () => {
    expect(gazeAt(4000, 720).x).toBe(1)
    expect(gazeAt(-900, -900).x).toBe(-1)
    expect(gazeAt(-900, -900).y).toBe(1)
  })

  it('reports the cursor left of centre as a negative x on a display that starts at a negative origin', () => {
    const second = { x: -2560, y: -400, width: 2560, height: 1440 }
    // 980 px left of that display's centre, out of 1280 half-width: 0.7656 before the curve.
    expect(screenGaze({ cursor: { x: -2560 + 300, y: -400 + 720 }, workArea: second }).x).toBeCloseTo(-0.875, 2)
  })
})

describe('createGazeSmoother', () => {
  it('keeps the first sample immediate and damps later changes by elapsed time', () => {
    const smoother = createGazeSmoother({ responseMs: 100, deadBand: 0 })
    expect(smoother.update({ x: 0, y: 0 }, 0)).toEqual({ x: 0, y: 0 })
    expect(smoother.update({ x: 1, y: 0 }, 50).x).toBeCloseTo(1 - Math.exp(-0.5), 5)
    expect(smoother.update({ x: 1, y: 0 }, 100).x).toBeGreaterThan(0.6)
  })

  it('ignores sub-pixel-sized gaze changes inside the dead band', () => {
    const smoother = createGazeSmoother({ responseMs: 100, deadBand: 0.02 })
    smoother.update({ x: 0.5, y: 0 }, 0)
    expect(smoother.update({ x: 0.515, y: 0 }, 100)).toEqual({ x: 0.5, y: 0 })
  })
})
