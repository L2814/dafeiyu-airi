import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addMemoryItem, addMemoryItemSafe, loadMemories } from './memory-store.mjs'

const dirs: string[] = []

function makeCfg(file = 'memories.json') {
  const dir = mkdtempSync(join(tmpdir(), 'airi-mem-store-'))
  dirs.push(dir)
  return { memoryFile: join(dir, file) }
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('memory-store reliability & 4-layer metadata (Stage D-1b)', () => {
  it('writes default fail-closed owner/semantic metadata, detects conflicts, and filters by accessCtx', () => {
    const cfg = makeCfg()
    const m1 = addMemoryItem(cfg, 'Tea preference', 'Oolong', 7, 'headless')
    expect(m1.layer).toBe('semantic')
    expect(m1.scope).toBe('owner')
    expect(m1.validationStatus).toBe('unverified')
    expect(m1.conflictsWith).toEqual([])

    const m2 = addMemoryItem(cfg, 'Tea preference', 'Green tea', 8, 'headless')
    expect(m2.conflictsWith).toEqual([m1.id])

    addMemoryItem(cfg, 'Bot mascot', 'Whale', 5, 'headless', { layer: 'semantic', scope: 'public' }, { scope: 'public', sourceConvo: 'system:init', sourceActor: 'system' })
    addMemoryItem(cfg, 'Group note', 'Quiz night Friday', 6, 'qq', { layer: 'episodic', scope: 'group' }, { scope: 'group', sourceConvo: 'group:99', sourceActor: 'qq:99' })

    const pubView = loadMemories(cfg, '', 20, { convo: { key: 'group:100', type: 'group', id: 100 }, ownerId: 1 })
    expect(pubView.items.map(i => i.description)).toEqual(['Bot mascot'])

    const g99View = loadMemories(cfg, '', 20, { convo: { key: 'group:99', type: 'group', id: 99 }, ownerId: 1 })
    expect(g99View.items.map(i => i.description)).toEqual(['Group note', 'Bot mascot'])
  })

  it('refuses to overwrite corrupted memory JSON and returns explicit ok:false', () => {
    const cfg = makeCfg('corrupt.json')
    writeFileSync(cfg.memoryFile, '{bad-json', 'utf8')
    const res = addMemoryItemSafe(cfg, 'Should fail', 'Body')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('corrupted_memory_json')
    expect(readFileSync(cfg.memoryFile, 'utf8')).toBe('{bad-json')
    expect(() => addMemoryItem(cfg, 'Throws', 'Body')).toThrow(/corrupted_memory_json/)
  })
})
