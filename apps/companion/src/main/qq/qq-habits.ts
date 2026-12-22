export interface DailyHabitState {
  id: string
  name: string
  enabled: boolean
  convoType: 'private' | 'group'
  convoId: number
  /** Light noon/afternoon check times in Asia/Shanghai HH:MM (each fires once within a 90m window). */
  lightTimes: string[]
  /** Evening strict supervision start time in Asia/Shanghai HH:MM. */
  strictStart: string
  /** Minutes between follow-up strict pings when not checked in yet. */
  followUpIntervalMin: number
  /** Maximum number of strict evening pings per day (including the first ping at strictStart). */
  maxStrictPings: number
  /** Hard daily stop time in Asia/Shanghai HH:MM (never sends at or after cutoffTime). */
  cutoffTime: string
  lastCheckedInDate?: string
  streak: number
  totalCheckIns: number
  /** Runtime tracking fields reset automatically when Shanghai date rolls over. */
  dayKey?: string
  sentLightTimes?: string[]
  strictPingsSent?: number
  lastStrictPingAt?: number
}

export interface HabitTickDecision {
  action: 'none' | 'light' | 'strict'
  lightTime?: string
  pingNumber?: number
  updatedHabit: DailyHabitState
}

export interface HabitCheckInResult {
  alreadyDone: boolean
  streak: number
  totalCheckIns: number
  updatedHabit: DailyHabitState
}

const SHANGHAI_OFFSET_MS = 8 * 3600_000
const LIGHT_WINDOW_MIN = 90

export function shanghaiDateAndMinutes(nowMs: number): { date: string, minutes: number, hhmm: string } {
  const shifted = new Date(nowMs + SHANGHAI_OFFSET_MS)
  const date = shifted.toISOString().slice(0, 10)
  const hh = shifted.getUTCHours()
  const mm = shifted.getUTCMinutes()
  return {
    date,
    minutes: hh * 60 + mm,
    hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  }
}

function yesterdayOf(dateKey: string): string {
  const ms = Date.parse(`${dateKey}T00:00:00+08:00`) - 24 * 3600_000
  return shanghaiDateAndMinutes(ms).date
}

function parseClockMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim())
  if (!m) return -1
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return -1
  return hh * 60 + mm
}

function normalizeForDay(habit: DailyHabitState, today: string): DailyHabitState {
  if (habit.dayKey === today) {
    return {
      ...habit,
      sentLightTimes: Array.isArray(habit.sentLightTimes) ? [...habit.sentLightTimes] : [],
      strictPingsSent: Number(habit.strictPingsSent) || 0,
    }
  }
  return {
    ...habit,
    dayKey: today,
    sentLightTimes: [],
    strictPingsSent: 0,
    lastStrictPingAt: undefined,
  }
}

export function evaluateHabitTick(habit: DailyHabitState, nowMs: number): HabitTickDecision {
  const { date: today, minutes } = shanghaiDateAndMinutes(nowMs)
  const cur = normalizeForDay(habit, today)
  if (!cur.enabled || cur.lastCheckedInDate === today) {
    return { action: 'none', updatedHabit: cur }
  }

  const strictStartMin = parseClockMinutes(cur.strictStart)
  const cutoffMin = parseClockMinutes(cur.cutoffTime)

  // 1) Light reminder(s) inside [lightTime, min(lightTime + 90m, strictStart))
  for (const t of cur.lightTimes ?? []) {
    if (cur.sentLightTimes!.includes(t)) continue
    const tMin = parseClockMinutes(t)
    if (tMin < 0) continue
    const upper = strictStartMin >= 0 ? Math.min(tMin + LIGHT_WINDOW_MIN, strictStartMin) : (tMin + LIGHT_WINDOW_MIN)
    if (minutes >= tMin && minutes < upper) {
      cur.sentLightTimes!.push(t)
      return { action: 'light', lightTime: t, updatedHabit: cur }
    }
  }

  // 2) Strict evening supervision inside [strictStart, cutoffTime)
  if (strictStartMin >= 0 && cutoffMin > strictStartMin && minutes >= strictStartMin && minutes < cutoffMin) {
    const sent = cur.strictPingsSent ?? 0
    const cap = Math.max(1, Number(cur.maxStrictPings) || 3)
    if (sent < cap) {
      const intervalMs = Math.max(5, Number(cur.followUpIntervalMin) || 45) * 60_000
      const due = sent === 0 || !cur.lastStrictPingAt || (nowMs - cur.lastStrictPingAt) >= intervalMs
      if (due) {
        const nextPing = sent + 1
        cur.strictPingsSent = nextPing
        cur.lastStrictPingAt = nowMs
        return { action: 'strict', pingNumber: nextPing, updatedHabit: cur }
      }
    }
  }

  return { action: 'none', updatedHabit: cur }
}

