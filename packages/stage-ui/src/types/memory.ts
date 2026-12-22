/** A long-term memory fact stored in IndexedDB and synced with QQ snapshots. */
export interface MemoryEntry {
  id: string
  description: string
  body: string
  persona?: string
  updatedAt: number
  category?: string
  importance?: number
  decayExempt?: boolean
  keywords?: string[]
  feeling?: string
  saidAt?: string
}

/** Input payload passed to `memoryRepo.write()`. */
export interface MemoryWrite {
  id?: string
  description: string
  body: string
  category?: string
  importance?: number
  decayExempt?: boolean
  keywords?: string[]
  feeling?: string
  saidAt?: string
}
