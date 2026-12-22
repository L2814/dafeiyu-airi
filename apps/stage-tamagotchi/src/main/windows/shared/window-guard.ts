import type { Rectangle } from 'electron'

import { clampBoundsWithinRect } from '../../../shared/utils/electron/display'

/**
 * How much of a window has to stay inside a display for it to count as reachable.
 *
 * Both thresholds must hold:
 * - `MIN_VISIBLE_SIDE`: a 64 px square is about the smallest patch a person can aim at with a mouse. On its own it
 *   would call a 3 % corner of a 320x420 pet "on screen", so it is not enough by itself.
 * - `MIN_VISIBLE_RATIO`: a fifth of the window. Less than that and the person cannot read it or find an edge to
 *   drag it by, which is what "the window disappeared" means in practice.
 *
 * A window parked half over an edge keeps 50 % and is left alone. Only a window that is gone, almost gone, or
 * sitting on a display that no longer exists is corrected.
 */
export const MIN_VISIBLE_SIDE = 64
export const MIN_VISIBLE_RATIO = 0.2

/** How often the guard looks at the windows it watches. Deliberately slow: nothing here needs to be fast. */
export const WINDOW_GUARD_INTERVAL_MS = 45_000
/** The guard refuses to poll faster than this, whatever a caller asks for. */
export const WINDOW_GUARD_MIN_INTERVAL_MS = 30_000

/**
 * The part of `BrowserWindow` the guard touches.
 *
 * Kept as a narrow interface so the decision and the loop can be tested without Electron: a test passes a plain
 * object and never has to mock the binary.
 */
export interface GuardedWindow {
  getBounds: () => Rectangle
  isDestroyed: () => boolean
  isMinimized: () => boolean
  isVisible: () => boolean
  /** Exits the minimized state. Present on `BrowserWindow`; optional so plain fakes work. */
  restore?: () => void
  setBounds: (bounds: Rectangle) => void
  showInactive: () => void
}

/** Everything the decision reads, as plain data. */
export interface WindowGuardSnapshot {
  bounds: Rectangle
  /** `display.workArea` of every display, in the same logical coordinates as `bounds`. */
  workAreas: readonly Rectangle[]
  destroyed: boolean
  /** Minimized windows are the person's decision; the guard restores them only when the registration opts in. */
  minimized: boolean
  visible: boolean
  /** The window's owner expects it on screen, so a hidden window is an accident rather than a choice. */
  expectVisible: boolean
  /** The window's owner says the person hid it on purpose (tray toggle, close-to-tray, fold). */
  hiddenOnPurpose: boolean
  /** Mid-animation, fullscreen, or any mode that owns the display: the bounds are not settled. */
  busy: boolean
}

export type WindowGuardReason
  = | 'ok'
    | 'destroyed'
    | 'no-displays'
    | 'busy'
    | 'minimized'
    | 'hidden-on-purpose'
    | 'off-screen'
    | 'hidden'
    | 'off-screen-and-hidden'

export interface WindowGuardDecision {
  /** The window is not where it can be reached and must be seated inside a display again. */
  move: boolean
  /** The window should be on screen but is not. */
  show: boolean
  /** Bounds to apply when `move` is true. */
  bounds?: Rectangle
  reason: WindowGuardReason
}

/** Overlap of a window and one display work area, in square pixels and per side. */
export interface VisibleShare {
  width: number
  height: number
  area: number
}

export function visibleShare(bounds: Rectangle, workArea: Rectangle): VisibleShare {
  const left = Math.max(bounds.x, workArea.x)
  const top = Math.max(bounds.y, workArea.y)
  const right = Math.min(bounds.x + bounds.width, workArea.x + workArea.width)
  const bottom = Math.min(bounds.y + bounds.height, workArea.y + workArea.height)
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)
  return { width, height, area: width * height }
}

/**
 * Whether a window still has enough of itself on some display to be used.
 *
 * Displays are tested one at a time, not as a merged region: a patch split across the gap between two screens is
 * two useless slivers, not one usable area.
 */
export function isEnoughVisible(
  bounds: Rectangle,
  workAreas: readonly Rectangle[],
  thresholds: { minVisibleSide?: number, minVisibleRatio?: number } = {},
): boolean {
  const minSide = thresholds.minVisibleSide ?? MIN_VISIBLE_SIDE
  const minRatio = thresholds.minVisibleRatio ?? MIN_VISIBLE_RATIO
  const windowArea = Math.max(1, bounds.width * bounds.height)

  return workAreas.some((workArea) => {
    const share = visibleShare(bounds, workArea)
    if (share.width < Math.min(minSide, bounds.width) || share.height < Math.min(minSide, bounds.height))
      return false
    return share.area >= windowArea * minRatio
  })
}

