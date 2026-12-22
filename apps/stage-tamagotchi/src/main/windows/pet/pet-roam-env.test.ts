import { describe, expect, it } from 'vitest'

import { resolvePetRoam } from './pet-roam-env'

describe('resolvePetRoam', () => {
  it('parks her when neither switch is set', () => {
    expect(resolvePetRoam({})).toBe(false)
  })

  it('lets her walk when AIRI_PET_ROAM is set', () => {
    expect(resolvePetRoam({ AIRI_PET_ROAM: '1' })).toBe(true)
    expect(resolvePetRoam({ AIRI_PET_ROAM: 'true' })).toBe(true)
  })

  it('parks her when AIRI_PET_NO_ROAM is set, even with AIRI_PET_ROAM set too', () => {
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: '1' })).toBe(false)
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: '1', AIRI_PET_ROAM: '1' })).toBe(false)
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: 'true', AIRI_PET_ROAM: 'true' })).toBe(false)
  })

  it('accepts the switch values in any case', () => {
    expect(resolvePetRoam({ AIRI_PET_ROAM: 'TRUE' })).toBe(true)
    expect(resolvePetRoam({ AIRI_PET_ROAM: 'True' })).toBe(true)
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: 'TRUE', AIRI_PET_ROAM: '1' })).toBe(false)
  })

  it('treats a switch that is off or nonsense as not set', () => {
    expect(resolvePetRoam({ AIRI_PET_ROAM: '0' })).toBe(false)
    expect(resolvePetRoam({ AIRI_PET_ROAM: 'false' })).toBe(false)
    expect(resolvePetRoam({ AIRI_PET_ROAM: '' })).toBe(false)
    expect(resolvePetRoam({ AIRI_PET_ROAM: 'yes' })).toBe(false)
    // A NO_ROAM that does not say "1"/"true" must not cancel a working ROAM.
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: '0', AIRI_PET_ROAM: '1' })).toBe(true)
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: '', AIRI_PET_ROAM: '1' })).toBe(true)
    expect(resolvePetRoam({ AIRI_PET_NO_ROAM: 'no', AIRI_PET_ROAM: '1' })).toBe(true)
  })

  it('does not crash on a loose trailing space', () => {
    // Not a switch value, so it must fall through rather than throw.
    expect(resolvePetRoam({ AIRI_PET_ROAM: ' 1 ' })).toBe(false)
  })
})
