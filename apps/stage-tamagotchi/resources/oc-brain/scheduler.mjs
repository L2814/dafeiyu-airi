#!/usr/bin/env node
/**
 * scheduler.mjs —— 大肥鱼小姐「自己给自己排定时任务」的调度器（B 方案）
 *
 * 由 oc-brain.mjs 在 brain 启动后 startScheduler() 常驻调用：
 *   - 每 20 秒扫一次 C:\tmp\airi-schedules.json
 *   - 到点投递：
 *       qq.private        默认，文本私聊主人（OneBot send_private_msg）
 *       qq.private.voice  先调 brain /tts 拿 wav → base64 → OneBot record 段私聊
 *       qq.group          文本发群；必须 config allowGroupSchedule=true，
 *                         且复用工作词拦截 looksLikeWorkTalk（命中拒发）
 *       desktop           SSE 广播 {type:'text'}，让桌面窗口念出来
 *   - 安全：qq.private 永远只发给 cfg.ownerId；每人每天最多 20 条自动投递；
 *     所有投递写 qq-exchanges.jsonl（event:'schedule-fire'）。
 *
 * 文件/接口：
 *   C:\tmp\airi-schedules.json          日程数组（brain 的 /schedule 路由读写本文件）
 *   C:\tmp\airi-schedule-state.json     当日投递计数（跨重启保留）
 *   C:\tmp\airi-qq-brain\qq-exchanges.jsonl  投递审计日志
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { looksLikeWorkTalk } from './work-talk.mjs'

const DEFAULT_PORT = 18800
const DEFAULT_TICK_MS = 20000
const MAX_ATTEMPTS = 3
const RETRY_GAP_MS = 15000

export const SCHEDULES_PATH = process.env.AIRI_SCHEDULES_PATH || 'C:\\tmp\\airi-schedules.json'
export const SCHEDULE_STATE_PATH = process.env.AIRI_SCHEDULE_STATE_PATH || 'C:\\tmp\\airi-schedule-state.json'
export const EXCHANGES_PATH = process.env.AIRI_QQ_EXCHANGES_PATH || 'C:\\tmp\\airi-qq-brain\\qq-exchanges.jsonl'
export const PERSONA_CARD_PATH = process.env.AIRI_PERSONA_CARD_PATH || 'C:\\tmp\\airi-merged-card.json'
export const QQ_CONFIG_PATH = process.env.AIRI_QQ_CONFIG_PATH || 'C:\\tmp\\airi-qq-onebot\\config.json'
export const TARGETS = ['qq.private', 'qq.private.voice', 'qq.group', 'desktop']
const DAILY_CAP = Math.max(1, Number(process.env.AIRI_SCHEDULE_DAILY_CAP || 20))

let ctx = {
  port: DEFAULT_PORT,
  tickMs: DEFAULT_TICK_MS,
  broadcast: null,
  readQqConfig: null,
  log: (...args) => console.info('[scheduler]', ...args),
}

const firing = new Set()
const lastAttemptAt = new Map()
let writeQueue = Promise.resolve()

function say(...args) {
  try {
    ctx.log?.(...args)
  }
  catch {}
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// 所有对 airi-schedules.json 的读-改-写都串行化，避免 HTTP 建任务与 tick 回写 lastRun 互相覆盖。
function serialized(work) {
  const run = writeQueue.then(work, work)
  writeQueue = run.then(() => undefined, () => undefined)
  return run
}

function todayKey() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// 当前时间行：现算，不缓存。给「生成台词」的 prompt 用，也和 oc-brain /chat 的注入格式保持一致。
function nowLineShanghai() {
  const fmt = opts => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ...opts }).format(new Date())
  const date = fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')
  const time = fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const weekday = fmt({ weekday: 'short' })
  return `${date} ${time} ${weekday}（Asia/Shanghai，UTC+8）`
}

// ---------------------------------------------------------------------------
// 文件读写
// ---------------------------------------------------------------------------
export function readSchedules() {
  try {
    if (!fs.existsSync(SCHEDULES_PATH))
      return []
    const raw = fs.readFileSync(SCHEDULES_PATH, 'utf8').replace(/^\uFEFF/, '').trim()
    if (!raw)
      return []
    const parsed = JSON.parse(raw)
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.schedules) ? parsed.schedules : [])
    return list.filter(t => t && typeof t === 'object' && t.id)
  }
  catch (err) {
    say('读取日程文件失败：', err?.message || err)
    return []
  }
}

function writeSchedules(list) {
  try {
    fs.mkdirSync(path.dirname(SCHEDULES_PATH), { recursive: true })
    const body = `${JSON.stringify(list, null, 2)}\n`
    const tmp = `${SCHEDULES_PATH}.tmp`
    try {
      fs.writeFileSync(tmp, body, 'utf8')
      fs.renameSync(tmp, SCHEDULES_PATH)
    }
    catch {
      fs.writeFileSync(SCHEDULES_PATH, body, 'utf8')
    }
  }
  catch (err) {
    say('写日程文件失败：', err?.message || err)
  }
}

// ---------------------------------------------------------------------------
// 时间解析：at 支持 ISO 或相对写法；rruleText 目前只支持每日 HH:MM
// ---------------------------------------------------------------------------
const RELATIVE_UNITS = {
  ms: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60000,
  min: 60000,
  mins: 60000,
  minute: 60000,
  minutes: 60000,
  h: 3600000,
  hr: 3600000,
  hrs: 3600000,
  hour: 3600000,
  hours: 3600000,
  d: 200000006,
  day: 200000006,
  days: 200000006,
  毫秒: 1,
  秒: 1000,
  秒钟: 1000,
  分: 60000,
  分钟: 60000,
  小时: 3600000,
  时: 3600000,
  天: 200000006,
}

// ---------------------------------------------------------------------------
// 中文相对日词/钟点：模型可能把「明天早上八点」「后天晚上8点半」原样当 at 传进来。
// 全部按本机本地时区（Asia/Shanghai）计算，返回绝对毫秒；解析不了返回 null。
// ---------------------------------------------------------------------------
const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 中文数字（八 / 十一 / 二十三 / 24）转 number；失败返回 null。 */
function cnNumber(text) {
  const s = String(text ?? '').trim()
  if (/^\d+$/.test(s))
    return Number(s)
  if (!s)
    return null
  let total = 0
  let cur = 0
  for (const ch of s) {
    if (ch === '十') {
      total += (cur || 1) * 10
      cur = 0
    }
    else if (ch in CN_DIGITS) {
      cur = CN_DIGITS[ch]
    }
    else {
      return null
    }
  }
  total += cur
  return total > 0 ? total : null
}