const CHECKIN_NEGATION_RE = /(?:还没|没来得及|没时间|忘了|忘记|不想|懒得|晚点|待会|等会|一会|明天再|没学|没刷|没做|没打|没完成|没搞定)/
const DONE_VERB_RE = /(?:打卡|已打卡|学完|刷完|做完|搞定|完成|打过|续上|练完)/

/**
 * Detect whether the owner's private message reports completing the given habit today.
 * Accepts explicit mentions (e.g. "多邻国打卡了") or concise replies shortly after a reminder
 * (e.g. "学完了" / "已打卡"), while ignoring negations like "还没打卡".
 */
export function detectHabitCheckIn(habit: DailyHabitState, rawText: string, nowMs: number): boolean {
  const text = String(rawText ?? '').trim()
  if (!text || text.length > 160) return false
  if (CHECKIN_NEGATION_RE.test(text)) return false

  const nameLower = String(habit.name ?? '').trim().toLowerCase()
  const lower = text.toLowerCase()
  const mentionsHabit = Boolean(nameLower && lower.includes(nameLower)) || /duolingo|多邻|绿鸟|小绿鸟/.test(lower)
  const hasDoneVerb = DONE_VERB_RE.test(text)

  if (mentionsHabit && hasDoneVerb) return true
  if (mentionsHabit && /(?:^|\s)(?:ok|done|好了|过了|交作业)(?:[啦呀啊了!！~\s]|$)/i.test(text)) return true

  // Allow short standalone confirmations right after we actually sent a reminder today.
  const { date: today } = shanghaiDateAndMinutes(nowMs)
  const remindedToday = habit.dayKey === today && ((habit.sentLightTimes?.length ?? 0) > 0 || (habit.strictPingsSent ?? 0) > 0)
  if (remindedToday && text.length <= 16 && /^(?:已?打卡|学完|刷完|做完|搞定|完成|练完)[了啦呀啊哦哈~！!。]*$/.test(text)) {
    return true
  }
  return false
}

export function recordHabitCheckIn(habit: DailyHabitState, nowMs: number): HabitCheckInResult {
  const { date: today } = shanghaiDateAndMinutes(nowMs)
  const cur = normalizeForDay(habit, today)
  if (cur.lastCheckedInDate === today) {
    return {
      alreadyDone: true,
      streak: cur.streak,
      totalCheckIns: cur.totalCheckIns,
      updatedHabit: cur,
    }
  }
  const yesterday = yesterdayOf(today)
  const nextStreak = cur.lastCheckedInDate === yesterday ? (cur.streak || 0) + 1 : 1
  const nextTotal = (cur.totalCheckIns || 0) + 1
  cur.lastCheckedInDate = today
  cur.streak = nextStreak
  cur.totalCheckIns = nextTotal
  return {
    alreadyDone: false,
    streak: nextStreak,
    totalCheckIns: nextTotal,
    updatedHabit: cur,
  }
}

export function formatHabitReminderMessage(habit: DailyHabitState, action: 'light' | 'strict', pingNumber = 1): string {
  const name = habit.name || '学习任务'
  const streakNote = habit.streak > 0 ? `（当前连续 ${habit.streak} 天，别断呀）` : ''
  if (action === 'light') {
    return `中午好主人~ 顺便轻提醒一下今天的《${name}》还没打卡哦${streakNote}，摸鱼空隙刷 3 分钟也很轻松！做完跟我说一声「${name}打卡」我就帮你记下来~`
  }
  if (pingNumber === 1) {
    return `主人！21:30 啦，今天的《${name}》还没打卡呢${streakNote}。快点开绿鸟做一节课，做完直接回我「打卡」或「学完了」，不然我 45 分钟后还要来揪你耳朵哦！`
  }
  if (pingNumber === 2) {
    return `第 ${pingNumber} 次盯梢！主人，今天的《${name}》还在等你呀${streakNote}，马上就快到休息点了，花 3 分钟刷一关保住连胜，做完回我「打卡」我就闭嘴夸你~`
  }
  return `最后一次督促啦！今天的《${name}》再不做就要断签咯${streakNote}，快打开刷一节，完事回我「打卡」~`
}

export function formatHabitCheckInReply(habit: DailyHabitState, result: HabitCheckInResult): string {
  const name = habit.name || '学习任务'
  if (result.alreadyDone) {
    return `今天的《${name}》已经记过打卡啦（当前连续 ${result.streak} 天，累计 ${result.totalCheckIns} 天），今天不用再被我催咯~`
  }
  if (result.streak === 1) {
    return `✅ 《${name}》今日已打卡！连续第 1 天（累计 ${result.totalCheckIns} 天），开头最棒啦，今天放你一马~`
  }
  return `✅ 《${name}》今日已打卡！连续第 ${result.streak} 天（累计 ${result.totalCheckIns} 天）🎉 今天也很自律嘛，晚上不再催你啦！`
}