/** The display that owns the largest part of the window, or the closest one when it is on none of them. */
export function workAreaFor(bounds: Rectangle, workAreas: readonly Rectangle[]): Rectangle | undefined {
  let best: Rectangle | undefined
  let bestShare = 0
  for (const workArea of workAreas) {
    const share = visibleShare(bounds, workArea)
    if (share.area > bestShare) {
      best = workArea
      bestShare = share.area
    }
  }
  if (best)
    return best

  // No overlap at all: the display whose centre is nearest to the window's own. A window that was last seen on the
  // second monitor comes back on the second monitor instead of jumping to whichever display Electron lists first.
  let nearest: Rectangle | undefined
  let nearestDistance = Number.POSITIVE_INFINITY
  const centreX = bounds.x + bounds.width / 2
  const centreY = bounds.y + bounds.height / 2
  for (const workArea of workAreas) {
    const dx = centreX - (workArea.x + workArea.width / 2)
    const dy = centreY - (workArea.y + workArea.height / 2)
    const distance = dx * dx + dy * dy
    if (distance < nearestDistance) {
      nearest = workArea
      nearestDistance = distance
    }
  }
  return nearest
}

/**
 * Where a lost window should go: pushed back inside the nearest usable area, keeping its size.
 *
 * Clamping rather than centring keeps the correction small and predictable. A window dragged off the right edge
 * comes back to the right edge, not to the middle of the screen. A window larger than the display is shrunk to it,
 * because a window wider than the screen has no reachable edge either.
 */
export function seatBounds(bounds: Rectangle, workAreas: readonly Rectangle[]): Rectangle {
  const workArea = workAreaFor(bounds, workAreas)
  if (!workArea)
    return bounds
  return clampBoundsWithinRect(bounds, workArea)
}

/**
 * Decides what, if anything, to do about one window. Pure: the same snapshot always yields the same decision.
 *
 * Order matters. A destroyed window, a missing display list, a running animation, and a minimized window all end
 * the check before any bounds are judged, because correcting any of them would fight the person or the OS. A
 * deliberately hidden window may still be moved (that is invisible to them) but is never shown.
 */
export function evaluateWindowGuard(snapshot: WindowGuardSnapshot): WindowGuardDecision {
  const { bounds, workAreas, destroyed, minimized, visible, expectVisible, hiddenOnPurpose, busy } = snapshot

  if (destroyed)
    return { move: false, show: false, reason: 'destroyed' }
  if (workAreas.length === 0)
    return { move: false, show: false, reason: 'no-displays' }
  if (busy)
    return { move: false, show: false, reason: 'busy' }
  if (minimized)
    return { move: false, show: false, reason: 'minimized' }

  const move = !isEnoughVisible(bounds, workAreas)
  const show = expectVisible && !visible && !hiddenOnPurpose

  if (!move && !show) {
    return {
      move: false,
      show: false,
      reason: hiddenOnPurpose && expectVisible && !visible ? 'hidden-on-purpose' : 'ok',
    }
  }

  return {
    move,
    show,
    bounds: move ? seatBounds(bounds, workAreas) : undefined,
    reason: move ? (show ? 'off-screen-and-hidden' : 'off-screen') : 'hidden',
  }
}

export interface WindowGuardCorrection {
  name: string
  reason: WindowGuardReason
  from: Rectangle
  to: Rectangle
  shown: boolean
}

/**
 * What one window tells the guard about itself.
 *
 * Everything here is read fresh on every check: a window that starts roaming, enters fullscreen, or gets hidden by
 * the person between two checks must not be corrected on the strength of a stale answer.
 */
export interface WindowGuardRegistration {
  /** Name used in the log lines. */
  name: string
  /** Called on every check, so a monitor plugged in or removed after start-up is picked up. */
  workAreas: () => readonly Rectangle[]
  /**
   * Whether the person expects to see this window. Defaults to `false`, and a window the guard was not told about
   * is never shown: showing something the person put away is worse than leaving it hidden.
   */
  expectVisible?: () => boolean
  /** Whether the person hid it on purpose. Suppresses `show`, never suppresses a move. */
  isHiddenOnPurpose?: () => boolean
  /** Whether the window is mid-animation or in a mode that owns the display (fullscreen). */
  isBusy?: () => boolean
  /**
   * Whether a minimized window should be restored. Defaults to `false`: minimizing is the person's decision
   * and the guard never undoes it. The pet opts in — Win+D minimizes her while she is off the top layer, and
   * nothing else brings her back.
   */
  restoreMinimized?: () => boolean
  /**
   * Called after this window was corrected, inside the guard's own error handling.
   *
   * For an owner that also writes the window position — the pet's walk loop, a quarter of a frame
   * later — this is the only moment to take that write back, or the correction lives for 40 ms and
   * the window is lost again.
   */
  onCorrected?: (correction: WindowGuardCorrection) => void
}

export interface WindowGuard {
  /** Starts watching a window and returns the function that stops it. The first check runs at once. */
  watch: (window: GuardedWindow, registration: WindowGuardRegistration) => () => void
  /** Runs one check over every watched window now. */
  checkNow: () => void
  stop: () => void
  intervalMs: number
}

