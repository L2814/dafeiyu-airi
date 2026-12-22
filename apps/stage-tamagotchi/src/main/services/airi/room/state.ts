/**
 * What the room page is allowed to know.
 *
 * The room is a plain static page; everything it renders about her comes from
 * this snapshot. Keeping it a flat, serialisable object (rather than letting the
 * page reach into stores) means the game bridge, the renderer and the tests can
 * all produce the same shape without importing half the app.
 */

export type RoomPose = 'idle' | 'reading' | 'sleeping' | 'out'

export interface RoomGameState {
  /** Where she is in the farm: `farm`, `mine`, `town`, or `off` when not playing. */
  where?: string
  /** In-game clock, already formatted (`6:00 AM`), so the page does no maths. */
  clock?: string
  /** The same clock as 0–23, so the room can put the window on the game's light. */
  hour?: number
  /** The last thing she is doing, e.g. `watering_crops`. */
  action?: string
}

export interface RoomSnapshot {
  /** ISO timestamp of when this snapshot was produced. */
  at: string
  pose: RoomPose
  weather: 'clear' | 'rain' | 'snow'
  lamp: 'on' | 'off'
  game?: RoomGameState
  /** Drawer contents keyed by hotspot id. Missing slots fall back to the page's fixtures. */
  entries?: Record<string, { title?: string, lines?: string[] }>
}

const POSES: readonly RoomPose[] = ['idle', 'reading', 'sleeping', 'out']
const WEATHERS: readonly RoomSnapshot['weather'][] = ['clear', 'rain', 'snow']

/**
 * A snapshot that is always valid, derived only from the clock: she sleeps at
 * night, the lamp follows her, and nothing pretends to know more than it does.
 *
 * This is the floor, not the goal — once the game bridge or the memory store
 * writes a snapshot, that one wins.
 */
export function defaultSnapshot(now: Date = new Date(), weather: RoomSnapshot['weather'] = 'clear'): RoomSnapshot {
  const hour = now.getHours()
  const sleeping = hour >= 23 || hour < 7
  return {
    at: now.toISOString(),
    pose: sleeping ? 'sleeping' : 'idle',
    weather,
    lamp: sleeping ? 'off' : 'on',
  }
}

function pickPose(value: unknown, fallback: RoomPose): RoomPose {
  return typeof value === 'string' && (POSES as readonly string[]).includes(value) ? value as RoomPose : fallback
}

function pickWeather(value: unknown, fallback: RoomSnapshot['weather']): RoomSnapshot['weather'] {
  return typeof value === 'string' && (WEATHERS as readonly string[]).includes(value) ? value as RoomSnapshot['weather'] : fallback
}

/**
 * Overlay whatever was written by hand or by another process onto the clock-derived
 * floor, field by field. Unknown or malformed values fall back instead of throwing:
 * a broken snapshot file must never turn the room into a white page.
 */
export function mergeSnapshot(base: RoomSnapshot, patch: unknown): RoomSnapshot {
  if (!patch || typeof patch !== 'object')
    return base
  const raw = patch as Partial<RoomSnapshot>
  const at = typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : base.at
  const game = raw.game && typeof raw.game === 'object'
    ? {
        where: typeof raw.game.where === 'string' ? raw.game.where : undefined,
        clock: typeof raw.game.clock === 'string' ? raw.game.clock : undefined,
        hour: typeof raw.game.hour === 'number' && Number.isFinite(raw.game.hour) && raw.game.hour >= 0 && raw.game.hour < 24
          ? Math.floor(raw.game.hour)
          : undefined,
        action: typeof raw.game.action === 'string' ? raw.game.action : undefined,
      }
    : base.game

  return {
    at,
    pose: pickPose(raw.pose, base.pose),
    weather: pickWeather(raw.weather, base.weather),
    lamp: raw.lamp === 'on' || raw.lamp === 'off' ? raw.lamp : base.lamp,
    game,
    entries: raw.entries && typeof raw.entries === 'object' ? raw.entries : base.entries,
  }
}
