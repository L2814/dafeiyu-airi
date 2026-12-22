/**
 * Bounded JSONL writer with single-backup size rotation (Batch 5).
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'

export function appendRotatingJsonl(filePath, line, maxBytes = 5 * 1024 * 1024) {
  if (!filePath) return
  mkdirSync(dirname(filePath), { recursive: true })
  try {
    if (existsSync(filePath) && statSync(filePath).size >= maxBytes) {
      const rotated = `${filePath}.1`
      try { if (existsSync(rotated)) unlinkSync(rotated) } catch {}
      renameSync(filePath, rotated)
    }
  } catch { /* fallback to appending if stat/rename raced */ }
  const payload = String(line).endsWith('\n') ? String(line) : `${line}\n`
  appendFileSync(filePath, payload, 'utf8')
}
