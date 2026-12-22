import type { BlendshapeScore, GazeLandmark, GazePoint } from './eye-tracking-math'

import { describe, expect, it } from 'vitest'

import {
  clamp,
  computeBlendshapeGaze,
  computeFaceAnchor,
  computeIrisGaze,
  createGazeSmoothingState,
  fuseGaze,
  LEFT_IRIS,
  mapGazeToCursor,
  mirrorX,
  NOSE_TIP,
  resolveGazeTargetRect,
  RIGHT_IRIS,
  smoothGaze,
} from './eye-tracking-math'

/**
 * Builds the 478 point face mesh with both eyes at rest.
 *
 * The two eyes sit at image x 0.40..0.48 and 0.52..0.60 so the width is 0.08 and the height is
 * 0.01. `irisShift` moves both irises by the same normalized offset.
 */
function createFace(irisShift: GazePoint = { x: 0, y: 0 }): GazeLandmark[] {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))

  // Subject's right eye, on the image left.
  points[33] = { x: 0.40, y: 0.50 }
  points[133] = { x: 0.48, y: 0.50 }
  points[159] = { x: 0.44, y: 0.495 }
  points[145] = { x: 0.44, y: 0.505 }
  for (const id of RIGHT_IRIS)
    points[id] = { x: 0.44 + irisShift.x, y: 0.50 + irisShift.y }

  // Subject's left eye, on the image right.
  points[362] = { x: 0.52, y: 0.50 }
  points[263] = { x: 0.60, y: 0.50 }
  points[386] = { x: 0.56, y: 0.495 }
  points[374] = { x: 0.56, y: 0.505 }
  for (const id of LEFT_IRIS)
    points[id] = { x: 0.56 + irisShift.x, y: 0.50 + irisShift.y }

  points[NOSE_TIP] = { x: 0.50, y: 0.60 }
  return points
}

function blendshapeScores(overrides: Record<string, number>): BlendshapeScore[] {
  const names = [
    'eyeLookInLeft',
    'eyeLookInRight',
    'eyeLookOutLeft',
    'eyeLookOutRight',
    'eyeLookUpLeft',
    'eyeLookUpRight',
    'eyeLookDownLeft',
    'eyeLookDownRight',
  ]
  return names.map(categoryName => ({ categoryName, score: overrides[categoryName] ?? 0 }))
}

