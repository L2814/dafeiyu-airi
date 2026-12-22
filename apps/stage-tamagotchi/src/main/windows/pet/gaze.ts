/**
 * Where the person is pointing, in -1..1 of the screen, for a pointer that may be anywhere.
 *
 * This used to be measured against the pet window itself. The window is 420 wide on a 2560
 * screen, so the pointer was almost always far outside it and every reading saturated at the
 * edge: her head sat cranked all the way to one side all day, then flipped sides the moment a
 * hand crossed the window. Measuring the screen instead makes the middle of the screen "straight
 * ahead", which is where the pointer actually rests.
 */
export interface GazePoint {
  x: number
  y: number
}

/** Below this the pointer counts as resting in the middle of the screen. */
export const GAZE_DEAD_ZONE = 0.04

/**
 * Smooths the low-rate desktop cursor samples before they drive model motion.
 * The time-based alpha keeps the feel stable when the poll loop is delayed.
 */
export function createGazeSmoother(options: { responseMs?: number, deadBand?: number } = {}) {
  const responseMs = Math.max(1, options.responseMs ?? 110)
  const deadBand = Math.max(0, options.deadBand ?? 0.008)
  let value: GazePoint | undefined
  let at = 0

  function update(target: GazePoint, now = Date.now()): GazePoint {
    const next = {
      x: Math.max(-1, Math.min(1, target.x)),
      y: Math.max(-1, Math.min(1, target.y)),
    }
    if (!value || !Number.isFinite(at)) {
      value = next
      at = now
      return { ...value }
    }
    const elapsed = Math.max(0, now - at)
    const alpha = 1 - Math.exp(-elapsed / responseMs)
    const move = (current: number, goal: number) => {
      const delta = goal - current
      return Math.abs(delta) <= deadBand ? current : current + delta * alpha
    }
    value = { x: move(value.x, next.x), y: move(value.y, next.y) }
    at = now
    return { ...value }
  }

  function reset(next?: GazePoint, now = Date.now()) {
    value = next ? { ...next } : undefined
    at = now
  }

  return { update, reset, get value() { return value ? { ...value } : undefined } }
}

export function screenGaze(input: {
  cursor: GazePoint
  workArea: { x: number, y: number, width: number, height: number }
}): { x: number, y: number, still: boolean } {
  const { cursor, workArea } = input
  const centerX = workArea.x + workArea.width / 2
  const centerY = workArea.y + workArea.height / 2
  const rawX = workArea.width > 0 ? (cursor.x - centerX) / (workArea.width / 2) : 0
  const rawY = workArea.height > 0 ? (centerY - cursor.y) / (workArea.height / 2) : 0
  // Square root keeps the fine control where the hand lives (the middle) and still allows a full
  // turn in the corners. Linear made everything past a few hundred pixels read as "maximum".
  const curve = (value: number) => Math.sign(value) * Math.sqrt(Math.min(1, Math.abs(value)))
  const still = Math.abs(rawX) < GAZE_DEAD_ZONE && Math.abs(rawY) < GAZE_DEAD_ZONE
  const round = (value: number) => Math.max(-1, Math.min(1, Number(value.toFixed(3))))
  return still ? { x: 0, y: 0, still } : { x: round(curve(rawX)), y: round(curve(rawY)), still }
}

/** Angle the pointer swept around a centre, in radians, wrapped to [-pi, pi]. */
export function angleSwept(previous: { x: number, y: number }, next: { x: number, y: number }): number {
  const a = Math.atan2(previous.y, previous.x)
  const b = Math.atan2(next.y, next.x)
  let delta = b - a
  while (delta > Math.PI) delta -= 2 * Math.PI
  while (delta < -Math.PI) delta += 2 * Math.PI
  return delta
}
