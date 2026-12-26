import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface QqMemoryEntry {
  id?: string
  description?: string
  body?: string
  persona?: string
  scope?: string
  updatedAt?: number
  deleted?: boolean
  [key: string]: unknown
}

export interface SaveQqMemoryResult {
  ok: boolean
  id: string
  total: number
  error?: string
}

/**
 * Safely read and validate a JSON array memory file.
 * Fails loudly (`ok: false`) on malformed JSON or non-array content instead of silently
 * overwriting user memories with an empty array during a subsequent write.
 */
export function loadQqMemoryEntries(filePath: string): { ok: true, entries: QqMemoryEntry[] } | { ok: false, error: string } {
  try {
    if (!existsSync(filePath))
      return { ok: true, entries: [] }
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed))
      return { ok: false, error: 'MEMORY_FILE_INVALID_FORMAT' }
    return { ok: true, entries: parsed as QqMemoryEntry[] }
  }
  catch (err) {
    return { ok: false, error: `MEMORY_READ_FAILED:${err instanceof Error ? err.message : String(err)}` }
  }
}

/**
 * Persist a QQ memory entry atomically (temp file + rename).
 * Never reports `{ ok: true }` if read validation, directory creation, write, or rename fails.
 */
export function saveQqMemoryAtomic(
  filePath: string,
  description: string,
  body: string,
  sourceConvo?: string,
  opts?: { maxEntries?: number, onCommitted?: () => void, trustedSourceConvo?: string, trustedSourceActor?: string },
): SaveQqMemoryResult {
  const desc = String(description ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  const content = String(body ?? '').replace(/\s+/g, ' ').trim().slice(0, 400) || desc
  if (!desc)
    return { ok: false, id: '', total: 0, error: 'EMPTY_DESCRIPTION' }

  const loaded = loadQqMemoryEntries(filePath)
  if (!loaded.ok)
    return { ok: false, id: '', total: 0, error: loaded.error }

  const list = loaded.entries
  const now = Date.now()
  const existing = list.find(e => String(e?.description ?? '').trim() === desc)
  const id = String(existing?.id || `qqm-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`)
  const verifiedConvo = typeof opts?.trustedSourceConvo === 'string' && opts.trustedSourceConvo.trim()
    ? opts.trustedSourceConvo.trim()
    : (typeof sourceConvo === 'string' && sourceConvo.trim() ? sourceConvo.trim() : '')
  const verifiedActor = typeof opts?.trustedSourceActor === 'string' && opts.trustedSourceActor.trim()
    ? opts.trustedSourceActor.trim()
    : null
  const provenanceStatus = verifiedConvo && verifiedActor ? 'verified' : 'declared_unverified'
  if (existing) {
    existing.body = content
    existing.updatedAt = now
    if (verifiedConvo) existing.sourceConvo = verifiedConvo
    if (verifiedActor) existing.sourceActor = verifiedActor
    existing.provenanceStatus = provenanceStatus
  }
  else {
    list.push({
      id,
      description: desc,
      body: content,
      persona: verifiedConvo || 'qq',
      sourceConvo: verifiedConvo || null,
      sourceActor: verifiedActor,
      provenanceStatus,
      updatedAt: now,
    })
  }
  const maxEntries = opts?.maxEntries ?? 400
  if (list.length > maxEntries)
    list.splice(0, list.length - maxEntries)

  const tmpPath = `${filePath}.tmp-${process.pid}-${now}-${Math.random().toString(36).slice(2, 6)}`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(tmpPath, JSON.stringify(list, null, 2), 'utf8')
    renameSync(tmpPath, filePath)
  }
  catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    }
    catch {}
    return { ok: false, id: '', total: 0, error: `MEMORY_WRITE_FAILED:${err instanceof Error ? err.message : String(err)}` }
  }

  opts?.onCommitted?.()
  return { ok: true, id, total: list.length }
}
