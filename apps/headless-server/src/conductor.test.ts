import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessConfig } from './config.mjs'
import { createConductorManager, formatTaskPackPrompt, validateTaskPack } from './conductor.mjs'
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
    const fn = cleanups.pop()
    await fn()
  }
})

describe('conductor dual-track subsession pool & DSH bridge', () => {
  it('validates 9-field Task Pack and normalizes architect/implementer/reviewer/qa roles', () => {
    expect(() => validateTaskPack({ title: '', goal: 'do thing' })).toThrow(/title/)
    expect(() => validateTaskPack({ title: '检查项目', goal: '' })).toThrow(/goal/)

    const pack = validateTaskPack({
      role: 'impl',
      title: '实现直播礼物碰撞物理',
      goal: '增加掉落物体与模型碰撞弹性反应',
      editableScope: 'apps/stage-tamagotchi/src/renderer/components/opencode/',
      forbiddenScope: 'headless-server/src/config.mjs',
      acceptanceCmd: 'vitest run',
      expectedOutput: 'diff + screenshots',
      context: '参考 PrprLive',
      track: 'opencode',
    })
    expect(pack.role).toBe('implementer')
    expect(pack.roleLabel).toBe('实施员')
    expect(pack.track).toBe('opencode')
    const rendered = formatTaskPackPrompt(pack, pack.rolePrompt)
    expect(rendered).toContain('实现直播礼物碰撞物理')
    expect(rendered).toContain('vitest run')
    expect(rendered).toContain('NO EVIDENCE NO PASS'.replace('NO EVIDENCE NO PASS', '不得编造成功'))
  })

  it('isolates child OpenCode SDK subsession events, uses unconstrained airi-worker model, and supports abort', async () => {
    const dir = makeTempDir('airi-cond-oc-')
    const cfg = loadHeadlessConfig({
      AIRI_DATA_DIR: dir,
      AIRI_PORT: '0',
      LLM_BASE_URL: 'https://example.invalid/v1',
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'deepseek-v4-flash',
    })

    const mainEvents = []
    const workerEvents = []
    const switchedModels = []
    const interruptedSessions = []
    let createdCounter = 0

    const mockOc = {
      sessions: {
        create: async ({ title }) => {
          createdCounter += 1
          return { id: `oc-child-${createdCounter}`, title }
        },
        switchModel: async payload => {
          switchedModels.push(payload)
          return { ok: true }
        },
        prompt: async () => ({ ok: true }),
        interrupt: async ({ sessionID }) => {
          interruptedSessions.push(sessionID)
          return { ok: true }
        },
      },
      message: {
        list: async () => ({ data: [] }),
      },
    }

    const fakeEngine = new HeadlessEngine(cfg, {
      mcpHandler: { listAllTools: () => [] },
      broadcast: (sid, evt) => {
        if (String(evt?.type || '').startsWith('conductor.'))
          workerEvents.push(evt)
        else
          mainEvents.push({ sid, evt })
      },
    })
    // Register unconstrained airi-worker provider inside opencode.json
    fakeEngine.writeOpenCodeWorkspaceConfig()
    const ocJson = JSON.parse(readFileSync(join(cfg.workspaceDir, 'opencode.json'), 'utf8'))
    expect(ocJson.provider.airi.models['deepseek-v4-flash'].limit.output).toBe(cfg.maxOutputTokens)
    expect(ocJson.provider['airi-worker'].models['deepseek-v4-flash'].limit.output).toBeGreaterThanOrEqual(8192)

    fakeEngine.engineType = 'opencode'
    fakeEngine.oc = mockOc

    const conductor = createConductorManager(cfg, {
      engine: fakeEngine,
      mcpHandler: { listAllTools: () => [] },
      broadcast: (sid, evt) => {
        if (String(evt?.type || '').startsWith('conductor.'))
          workerEvents.push(evt)
        else
          mainEvents.push({ sid, evt })
      },
    })
    cleanups.push(() => conductor.dispose())
    fakeEngine.setConductor(conductor)

    const w1 = await conductor.dispatch({
      role: 'reviewer',
      title: '独立代码审阅',
      goal: '核查 engine.mjs 事件隔离',
      track: 'opencode',
    })
    expect(w1.track).toBe('opencode')

    // Wait briefly for child session creation, model switch, & waiter arming
    for (let i = 0; i < 20; i++) {
      const snap = conductor.getWorker(w1.id)
      if (snap?.sessionId && snap?.status === 'running') break
      await new Promise(r => setTimeout(r, 20))
    }
    const active = conductor.getWorker(w1.id)
    expect(active.sessionId).toBe('oc-child-1')
    expect(switchedModels[0]?.model).toEqual({ providerID: 'airi-worker', id: 'deepseek-v4-flash' })
    expect(conductor.ownsSession('oc-child-1')).toBe(true)

    // Child SDK events route cleanly to conductor, leaving mainEvents completely untouched
    conductor.handleOpenCodeEvent({ type: 'session.tool.called', data: { sessionID: 'oc-child-1', id: 't1', toolName: 'read_file' } })
    conductor.handleOpenCodeEvent({ type: 'session.tool.success', data: { sessionID: 'oc-child-1', id: 't1', toolName: 'read_file', output: 'ok' } })
    conductor.handleOpenCodeEvent({ type: 'session.text.delta', data: { sessionID: 'oc-child-1', delta: '审阅完成：无 P0 缺陷。' } })
    conductor.handleOpenCodeEvent({ type: 'session.execution.succeeded', data: { sessionID: 'oc-child-1' } })

    for (let i = 0; i < 20; i++) {
      if (conductor.getWorker(w1.id)?.status === 'completed') break
      await new Promise(r => setTimeout(r, 20))
    }
    const done1 = conductor.getWorker(w1.id)
    expect(done1.status).toBe('completed')
    expect(done1.outputText).toContain('审阅完成：无 P0 缺陷。')
    expect(done1.tools[0].status).toBe('done')
    expect(mainEvents).toHaveLength(0)

    // Verify abort interrupts a running OpenCode child session cleanly
    const w2 = await conductor.dispatch({
      role: 'implementer',
      title: '长耗时任务测试中止',
      goal: '等待手动中止',
      track: 'opencode',
    })
    for (let i = 0; i < 20; i++) {
      const snap = conductor.getWorker(w2.id)
      if (snap?.sessionId && snap?.status === 'running') break
      await new Promise(r => setTimeout(r, 20))
    }
    const aborted = await conductor.abortWorker(w2.id, '用户取消')
    expect(aborted.status).toBe('aborted')
    expect(interruptedSessions).toContain('oc-child-2')
  })

  it('executes Lite worker subsession with unconstrained tokens & REST /conductor endpoints', async () => {
    const dir = makeTempDir('airi-cond-lite-')
    let seenMaxTokens = 0
    const llmServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      if (req.url === '/v1/chat/completions') {
        seenMaxTokens = body.max_tokens
        res.writeHead(200, { 'content-type': 'application/json' })
        if ((body.messages || []).every(m => m.role !== 'tool')) {
          return res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'tc_r1', type: 'function', function: { name: 'fs_read', arguments: JSON.stringify({ path: 'note.txt' }) } }],
              },
            }],
          }))
        }
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '已读取 note.txt，内容验证无误。' } }],
        }))
      }
      res.writeHead(404).end()
    })
    await new Promise(r => llmServer.listen(0, '127.0.0.1', r))
    const llmPort = llmServer.address().port
    cleanups.push(() => new Promise(r => llmServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_MAX_OUTPUT_TOKENS: '240',
      LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'deepseek-chat',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    writeFileSync(join(srv.cfg.workspaceDir, 'note.txt'), 'CONDUCTOR_NOTE_OK', 'utf8')
    const base = `http://127.0.0.1:${started.port}`

    // Reject missing goal cleanly with 400
    const badRes = await fetch(`${base}/conductor/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '缺目标测试' }),
    })
    expect(badRes.status).toBe(400)

    const goodRes = await fetch(`${base}/conductor/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        role: 'qa',
        title: '核对 workspace note.txt',
        goal: '调用 fs_read 检查 note.txt 内容',
        track: 'lite',
      }),
    }).then(r => r.json())
    expect(goodRes.ok).toBe(true)

    let settled = null
    for (let i = 0; i < 40; i++) {
      const list = await fetch(`${base}/conductor/workers`).then(r => r.json())
      settled = list.workers.find(w => w.id === goodRes.worker.id)
      if (settled?.status === 'completed' || settled?.status === 'failed') break
      await new Promise(r => setTimeout(r, 40))
    }
    expect(settled?.status).toBe('completed')
    expect(seenMaxTokens).toBeGreaterThanOrEqual(4096)
    expect(settled.outputText).toContain('已读取 note.txt')
    expect(settled.tools.some(t => t.name === 'fs_read' && t.status === 'done')).toBe(true)

    // Follow-up message via /conductor/send works cleanly
    const sent = await fetch(`${base}/conductor/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: settled.id, message: '再确认一行摘要' }),
    }).then(r => r.json())
    expect(sent.ok).toBe(true)
  })

  it('bridges Track 2 tasks to external DSH MCP bus and completes on [DONE] reply', async () => {
    const dir = makeTempDir('airi-cond-bus-')
    const busMessages = []
    let seq = 100
    const busServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const name = rpc?.params?.name
      const args = rpc?.params?.arguments || {}
      let result = {}
      if (name === 'comm_send') {
        seq += 1
        const entry = { id: seq, ts: new Date().toISOString(), ...args }
        busMessages.push(entry)
        result = entry
        // Simulate external lead posting completion back onto the bus shortly after dispatch
        const taskTagMatch = String(args.message || '').match(/\[(TASK:[^\]]+)\]/)
        if (taskTagMatch) {
          const tag = taskTagMatch[1]
          setTimeout(() => {
            seq += 1
            busMessages.push({
              id: seq,
              ts: new Date().toISOString(),
              from: 'lead',
              to: 'airi',
              category: 'task-result',
              message: `[${tag}] [DONE] DSH 协同团队已完成独立验收。`,
            })
          }, 80)
        }
      }
      else if (name === 'comm_read') {
        const after = Number(args.after || 0)
        result = { messages: busMessages.filter(m => m.id > after) }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } }))
    })
    await new Promise(r => busServer.listen(0, '127.0.0.1', r))
    const busPort = busServer.address().port
    cleanups.push(() => new Promise(r => busServer.close(r)))

    const cfg = loadHeadlessConfig({
      AIRI_DATA_DIR: dir,
      AIRI_PORT: '0',
      AIRI_EXTERNAL_COMM_URL: `http://127.0.0.1:${busPort}/mcp`,
    })
    const conductor = createConductorManager(cfg, {
      engine: { engineType: 'lite', activeModel: 'deepseek-chat' },
      mcpHandler: { listAllTools: () => [] },
      broadcast: () => {},
    })
    cleanups.push(() => conductor.dispose())

    const w = await conductor.dispatch({
      role: 'architect',
      title: '跨团队联调任务包',
      goal: '外派 DSH lead 执行联调验收',
      track: 'dsh-bus',
      target: 'lead',
    })
    expect(w.track).toBe('dsh-bus')
    expect(w.dshTaskId).toMatch(/^TASK:wrk-/)

    let done = null
    for (let i = 0; i < 40; i++) {
      done = conductor.getWorker(w.id)
      if (done?.status === 'completed') break
      await new Promise(r => setTimeout(r, 150))
    }
    expect(done?.status).toBe('completed')
    expect(done.outputText).toContain('DSH 协同团队已完成独立验收')
  })

  it('routes workspace turns to airi-worker and recovers studio output-limit tool truncations', async () => {
    const dir = makeTempDir('airi-opencode-provider-')
    const cfg = loadHeadlessConfig({
      AIRI_DATA_DIR: dir,
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      LLM_MODEL: 'deepseek-chat',
    })

    const switchedModels = []
    const promptCalls = []
    const eventsEmitted = []
    const fakeEngine = new HeadlessEngine(cfg, {
      mcpHandler: { listAllTools: () => [] },
      broadcast: (_sid, evt) => { eventsEmitted.push(evt) },
    })

    let studioCallCount = 0
    fakeEngine.engineType = 'opencode'
    fakeEngine.oc = {
      sessions: {
        switchModel: async payload => { switchedModels.push(payload) },
        prompt: async payload => {
          promptCalls.push(payload)
          if (payload.text.includes('[频道:workspace]')) {
            queueMicrotask(() => {
              fakeEngine.resolveExecutionWaiter('ses-main', { ok: true })
            })
            return {}
          }
          studioCallCount += 1
          queueMicrotask(() => {
            if (studioCallCount === 1) {
              fakeEngine.resolveExecutionWaiter('ses-main', {
                ok: false,
                error: 'Response still truncated after two output token limit continuations',
              })
            }
            else {
              fakeEngine.resolveExecutionWaiter('ses-main', { ok: true })
            }
          })
          return {}
        },
      },
      message: {
        list: async () => ({ data: [{ id: 'm-ok', time: { created: Date.now() }, type: 'assistant', content: [{ type: 'text', text: '搞定啦。' }] }] }),
      },
    }

    await fakeEngine.runOpenCodeTurn('ses-main', '写配置', 'workspace')
    expect(switchedModels[0]?.model).toEqual({ providerID: 'airi-worker', id: 'deepseek-chat' })

    switchedModels.length = 0
    eventsEmitted.length = 0
    await fakeEngine.runOpenCodeTurn('ses-main', '允许 快做吧', 'studio')
    expect(switchedModels.map(s => s.model.providerID)).toEqual(['airi', 'airi-worker', 'airi'])
    expect(promptCalls.length).toBe(3)
    expect(eventsEmitted.some(e => e.type === 'error')).toBe(false)
  })

  it('wires dedicated workerBaseUrl/workerApiKey/workerModel across opencode.json, OpenCode turns, and Lite conductor workers', async () => {
    const dir = makeTempDir('airi-worker-override-')
    const seenWorkerUrls = []
    const workerServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      seenWorkerUrls.push({ url: req.url, auth: req.headers.authorization, model: body.model })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Worker 验收通过' } }] }))
    })
    await new Promise(r => workerServer.listen(0, '127.0.0.1', r))
    const wPort = workerServer.address().port
    cleanups.push(() => new Promise(r => workerServer.close(r)))

    const cfg = loadHeadlessConfig({
      AIRI_DATA_DIR: dir,
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      LLM_BASE_URL: 'https://api.deepseek.com/v1',
      LLM_API_KEY: 'sk-main',
      LLM_MODEL: 'deepseek-chat',
      AIRI_WORKER_BASE_URL: `http://127.0.0.1:${wPort}/v1`,
      AIRI_WORKER_API_KEY: 'sk-worker-test',
      AIRI_WORKER_MODEL: 'gpt-6.2-sol',
    })

    const switched = []
    const eng = new HeadlessEngine(cfg, { mcpHandler: { listAllTools: () => [] }, broadcast: () => {} })
    eng.writeOpenCodeWorkspaceConfig()
    const ocJson = JSON.parse(readFileSync(join(cfg.workspaceDir, 'opencode.json'), 'utf8'))
    expect(ocJson.provider.airi.options.baseURL).toBe('https://api.deepseek.com/v1')
    expect(ocJson.provider['airi-worker'].options.baseURL).toBe(`http://127.0.0.1:${wPort}/v1`)
    expect(ocJson.provider['airi-worker'].options.apiKey).toBe('sk-worker-test')
    expect(ocJson.provider['airi-worker'].models['gpt-6.2-sol'].limit.output).toBeGreaterThanOrEqual(8192)

    eng.engineType = 'opencode'
    eng.oc = {
      sessions: {
        switchModel: async p => switched.push(p.model),
        prompt: async () => {
          queueMicrotask(() => eng.resolveExecutionWaiter('ses-w', { ok: true }))
          return {}
        },
      },
      message: { list: async () => ({ data: [{ id: 'm1', time: { created: Date.now() }, type: 'assistant', content: [{ type: 'text', text: 'ok' }] }] }) },
    }
    await eng.runOpenCodeTurn('ses-w', '做工程任务', 'workspace')
    await eng.runOpenCodeTurn('ses-w', '闲聊一句', 'studio')
    expect(switched).toEqual([
      { providerID: 'airi-worker', id: 'gpt-6.2-sol' },
      { providerID: 'airi', id: 'deepseek-chat' },
    ])

    const conductor = createConductorManager(cfg, {
      engine: { engineType: 'lite', activeModel: 'deepseek-chat' },
      mcpHandler: { listAllTools: () => [] },
      broadcast: () => {},
    })
    cleanups.push(() => conductor.dispose())
    const w = await conductor.dispatch({ role: 'implementer', title: 'worker override', goal: 'verify gpt-6.2-sol' })
    for (let i = 0; i < 30; i++) {
      if (conductor.getWorker(w.id)?.status === 'completed') break
      await new Promise(r => setTimeout(r, 40))
    }
    expect(conductor.getWorker(w.id)?.status).toBe('completed')
    expect(conductor.getWorker(w.id)?.model).toBe('gpt-6.2-sol')
    expect(seenWorkerUrls[0]).toEqual({ url: '/v1/chat/completions', auth: 'Bearer sk-worker-test', model: 'gpt-6.2-sol' })
  })
})
