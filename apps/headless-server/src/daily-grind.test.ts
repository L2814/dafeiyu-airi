import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  dailyToolDefs,
  getDailyGrindSnapshot,
  handleDailyTool,
  normalizeBetterGiRoot,
  resolveBetterGiRoot,
} from './daily-grind.mjs'
import { createBuiltinMcpHandler, RemoteNodeRegistry } from './builtin-mcp.mjs'
import { createHeadlessServer } from './server.mjs'
import { loadHeadlessConfig } from './config.mjs'

const cleanups = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()()
})

describe('daily-grind BetterGI integration', () => {
  it('normalizes BetterGI root paths from directories or exe paths', () => {
    expect(normalizeBetterGiRoot('"C:\\Program Files\\BetterGI\\BetterGI.exe"')).toBe('C:\\Program Files\\BetterGI')
    expect(normalizeBetterGiRoot('E:\\Tools\\BetterGI\\')).toBe('E:\\Tools\\BetterGI')
  })

  it('probes local BetterGI install, game exe, OneDragon, and ScriptGroup configs accurately', () => {
    const dir = makeTempDir('airi-bgi-')
    const bgiRoot = join(dir, 'BetterGI')
    const gameDir = join(dir, 'Genshin')
    mkdirSync(join(bgiRoot, 'User', 'OneDragon'), { recursive: true })
    mkdirSync(join(bgiRoot, 'User', 'ScriptGroup'), { recursive: true })
    mkdirSync(gameDir, { recursive: true })

    const gameExe = join(gameDir, 'YuanShen.exe')
    writeFileSync(join(bgiRoot, 'BetterGI.exe'), 'stub', 'utf8')
    writeFileSync(gameExe, 'stub', 'utf8')
    writeFileSync(join(bgiRoot, 'User', 'config.json'), JSON.stringify({
      captureMode: 'BitBlt',
      autoPickConfig: { pickKey: 'F' },
      genshinStartConfig: { installPath: gameExe },
      selectedOneDragonFlowConfigName: '日常',
    }), 'utf8')
    writeFileSync(join(bgiRoot, 'User', 'OneDragon', '日常.json'), JSON.stringify({ Name: '日常' }), 'utf8')
    writeFileSync(join(bgiRoot, 'User', 'ScriptGroup', '测试组.json'), JSON.stringify({ name: '测试组', projects: [{ name: 'a' }] }), 'utf8')

    const env = { ...process.env, AIRI_NO_DESKTOP_AUTODETECT: '1', BETTERGI_ROOT: bgiRoot }
    expect(resolveBetterGiRoot(env).exists).toBe(true)

    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: join(dir, 'data'), AIRI_NO_DESKTOP_AUTODETECT: '1' })
    const snap = getDailyGrindSnapshot(cfg, env)
    expect(snap.betterGiReady).toBe(true)
    expect(snap.gameExeExists).toBe(true)
    expect(snap.captureMode).toBe('BitBlt')
    expect(snap.pickKey).toBe('F')
    expect(snap.oneDragonConfigs.map(c => c.name)).toEqual(['日常'])
    expect(snap.scriptGroups.map(g => g.name)).toEqual(['测试组'])
  })

  it('exposes daily & BetterGI tools in BuiltinMCP and updates ledger on bgi_run/bgi_watch', async () => {
    const dir = makeTempDir('airi-bgi-tools-')
    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_NO_DESKTOP_AUTODETECT: '1' })
    const handler = createBuiltinMcpHandler(cfg, { nodeRegistry: new RemoteNodeRegistry(cfg) })
    const names = handler.listAllTools().map(t => t.name)
    for (const def of dailyToolDefs) {
      expect(names).toContain(def.name)
    }

    const calls = []
    const stubBgi = async (tool, a) => {
      calls.push({ tool, a })
      if (tool === 'bgi_run_groups') return { ok: true, text: '已发起配置组「测试」' }
      if (tool === 'bgi_watch') return { ok: true, text: 'verdict: success\n全部完成' }
      return { ok: true, text: 'ok' }
    }

    await handleDailyTool('bgi_run', { mode: 'groups', groups: ['测试'] }, { cfg, env: { AIRI_NO_DESKTOP_AUTODETECT: '1' }, callBetterGiMcp: stubBgi })
    let st = await handleDailyTool('daily_status', {}, { cfg, env: { AIRI_NO_DESKTOP_AUTODETECT: '1' } })
    expect(st.ledger.genshin.status).toBe('running')

    await handleDailyTool('bgi_watch', { action: 'watch', mode: 'groups', wait_seconds: 5 }, { cfg, env: { AIRI_NO_DESKTOP_AUTODETECT: '1' }, callBetterGiMcp: stubBgi })
    st = await handleDailyTool('daily_status', {}, { cfg, env: { AIRI_NO_DESKTOP_AUTODETECT: '1' } })
    expect(st.ledger.genshin.status).toBe('done')
    expect(calls.map(c => c.tool)).toEqual(['bgi_run_groups', 'bgi_watch'])
  })

  it('serves live BetterGI readiness and ledger via HTTP /daily-grind and /daily-grind/mark', async () => {
    const dir = makeTempDir('airi-bgi-http-')
    const bgiRoot = join(dir, 'BetterGI')
    mkdirSync(join(bgiRoot, 'User'), { recursive: true })
    writeFileSync(join(bgiRoot, 'BetterGI.exe'), 'stub', 'utf8')
    writeFileSync(join(bgiRoot, 'User', 'config.json'), JSON.stringify({ captureMode: 'BitBlt' }), 'utf8')

    const prevBgiRoot = process.env.BETTERGI_ROOT
    process.env.BETTERGI_ROOT = bgiRoot
    cleanups.push(() => {
      if (prevBgiRoot === undefined) delete process.env.BETTERGI_ROOT
      else process.env.BETTERGI_ROOT = prevBgiRoot
    })

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: join(dir, 'data'),
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    const res = await fetch(`${base}/daily-grind`).then(r => r.json())
    expect(res.ok).toBe(true)
    expect(res.betterGiReady).toBe(true)
    expect(res.betterGiRoot).toBe(bgiRoot)

    const marked = await fetch(`${base}/daily-grind/mark`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ game: 'genshin', status: 'done', summary: '委托与树脂已完成' }),
    }).then(r => r.json())
    expect(marked.ok).toBe(true)
    expect(marked.updated.summary).toBe('委托与树脂已完成')
  })

  it('creates OneDragon config from built-in empty template when User/OneDragon has no json files', async () => {
    const dir = makeTempDir('airi-bgi-empty-od-')
    const bgiRoot = join(dir, 'BetterGI')
    mkdirSync(join(bgiRoot, 'User', 'OneDragon'), { recursive: true })
    writeFileSync(join(bgiRoot, 'BetterGI.exe'), 'stub', 'utf8')
    writeFileSync(join(bgiRoot, 'User', 'config.json'), JSON.stringify({ captureMode: 'BitBlt' }), 'utf8')

    const here = fileURLToPath(new URL('.', import.meta.url))
    const mcpScript = resolve(here, '../../stage-tamagotchi/resources/daily-grind/bettergi-mcp/bettergi-mcp.mjs')
    const skillDir = resolve(here, '../../stage-tamagotchi/resources/daily-grind/bettergi-control/scripts')

    const callMcp = (requests) => new Promise((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, [mcpScript], {
        env: { ...process.env, BETTERGI_ROOT: bgiRoot, BETTERGI_SKILL_DIR: skillDir },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      child.stdout.on('data', d => { out += d.toString() })
      child.stderr.on('data', d => { err += d.toString() })
      child.on('error', rejectRun)
      child.on('close', (code) => {
        if (code !== 0 && !out.trim()) return rejectRun(new Error(`exit ${code}: ${err}`))
        const msgs = out.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
        resolveRun(msgs)
      })
      for (const req of requests) child.stdin.write(`${JSON.stringify(req)}\n`)
      child.stdin.end()
    })

    const resps = await callMcp([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bgi_create_onedragon', arguments: { config: '日常' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bgi_create_onedragon', arguments: { config: '坏测试', from: '不存在模板' } } },
    ])

    const createOk = resps.find(r => r.id === 2)
    expect(createOk?.result?.isError).not.toBe(true)
    const created = JSON.parse(readFileSync(join(bgiRoot, 'User', 'OneDragon', '日常.json'), 'utf8'))
    expect(created.Name).toBe('日常')
    expect(created.TaskOrder.length).toBe(4)
    expect(created.TaskOrder.map(id => created.TaskDefinitions[id])).toEqual(['领取邮件', '合成树脂', '自动秘境', '领取每日奖励'])
    expect(created.CraftingBenchCountry).toBe('枫丹')
    expect(created.CompletionAction).toBe('无')

    const explicitMissing = resps.find(r => r.id === 3)
    expect(explicitMissing?.result?.isError).toBe(true)
    expect(explicitMissing?.result?.content?.[0]?.text).toContain('模板配置不存在')
  })
})
