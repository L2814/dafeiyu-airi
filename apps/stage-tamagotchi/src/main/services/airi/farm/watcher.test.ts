import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createFarmWatcher } from './watcher'

const dirs: string[] = []

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'airi-farm-'))
  dirs.push(dir)
  return join(dir, 'room-state.json')
}

async function readSnapshot(file: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(file, 'utf8'))
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('farm watcher', () => {
  it('writes where she is while keeping drawers someone else wrote', async () => {
    const file = await scratch()
    await writeFile(file, JSON.stringify({ entries: { shelf: { title: '书架', lines: ['《我是猫》'] } }, weather: 'rain' }), 'utf8')

    const watcher = createFarmWatcher({
      read: async () => '时间：6:10 PM\n位置：矿洞 20 层',
      snapshotFile: file,
    })

    const status = await watcher.poll()
    expect(status.playing).toBe(true)
    expect(status.snapshot?.where).toBe('矿洞 20 层')

    const written = await readSnapshot(file)
    expect(written.pose).toBe('out')
    expect(written.game).toMatchObject({ where: '矿洞 20 层', clock: '6:10 PM' })
    // Untouched by the farm: other writers own these.
    expect(written.entries.shelf.title).toBe('书架')
    expect(written.weather).toBe('rain')
  })

  it('creates the file when nobody wrote one yet', async () => {
    const file = await scratch()
    const watcher = createFarmWatcher({ read: async () => 'Time: 9:00 AM\nLocation: Farm', snapshotFile: file })
    await watcher.poll()
    expect(await readSnapshot(file)).toMatchObject({ pose: 'out' })
  })

  it('goes quiet when the game is closed, and says so once', async () => {
    const file = await scratch()
    const lines: string[] = []
    const watcher = createFarmWatcher({
      read: async () => { throw new Error('ECONNREFUSED 127.0.0.1:18080') },
      snapshotFile: file,
      log: message => lines.push(message),
    })

    expect((await watcher.poll()).playing).toBe(false)
    expect((await watcher.poll()).playing).toBe(false)
    expect(watcher.status().failures).toBe(2)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('ECONNREFUSED')
  })

  it('forgets the last location once the game has been quiet for a while', async () => {
    const file = await scratch()
    let fail = false
    const watcher = createFarmWatcher({
      read: async () => {
        if (fail)
          throw new Error('ECONNREFUSED')
        return '位置：矿洞 24 层'
      },
      snapshotFile: file,
    })

    expect((await watcher.poll()).playing).toBe(true)
    expect((await readSnapshot(file)).game.where).toBe('矿洞 24 层')

    fail = true
    await watcher.poll()
    await watcher.poll()
    // Two failures is not enough: a reload or a lag spike should not wipe the room.
    expect((await readSnapshot(file)).pose).toBe('out')

    await watcher.poll()
    const after = await readSnapshot(file)
    expect(after.pose).toBe('idle')
    expect(after.game).toBeNull()
  })

  it('reports playing=false but keeps the last where when state goes empty', async () => {
    const file = await scratch()
    let text = '位置：农场'
    const watcher = createFarmWatcher({ read: async () => text, snapshotFile: file })
    expect((await watcher.poll()).playing).toBe(true)

    text = ' '
    const after = await watcher.poll()
    expect(after.playing).toBe(false)
    // The file keeps the last known place: better stale than a room that forgets her.
    expect((await readSnapshot(file)).game.where).toBe('农场')
  })

  it('does not overlap polls', async () => {
    const file = await scratch()
    let resolveRead: ((value: string) => void) | undefined
    let reads = 0
    const watcher = createFarmWatcher({
      read: async () => {
        reads += 1
        return await new Promise<string>((resolve) => { resolveRead = resolve })
      },
      snapshotFile: file,
    })

    const first = watcher.poll()
    const second = await watcher.poll()
    expect(second.polls).toBe(0)
    resolveRead?.('位置：农场')
    await first
    expect(reads).toBe(1)
  })

  it('notifies the caller after each poll', async () => {
    const file = await scratch()
    const seen: boolean[] = []
    const watcher = createFarmWatcher({
      read: async () => '位置：农场',
      snapshotFile: file,
      onChange: status => seen.push(status.playing),
    })
    await watcher.poll()
    expect(seen).toEqual([true])
  })
})
