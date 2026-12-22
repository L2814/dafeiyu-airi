/**
 * The stretch of screen she is allowed to walk along.
 *
 * A pet that crosses the whole desktop is the thing people call "in the way", so the walk is
 * leashed to a stretch around wherever the person put her. The leash never escapes the track and
 * never collapses to a single point: a zero-width leash would have her vibrating in place.
 */
export interface PetLeash {
  minX: number
  maxX: number
}

export function leashBounds(centerX: number, reach: number, track: PetLeash, minWidth = 40): PetLeash {
  const minX = Math.max(track.minX, Math.min(centerX - reach, track.maxX - minWidth))
  const maxX = Math.min(track.maxX, Math.max(centerX + reach, minX + minWidth))
  return { minX, maxX }
}