/**
 * A slow, shared guard for windows that can end up somewhere unreachable.
 *
 * A window that is dragged past every display edge, left on a monitor that has since been unplugged, or hidden by
 * a broken renderer has no way back on its own: this one notices and puts it somewhere usable.
 *
 * It is deliberately dull. It never focuses, never raises, never restores a minimized window unless the
 * registration asks for it, and never touches a window that is mid-animation. Every failure stays inside the
 * loop and is logged, so a guard that cannot read a window cannot take the main process down with it.
 */
export function createWindowGuard(options: { intervalMs?: number, onCorrected?: (correction: WindowGuardCorrection) => void } = {}): WindowGuard {
  const intervalMs = Math.max(WINDOW_GUARD_MIN_INTERVAL_MS, Math.round(options.intervalMs ?? WINDOW_GUARD_INTERVAL_MS))
  const registrations = new Map<GuardedWindow, WindowGuardRegistration>()
  let timer: ReturnType<typeof setInterval> | null = null

  function stopTimer(): void {
    if (!timer)
      return
    clearInterval(timer)
    timer = null
  }

  function inspect(window: GuardedWindow, registration: WindowGuardRegistration): void {
    let decision: WindowGuardDecision
    let bounds: Rectangle
    try {
      bounds = window.getBounds()
      // Opt-in self-heal (pet only): restore() + showInactive() puts the window back where it was,
      // takes no focus and touches no always-on-top flag, so it does not fight the window's owner
      // lowering her from the top layer. The opt-outs are re-checked here so a minimized window is
      // never restored while busy or deliberately hidden.
      if (
        registration.restoreMinimized?.()
        && window.isMinimized()
        && !window.isDestroyed()
        && (registration.expectVisible?.() ?? false)
        && !(registration.isHiddenOnPurpose?.() ?? false)
        && !(registration.isBusy?.() ?? false)
      ) {
        window.restore?.()
        window.showInactive()
        console.info(`[window-guard] ${registration.name} was minimized; restored without focus`)
        return
      }
      decision = evaluateWindowGuard({
        bounds,
        workAreas: registration.workAreas(),
        destroyed: window.isDestroyed(),
        minimized: window.isMinimized(),
        visible: window.isVisible(),
        expectVisible: registration.expectVisible?.() ?? false,
        hiddenOnPurpose: registration.isHiddenOnPurpose?.() ?? false,
        busy: registration.isBusy?.() ?? false,
      })
    }
    catch (error) {
      console.warn(`[window-guard] ${registration.name}: could not read its state`, error)
      return
    }

    if (!decision.move && !decision.show)
      return

    try {
      // Move first: a window that is shown and then moved is seen jumping across the desktop.
      if (decision.move && decision.bounds)
        window.setBounds(decision.bounds)
      if (decision.show)
        window.showInactive()
    }
    catch (error) {
      console.warn(`[window-guard] ${registration.name}: could not correct it (${decision.reason})`, error)
      return
    }

    const correction: WindowGuardCorrection = {
      name: registration.name,
      reason: decision.reason,
      from: bounds,
      to: decision.bounds ?? bounds,
      shown: decision.show,
    }
    console.info(
      `[window-guard] ${registration.name} was ${decision.reason}`,
      `${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`,
      '->',
      `${correction.to.x},${correction.to.y} ${correction.to.width}x${correction.to.height}`,
      correction.shown ? 'shown without focus' : 'not shown',
    )
    try {
      registration.onCorrected?.(correction)
      options.onCorrected?.(correction)
    }
    catch (error) {
      // A hook belongs to the window's owner: its failure must not end the check for other windows.
      console.warn(`[window-guard] ${registration.name}: the correction hook failed`, error)
    }
  }

  function checkNow(): void {
    for (const [window, registration] of [...registrations]) {
      try {
        if (window.isDestroyed()) {
          registrations.delete(window)
          continue
        }
        inspect(window, registration)
      }
      catch (error) {
        // A guard must never take the main process down: a failing window is logged and skipped.
        console.warn(`[window-guard] ${registration.name}: the check failed`, error)
      }
    }
    if (registrations.size === 0)
      stopTimer()
  }

  return {
    intervalMs,
    checkNow,
    watch(window, registration) {
      registrations.set(window, registration)
      if (!timer)
        timer = setInterval(checkNow, intervalMs)
      // The first look happens now: a window restored from config onto a display that is already gone should not
      // sit off screen for a whole interval. It is one extra check at start-up, not a faster poll.
      inspect(window, registration)
      return () => {
        if (registrations.get(window) === registration)
          registrations.delete(window)
        if (registrations.size === 0)
          stopTimer()
      }
    },
    stop() {
      registrations.clear()
      stopTimer()
    },
  }
}

let sharedGuard: WindowGuard | null = null

/**
 * Watches a window with the process-wide guard, creating it on first use.
 *
 * Called from the window modules themselves, so the guard starts when the first window of the app does, which is
 * inside the app-ready boot sequence. Returns the function that stops watching this window; call it when the
 * window closes, or the guard keeps the closed window's registration for the life of the app.
 */
export function watchWindow(window: GuardedWindow, registration: WindowGuardRegistration): () => void {
  sharedGuard ??= createWindowGuard()
  return sharedGuard.watch(window, registration)
}
