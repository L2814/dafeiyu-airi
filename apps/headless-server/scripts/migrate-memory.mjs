#!/usr/bin/env node
/**
 * migrate-memory.mjs — import legacy AIRI memory dumps into the headless memory store.
 *
 * The headless store (`headless-data/memory/memories.json`) is the single source of truth for
 * the running brain. This script only ever *adds* to it: existing entries are never edited,
 * never reordered and never deleted, so `memory-store.mjs` (the tool contract, owned by another
 * workstream) stays untouched.
 *
 * Design notes
 * - Idempotent: every imported entry carries `legacyId` + `legacyKey` and a deterministic `id`,
 *   so a second run reports `added: 0` instead of duplicating rows.
 * - Never trusts a file blindly: a dump that parses but is all NUL bytes (a crashed write) is
 *   reported as corrupt instead of silently pretending it had no memories.
 * - Concurrency-safe enough for a live server: read-modify-write with an atomic rename, then
 *   re-read and re-merge if the running process clobbered the write in between.
 * - No dependencies, no network, no timers.
 *
 * Usage
 *   node scripts/migrate-memory.mjs                       # dry run, prints stats only
 *   node scripts/migrate-memory.mjs --apply               # back up the store, then write
 *   node scripts/migrate-memory.mjs --apply --evidence-dir <dir>
 *
 * Flags
 *   --apply                actually write memories.json (default: dry run)
 *   --evidence-dir <dir>   where migrate.log / stats.json / backup-path.txt go
 *   --target <file>        override the memories.json path
 *   --snapshot-dir <dir>   where read-only copies of the legacy sources go
 *   --near-hours <n>       time-neighbour window for text-based dedupe (default 168 = 7 days)
 *   --no-snapshot          skip copying the legacy sources
 */

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { chmodSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'

const APPDATA = process.env.APPDATA || 'C:/Users/PC/AppData/Roaming'
const DEFAULT_TARGET = join(
  APPDATA,
  '@proj-airi',
  'stage-tamagotchi',
  'headless-data',
  'memory',
  'memories.json',
)
const DEFAULT_SNAPSHOT_DIR = 'C:/tmp/airi-memory-migrate/src'
const DEFAULT_EVIDENCE_DIR = process.cwd()

/** Legacy dumps in priority order. Earlier files win when the same entry shows up twice. */
const DEFAULT_SOURCES = [
  { name: 'qq-context', path: 'C:/tmp/airi-qq-context/memory.json', note: 'old brain live store (newest, 1009 entries)' },
  { name: 'airi-existing', path: 'C:/tmp/airi-existing-memory.json', note: 'earlier full dump (796 entries, has deleted flag)' },
  { name: 'opencode', path: 'C:/tmp/airi-opencode-memories.json', note: 'openCode brain dump (candidate main source)' },
]

const NO_TIMESTAMP = '1970-01-01T00:00:00.000Z'
const DEFAULT_IMPORTANCE = 4
const MAX_IMPORTANCE = 10
const MIN_IMPORTANCE = 1

// ---------------------------------------------------------------------------- args

function parseArgs(argv) {
  const out = {
    apply: false,
    evidenceDir: DEFAULT_EVIDENCE_DIR,
    target: DEFAULT_TARGET,
    snapshotDir: DEFAULT_SNAPSHOT_DIR,
    nearMs: 7 * 24 * 3600 * 1000,
    snapshot: true,
    sources: DEFAULT_SOURCES,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (a === '--no-snapshot') out.snapshot = false
    else if (a === '--evidence-dir') out.evidenceDir = resolve(argv[++i] ?? '')
    else if (a === '--target') out.target = resolve(argv[++i] ?? '')
    else if (a === '--snapshot-dir') out.snapshotDir = resolve(argv[++i] ?? '')
    else if (a === '--near-hours') out.nearMs = Math.max(0, Number(argv[++i]) || 0) * 3600 * 1000
    else if (a === '--help' || a === '-h') {
      console.log('usage: node scripts/migrate-memory.mjs [--apply] [--evidence-dir <dir>] [--target <file>] [--snapshot-dir <dir>] [--near-hours <n>] [--no-snapshot]')
      process.exit(0)
    }
    else {
      console.error(`unknown argument: ${a}`)
      process.exit(2)
    }
  }
  return out
}

// ---------------------------------------------------------------------------- logging

const logLines = []
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  logLines.push(line)
  console.log(line)
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

// ---------------------------------------------------------------------------- text utils

/** Normalise for comparison: casefold + drop whitespace, punctuation, symbols, zero-width. */
function normText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
}

