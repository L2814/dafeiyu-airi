import type { WebContents } from 'electron'

import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FORWARDED_PREFIXES, forwardRendererConsole, parseTouchLine } from './renderer-log'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

/** A stand-in for `webContents` that can emit the console event in either shape Electron uses. */
function fakeContents() {
  return new EventEmitter() as unknown as WebContents & EventEmitter
}

/** Waits for the module's serialized writes to land. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 30))
}

async function readLog(dir: string): Promise<string> {
  const name = `renderer-${new Date().toISOString().slice(0, 10)}.log`
  try {
    return await readFile(join(dir, name), 'utf8')
  }
  catch {
    return ''
  }
}

describe('forwardRendererConsole', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'renderer-log-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('keeps the instrumented prefixes and drops the rest', async () => {
    const contents = fakeContents()
    forwardRendererConsole(contents, { directory: dir })

    contents.emit('console-message', { level: 'info', message: '[budget] actions=3 failures=0 stop=-' })
    contents.emit('console-message', { level: 'info', message: '[memory] picked=2/54 floor=0.45 scores=0.71,0.47' })
    contents.emit('console-message', { level: 'info', message: 'some unrelated renderer chatter' })
    await settle()

    const log = await readLog(dir)
    expect(log).toContain('[budget] actions=3')
    expect(log).toContain('[memory] picked=2/54')
    expect(log).not.toContain('unrelated renderer chatter')
  })

  it('keeps errors whatever they start with', async () => {
    const contents = fakeContents()
    forwardRendererConsole(contents, { directory: dir })

    contents.emit('console-message', { level: 'error', message: 'Uncaught TypeError: x is undefined' })
    await settle()

    expect(await readLog(dir)).toContain('Uncaught TypeError')
  })

  it('reads the older (event, level, message) shape too', async () => {
    const contents = fakeContents()
    forwardRendererConsole(contents, { directory: dir })

    contents.emit('console-message', {}, 'info', '[prompt] session=abc prefix=1234abcd')
    await settle()

    expect(await readLog(dir)).toContain('[prompt] session=abc')
  })

  it('stops writing once detached', async () => {
    const contents = fakeContents()
    const detach = forwardRendererConsole(contents, { directory: dir })
    detach()

    contents.emit('console-message', { level: 'info', message: '[budget] after detach' })
    await settle()

    expect(await readLog(dir)).toBe('')
  })

  it('exports the prefixes it keeps, so a new instrumented path can be added in one place', () => {
    expect(FORWARDED_PREFIXES).toContain('[tools]')
    expect(FORWARDED_PREFIXES).toContain('[budget]')
    expect(FORWARDED_PREFIXES).toContain('[turn]')
  })
})

describe('touch records', () => {
  let dir: string
  let data: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'renderer-log-'))
    data = await mkdtemp(join(tmpdir(), 'touch-data-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
    await rm(data, { recursive: true, force: true })
  })

  it('parses the line the model writes', () => {
    expect(parseTouchLine('[touch] tap body hair tolerance=2 ok')).toMatchObject({
      gesture: 'tap',
      region: 'body',
      zone: 'hair',
      tolerance: 2,
      allowed: true,
    })
    expect(parseTouchLine('[touch] pat head head tolerance=3 over')?.allowed).toBe(false)
  })

  it('refuses anything that is not one of those lines', () => {
    expect(parseTouchLine('[touch] dizzy — too many circles around her head')).toBeUndefined()
    expect(parseTouchLine('[memory] picked=1/2 floor=0.35')).toBeUndefined()
  })

  it('appends one json object per line, not a rewritten array', async () => {
    const contents = fakeContents()
    forwardRendererConsole(contents, { directory: dir, dataDirectory: data })

    contents.emit('console-message', { level: 'info', message: '[touch] tap body hair tolerance=2 ok total=1' })
    contents.emit('console-message', { level: 'info', message: '[touch] tap body neck tolerance=3 over total=2' })
    await settle()

    const lines = (await readFile(join(data, 'touch.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(2)
    const first = JSON.parse(lines[0])
    expect(first).toMatchObject({ zone: 'hair', allowed: true, tolerance: 2 })
    expect(JSON.parse(lines[1]).zone).toBe('neck')
  })
})
