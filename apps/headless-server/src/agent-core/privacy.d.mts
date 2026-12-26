export interface ScopedMemoryLike {
  deleted?: boolean
  description?: string
  body?: string
  persona?: string
  scope?: string
  sourceConvo?: string
}

export interface MemoryScope {
  convoKey: string
  ownerPriv: boolean
}

export function filterMemoryEntriesForConvo<T extends ScopedMemoryLike>(
  entries: readonly T[],
  scope: MemoryScope,
): T[]
