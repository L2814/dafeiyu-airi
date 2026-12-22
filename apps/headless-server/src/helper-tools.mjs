// Helper tools: local time, daily briefing, weather, and quick notes.
//
// Self-contained on purpose: only Node built-ins (`node:fs`, global fetch), no new
// dependencies. Paths mirror `config.mjs#resolveDataDir` / `loadHeadlessConfig` so notes,
// profile and schedules land exactly where the running headless brain already looks:
//   dataDir      = AIRI_DATA_DIR || AIRI_HEADLESS_DATA_DIR || %APPDATA%\@proj-airi\headless-server
//   workspaceDir = AIRI_WORKSPACE_DIR || <dataDir>\workspace
// When the caller already has a `cfg` (builtin-mcp), it is used verbatim instead.
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const HELPER_TIMEZONE = 'Asia/Shanghai'

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

// WMO weather interpretation codes used by Open-Meteo.
const WEATHER_CODES_ZH = {
  0: '晴',
  1: '大致晴朗',
  2: '多云',
  3: '阴',
  45: '有雾',
  48: '雾凇',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  56: '冻毛毛雨',
  57: '强冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '阵雨',
  81: '较强阵雨',
  82: '强阵雨',
  85: '小阵雪',
  86: '强阵雪',
  95: '雷阵雨',
  96: '雷阵雨伴小冰雹',
  99: '雷阵雨伴大冰雹',
}

const NOTE_LIMIT_DEFAULT = 20
const NOTE_LIMIT_MAX = 100

export const DEFAULT_WEATHER_CITY = '上海'

function weatherText(code) {
  return WEATHER_CODES_ZH[code] ?? `未知天气码 ${code}`
}

/**
 * Resolve the writable data/workspace paths without touching `config.mjs` side effects
 * (that module `mkdir`s a whole tree on load).
 */
export function resolveHelperPaths(env = process.env, cfg) {
  if (cfg && cfg.dataDir && cfg.workspaceDir) {
    return {
      dataDir: resolve(cfg.dataDir),
      workspaceDir: resolve(cfg.workspaceDir),
      schedulesFile: cfg.schedulesFile ? resolve(cfg.schedulesFile) : join(resolve(cfg.dataDir), 'schedules', 'schedules.json'),
      profileFile: join(resolve(cfg.workspaceDir), 'profile.json'),
      notesFile: join(resolve(cfg.workspaceDir), 'notes.jsonl'),
    }
  }

  const explicit = String(env.AIRI_DATA_DIR || env.AIRI_HEADLESS_DATA_DIR || env.AIRI_HEADLESS_DATA || '').trim()
  let dataDir
  if (explicit) {
    dataDir = resolve(explicit)
  }
  else if (process.platform === 'win32') {
    const appData = env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    dataDir = join(appData, '@proj-airi', 'headless-server')
  }
  else {
    const xdg = String(env.XDG_DATA_HOME || '').trim()
    dataDir = xdg ? join(resolve(xdg), 'airi-headless') : join(homedir(), '.airi-headless')
  }

  const workspaceDir = resolve(env.AIRI_WORKSPACE_DIR || join(dataDir, 'workspace'))
  return {
    dataDir,
    workspaceDir,
    schedulesFile: resolve(env.AIRI_SCHEDULES_PATH || join(dataDir, 'schedules', 'schedules.json')),
    profileFile: join(workspaceDir, 'profile.json'),
    notesFile: join(workspaceDir, 'notes.jsonl'),
  }
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

/** Wall-clock parts of `date` in `timeZone`, plus the numeric UTC offset in minutes. */
export function zonedParts(date, timeZone = HELPER_TIMEZONE) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = {}
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value
  }
  const year = Number(parts.year)
  const month = Number(parts.month)
  const day = Number(parts.day)
  const hour = Number(parts.hour)
  const minute = Number(parts.minute)
  const second = Number(parts.second)

  // Offset = wall time read as UTC minus the real instant.
  const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second)
  const baseMs = Math.floor(date.getTime() / 1000) * 1000
  const offsetMinutes = Math.round((asUtcMs - baseMs) / 60_000)

  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(date)
  const weekdayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday)

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekdayIndex: weekdayIndex >= 0 ? weekdayIndex : date.getUTCDay(),
    weekdayZh: WEEKDAYS_ZH[weekdayIndex >= 0 ? weekdayIndex : date.getUTCDay()],
    offsetMinutes,
  }
}

