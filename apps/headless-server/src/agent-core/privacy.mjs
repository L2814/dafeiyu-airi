/**
 * Conversation-scoped memory filtering.
 * Moved verbatim from `apps/companion/src/main/qq/qq-privacy.ts` so the
 * companion and the headless server share one implementation.
 */

/**
 * @typedef {{
 *   deleted?: boolean
 *   description?: string
 *   body?: string
 *   persona?: string
 *   scope?: string
 *   sourceConvo?: string
 * }} ScopedMemoryLike
 */

/**
 * @typedef {{
 *   convoKey: string
 *   ownerPriv: boolean
 * }} MemoryScope
 */

/**
 * Filter memory entries strictly by conversation scope.
 * - Owner private chat (`ownerPriv === true`): sees all non-deleted entries.
 * - Non-owner private / group chats: may ONLY read entries explicitly scoped
 *   to the same `convoKey` (via `persona` or `sourceConvo`) or marked `scope: 'public'`.
 *   Legacy unscoped `memory.json` entries and other private chats are excluded.
 *
 * @template {ScopedMemoryLike} T
 * @param {readonly T[]} entries
 * @param {MemoryScope} scope
 * @returns {T[]}
 */
export function filterMemoryEntriesForConvo(
  entries,
  scope,
) {
  const key = String(scope.convoKey || '').trim()
  return entries.filter((e) => {
    if (!e || e.deleted)
      return false
    if (!e.description && !e.body)
      return false
    if (scope.ownerPriv)
      return true
    if (String(e.scope ?? '').trim().toLowerCase() === 'public')
      return true
    if (!key)
      return false
    const origin = String(e.sourceConvo ?? e.persona ?? '').trim()
    return origin === key
  })
}
