import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGamePackService, parseRpcPayload, parseSkillMetadata } from './game-pack-lib.mjs'

const cleanups = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    await fn()
  }
})

describe('game-pack service & bridge proxy', () => {
  it('parses frontmatter, indexes guides + learned notes, and supports search & section reads', () => {
    const parsed = parseSkillMetadata(`---\nname: test\ngame: stardew\ntags: [sprinkler, farm]\n---\n# 洒水攻略\n> 摘要：用网格摆。\n\n## 第一节\n按网格\n\n## 第二节\n别重叠\n`)
    expect(parsed.game).toBe('stardew')
    expect(parsed.tags).toEqual(['sprinkler', 'farm'])
    expect(parsed.title).toBe('洒水攻略')
    expect(parsed.summary).toBe('用网格摆。')

    const tempExt = makeTempDir('game-pack-ext-')
    const tempLearned = makeTempDir('game-pack-learned-')
    const tempMs = makeTempDir('game-pack-ms-')
    const boardPath = join(tempExt, 'board.md')
    writeFileSync(boardPath, '# 看板\n第5年夏25日 金钱 257752g\n', 'utf8')

    const svc = createGamePackService({
      externalSkillsDir: null,
      learnedSkillsDir: tempLearned,
      milestoneDir: tempMs,
      boardFile: boardPath,
      goalsFile: null,
      seasonPlanFile: null,
    })

    const indexed = svc.indexSkills('stardew')
    expect(indexed.some(s => s.id === 'stardew-guide:farming')).toBe(true)
    expect(indexed.some(s => s.id === 'stardew-board')).toBe(true)

    const farmSection = svc.readSkill({ id: 'stardew-guide:farming', section: '洒水器' })
    expect(farmSection.ok).toBe(true)
    expect(farmSection.content).toContain('plan_sprinkler_grid')

    const saved = svc.saveSkill({
      game: 'stardew',
      title: '矿洞40层补给诀窍',
      content: '带10个甜瓜和炸弹再下矿，体力<40立即回家。',
      tags: ['mine', 'healing'],
    })
    expect(saved.ok).toBe(true)
    expect(saved.id).toBe('learned:stardew/矿洞40层补给诀窍')

    const searchRes = svc.searchSkills({ game: 'stardew', query: '甜瓜 炸弹' })
    expect(searchRes.ok).toBe(true)
    expect(searchRes.matches[0]?.id).toBe(saved.id)
  })

  it('tracks per-game milestones cleanly without corrupting DAG bounds', async () => {
    const tempLearned = makeTempDir('gp-learned-')
    const tempMs = makeTempDir('gp-ms-')
    const svc = createGamePackService({
      externalSkillsDir: null,
      learnedSkillsDir: tempLearned,
      milestoneDir: tempMs,
      boardFile: null,
      goalsFile: null,
      seasonPlanFile: null,
    })

    const initial = await svc.getMilestoneStatus('stardew')
    expect(initial.ok).toBe(true)
    expect(initial.milestones.stardew.current.stage).toBe(1)
    expect(Array.isArray(initial.milestones.stardew.dag)).toBe(true)
    expect(initial.milestones.stardew.dag.length).toBeGreaterThanOrEqual(4)

    const badAdvance = await svc.advanceMilestone('stardew', '')
    expect(badAdvance.ok).toBe(false)

    const adv = await svc.advanceMilestone('stardew', 'planted 15 parsnips and built scarecrow')
    expect(adv.ok).toBe(true)
    expect(adv.nextStage.stage).toBe(2)
  })

  it('proxies Streamable HTTP MCP bridges supporting both SSE and JSON responses with session reuse', async () => {
    const seenHeaders = []
    let toolCalls = 0
    const server = createServer((req, res) => {
      seenHeaders.push(req.headers['mcp-session-id'] || '')
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (rpc.method === 'initialize') {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'mcp-session-id': 'sess-test-123',
          })
          res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { serverInfo: { name: 'mock-stardew', version: '1.0' } } })}\n\n`)
          return
        }
        if (rpc.method === 'notifications/initialized') {
          res.writeHead(202)
          res.end()
          return
        }
        if (rpc.method === 'tools/list') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                { name: 'get_state', description: 'Read current farm state', inputSchema: { type: 'object', properties: {} } },
                { name: 'daily_settle', description: 'Settle farm chores', inputSchema: { type: 'object', properties: {} } },
              ],
            },
          }))
          return
        }
        if (rpc.method === 'tools/call') {
          toolCalls += 1
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { content: [{ type: 'text', text: `called ${rpc.params.name}` }] },
          }))
        }
      })
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    cleanups.push(() => new Promise(r => server.close(() => r())))

    const port = server.address().port
    const svc = createGamePackService({
      externalSkillsDir: null,
      learnedSkillsDir: makeTempDir('gp-proxy-learned-'),
      milestoneDir: makeTempDir('gp-proxy-ms-'),
      boardFile: null,
      goalsFile: null,
      seasonPlanFile: null,
      gameSpecs: [
        { id: 'stardew', name: 'Mock Stardew', port, mcpUrl: `http://127.0.0.1:${port}/mcp`, milestoneGameId: 'stardew' },
      ],
    })

    const cat = await svc.listBridgeStatuses()
    expect(cat.games[0].online).toBe(true)

    const tools = await svc.listBridgeTools('stardew', 'settle')
    expect(tools.ok).toBe(true)
    expect(tools.count).toBe(1)
    expect(tools.tools[0].name).toBe('daily_settle')

    const callRes = await svc.callBridgeTool('stardew', 'get_state', {})
    expect(callRes.ok).toBe(true)
    expect(callRes.text).toBe('called get_state')
    expect(toolCalls).toBe(1)
    expect(seenHeaders.filter(Boolean).length).toBeGreaterThanOrEqual(2)
    expect(parseRpcPayload('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { ok: true },
    })
  })
})