describe('eye-tracking-math', () => {
  describe('mirrorX', () => {
    it('flips the raw camera x axis into the user view', () => {
      expect(mirrorX(0.2)).toBeCloseTo(0.8)
      expect(mirrorX(0.8)).toBeCloseTo(0.2)
    })
  })

  describe('computeIrisGaze', () => {
    it('reports neutral gaze when both irises sit at the center of the eye opening', () => {
      const gaze = computeIrisGaze(createFace())

      expect(gaze?.x).toBeCloseTo(0)
      expect(gaze?.y).toBeCloseTo(0)
    })

    it('reports the user right when the iris moves toward the image left', () => {
      const gaze = computeIrisGaze(createFace({ x: -0.03, y: 0 }))

      expect(gaze?.x).toBeGreaterThan(0)
      expect(gaze?.x).toBeCloseTo(0.75)
    })

    it('reports the user left when the iris moves toward the image right', () => {
      const gaze = computeIrisGaze(createFace({ x: 0.03, y: 0 }))

      expect(gaze?.x).toBeLessThan(0)
      expect(gaze?.x).toBeCloseTo(-0.75)
    })

    it('uses the eyelid points for the vertical ratio', () => {
      const gaze = computeIrisGaze(createFace({ x: 0, y: -0.003 }))

      expect(gaze?.y).toBeGreaterThan(0)
      expect(gaze?.y).toBeCloseTo(0.6)
    })

    it('clamps a look beyond the eye opening to the unit range', () => {
      const gaze = computeIrisGaze(createFace({ x: -0.2, y: 0.05 }))

      expect(gaze?.x).toBe(1)
      expect(gaze?.y).toBe(-1)
    })

    it('drops the vertical ratio of an almost closed eye but keeps the horizontal one', () => {
      const points = createFace({ x: -0.03, y: 0 })
      points[159] = { x: 0.44, y: 0.5 }
      points[145] = { x: 0.44, y: 0.501 }
      points[386] = { x: 0.56, y: 0.5 }
      points[374] = { x: 0.56, y: 0.501 }

      const gaze = computeIrisGaze(points)

      expect(gaze?.y).toBe(0)
      expect(gaze?.x).toBeCloseTo(0.75)
    })

    it('returns null when a landmark is missing', () => {
      const points = createFace()
      delete (points as Array<GazeLandmark | undefined>)[33]

      expect(computeIrisGaze(points)).toBeNull()
    })
  })

  describe('computeBlendshapeGaze', () => {
    it('reads both outward right and inward left as the user right', () => {
      const gaze = computeBlendshapeGaze(blendshapeScores({
        eyeLookOutRight: 0.9,
        eyeLookInLeft: 0.9,
      }))

      expect(gaze?.x).toBeCloseTo(0.9)
      expect(gaze?.y).toBeCloseTo(0)
    })

    it('reads up and down categories on the same vertical axis', () => {
      const gaze = computeBlendshapeGaze(blendshapeScores({
        eyeLookUpLeft: 0.6,
        eyeLookUpRight: 0.6,
        eyeLookDownLeft: 0.2,
        eyeLookDownRight: 0.2,
      }))

      expect(gaze?.y).toBeCloseTo(0.4)
      expect(gaze?.x).toBeCloseTo(0)
    })

    it('returns null when no eye look category exists', () => {
      const gaze = computeBlendshapeGaze([{ categoryName: 'jawOpen', score: 0.5 }])

      expect(gaze).toBeNull()
    })
  })

  describe('fuseGaze', () => {
    it('returns neutral gaze when both sources are missing', () => {
      expect(fuseGaze(null, null)).toEqual({ x: 0, y: 0 })
    })

    it('uses the iris measurement when blendshapes are missing', () => {
      expect(fuseGaze({ x: 0.4, y: 0.2 }, null)).toEqual({ x: 0.4, y: 0.2 })
    })

    it('uses the blendshape measurement when the iris measurement is missing', () => {
      expect(fuseGaze(null, { x: -0.4, y: 0.2 })).toEqual({ x: -0.4, y: 0.2 })
    })

    it('blends both sources by the iris weight', () => {
      const gaze = fuseGaze({ x: 1, y: 0 }, { x: -1, y: 1 }, 0.55)

      expect(gaze.x).toBeCloseTo(0.1)
      expect(gaze.y).toBeCloseTo(0.45)
    })
  })

  describe('smoothGaze', () => {
    it('starts at the target instead of drifting in from zero', () => {
      const state = smoothGaze(createGazeSmoothingState(), { x: 0.3, y: -0.2 }, 1 / 15)

      expect(state.x).toBeCloseTo(0.3)
      expect(state.y).toBeCloseTo(-0.2)
    })

    it('holds the cursor when camera jitter stays inside the deadzone', () => {
      const settled = smoothGaze(createGazeSmoothingState(), { x: 0.5, y: 0.5 }, 1 / 15)
      const jittered = smoothGaze(settled, { x: 0.52, y: 0.48 }, 1 / 15)

      expect(jittered.x).toBeCloseTo(settled.x)
      expect(jittered.y).toBeCloseTo(settled.y)
    })

    it('moves toward a look past the deadzone', () => {
      const settled = smoothGaze(createGazeSmoothingState(), { x: 0.5, y: 0.5 }, 1 / 15)
      const moved = smoothGaze(settled, { x: 0.7, y: 0.5 }, 1 / 15)

      expect(moved.x).toBeGreaterThan(settled.x)
      expect(moved.x).toBeLessThan(0.7)
    })

    it('reaches a fast look sooner than a slow drift of the same size', () => {
      const settled = smoothGaze(createGazeSmoothingState(), { x: 0.5, y: 0.5 }, 1 / 15)
      const fast = smoothGaze(settled, { x: 0.7, y: 0.5 }, 0.02)
      const slow = smoothGaze(settled, { x: 0.7, y: 0.5 }, 0.2)

      expect(fast.x - settled.x).toBeGreaterThan(slow.x - settled.x)
    })

    it('keeps the blend factor inside the configured range', () => {
      const settled = smoothGaze(createGazeSmoothingState(), { x: 0.5, y: 0.5 }, 1 / 15)
      const nudged = smoothGaze(settled, { x: 0.54, y: 0.5 }, 1 / 15, { minAlpha: 0.1, maxAlpha: 0.5 })

      expect(nudged.x - settled.x).toBeGreaterThan(0)
      expect(nudged.x - settled.x).toBeLessThanOrEqual((0.54 - 0.5 - 0.035) * 0.5)
    })
  })

  describe('computeFaceAnchor', () => {
    it('mirrors the face center into the user view by default', () => {
      const points = createFace()
      points[NOSE_TIP] = { x: 0.3, y: 0.6 }
      for (const id of RIGHT_IRIS)
        points[id] = { x: 0.24, y: 0.5 }
      for (const id of LEFT_IRIS)
        points[id] = { x: 0.36, y: 0.5 }

      const anchor = computeFaceAnchor(points)

      expect(anchor?.x).toBeCloseTo(0.7)
      expect(anchor?.y).toBeCloseTo(0.5333, 3)
    })

    it('keeps the raw image axis when mirror is off', () => {
      const points = createFace()
      points[NOSE_TIP] = { x: 0.3, y: 0.6 }
      for (const id of RIGHT_IRIS)
        points[id] = { x: 0.24, y: 0.5 }
      for (const id of LEFT_IRIS)
        points[id] = { x: 0.36, y: 0.5 }

      const anchor = computeFaceAnchor(points, { mirror: false })

      expect(anchor?.x).toBeCloseTo(0.3)
    })

    it('returns null without the nose landmark', () => {
      const points = createFace()
      delete (points as Array<GazeLandmark | undefined>)[NOSE_TIP]

      expect(computeFaceAnchor(points)).toBeNull()
    })
  })

  describe('mapGazeToCursor', () => {
    it('maps the face anchor to the viewport center without gaze', () => {
      const cursor = mapGazeToCursor({
        anchor: { x: 0.5, y: 0.5 },
        gaze: { x: 0, y: 0 },
        viewportWidth: 1000,
        viewportHeight: 500,
      })

      expect(cursor.x).toBe(500)
      expect(cursor.y).toBe(250)
    })

    it('moves the cursor to the user right for a right gaze', () => {
      const cursor = mapGazeToCursor({
        anchor: { x: 0.5, y: 0.5 },
        gaze: { x: 1, y: 0 },
        viewportWidth: 1000,
        viewportHeight: 500,
      })

      expect(cursor.x).toBe(720)
      expect(cursor.y).toBe(250)
    })

    it('moves the cursor up for an upward gaze', () => {
      const cursor = mapGazeToCursor({
        anchor: { x: 0.5, y: 0.5 },
        gaze: { x: 0, y: 1 },
        viewportWidth: 1000,
        viewportHeight: 500,
      })

      expect(cursor.y).toBe(160)
    })

    it('clamps the cursor to the viewport edges', () => {
      const cursor = mapGazeToCursor({
        anchor: { x: 0.98, y: 0.02 },
        gaze: { x: 1, y: 1 },
        viewportWidth: 1000,
        viewportHeight: 500,
      })

      expect(cursor.x).toBe(1000)
      expect(cursor.y).toBe(0)
    })

    it('keeps the cursor inside the viewport for the opposite corner', () => {
      const cursor = mapGazeToCursor({
        anchor: { x: 0.02, y: 0.98 },
        gaze: { x: -1, y: -1 },
        viewportWidth: 1000,
        viewportHeight: 500,
      })

      expect(cursor.x).toBe(0)
      expect(cursor.y).toBe(500)
    })

    it('maps the gaze into the live stage rect so a small picture-in-picture stage keeps its range', () => {
      const rect = { left: 20, top: 80, width: 224, height: 240 }
      const left = mapGazeToCursor({ anchor: { x: 0.2, y: 0.5 }, gaze: { x: 0, y: 0 }, viewportWidth: 1180, viewportHeight: 780, rect })
      const center = mapGazeToCursor({ anchor: { x: 0.5, y: 0.5 }, gaze: { x: 0, y: 0 }, viewportWidth: 1180, viewportHeight: 780, rect })
      const right = mapGazeToCursor({ anchor: { x: 0.8, y: 0.5 }, gaze: { x: 0, y: 0 }, viewportWidth: 1180, viewportHeight: 780, rect })

      expect(left.x).toBe(65)
      expect(center.x).toBe(132)
      expect(right.x).toBe(199)
      expect(left.x).toBeLessThan(center.x)
      expect(center.x).toBeLessThan(right.x)
    })

    it('keeps a rect cursor inside the live stage for extreme gaze', () => {
      const rect = { left: 20, top: 80, width: 224, height: 240 }
      const cursor = mapGazeToCursor({
        anchor: { x: 0.98, y: 0.02 },
        gaze: { x: 1, y: 1 },
        viewportWidth: 1180,
        viewportHeight: 780,
        rect,
      })

      expect(cursor).toEqual({ x: 244, y: 80 })
    })
  })

  describe('resolveGazeTargetRect', () => {
    function canvasWith(left: number, top: number, width: number, height: number) {
      return { getBoundingClientRect: () => ({ left, top, width, height }) }
    }
    function stageWith(canvases: Array<ReturnType<typeof canvasWith>>) {
      return { querySelectorAll: () => canvases }
    }

    it('maps normal mode into the canvas rect, not the padded outer container', () => {
      const rect = resolveGazeTargetRect(stageWith([canvasWith(40, 28, 1100, 724)]))
      expect(rect).toEqual({ left: 40, top: 28, width: 1100, height: 724 })

      const cursor = mapGazeToCursor({
        anchor: { x: 0.3, y: 0.2 },
        gaze: { x: 0, y: 0 },
        viewportWidth: 1180,
        viewportHeight: 780,
        rect: rect ?? undefined,
      })
      expect(cursor).toEqual({ x: 370, y: 173 })
      expect(cursor).not.toEqual({ x: 354, y: 156 })
    })

    it('keeps picture-in-picture focus inside a transformed canvas rect', () => {
      // The PiP outer box sits at the bottom left and the inner wrapper scales the canvas.
      const rect = resolveGazeTargetRect(stageWith([canvasWith(58.2, 734.4, 130.8, 168.5)]))
      expect(rect).not.toBeNull()

      const cursor = mapGazeToCursor({
        anchor: { x: 0.2, y: 0.8 },
        gaze: { x: 0, y: 0 },
        viewportWidth: 1180,
        viewportHeight: 780,
        rect: rect ?? undefined,
      })
      expect(cursor).toEqual({ x: 84, y: 869 })
      expect(cursor.x).toBeGreaterThanOrEqual(rect!.left)
      expect(cursor.x).toBeLessThanOrEqual(rect!.left + rect!.width)
      expect(cursor.y).toBeGreaterThanOrEqual(rect!.top)
      expect(cursor.y).toBeLessThanOrEqual(rect!.top + rect!.height)
      expect(cursor).not.toEqual({ x: 65, y: 890 })
    })

    it('follows the scaled and translated canvas rect', () => {
      const rect = resolveGazeTargetRect(stageWith([canvasWith(120, 95, 660, 880)]))
      const cursor = mapGazeToCursor({
        anchor: { x: 0.7, y: 0.3 },
        gaze: { x: 0, y: 0 },
        viewportWidth: 1180,
        viewportHeight: 780,
        rect: rect ?? undefined,
      })
      expect(cursor).toEqual({ x: 582, y: 359 })
      expect(cursor).not.toEqual({ x: 844, y: 270 })
    })

    it('picks the largest visible canvas and falls back to the viewport when none is drawn', () => {
      const rect = resolveGazeTargetRect(stageWith([
        canvasWith(0, 0, 0, 0),
        canvasWith(0, 0, 100, 100),
        canvasWith(40, 28, 1100, 724),
      ]))
      expect(rect).toEqual({ left: 40, top: 28, width: 1100, height: 724 })

      expect(resolveGazeTargetRect(stageWith([canvasWith(0, 0, 0, 0)]))).toBeNull()
      expect(resolveGazeTargetRect(null)).toBeNull()
      const fallback = mapGazeToCursor({
        anchor: { x: 0.5, y: 0.5 },
        gaze: { x: 0, y: 0 },
        viewportWidth: 1180,
        viewportHeight: 780,
      })
      expect(fallback).toEqual({ x: 590, y: 390 })
    })
  })

  describe('clamp', () => {
    it('bounds values on both sides', () => {
      expect(clamp(-2, 0, 1)).toBe(0)
      expect(clamp(2, 0, 1)).toBe(1)
      expect(clamp(0.5, 0, 1)).toBe(0.5)
    })
  })
})
