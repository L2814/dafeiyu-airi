/**
 * What she does when a hand lands on her, or circles her head.
 *
 * Two rules from the reference shell that this follows:
 *  - A touch is answered with a sound, never with a description of where the hand is. Saying
 *    "you are touching my waist" turns a game into a form. "呜…" is the whole line.
 *  - Circling her head is a prank, and it has an order: dizzy, then fed up, then a black look.
 *    It has a cooldown so it cannot be farmed.
 */
export type TouchZoneName = 'hair' | 'head' | 'neck' | 'chest' | 'waist' | 'skirt' | 'legs' | 'feet'

/**
 * Interjections per zone. The zone only picks the flavour of the sound: a neck is not something
 * she has words for, and neither is a skirt.
 */
const ZONE_LINES: Record<TouchZoneName, string[]> = {
  hair: ['唔…', '嘿嘿…', '呀…'],
  head: ['呀…', '嘿嘿…', '呃…'],
  neck: ['呃…', '呜…'],
  chest: ['呀…', '呃…'],
  waist: ['呜…', '呀…'],
  skirt: ['呀…', '呃…'],
  legs: ['呜…', '嘿…'],
  feet: ['呃…', '嘿…', '呀…'],
}

export const TRIPLE_WINDOW_MS = 2500
export const SPIN_COOLDOWN_MS = 20_000
export const SPIN_MEMORY_MS = 12_000

/** Dizzy, then fed up, then the black look with her hands held in front of her. */
export const SPIN_SEQUENCE: Array<{ expression: string, ms: number }> = [
  { expression: '圈圈眼', ms: 1200 },
  { expression: '屑屑眼', ms: 1400 },
  { expression: '黑脸', ms: 2600 },
]

/** What a third poke in the same place gets. */
export const FLIP_EXPRESSION = '黑脸'
export const FLIP_LINE = '讨厌…'

export interface ReactionStep {
  expression: string
  ms: number
}

export interface TouchReaction {
  line: string
  expression: string
  /** Third poke in the same place within the window. */
  flipped: boolean
}

export function pickZoneLine(zone: TouchZoneName, random: () => number = Math.random): string {
  const lines = ZONE_LINES[zone] ?? ZONE_LINES.head
  return lines[Math.min(lines.length - 1, Math.floor(random() * lines.length))]
}

export interface ReactionMachine {
  /** Answer a touch. `expression` is what to play, `line` is what to show. */
  onTouch: (zone: TouchZoneName, now: number) => TouchReaction
  /** Answer a stroke without counting it as another poke in the tap chain. */
  onPat: (zone: TouchZoneName, now: number) => TouchReaction | undefined
  /** Answer a full circle around her head. Empty array means "still cooling down". */
  onSpin: (now: number) => ReactionStep[]
  /** True while the spin sequence owns her face. */
  busy: (now: number) => boolean
  reset: () => void
}

export function createReactionMachine(options: { random?: () => number } = {}): ReactionMachine {
  const random = options.random ?? Math.random
  let lastZone: TouchZoneName | null = null
  let lastTouchAt = 0
  let pokes = 0
  let lastPatZone: TouchZoneName | null = null
  let lastPatAt = -Infinity
  let spunAt = -Infinity
  let sequenceUntil = 0

  return {
    onTouch(zone, now) {
      const samePlace = zone === lastZone && now - lastTouchAt <= TRIPLE_WINDOW_MS
      pokes = samePlace ? pokes + 1 : 1
      lastZone = zone
      lastTouchAt = now
      if (pokes >= 3) {
        // Reset the count so the fourth poke starts a new run instead of staying angry forever.
        pokes = 0
        return { line: FLIP_LINE, expression: FLIP_EXPRESSION, flipped: true }
      }
      return { line: pickZoneLine(zone, random), expression: '默认体型', flipped: false }
    },
    onPat(zone, now) {
      if (zone === lastPatZone && now - lastPatAt < 900)
        return undefined
      lastPatZone = zone
      lastPatAt = now
      return { line: zone === 'hair' || zone === 'head' ? '嘿…' : '唔…', expression: '默认体型', flipped: false }
    },
    onSpin(now) {
      if (now - spunAt < SPIN_COOLDOWN_MS)
        return []
      spunAt = now
      sequenceUntil = now + SPIN_SEQUENCE.reduce((sum, step) => sum + step.ms, 0)
      return SPIN_SEQUENCE
    },
    busy(now) {
      return now < sequenceUntil
    },
    reset() {
      lastZone = null
      lastTouchAt = 0
      pokes = 0
      lastPatZone = null
      lastPatAt = -Infinity
      spunAt = -Infinity
      sequenceUntil = 0
    },
  }
}

/** Angle the pointer swept around a centre, in radians, wrapped to [-pi, pi]. */
export function sweptAngle(previous: { x: number, y: number }, next: { x: number, y: number }): number {
  const a = Math.atan2(previous.y, previous.x)
  const b = Math.atan2(next.y, next.x)
  let delta = b - a
  while (delta > Math.PI) delta -= 2 * Math.PI
  while (delta < -Math.PI) delta += 2 * Math.PI
  return delta
}
