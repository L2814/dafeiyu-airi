/**
 * Where the person left her.
 *
 * The window position is the one piece of pet state that must survive a restart: a desktop pet that
 * teleports back into the screen corner every launch stops feeling like it lives there. Kept in a
 * small JSON file under `userData`, so it survives upgrades of the bundle and stays per-user.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface PetPosition {
  x: number
  y: number
}

export interface PetRect {
  x: number
  y: number
  width: number
  height: number
}

/** The last known position, or `null` for "no opinion" (missing file, broken JSON, garbage). */
export function readStoredPosition(file: string): PetPosition | null {
  try {
    return sanitizeStoredPosition(JSON.parse(readFileSync(file, 'utf8')))
  }
  catch {
    return null
  }
}

export function writeStoredPosition(file: string, position: PetPosition): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ x: Math.round(position.x), y: Math.round(position.y) }), 'utf8')
  }
  catch {
    // A read-only profile must not take the pet window down with it.
  }
}

export function sanitizeStoredPosition(raw: unknown): PetPosition | null {
  if (!raw || typeof raw !== 'object')
    return null
  const { x, y } = raw as { x?: unknown, y?: unknown }
  if (typeof x !== 'number' || typeof y !== 'number')
    return null
  if (!Number.isFinite(x) || !Number.isFinite(y))
    return null
  return { x: Math.round(x), y: Math.round(y) }
}

/** Is this spot still on a screen? Monitors get unplugged between sessions. */
export function isPositionOnScreen(position: PetPosition, displays: PetRect[], width: number, height: number): boolean {
  return displays.some((display) => {
    const withinX = position.x + width > display.x && position.x < display.x + display.width
    const withinY = position.y + height > display.y && position.y < display.y + display.height
    return withinX && withinY
  })
}

export function positionFilePath(userData: string): string {
  return join(userData, 'pet-position.json')
}