const CN_DAY_WORDS = {
  大后天: 3,
  后天: 2,
  明天: 1,
  明日: 1,
  明早: 1,
  明晚: 1,
  今天: 0,
  今日: 0,
  今早: 0,
  今晚: 0,
}

const CN_MERIDIEM = {
  凌晨: 'am',
  早上: 'am',
  早晨: 'am',
  上午: 'am',
  中午: 'noon',
  下午: 'pm',
  傍晚: 'pm',
  晚上: 'pm',
  晚: 'pm',
}

function parseChineseClock(input, baseMs = Date.now()) {
  const s = String(input ?? '').trim()
  if (!s || !/[\u4E00-\u9FA5]/.test(s))
    return null
  const clock = s.match(/(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*[点:：时]\s*(半|\d{1,2})?/)
  if (!clock)
    return null
  const dayWord = s.match(/大后天|后天|明天|明日|明早|明晚|今天|今日|今早|今晚/)
  const meridiemWord = s.match(/凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|晚/)
  let hour = cnNumber(clock[1])
  let minute = clock[2] === '半' ? 30 : (clock[2] ? cnNumber(clock[2]) : 0)
  if (hour === null || minute === null || hour > 24 || minute > 59)
    return null
  const meridiem = meridiemWord ? CN_MERIDIEM[meridiemWord[0]] : ''
  if (hour === 24)
    hour = 0
  if (meridiem === 'am' && hour === 12)
    hour = 0
  else if (meridiem === 'pm' && hour < 12)
    hour += 12
  else if (meridiem === 'pm' && hour === 12 && /晚/.test(meridiemWord ? meridiemWord[0] : ''))
    hour = 0
  const dayOffset = dayWord ? (CN_DAY_WORDS[dayWord[0]] ?? 0) : 0
  const base = new Date(baseMs)
  const target = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, minute, 0, 0)
  // 没写「今天/明天」这类日词、且钟点已过 → 认为指下一次（和提醒工具的直觉一致）。
  if (!dayWord && target.getTime() <= baseMs)
    target.setDate(target.getDate() + 1)
  return target.getTime()
}

