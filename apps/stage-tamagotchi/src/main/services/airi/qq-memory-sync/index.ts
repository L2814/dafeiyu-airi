import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type {
  QqExchangeEntry,
  QqMemoryReadExchangesRequest,
  QqMemoryReadExchangesResult,
  QqMemoryWriteContextRequest,
  QqMemoryWriteContextResult,
} from '../../../../shared/eventa/qq-memory-sync'

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'

import { qqMemoryReadExchanges, qqMemoryWriteContext } from '../../../../shared/eventa/qq-memory-sync'

/**
 * The file half of the shared-memory bridge. The leader renderer owns the decisions
 * (what to extract, which card is active); this service only moves bytes:
 *
 * - read-exchanges serves the native QQ exchange log from a byte cursor, so the renderer
 *   can soak the owner's QQ facts into the same IndexedDB memory the desktop uses.
 * - write-context refreshes the persona/memory snapshot the native QQ service already
 *   hot-reads by mtime, so QQ answers from the live card and memory instead of a stale export.
 *
 * Paths mirror services/airi/qq-onebot (LOG_DIR / CONFIG_PATH / DEFAULT_CONFIG.contextDir).
 */
const LOG_FILE = 'C:\\tmp\\airi-qq-brain\\qq-exchanges.jsonl'
const CONFIG_PATH = 'C:\\tmp\\airi-qq-onebot\\config.json'
const DEFAULT_CONTEXT_DIR = 'C:\\tmp\\airi-qq-context'
/**
 * The merged persona card is the source of truth for the QQ bot's persona. The renderer's
 * in-memory card lives in a different store and can be stale, so this bridge writes the card
 * file verbatim when it exists; the live renderer card is only a fallback.
 */
const PERSONA_CARD_PATH = 'C:\\tmp\\airi-merged-card.json'
const DEFAULT_OWNER_ID = 100000001
const DEFAULT_SELF_ID = 100000002
/** One call reads at most this many bytes; a backlog is drained over several ticks. */
const DEFAULT_MAX_BYTES = 512 * 1024
const HARD_MAX_BYTES = 2 * 1024 * 1024

interface QqSyncConfig {
  contextDir: string
  ownerId: number
  selfId: number
}

function readConfig(): QqSyncConfig {
  const fallback: QqSyncConfig = { contextDir: DEFAULT_CONTEXT_DIR, ownerId: DEFAULT_OWNER_ID, selfId: DEFAULT_SELF_ID }
  try {
    if (!existsSync(CONFIG_PATH))
      return fallback
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Partial<{ contextDir: string, ownerId: number, selfId: number }>
    return {
      contextDir: typeof raw.contextDir === 'string' && raw.contextDir.trim() ? raw.contextDir : fallback.contextDir,
      ownerId: Number.isFinite(Number(raw.ownerId)) && Number(raw.ownerId) > 0 ? Number(raw.ownerId) : fallback.ownerId,
      selfId: Number.isFinite(Number(raw.selfId)) && Number(raw.selfId) > 0 ? Number(raw.selfId) : fallback.selfId,
    }
  }
  catch {
    return fallback
  }
}

/**
 * Writes a snapshot file atomically: the QQ service parses these without a try/catch around
 * JSON.parse, so a half-written file would break a batch. tmp + rename keeps every reader on
 * either the old or the new complete content. Identical content is skipped so the mtime — the
 * QQ service's cache key — only moves when something actually changed.
 */
function writeSnapshot(file: string, content: string): boolean {
  try {
    if (existsSync(file) && readFileSync(file, 'utf8') === content)
      return false
  }
  catch { /* fall through and write */ }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, content, 'utf8')
  try {
    renameSync(tmp, file)
  }
  catch {
    // A reader can hold the target for a moment on Windows; one short retry, then give up
    // rather than leaving a stray tmp file behind.
    try {
      renameSync(tmp, file)
    }
    catch (error) {
      try { writeFileSync(file, content, 'utf8') }
      catch { throw error }
    }
  }
  return true
}

