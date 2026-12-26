import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadQqMemoryEntries, saveQqMemoryAtomic } from './qq-memory-store'

const dirs: string[] = []
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'airi-qq-mem-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Stage C-2 (P1-3): atomic saveQqMemory error handling', () => {
  it('saves and updates entries atomically and invokes onCommitted only after success', () => {
    const dir = makeTempDir()
    const file = join(dir, 'qq-memories.json')
    const onCommitted = vi.fn()

    const r1 = saveQqMemoryAtomic(file, '喜欢喝冰咖啡', '加奶不加糖', 'private:10001', { onCommitted })
    expect(r1.ok).toBe(true)
    expect(r1.total).toBe(1)
    expect(onCommitted).toHaveBeenCalledTimes(1)

    const r2 = saveQqMemoryAtomic(file, '喜欢喝冰咖啡', '改成少冰', 'private:10001', { onCommitted })
    expect(r2.ok).toBe(true)
    expect(r2.id).toBe(r1.id)
    expect(r2.total).toBe(1)
    expect(onCommitted).toHaveBeenCalledTimes(2)

    const loaded = loadQqMemoryEntries(file)
    expect(loaded.ok).toBe(true)
    if (loaded.ok)
      expect(loaded.entries[0]?.body).toBe('改成少冰')
  })

  it('returns ok:false and preserves corrupted JSON without calling onCommitted', () => {
    const dir = makeTempDir()
    const file = join(dir, 'qq-memories.json')
    writeFileSync(file, '{corrupted', 'utf8')
    const onCommitted = vi.fn()

    const res = saveQqMemoryAtomic(file, '新记忆', '内容', 'private:10001', { onCommitted })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('MEMORY_READ_FAILED')
    expect(onCommitted).not.toHaveBeenCalled()
    expect(readFileSync(file, 'utf8')).toBe('{corrupted')
  })

  it('returns ok:false on non-array JSON format', () => {
    const dir = makeTempDir()
    const file = join(dir, 'qq-memories.json')
    writeFileSync(file, '{"not":"array"}', 'utf8')
    const res = saveQqMemoryAtomic(file, '新记忆', '内容')
    expect(res.ok).toBe(false)
    expect(res.error).toBe('MEMORY_FILE_INVALID_FORMAT')
  })

  it('returns ok:false when destination path is unwritable (directory collision)', () => {
    const dir = makeTempDir()
    // Target path is an existing directory so renameSync fails reliably on Windows & POSIX.
    const onCommitted = vi.fn()
    const res = saveQqMemoryAtomic(dir, '测试写入失败', '内容', 'private:10001', { onCommitted })
    expect(res.ok).toBe(false)
    expect(res.error).toBeDefined()
    expect(onCommitted).not.toHaveBeenCalled()
  })
})