/**
 * 把 at 参数解析成绝对毫秒时间戳。
 * 支持：
 *   - ISO 字符串 / Date.parse 能识别的字符串（含带时区的 2026-11-22T18:30:00+08:00）
 *   - 相对现在："2分钟后" / "in 30 minutes" / "1h" / "10 分钟之后"
 *   - 数字：> 1e12 当毫秒时间戳，1e9~1e12 当秒级时间戳
 * @returns {number|null}
 */
export function parseAtInput(input, baseMs = Date.now()) {
  if (input === null || input === undefined || input === '')
    return null
  if (typeof input === 'number' && Number.isFinite(input)) {
    if (input > 1e12)
      return Math.round(input)
    if (input >= 1e9)
      return Math.round(input * 1000)
    return null
  }
  const s = String(input).trim()
  if (!s)
    return null
  if (/^\d{13}$/.test(s))
    return Number(s)
  if (/^\d{10}$/.test(s))
    return Number(s) * 1000
  const rel = s.match(/^(?:in\s+|after\s+|过\s*)?(\d+(?:\.\d+)?)\s*(毫秒|秒钟|秒|分钟|分|小时|时|天|ms|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|s|m|h|d)\s*(?:后|之后|以后|later|from\s+now)?$/i)
  if (rel) {
    const n = Number(rel[1])
    const unit = RELATIVE_UNITS[String(rel[2]).toLowerCase()]
    if (Number.isFinite(n) && unit)
      return baseMs + Math.round(n * unit)
  }
  const cnClock = parseChineseClock(s, baseMs)
  if (cnClock !== null)
    return cnClock
  let parsed = Date.parse(s)
  if (Number.isFinite(parsed))
    return parsed
  parsed = Date.parse(s.replace(' ', 'T'))
  if (Number.isFinite(parsed))
    return parsed
  return null
}

/**
 * 解析每日重复时间。支持 "08:00" / "每日 8:00" / "每天 8 点" / "20:30" / "0800"。
 * @returns {{hour:number, minute:number}|null}
 */
export function parseDailyRRule(text) {
  const s = String(text ?? '').trim()
  if (!s)
    return null
  let m = s.match(/(\d{1,2})\s*[:：]\s*(\d{2})/)
  if (m) {
    const hour = Number(m[1])
    const minute = Number(m[2])
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59)
      return { hour, minute }
  }
  m = s.match(/(\d{1,2})\s*点\s*(?:半|(\d{1,2})\s*分?)?/)
  if (m) {
    const hour = Number(m[1])
    const minute = m[2] !== undefined ? Number(m[2]) : (s.includes('半') ? 30 : 0)
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59)
      return { hour, minute }
  }
  m = s.match(/^(\d{3,4})$/)
  if (m) {
    const digits = m[1].padStart(4, '0')
    const hour = Number(digits.slice(0, 2))
    const minute = Number(digits.slice(2))
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59)
      return { hour, minute }
  }
  return null
}

// ---------------------------------------------------------------------------
// 创建 / 列表 / 删除
// ---------------------------------------------------------------------------
function clip(value, max) {
  const s = String(value ?? '').trim()
  return s.length > max ? s.slice(0, max) : s
}