function hashText(value) {
  return createHash('sha1').update(value).digest('hex').slice(0, 16)
}

function tidy(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
}

/** Legacy timestamps are a mess: epoch ms, ISO strings, 0, undefined. Return ISO or null. */
function toIso(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    // Tolerate second-precision timestamps as well as milliseconds.
    const ms = value < 1e11 ? value * 1000 : value
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Date.parse(trimmed)
    if (Number.isNaN(parsed)) return null
    if (parsed <= 0) return null
    const d = new Date(parsed)
    return d.getUTCFullYear() <= 1970 && !/^(19[7-9]\d|2\d{3})-/.test(trimmed) ? null : d.toISOString()
  }
  return null
}

function ms(iso) {
  if (!iso) return 0
  const v = Date.parse(iso)
  return Number.isNaN(v) ? 0 : v
}

/** An all-NUL file is a crashed write, not an empty store. */
function isAllZero(buf) {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) return false
  }
  return buf.length > 0
}

// ---------------------------------------------------------------------------- reading

function extractArray(parsed) {
  if (Array.isArray(parsed)) return parsed
  if (Array.isArray(parsed?.memories)) return parsed.memories
  if (Array.isArray(parsed?.items)) return parsed.items
  if (Array.isArray(parsed?.entries)) return parsed.entries
  return null
}

function readTarget(targetPath) {
  if (!existsSync(targetPath)) return []
  const raw = readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '')
  const parsed = JSON.parse(raw)
  return extractArray(parsed) ?? []
}

// ---------------------------------------------------------------------------- normalisation

/**
 * Legacy item -> headless item. Returns `{ ok: true, item }` or `{ ok: false, reason }`.
 * `item` keeps the exact new-schema shape plus provenance fields the store safely ignores.
 */
function normalizeLegacy(raw, sourceName, counters) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    counters.corrupt.notAnObject += 1
    return { ok: false, reason: 'not-an-object' }
  }
  if (raw.deleted === true) {
    counters.deletedSkipped += 1
    return { ok: false, reason: 'deleted' }
  }

  const description = tidy(raw.description ?? raw.title ?? raw.desc ?? '')
  const body = tidy(raw.body ?? raw.content ?? raw.text ?? '')
  if (!description && !body) {
    counters.corrupt.noText += 1
    return { ok: false, reason: 'no-text' }
  }
  // `description` is the primary field the store lists and matches on; a body-only row would
  // show up as an empty title, so fold the first line of the body into it instead.
  const finalDescription = description || body.split('\n')[0].slice(0, 120)
  const finalBody = description ? body : ''

  const rawImportance = raw.importance
  const numericImportance = Number(rawImportance)
  let importance
  if (rawImportance === undefined || rawImportance === null || !Number.isFinite(numericImportance)) {
    importance = DEFAULT_IMPORTANCE
  }
  else if (numericImportance <= 0) {
    // Legacy 0 means "decayed out of the hot set", not "unimportant". Keep the row, but park it
    // at the schema floor and remember the original value.
    importance = MIN_IMPORTANCE
  }
  else {
    importance = Math.min(MAX_IMPORTANCE, Math.max(MIN_IMPORTANCE, Math.round(numericImportance)))
  }

  const updatedIso = toIso(raw.updatedAt)
  const saidIso = toIso(raw.saidAt)
  const createdAt = updatedIso || saidIso || NO_TIMESTAMP

  const legacyId = raw.id === undefined || raw.id === null || raw.id === '' ? null : String(raw.id)
  const legacyKey = hashText(`${normText(finalDescription)}\u0001${normText(finalBody)}`)
  const stableSeed = `${sourceName}\u0001${legacyId ?? legacyKey}`

  const item = {
    id: `mem-legacy-${hashText(stableSeed).slice(0, 12)}`,
    description: finalDescription,
    body: finalBody,
    importance,
    source: 'legacy',
    createdAt,
    migratedFrom: sourceName,
    legacyKey,
    ...(legacyId ? { legacyId } : {}),
    ...(rawImportance !== undefined && Number(rawImportance) <= 0 ? { legacyImportance: Number(rawImportance) } : {}),
    ...(updatedIso ? {} : { legacyNoTimestamp: true }),
    ...(Array.isArray(raw.keywords) && raw.keywords.length
      ? { keywords: raw.keywords.map(String).filter(Boolean).slice(0, 20) }
      : {}),
  }
  return { ok: true, item }
}

