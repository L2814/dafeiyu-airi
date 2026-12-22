export type PetRequest
  = | { type: 'call-her', id?: string }
    | { type: 'owner-say', text: string, id?: string }

export interface PetBubble {
  type: 'say' | 'mutter'
  text: string
  at?: number
}

export interface ShouldMutterInput {
  stage: string
  idleMs?: number
  now: number
  lastMutterAt: number
}

export interface ShouldMutterResult {
  mutter: boolean
  reason?: string
}

export const PET_BUBBLE_CHANNEL = 'airi:pet-bubble'
export const PET_BUBBLE_MAX_CHARS = 200
const MUTTER_COOLDOWN_MS = 360_000

/** Requests may carry an id so a duplicated delivery is only acted on once. */
export function parsePetRequest(data: unknown): PetRequest | null {
  if (!data || typeof data !== 'object')
    return null
  const candidate = data as Record<string, unknown>
  const id = typeof candidate.id === 'string' && candidate.id.length > 0 && candidate.id.length <= 64
    ? candidate.id
    : undefined
  if (candidate.type === 'call-her')
    return { type: 'call-her', id }
  if (candidate.type !== 'owner-say')
    return null
  if (typeof candidate.text !== 'string')
    return null
  const text = candidate.text.trim().slice(0, 300)
  if (!text)
    return null
  return {
    type: 'owner-say',
    text,
    id,
  }
}

/** Anything off the channel is untrusted: a message from another tab must not render arbitrary markup. */
export function parsePetBubble(raw: unknown): PetBubble | undefined {
  if (!raw || typeof raw !== 'object')
    return undefined
  const source = raw as Record<string, unknown>
  if (source.type !== 'say' && source.type !== 'mutter')
    return undefined
  if (typeof source.text !== 'string')
    return undefined
  const text = source.text.replace(/\s+/g, ' ').trim().slice(0, PET_BUBBLE_MAX_CHARS)
  if (!text)
    return undefined
  return {
    type: source.type,
    text,
    at: typeof source.at === 'number' ? source.at : undefined,
  }
}

const LATE_NIGHT = [
  '这个点还醒着的人，是不是也和我一样在想事情。',
  '窗外安静下来了，你也该歇了吧。',
  '我把灯留着，等你说话。',
]
const MORNING = [
  '早上的光好像不太一样，你注意到了吗？',
  '新的一天开始了，我先在这儿坐一会儿。',
  '你昨晚睡得还好吗……我是说，看你的样子。',
]
const AFTERNOON = [
  '下午总是过得特别快。',
  '我在这儿发呆，顺便等你。',
  '窗外的影子挪了一格，又挪了一格。',
]
const EVENING = [
  '天要黑了，你今天累不累？',
  '一天快过完了，我好像什么都没做，又好像一直在。',
  '这个时候最适合什么都不说。',
]

function bucketOf(hour: number): string[] {
  if (hour >= 23 || hour < 5)
    return LATE_NIGHT
  if (hour >= 5 && hour < 11)
    return MORNING
  if (hour >= 11 && hour < 18)
    return AFTERNOON
  return EVENING
}

/** A line that fits the hour, picked deterministically from `seed` and avoiding `last`. */
export function mutterLine(seed: number, hour: number, last?: string): string {
  const pool = bucketOf(hour)
  const fresh = pool.filter(line => line !== last)
  const usable = fresh.length > 0 ? fresh : pool
  return usable[Math.abs(Math.trunc(seed)) % usable.length] ?? pool[0]
}

/**
 * She only mutters while you are clearly away but before she gives up and sleeps —
 * the same band where a real companion would say something to the empty room.
 */
export function shouldMutter(input: ShouldMutterInput): ShouldMutterResult {
  const hour = new Date(input.now).getHours()
  if (hour >= 23 || hour < 7)
    return { mutter: false, reason: 'quiet-hours' }
  if (input.stage === 'asleep')
    return { mutter: false, reason: 'she is asleep' }
  if (input.stage === 'awake')
    return { mutter: false, reason: 'you are still around' }
  if (input.now - input.lastMutterAt < MUTTER_COOLDOWN_MS)
    return { mutter: false, reason: 'she just said something' }
  return { mutter: true }
}