export function normalizeScheduleInput(input = {}, createdBy = 'http') {
  const target = String(input.target || 'qq.private').trim()
  if (!TARGETS.includes(target))
    throw new Error(`target 必须是 ${TARGETS.join(' / ')}`)
  const text = clip(input.text, 500)
  const prompt = clip(input.prompt, 800)
  if (!text && !prompt)
    throw new Error('text 与 prompt 至少给一个（prompt = 到点先用人设卡 + /chat 现生成一句）')

  const voice = target === 'qq.private.voice' ? true : Boolean(input.voice)

  let groupId = null
  if (input.groupId !== undefined && input.groupId !== null && input.groupId !== '') {
    groupId = Number(input.groupId)
    if (!Number.isFinite(groupId) || groupId <= 0)
      throw new Error('groupId 必须是数字群号')
  }

  let at = null
  let rruleText = null
  if (input.rruleText) {
    const hm = parseDailyRRule(input.rruleText)
    if (!hm)
      throw new Error('rruleText 目前只支持「每天 HH:MM」，例如 "08:00" / "每日 8:00"')
    rruleText = clip(input.rruleText, 60)
  }
  else if (input.at !== undefined && input.at !== null && input.at !== '') {
    const ms = parseAtInput(input.at, Date.now())
    if (!ms)
      throw new Error('at 需要 ISO 时间（2026-11-22T18:30:00+08:00）或相对写法（"2分钟后" / "in 30 minutes"）')
    if (ms <= Date.now() - 1000)
      throw new Error('at 已经过期，请给一个将来时间')
    at = new Date(ms).toISOString()
  }
  else {
    throw new Error('at 或 rruleText 必须给一个')
  }

  return {
    id: `sch_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    createdBy: clip(createdBy || 'http', 80),
    enabled: input.enabled === false ? false : true,
    target,
    voice,
    ...(text ? { text } : {}),
    ...(prompt ? { prompt } : {}),
    ...(at ? { at } : {}),
    ...(rruleText ? { rruleText } : {}),
    ...(groupId ? { groupId } : {}),
    lastRun: null,
    lastMessageId: null,
    attempts: 0,
  }
}

export async function createSchedule(input, createdBy = 'http') {
  const rec = normalizeScheduleInput(input, createdBy)
  return serialized(() => {
    const list = readSchedules()
    list.push(rec)
    writeSchedules(list)
    return rec
  })
}

export async function deleteSchedule(id) {
  const targetId = String(id || '').trim()
  if (!targetId)
    return false
  return serialized(() => {
    const list = readSchedules()
    const next = list.filter(t => String(t.id) !== targetId)
    if (next.length === list.length)
      return false
    writeSchedules(next)
    return true
  })
}

function nextOccurrenceISO(task, now = Date.now()) {
  if (task.rruleText) {
    const hm = parseDailyRRule(task.rruleText)
    if (!hm)
      return null
    const occ = new Date(now)
    occ.setHours(hm.hour, hm.minute, 0, 0)
    if (occ.getTime() <= now)
      occ.setDate(occ.getDate() + 1)
    return occ.toISOString()
  }
  if (task.at) {
    const ms = parseAtInput(task.at, now)
    if (ms && !task.lastRun)
      return new Date(ms).toISOString()
  }
  return null
}

export function listSchedules() {
  return readSchedules().map(task => ({ ...task, nextAt: nextOccurrenceISO(task) }))
}

// ---------------------------------------------------------------------------
// 当日投递计数（每人每天最多 20 条自动投递）
// ---------------------------------------------------------------------------
function readState() {
  try {
    const raw = fs.readFileSync(SCHEDULE_STATE_PATH, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw)
    if (parsed && parsed.date === todayKey() && parsed.counts && typeof parsed.counts === 'object')
      return parsed
  }
  catch {}
  return { date: todayKey(), counts: {} }
}

function saveState(state) {
  try {
    fs.mkdirSync(path.dirname(SCHEDULE_STATE_PATH), { recursive: true })
    fs.writeFileSync(SCHEDULE_STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  }
  catch (err) {
    say('写投递计数失败：', err?.message || err)
  }
}

function resolveCfg() {
  try {
    if (typeof ctx.readQqConfig === 'function')
      return ctx.readQqConfig() || {}
    const parsed = JSON.parse(fs.readFileSync(QQ_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''))
    return parsed && typeof parsed === 'object' ? parsed : {}
  }
  catch {
    return {}
  }
}

function recipientKey(task, cfg) {
  if (task.target === 'desktop')
    return 'desktop:self'
  if (task.target === 'qq.group') {
    const gid = Number(task.groupId || cfg.scheduleGroupId || (Array.isArray(cfg.whitelistGroups) ? cfg.whitelistGroups[0] : 0))
    return `group:${gid || 0}`
  }
  return `private:${Number(cfg.ownerId || 100000004)}`
}

// ---------------------------------------------------------------------------
// 人设卡 + /chat 生成一句话
// ---------------------------------------------------------------------------
function readPersonaCard(maxLen = 2600) {
  try {
    const raw = fs.readFileSync(PERSONA_CARD_PATH, 'utf8').replace(/^\uFEFF/, '')
    let card = ''
    try {
      const parsed = JSON.parse(raw)
      card = String(parsed?.description || parsed?.persona || parsed?.system || parsed?.prompt || '').trim()
    }
    catch {
      card = raw.trim()
    }
    return card.slice(0, maxLen)
  }
  catch {
    return ''
  }
}

function brainBase() {
  return `http://127.0.0.1:${Number(ctx.port) || DEFAULT_PORT}`
}

async function brainJson(pathname, options) {
  const r = await fetch(`${brainBase()}${pathname}`, options)
  const data = await r.json().catch(() => null)
  if (!r.ok)
    throw new Error(`brain ${pathname} HTTP ${r.status} ${JSON.stringify(data || {}).slice(0, 160)}`)
  return data
}

function cleanGenerated(raw) {
  let text = String(raw ?? '').trim()
  if (!text)
    return ''
  text = text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || text
  text = text.replace(/^[*•\-–—\d.、)）]+\s*/, '')
  text = text.replace(/^["'“”「」『』]+/, '').replace(/["'“”「」『』]+$/, '')
  text = text.replace(/^[（(][^）)]{0,24}[)）]\s*/, '')
  text = text.replace(/\s+/g, ' ').trim()
  return text.slice(0, 120)
}

async function generateLine(promptText) {
  if (!promptText)
    return ''
  const persona = readPersonaCard()
  const ask = [
    '【定时播报台本生成】你是「大肥鱼小姐」。下面这件事到了约定时间，需要你主动对主人说一句。',
    `【当前时间】${nowLineShanghai()}`,
    persona ? `[人设卡节选]\n${persona}\n[/人设卡节选]` : '',
    `[要播报的事]\n${String(promptText).slice(0, 600)}\n[/要播报的事]`,
    '要求：用你平时跟主人聊天的口吻说一句自然的话，不超过 60 个字；只输出这句话本身，不要解释、不要加引号、不要写动作或表情旁白。',
  ].filter(Boolean).join('\n')

  let before = 0
  try {
    const st = await brainJson('/state')
    before = Array.isArray(st?.messages) ? st.messages.length : 0
  }
  catch {}

  const data = await brainJson('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // bug4：调度器生成台词的 /chat 属于自动化任务，标 work，避免写进 QQ 私聊历史。
    body: JSON.stringify({ text: ask, kind: 'work', source: 'scheduler' }),
    signal: AbortSignal.timeout(150000),
  })
  const sid = data?.sessionID ? String(data.sessionID) : ''

  const deadline = Date.now() + 100000
  while (Date.now() < deadline) {
    await sleep(1200)
    let state = null
    try {
      state = await brainJson(`/state${sid ? `?sessionID=${encodeURIComponent(sid)}` : ''}`)
    }
    catch {
      continue
    }
    const messages = Array.isArray(state?.messages) ? state.messages : []
    if (!messages.length)
      continue
    let slice = messages
    if (messages.length > before) {
      slice = messages.slice(before)
    }
    else {
      const userAt = messages.map(m => m.role).lastIndexOf('user')
      slice = userAt >= 0 ? messages.slice(userAt) : []
    }
    const afterUser = slice.map(m => m.role).lastIndexOf('user') >= 0
      ? slice.slice(slice.map(m => m.role).lastIndexOf('user') + 1)
      : slice
    const last = [...afterUser].reverse().find(m => m.role === 'assistant' && String(m.text || '').trim())
    if (last) {
      const line = cleanGenerated(last.text)
      if (line)
        return line
    }
  }
  throw new Error('生成定时播报超时（100s 内没拿到助手回复）')
}

