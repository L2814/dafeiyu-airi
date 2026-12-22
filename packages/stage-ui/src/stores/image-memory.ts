import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { dhashOfImageUrl } from '../utils/image-dhash'

export interface ImageMemoryEntry {
  h: string
  d: string
  n: number
  at: number
  kind: string
}

export interface ImageMemoryStoreData {
  entries: ImageMemoryEntry[]
}

/** The bridge caps the gallery so a chatty camera cannot grow it forever. */
export const DEFAULT_MAX_ENTRIES = 5000

export function clampDescription(text: unknown): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
}

export function normalizeImageMemory(raw: unknown): ImageMemoryStoreData {
  const source = raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown[] }).entries)
    ? (raw as { entries: unknown[] }).entries
    : []
  const entries: ImageMemoryEntry[] = []
  const seen = new Set<string>()
  for (const item of source) {
    const entry = item as Record<string, unknown> | null | undefined
    const h = String(entry?.h ?? '').trim().toLowerCase()
    const d = clampDescription(entry?.d)
    if (!h || !d || seen.has(h))
      continue
    seen.add(h)
    entries.push({
      h,
      d,
      n: Math.max(0, Math.trunc(Number(entry?.n) || 0)),
      at: Number(entry?.at) || 0,
      kind: String(entry?.kind ?? 'image'),
    })
  }
  return { entries }
}

/** How many of the 64 bits differ. A malformed pair counts as maximally different. */
export function hammingHex(a: string, b: string): number {
  const left = String(a ?? '').trim().toLowerCase()
  const right = String(b ?? '').trim().toLowerCase()
  if (left.length !== 16 || right.length !== 16)
    return Number.POSITIVE_INFINITY
  let distance = 0
  for (let i = 0; i < 16; i += 1) {
    let xor = Number.parseInt(left[i], 16) ^ Number.parseInt(right[i], 16)
    while (xor) {
      distance += xor & 1
      xor >>= 1
    }
  }
  return distance
}

/**
 * The closest picture we already know, if it is close enough.
 *
 * Returns the entry; the caller decides whether to count the sighting.
 */
export function findImageMemory(
  store: unknown,
  hash: string,
  { maxDistance = 6 }: { maxDistance?: number } = {},
): ImageMemoryEntry | undefined {
  const h = String(hash ?? '').trim().toLowerCase()
  if (!h)
    return undefined
  let best: ImageMemoryEntry | undefined
  let bestDistance = Number.POSITIVE_INFINITY
  for (const entry of normalizeImageMemory(store).entries) {
    const distance = hammingHex(entry.h, h)
    if (distance < bestDistance) {
      best = entry
      bestDistance = distance
    }
  }
  return best && bestDistance <= maxDistance ? best : undefined
}

/**
 * Files a picture, or bumps the sighting count of the copy we already had.
 */
export function rememberImage(
  store: unknown,
  { hash, description, kind = 'image' }: { hash: string, description: string, kind?: string },
  { maxEntries = DEFAULT_MAX_ENTRIES, now = Date.now() }: { maxEntries?: number, now?: number } = {},
): ImageMemoryStoreData {
  const h = String(hash ?? '').trim().toLowerCase()
  const d = clampDescription(description)
  if (h.length !== 16 || !d)
    return normalizeImageMemory(store)
  const memory = normalizeImageMemory(store)
  const existing = memory.entries.find(entry => entry.h === h)
  if (existing) {
    existing.n += 1
    existing.at = now
    return memory
  }
  memory.entries.push({ h, d, n: 1, at: now, kind })
  if (memory.entries.length > maxEntries)
    memory.entries.splice(0, memory.entries.length - maxEntries)
  return memory
}

/** The line the bridge put in front of a remembered picture, in Chinese like the rest. */
export function imageMemoryLine(label: string, entry?: Partial<ImageMemoryEntry>): string {
  const text = clampDescription(entry?.d)
  if (!text)
    return ''
  const hits = Number(entry?.n) || 0
  return `${String(label ?? '').trim() || '这张图'} 是她图库里见过的老图${hits > 1 ? `（已见过 ${hits} 次）` : ''}，凭内容比对认出来的：${text}`
}

/**
 * The gallery of pictures she has already looked at.
 *
 * Same idea as the QQ bridge's `state/image-memory.json`: describe a picture once, then recognise
 * it again by content and reuse the words. Here the entries live in localStorage, because the
 * renderer is the only place that can draw a picture onto a canvas and hash it.
 */
export const useImageMemoryStore = defineStore('image-memory', () => {
  const store = useLocalStorage<ImageMemoryStoreData>('memory/images', { entries: [] }, { listenToStorageChanges: true })
  const enabled = useLocalStorage('settings/memory/images', true)
  const entries = computed(() => normalizeImageMemory(store.value).entries)
  const size = computed(() => entries.value.length)

  /**
   * The description of a picture we have seen before, ready to put in front of her.
   *
   * Returns `undefined` when the picture is new, when memory is off, or when the canvas cannot
   * read it — the caller then pays for a vision call, which is the old behaviour.
   */
  async function recall(url: string, label = '这张图'): Promise<string | undefined> {
    if (!enabled.value)
      return undefined
    const hash = await dhashOfImageUrl(url)
    if (!hash)
      return undefined
    const hit = findImageMemory(store.value, hash)
    if (!hit)
      return undefined
    store.value = rememberImage(store.value, {
      hash: hit.h,
      description: hit.d,
      kind: hit.kind,
    })
    return imageMemoryLine(label, hit) || undefined
  }

  /** Files what the vision model just said about a picture. Returns false when it could not hash. */
  async function remember(url: string, description: string, kind = 'image'): Promise<boolean> {
    if (!enabled.value || !description)
      return false
    const hash = await dhashOfImageUrl(url)
    if (!hash)
      return false
    store.value = rememberImage(store.value, {
      hash,
      description,
      kind,
    })
    return true
  }

  function forget() {
    store.value = { entries: [] }
  }

  return {
    enabled,
    entries,
    size,
    recall,
    remember,
    forget,
  }
})
