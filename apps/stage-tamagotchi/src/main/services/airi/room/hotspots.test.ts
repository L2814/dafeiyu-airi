import { describe, expect, it } from 'vitest'

import { normalizeHotspotPayload } from './hotspots'

/**
 * The calibration page is the one writer that can silently misplace the room,
 * so the shape guard is worth its own tests rather than a happy-path assert.
 */
describe('normalizeHotspotPayload', () => {
  it('keeps a well-formed hotspot and derives its rect from the polygon', () => {
    const [spot] = normalizeHotspotPayload([
      { id: ' bed ', label: '床', poly: [[190, 285], [690, 285], [690, 620], [190, 620]] },
    ])
    expect(spot).toEqual({
      id: 'bed',
      label: '床',
      rect: [190, 285, 500, 335],
      poly: [[190, 285], [690, 285], [690, 620], [190, 620]],
    })
  })

  it('rounds fractional coordinates instead of storing sub-pixel noise', () => {
    const [spot] = normalizeHotspotPayload([{ id: 'lamp', label: '灯', poly: [[10.4, 20.6], [30.5, 20.2], [30.1, 40.9]] }])
    expect(spot.poly).toEqual([[10, 21], [31, 20], [30, 41]])
  })

  it('refuses anything that would put a drawer under the wrong furniture', () => {
    expect(() => normalizeHotspotPayload({})).toThrow(/list/)
    expect(() => normalizeHotspotPayload([{ label: '床', poly: [[0, 0], [1, 1], [2, 2]] }])).toThrow(/id/)
    expect(() => normalizeHotspotPayload([{ id: 'bed', poly: [[0, 0], [1, 1], [2, 2]] }])).toThrow(/label/)
    expect(() => normalizeHotspotPayload([{ id: 'bed', label: '床', poly: [[0, 0], [1, 1]] }])).toThrow(/three points/)
    expect(() => normalizeHotspotPayload([{ id: 'bed', label: '床', poly: [[0, 0], [1, Number.NaN], [2, 2]] }])).toThrow(/bad point/)
    expect(() => normalizeHotspotPayload([{ id: 'bed', label: '床', poly: [[0, 0], [1, '2'], [2, 2]] }])).toThrow(/bad point/)
  })

  it('does not care about extra fields the page happens to send', () => {
    const [spot] = normalizeHotspotPayload([{ id: 'desk', label: '书桌', rect: [0, 0, 1, 1], poly: [[5, 5], [9, 5], [9, 9]], extra: true }])
    expect(spot.rect).toEqual([5, 5, 4, 4])
    expect(spot).not.toHaveProperty('extra')
  })
})
