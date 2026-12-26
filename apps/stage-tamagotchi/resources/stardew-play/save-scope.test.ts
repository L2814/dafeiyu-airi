import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureSaveScope, parseSaveId, resolveSaveScope, sanitizeSaveId } from './save-scope.mjs'

describe('save-scope isolation', () => {
  it('parses saveId from get_state header', () => {
    expect(parseSaveId('【当前存档】01_457602343\n时间：第1年春5日')).toBe('01_457602343')
    expect(parseSaveId('【当前存档】Whale_374042593')).toBe('Whale_374042593')
    expect(parseSaveId('no header')).toBe('')
  })

  it('isolates different saves into distinct directories', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'sd-scope-'))
    try {
      const a = ensureSaveScope(tmp, '01_457602343')
      const b = ensureSaveScope(tmp, 'Whale_374042593')
      expect(a.dir).not.toBe(b.dir)
      expect(a.paths.scarecrowFlag).not.toBe(b.paths.scarecrowFlag)
      expect(a.paths.sashMemoryFile).not.toBe(b.paths.sashMemoryFile)
      expect(a.paths.unlockStateFile).not.toBe(b.paths.unlockStateFile)
      expect(sanitizeSaveId('../evil/save:1')).toBe('___evil_save_1')
      expect(resolveSaveScope(tmp, '').dir).toBe(tmp)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
