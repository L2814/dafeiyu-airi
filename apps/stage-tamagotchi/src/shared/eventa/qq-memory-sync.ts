import { defineInvokeEventa } from '@moeru/eventa'

/**
 * The two halves of one memory between the desktop and native QQ.
 *
 * The native QQ service (main process) keeps its own exchange log and hot-reads a persona/memory
 * snapshot from disk. The desktop keeps the real memory in IndexedDB. These two invokes let the
 * leader renderer bridge them without either side owning the other's store:
 *
 * - read-exchanges: the renderer pulls new native-QQ log events and files the owner's facts into
 *   the shared memory through the normal memory store (dedupe and protection included).
 * - write-context: the renderer pushes the live active card and memory entries back to the snapshot
 *   files the QQ service already hot-reads, so QQ stops answering from a stale export.
 */

/** One parsed line of the native QQ exchange log (qq-exchanges.jsonl). Shapes vary by event. */
export interface QqExchangeEntry {
  ts: number
  kind: string
  event?: string
  [key: string]: unknown
}

export interface QqMemoryReadExchangesRequest {
  /** Byte offset into qq-exchanges.jsonl. 0 reads from the start. */
  offset: number
  /** Cap on bytes read per call; the service clamps it. */
  maxBytes?: number
}

export interface QqMemoryReadExchangesResult {
  ok: boolean
  error?: string
  /** Parsed complete lines since the offset, oldest first. All kinds; the caller filters. */
  entries: QqExchangeEntry[]
  /** Byte offset just past the last complete line returned; persist it as the next cursor. */
  nextOffset: number
  fileBytes: number
  /** From the live qq-onebot config.json, so the caller knows whose lines count. */
  ownerId?: number
  selfId?: number
}

export const qqMemoryReadExchanges = defineInvokeEventa<QqMemoryReadExchangesResult, QqMemoryReadExchangesRequest>('eventa:invoke:qq-memory-sync:read-exchanges')

export interface QqMemoryWriteContextRequest {
  /** The active character card as a plain JSON object. null leaves the existing persona file alone. */
  persona: Record<string, unknown> | null
  /** The shared memory entries as a plain JSON array. An empty array leaves the existing file alone. */
  memory: Array<Record<string, unknown>>
}

export interface QqMemoryWriteContextResult {
  ok: boolean
  error?: string
  personaWritten?: boolean
  memoryWritten?: boolean
}

export const qqMemoryWriteContext = defineInvokeEventa<QqMemoryWriteContextResult, QqMemoryWriteContextRequest>('eventa:invoke:qq-memory-sync:write-context')