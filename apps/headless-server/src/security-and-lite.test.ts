import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessConfig, resolveWorkbuddyApiKey } from './config.mjs'
import { createHeadlessServer } from './server.mjs'

const dirs: string[] = []
const servers: Array<() => Promise<void>> = []

function makeTempDir() {
  const d = mkdtempSync(join(tmpdir(), 'airi-sec-test-'))
  dirs.push(d)
  return d
}

afterEach(async () => {
  while (servers.length) {
    try { await servers.pop()!() } catch {}
  }
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('Headless Security & runLiteTurn Multi-Step Tool Loop (Batch 1)', () => {
  it('blocks evil CORS origin, enforces AIRI_AUTH_TOKEN, prevents sibling path traversal, and rejects >2MB JSON with 413', async () => {
    const dataDir = makeTempDir()
    const assetsDir = join(dataDir, 'runtime-assets')
    const siblingDir = join(dataDir, 'runtime-assets-secret')
    mkdirSync(assetsDir, { recursive: true })
    mkdirSync(siblingDir, { recursive: true })
    writeFileSync(join(assetsDir, 'ok.txt'), 'hello')
    writeFileSync(join(siblingDir, 'leak.txt'), 'secret')

    const srv = await createHeadlessServer({
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_DATA_DIR: dataDir,
      AIRI_AUTH_TOKEN: 'test-secret-token',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_DISABLE_HEADLESS_ONEBOT_WS: '1',
    })
    const info = await srv.start()
    servers.push(() => srv.stop())
    const base = `http://127.0.0.1:${info.port}`

    // 1. CORS rejects untrusted Origin
    const preflight = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    })
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()

    const localPreflight = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://127.0.0.1:5173' },
    })
    expect(localPreflight.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173')

    // 2. Bearer auth rejects unauthorized, accepts valid token
    const unauth = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(unauth.status).toBe(401)

    const authed = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer test-secret-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(authed.status).toBe(200)

    // 3. Static asset path traversal & sibling-prefix check (%2f survives URL normalization before decodeURIComponent)
    const traversal = await fetch(`${base}/runtime-assets/..%2fruntime-assets-secret%2fleak.txt`)
    expect(traversal.status).toBe(403)
    const dirRead = await fetch(`${base}/runtime-assets/sub%2f..`)
    expect(dirRead.status).toBe(403)
    const okAsset = await fetch(`${base}/runtime-assets/ok.txt`)
    expect(okAsset.status).toBe(200)

    // 4. Body size > 2MB returns 413
    const huge = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(2_200_000) })
    const tooLarge = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer test-secret-token',
      },
      body: huge,
    })
    expect(tooLarge.status).toBe(413)
  })

  it('runLiteTurn forwards assistant tool_calls and tool result to step 2', async () => {
    const recordedRequests: Array<any> = []
    const mockLlm = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      recordedRequests.push(body)

      res.writeHead(200, { 'content-type': 'application/json' })
      if (recordedRequests.length === 1) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'team_list_unread', arguments: '{}' } }],
            },
          }],
        }))
      } else {
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Tool output received cleanly.' } }],
        }))
      }
    })
    await new Promise<void>(r => mockLlm.listen(0, '127.0.0.1', () => r()))
    const addr = mockLlm.address() as any
    servers.push(() => new Promise<void>(r => mockLlm.close(() => r())))

    const dataDir = makeTempDir()
    const srv = await createHeadlessServer({
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_DATA_DIR: dataDir,
      AIRI_ENGINE: 'lite',
      OPENAI_BASE_URL: `http://127.0.0.1:${addr.port}`,
      OPENAI_API_KEY: 'dummy-key',
      AIRI_MODELS: 'mock-model',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_DISABLE_HEADLESS_ONEBOT_WS: '1',
    })
    await srv.start()
    servers.push(() => srv.stop())

    await srv.engine.runLiteTurn('ses-multi', 'Check team messages')
    expect(recordedRequests).toHaveLength(2)
    const step2Msgs = recordedRequests[1].messages
    expect(step2Msgs.some((m: any) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls[0].id === 'tc_1')).toBe(true)
    expect(step2Msgs.some((m: any) => m.role === 'tool' && m.tool_call_id === 'tc_1')).toBe(true)
  })

  it('resolveWorkbuddyApiKey reads explicit env or wb2api config and falls back safely in test mode', () => {
    expect(resolveWorkbuddyApiKey({ AIRI_NO_DESKTOP_AUTODETECT: '1' })).toBe('workbuddy-local-key')
    expect(resolveWorkbuddyApiKey({ AIRI_NO_DESKTOP_AUTODETECT: '1', AIRI_WORKBUDDY_API_KEY: 'wb-env-secret' })).toBe('wb-env-secret')
    const d = makeTempDir()
    const cfgPath = join(d, 'wb-config.json')
    writeFileSync(cfgPath, '\uFEFF' + JSON.stringify({ listen: '127.0.0.1:7863', api_key: 'wb-file-secret' }), 'utf8')
    expect(resolveWorkbuddyApiKey({ AIRI_WB2API_CONFIG: cfgPath, AIRI_NO_DESKTOP_AUTODETECT: '0', NODE_ENV: 'production' })).toBe('wb-file-secret')

    // Ambient DEEPSEEK_API_KEY must not override stored key for a non-deepseek endpoint like wb2api
    const dataDir = makeTempDir()
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
      llmBaseUrl: 'http://127.0.0.1:7863/v1',
      llmApiKey: 'wb-stored-key',
      modelChain: 'hy4flash-free',
    }), 'utf8')
    const loaded = loadHeadlessConfig({ AIRI_DATA_DIR: dataDir, DEEPSEEK_API_KEY: 'ds-ambient-key', AIRI_NO_DESKTOP_AUTODETECT: '1' })
    expect(loaded.llmApiKey).toBe('wb-stored-key')
  })
})
