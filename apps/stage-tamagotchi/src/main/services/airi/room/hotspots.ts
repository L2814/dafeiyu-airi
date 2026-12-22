export interface RoomHotspot {
  id: string
  label: string
  rect: [number, number, number, number]
  poly: Array<[number, number]>
}

/**
 * Narrow the wire format before it reaches disk.
 *
 * The calibration page is the only writer that can silently misplace the room: a
 * hotspot that lands 200px off opens the wrong drawer and nobody notices until
 * they click the lamp and read about the bed. Refusing the save is cheap; a
 * wrong room that still looks right is not.
 *
 * `rect` is always derived here and never trusted from the client — the tooltip
 * and hit tests read it, so it must agree with the polygon by construction.
 */
export function normalizeHotspotPayload(raw: unknown): RoomHotspot[] {
  if (!Array.isArray(raw))
    throw new TypeError('hotspots must be a list')
  return raw.map((item) => {
    const spot = (item ?? {}) as { id?: unknown, label?: unknown, poly?: unknown }
    if (typeof spot.id !== 'string' || !spot.id.trim())
      throw new TypeError('every hotspot needs an id')
    if (typeof spot.label !== 'string' || !spot.label.trim())
      throw new TypeError(`hotspot ${spot.id} needs a label`)
    const points = (Array.isArray(spot.poly) ? spot.poly : []).map((point) => {
      const [x, y] = (Array.isArray(point) ? point : []) as [unknown, unknown]
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y))
        throw new TypeError(`hotspot ${spot.id} has a bad point`)
      return [Math.round(x), Math.round(y)] as [number, number]
    })
    if (points.length < 3)
      throw new TypeError(`hotspot ${spot.id} needs at least three points`)
    const xs = points.map(([x]) => x)
    const ys = points.map(([, y]) => y)
    const left = Math.min(...xs)
    const top = Math.min(...ys)
    return {
      id: spot.id.trim(),
      label: spot.label,
      rect: [left, top, Math.max(...xs) - left, Math.max(...ys) - top] as [number, number, number, number],
      poly: points,
    }
  })
}
