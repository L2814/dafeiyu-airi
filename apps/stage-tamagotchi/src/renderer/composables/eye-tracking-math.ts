/**
 * Pure math for camera driven gaze tracking.
 *
 * MediaPipe face landmarks use normalized image coordinates of the raw camera frame: x grows to
 * the right of the image, y grows down. The stage page shows a mirrored self view, so a user who
 * looks to their own right moves the iris toward the image left.
 *
 * Every gaze value in this module keeps the user's point of view instead of the image's:
 * positive x is the user's right, positive y is the user's up. The eye geometry already inverts
 * the image axis, so callers never flip a sign again. The face anchor is the only value that
 * needs the mirror flag, because it comes straight from the nose and iris positions.
 */

export interface GazePoint {
  x: number
  y: number
}

export interface GazeLandmark {
  x: number
  y: number
}

export interface BlendshapeScore {
  categoryName: string
  score: number
}

export interface GazeSmoothingState extends GazePoint {
  initialized: boolean
}

export interface GazeSmoothingOptions {
  /** Minimum distance between the smoothed and the target gaze that produces any movement. */
  deadzone?: number
  /** Blend factor at rest. Lower values remove more camera jitter. */
  minAlpha?: number
  /** Blend factor at the fastest tracked movement. */
  maxAlpha?: number
  /** Gaze speed in units per second that reaches `maxAlpha`. */
  speedForMaxAlpha?: number
}

export interface GazeCursorOptions {
  /** Normalized face center in user space, x right and y down. */
  anchor: GazePoint
  gaze: GazePoint
  viewportWidth: number
  viewportHeight: number
  /**
   * Target element rect in client pixels, for example the visible Live2D stage.
   *
   * When set, the cursor maps into this rect so a small picture-in-picture stage keeps the
   * full left, center and right range instead of clamping every value to one edge. When
   * absent, the cursor maps into the viewport.
   */
  rect?: { left: number, top: number, width: number, height: number }
  /** Screen fraction the gaze vector can move away from the face anchor. */
  gazeGainX?: number
  gazeGainY?: number
}

// MediaPipe face mesh indices of the 478 point model.
export const RIGHT_IRIS = [468, 469, 470, 471, 472] as const
export const LEFT_IRIS = [473, 474, 475, 476, 477] as const
export const NOSE_TIP = 1

interface EyeDefinition {
  iris: readonly number[]
  cornerA: number
  cornerB: number
  upperLid: number
  lowerLid: number
}

const EYES: readonly EyeDefinition[] = [
  { iris: RIGHT_IRIS, cornerA: 33, cornerB: 133, upperLid: 159, lowerLid: 145 },
  { iris: LEFT_IRIS, cornerA: 362, cornerB: 263, upperLid: 386, lowerLid: 374 },
]

// A closed or half turned eye makes the ratios unstable, so these eyes drop out of the average.
const MIN_EYE_WIDTH = 0.006
const MIN_EYE_HEIGHT = 0.004

const BLENDSHAPE_CATEGORIES = [
  'eyeLookInLeft',
  'eyeLookInRight',
  'eyeLookOutLeft',
  'eyeLookOutRight',
  'eyeLookUpLeft',
  'eyeLookUpRight',
  'eyeLookDownLeft',
  'eyeLookDownRight',
] as const

const DEFAULT_GAZE_SMOOTHING = {
  deadzone: 0.035,
  minAlpha: 0.12,
  maxAlpha: 0.6,
  speedForMaxAlpha: 2.5,
}

const DEFAULT_GAZE_GAIN = {
  x: 0.22,
  y: 0.18,
}

const FACE_ANCHOR_LIMITS = {
  x: { min: 0.05, max: 0.95 },
  y: { min: 0.08, max: 0.92 },
}

const DEFAULT_IRIS_WEIGHT = 0.55

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Inverts the image x axis of the raw camera frame.
 *
 * @example
 * mirrorX(0.2)
 * // => 0.8
 */
export function mirrorX(x: number): number {
  return 1 - x
}

function meanPoint(points: readonly GazeLandmark[], ids: readonly number[]): GazeLandmark | null {
  let x = 0
  let y = 0
  for (const id of ids) {
    const point = points[id]
    if (!point)
      return null
    x += point.x
    y += point.y
  }
  return { x: x / ids.length, y: y / ids.length }
}

/**
 * Measures the gaze from iris placement inside both eye openings.
 *
 * The horizontal ratio uses the two eye corners and the vertical ratio uses the upper and lower
 * eyelid points, so the result follows the iris instead of the whole eye socket. Returns null
 * when the landmark set cannot measure at least one eye.
 */