// ---------------------------------------------------------------------------
// OneBot 投递
// ---------------------------------------------------------------------------
async function oneBotRequest(cfg, endpoint, payload, timeoutMs = 15000) {
  const baseHttp = String(cfg.httpUrl || 'http://127.0.0.1:3000').replace(/\/$/, '')
  const headers = { 'content-type': 'application/json' }
  if (cfg.token)
    headers.authorization = `Bearer ${cfg.token}`
  const r = await fetch(`${baseHttp}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await r.json().catch(() => ({}))
  const ok = r.ok && (data.status === 'ok' || data.retcode === 0 || typeof data.data?.message_id !== 'undefined')
  if (!ok) {
    const detail = data?.message || data?.wording || JSON.stringify(data || {}).slice(0, 160) || `HTTP ${r.status}`
    throw new Error(`OneBot ${endpoint} 失败：${detail}`)
  }
  return data?.data?.message_id ?? null
}

async function synthesizeVoice(text) {
  const r = await fetch(`${brainBase()}/tts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: String(text).slice(0, 300) }),
    signal: AbortSignal.timeout(60000),
  })
  if (!r.ok)
    throw new Error(`brain /tts 失败 HTTP ${r.status}`)
  const buf = Buffer.from(await r.arrayBuffer())
  if (!buf.length)
    throw new Error('TTS 返回空音频')
  return buf.toString('base64')
}

