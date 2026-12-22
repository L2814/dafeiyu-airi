/**
 * How big she is.
 *
 * A desktop character is not a document: the size has to be adjustable in small steps while
 * her feet stay where they are, or every resize walks her through the taskbar. The bounds
 * maths lives here, away from Electron, so it can be tested without a window.
 */
export interface PetBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Small enough to be a paperweight, big enough that the model is not a smear. The upper
 * bound is a portrait that still fits on a 1080p screen with room to drag.
 */
export const PET_SIZE_LIMITS = {
  minWidth: 240,
  minHeight: 360,
  maxWidth: 900,
  maxHeight: 1400,
} as const

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value))
}

/** Keeps the bottom edge fixed and the horizontal centre fixed: she grows upwards from her feet. */
function anchored(bounds: PetBounds, width: number, height: number): PetBounds {
  return {
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: Math.round(bounds.y + (bounds.height - height)),
    width,
    height,
  }
}

/** One step of the wheel. `factor` above 1 makes her bigger; the aspect ratio is preserved. */
export function scaleBounds(bounds: PetBounds, factor: number): PetBounds {
  if (!Number.isFinite(factor) || factor <= 0)
    return bounds
  const width = clamp(Math.round(bounds.width * factor), PET_SIZE_LIMITS.minWidth, PET_SIZE_LIMITS.maxWidth)
  const height = clamp(Math.round(bounds.height * factor), PET_SIZE_LIMITS.minHeight, PET_SIZE_LIMITS.maxHeight)
  if (width === bounds.width && height === bounds.height)
    return bounds
  return anchored(bounds, width, height)
}

/** For a slider or a preset: a width, with the height following at the current ratio. */
export function boundsForWidth(bounds: PetBounds, targetWidth: number): PetBounds {
  if (!Number.isFinite(targetWidth) || targetWidth <= 0 || bounds.width <= 0)
    return bounds
  const width = clamp(Math.round(targetWidth), PET_SIZE_LIMITS.minWidth, PET_SIZE_LIMITS.maxWidth)
  const height = clamp(
    Math.round((width / bounds.width) * bounds.height),
    PET_SIZE_LIMITS.minHeight,
    PET_SIZE_LIMITS.maxHeight,
  )
  if (width === bounds.width && height === bounds.height)
    return bounds
  return anchored(bounds, width, height)
}