export function computeIrisGaze(points: readonly GazeLandmark[]): GazePoint | null {
  const horizontal: number[] = []
  const vertical: number[] = []

  for (const eye of EYES) {
    const iris = meanPoint(points, eye.iris)
    const cornerA = points[eye.cornerA]
    const cornerB = points[eye.cornerB]
    const upperLid = points[eye.upperLid]
    const lowerLid = points[eye.lowerLid]
    if (!iris || !cornerA || !cornerB || !upperLid || !lowerLid)
      return null

    const width = Math.abs(cornerB.x - cornerA.x)
    if (width >= MIN_EYE_WIDTH) {
      // 0 puts the iris on the image left corner, which is the user's right.
      const ratioX = (iris.x - Math.min(cornerA.x, cornerB.x)) / width
      horizontal.push(1 - 2 * ratioX)
    }

    const top = Math.min(upperLid.y, lowerLid.y)
    const height = Math.abs(lowerLid.y - upperLid.y)
    if (height >= MIN_EYE_HEIGHT) {
      // 0 puts the iris on the upper lid, which is the user's up.
      const ratioY = (iris.y - top) / height
      vertical.push(1 - 2 * ratioY)
    }
  }

  if (horizontal.length === 0 && vertical.length === 0)
    return null

  const x = horizontal.length > 0 ? horizontal.reduce((sum, value) => sum + value, 0) / horizontal.length : 0
  const y = vertical.length > 0 ? vertical.reduce((sum, value) => sum + value, 0) / vertical.length : 0
  return { x: clamp(x, -1, 1), y: clamp(y, -1, 1) }
}

/**
 * Measures the gaze from the MediaPipe eye look blendshapes.
 *
 * MediaPipe names the eyes from the subject's side, so `eyeLookOutRight` and `eyeLookInLeft`
 * both mean the subject looks to their own right. Returns null when no eye look category exists,
 * which tells the caller that blendshapes are unavailable rather than neutral.
 */
export function computeBlendshapeGaze(blendshapes: readonly BlendshapeScore[]): GazePoint | null {
  if (blendshapes.length === 0)
    return null

  const scores = new Map<string, number>()
  for (const category of blendshapes)
    scores.set(category.categoryName, category.score)
  if (!BLENDSHAPE_CATEGORIES.some(name => scores.has(name)))
    return null

  const scoreOf = (name: string) => scores.get(name) ?? 0
  const lookRight = (scoreOf('eyeLookOutRight') + scoreOf('eyeLookInLeft')) / 2
  const lookLeft = (scoreOf('eyeLookOutLeft') + scoreOf('eyeLookInRight')) / 2
  const lookUp = (scoreOf('eyeLookUpLeft') + scoreOf('eyeLookUpRight')) / 2
  const lookDown = (scoreOf('eyeLookDownLeft') + scoreOf('eyeLookDownRight')) / 2

  return {
    x: clamp(lookRight - lookLeft, -1, 1),
    y: clamp(lookUp - lookDown, -1, 1),
  }
}

/**
 * Blends the iris measurement with the blendshape measurement.
 *
 * The iris ratio is stable for wide looks, while the blendshapes keep small looks readable. A
 * missing source falls back to the other one, and both missing means neutral gaze.
 */
export function fuseGaze(iris: GazePoint | null, blendshape: GazePoint | null, irisWeight = DEFAULT_IRIS_WEIGHT): GazePoint {
  if (!iris && !blendshape)
    return { x: 0, y: 0 }
  if (!iris) {
    return blendshape
      ? { x: clamp(blendshape.x, -1, 1), y: clamp(blendshape.y, -1, 1) }
      : { x: 0, y: 0 }
  }
  if (!blendshape)
    return { x: clamp(iris.x, -1, 1), y: clamp(iris.y, -1, 1) }

  const weight = clamp(irisWeight, 0, 1)
  return {
    x: clamp(iris.x * weight + blendshape.x * (1 - weight), -1, 1),
    y: clamp(iris.y * weight + blendshape.y * (1 - weight), -1, 1),
  }
}

/**
 * Derives the normalized face center from the nose and both iris centers.
 *
 * The nose tip sits below the eye line, so the average of the three points lands near the center
 * of the face on screen. `mirror` converts the image axis to the user's view and defaults to on,
 * because the camera frame is not mirrored.
 */
export function computeFaceAnchor(points: readonly GazeLandmark[], options: { mirror?: boolean } = {}): GazePoint | null {
  const nose = points[NOSE_TIP]
  const rightIris = points[RIGHT_IRIS[0]]
  const leftIris = points[LEFT_IRIS[0]]
  if (!nose || !rightIris || !leftIris)
    return null

  const rawX = (nose.x + rightIris.x + leftIris.x) / 3
  const rawY = (nose.y + rightIris.y + leftIris.y) / 3
  const mirror = options.mirror ?? true
  return {
    x: clamp(mirror ? mirrorX(rawX) : rawX, FACE_ANCHOR_LIMITS.x.min, FACE_ANCHOR_LIMITS.x.max),
    y: clamp(rawY, FACE_ANCHOR_LIMITS.y.min, FACE_ANCHOR_LIMITS.y.max),
  }
}