async function sendOneBot(cfg, kind, id, text, voice) {
  const isGroup = kind === 'group'
  if (voice) {
    const b64 = await synthesizeVoice(text)
    const record = { type: 'record', data: { file: `base64://${b64}` } }
    const payload = isGroup ? { group_id: id, message: [record] } : { user_id: id, message: [record] }
    return oneBotRequest(cfg, isGroup ? '/send_group_msg' : '/send_private_msg', payload, 60000)
  }
  const payload = isGroup ? { group_id: id, message: text } : { user_id: id, message: text }
  return oneBotRequest(cfg, isGroup ? '/send_group_msg' : '/send_private_msg', payload, 15000)
}

// ---------------------------------------------------------------------------
// 审计日志
// ---------------------------------------------------------------------------
function logFire(fields) {
  const line = { ts: Date.now(), kind: 'native-qq', event: 'schedule-fire', ...fields }
  try {
    fs.mkdirSync(path.dirname(EXCHANGES_PATH), { recursive: true })
    fs.appendFileSync(EXCHANGES_PATH, `${JSON.stringify(line)}\n`, 'utf8')
  }
  catch {}
  say('schedule-fire', JSON.stringify({ scheduleId: fields.scheduleId, target: fields.target, ok: fields.ok, messageId: fields.messageId, error: fields.error, text: fields.text }))
}

// ---------------------------------------------------------------------------
// 到点判定与执行
// ---------------------------------------------------------------------------
function dueOccurrence(task, now = Date.now()) {
  if (task.rruleText) {
    const hm = parseDailyRRule(task.rruleText)
    if (!hm)
      return null
    const occ = new Date(now)
    occ.setHours(hm.hour, hm.minute, 0, 0)
    if (now < occ.getTime())
      return null
    const lastRunMs = task.lastRun ? Date.parse(task.lastRun) : 0
    if (lastRunMs >= occ.getTime())
      return null
    return { at: occ.getTime(), kind: 'daily' }
  }
  if (task.at) {
    const ms = parseAtInput(task.at, task.createdAt ? Date.parse(task.createdAt) : now)
    if (!ms || now < ms)
      return null
    if (task.lastRun)
      return null
    return { at: ms, kind: 'once' }
  }
  return null
}

async function markTask(id, patch) {
  return serialized(() => {
    const list = readSchedules()
    const hit = list.find(t => String(t.id) === String(id))
    if (!hit)
      return null
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined)
        hit[key] = value
    }
    writeSchedules(list)
    return hit
  })
}