function offsetSuffix(offsetMinutes) {
  const sign = offsetMinutes < 0 ? '-' : '+'
  const abs = Math.abs(offsetMinutes)
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

function dayPeriod(hour) {
  if (hour < 5) return '凌晨'
  if (hour < 9) return '早上'
  if (hour < 12) return '上午'
  if (hour < 13) return '中午'
  if (hour < 17) return '下午'
  return '晚上'
}

/** ISO week number (weeks start Monday, week 1 contains Jan 4). */
export function isoWeekNumber(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day))
  const dayNum = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

export function describeNow(date = new Date()) {
  const p = zonedParts(date)
  const dateText = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
  const clockText = `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`
  return {
    iso: `${dateText}T${clockText}${offsetSuffix(p.offsetMinutes)}`,
    date: dateText,
    time: clockText,
    timestamp: `${dateText} ${clockText}`,
    weekday: p.weekdayZh,
    weekdayIndex: p.weekdayIndex,
    timezone: HELPER_TIMEZONE,
    utcOffset: offsetSuffix(p.offsetMinutes),
    hour: p.hour,
    minute: p.minute,
    sentence: `现在是 ${p.month} 月 ${p.day} 日${p.weekdayZh}${dayPeriod(p.hour)} ${pad2(p.hour)}:${pad2(p.minute)}`,
  }
}

