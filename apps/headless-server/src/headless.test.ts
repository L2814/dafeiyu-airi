import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessConfig } from './config.mjs'
import { HeadlessEngine } from './engine.mjs'
import { extractZipEntries, getLive2dCoreInstallStatus, resolveOpenCodeSdkEntry } from './runtime-bootstrap.mjs'
import { createHeadlessServer } from './server.mjs'

const require = createRequire(import.meta.url)
const ptyFallback = require('./pty-fallback.cjs')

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

/** Build a valid minimal ZIP archive (deflated) in memory for pure-JS ZIP extraction testing. */
function buildTestZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    const compBuf = deflateRawSync(rawBuf)

    const localHdr = Buffer.alloc(30 + nameBuf.length)
    localHdr.writeUInt32LE(0x04034B50, 0)
    localHdr.writeUInt16LE(20, 4)
    localHdr.writeUInt16LE(8, 8) // deflate
    localHdr.writeUInt32LE(compBuf.length, 18)
    localHdr.writeUInt32LE(rawBuf.length, 22)
    localHdr.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(localHdr, 30)
    localParts.push(localHdr, compBuf)

    const cdHdr = Buffer.alloc(46 + nameBuf.length)
    cdHdr.writeUInt32LE(0x02014B50, 0)
    cdHdr.writeUInt16LE(20, 4)
    cdHdr.writeUInt16LE(20, 6)
    cdHdr.writeUInt16LE(8, 10)
    cdHdr.writeUInt32LE(compBuf.length, 20)
    cdHdr.writeUInt32LE(rawBuf.length, 24)
    cdHdr.writeUInt16LE(nameBuf.length, 28)
    cdHdr.writeUInt32LE(offset, 42)
    nameBuf.copy(cdHdr, 46)
    centralParts.push(cdHdr)

    offset += localHdr.length + compBuf.length
  }

  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054B50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

