import type { DesktopProvider, RawWindow } from '@proj-airi/stage-ui/tools/desktop-snapshot/provider'

import { describe, expect, it } from 'vitest'

import { probeDesktop } from './index'

function fakeProvider(options: {
  capability?: Record<string, unknown>
  windows?: RawWindow[]
  screen?: { x: number, y: number, width: number, height: number }
}): DesktopProvider & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    capability: options.capability,
    async listWindows() {
      calls.push('listWindows')
      return options.windows ?? []
    },
    screenBounds() {
      calls.push('screenBounds')
      return options.screen
    },
  } as DesktopProvider & { calls: string[] }
}

describe('probeDesktop', () => {
  it('answers unsupported, not an empty desktop, when the mechanism is missing', async () => {
    const provider = fakeProvider({
      capability: { supported: false, detail: 'No PowerShell 5.1.', reason: 'powershell-missing' },
    })

    const result = await probeDesktop(provider)

    expect(result).toEqual({ supported: false, detail: 'No PowerShell 5.1.', reason: 'powershell-missing' })
    // Nothing was asked of the provider: a probe that cannot capture must not try to.
    expect(provider.calls).toEqual([])
  })

  it('returns the windows together with the screen rectangle', async () => {
    const provider = fakeProvider({
      capability: { supported: true, level: 'top-level-windows', mechanism: 'powershell', detail: 'Top-level windows only.' },
      windows: [{ title: 'Notepad', bounds: { x: 10, y: 20, width: 300, height: 200 } }],
      screen: { x: 0, y: 0, width: 2560, height: 1440 },
    })

    const result = await probeDesktop(provider)

    expect(result.supported).toBe(true)
    if (!result.supported)
      throw new Error('expected a supported probe')
    expect(result.level).toBe('top-level-windows')
    expect(result.detail).toBe('Top-level windows only.')
    expect(result.screenBounds).toEqual({ x: 0, y: 0, width: 2560, height: 1440 })
    expect(result.windows).toHaveLength(1)
  })

  it('reads the windows before the screen, because the screen is filled while listing', async () => {
    const provider = fakeProvider({
      capability: { supported: true, level: 'top-level-windows', mechanism: 'powershell', detail: '' },
    })

    await probeDesktop(provider)

    expect(provider.calls).toEqual(['listWindows', 'screenBounds'])
  })

  it('falls back to neutral capability words for a provider that declares none', async () => {
    const provider = fakeProvider({ windows: [] })

    const result = await probeDesktop(provider)

    if (!result.supported)
      throw new Error('expected a supported probe')
    expect(result.level).toBe('top-level-windows')
    expect(result.mechanism).toBe('unknown')
    expect(result.windows).toEqual([])
  })

  it('propagates a capture failure instead of reporting an empty desktop', async () => {
    const provider: DesktopProvider = {
      async listWindows() {
        throw new Error('powershell exited 1')
      },
    }

    await expect(probeDesktop(provider)).rejects.toThrow('powershell exited 1')
  })
})
