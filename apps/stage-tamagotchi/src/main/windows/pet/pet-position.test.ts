import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isPositionOnScreen, positionFilePath, readStoredPosition, sanitizeStoredPosition, writeStoredPosition } from './pet-position'

function tempFile() {
  return join(mkdtempSync(join(tmpdir(), 'pet-position-')), 'nested', 'pet-position.json')
}

describe('pet position memory', () => {
  it('round-trips a position', () => {
    const file = tempFile()
    writeStoredPosition(file, { x: 1234, y: 567 })
    expect(readStoredPosition(file)).toEqual({ x: 1234, y: 567 })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ x: 1234, y: 567 })
  })

  it('rounds sub-pixel positions, because the window does not have half pixels', () => {
    const file = tempFile()
    writeStoredPosition(file, { x: 10.6, y: 20.4 })
    expect(readStoredPosition(file)).toEqual({ x: 11, y: 20 })
  })

  it('treats a missing file as "no opinion"', () => {
    expect(readStoredPosition(tempFile())).toBeNull()
  })

  it('treats broken JSON as "no opinion" instead of throwing', () => {
    const file = tempFile()
    writeStoredPosition(file, { x: 1, y: 1 })
    writeFileSync(file, '{ this is not json', 'utf8')
    expect(readStoredPosition(file)).toBeNull()
  })

  it('rejects garbage shapes', () => {
    expect(sanitizeStoredPosition(null)).toBeNull()
    expect(sanitizeStoredPosition({ x: '10', y: 3 })).toBeNull()
    expect(sanitizeStoredPosition({ x: Number.NaN, y: 3 })).toBeNull()
    expect(sanitizeStoredPosition({ y: 3 })).toBeNull()
  })

  it('drops a spot on a monitor that is no longer plugged in', () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1080 }
    expect(isPositionOnScreen({ x: 100, y: 100 }, [primary], 320, 420)).toBe(true)
    expect(isPositionOnScreen({ x: 5000, y: 100 }, [primary], 320, 420)).toBe(false)
    expect(isPositionOnScreen({ x: 1900, y: 1000 }, [primary], 320, 420)).toBe(true)
    expect(isPositionOnScreen({ x: -400, y: 100 }, [primary], 320, 420)).toBe(false)
  })

  it('keeps the file next to the other per-user state', () => {
    expect(positionFilePath('C:/state')).toBe(join('C:/state', 'pet-position.json'))
  })
})
