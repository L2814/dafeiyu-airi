import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHeadlessServer } from './server.mjs'

const cleanups = []

const MEDIAPIPE_FILES = [
  '_sdk/mediapipe/vision_bundle.mjs',
  '_sdk/mediapipe/face_landmarker.task',
  '_sdk/mediapipe/wasm/vision_wasm_internal.js',
  '_sdk/mediapipe/wasm/vision_wasm_internal.wasm',
  '_sdk/mediapipe/wasm/vision_wasm_module_internal.js',
  '_sdk/mediapipe/wasm/vision_wasm_module_internal.wasm',
]

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeStage(root) {
  for (const rel of MEDIAPIPE_FILES) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), rel.endsWith('.wasm') ? new Uint8Array([0, 97, 115, 109]) : `content of ${rel}\n`)
  }
  mkdirSync(join(root, 'live2d', 'model'), { recursive: true })
  writeFileSync(join(root, 'live2d', 'model', 'model3.json'), '{"Version":3}')
  writeFileSync(join(root, 'live2d', 'model', 'texture.png'), new Uint8Array([137, 80, 78, 71]))
  writeFileSync(join(root, 'live2d', 'model', 'model.moc3'), new Uint8Array([77, 79, 67, 51]))
  writeFileSync(join(root, '_sdk', 'notes.txt'), 'sdk notes')
  writeFileSync(join(root, 'secret.txt'), 'do not serve anonymously')
}

async function startServer(env) {
  const srv = await createHeadlessServer(env)
  const started = await srv.start()
  cleanups.push(() => srv.stop())
  return `http://127.0.0.1:${started.port}`
}

afterEach(async () => {
  while (cleanups.length > 0)
    await cleanups.pop()()
})

describe('/models static assets', () => {
  it('keeps only the MediaPipe files public and serves other models with the token', async () => {
    const store = makeTempDir('airi-models-')
    const root = join(store, 'stage')
    const dataDir = join(store, 'data')
    const webDir = join(store, 'web')
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(webDir, { recursive: true })
    writeFileSync(join(webDir, 'index.html'), '<html></html>')
    makeStage(root)
    writeFileSync(join(store, 'outside.txt'), 'outside')

    // webDir is set on purpose. GET requests for the web shell stay public, but /models must
    // not ride that exception.
    const base = await startServer({
      AIRI_DATA_DIR: dataDir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_MODEL_ROOT: root,
      AIRI_WEB_DIR: webDir,
      AIRI_AUTH_TOKEN: 'test-token-123',
    })

    for (const rel of MEDIAPIPE_FILES) {
      const res = await fetch(`${base}/models/${rel}`)
      expect(res.status, rel).toBe(200)
    }

    const bundle = await fetch(`${base}/models/_sdk/mediapipe/vision_bundle.mjs`)
    expect(bundle.headers.get('content-type')).toContain('text/javascript')
    expect(bundle.headers.get('access-control-allow-origin')).toBe('*')
    const wasm = await fetch(`${base}/models/_sdk/mediapipe/wasm/vision_wasm_internal.wasm`)
    expect(wasm.headers.get('content-type')).toBe('application/wasm')

    // Unrelated and non-MediaPipe model files need the token.
    for (const rel of ['live2d/model/model3.json', 'live2d/model/texture.png', 'live2d/model/model.moc3', '_sdk/notes.txt', 'secret.txt'])
      expect((await fetch(`${base}/models/${rel}`)).status, rel).toBe(401)

    const auth = { authorization: 'Bearer test-token-123' }
    const modelJson = await fetch(`${base}/models/live2d/model/model3.json`, { headers: auth })
    expect(modelJson.status).toBe(200)
    expect(await modelJson.text()).toBe('{"Version":3}')

    const png = await fetch(`${base}/models/live2d/model/texture.png`, { headers: auth })
    expect(png.status).toBe(200)
    expect(png.headers.get('content-type')).toBe('image/png')
    expect(png.headers.get('access-control-allow-origin')).toBe('*')

    const moc3 = await fetch(`${base}/models/live2d/model/model.moc3`, { headers: auth })
    expect(moc3.status).toBe(200)
    expect(moc3.headers.get('content-type')).toBe('application/octet-stream')

    // The header token works too, and a wrong token stays locked out.
    expect((await fetch(`${base}/models/live2d/model/model3.json`, { headers: { 'x-airi-token': 'test-token-123' } })).status).toBe(200)
    expect((await fetch(`${base}/models/live2d/model/model3.json`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401)

    // Traversal never leaks outside files. Anonymous gets the auth error, token gets 403.
    for (const p of ['/models/..%2foutside.txt', '/models/..%2f..%2foutside.txt']) {
      const anon = await fetch(`${base}${p}`)
      expect(anon.status, `${p} anon`).not.toBe(200)
      const withToken = await fetch(`${base}${p}`, { headers: auth })
      expect(withToken.status, `${p} token`).toBe(403)
    }

    // The web shell stays public, while API routes keep their existing auth.
    expect((await fetch(`${base}/`)).status).toBe(200)
    expect((await fetch(`${base}/api/status`)).status).toBe(401)
    expect((await fetch(`${base}/api/status`, { headers: auth })).status).not.toBe(401)
  })

  it('keeps the whole model root public when no token is configured', async () => {
    const store = makeTempDir('airi-models-open-')
    const root = join(store, 'stage')
    const dataDir = join(store, 'data')
    mkdirSync(dataDir, { recursive: true })
    makeStage(root)
    writeFileSync(join(store, 'outside.txt'), 'outside')

    const base = await startServer({
      AIRI_DATA_DIR: dataDir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_MODEL_ROOT: root,
    })

    expect((await fetch(`${base}/models/live2d/model/model3.json`)).status).toBe(200)
    expect((await fetch(`${base}/models/live2d/model/texture.png`)).status).toBe(200)
    expect((await fetch(`${base}/models/secret.txt`)).status).toBe(200)
    expect((await fetch(`${base}/models/_sdk/mediapipe/vision_bundle.mjs`)).status).toBe(200)
    expect((await fetch(`${base}/models/..%2foutside.txt`)).status).toBe(403)
  })
})
