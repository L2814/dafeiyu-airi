import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { newestWriteAt, resolveDshHome, summarizeActivity } from '.'

describe('summarizeActivity', () => {
  it('is busy while the last write is inside the window', () => {
    expect(summarizeActivity(1_000, 1_500, 1_000).busy).toBe(true)
  })

  it('goes quiet once the window passes', () => {
    expect(summarizeActivity(1_000, 2_500, 1_000).busy).toBe(false)
  })

  // A machine that has never run DSH must not look like one that is working right now.
  it('treats "never written" as nothing happening', () => {
    expect(summarizeActivity(0, 5_000, 1_000)).toEqual({ busy: false, at: 5_000, lastWriteAt: 0 })
  })
})

describe('resolveDshHome', () => {
  it('honours DSH_HOME', () => {
    expect(resolveDshHome({ DSH_HOME: 'C:/elsewhere' } as NodeJS.ProcessEnv)).toBe('C:/elsewhere')
  })

  it('falls back to ~/.dsh', () => {
    expect(resolveDshHome({} as NodeJS.ProcessEnv).endsWith('.dsh')).toBe(true)
  })
})

describe('newestWriteAt', () => {
  let home: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-watch-'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('reports nothing when DSH has no state', async () => {
    expect(await newestWriteAt(home)).toBe(0)
  })

  it('reads past the workspace file to the session cache', async () => {
    const storages = join(home, 'storages')
    const sessions = join(storages, 'session_projcache', 'sessions')
    await mkdir(sessions, { recursive: true })
    await writeFile(join(storages, 'workspace.json'), '{}', 'utf8')
    const session = join(sessions, 'session-1.json')
    await writeFile(session, '{}', 'utf8')

    const older = new Date(Date.now() - 60_000)
    const newer = new Date()
    await utimes(join(storages, 'workspace.json'), older, older)
    await utimes(session, newer, newer)

    const newest = await newestWriteAt(home)
    expect(newest).toBeGreaterThanOrEqual(newer.getTime() - 5_000)
  })
})
