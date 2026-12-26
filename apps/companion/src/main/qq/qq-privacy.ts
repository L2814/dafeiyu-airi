export type {
  MemoryScope,
  ScopedMemoryLike,
} from '../../../../headless-server/src/agent-core/privacy.mjs'

export {
  filterMemoryEntriesForConvo,
} from '../../../../headless-server/src/agent-core/privacy.mjs'

/**
 * Gate owner-only dynamic prompt context (engineer pending decisions & desktop task board)
 * strictly on `ownerPriv`. Lazily evaluates providers so non-owner turns never read private files.
 */
export function buildOwnerPrivateContext(opts: {
  ownerPriv: boolean
  readPending: () => string
  readTasks: () => string
}): string {
  if (!opts.ownerPriv)
    return ''
  return `${opts.readPending()}${opts.readTasks()}`.trim()
}
