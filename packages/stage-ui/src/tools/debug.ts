import { tool } from '@xsai/tool'
import { z } from 'zod'

import { createSnapshotId, formatRef, parseRef, SnapshotError } from './desktop-snapshot/types'

const tools = [
  tool({
    name: 'builtIn_debugRandomNumber',
    description: 'Generate a random number between 0 and 1',
    execute: async () => {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(Math.random().toString())
        }, 1000)
      })
    },
    parameters: z.object({}),
  }),
]

export const debug = async () => Promise.all(tools)

/**
 * The snapshots a run may still point at, oldest first, at most `capacity` of them.
 *
 * The ring is what keeps a ref honest. A ref is a position inside one capture; once that capture
 * is evicted, the position may well hold something else, so the store forgets the mapping instead
 * of resolving the ref against a newer capture. `STALE_REF` is the answer, and the caller takes a
 * new snapshot.
 */
export class SnapshotStore {
  #snapshots = new Map<string, any>()
  #capacity: number
  #createId: () => string

  constructor(options: { capacity?: number, createId?: () => string } = {}) {
    const capacity = options.capacity ?? 3
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new SnapshotError('INVALID_ARGS', `A snapshot store keeps at least one snapshot, got capacity ${String(capacity)}.`)
    this.#capacity = capacity
    this.#createId = options.createId ?? createSnapshotId
  }

  get capacity() {
    return this.#capacity
  }

  get size() {
    return this.#snapshots.size
  }

  /** The ids the store still holds, oldest first. */
  ids() {
    return [...this.#snapshots.keys()]
  }

  has(snapshotId: string) {
    return this.#snapshots.has(snapshotId)
  }

  /** The newest snapshot, or `undefined` when none was ever issued. */
  latest() {
    return [...this.#snapshots.values()].at(-1)
  }

  get(snapshotId: string) {
    return this.#snapshots.get(snapshotId)
  }

  /**
   * Stores one snapshot and returns the id it is resolvable under.
   *
   * The elements are copied, so a caller that keeps building its own array afterwards cannot
   * rewrite a ref that was already handed out. Issuing an id that is already held moves that
   * snapshot to the newest slot instead of keeping the age of its first issue.
   */
  issue(snapshot: any) {
    if (!snapshot || !Array.isArray(snapshot.elements))
      throw new SnapshotError('INVALID_ARGS', 'A snapshot has a list of elements, even when the desktop was empty.')
    const snapshotId = typeof snapshot.snapshotId === 'string' && snapshot.snapshotId.trim() !== '' ? snapshot.snapshotId : this.#createId()
    const stored = {
      snapshotId,
      capturedAt: snapshot.capturedAt,
      focusWindow: snapshot.focusWindow,
      elements: snapshot.elements.map((element: any) => ({
        ...element,
        bounds: { ...element.bounds },
      })),
    }
    this.#snapshots.delete(snapshotId)
    this.#snapshots.set(snapshotId, stored)
    for (const oldest of this.#snapshots.keys()) {
      if (this.#snapshots.size <= this.#capacity) break
      this.#snapshots.delete(oldest)
    }
    return snapshotId
  }

  /**
   * The element a ref points at, inside the snapshot that issued it.
   *
   * @throws {SnapshotError} `INVALID_ARGS` when the ref is not a ref, `STALE_REF` when the
   * snapshot is gone or never held that element.
   */
  resolve(snapshotId: string, ref: any) {
    const snapshot = this.#require(snapshotId)
    const index = parseRef(ref)
    if (index === null)
      throw new SnapshotError('INVALID_ARGS', `"${String(ref)}" is not a ref. A ref looks like ${formatRef(1)}, as the snapshot printed it.`, { snapshotId, ref: String(ref) })
    const element = snapshot.elements.find((candidate: any) => candidate.ref === formatRef(index))
    if (!element)
      throw new SnapshotError('STALE_REF', `Ref "${formatRef(index)}" is not part of snapshot "${snapshotId}", which holds ${snapshot.elements.length} elements. Refs hold only for the snapshot that printed them; take a new one.`, { snapshotId, ref: formatRef(index), snapshotIds: this.ids() })
    return element
  }

  /**
   * The one element a partial ref points at, for a caller that typed `@e1` or `@e1` where the
   * snapshot printed `@e12`.
   *
   * A ref that exists exactly wins over the longer refs it also prefixes: `@e1` is the element
   * `@e1`, never a coin flip between it and `@e10`. Only when nothing matches exactly does the
   * prefix decide, and two candidates are refused rather than guessed.
   */
  findByRefPrefix(snapshotId: string, prefix: any) {
    const snapshot = this.#require(snapshotId)
    const digits = typeof prefix === 'string' ? /^@?e(\d*)$/.exec(prefix.trim())?.[1] : undefined
    if (digits === undefined)
      throw new SnapshotError('INVALID_ARGS', `"${String(prefix)}" is not a ref prefix. A prefix looks like ${formatRef(1)} or @e1.`, { snapshotId, ref: String(prefix) })
    if (/^[1-9]\d*$/.test(digits)) {
      const exact = snapshot.elements.find((element: any) => element.ref === formatRef(Number(digits)))
      if (exact) return exact
    }
    const wanted = `@e${digits}`
    const matches = snapshot.elements.filter((element: any) => element.ref.startsWith(wanted))
    if (matches.length === 1) return matches[0]
    if (matches.length === 0)
      throw new SnapshotError('STALE_REF', `No element of snapshot "${snapshotId}" matches "${String(prefix)}". The snapshot holds ${snapshot.elements.length} elements.`, { snapshotId, ref: String(prefix), snapshotIds: this.ids() })
    const candidates = matches.slice(0, 10).map((element: any) => element.ref)
    throw new SnapshotError('AMBIGUOUS_TARGET', `"${String(prefix)}" matches ${matches.length} elements of snapshot "${snapshotId}" (${candidates.join(', ')}${matches.length > candidates.length ? ', …' : ''}). Ask for the full ref.`, { snapshotId, ref: String(prefix), candidates })
  }

  /** Forgets every snapshot. Their refs become `STALE_REF`. */
  clear() {
    this.#snapshots.clear()
  }

  #require(snapshotId: any) {
    if (typeof snapshotId !== 'string' || snapshotId.trim() === '')
      throw new SnapshotError('INVALID_ARGS', 'A ref is only meaningful inside its snapshot, so resolving one needs the snapshotId that was returned with it.', { snapshotId: String(snapshotId) })
    const snapshot = this.#snapshots.get(snapshotId)
    if (!snapshot)
      throw new SnapshotError('STALE_REF', `Snapshot "${snapshotId}" is not in the store: it was never issued here, or it fell out of the ring of ${this.#capacity}. Take a new snapshot and use the refs it prints.`, { snapshotId, snapshotIds: this.ids() })
    return snapshot
  }
}
