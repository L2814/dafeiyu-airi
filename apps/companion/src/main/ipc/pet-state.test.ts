import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '' },
}))

import {
  COMPANION_PET_DEFAULT_SIZE,
  COMPANION_PET_LIMITS,
  type CompanionPetBounds,
  defaultCompanionPetBounds,
  resolveInitialPetBounds,
  scaleCompanionPetBounds,
  widthCompanionPetBounds,
} from './pet-state'

describe('companion pet position & zoom persistence helpers', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 }

  it('defaults to bottom-right when no saved bounds exist, and restores dragged position + zoomed size', () => {
    const fallback = resolveInitialPetBounds(null, [primary], primary)
    expect(fallback).toEqual(defaultCompanionPetBounds(primary))

    const saved = { x: 240, y: 180, width: 560, height: 747 }
    const restored = resolveInitialPetBounds(saved, [primary], primary)
    expect(restored).toEqual(saved)
  })

  it('clamps restored position cleanly onto an active display if an old monitor disappeared', () => {
    const offscreen = { x: 4200, y: -300, width: 320, height: 427 }
    const restored = resolveInitialPetBounds(offscreen, [primary], primary)

    expect(restored.x).toBeLessThanOrEqual(primary.width)
    expect(restored.x).toBeGreaterThanOrEqual(primary.x - restored.width)
    expect(restored.y).toBeGreaterThanOrEqual(primary.y - Math.round(restored.height * 0.2))
    expect(restored.width).toBe(320)
    expect(restored.height).toBe(427)
  })

  it('scales proportionally around feet anchor between min and max limits without drift', () => {
    let box: CompanionPetBounds = { x: 800, y: 400, ...COMPANION_PET_DEFAULT_SIZE }
    const grown = scaleCompanionPetBounds(box, 1.12, primary)
    expect(grown.width).toBeGreaterThan(box.width)
    expect(grown.height).toBe(Math.round(grown.width / COMPANION_PET_LIMITS.aspectRatio))
    expect(grown.y + grown.height).toBe(box.y + box.height)

    // Repeated shrink hits minWidth=180 cleanly preserving 3:4 aspect ratio.
    box = widthCompanionPetBounds(box, 10, primary)
    expect(box.width).toBe(COMPANION_PET_LIMITS.minWidth)
    expect(box.height).toBe(COMPANION_PET_LIMITS.minHeight)

    const maxBox = widthCompanionPetBounds(box, 9999, primary)
    expect(maxBox.height).toBe(1040)
    expect(maxBox.width).toBe(Math.round(1040 * COMPANION_PET_LIMITS.aspectRatio))
  })
})
