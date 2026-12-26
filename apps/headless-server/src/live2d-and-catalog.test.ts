import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessConfig } from './config.mjs'
import { HeadlessEngine } from './engine.mjs'
import { createHeadlessServer } from './server.mjs'

const cleanups = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

describe('Live2D control tool, Tool Catalog slimming & progressive Lite disclosure', () => {
  it('syncs Live2D catalog over HTTP and dispatches live2d_perform actions over SSE & MCP', async () => {
    const dir = makeTempDir('airi-l2d-ctrl-')
    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    // Open SSE stream to capture live2d.perform broadcasts
    const sseEvents = []
    const ac = new AbortController()
    const ssePromise = (async () => {
      const res = await fetch(`${base}/events`, { signal: ac.signal })
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          const lines = buf.split('\n')
          buf = lines.pop() || ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data:')) continue
            try { sseEvents.push(JSON.parse(trimmed.slice(5).trim())) } catch {}
          }
        }
      }
      catch {}
    })()
    cleanups.push(() => { ac.abort(); return ssePromise })
    await new Promise(r => setTimeout(r, 80))

    // Sync real model catalog from renderer
    const synced = await fetch(`${base}/live2d/catalog`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelName: '大肥鱼',
        expressions: [
          { name: '开心脸', fileName: 'happy.exp3.json' },
          { name: '委屈巴巴', fileName: 'sad.exp3.json' },
        ],
        motions: [
          { group: 'IDLE', fileName: 'IDLE.motion3.json', index: 0 },
          { group: 'Angry', fileName: 'Angry.motion3.json', index: 0 },
          { group: '狗尾草切换出来', fileName: 'tail.motion3.json', index: 0 },
        ],
      }),
    }).then(r => r.json())
    expect(synced.ok).toBe(true)
    expect(synced.synced).toBe(true)
    expect(synced.expressionsCount).toBe(2)
    expect(synced.motionsCount).toBe(3)

    // MCP list
    const listRpc = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'live2d_perform', arguments: { action: 'list' } },
      }),
    }).then(r => r.json())
    const listOut = JSON.parse(listRpc.result.content[0].text)
    expect(listOut.expressions.map(e => e.name)).toEqual(['开心脸', '委屈巴巴'])

    // MCP demo builds steps excluding IDLE
    const demoRpc = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'live2d_perform', arguments: { action: 'demo', mode: 'all', durationSeconds: 1.5 } },
      }),
    }).then(r => r.json())
    const demoOut = JSON.parse(demoRpc.result.content[0].text)
    expect(demoOut.ok).toBe(true)
    expect(demoOut.command.steps).toHaveLength(4)
    expect(demoOut.command.steps.some(s => s.group === 'IDLE')).toBe(false)

    // Unknown expression yields helpful error with available names
    const badRpc = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'live2d_perform', arguments: { action: 'expression', name: '不存在的表情' } },
      }),
    }).then(r => r.json())
    expect(badRpc.result.isError).toBe(true)
    expect(badRpc.result.content[0].text).toContain('开心脸')

    await new Promise(r => setTimeout(r, 80))
    expect(sseEvents.some(e => e.type === 'live2d.perform' && e.action === 'demo')).toBe(true)
  })

  it('slims AGENTS.md via TOOLS.md + tool_index and unlocks niche Lite tools on demand', async () => {
    const dir = makeTempDir('airi-catalog-slim-')
    const externalCatalogDir = join(dir, 'ext-tools')
    mkdirSync(externalCatalogDir, { recursive: true })
    writeFileSync(join(externalCatalogDir, 'index.json'), JSON.stringify({
      tools: [
        { name: 'device_list', server: 'feyagate', source: 'mcp', description: 'List smart home devices', params: [] },
      ],
    }), 'utf8')

    const seenToolBatches = []
    let turnCall = 0
    const mockLlm = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      seenToolBatches.push((body.tools || []).map(t => t.function?.name))
      turnCall += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      if (turnCall === 1) {
        return res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              tool_calls: [{
                id: 'tc-idx',
                type: 'function',
                function: { name: 'tool_index', arguments: JSON.stringify({ query: '天气' }) },
              }],
            },
          }],
        }))
      }
      return res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '查好目录啦，现在可以查天气～' } }],
      }))
    })
    await new Promise(r => mockLlm.listen(0, '127.0.0.1', r))
    const llmPort = mockLlm.address().port
    cleanups.push(() => new Promise(r => mockLlm.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_TOOLS_DIR: externalCatalogDir,
      LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
      LLM_API_KEY: 'test',
      LLM_MODEL: 'deepseek-chat',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    // OpenCode config denies unused opencode.* builtin tools by default
    const ocJson = JSON.parse(readFileSync(join(srv.cfg.workspaceDir, 'opencode.json'), 'utf8'))
    expect(Array.isArray(ocJson.permissions)).toBe(true)
    expect(ocJson.permissions.some(p => p.action === 'opencode.worktree_create' && p.effect === 'deny')).toBe(true)
    expect(ocJson.permissions.some(p => p.action === 'websearch' && p.effect === 'deny')).toBe(true)
    expect(ocJson.permissions.some(p => p.action === 'question' && p.effect === 'deny')).toBe(true)
    expect(ocJson.permissions.some(p => p.action === 'experimental_image_generate' && p.effect === 'deny')).toBe(true)
    expect(ocJson.permissions.some(p => p.action === 'opencode.automation_create' && p.effect === 'deny')).toBe(true)
    expect(ocJson.websearch).toBe(false)

    // TOOLS.md exists while AGENTS.md stays slim (no per-tool dump of helper_weather / bgi_doctor)
    const agentsMd = readFileSync(join(srv.cfg.workspaceDir, 'AGENTS.md'), 'utf8')
    expect(agentsMd).toContain('tool_index')
    expect(agentsMd).toContain('TOOLS.md')
    expect(agentsMd).not.toContain('bgi_doctor')
    expect(agentsMd).not.toContain('helper_weather')
    expect(agentsMd).toContain('不要整读')
    expect(agentsMd).toContain('最多 1–2 次')
    expect(agentsMd).toContain('直接文字回答')
    expect(agentsMd).toContain('tool_index')
    expect(agentsMd).toContain('limit ≤ 8')
    expect(agentsMd).toContain('只读相关片段')
    expect(existsSync(join(srv.cfg.workspaceDir, 'TOOLS.md'))).toBe(true)
    const toolsMd = readFileSync(join(srv.cfg.workspaceDir, 'TOOLS.md'), 'utf8')
    expect(toolsMd).toContain('live2d_perform')
    expect(toolsMd).toContain('helper_weather')
    expect(toolsMd).toContain('tool_index')
    expect(toolsMd).toContain('只读相关片段，勿整读全文')

    // Lite chat: step 0 sends tiny core tool set; tool_index("天气") unlocks helper_weather for step 1
    const chat = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '帮我查下天气', channel: 'studio' }),
    }).then(r => r.json())
    expect(chat.accepted).toBe(true)

    for (let i = 0; i < 30 && seenToolBatches.length < 2; i++) {
      await new Promise(r => setTimeout(r, 60))
    }
    expect(seenToolBatches.length).toBe(2)
    expect(seenToolBatches[0]).toContain('tool_index')
    expect(seenToolBatches[0]).toContain('live2d_perform')
    expect(seenToolBatches[0]).toContain('camera_look')
    expect(seenToolBatches[0]).not.toContain('helper_weather')
    expect(seenToolBatches[0].length).toBeLessThanOrEqual(9)
    expect(seenToolBatches[1]).toContain('helper_weather')
  })

  it('caps memory_recall limit and truncates long description/body', async () => {
    const dir = makeTempDir('airi-memory-recall-')
    const memoryDir = join(dir, 'memory')
    mkdirSync(memoryDir, { recursive: true })
    const longDescription = `测试记忆 ${'长'.repeat(260)}`
    const longBody = `正文 ${'内容'.repeat(220)}`
    const legacyTitle = `测试记忆 legacy ${'旧'.repeat(260)}`
    const legacyContent = `旧正文 ${'文'.repeat(400)}`
    const memories = Array.from({ length: 12 }, (_, i) => {
      if (i === 0) {
        return { id: `mem-test-${i}`, description: longDescription, body: longBody, importance: 5 }
      }
      if (i === 1) {
        return { id: 'mem-legacy-1', title: legacyTitle, content: legacyContent, importance: 3 }
      }
      return { id: `mem-test-${i}`, description: `测试记忆 条目 ${i}`, body: `正文 条目 ${i}`, importance: 5 }
    })
    writeFileSync(join(memoryDir, 'memories.json'), JSON.stringify(memories), 'utf8')

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    async function recall(args) {
      const rpc = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'memory_recall', arguments: args },
        }),
      }).then(r => r.json())
      expect(rpc.result.isError).toBeFalsy()
      return JSON.parse(rpc.result.content[0].text)
    }

    const capped = await recall({ query: '测试记忆', limit: 50 })
    expect(capped.total).toBe(12)
    expect(capped.filtered).toBe(12)
    expect(capped.items.length).toBe(8)
    for (const item of capped.items) {
      expect(item.description.length).toBeLessThanOrEqual(200)
      expect(item.body.length).toBeLessThanOrEqual(300)
    }
    const longItem = capped.items.find(item => item.id === 'mem-test-0')
    expect(longItem.truncated).toBe(true)
    expect(longItem.description.endsWith('…')).toBe(true)
    expect(longItem.description.length).toBe(200)
    expect(longItem.body.endsWith('…')).toBe(true)
    expect(longItem.body.length).toBe(300)
    const legacyItem = capped.items.find(item => item.id === 'mem-legacy-1')
    expect(legacyItem.description.startsWith('测试记忆 legacy')).toBe(true)
    expect(legacyItem.description.endsWith('…')).toBe(true)
    expect(legacyItem.description.length).toBe(200)
    expect(legacyItem.body.startsWith('旧正文')).toBe(true)
    expect(legacyItem.body.endsWith('…')).toBe(true)
    expect(legacyItem.body.length).toBe(300)
    expect(legacyItem.truncated).toBe(true)
    expect(legacyItem).not.toHaveProperty('title')
    expect(legacyItem).not.toHaveProperty('content')
    const normalItem = capped.items.find(item => item.id === 'mem-test-2')
    expect(normalItem.truncated).toBe(false)
    expect(normalItem.description).toBe('测试记忆 条目 2')
    expect((await recall({ query: '测试记忆', limit: 0 })).items.length).toBe(1)
    expect((await recall({ query: '测试记忆', limit: -5 })).items.length).toBe(1)
    expect((await recall({ query: '测试记忆' })).items.length).toBe(8)
  })
})