describe('headless-server core, PTY fallback & self-bootstrap', () => {
  it('isolates all paths cleanly under AIRI_DATA_DIR without C:\\tmp hardcoding', () => {
    const dir = makeTempDir('airi-hl-cfg-')
    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_PORT: '0', LLM_MODEL: 'm1,m2' })
    expect(cfg.dataDir).toBe(dir)
    expect(cfg.memoryFile.startsWith(dir)).toBe(true)
    expect(cfg.schedulesFile.startsWith(dir)).toBe(true)
    expect(cfg.runtimeAssetsDir.startsWith(dir)).toBe(true)
    expect(cfg.models).toEqual(['m1', 'm2'])
  })

  it('spawns commands and streams output/exit via cross-platform pty-fallback without node-pty', async () => {
    const output = []
    const proc = ptyFallback.spawn(process.execPath, ['-e', 'process.stdout.write("HEADLESS_PTY_OK")'], {})
    expect(proc.pid).toBeGreaterThan(0)
    proc.onData(chunk => output.push(chunk))
    const exit = await new Promise((resolve) => {
      proc.onExit(e => resolve(e))
    })
    expect(exit.exitCode).toBe(0)
    expect(output.join('')).toContain('HEADLESS_PTY_OK')
  })

  it('safely extracts Live2D Core from ZIP while stripping traversal paths', () => {
    const zip = buildTestZip([
      { name: '../../etc/passwd', data: 'bad' },
      { name: 'CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js', data: 'window.Live2DCubismCore={v:5};' },
    ])
    const extracted = extractZipEntries(zip)
    expect(extracted.map(e => e.name)).toEqual(['CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js'])
    expect(extracted[0].content.toString('utf8')).toContain('Live2DCubismCore')
  })

  it('runs end-to-end Lite ReAct turn installing Live2D Core via MCP tool + saving memory + hot-serving JS over HTTP', async () => {
    const dir = makeTempDir('airi-hl-e2e-')
    const webDir = join(dir, 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(join(webDir, 'index.html'), '<html><head></head><body>AIRI_WEB_OK</body></html>', 'utf8')

    // Local mock Cubism SDK ZIP hosted on test fixture
    const sdkZip = buildTestZip([
      { name: 'CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js', data: '/*! Live2D Mock Core */\nwindow.Live2DCubismCore = { installed: true };' },
    ])

    let llmStep = 0
    const mockServer = createServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      if (u.pathname === '/sdk.zip') {
        res.writeHead(200, { 'content-type': 'application/zip' })
        return res.end(sdkZip)
      }
      if (u.pathname === '/v1/chat/completions') {
        const chunks = []
        for await (const c of req) chunks.push(c)
        llmStep++
        res.writeHead(200, { 'content-type': 'application/json' })
        if (llmStep === 1) {
          return res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'tc-1',
                    type: 'function',
                    function: {
                      name: 'airi_install_live2d_core',
                      arguments: JSON.stringify({ url: `${mockBaseUrl}/sdk.zip` }),
                    },
                  },
                  {
                    id: 'tc-2',
                    type: 'function',
                    function: {
                      name: 'memory_save',
                      arguments: JSON.stringify({ description: '用户已安装 Live2D Core', importance: 8 }),
                    },
                  },
                ],
              },
            }],
          }))
        }
        return res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '已为你下载并安装 Live2D Core，现在可以直接热加载显示看板娘啦！',
            },
          }],
        }))
      }
      res.writeHead(404).end()
    })
    await new Promise(r => mockServer.listen(0, '127.0.0.1', r))
    const mockPort = mockServer.address().port
    const mockBaseUrl = `http://127.0.0.1:${mockPort}`
    cleanups.push(() => new Promise(r => mockServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_WEB_DIR: webDir,
      LLM_BASE_URL: `${mockBaseUrl}/v1`,
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'deepseek-chat',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    // Live2D Core initially absent
    expect(getLive2dCoreInstallStatus(srv.cfg).installed).toBe(false)

    // Verify web HTML host injects runtime reload patch
    const html = await fetch(`${base}/`).then(r => r.text())
    expect(html).toContain('__runtime_patch.js')
    expect(html).toContain('AIRI_WEB_OK')

    // Register a remote Windows companion node + verify MCP bus lists its tool
    const reg = await fetch(`${base}/api/nodes/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'win-desktop-1',
        name: 'Windows Companion',
        tools: [{ name: 'unity_import_package', description: 'Import unitypackage on Windows' }],
      }),
    }).then(r => r.json())
    expect(reg.ok).toBe(true)

    const toolsRpc = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }).then(r => r.json())
    const toolNames = toolsRpc.result.tools.map(t => t.name)
    expect(toolNames).toContain('airi_install_live2d_core')
    expect(toolNames).toContain('comm_send')
    expect(toolNames).toContain('unity_import_package')

    // Trigger chat turn -> AI calls airi_install_live2d_core + memory_save -> completes
    const chatRes = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '帮我把 Live2D Core 装回来' }),
    }).then(r => r.json())
    expect(chatRes.accepted).toBe(true)

    // Wait for async turn completion
    let coreOk = false
    for (let i = 0; i < 30; i++) {
      if (getLive2dCoreInstallStatus(srv.cfg).installed) {
        coreOk = true
        break
      }
      await new Promise(r => setTimeout(r, 80))
    }
    expect(coreOk).toBe(true)

    // Verify hot-served Live2D Core script URL works immediately
    const coreRes = await fetch(`${base}/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js`)
    expect(coreRes.status).toBe(200)
    expect(await coreRes.text()).toContain('window.Live2DCubismCore')

    // Verify memory & session history persisted cleanly
    await new Promise(r => setTimeout(r, 120))
    const mems = await fetch(`${base}/memories?q=Live2D`).then(r => r.json())
    expect(mems.items.length).toBeGreaterThanOrEqual(1)

    // Verify /api/config hot-reload and #/opencode compatible endpoints
    const cfgBefore = await fetch(`${base}/api/config`).then(r => r.json())
    expect(cfgBefore.hasApiKey).toBe(true)
    const cfgSaved = await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelChain: 'deepseek-reasoner,deepseek-chat' }),
    }).then(r => r.json())
    expect(cfgSaved.models).toEqual(['deepseek-reasoner', 'deepseek-chat'])
    const ms = await fetch(`${base}/games/milestones`).then(r => r.json())
    expect(ms.ok).toBe(true)
    const dg = await fetch(`${base}/daily-grind`).then(r => r.json())
    expect(dg.betterGiReady).toBe(false)

    // Verify DSH-compatible team bus roundtrip
    await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'comm_send', arguments: { from: 'airi', to: 'lead', message: 'headless ready' } },
      }),
    })
    const commRead = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'comm_read', arguments: {} } }),
    }).then(r => r.json())
    expect(commRead.result.content[0].text).toContain('headless ready')
  })

  it('boots cleanly with bundled OpenCode SDK when present on machine using pty-fallback', async () => {
    const dir = makeTempDir('airi-hl-oc-')
    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir })
    const sdkEntry = resolveOpenCodeSdkEntry(cfg)
    if (!sdkEntry || !existsSync(sdkEntry)) {
      return
    }

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'opencode',
      OC_SDK_ENTRY: sdkEntry,
      LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      LLM_API_KEY: 'dummy',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())

    expect(started.engineInfo.engineType).toBe('opencode')
    const health = await fetch(`http://127.0.0.1:${started.port}/health`).then(r => r.json())
    expect(health.ok).toBe(true)
    expect(health.engineType).toBe('opencode')
    expect(existsSync(join(srv.cfg.workspaceDir, 'opencode.json'))).toBe(true)
    expect(existsSync(join(srv.cfg.workspaceDir, 'AGENTS.md'))).toBe(true)
  }, 20_000)

  it('handles QQ sessions, group names, work-row filtering, /qq/quiet, OneBot HTTP send & qq_* MCP tools', async () => {
    const dir = makeTempDir('airi-hl-qq-')
    mkdirSync(join(dir, 'qq'), { recursive: true })
    writeFileSync(join(dir, 'qq', 'group-names.json'), JSON.stringify({
      200000008: { name: '大肥鱼测试群' },
    }), 'utf8')
    writeFileSync(join(dir, 'qq', 'history.jsonl'), `${JSON.stringify({
      ts: Date.now() - 1000,
      convo: 'private:100000004',
      nick: '大肥鱼小姐',
      text: '【工单汇报】内部巡检不应显示在QQ预览',
      kind: 'work',
      source: 'scheduler',
    })}\n`, 'utf8')

    const sentPayloads = []
    const mockQqServer = createServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      if (u.pathname === '/send_group_msg' || u.pathname === '/send_private_msg') {
        sentPayloads.push({ path: u.pathname, auth: req.headers.authorization, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 7788 } }))
      }
      if (u.pathname === '/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '收到啦~' } }] }))
      }
      res.writeHead(404).end()
    })
    await new Promise(r => mockQqServer.listen(0, '127.0.0.1', r))
    const qqPort = mockQqServer.address().port
    cleanups.push(() => new Promise(r => mockQqServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      LLM_BASE_URL: `http://127.0.0.1:${qqPort}/v1`,
      LLM_API_KEY: 'test-key',
      AIRI_ONEBOT_HTTP_URL: `http://127.0.0.1:${qqPort}`,
      AIRI_ONEBOT_TOKEN: 'qq-secret-tok',
      AIRI_QQ_SELF_ID: '100000001',
      AIRI_QQ_OWNER_ID: '100000004',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ whitelistGroups: [200000008] }),
    })

    await fetch(`${base}/onebot/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        post_type: 'message',
        message_type: 'group',
        group_id: 200000008,
        user_id: 123456,
        self_id: 100000001,
        message_id: 501,
        sender: { nickname: '群友A' },
        raw_message: '在吗大肥鱼',
      }),
    })

    // Allow standalone async QQ reply settle cleanly
    await new Promise(r => setTimeout(r, 200))

    const sessions = await fetch(`${base}/qq/sessions`).then(r => r.json())
    expect(sessions.selfId).toBe(100000001)
    expect(sessions.ownerId).toBe(100000004)
    expect(sessions.httpUrl).toBe(`http://127.0.0.1:${qqPort}`)
    const groupSession = sessions.sessions.find(s => s.convo === 'group:200000008')
    expect(groupSession?.title).toBe('大肥鱼测试群')
    expect(groupSession?.avatar).toContain('200000008')
    const ownerSession = sessions.sessions.find(s => s.convo === 'private:100000004')
    expect(ownerSession?.count).toBe(0)

    const msgs = await fetch(`${base}/qq/messages?convo=group:200000008`).then(r => r.json())
    expect(msgs.messages.some(m => m.text === '在吗大肥鱼')).toBe(true)

    const quietRes = await fetch(`${base}/qq/quiet`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    }).then(r => r.json())
    expect(quietRes.enabled).toBe(true)

    const mcpSend = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'qq_send', arguments: { convo: 'private:100000004', text: '晚上好主人' } },
      }),
    }).then(r => r.json())
    const parsedMcp = JSON.parse(mcpSend.result.content[0].text)
    expect(parsedMcp.ok).toBe(true)
    expect(sentPayloads.some(p => p.path === '/send_private_msg' && p.auth === 'Bearer qq-secret-tok' && p.body.message === '晚上好主人')).toBe(true)
  })

  it('forwards /tts and /stt cleanly to OpenAI-compatible sidecar endpoints and reports 503/400 accurately', async () => {
    const dir = makeTempDir('airi-hl-voice-')
    const seen = []
    const voiceServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = Buffer.concat(chunks)
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      seen.push({ method: req.method, path: u.pathname, query: u.search, ctype: req.headers['content-type'] || '', rawText: body.toString('utf8') })
      if (u.pathname === '/v1/audio/speech' && req.method === 'POST') {
        const parsed = JSON.parse(body.toString('utf8'))
        expect(parsed.input).toBe('测试口型同步')
        expect(parsed.voice).toBe('tribbie')
        res.writeHead(200, { 'content-type': 'audio/wav' })
        return res.end(Buffer.from('RIFF_MOCK_WAV'))
      }
      if (u.pathname === '/v1/audio/transcriptions' && req.method === 'POST') {
        expect(req.headers['content-type']).toContain('multipart/form-data')
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ text: '你好大肥鱼', language: 'zh', level: { seconds: 1.2, peak: 8200, rms: 1400 } }))
      }
      res.writeHead(404).end()
    })
    await new Promise(r => voiceServer.listen(0, '127.0.0.1', r))
    const vPort = voiceServer.address().port
    cleanups.push(() => new Promise(r => voiceServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_TTS_URL: `http://127.0.0.1:${vPort}`,
      AIRI_STT_URL: `http://127.0.0.1:${vPort}`,
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    const ttsRes = await fetch(`${base}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '测试口型同步', voice: 'tribbie' }),
    })
    expect(ttsRes.status).toBe(200)
    expect(await ttsRes.text()).toBe('RIFF_MOCK_WAV')

    const emptyStt = await fetch(`${base}/stt`, { method: 'POST', body: Buffer.alloc(0) })
    expect(emptyStt.status).toBe(400)

    const sttRes = await fetch(`${base}/stt?filename=mic.webm&language=zh`, {
      method: 'POST',
      headers: { 'content-type': 'audio/webm' },
      body: Buffer.from('WEBM_FAKE_BYTES'),
    }).then(r => r.json())
    expect(sttRes.ok).toBe(true)
    expect(sttRes.text).toBe('你好大肥鱼')
    expect(sttRes.level?.peak).toBe(8200)
    expect(seen.some(s => s.path === '/v1/audio/speech')).toBe(true)
    expect(seen.some(s => s.path === '/v1/audio/transcriptions' && s.rawText.includes('WEBM_FAKE_BYTES'))).toBe(true)
  })

  it('completes runOpenCodeTurn immediately on session.execution.succeeded without 7s quiet/settle stall or dropping repeated deltas', async () => {
    const dir = makeTempDir('airi-hl-fast-turn-')
    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_PORT: '0', AIRI_NO_DESKTOP_AUTODETECT: '1' })
    const eventsOut = []
    const mcpStub = { listAllTools: () => [], callTool: async () => ({}) }
    const engine = new HeadlessEngine(cfg, {
      mcpHandler: mcpStub,
      broadcast: (_sid, evt) => eventsOut.push({ dt: performance.now(), ...evt }),
    })

    const eventQueue = []
    let notifyQueue = null
    let closeStream = false
    function emitSdkEvent(ev) {
      eventQueue.push(ev)
      const fn = notifyQueue
      notifyQueue = null
      fn?.()
    }
    const sdkEvents = {
      async *[Symbol.asyncIterator]() {
        while (!closeStream) {
          while (eventQueue.length > 0) {
            const ev = eventQueue.shift()
            if (!ev) return
            yield ev
          }
          await new Promise((resolve) => { notifyQueue = resolve })
        }
      },
    }
    const oldAssistant = { id: 'msg-old-a', type: 'assistant', time: { created: 1000 }, content: [{ type: 'text', text: '旧回复' }] }
    const newAssistant = { id: 'msg-new-a', type: 'assistant', time: { created: 2000 }, content: [{ type: 'text', text: '哈哈好' }] }
    let listCalls = 0
    engine.engineType = 'opencode'
    engine.oc = {
      events: { subscribe: () => sdkEvents },
      sessions: {
        get: async () => ({ id: 'ses-1' }),
        prompt: async () => {
          setTimeout(() => {
            emitSdkEvent({ type: 'session.text.delta', data: { sessionID: 'ses-1', delta: '哈' } })
            emitSdkEvent({ type: 'session.text.delta', data: { sessionID: 'ses-1', delta: '哈' } })
            emitSdkEvent({ type: 'session.text.delta', data: { sessionID: 'ses-1', delta: '好' } })
            emitSdkEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses-1' } })
          }, 15)
        },
      },
      message: {
        // Return newest-first (exact shape observed from @opencode/sdk)
        list: async () => {
          listCalls += 1
          return { data: listCalls <= 1 ? [oldAssistant] : [newAssistant, oldAssistant] }
        },
      },
    }
    void engine.pumpOpenCodeEvents()

    const t0 = performance.now()
    await engine.runOpenCodeTurn('ses-1', '测试')
    const elapsedMs = performance.now() - t0
    closeStream = true
    emitSdkEvent(null)

    const textCombined = eventsOut.filter(e => e.type === 'text').map(e => e.text).join('')
    expect(textCombined).toBe('哈哈好')
    expect(eventsOut.some(e => e.type === 'done')).toBe(true)
    // Must complete in ~30ms instead of blocking on 900ms waitForQuiet + 6000ms settle timeout.
    expect(elapsedMs).toBeLessThan(400)
  })

  it('fixes #4003 session hygiene: lite reset persists immediately, fake ids get 400 without polluting state, lite errors close turns', async () => {
    const dir = makeTempDir('airi-4003-')
    const llmServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const lastUser = [...(body.messages || [])].reverse().find(m => m.role === 'user')?.content || ''
      if (String(lastUser).includes('TRIGGER_ERR')) {
        res.writeHead(500, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: 'forced lite failure' } }))
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '一切正常。' } }] }))
    })
    await new Promise(r => llmServer.listen(0, '127.0.0.1', r))
    const llmPort = llmServer.address().port
    cleanups.push(() => new Promise(r => llmServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'deepseek-chat',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    // P0-2: reset session immediately persists and accepts /chat -> 200
    const resetRes = await fetch(`${base}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reset: true, title: 'reset-check' }),
    }).then(r => r.json())
    expect(resetRes.sessionID).toMatch(/^lite-/)
    expect(await srv.engine.hasSession(resetRes.sessionID)).toBe(true)

    const chatOk = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: resetRes.sessionID, text: 'hello after reset' }),
    })
    expect(chatOk.status).toBe(200)
    let st
    for (let i = 0; i < 60; i++) {
      st = await fetch(`${base}/state?sessionID=${encodeURIComponent(resetRes.sessionID)}`).then(r => r.json())
      if (st.messages.length >= 2) break
      await new Promise(r => setTimeout(r, 50))
    }
    expect(st.messages.length).toBeGreaterThanOrEqual(2)

    // P1-4: /state with fake id must NOT register it into liteSessions; /session with fake id must 400 and keep currentSession intact
    await fetch(`${base}/state?sessionID=fake-id-x`).then(r => r.json())
    const chatAfterFakeState = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: 'fake-id-x', text: 'hijack' }),
    })
    expect(chatAfterFakeState.status).toBe(400)

    const sessionSwitchFake = await fetch(`${base}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: 'fake-id-y' }),
    })
    expect(sessionSwitchFake.status).toBe(400)
    const healthAfter = await fetch(`${base}/health`).then(r => r.json())
    expect(healthAfter.sessionID).toBe(resetRes.sessionID)

    // P1-3: lite error broadcasts both `error` AND closing `done` so UI never stays busy forever
    const capturedEvents = []
    srv.engine.broadcast = (_sid, evt) => capturedEvents.push(evt)
    await srv.engine.runLiteTurn(resetRes.sessionID, 'TRIGGER_ERR', 'workspace')
    expect(capturedEvents.some(e => e.type === 'error' && String(e.message).includes('forced lite failure'))).toBe(true)
    expect(capturedEvents.some(e => e.type === 'done' && e.error)).toBe(true)
  })

  it('mounts game_pack and game_orch MCP servers into opencode workspace config and exposes game-pack HTTP endpoints', async () => {
    const dir = makeTempDir('airi-game-wire-')
    const cfg = loadHeadlessConfig({
      AIRI_DATA_DIR: dir,
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
    })
    cfg.detectedCompat = { ...cfg.detectedCompat, stardewMcp: true }
    const engine = new HeadlessEngine(cfg, {
      mcpHandler: { listAllTools: () => [], handleRequest: async () => ({}) },
      broadcast: () => {},
    })
    engine.setListenPort(18999)
    engine.writeOpenCodeWorkspaceConfig()

    const ocJson = JSON.parse(readFileSync(join(cfg.workspaceDir, 'opencode.json'), 'utf8'))
    expect(ocJson.mcp.game_pack?.type).toBe('local')
    expect(ocJson.mcp.game_pack?.command?.[1]).toContain('game-pack-mcp.mjs')
    expect(ocJson.mcp.game_orch?.type).toBe('local')
    expect(ocJson.mcp.game_orch?.environment?.OC_BRAIN_URL).toBe('http://127.0.0.1:18999')
    expect(ocJson.mcp.bettergi?.type).toBe('local')
    expect(ocJson.mcp.bettergi?.command?.[1]).toContain('bettergi-mcp.mjs')
    expect(ocJson.mcp.daily_grind?.type).toBe('local')
    expect(ocJson.mcp.stardew?.url).toBe('http://127.0.0.1:18080/mcp')

    const agentsMd = readFileSync(join(cfg.workspaceDir, 'AGENTS.md'), 'utf8')
    expect(agentsMd).toContain('game_pack')
    expect(agentsMd).toContain('game_bridge_call')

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

    const fleet = await fetch(`${base}/fleet/status`).then(r => r.json())
    expect(fleet.ok).toBe(true)
    expect(fleet.available).toBe(true)
    expect(Array.isArray(fleet.games)).toBe(true)
    expect(fleet.games.some(g => g.id === 'stardew')).toBe(true)

    const ms = await fetch(`${base}/games/milestones?game=stardew`).then(r => r.json())
    expect(ms.ok).toBe(true)
    expect(ms.milestones?.stardew?.gameId).toBe('stardew')

    const skills = await fetch(`${base}/games/skills/search?game=stardew&query=farming`).then(r => r.json())
    expect(skills.ok).toBe(true)
    expect(skills.matches.some(m => m.id === 'stardew-guide:farming')).toBe(true)
  })

  it('writes context/compaction settings into opencode.json, isolates studio vs workspace sessions, and auto-rotates sessions with handoff', async () => {
    const dir = makeTempDir('airi-rotate-')
    const seenPrompts = []
    const llmServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      seenPrompts.push({ model: body.model, messages: body.messages })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `回第${seenPrompts.length}轮` } }],
        usage: { prompt_tokens: 1200, completion_tokens: 12 },
      }))
    })
    await new Promise(r => llmServer.listen(0, '127.0.0.1', r))
    const llmPort = llmServer.address().port
    cleanups.push(() => new Promise(r => llmServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
      LLM_API_KEY: 'sk-test',
      LLM_MODEL: 'deepseek-chat',
      AIRI_WORKER_MODEL: 'gpt-6.2-sol',
      AIRI_SESSION_MAX_TURNS: '2',
      AIRI_SESSION_IDLE_ROTATE_MINUTES: '30',
      AIRI_SESSION_MAX_TOKENS: '20000',
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    // 1. Check opencode.json context window + native compaction settings
    srv.engine.writeOpenCodeWorkspaceConfig()
    const ocJson = JSON.parse(readFileSync(join(srv.cfg.workspaceDir, 'opencode.json'), 'utf8'))
    expect(ocJson.compaction).toEqual({ auto: true, background: true })
    expect(ocJson.provider.airi.models['deepseek-chat'].limit.context).toBe(64000)
    expect(ocJson.provider['airi-worker'].models['gpt-6.2-sol'].limit.context).toBe(96000)

    // 2. Two turns on same studio session stay together; turn 3 rotates with handoff
    const r1 = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '第一轮聊原神队伍', channel: 'studio' }),
    }).then(r => r.json())
    await new Promise(r => setTimeout(r, 120))

    const r2 = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '第二轮记下圣遗物秘境', sessionID: r1.sessionID, channel: 'studio' }),
    }).then(r => r.json())
    expect(r2.sessionID).toBe(r1.sessionID)
    expect(r2.rotatedFrom).toBeUndefined()
    await new Promise(r => setTimeout(r, 120))

    const sseEvents = []
    const origBroadcast = srv.engine.broadcast
    srv.engine.broadcast = (sid, evt) => { sseEvents.push({ sid, evt }); origBroadcast(sid, evt) }

    const r3 = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '第三轮继续刚才话题', sessionID: r1.sessionID, channel: 'studio' }),
    }).then(r => r.json())
    await new Promise(r => setTimeout(r, 150))

    expect(r3.rotatedFrom).toBe(r1.sessionID)
    expect(r3.rotateReason).toBe('turns')
    expect(r3.sessionID).not.toBe(r1.sessionID)
    expect(srv.engine.isSessionVisibleTo(r1.sessionID, r3.sessionID)).toBe(true)
    expect(sseEvents.some(x => x.evt?.type === 'session' && x.evt?.sessionID === r3.sessionID)).toBe(true)

    const turn3PromptText = JSON.stringify(seenPrompts[2]?.messages || [])
    expect(turn3PromptText).toContain('自动新会话衔接')
    expect(turn3PromptText).toContain('第一轮聊原神队伍')

    // Old session remains readable for history view
    const oldState = await fetch(`${base}/state?sessionID=${encodeURIComponent(r1.sessionID)}`).then(r => r.json())
    expect(oldState.sessionID).toBe(r1.sessionID)
    expect(oldState.messages.length).toBeGreaterThanOrEqual(4)

    // 2b. Continue on r3 for another rotation and verify SASH Upper Sash retains rotation #1 episode across sawtooth resets
    await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '第四轮确认树脂采集站', sessionID: r3.sessionID, channel: 'studio' }),
    }).then(r => r.json())
    await new Promise(r => setTimeout(r, 120))

    const r5 = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '第五轮触发第二次切会话', sessionID: r3.sessionID, channel: 'studio' }),
    }).then(r => r.json())
    await new Promise(r => setTimeout(r, 150))
    expect(r5.rotatedFrom).toBe(r3.sessionID)
    const turn5PromptText = JSON.stringify(seenPrompts[seenPrompts.length - 1]?.messages || [])
    expect(turn5PromptText).toContain('SASH 上层情节记忆')
    expect(turn5PromptText).toContain('第一轮聊原神队伍')

    // 3. Switching to workspace channel isolates into its own session & gpt-6.2-sol
    const w1 = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '切到工作舱跑任务', sessionID: r3.sessionID, channel: 'workspace' }),
    }).then(r => r.json())
    await new Promise(r => setTimeout(r, 150))
    expect(w1.sessionID).not.toBe(r3.sessionID)
    expect(w1.model).toBe('gpt-6.2-sol')
    expect(seenPrompts[seenPrompts.length - 1]?.model).toBe('gpt-6.2-sol')

    // 4. Token-based and idle-based rotation detection helpers
    // This file sets AIRI_SESSION_MAX_TOKENS=20000, so 25000 is above the token ceiling.
    // Raise the turns ceiling first (env sets AIRI_SESSION_MAX_TURNS=2), otherwise the turns rule
    // would short-circuit at turns=4 and the token assertion below could never be reached.
    srv.cfg.sessionMaxTurns = 10
    srv.engine.sessionPromptTokens.set(w1.sessionID, 25000)
    // A single turn at 25k must NOT rotate: that is exactly the reported "1 轮 25k 就切会话"
    // bug (tool output counted into measuredPrompt). Do not restore the old 'tokens' expectation.
    expect(srv.engine.inspectRotationNeed(w1.sessionID, { turns: 1, updatedAt: new Date().toISOString() })).toBe(null)
    // Once the session has the minimum number of turns, the same 25k does rotate on tokens.
    expect(srv.engine.inspectRotationNeed(w1.sessionID, { turns: 4, updatedAt: new Date().toISOString() })?.reason).toBe('tokens')
    expect(srv.engine.inspectRotationNeed('idle-s', {
      turns: 4,
      updatedAt: new Date(Date.now() - 35 * 60_000).toISOString(),
    }, Date.now())?.reason).toBe('idle')
  })
})
