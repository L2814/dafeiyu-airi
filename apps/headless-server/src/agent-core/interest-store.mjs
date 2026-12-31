/**
 * Cross-day persistent Interest & Journal store for autonomous mind (Week 5-6 / Area A).
 *
 * Distinct from short 80-char / 24h `ProactiveEvent` reminders:
 *   - Supports multi-day curiosity/interest threads (`active` / `paused` / `forgotten` / `ended`)
 *   - Tracks `reason`, `lastProgress`, `nextTriggerCondition`, `sourceActor`, and `pausedUntil`
 *   - Respects user refusals (pausing/ending without nagging) and atomic disk persistence.
 *
 * Pure helpers + atomic file I/O, zero external dependencies.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULT_INTERESTS_PATH = 'C:\\tmp\\airi-qq-context\\qq-interests.json'
export const INTEREST_STATUSES = Object.freeze(['active', 'paused', 'forgotten', 'ended'])
const STATUS_SET = new Set(INTEREST_STATUSES)
export const MAX_INTEREST_TEXT = 120

function cleanText(val, max = MAX_INTEREST_TEXT) {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function makeInterestId(now, existing) {
  for (let i = 0; i < 64; i++) {
    const id = `int_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    if (!existing.has(id)) return id
  }
  return `int_${now.toString(36)}_${existing.size}`
}

function normalizeInterest(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = cleanText(raw.id, 64)
  const topic = cleanText(raw.topic, 80)
  const status = STATUS_SET.has(raw.status) ? raw.status : 'active'
  if (!id || !topic) return null
  const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Math.round(Number(raw.createdAt)) : Date.now()
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Math.round(Number(raw.updatedAt)) : createdAt
  const item = {
    id,
    topic,
    reason: cleanText(raw.reason, MAX_INTEREST_TEXT),
    lastProgress: cleanText(raw.lastProgress, MAX_INTEREST_TEXT),
    nextTriggerCondition: cleanText(raw.nextTriggerCondition, MAX_INTEREST_TEXT),
    status,
    createdAt,
    updatedAt,
  }
  if (typeof raw.sourceActor === 'string' && raw.sourceActor.trim()) item.sourceActor = cleanText(raw.sourceActor, 64)
  if (typeof raw.sourceConvo === 'string' && raw.sourceConvo.trim()) item.sourceConvo = cleanText(raw.sourceConvo, 64)
  if (Number.isFinite(Number(raw.pausedUntil)) && Number(raw.pausedUntil) > 0) item.pausedUntil = Math.round(Number(raw.pausedUntil))
  if (Number.isFinite(Number(raw.expiresAt)) && Number(raw.expiresAt) > 0) item.expiresAt = Math.round(Number(raw.expiresAt))
  if (Array.isArray(raw.journal)) {
    item.journal = raw.journal
      .filter(j => j && typeof j === 'object' && typeof j.note === 'string' && j.note.trim())
      .slice(-12)
      .map(j => ({
        ts: Number.isFinite(Number(j.ts)) ? Math.round(Number(j.ts)) : updatedAt,
        note: cleanText(j.note, MAX_INTEREST_TEXT),
      }))
  }
  else {
    item.journal = []
  }
  return item
}

export function loadInterests(filePath = DEFAULT_INTERESTS_PATH) {
  try {
    if (!existsSync(filePath)) return []
    const parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.interests) ? parsed.interests : []
    const seen = new Set()
    const out = []
    for (const row of arr) {
      const item = normalizeInterest(row)
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      out.push(item)
    }
    return out
  }
  catch {
    return []
  }
}

export function saveInterests(interests, filePath = DEFAULT_INTERESTS_PATH) {
  const payload = JSON.stringify({ version: 1, interests }, null, 2)
  const tmp = `${filePath}.tmp.${process.pid}`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(tmp, payload, 'utf8')
    renameSync(tmp, filePath)
    return true
  }
  catch {
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      writeFileSync(filePath, payload, 'utf8')
      return true
    }
    catch {
      return false
    }
  }
}

export function addInterest(interests, input) {
  const now = Number.isFinite(Number(input?.now)) ? Math.round(Number(input.now)) : Date.now()
  const topic = cleanText(input?.topic, 80)
  if (!topic) throw new Error('topic is required')
  const item = normalizeInterest({
    id: makeInterestId(now, new Set(interests.map(x => x.id))),
    topic,
    reason: input?.reason,
    lastProgress: input?.lastProgress || '',
    nextTriggerCondition: input?.nextTriggerCondition || '',
    sourceActor: input?.sourceActor,
    sourceConvo: input?.sourceConvo,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    expiresAt: input?.expiresAt,
    journal: input?.reason ? [{ ts: now, note: cleanText(input.reason, MAX_INTEREST_TEXT) }] : [],
  })
  return { interests: [...interests, item], interest: item }
}

export function updateInterestProgress(interests, id, note, opts = {}) {
  const now = Number.isFinite(Number(opts.now)) ? Math.round(Number(opts.now)) : Date.now()
  const cleaned = cleanText(note, MAX_INTEREST_TEXT)
  return interests.map((x) => {
    if (x.id !== id) return x
    const journal = [...(x.journal || []), ...(cleaned ? [{ ts: now, note: cleaned }] : [])].slice(-12)
    return {
      ...x,
      lastProgress: cleaned || x.lastProgress,
      nextTriggerCondition: opts.nextTriggerCondition !== undefined ? cleanText(opts.nextTriggerCondition, MAX_INTEREST_TEXT) : x.nextTriggerCondition,
      updatedAt: now,
      journal,
    }
  })
}

export function pauseInterest(interests, id, pausedUntilMs, reason, opts = {}) {
  const now = Number.isFinite(Number(opts.now)) ? Math.round(Number(opts.now)) : Date.now()
  return interests.map((x) => {
    if (x.id !== id) return x
    const journal = [...(x.journal || []), ...(reason ? [{ ts: now, note: `paused: ${cleanText(reason, 90)}` }] : [])].slice(-12)
    return {
      ...x,
      status: 'paused',
      pausedUntil: Number.isFinite(Number(pausedUntilMs)) && Number(pausedUntilMs) > now ? Math.round(Number(pausedUntilMs)) : now + 24 * 60 * 60 * 1000,
      updatedAt: now,
      journal,
    }
  })
}

export function transitionInterestStatus(interests, id, status, note, opts = {}) {
  if (!STATUS_SET.has(status)) throw new Error(`invalid status: ${status}`)
  const now = Number.isFinite(Number(opts.now)) ? Math.round(Number(opts.now)) : Date.now()
  return interests.map((x) => {
    if (x.id !== id) return x
    const journal = [...(x.journal || []), ...(note ? [{ ts: now, note: `${status}: ${cleanText(note, 90)}` }] : [])].slice(-12)
    const next = { ...x, status, updatedAt: now, journal }
    if (status === 'active') delete next.pausedUntil
    return next
  })
}

/** Return interests eligible to surface right now (respects `pausedUntil` and `expiresAt`). */
export function listReadyInterests(interests, now = Date.now()) {
  return interests.filter((x) => {
    if (x.expiresAt && now >= x.expiresAt) return false
    if (x.status === 'active') return true
    if (x.status === 'paused' && x.pausedUntil && now >= x.pausedUntil) return true
    return false
  })
}