function readJsonFile(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function readProfileCity(paths) {
  try {
    if (!existsSync(paths.profileFile)) return ''
    const profile = readJsonFile(paths.profileFile)
    return typeof profile?.city === 'string' ? profile.city.trim() : ''
  }
  catch {
    return ''
  }
}

function readReminders(paths) {
  try {
    if (!existsSync(paths.schedulesFile)) {
      return { reminders: [], note: '暂无定时提醒（schedules.json 尚未创建）' }
    }
    const list = readJsonFile(paths.schedulesFile)
    if (!Array.isArray(list)) {
      return { reminders: [], note: '提醒列表读取失败：schedules.json 不是数组' }
    }
    const nowMs = Date.now()
    const reminders = list.map(item => ({
      id: String(item?.id || ''),
      title: String(item?.title || ''),
      prompt: String(item?.prompt || ''),
      cron: String(item?.cron || ''),
      runAt: String(item?.runAt || ''),
      target: String(item?.target || ''),
      enabled: item?.enabled !== false,
      lastRunAt: String(item?.lastRunAt || ''),
      pending: item?.enabled !== false && Boolean(item?.runAt) && !Number.isNaN(Date.parse(item.runAt)) && Date.parse(item.runAt) > nowMs,
    }))
    reminders.sort((a, b) => {
      const ta = Date.parse(a.runAt)
      const tb = Date.parse(b.runAt)
      if (Number.isNaN(ta) && Number.isNaN(tb)) return 0
      if (Number.isNaN(ta)) return 1
      if (Number.isNaN(tb)) return -1
      return ta - tb
    })
    return { reminders, note: reminders.length ? '' : '暂无定时提醒' }
  }
  catch (err) {
    return { reminders: [], note: `提醒列表读取失败：${err instanceof Error ? err.message : String(err)}`, failed: true }
  }
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

async function fetchJson(url, fetchImpl) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText || ''}`.trim())
  return await res.json()
}

function resolveRuntime(runtime = {}) {
  return {
    cfg: runtime.cfg,
    fetchImpl: runtime.fetchImpl || globalThis.fetch,
    now: runtime.now instanceof Date ? runtime.now : (typeof runtime.now === 'string' ? new Date(runtime.now) : new Date()),
    env: runtime.env || process.env,
  }
}

function okHelperNow(runtime) {
  return { ok: true, ...describeNow(runtime.now) }
}

function okHelperDaily(paths, runtime) {
  const now = describeNow(runtime.now)
  const p = zonedParts(runtime.now)
  const dayOfYear = Math.floor((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(p.year, 0, 1)) / 86_400_000) + 1
  const { reminders, note, failed } = readReminders(paths)
  const pending = reminders.filter(r => r.pending)
  const summary = `${now.date} ${now.weekday}，${now.time}；今年第 ${isoWeekNumber(p.year, p.month, p.day)} 周；待提醒 ${pending.length} 条`
  const out = {
    ok: !failed,
    date: now.date,
    weekday: now.weekday,
    time: now.time,
    timestamp: now.timestamp,
    timezone: now.timezone,
    isoWeek: isoWeekNumber(p.year, p.month, p.day),
    dayOfYear,
    reminders,
    pendingCount: pending.length,
    schedulesFile: paths.schedulesFile,
    summary,
  }
  if (note) out.remindersNote = note
  if (failed) out.error = note
  return out
}

async function okHelperWeather(args, paths, runtime) {
  const city = String(args.city || '').trim() || readProfileCity(paths) || DEFAULT_WEATHER_CITY
  const days = clampInt(args.days, 1, 7, 1)
  const queriedAt = describeNow(runtime.now)
  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`
    const geo = await fetchJson(geoUrl, runtime.fetchImpl)
    const place = Array.isArray(geo?.results) ? geo.results[0] : null
    if (!place) {
      return { ok: false, city, error: `找不到城市「${city}」（Open-Meteo geocoding 无结果）`, queriedAt: queriedAt.timestamp }
    }

    const params = new URLSearchParams({
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      current: 'temperature_2m,apparent_temperature,weather_code,relative_humidity_2m',
      daily: 'weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      timezone: 'auto',
      forecast_days: String(days),
    })
    const forecast = await fetchJson(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, runtime.fetchImpl)

    const cur = forecast?.current || {}
    const daily = forecast?.daily || {}
    const dates = Array.isArray(daily.time) ? daily.time : []
    const forecastDays = dates.map((date, i) => ({
      date,
      weather: weatherText(daily.weathercode?.[i]),
      weatherCode: daily.weathercode?.[i] ?? null,
      temperatureMax: daily.temperature_2m_max?.[i] ?? null,
      temperatureMin: daily.temperature_2m_min?.[i] ?? null,
      precipitationProbabilityMax: daily.precipitation_probability_max?.[i] ?? null,
    }))

    const name = String(place.name || city)
    const region = [place.admin1, place.country].filter(Boolean).join(' · ')
    const head = cur.temperature_2m == null
      ? `${name}`
      : `${name} ${weatherText(cur.weather_code)}，当前 ${cur.temperature_2m}°C（体感 ${cur.apparent_temperature}°C）`
    const today = forecastDays[0]
    const todayText = today
      ? `；今天 ${today.temperatureMax}°C / ${today.temperatureMin}°C，降水概率 ${today.precipitationProbabilityMax ?? '未知'}%`
      : ''

    return {
      ok: true,
      city: name,
      region,
      latitude: place.latitude,
      longitude: place.longitude,
      timezone: forecast?.timezone || 'auto',
      queriedAt: queriedAt.timestamp,
      days,
      current: {
        temperature: cur.temperature_2m ?? null,
        apparentTemperature: cur.apparent_temperature ?? null,
        humidity: cur.relative_humidity_2m ?? null,
        weather: cur.weather_code == null ? null : weatherText(cur.weather_code),
        weatherCode: cur.weather_code ?? null,
      },
      forecast: forecastDays,
      summary: `${head}${todayText}。`,
      source: {
        geocoding: 'https://geocoding-api.open-meteo.com/v1/search',
        forecast: 'https://api.open-meteo.com/v1/forecast',
        provider: 'Open-Meteo',
      },
    }
  }
  catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    return {
      ok: false,
      city,
      error: timedOut ? '天气查询超时（10s）' : `天气查询失败：${message}`,
      queriedAt: queriedAt.timestamp,
    }
  }
}

function newNoteId() {
  return `note-${Date.now()}-${randomBytes(3).toString('hex')}`
}

