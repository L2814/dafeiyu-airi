/**
 * Reading the farm agent's text, without trusting its format.
 *
 * The mod renders game state as prose for a model to read; the exact wording has
 * changed between versions and differs between an English and a Chinese game. So
 * everything here is best-effort extraction: when a field is missing we say so
 * with `undefined` instead of inventing a value, and the room keeps rendering the
 * fields it does have.
 */

export interface FarmSnapshot {
  /** In-game clock as the game prints it, e.g. `6:10 PM`. */
  clock?: string
  /** `3 春` / `Spring 3` — whatever the game called it. */
  day?: string
  weather?: string
  /** The same weather, reduced to the three skies the room can paint. */
  weatherKind?: 'clear' | 'rain' | 'snow'
  /** Hour of the in-game clock as 0–23, for when the room should follow the game's light. */
  hour?: number
  /** Location name as the game prints it, e.g. `Farm`, `Mine 20`. */
  where?: string
  money?: string
  energy?: string
  /** First two non-empty lines: enough to show "what she is doing" without dumping the state. */
  headline?: string
}

const CLOCK_RE = /\b([01]?\d|2[0-3]):([0-5]\d)\s*(AM|PM|am|pm)?/
const MONEY_RE = /([\d,]+)\s*(?:g\b|金|G\b)/i
const ENERGY_RE = /(?:体力|Energy|energy|生命)[^\d]{0,8}(\d+)\s*\/\s*(\d+)/

function firstMatch(text: string, pattern: RegExp): string | undefined {
  const match = text.match(pattern)
  return match ? match[0].trim() : undefined
}

/**
 * Pull the fields the room cares about out of `get_state`'s text.
 *
 * Deliberately line-oriented: the mod puts one fact per line, so searching line by
 * line is both cheaper and less prone to grabbing a number out of a sentence about
 * something else (a crop price, a gift count) than one big regex over everything.
 */
export function parseFarmState(text: string): FarmSnapshot {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const snapshot: FarmSnapshot = {}

  for (const line of lines) {
    const clock = line.match(CLOCK_RE)
    if (!snapshot.clock && clock && /时间|time|clock/i.test(line))
      snapshot.clock = clock[0].replace(/\s+/g, ' ').toUpperCase()

    if (!snapshot.day && /第\s*\d+\s*天|Day\s*\d+|(?:Spring|Summer|Fall|Winter|春|夏|秋|冬)\s*\d/i.test(line))
      snapshot.day = firstMatch(
        line,
        /\u7b2c\s*\d+\s*\u5929.{0,8}|Day\s*\d+(?:\s*,?\s*(?:Spring|Summer|Fall|Winter))?|(?:Spring|Summer|Fall|Winter)\s*\d+/i,
      )

    if (!snapshot.weather && /天气|weather/i.test(line))
      snapshot.weather = line.replace(/^[^:：]*[:：]\s*/, '').slice(0, 40)

    if (!snapshot.where && /位置|当前|location|you are|now at/i.test(line))
      snapshot.where = line.replace(/^[^:：]*[:：]\s*/, '').slice(0, 40)

    if (!snapshot.money && /金钱|金币|money|gold/i.test(line))
      snapshot.money = firstMatch(line, MONEY_RE)

    if (!snapshot.energy) {
      const energy = line.match(ENERGY_RE)
      if (energy)
        snapshot.energy = `${energy[1]}/${energy[2]}`
    }
  }

  // Fall back to the raw clock anywhere when no clock line was labelled: a bare
  // `6:10 PM` is still the most useful thing on the page.
  if (!snapshot.clock) {
    const clock = text.match(CLOCK_RE)
    if (clock)
      snapshot.clock = clock[0]
  }

  if (lines.length)
    snapshot.headline = lines.slice(0, 2).join(' · ').slice(0, 120)

  snapshot.weatherKind = weatherKind(snapshot.weather)
  snapshot.hour = hourOf(snapshot.clock)

  return snapshot
}

/**
 * Only three skies exist in the room, so a game forecast ("晴，明天：雨", "Windy") has to be
 * reduced to one. Snow and rain win over clear: a wrong sunny room is more noticeable than a
 * wrong cloud, and tomorrow's forecast is not today's weather — the first word decides.
 */
export function weatherKind(text: string | undefined): FarmSnapshot['weatherKind'] {
  if (!text)
    return undefined
  const first = text.split(/[，,；;]/)[0] ?? ''
  if (/雪|snow/i.test(first))
    return 'snow'
  if (/雨|rain|storm|thunder/i.test(first))
    return 'rain'
  if (/晴|clear|sunny|sun/i.test(first))
    return 'clear'
  return undefined
}

/** `6:10 PM` → 18. Returns undefined rather than guessing when the clock is unreadable. */
export function hourOf(clock: string | undefined): number | undefined {
  if (!clock)
    return undefined
  const match = clock.match(/([01]?\d|2[0-3]):([0-5]\d)\s*(AM|PM)?/i)
  if (!match)
    return undefined
  let hour = Number(match[1])
  const suffix = match[3]?.toUpperCase()
  if (suffix === 'PM' && hour < 12)
    hour += 12
  if (suffix === 'AM' && hour === 12)
    hour = 0
  return hour >= 0 && hour < 24 ? hour : undefined
}

/**
 * What the room should show while she is in the game.
 *
 * `pose: 'out'` is the whole point: the room is not pretending she is standing in
 * it while she is actually twenty floors down a mine.
 */
export function roomPatchForFarm(snapshot: FarmSnapshot): Record<string, unknown> | undefined {
  const where = snapshot.where?.trim()
  const clock = snapshot.clock?.trim()
  // The sub-line is for a human glancing at the room: season/day and weather say more
  // than the first two lines of the dump, which repeat the clock we already show.
  const action = [snapshot.day, snapshot.weather].filter(Boolean).join(' · ').trim() || snapshot.headline?.trim()

  if (!where && !clock && !action)
    return undefined

  const patch: Record<string, unknown> = {
    pose: 'out',
    game: {
      where: where || undefined,
      clock: clock || undefined,
      hour: snapshot.hour,
      action: action || undefined,
    },
  }
  // Only claim the sky when the game actually named one: the watcher merges into a file another
  // writer owns, and an explicit `undefined` would blank their weather.
  if (snapshot.weatherKind)
    patch.weather = snapshot.weatherKind
  return patch
}
