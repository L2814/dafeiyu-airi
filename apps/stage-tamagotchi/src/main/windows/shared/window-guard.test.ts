import type { Rectangle } from 'electron'

import type { GuardedWindow } from './window-guard'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createWindowGuard,
  evaluateWindowGuard,
  isEnoughVisible,
  MIN_VISIBLE_RATIO,
  MIN_VISIBLE_SIDE,
  seatBounds,
  visibleShare,
  WINDOW_GUARD_INTERVAL_MS,
} from './window-guard'

/** A 1920x1080 monitor with a 40 px taskbar: the shape `display.workArea` has on Windows. */
const primary: Rectangle = { x: 0, y: 0, width: 1920, height: 1040 }
/** A second monitor to the right of the first, same size. */
const secondary: Rectangle = { x: 1920, y: 0, width: 1920, height: 1040 }
/** The pet window, small enough that "64x64 visible" is a tiny fraction of it. */
const pet: Rectangle = { x: 1600, y: 620, width: 320, height: 420 }

interface FakeWindow extends GuardedWindow {
  bounds: Rectangle
  destroyed: boolean
  minimized: boolean
  visible: boolean
  showCount: number
  moves: Rectangle[]
}

function fakeWindow(bounds: Rectangle, state: Partial<Pick<FakeWindow, 'destroyed' | 'minimized' | 'visible'>> = {}): FakeWindow {
  return {
    bounds,
    destroyed: state.destroyed ?? false,
    minimized: state.minimized ?? false,
    visible: state.visible ?? true,
    showCount: 0,
    moves: [],
    getBounds() {
      return this.bounds
    },
    isDestroyed() {
      return this.destroyed
    },
    isMinimized() {
      return this.minimized
    },
    isVisible() {
      return this.visible
    },
    setBounds(next) {
      this.moves.push(next)
      this.bounds = next
    },
    showInactive() {
      this.showCount += 1
      this.visible = true
    },
  }
}

