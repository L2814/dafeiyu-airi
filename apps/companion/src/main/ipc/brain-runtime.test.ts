import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ profileDir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => state.profileDir },
}))

import {
  getActiveBrainUrl,
  getBrainRuntimePrefs,
  saveBrainRuntimePrefs,
  setIntegratedBrainUrl,
} from './brain'

const tempDirs: string[] = []
afterEach(() => {
  setIntegratedBrainUrl('')
  delete process.env.OC_BRAIN_URL
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('companion brain runtime mode routing', () => {
  it('defaults to integrated mode with isolated loopback URL and supports remote/external switches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'airi-brain-prefs-'))
    tempDirs.push(dir)
    state.profileDir = dir

    expect(getBrainRuntimePrefs().mode).toBe('integrated')
    setIntegratedBrainUrl('http://127.0.0.1:19012/')
    expect(getActiveBrainUrl()).toBe('http://127.0.0.1:19012')

    saveBrainRuntimePrefs({ mode: 'remote', remoteUrl: 'http://192.168.1.99:18800/' })
    expect(getActiveBrainUrl()).toBe('http://192.168.1.99:18800')

    saveBrainRuntimePrefs({ mode: 'external' })
    expect(getActiveBrainUrl()).toBe('http://127.0.0.1:18800')

    saveBrainRuntimePrefs({ mode: 'integrated' })
    expect(getActiveBrainUrl()).toBe('http://127.0.0.1:19012')
  })
})