export function setupQqMemorySync(context: ReturnType<typeof createContext>['context']) {
  defineInvokeHandler(context, qqMemoryReadExchanges, async (request?: QqMemoryReadExchangesRequest): Promise<QqMemoryReadExchangesResult> => {
    const cfg = readConfig()
    const base = { entries: [] as QqExchangeEntry[], nextOffset: 0, fileBytes: 0, ownerId: cfg.ownerId, selfId: cfg.selfId }
    try {
      if (!existsSync(LOG_FILE))
        return { ok: true, ...base }
      const size = statSync(LOG_FILE).size
      let offset = Number.isFinite(request?.offset) ? Math.max(0, Math.floor(request!.offset)) : 0
      // The log was truncated or rotated under the cursor: start over rather than read nothing forever.
      if (offset > size)
        offset = 0
      const maxBytes = Math.min(HARD_MAX_BYTES, Math.max(4096, Math.floor(request?.maxBytes ?? DEFAULT_MAX_BYTES)))
      const want = Math.min(maxBytes, size - offset)
      if (want <= 0)
        return { ok: true, ...base, nextOffset: offset, fileBytes: size }

      const handle = await open(LOG_FILE, 'r')
      let chunk: Buffer
      try {
        const buffer = Buffer.alloc(want)
        const { bytesRead } = await handle.read(buffer, 0, want, offset)
        chunk = buffer.subarray(0, bytesRead)
      }
      finally {
        await handle.close()
      }

      // Only complete lines: a partial tail stays in the file for the next call.
      const lastNewline = chunk.lastIndexOf(0x0A)
      let nextOffset: number
      let complete: Buffer
      if (lastNewline >= 0) {
        nextOffset = offset + lastNewline + 1
        complete = chunk.subarray(0, lastNewline + 1)
      }
      else if (offset + chunk.length >= size) {
        // EOF without a trailing newline: take the whole tail as one line.
        nextOffset = size
        complete = chunk
      }
      else if (chunk.length >= maxBytes) {
        // A single line larger than the whole budget would stall the cursor; skip it.
        nextOffset = offset + maxBytes
        complete = Buffer.alloc(0)
      }
      else {
        return { ok: true, ...base, nextOffset: offset, fileBytes: size }
      }

      const entries: QqExchangeEntry[] = []
      for (const line of complete.toString('utf8').split('\n')) {
        if (!line.trim())
          continue
        try {
          const parsed = JSON.parse(line) as QqExchangeEntry
          if (parsed && typeof parsed === 'object' && typeof parsed.ts === 'number')
            entries.push(parsed)
        }
        catch { /* a torn line is not worth failing the whole read */ }
      }
      return { ok: true, entries, nextOffset, fileBytes: size, ownerId: cfg.ownerId, selfId: cfg.selfId }
    }
    catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), ...base }
    }
  })

  defineInvokeHandler(context, qqMemoryWriteContext, async (request?: QqMemoryWriteContextRequest): Promise<QqMemoryWriteContextResult> => {
    try {
      const cfg = readConfig()
      mkdirSync(cfg.contextDir, { recursive: true })
      let personaWritten = false
      let memoryWritten = false

      const persona = request?.persona
      // An empty or nameless card would replace a good snapshot with nothing; keep the old one.
      if (persona && typeof persona === 'object' && (persona.name || persona.description || persona.systemPrompt)) {
        // Prefer the merged card file so a stale renderer card cannot overwrite the persona
        // the QQ service was just tuned to. Fall back to the renderer card if the file is gone.
        let payload = JSON.stringify(persona, null, 2)
        try {
          const fromCard = readFileSync(PERSONA_CARD_PATH, 'utf8')
          JSON.parse(fromCard)
          payload = fromCard
        }
        catch { /* merged card missing or unreadable: keep the renderer card */ }
        personaWritten = writeSnapshot(join(cfg.contextDir, 'persona.json'), payload)
      }

      const memory = request?.memory
      // Never overwrite a populated snapshot with an empty library (e.g. before the first load).
      if (Array.isArray(memory) && memory.length > 0) {
        memoryWritten = writeSnapshot(join(cfg.contextDir, 'memory.json'), JSON.stringify(memory))
      }

      return { ok: true, personaWritten, memoryWritten }
    }
    catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}