function snapshot(overrides: Partial<Parameters<typeof evaluateWindowGuard>[0]> = {}) {
  return {
    bounds: pet,
    workAreas: [primary],
    destroyed: false,
    minimized: false,
    visible: true,
    expectVisible: false,
    hiddenOnPurpose: false,
    busy: false,
    ...overrides,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('visibleShare', () => {
  it('counts the whole window when it sits inside the work area', () => {
    expect(visibleShare(pet, primary)).toEqual({ width: 320, height: 420, area: 320 * 420 })
  })

  it('counts only the overlapping part at an edge', () => {
    expect(visibleShare({ x: 1820, y: 0, width: 320, height: 420 }, primary))
      .toEqual({ width: 100, height: 420, area: 100 * 420 })
  })

  it('counts nothing when the two rectangles miss each other', () => {
    const share = visibleShare({ x: 5000, y: 0, width: 320, height: 420 }, primary)
    expect(share.width).toBe(0)
    expect(share.area).toBe(0)
  })
})

describe('isEnoughVisible', () => {
  it('accepts a window that is fully on screen', () => {
    expect(isEnoughVisible(pet, [primary])).toBe(true)
  })

  it('accepts a window parked half over the right edge', () => {
    expect(isEnoughVisible({ x: 1760, y: 0, width: 320, height: 420 }, [primary])).toBe(true)
  })

  it('rejects a window that is entirely past the right edge', () => {
    expect(isEnoughVisible({ x: 2500, y: 0, width: 320, height: 420 }, [primary])).toBe(false)
  })

  it('rejects a window whose only visible part is a wide but short sliver', () => {
    // 320x40 = 9.5 % of the window and only 40 px tall: not enough to see or to grab.
    expect(isEnoughVisible({ x: 0, y: 1000, width: 320, height: 420 }, [primary])).toBe(false)
  })

  it('rejects a window that shows only a 64x64 corner', () => {
    // The corner passes the side threshold and still fails the area one: 4096 / 134400 is 3 %.
    const corner = { x: -256, y: -356, width: 320, height: 420 }
    const share = visibleShare(corner, primary)
    expect(share.width).toBe(MIN_VISIBLE_SIDE)
    expect(share.height).toBe(MIN_VISIBLE_SIDE)
    expect(share.area / (corner.width * corner.height)).toBeLessThan(MIN_VISIBLE_RATIO)
    expect(isEnoughVisible(corner, [primary])).toBe(false)
  })

  it('judges a window that crosses two displays by its best single display', () => {
    const straddling = { x: 1820, y: 0, width: 320, height: 420 }
    // 100 px on the first display and 220 px on the second: both halves pass on their own.
    expect(isEnoughVisible(straddling, [primary, secondary])).toBe(true)
    // 60 px on the first display is narrower than a hand can grab, but the second display keeps 260 px.
    expect(isEnoughVisible({ x: 1860, y: 0, width: 320, height: 420 }, [primary, secondary])).toBe(true)
    // Away from both displays, nothing passes.
    expect(isEnoughVisible({ x: 6000, y: 0, width: 320, height: 420 }, [primary, secondary])).toBe(false)
  })

  it('honours custom thresholds', () => {
    const half = { x: 1760, y: 0, width: 320, height: 420 }
    expect(isEnoughVisible(half, [primary], { minVisibleRatio: 0.6 })).toBe(false)
  })
})

describe('seatBounds', () => {
  it('clamps an off-screen window back to the nearest edge, keeping its size', () => {
    expect(seatBounds({ x: 2500, y: 100, width: 320, height: 420 }, [primary]))
      .toEqual({ x: 1600, y: 100, width: 320, height: 420 })
  })

  it('brings back a window left on a display that is gone', () => {
    // Saved on a second monitor that no longer exists.
    expect(seatBounds({ x: 2200, y: 200, width: 320, height: 420 }, [primary]))
      .toEqual({ x: 1600, y: 200, width: 320, height: 420 })
  })

  it('returns a window from a dead display to the closest living one', () => {
    expect(seatBounds({ x: 4000, y: 100, width: 320, height: 420 }, [primary, secondary]))
      .toEqual({ x: 3520, y: 100, width: 320, height: 420 })
  })

  it('shrinks a window that is larger than the work area', () => {
    expect(seatBounds({ x: 0, y: 0, width: 2600, height: 1500 }, [primary]))
      .toEqual({ x: 0, y: 0, width: 1920, height: 1040 })
  })

  it('leaves the bounds alone when there is no display to seat it in', () => {
    expect(seatBounds(pet, [])).toEqual(pet)
  })
})

describe('evaluateWindowGuard', () => {
  it('does nothing for a window that is where it belongs', () => {
    expect(evaluateWindowGuard(snapshot())).toEqual({ move: false, show: false, reason: 'ok' })
  })

  it('does nothing for a destroyed window', () => {
    expect(evaluateWindowGuard(snapshot({ destroyed: true })).reason).toBe('destroyed')
  })

  it('does nothing when there is no display to move to', () => {
    const decision = evaluateWindowGuard(snapshot({ workAreas: [], bounds: { x: 9000, y: 9000, width: 320, height: 420 } }))
    expect(decision).toEqual({ move: false, show: false, reason: 'no-displays' })
  })

  it('never touches a window that is mid-animation, even off screen', () => {
    const decision = evaluateWindowGuard(snapshot({ busy: true, bounds: { x: 9000, y: 0, width: 320, height: 420 } }))
    expect(decision).toEqual({ move: false, show: false, reason: 'busy' })
  })

  it('never restores or moves a minimized window', () => {
    const decision = evaluateWindowGuard(snapshot({
      minimized: true,
      visible: false,
      expectVisible: true,
      bounds: { x: 9000, y: 0, width: 320, height: 420 },
    }))
    expect(decision).toEqual({ move: false, show: false, reason: 'minimized' })
  })

  it('moves an off-screen window and reports where it went', () => {
    const decision = evaluateWindowGuard(snapshot({ bounds: { x: 3000, y: 0, width: 320, height: 420 } }))
    expect(decision.move).toBe(true)
    expect(decision.show).toBe(false)
    expect(decision.reason).toBe('off-screen')
    expect(decision.bounds).toEqual({ x: 1600, y: 0, width: 320, height: 420 })
  })

  it('does not show a window it was not told to keep visible', () => {
    const decision = evaluateWindowGuard(snapshot({ visible: false }))
    expect(decision).toEqual({ move: false, show: false, reason: 'ok' })
  })

  it('shows a hidden window that is expected on screen, without moving it', () => {
    const decision = evaluateWindowGuard(snapshot({ visible: false, expectVisible: true }))
    expect(decision).toEqual({ move: false, show: true, reason: 'hidden' })
  })

  it('moves and shows a window that is both off screen and hidden', () => {
    const decision = evaluateWindowGuard(snapshot({
      visible: false,
      expectVisible: true,
      bounds: { x: 3000, y: 0, width: 320, height: 420 },
    }))
    expect(decision.move).toBe(true)
    expect(decision.show).toBe(true)
    expect(decision.reason).toBe('off-screen-and-hidden')
  })

  it('treats a window the person hid as hidden, not lost', () => {
    const decision = evaluateWindowGuard(snapshot({ visible: false, expectVisible: true, hiddenOnPurpose: true }))
    expect(decision).toEqual({ move: false, show: false, reason: 'hidden-on-purpose' })
  })

  it('still moves a window the person hid, because moving a hidden window is invisible', () => {
    const decision = evaluateWindowGuard(snapshot({
      visible: false,
      expectVisible: true,
      hiddenOnPurpose: true,
      bounds: { x: 3000, y: 0, width: 320, height: 420 },
    }))
    expect(decision.move).toBe(true)
    expect(decision.show).toBe(false)
    expect(decision.reason).toBe('off-screen')
  })
})

describe('createWindowGuard', () => {
  it('refuses to poll faster than the minimum interval', () => {
    expect(createWindowGuard({ intervalMs: 1_000 }).intervalMs).toBe(30_000)
    expect(createWindowGuard().intervalMs).toBe(45_000)
  })

  it('checks a window as soon as it is watched and moves it back', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const guard = createWindowGuard()
    const window = fakeWindow({ x: 3000, y: 0, width: 320, height: 420 })

    guard.watch(window, { name: 'pet', workAreas: () => [primary] })

    expect(window.bounds).toEqual({ x: 1600, y: 0, width: 320, height: 420 })
    expect(window.moves).toHaveLength(1)
    guard.stop()
  })

  it('shows a hidden window without taking focus, but only when asked', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const guard = createWindowGuard()

    const quiet = fakeWindow(pet, { visible: false })
    guard.watch(quiet, { name: 'quiet', workAreas: () => [primary] })
    expect(quiet.showCount).toBe(0)

    const expected = fakeWindow(pet, { visible: false })
    guard.watch(expected, { name: 'expected', workAreas: () => [primary], expectVisible: () => true })
    expect(expected.showCount).toBe(1)

    guard.stop()
  })

  it('keeps polling on the interval', () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const guard = createWindowGuard()
    const window = fakeWindow(pet)
    guard.watch(window, { name: 'pet', workAreas: () => [primary] })
    expect(window.moves).toHaveLength(0)

    // Dragged fully off the screen between two checks.
    window.bounds = { x: 4000, y: 0, width: 320, height: 420 }
    vi.advanceTimersByTime(WINDOW_GUARD_INTERVAL_MS)
    expect(window.moves).toHaveLength(1)
    expect(window.bounds.x).toBe(1600)
    guard.stop()
  })

  it('stops watching when the returned function is called', () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const guard = createWindowGuard()
    const window = fakeWindow(pet)
    const unwatch = guard.watch(window, { name: 'pet', workAreas: () => [primary] })
    unwatch()

    window.bounds = { x: 4000, y: 0, width: 320, height: 420 }
    vi.advanceTimersByTime(WINDOW_GUARD_INTERVAL_MS)
    expect(window.moves).toHaveLength(0)
  })

  it('never throws when a window cannot be read', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const guard = createWindowGuard()
    const broken: GuardedWindow = {
      getBounds: () => {
        throw new Error('destroyed while reading')
      },
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      setBounds: () => {},
      showInactive: () => {},
    }

    expect(() => guard.watch(broken, { name: 'broken', workAreas: () => [primary] })).not.toThrow()
    expect(() => guard.checkNow()).not.toThrow()
    guard.stop()
  })

  it('never throws when a correction fails halfway', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const guard = createWindowGuard()
    const window = fakeWindow({ x: 3000, y: 0, width: 320, height: 420 })
    window.setBounds = () => {
      throw new Error('no bounds for you')
    }

    expect(() => guard.watch(window, { name: 'pet', workAreas: () => [primary] })).not.toThrow()
    guard.stop()
  })

  it('tells the owner what it corrected, so a window that writes its own position can take it back', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const guard = createWindowGuard()
    const window = fakeWindow({ x: 3000, y: 12, width: 320, height: 420 })
    const corrected = vi.fn()

    guard.watch(window, { name: 'pet', workAreas: () => [primary], onCorrected: corrected })

    expect(corrected).toHaveBeenCalledTimes(1)
    expect(corrected).toHaveBeenCalledWith({
      name: 'pet',
      reason: 'off-screen',
      from: { x: 3000, y: 12, width: 320, height: 420 },
      to: { x: 1600, y: 12, width: 320, height: 420 },
      shown: false,
    })
    guard.stop()
  })

  it('does not call the hook when there was nothing to correct', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const guard = createWindowGuard()
    const corrected = vi.fn()

    guard.watch(fakeWindow(pet), { name: 'pet', workAreas: () => [primary], onCorrected: corrected })

    expect(corrected).not.toHaveBeenCalled()
    guard.stop()
  })

  it('keeps checking the other windows when a hook throws', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const guard = createWindowGuard()
    const thrower = fakeWindow({ x: 3000, y: 0, width: 320, height: 420 })
    const second = fakeWindow({ x: 3000, y: 0, width: 320, height: 420 })

    guard.watch(thrower, {
      name: 'thrower',
      workAreas: () => [primary],
      onCorrected: () => {
        throw new Error('the walk loop blew up')
      },
    })
    expect(() => guard.watch(second, { name: 'second', workAreas: () => [primary] })).not.toThrow()
    expect(second.bounds.x).toBe(1600)
    guard.stop()
  })
})
