import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { RoomServer } from './server'

import { resolveRoomFile, startRoomServer } from './server'
import { defaultSnapshot, mergeSnapshot } from './state'

const servers: RoomServer[] = []
const dirs: string[] = []

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'airi-room-'))
  dirs.push(dir)
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>room</title>', 'utf8')
  await writeFile(join(dir, 'app.js'), 'export const ok = true', 'utf8')
  await writeFile(join(dir, 'secret.txt'), 'not for the browser', 'utf8')
  return dir
}

async function serve(options: Partial<Parameters<typeof startRoomServer>[0]> = {}) {
  const root = await makeRoot()
  const server = await startRoomServer({ root, ...options })
  servers.push(server)
  return { root, server, fetch: (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init) }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('resolveRoomFile', () => {
  it('serves index.html for the bare root', () => {
    // Absolute, not joined: the Windows failure mode is a `\app\room` prefix that
    // looks right in a diff and then never matches a real file.
    expect(resolveRoomFile('/app/room', '/')).toBe(resolve('/app/room', 'index.html'))
  })

  it('keeps nested files inside the room', () => {
    expect(resolveRoomFile('/app/room', '/assets/a.svg')).toBe(resolve('/app/room', 'assets/a.svg'))
  })

  it('refuses traversal, encoded or not', () => {
    expect(resolveRoomFile('/app/room', '/../secret.txt')).toBeNull()
    expect(resolveRoomFile('/app/room', '/%2e%2e/secret.txt')).toBeNull()
    expect(resolveRoomFile('/app/room', '/assets/../../secret.txt')).toBeNull()
    expect(resolveRoomFile('/app/room', '/..%2fsecret.txt')).toBeNull()
  })

  it('refuses a null byte and undecodable input', () => {
    expect(resolveRoomFile('/app/room', '/a%00b')).toBeNull()
    expect(resolveRoomFile('/app/room', '/%zz')).toBeNull()
  })
})

describe('room server', () => {
  it('serves the page with no-store so edits show up', async () => {
    const { fetch } = await serve()
    const response = await fetch('/')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toContain('<title>room</title>')
  })

  it('answers 404 for a missing file instead of a stack trace', async () => {
    const { fetch } = await serve()
    const response = await fetch('/nope.png')
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'not found' })
  })

  it('refuses to read outside the room', async () => {
    const { server } = await serve()
    // Both `fetch` and `URL` collapse dot segments (even encoded ones) before the
    // request leaves the process, so this has to go through a raw request to prove
    // anything about what the server does with them.
    const status = await new Promise<number>((resolveStatus, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: server.port, path: '/%2e%2e/secret.txt' }, (response) => {
        response.resume()
        resolveStatus(response.statusCode ?? 0)
      })
      request.on('error', reject)
      request.end()
    })
    expect(status).toBe(400)
  })

  it('falls back to the clock when nothing has written a snapshot', async () => {
    const { fetch } = await serve({ now: () => new Date('2026-11-12T02:30:00') })
    const state = await (await fetch('/room/state')).json()
    expect(state).toMatchObject({ pose: 'sleeping', lamp: 'off', weather: 'clear' })
  })

  it('lets a written snapshot win over the clock', async () => {
    const { fetch } = await serve({
      now: () => new Date('2026-11-12T02:30:00'),
      readSnapshot: async () => ({ pose: 'reading', weather: 'rain', entries: { bed: { title: '床', lines: ['睡了 7 小时'] } } }),
    })
    const state = await (await fetch('/room/state')).json()
    expect(state).toMatchObject({ pose: 'reading', weather: 'rain' })
  })

  it('survives a broken snapshot file', async () => {
    const { fetch } = await serve({
      now: () => new Date('2026-11-12T14:00:00'),
      readSnapshot: async () => { throw new Error('EACCES') },
    })
    const state = await (await fetch('/room/state')).json()
    expect(state).toMatchObject({ pose: 'idle', lamp: 'on' })
  })

  it('serves a drawer only for slots that exist', async () => {
    const { fetch } = await serve({ readSnapshot: async () => ({ entries: { shelf: { title: '书架', lines: ['《我是猫》11%'] } } }) })
    const hit = await fetch('/room/inspect?slot=shelf')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toMatchObject({ title: '书架', lines: ['《我是猫》11%'] })

    const miss = await fetch('/room/inspect?slot=bed')
    expect(miss.status).toBe(404)
  })

  it('accepts hotspot edits only when a saver is wired up', async () => {
    const saved: unknown[] = []
    const first = await serve()
    expect((await first.fetch('/room/hotspots', { method: 'POST', body: '[]' })).status).toBe(501)

    const second = await serve({ saveHotspots: async (payload) => { saved.push(payload) } })
    const response = await second.fetch('/room/hotspots', { method: 'POST', body: JSON.stringify([{ id: 'bed' }]) })
    expect(response.status).toBe(200)
    expect(saved[0]).toEqual([{ id: 'bed' }])
  })

  it('serves saved hotspots, or 404 so the page keeps the ones it imported', async () => {
    const bare = await serve()
    expect((await bare.fetch('/room/hotspots')).status).toBe(404)

    const saved = [{ id: 'bed', label: '床', rect: [1, 2, 3, 4], poly: [[1, 2], [4, 2], [4, 6]] }]
    const wired = await serve({ readHotspots: async () => saved })
    const response = await wired.fetch('/room/hotspots')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(saved)
  })

  it('treats an unreadable hotspot file as "nothing saved yet"', async () => {
    const broken = await serve({ readHotspots: async () => { throw new Error('bad json') } })
    expect((await broken.fetch('/room/hotspots')).status).toBe(404)
  })
})

describe('snapshots', () => {
  it('sleeps at night, stays up in the afternoon', () => {
    expect(defaultSnapshot(new Date('2026-11-12T03:00:00')).pose).toBe('sleeping')
    expect(defaultSnapshot(new Date('2026-11-12T15:00:00')).pose).toBe('idle')
  })

  it('ignores junk without losing the good fields', () => {
    const base = defaultSnapshot(new Date('2026-11-12T15:00:00'))
    const merged = mergeSnapshot(base, { pose: 'dancing', lamp: 'off', at: 'nonsense' })
    expect(merged.pose).toBe('idle')
    expect(merged.lamp).toBe('off')
    expect(merged.at).toBe(base.at)
  })

  it('keeps game state when present', () => {
    const merged = mergeSnapshot(defaultSnapshot(), { game: { where: 'mine', clock: '6:10 PM', action: 'explore_mine' } })
    expect(merged.game).toMatchObject({ where: 'mine', action: 'explore_mine' })
  })
})
