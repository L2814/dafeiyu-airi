/**
 * Where the desktop pet should be a moment from now.
 *
 * The pet walks along the bottom edge of the work area, stops to look around, and
 * sometimes turns back. Everything here is a pure function of the previous state so the
 * behaviour can be tested without a window: the Electron side only applies `x` to
 * `setBounds` and keeps `y` pinned to the floor.
 */

export interface RoamConfig {
  /** Horizontal pixels per tick while walking. */
  speed: number
  /** Inclusive tick range to stand still once the pet stops. */
  dwell: [number, number]
  /** Chance (0–1) of turning around when it sets off again. */
  turnChance: number
  /** Where the pet's left edge may sit, already accounting for its width. */
  bounds: { minX: number, maxX: number }
}

export interface RoamState {
  x: number
  facing: 1 | -1
  walking: boolean
  /** Ticks left to stand still; only meaningful when `walking` is false. */
  wait: number
}

export interface RoamStepResult {
  state: RoamState
  moved: boolean
  /** True on the tick the pet turns around, so the caller can play a turn. */
  turned: boolean
}

export const DEFAULT_DWELL: [number, number] = [40, 160]
/** Chance per walking tick of stopping mid-stride to look around. */
const PAUSE_CHANCE = 0.004

export type Random = () => number

export function initialRoamState(x: number, facing: 1 | -1 = 1): RoamState {
  return { x, facing, walking: true, wait: 0 }
}

function pickDwell(config: RoamConfig, random: Random): number {
  const [min, max] = config.dwell ?? DEFAULT_DWELL
  return Math.round(min + random() * Math.max(0, max - min))
}

export function planStep(state: RoamState, config: RoamConfig, random: Random = Math.random): RoamStepResult {
  const { minX, maxX } = config.bounds
  const clampX = (value: number) => Math.min(Math.max(value, minX), maxX)

  if (!state.walking) {
    if (state.wait > 0)
      return { state: { ...state, wait: state.wait - 1 }, moved: false, turned: false }

    const turned = random() < config.turnChance
    return {
      state: { x: state.x, facing: (turned ? -state.facing : state.facing) as 1 | -1, walking: true, wait: 0 },
      moved: false,
      turned,
    }
  }

  const nextX = clampX(state.x + config.speed * state.facing)
  const hitEdge = nextX !== state.x + config.speed * state.facing
  const moved = nextX !== state.x

  if (hitEdge) {
    // Turning at the edge is the honest thing to do; stop first so it does not slide.
    return {
      state: { x: nextX, facing: (-state.facing) as 1 | -1, walking: false, wait: pickDwell(config, random) },
      moved,
      turned: true,
    }
  }

  if (random() < PAUSE_CHANCE) {
    return {
      state: { x: nextX, facing: state.facing, walking: false, wait: pickDwell(config, random) },
      moved,
      turned: false,
    }
  }

  return { state: { ...state, x: nextX }, moved, turned: false }
}