function okNoteAdd(args, paths) {
  const text = String(args.text ?? '').trim()
  if (!text) return { ok: false, error: 'text 不能为空' }

  const tags = Array.isArray(args.tags)
    ? args.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 20)
    : []

  const note = { id: newNoteId(), text, tags, createdAt: new Date().toISOString() }
  try {
    mkdirSync(dirname(paths.notesFile), { recursive: true })
    if (existsSync(paths.notesFile) && statSync(paths.notesFile).size >= 5 * 1024 * 1024) {
      const rotated = `${paths.notesFile}.1`
      try { if (existsSync(rotated)) unlinkSync(rotated) } catch {}
      try { renameSync(paths.notesFile, rotated) } catch {}
    }
    appendFileSync(paths.notesFile, `${JSON.stringify(note)}\n`, 'utf8')
  }
  catch (err) {
    return { ok: false, error: `写入笔记失败：${err instanceof Error ? err.message : String(err)}`, file: paths.notesFile }
  }
  return { ok: true, id: note.id, file: paths.notesFile, createdAt: note.createdAt }
}

function okNoteList(args, paths) {
  const limit = clampInt(args.limit, 1, NOTE_LIMIT_MAX, NOTE_LIMIT_DEFAULT)
  const query = String(args.query ?? '').trim().toLowerCase()

  let raw = ''
  try {
    if (existsSync(paths.notesFile)) raw = readFileSync(paths.notesFile, 'utf8')
  }
  catch (err) {
    return { ok: false, error: `读取笔记失败：${err instanceof Error ? err.message : String(err)}`, file: paths.notesFile }
  }

  const all = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed.text === 'string') all.push(parsed)
    }
    catch {
      // Skip a corrupted line instead of failing the whole list.
    }
  }

  const matched = query
    ? all.filter(n => `${n.text} ${(n.tags || []).join(' ')}`.toLowerCase().includes(query))
    : all
  const newestFirst = matched.slice().reverse()

  return {
    ok: true,
    file: paths.notesFile,
    total: all.length,
    matched: matched.length,
    query: query || null,
    limit,
    items: newestFirst.slice(0, limit),
  }
}

export const helperToolDefs = [
  {
    name: 'helper_now',
    description: '查看本机当前时间（Asia/Shanghai）：ISO、YYYY-MM-DD HH:mm:ss、星期几和一句自然语。无参数。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'helper_daily',
    description: '一次报完今日简报：日期、星期、当前时刻、今年第几周，以及待提醒列表（读 schedules.json）。无参数。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'helper_weather',
    description: '查真实天气（Open-Meteo，无需 key）：城市可省略（默认读 workspace/profile.json 的 city，否则上海），days 1-7 天。返回当前温度、最高/最低温、降水概率与中文摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名，如 上海 / 杭州；省略则用 profile.json 或默认上海' },
        days: { type: 'number', description: '预报天数 1-7，默认 1' },
      },
    },
  },
  {
    name: 'helper_note_add',
    description: '记一条快速笔记，追加写入 workspace/notes.jsonl（含 id/tags/createdAt）。text 不能为空。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '笔记正文' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选标签' },
      },
      required: ['text'],
    },
  },
  {
    name: 'helper_note_list',
    description: '按时间倒序翻笔记，可用 query 做大小写不敏感的子串过滤（匹配正文与标签）。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '返回条数，默认 20，上限 100' },
        query: { type: 'string', description: '可选关键词' },
      },
    },
  },
]

/**
 * Dispatch one helper tool call.
 * `runtime` is optional and only used by tests / callers that already hold a config:
 *   { cfg, fetchImpl, now, env }
 */
export async function handleHelperTool(name, args = {}, runtime = {}) {
  const rt = resolveRuntime(runtime)
  const paths = resolveHelperPaths(rt.env, rt.cfg)
  switch (name) {
    case 'helper_now':
      return okHelperNow(rt)
    case 'helper_daily':
      return okHelperDaily(paths, rt)
    case 'helper_weather':
      return await okHelperWeather(args || {}, paths, rt)
    case 'helper_note_add':
      return okNoteAdd(args || {}, paths)
    case 'helper_note_list':
      return okNoteList(args || {}, paths)
    default:
      throw new Error(`Unknown helper tool: ${name}`)
  }
}

export default handleHelperTool
