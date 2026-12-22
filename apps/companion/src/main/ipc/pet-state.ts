import { app } from 'electron'
import { join } from 'node:path'

import { airiProfileDir, readJsonFile, writeJsonAtomic } from './storage'

export interface CompanionPetBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface CompanionDisplayWorkArea {
  x: number
  y: number
  width: number
  height: number
}

export const COMPANION_PET_DEFAULT_SIZE = {
  width: 420,
  height: 560,
} as const

export const COMPANION_PET_LIMITS = {
  minWidth: 180,
  minHeight: 240,
  maxWidth: 960,
  maxHeight: 1280,
  aspectRatio: COMPANION_PET_DEFAULT_SIZE.width / COMPANION_PET_DEFAULT_SIZE.height,
} as const

export const COMPANION_PET_SIZE_PRESETS = [
  { label: '小', width: 260 },
  { label: '中', width: 420 },
  { label: '大', width: 560 },
  { label: '超大', width: 720 },
] as const

interface StoredPetState extends CompanionPetBounds {
  updatedAt?: string
}

let pendingBounds: CompanionPetBounds | null = null
let flushTimer: ReturnType<typeof setTimeout> | null = null

function clamp(value: number, low: number, high: number): number {
  if (high < low)
    return low
  return Math.min(high, Math.max(low, value))
}

export function petStateFilePath(): string {
  return join(airiProfileDir(), 'companion-pet-state.json')
}

function canPersistPetState(): boolean {
  try {
    const base = app.getPath('appData')
    return typeof base === 'string' && base.trim().length > 0
  }
  catch {
    return false
  }
}

export function normalizeCompanionPetSize(width: number): { width: number, height: number } {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : COMPANION_PET_DEFAULT_SIZE.width
  const w = clamp(Math.round(safeWidth), COMPANION_PET_LIMITS.minWidth, COMPANION_PET_LIMITS.maxWidth)
  const h = clamp(Math.round(w / COMPANION_PET_LIMITS.aspectRatio), COMPANION_PET_LIMITS.minHeight, COMPANION_PET_LIMITS.maxHeight)
  return { width: w, height: h }
}

/**
 * Clamp position into `workArea` so the character keeps enough visible body to drag & interact
 * cleanly while still allowing her feet or edge to hug screen corners. Keeps 3:4 aspect ratio if
 * max size exceeds monitor height.
 */
export function clampPetBoundsToWorkArea(
  bounds: CompanionPetBounds,
  workArea: CompanionDisplayWorkArea,
): CompanionPetBounds {
  let { width, height } = normalizeCompanionPetSize(bounds.width)
  const maxFitWidth = Math.max(COMPANION_PET_LIMITS.minWidth, workArea.width)
  const maxFitHeight = Math.max(COMPANION_PET_LIMITS.minHeight, workArea.height)
  if (height > maxFitHeight) {
    height = maxFitHeight
    width = clamp(Math.round(height * COMPANION_PET_LIMITS.aspectRatio), COMPANION_PET_LIMITS.minWidth, maxFitWidth)
  }
  if (width > maxFitWidth) {
    width = maxFitWidth
    height = clamp(Math.round(width / COMPANION_PET_LIMITS.aspectRatio), COMPANION_PET_LIMITS.minHeight, maxFitHeight)
  }

  const minX = workArea.x - Math.round(width * 0.45)
  const maxX = workArea.x + workArea.width - Math.round(width * 0.55)
  const minY = workArea.y - Math.round(height * 0.15)
  const maxY = workArea.y + workArea.height - Math.min(height, Math.max(80, Math.round(height * 0.35)))

  return {
    x: clamp(Math.round(bounds.x), minX, maxX),
    y: clamp(Math.round(bounds.y), minY, maxY),
    width,
    height,
  }
}

export function defaultCompanionPetBounds(
  workArea: CompanionDisplayWorkArea,
  size: { width: number, height: number } = COMPANION_PET_DEFAULT_SIZE,
): CompanionPetBounds {
  const normalized = normalizeCompanionPetSize(size.width)
  return clampPetBoundsToWorkArea(
    {
      x: workArea.x + workArea.width - normalized.width - 24,
      y: workArea.y + workArea.height - normalized.height - 24,
      width: normalized.width,
      height: normalized.height,
    },
    workArea,
  )
}