// ---------------------------------------------------------------------------- dedupe index

function buildIndex(list) {
  const byId = new Set()
  const byLegacyId = new Set()
  const byLegacyKey = new Map() // key -> [{ id, at }]
  const byText = new Map() // norm text -> [{ id, at }]
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.id) byId.add(String(entry.id))
    if (entry.legacyId) byLegacyId.add(String(entry.legacyId))
    if (entry.legacyKey) push(byLegacyKey, String(entry.legacyKey), entry)
    push(byText, textKey(entry), entry)
  }
  return { byId, byLegacyId, byLegacyKey, byText }
}

function textKey(entry) {
  return hashText(`${normText(entry.description)}\u0001${normText(entry.body)}`)
}

function push(map, key, entry) {
  const at = ms(entry.createdAt) || ms(entry.updatedAt)
  const arr = map.get(key)
  if (arr) arr.push({ id: entry.id, at })
  else map.set(key, [{ id: entry.id, at }])
}

function hasNear(map, key, atMs, nearMs) {
  const arr = map.get(key)
  if (!arr || !arr.length) return false
  if (!nearMs) return true
  for (const row of arr) {
    // Unknown timestamps (legacy sentinel) can't be separated in time: treat as the same row.
    if (!row.at || !atMs) return true
    if (Math.abs(row.at - atMs) <= nearMs) return true
  }
  return false
}

// ---------------------------------------------------------------------------- main

