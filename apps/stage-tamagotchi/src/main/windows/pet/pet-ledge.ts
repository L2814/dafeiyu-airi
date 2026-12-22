/**
 * Ledges: the top edge of whatever window the person is using.
 *
 * Coopanion's pet is drawn on a stage it knows the geometry of; a desktop pet does not have that
 * luxury, so the ledge is discovered from the foreground window. Everything here is pure except the
 * probe, which is passed in — the window rectangle comes from the OS.
 */

import type { PetRect } from './pet-position'

export interface ScreenLedge {
  /** Left edge of the walkable stretch, already shrunk by the pet's width. */
  minX: number
  maxX: number
  /** Where the window's top-left corner sits so that she stands on the window's top edge. */
  y: number
}

/** `"left,top,width,height"` from the OS probe, or `null` when the line is not four numbers. */
export function parseWindowRect(stdout: string): PetRect | null {
  const parts = stdout.trim().split(',').map(part => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some(value => !Number.isFinite(value)))
    return null
  const [x, y, width, height] = parts as [number, number, number, number]
  if (width <= 0 || height <= 0)
    return null
  return { x, y, width, height }
}

/**
 * A window qualifies as a perch when it is big enough to stand on and its top edge is somewhere she
 * can reach without covering the title bar of something full-screen. The taskbar and the desktop
 * itself are excluded by the caller (they report no title).
 */
export function ledgeOf(rect: PetRect, pet: { width: number, height: number }, screen: { x: number, y: number, width: number, height: number }): ScreenLedge | null {
  if (rect.width < pet.width + 80 || rect.height < 120)
    return null
  const top = rect.y
  if (top < screen.y + 40)
    return null
  if (top > screen.y + screen.height - pet.height - 40)
    return null
  const minX = Math.max(screen.x, rect.x)
  const maxX = Math.min(screen.x + screen.width - pet.width, rect.x + rect.width - pet.width)
  if (maxX - minX < 40)
    return null
  return { minX, maxX, y: top - pet.height }
}

/** A point inside the ledge she can aim at when she decides to climb. */
export function climbEntry(ledge: ScreenLedge, random: () => number): number {
  const span = ledge.maxX - ledge.minX
  return Math.round(ledge.minX + span * (0.15 + random() * 0.7))
}

/**
 * The first line of the probe output is `<hwnd>|<title>`; the second is the rectangle. Split here so
 * the roam loop only has to care about numbers.
 */
export function parseForeground(stdout: string): { hwnd: string, title: string } | null {
  const [first] = stdout.trim().split(/\r?\n/)
  if (!first)
    return null
  const bar = first.indexOf('|')
  if (bar <= 0)
    return null
  const hwnd = first.slice(0, bar).trim()
  const title = first.slice(bar + 1).trim()
  if (!/^\d+$/.test(hwnd))
    return null
  return { hwnd, title }
}