async function fireTask(task, due) {
  if (firing.has(task.id))
    return
  firing.add(task.id)
  const cfg = resolveCfg()
  const key = recipientKey(task, cfg)
  const baseLog = {
    scheduleId: task.id,
    target: task.target,
    dueAt: new Date(due.at).toISOString(),
    createdBy: task.createdBy || '',
  }
  try {
    const state = readState()
    if ((Number(state.counts[key]) || 0) >= DAILY_CAP)
      throw new Error(`daily-cap：${key} 今天已自动投递 ${DAILY_CAP} 条，今天的这条不发了`)

    const text = String(task.text || '').trim() || await generateLine(task.prompt)
    if (!text)
      throw new Error('投递内容为空')

    let messageId = null
    if (task.target === 'desktop') {
      if (typeof ctx.broadcast !== 'function')
        throw new Error('desktop 目标需要 brain 的 SSE broadcast（当前未注入）')
      ctx.broadcast(null, { type: 'text', text, source: 'schedule', scheduleId: task.id })
      logFire({ ...baseLog, ok: true, action: 'sse-broadcast', text })
    }
    else if (task.target === 'qq.group') {
      if (cfg.allowGroupSchedule !== true)
        throw new Error('qq.group 被禁用：C:\\tmp\\airi-qq-onebot\\config.json 里需要 "allowGroupSchedule": true')
      if (looksLikeWorkTalk(text))
        throw new Error('工作词拦截：命中 looksLikeWorkTalk，拒绝发到群')
      const gid = Number(task.groupId || cfg.scheduleGroupId || (Array.isArray(cfg.whitelistGroups) ? cfg.whitelistGroups[0] : 0))
      if (!gid)
        throw new Error('没有可用的群号（任务没给 groupId，config 也没有 whitelistGroups）')
      messageId = await sendOneBot(cfg, 'group', gid, text, Boolean(task.voice))
      logFire({ ...baseLog, ok: true, action: 'send_group_msg', groupId: gid, messageId, text })
    }
    else {
      const ownerId = Number(cfg.ownerId || 100000004)
      const useVoice = task.target === 'qq.private.voice' || Boolean(task.voice)
      messageId = await sendOneBot(cfg, 'private', ownerId, text, useVoice)
      logFire({
        ...baseLog,
        ok: true,
        action: useVoice ? 'send_private_msg[record]' : 'send_private_msg',
        userId: ownerId,
        voice: useVoice,
        messageId,
        text,
      })
    }

    const nextState = readState()
    nextState.date = todayKey()
    nextState.counts[key] = (Number(nextState.counts[key]) || 0) + 1
    saveState(nextState)

    const patch = {
      lastRun: new Date().toISOString(),
      lastMessageId: messageId,
      lastError: null,
    }
    if (due.kind === 'once')
      patch.completedAt = new Date().toISOString()
    await markTask(task.id, patch)
  }
  catch (err) {
    const error = String(err?.message || err).slice(0, 300)
    say('schedule 投递失败', task.id, error)
    logFire({ ...baseLog, ok: false, error, text: String(task.text || task.prompt || '').slice(0, 120) })
    const attempts = (Number(task.attempts) || 0) + 1
    await markTask(task.id, {
      attempts,
      lastError: error,
      enabled: attempts >= MAX_ATTEMPTS ? false : task.enabled,
    })
  }
  finally {
    firing.delete(task.id)
  }
}

async function tick() {
  const now = Date.now()
  const list = readSchedules()
  for (const task of list) {
    if (!task || !task.enabled)
      continue
    if (firing.has(task.id))
      continue
    const due = dueOccurrence(task, now)
    if (!due)
      continue
    const lastAttempt = lastAttemptAt.get(task.id) || 0
    if (now - lastAttempt < RETRY_GAP_MS)
      continue
    lastAttemptAt.set(task.id, now)
    void fireTask(task, due)
  }
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
export function startScheduler(context = {}) {
  ctx = { ...ctx, ...context }
  if (!Number(ctx.port))
    ctx.port = DEFAULT_PORT
  ctx.tickMs = Math.max(2000, Number(ctx.tickMs) || DEFAULT_TICK_MS)
  say(`调度器已启动：tick=${ctx.tickMs}ms 文件=${SCHEDULES_PATH} 时区=${Intl.DateTimeFormat().resolvedOptions().timeZone}`)
  const timer = setInterval(() => {
    tick().catch(err => say('tick 异常：', err?.stack || err))
  }, ctx.tickMs)
  const warm = setTimeout(() => {
    tick().catch(err => say('warm tick 异常：', err?.stack || err))
  }, 2500)
  timer.unref?.()
  warm.unref?.()
  return {
    stop() {
      clearInterval(timer)
      clearTimeout(warm)
    },
    tick,
    context: () => ctx,
  }
}

export default {
  startScheduler,
  createSchedule,
  listSchedules,
  deleteSchedule,
  readSchedules,
  parseAtInput,
  parseDailyRRule,
  normalizeScheduleInput,
  SCHEDULES_PATH,
  SCHEDULE_STATE_PATH,
  EXCHANGES_PATH,
  TARGETS,
}
