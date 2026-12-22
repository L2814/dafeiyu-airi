import { describe, expect, it } from 'vitest'
import { climbEntry, ledgeOf, parseForeground, parseWindowRect } from './pet-ledge'

const pet = { width: 320, height: 420 }
const screen = { x: 0, y: 0, width: 2560, height: 1440 }

describe('ledges', () => {
  it('parses the probe output', () => {
    expect(parseWindowRect('100,200,800,600\n')).toEqual({ x: 100, y: 200, width: 800, height: 600 })
    expect(parseWindowRect('1,2,3')).toBeNull()
    expect(parseWindowRect('a,b,c,d')).toBeNull()
    expect(parseWindowRect('10,20,0,600')).toBeNull()
  })

  it('turns a window into the stretch of its top edge she can stand on', () => {
    const ledge = ledgeOf({ x: 100, y: 400, width: 1200, height: 700 }, pet, screen)
    expect(ledge).toEqual({ minX: 100, maxX: 980, y: -20 })
  })

  it('ignores windows that are too narrow to stand on', () => {
    expect(ledgeOf({ x: 100, y: 400, width: 340, height: 700 }, pet, screen)).toBeNull()
  })

  it('ignores the taskbar and anything already at the top of the screen', () => {
    expect(ledgeOf({ x: 0, y: 0, width: 2560, height: 60 }, pet, screen)).toBeNull()
    expect(ledgeOf({ x: 100, y: 20, width: 1200, height: 700 }, pet, screen)).toBeNull()
  })

  it('ignores a window whose bottom is under her feet', () => {
    expect(ledgeOf({ x: 100, y: 1300, width: 1200, height: 700 }, pet, screen)).toBeNull()
  })

  it('clamps the ledge to the screen', () => {
    const ledge = ledgeOf({ x: -200, y: 300, width: 900, height: 400 }, pet, screen)
    expect(ledge?.minX).toBe(0)
  })

  it('picks an entry point strictly inside the ledge', () => {
    const ledge = { minX: 200, maxX: 900, y: 100 }
    for (const value of [0, 0.5, 0.999]) {
      const entry = climbEntry(ledge, () => value)
      expect(entry).toBeGreaterThanOrEqual(ledge.minX)
      expect(entry).toBeLessThanOrEqual(ledge.maxX)
    }
  })
})

const CRLF = String.fromCharCode(13) + String.fromCharCode(10)

describe('parseForeground', () => {
  it('reads the handle and title from the first probe line', () => {
    expect(parseForeground('265412|Chat' + CRLF + '280,789,443,603')).toEqual({ hwnd: '265412', title: 'Chat' })

  })

  it('tolerates an empty title and ignores the rectangle line', () => {
    expect(parseForeground('12|' + CRLF + '0,0,800,600')).toEqual({ hwnd: '12', title: '' })
  })

  it('refuses a line that is not a handle', () => {
    expect(parseForeground('nonsense|x')).toBeNull()
    expect(parseForeground('')).toBeNull()
  })
})
