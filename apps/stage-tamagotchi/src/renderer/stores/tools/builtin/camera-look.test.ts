import { describe, expect, it } from 'vitest'

import { describeCameraError } from './camera-look'

describe('describeCameraError', () => {
  it('tells the model the human refused at the browser level', () => {
    expect(describeCameraError(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toContain('权限')
  })

  it('separates a missing camera from a busy one', () => {
    expect(describeCameraError(Object.assign(new Error('x'), { name: 'NotFoundError' }))).toContain('没有可用')
    expect(describeCameraError(Object.assign(new Error('x'), { name: 'NotReadableError' }))).toContain('占用')
  })

  it('reports a lens that opened but never produced a frame', () => {
    expect(describeCameraError(Object.assign(new Error('camera frame timeout'), { name: 'TimeoutError' }))).toContain('没出画面')
  })

  it('falls back to the message instead of throwing on unknown shapes', () => {
    expect(describeCameraError(new Error('boom'))).toContain('boom')
    expect(describeCameraError(undefined)).toContain('未知原因')
  })
})
