import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

// `ensureHelperServer` defaults its path from `app.getPath`; the tests always pass one.
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const { HELPER_SERVER_NAME, ensureHelperServer, helperServerEntry } = await import('.')

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'airi-helper-'))
  return { dir, configPath: join(dir, 'mcp.json') }
}

describe('helperServerEntry', () => {
  it('writes a stdio config with the node binary, the script and only the given env', () => {
    const entry = helperServerEntry({ serverPath: 'C:/x/helper-mcp.mjs', nodeBinary: 'C:/node.exe' })
    expect(entry).toEqual({ command: 'C:/node.exe', args: ['C:/x/helper-mcp.mjs'], enabled: true })
  })

  it('passes the notes path and city through when provided', () => {
    const entry = helperServerEntry({
      serverPath: 'C:/x/helper-mcp.mjs',
      notesPath: 'C:/notes.md',
      city: '上海',
    })
    expect(entry.env).toEqual({ AIRI_HELPER_NOTES: 'C:/notes.md', AIRI_HELPER_CITY: '上海' })
    expect(entry.command).toBe('node')
  })
})

describe('ensureHelperServer', () => {
  it('creates the config file when there is none', async () => {
    const { configPath } = await workspace()
    const outcome = await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    expect(outcome.status).toBe('added')
    const written = JSON.parse(await readFile(configPath, 'utf8'))
    expect(written.mcpServers[HELPER_SERVER_NAME].args).toEqual(['C:/x/helper-mcp.mjs'])
  })

  it('keeps other servers that are already configured', async () => {
    const { configPath } = await workspace()
    await writeFile(configPath, JSON.stringify({ mcpServers: { filesystem: { command: 'npx' } } }), 'utf8')
    const outcome = await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    expect(outcome.status).toBe('added')
    const written = JSON.parse(await readFile(configPath, 'utf8'))
    expect(Object.keys(written.mcpServers).sort()).toEqual(['filesystem', 'helper'])
    expect(written.mcpServers.filesystem).toEqual({ command: 'npx' })
  })

  it('never replaces a helper entry the human edited', async () => {
    const { configPath } = await workspace()
    const mine = { mcpServers: { helper: { command: 'my-own-helper', args: ['--mine'] } } }
    await writeFile(configPath, JSON.stringify(mine), 'utf8')
    const outcome = await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    expect(outcome.status).toBe('present')
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual(mine)
  })

  it('backs the previous file up before the first write', async () => {
    const { dir, configPath } = await workspace()
    await writeFile(configPath, JSON.stringify({ mcpServers: {} }), 'utf8')
    const outcome = await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    expect(outcome.backupPath).toBeDefined()
    const backups = (await readdir(dir)).filter(name => name.includes('.bak-'))
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await readFile(join(dir, backups[0]), 'utf8'))).toEqual({ mcpServers: {} })
  })

  it('leaves an unparseable config alone instead of overwriting it', async () => {
    const { configPath } = await workspace()
    const broken = '{ "mcpServers": { "oops": '
    await writeFile(configPath, broken, 'utf8')
    const outcome = await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    expect(outcome.status).toBe('skipped')
    expect(outcome.reason).toContain('not valid JSON')
    expect(await readFile(configPath, 'utf8')).toBe(broken)
  })

  it('skips when no script path was given', async () => {
    const { configPath } = await workspace()
    const outcome = await ensureHelperServer({ serverPath: '' }, configPath)
    expect(outcome.status).toBe('skipped')
    expect(outcome.reason).toContain('no helper script path')
  })

  it('is idempotent: a second run reports present and changes nothing', async () => {
    const { configPath } = await workspace()
    await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    const before = await readFile(configPath, 'utf8')
    const second = await ensureHelperServer({ serverPath: 'C:/x/helper-mcp.mjs' }, configPath)
    expect(second.status).toBe('present')
    expect(await readFile(configPath, 'utf8')).toBe(before)
  })
})