function pickNearestWorkArea(
  bounds: CompanionPetBounds,
  displays: readonly CompanionDisplayWorkArea[],
  primary: CompanionDisplayWorkArea,
): CompanionDisplayWorkArea {
  if (!displays.length)
    return primary
  const cx = bounds.x + bounds.width / 2
  const cy = bounds.y + bounds.height / 2
  for (const area of displays) {
    if (cx >= area.x && cx <= area.x + area.width && cy >= area.y && cy <= area.y + area.height)
      return area
  }
  let best = primary
  let bestDist = Infinity
  for (const area of displays) {
    const ax = area.x + area.width / 2
    const ay = area.y + area.height / 2
    const dist = Math.hypot(cx - ax, cy - ay)
    if (dist < bestDist) {
      bestDist = dist
      best = area
    }
  }
  return best
}

export function resolveInitialPetBounds(
  saved: Partial<CompanionPetBounds> | null | undefined,
  displays: readonly CompanionDisplayWorkArea[],
  primary: CompanionDisplayWorkArea,
): CompanionPetBounds {
  if (
    !saved
    || !Number.isFinite(saved.x)
    || !Number.isFinite(saved.y)
    || !Number.isFinite(saved.width)
    || !Number.isFinite(saved.height)
    || (saved.width as number) <= 0
    || (saved.height as number) <= 0
  ) {
    return defaultCompanionPetBounds(primary)
  }
  const candidate: CompanionPetBounds = {
    x: Number(saved.x),
    y: Number(saved.y),
    width: Number(saved.width),
    height: Number(saved.height),
  }
  const area = pickNearestWorkArea(candidate, displays, primary)
  return clampPetBoundsToWorkArea(candidate, area)
}

/** Resize from feet center (`bottom` + horizontal center stay anchored so she scales naturally on desktop). */
export function widthCompanionPetBounds(
  current: CompanionPetBounds,
  targetWidth: number,
  workArea?: CompanionDisplayWorkArea,
): CompanionPetBounds {
  const { width, height } = normalizeCompanionPetSize(targetWidth)
  const next: CompanionPetBounds = {
    x: Math.round(current.x + (current.width - width) / 2),
    y: Math.round(current.y + (current.height - height)),
    width,
    height,
  }
  return workArea ? clampPetBoundsToWorkArea(next, workArea) : next
}

export function scaleCompanionPetBounds(
  current: CompanionPetBounds,
  factor: number,
  workArea?: CompanionDisplayWorkArea,
): CompanionPetBounds {
  if (!Number.isFinite(factor) || factor <= 0)
    return current
  // Ensure at least +/- 14px step per wheel notch at small sizes so scaling never stalls on rounding.
  const rawWidth = Math.round(current.width * factor)
  const adjustedWidth = factor > 1 && rawWidth <= current.width
    ? current.width + 14
    : factor < 1 && rawWidth >= current.width
      ? current.width - 14
      : rawWidth
  return widthCompanionPetBounds(current, adjustedWidth, workArea)
}

export function loadSavedPetBounds(): CompanionPetBounds | null {
  if (!canPersistPetState())
    return null
  const raw = readJsonFile<Partial<StoredPetState> | null>(petStateFilePath(), null)
  if (!raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.y) || !Number.isFinite(raw.width) || !Number.isFinite(raw.height))
    return null
  return {
    x: Math.round(Number(raw.x)),
    y: Math.round(Number(raw.y)),
    width: Math.round(Number(raw.width)),
    height: Math.round(Number(raw.height)),
  }
}

export function savePetBoundsNow(bounds: CompanionPetBounds): void {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  pendingBounds = null
  if (!canPersistPetState())
    return
  const normalized = normalizeCompanionPetSize(bounds.width)
  writeJsonAtomic(petStateFilePath(), {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: normalized.width,
    height: normalized.height,
    updatedAt: new Date().toISOString(),
  } satisfies StoredPetState)
}

export function scheduleSavePetBounds(bounds: CompanionPetBounds, delayMs = 160): void {
  pendingBounds = { ...bounds }
  if (flushTimer)
    clearTimeout(flushTimer)
  flushTimer = setTimeout(() => {
    flushTimer = null
    if (pendingBounds)
      savePetBoundsNow(pendingBounds)
  }, delayMs)
}

export function flushScheduledPetBounds(): void {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (pendingBounds)
    savePetBoundsNow(pendingBounds)
}