export function createGazeSmoothingState(): GazeSmoothingState {
  return { x: 0, y: 0, initialized: false }
}

/**
 * Removes camera jitter and follows real looks with adaptive smoothing.
 *
 * A target inside the deadzone produces no movement, so a still face keeps a still cursor. Past
 * the deadzone the blend factor rises with gaze speed: a quick look catches up in a few frames
 * while a slow drift stays soft. The returned state is the next state, so the caller owns the
 * smoothing lifetime.
 */
export function smoothGaze(
  state: GazeSmoothingState,
  target: GazePoint,
  dtSeconds: number,
  options: GazeSmoothingOptions = {},
): GazeSmoothingState {
  if (!state.initialized)
    return { x: target.x, y: target.y, initialized: true }

  const deadzone = options.deadzone ?? DEFAULT_GAZE_SMOOTHING.deadzone
  const minAlpha = options.minAlpha ?? DEFAULT_GAZE_SMOOTHING.minAlpha
  const maxAlpha = options.maxAlpha ?? DEFAULT_GAZE_SMOOTHING.maxAlpha
  const speedForMaxAlpha = options.speedForMaxAlpha ?? DEFAULT_GAZE_SMOOTHING.speedForMaxAlpha

  const dx = softDeadzone(target.x - state.x, deadzone)
  const dy = softDeadzone(target.y - state.y, deadzone)
  const dt = dtSeconds > 0 ? dtSeconds : 1 / 60
  const speed = Math.hypot(dx, dy) / dt
  const alpha = clamp(minAlpha + (maxAlpha - minAlpha) * (speed / speedForMaxAlpha), minAlpha, maxAlpha)

  return { x: state.x + dx * alpha, y: state.y + dy * alpha, initialized: true }
}

function softDeadzone(delta: number, deadzone: number): number {
  const magnitude = Math.abs(delta) - deadzone
  if (magnitude <= 0)
    return 0
  return Math.sign(delta) * magnitude
}

/**
 * Places the gaze target in client pixels for the Live2D eye focus.
 *
 * The face anchor decides where the character looks by default, and the gaze vector moves the
 * target further along the eye direction. Positive gaze y is the user's up, so it subtracts from
 * the screen y that grows down. The result stays inside the target rect when one is given, and
 * inside the viewport otherwise.
 */
export function mapGazeToCursor(options: GazeCursorOptions): GazePoint {
  const gazeGainX = options.gazeGainX ?? DEFAULT_GAZE_GAIN.x
  const gazeGainY = options.gazeGainY ?? DEFAULT_GAZE_GAIN.y
  const normalizedX = clamp(options.anchor.x + options.gaze.x * gazeGainX, 0, 1)
  const normalizedY = clamp(options.anchor.y - options.gaze.y * gazeGainY, 0, 1)
  const rect = options.rect
  if (rect && rect.width > 0 && rect.height > 0) {
    return {
      x: Math.round(clamp(rect.left + normalizedX * rect.width, rect.left, rect.left + rect.width)),
      y: Math.round(clamp(rect.top + normalizedY * rect.height, rect.top, rect.top + rect.height)),
    }
  }
  return {
    x: Math.round(normalizedX * options.viewportWidth),
    y: Math.round(normalizedY * options.viewportHeight),
  }
}

interface GazeTargetCanvasRect {
  left: number
  top: number
  width: number
  height: number
}

interface GazeTargetCanvas {
  getBoundingClientRect: () => GazeTargetCanvasRect
}

interface GazeTargetRoot {
  querySelectorAll: (selector: string) => ArrayLike<GazeTargetCanvas>
}

/**
 * Finds the rendered model canvas inside the stage marker and returns its client rect.
 *
 * The outer stage container can have padding, and the inner wrapper can carry a transform, so
 * only the canvas rect matches what the user sees. A zero-size canvas is skipped. The largest
 * visible canvas wins, because the main model canvas fills the space. The gift layer is a
 * sibling of the marked stage container, so its canvases are never searched.
 */
export function resolveGazeTargetRect(root: GazeTargetRoot | null | undefined): GazeTargetCanvasRect | null {
  if (!root || typeof root.querySelectorAll !== 'function')
    return null
  let best: GazeTargetCanvasRect | null = null
  let bestArea = 0
  for (const canvas of Array.from(root.querySelectorAll('canvas'))) {
    const rect = canvas.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0))
      continue
    const area = rect.width * rect.height
    if (area > bestArea) {
      bestArea = area
      best = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    }
  }
  return best
}