function main() {
  const args = parseArgs(process.argv.slice(2))
  const startedAt = new Date().toISOString()
  log(`migrate-memory start (${args.apply ? 'APPLY' : 'DRY-RUN'}) target=${args.target}`)

  const evidenceDir = args.evidenceDir
  mkdirSync(evidenceDir, { recursive: true })

  const stats = {
    startedAt,
    mode: args.apply ? 'apply' : 'dry-run',
    target: args.target,
    nearHours: Math.round(args.nearMs / 3600_000),
    sources: [],
    totals: {
      read: 0,
      normalized: 0,
      dedupeMerged: 0,
      added: 0,
      totalBefore: 0,
      totalAfter: 0,
      corruptSkipped: 0,
      deletedSkipped: 0,
      alreadyPresent: 0,
      duplicateText: 0,
      importanceFloored: 0,
      noTimestamp: 0,
    },
    corruptReasons: {},
    backupPath: null,
    snapshotPaths: [],
    raceRepairs: 0,
    warnings: [],
  }

  // ---- 1. read the target store (before)
  let targetList
  try {
    targetList = readTarget(args.target)
  }
  catch (err) {
    log(`FATAL cannot parse target ${args.target}: ${err.message}`)
    process.exit(1)
  }
  const totalBefore = targetList.length
  stats.totals.totalBefore = totalBefore
  log(`target entries before: ${totalBefore}`)

  let index = buildIndex(targetList)

  // ---- 2. snapshot legacy sources (read-only copies, first copy wins)
  if (args.snapshot) {
    mkdirSync(args.snapshotDir, { recursive: true })
    for (const source of args.sources) {
      if (!existsSync(source.path)) {
        log(`snapshot: source missing, skipped (${source.path})`)
        continue
      }
      const buf = readFileSync(source.path)
      const name = basename(source.path)
      let dest = join(args.snapshotDir, name)
      if (existsSync(dest)) {
        const same = sha256(readFileSync(dest)) === sha256(buf)
        if (!same) {
          dest = join(args.snapshotDir, `${name}.${startedAt.replace(/[:.]/g, '-')}`)
        }
      }
      if (!existsSync(dest)) copyFileSync(source.path, dest)
      try {
        chmodSync(dest, 0o444)
      }
      catch {}
      stats.snapshotPaths.push(dest)
      log(`snapshot: ${source.path} -> ${dest} (${buf.length} B, sha256 ${sha256(buf).slice(0, 16)})`)
    }
  }

  // ---- 3. normalise every source, dedupe against target and against each other
  const staged = []
  for (const source of args.sources) {
    const rec = {
      name: source.name,
      path: source.path,
      exists: false,
      bytes: 0,
      shape: null,
      entries: 0,
      normalized: 0,
      added: 0,
      already: 0,
      duplicateText: 0,
      deletedSkipped: 0,
      corruptSkipped: 0,
      reasons: {},
      status: 'ok',
      note: source.note || '',
    }
    stats.sources.push(rec)

    if (!existsSync(source.path)) {
      rec.status = 'missing'
      log(`source ${source.name}: MISSING (${source.path})`)
      continue
    }
    rec.exists = true
    const buf = readFileSync(source.path)
    rec.bytes = buf.length
    rec.sha256 = sha256(buf)

    if (isAllZero(buf)) {
      rec.status = 'corrupt-all-zero'
      rec.corruptSkipped = 1
      rec.reasons['all-zero-bytes'] = 1
      stats.totals.corruptSkipped += 1
      stats.corruptReasons['all-zero-bytes'] = (stats.corruptReasons['all-zero-bytes'] || 0) + 1
      stats.warnings.push(`${source.path} is ${buf.length} B of NUL bytes (crashed write); skipped`)
      log(`source ${source.name}: CORRUPT — ${buf.length} B, every byte is 0x00. Not reading it.`)
      continue
    }

    let parsed
    try {
      parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))
    }
    catch (err) {
      rec.status = 'corrupt-parse'
      rec.corruptSkipped = 1
      rec.reasons[`parse-error: ${err.message.slice(0, 60)}`] = 1
      stats.totals.corruptSkipped += 1
      log(`source ${source.name}: CORRUPT — JSON parse failed: ${err.message.slice(0, 120)}`)
      continue
    }

    const arr = extractArray(parsed)
    rec.shape = Array.isArray(parsed) ? 'array' : `object:${Object.keys(parsed || {}).slice(0, 6).join(',')}`
    if (!arr) {
      rec.status = 'corrupt-shape'
      rec.corruptSkipped = 1
      rec.reasons['no-memory-array'] = 1
      stats.totals.corruptSkipped += 1
      log(`source ${source.name}: CORRUPT — no memories array (shape ${rec.shape})`)
      continue
    }

    rec.entries = arr.length
    stats.totals.read += arr.length
    log(`source ${source.name}: ${arr.length} entries (shape ${rec.shape}, ${buf.length} B)`)

    const counters = {
      deletedSkipped: 0,
      corrupt: { notAnObject: 0, noText: 0 },
    }

    for (const raw of arr) {
      const result = normalizeLegacy(raw, source.name, counters)
      if (!result.ok) {
        if (result.reason === 'deleted') {
          rec.deletedSkipped += 1
          stats.totals.deletedSkipped += 1
        }
        else {
          rec.corruptSkipped += 1
          rec.reasons[result.reason] = (rec.reasons[result.reason] || 0) + 1
          stats.totals.corruptSkipped += 1
          stats.corruptReasons[result.reason] = (stats.corruptReasons[result.reason] || 0) + 1
        }
        continue
      }
      rec.normalized += 1
      stats.totals.normalized += 1
      const item = result.item

      // (a) same row already imported (or already present by its deterministic id)
      if (index.byId.has(item.id) || (item.legacyId && index.byLegacyId.has(item.legacyId))) {
        rec.already += 1
        stats.totals.alreadyPresent += 1
        stats.totals.dedupeMerged += 1
        continue
      }
      // (b) same normalised text within the time window — either provenance key or raw text
      const at = ms(item.createdAt)
      if (hasNear(index.byLegacyKey, item.legacyKey, at, args.nearMs)
        || hasNear(index.byText, textKey(item), at, args.nearMs)) {
        rec.duplicateText += 1
        stats.totals.duplicateText += 1
        stats.totals.dedupeMerged += 1
        continue
      }

      // accept
      rec.added += 1
      if (item.legacyImportance !== undefined) stats.totals.importanceFloored += 1
      if (item.legacyNoTimestamp) stats.totals.noTimestamp += 1
      index.byId.add(item.id)
      if (item.legacyId) index.byLegacyId.add(item.legacyId)
      push(index.byLegacyKey, item.legacyKey, item)
      push(index.byText, textKey(item), item)
      staged.push(item)
    }

    log(`  -> normalized ${rec.normalized}, added ${rec.added}, already ${rec.already}, dupText ${rec.duplicateText}, deleted ${rec.deletedSkipped}, corrupt ${rec.corruptSkipped}`)
  }

  // Newest-last so the store's `slice(-limit).reverse()` shows the most recent legacy row first.
  staged.sort((a, b) => ms(a.createdAt) - ms(b.createdAt))

  stats.totals.added = staged.length
  stats.totals.totalAfter = totalBefore + staged.length
  log(`staged for import: ${staged.length} (target before ${totalBefore}, projected ${totalBefore + staged.length})`)

  // ---- 4. write (apply) with backup + post-write race check
  if (!args.apply) {
    log('dry run: target not modified (pass --apply to write)')
  }
  else if (!staged.length) {
    log('apply: nothing new to write')
  }
  else {
    // Backup first, same directory as the store.
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13)
    let backupPath = `${args.target}.bak-${stamp}`
    let suffix = 1
    while (existsSync(backupPath)) backupPath = `${args.target}.bak-${stamp}-${suffix++}`
    writeFileSync(backupPath, readFileSync(args.target))
    stats.backupPath = backupPath
    writeFileSync(join(evidenceDir, 'backup-path.txt'), `${backupPath}\n`, 'utf8')
    log(`backup written: ${backupPath}`)

    for (let attempt = 1; attempt <= 3; attempt++) {
      const current = readTarget(args.target)
      const present = new Set(current.filter(Boolean).map(e => String(e.id || '')))
      const missing = staged.filter(item => !present.has(item.id))
      if (!missing.length) {
        if (attempt > 1) log(`race check attempt ${attempt}: all ${staged.length} entries present`)
        break
      }
      if (attempt > 1) {
        stats.raceRepairs += 1
        log(`race check attempt ${attempt}: ${missing.length} entries vanished (server wrote first); re-merging`)
      }
      const next = current.concat(missing)
      const tmp = `${args.target}.tmp-${process.pid}-${Date.now()}`
      writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
      try {
        renameSync(tmp, args.target)
      }
      catch {
        writeFileSync(args.target, JSON.stringify(next, null, 2), 'utf8')
      }
      log(`wrote ${next.length} entries (appended ${missing.length})`)
    }

    const after = readTarget(args.target)
    stats.totals.totalAfter = after.length
    const ids = new Set(after.filter(Boolean).map(e => String(e.id || '')))
    const survivors = staged.filter(item => ids.has(item.id)).length
    stats.totals.added = survivors
    log(`verify: ${survivors}/${staged.length} staged entries survive in ${args.target}; store now ${after.length} entries`)
    if (survivors !== staged.length) {
      stats.warnings.push(`only ${survivors}/${staged.length} entries survived the write; re-run to repair`)
      log('WARNING: some staged entries did not survive; re-run --apply to repair')
    }

    // Watermark so a later incremental import can skip unchanged sources.
    const statePath = join(dirname(args.target), 'migrate-state.json')
    const state = {
      lastRunAt: new Date().toISOString(),
      target: args.target,
      totalAfter: after.length,
      sources: stats.sources.map(s => ({
        name: s.name,
        path: s.path,
        bytes: s.bytes,
        sha256: s.sha256 ?? null,
        status: s.status,
        added: s.added,
      })),
    }
    writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8')
    log(`state written: ${statePath}`)
  }

  // ---- 5. evidence
  const finishedAt = new Date().toISOString()
  stats.finishedAt = finishedAt
  writeFileSync(join(evidenceDir, 'stats.json'), JSON.stringify(stats, null, 2), 'utf8')
  writeFileSync(join(evidenceDir, 'migrate.log'), `${logLines.join('\n')}\n`, 'utf8')

  const t = stats.totals
  console.log('')
  console.log('=== SUMMARY ===')
  console.log(`read        : ${t.read}`)
  console.log(`normalized  : ${t.normalized}`)
  console.log(`dedupeMerged: ${t.dedupeMerged} (already=${t.alreadyPresent}, dupText=${t.duplicateText})`)
  console.log(`added       : ${t.added}`)
  console.log(`total       : ${t.totalBefore} -> ${t.totalAfter}`)
  console.log(`corruptSkip : ${t.corruptSkipped} ${JSON.stringify(stats.corruptReasons)}`)
  console.log(`deletedSkip : ${t.deletedSkipped}`)
  console.log(`mode        : ${stats.mode}`)
}

main()
