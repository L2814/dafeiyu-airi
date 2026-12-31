import { createDiagnosticQueue } from './agent-core/diagnostic-queue.mjs'
import { inspectDesktop } from './agent-core/diagnostics.mjs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createBuiltinMcpHandler, readTeamMessages, RemoteNodeRegistry } from './builtin-mcp.mjs'
import { detectLocalDesktopCompat, ensureDefaultFiles, loadHeadlessConfig, saveHeadlessConfig } from './config.mjs'
import { createConductorManager } from './conductor.mjs'
import { getDailyGrindSnapshot, handleDailyTool } from './daily-grind.mjs'
import { HeadlessEngine } from './engine.mjs'
import { createHttpEngine } from './engine-http.mjs'
import { createHeadlessGamesController } from './games.mjs'
import { createLive2dController } from './live2d-control.mjs'
import { createMilltinaBridge } from './milltina-bridge.mjs'
import { createXiaoaiController } from './xiaoai-speaker.mjs'
import { createXiaoaiVoiceLoop } from './xiaoai-voice-loop.mjs'
import {
  addImageMemory,
  addMemoryItem,
  fetchAndCacheQqImage,
  findCachedQqImage,
  listQqMessages,
  listQqSessions,
  loadMemories,
  QQ_IMAGE_EXT_MIME,
  qqMediaCacheKey,
  readQqConfig,
  saveQqConfig,
  sendQqMessage,
  syncPersonaAgentsMd,
  validateQqMediaUrl,
} from './memory-store.mjs'
import {
  applyRegexPipeline,
  compilePromptPack,
  ensurePersonaPack,
  importSillyTavernArtifact,
  sanitizeSpeechText,
  setPersonaEntryEnabled,
} from './prompt-orchestration.mjs'
import { createHeadlessQqClient } from './qq-onebot-client.mjs'
import {
  getLive2dCoreInstallStatus,
  installLive2dCore,
  installOpenCodeEngine,
} from './runtime-bootstrap.mjs'
import { createSchedule, deleteSchedule, listSchedules, startHeadlessScheduler } from './scheduler.mjs'

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.moc3': 'application/octet-stream',
  '.task': 'application/octet-stream',
}

// The /models route is public even when AIRI_AUTH_TOKEN is set, because the MediaPipe wasm
// loader fetches its files without an Authorization header. Only the exact vendored MediaPipe
// files are public. Every other model asset goes through the normal token check.
const MODELS_PUBLIC_FILES = new Set([
  '_sdk/mediapipe/vision_bundle.mjs',
  '_sdk/mediapipe/face_landmarker.task',
  '_sdk/mediapipe/wasm/vision_wasm_internal.js',
  '_sdk/mediapipe/wasm/vision_wasm_internal.wasm',
  '_sdk/mediapipe/wasm/vision_wasm_module_internal.js',
  '_sdk/mediapipe/wasm/vision_wasm_module_internal.wasm',
])
function isPublicModelPath(pathname) {
  return MODELS_PUBLIC_FILES.has(pathname.slice('/models/'.length))
}

const RUNTIME_PATCH_JS = `(() => {
  window.__airiReloadLive2DCore = function () {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js?t=' + Date.now();
      s.onload = () => resolve(true);
      s.onerror = (e) => reject(e);
      document.head.appendChild(s);
    });
  };
})();`

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024
const MAX_MEDIA_BODY_BYTES = 25 * 1024 * 1024
// GET /tts?text=... carries the line in the URL; 2000 CJK chars percent-encode to ~18 KB,
// which is over Node's default 16 KB header cap, so the server raises it explicitly.
const MAX_TTS_TEXT_CHARS = 2000
const MAX_HEADER_BYTES = 64 * 1024
// `<audio>` cannot read response headers, so the page has no way to tell a real stream
// (`audio/wav`) from the sidecar's slow remote fallback (`audio/mpeg`, ~10 s to first byte).
// We remember what the last synthesis for a text actually returned and expose it read-only,
// so the renderer can judge by content-type instead of by "how long has it been silent".
const TTS_RESULT_TTL_MS = 5 * 60 * 1000
const ttsLastResult = new Map()
function rememberTtsResult(key, value) {
  const now = Date.now()
  ttsLastResult.set(key, { ...value, at: now })
  if (ttsLastResult.size > 128) {
    for (const [k, v] of ttsLastResult) {
      if (now - v.at > TTS_RESULT_TTL_MS) ttsLastResult.delete(k)
    }
    while (ttsLastResult.size > 128) ttsLastResult.delete(ttsLastResult.keys().next().value)
  }
}
// The page asks with the text it sent; the pipeline reports what it cleaned. Store both.
function rememberTtsResultFor({ voice, rawText, cleanedSpeech }, value) {
  const voiceKey = String(voice || 'tribbie')
  const keys = new Set([String(rawText || '').trim(), String(cleanedSpeech || '').trim()])
  for (const k of keys) {
    if (k) rememberTtsResult(`${voiceKey}|${k}`, value)
  }
}

function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase()
  return !h || h === '127.0.0.1' || h === 'localhost' || h === '::1'
}

function resolveCorsOrigin(req) {
  const origin = String(req?.headers?.origin || '').trim()
  if (!origin) return ''
  if (origin === 'null') return 'null'
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin) || /^(app|file):\/\//i.test(origin)) {
    return origin
  }
  return ''
}

function corsHeaders(req) {
  const origin = resolveCorsOrigin(req)
  const headers = {
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, Accept, X-AIRI-Token',
    'vary': 'Origin',
  }
  if (origin) headers['access-control-allow-origin'] = origin
  return headers
}

function json(res, code, body, req = null) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    ...corsHeaders(req),
  })
  res.end(JSON.stringify(body))
}

async function readRawBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const chunks = []
  let total = 0
  for await (const c of req) {
    total += c.length
    if (total > maxBytes) {
      const err = new Error(`request body exceeds limit (${maxBytes} bytes)`)
      err.statusCode = 413
      throw err
    }
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const raw = (await readRawBody(req, maxBytes)).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

function isSafeFileUnder(rootDir, targetPath) {
  const root = resolve(rootDir)
  const target = resolve(targetPath)
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
  try {
    return existsSync(target) && statSync(target).isFile()
  } catch {
    return false
  }
}

export async function createHeadlessServer(envOverride) {
  const cfg = loadHeadlessConfig(envOverride)
  ensureDefaultFiles(cfg)
  const authToken = String(envOverride?.AIRI_AUTH_TOKEN ?? process.env.AIRI_AUTH_TOKEN ?? '').trim()
    || (!isLoopbackHost(cfg.host) ? randomBytes(24).toString('hex') : '')
  const startedAt = Date.now()
  const sseClients = new Set()

  function broadcast(sessionID, evt) {
    // Every SSE payload carries the session it belongs to, so a consumer (usage stats first)
    // can attribute an event without inferring it from timing. Additive only: the engine's
    // own fields keep their names and values.
    const outgoing = evt && evt.sessionID === undefined && sessionID
      ? { ...evt, sessionID: String(sessionID) }
      : evt
    const payload = `data: ${JSON.stringify(outgoing)}\n\n`
    for (const client of sseClients) {
      if (engine?.isSessionVisibleTo
        ? !engine.isSessionVisibleTo(client.sessionID, sessionID)
        : Boolean(client.sessionID && sessionID && client.sessionID !== sessionID))
        continue
      try {
        client.res.write(payload)
      }
      catch {}
    }
  }

  const nodeRegistry = new RemoteNodeRegistry(cfg)
  const live2dController = createLive2dController()
  const milltinaBridge = createMilltinaBridge()
  const xiaoaiController = createXiaoaiController(cfg)
  let engine = null
  let qqClient = null
  let conductor = null
  let xiaoaiVoiceLoop = null
  const mcpHandler = createBuiltinMcpHandler(cfg, {
    nodeRegistry,
    getEngineInfo: () => engine?.getInfo(),
    getQqStatus: () => qqClient?.getStatus(),
    getConductor: () => conductor,
    live2dController,
    xiaoaiController,
    getXiaoaiVoiceLoop: () => xiaoaiVoiceLoop,
    getBroadcast: () => broadcast,
    getMcpServers: () => engine?.lastMcpServers || {},
    onEngineReload: async () => {
      if (engine) {
        await engine.dispose()
        await engine.init()
      }
    },
  })
  // 阶段 0 影子并行：只有显式 AIRI_ENGINE=http 才启用 http 引擎（opencode 自带 server），
  // 其他任何情况都保持原来的 sdk 引擎，默认行为不变；http 起不来时由引擎内部 warn 并回落 sdk。
  const engineKind = String((envOverride || process.env).AIRI_ENGINE || '').trim().toLowerCase()
  engine = engineKind === 'http'
    ? await createHttpEngine(cfg, { mcpHandler, broadcast })
    : new HeadlessEngine(cfg, { mcpHandler, broadcast })
  conductor = createConductorManager(cfg, { engine, mcpHandler, broadcast })
  engine.setConductor?.(conductor)
  const diagnosticQueue = createDiagnosticQueue(join(cfg.dataDir, 'diagnostic-tasks.json'), { engine, mcpHandler, conductor })
  qqClient = createHeadlessQqClient(cfg, engine, envOverride || process.env)
  xiaoaiVoiceLoop = createXiaoaiVoiceLoop(cfg, {
    xiaoaiController,
    engine,
    onEvent: ev => broadcast('xiaoai', ev),
  })
  const gamesController = createHeadlessGamesController(envOverride || process.env, {
    listenPort: cfg.port,
    getFleetExtras: () => ({
      updatedAt: new Date().toISOString(),
      teamMessages: readTeamMessages(cfg, { limit: 25 }),
      pendingJobs: 0,
      memoryCount: loadMemories(cfg, '', 1).total,
      watchdog: { enabled: false, lastAt: '', summary: '内置一体化引擎运行中' },
    }),
    onGameBridgeReady: async (game) => {
      const compat = await detectLocalDesktopCompat().catch(() => null)
      const key = game === 'stardew' ? 'stardewMcp' : game === 'factorio' ? 'factorioMcp' : game === 'rimworld' ? 'rimworldMcp' : ''
      if (!compat || !key || !compat[key] || cfg?.detectedCompat?.[key]) return
      cfg.detectedCompat = { ...(cfg.detectedCompat || {}), ...compat }
      await engine.reloadWithConfig(cfg).catch(() => {})
    },
  })

  const voiceEnv = envOverride || process.env

  function resolveVoiceBase(envKey, compatKey, fallbackPort) {
    const explicit = String(voiceEnv[envKey] || '').trim().replace(/\/+$/, '')
    if (explicit) return explicit
    if (cfg.detectedCompat?.[compatKey]) return `http://127.0.0.1:${fallbackPort}`
    // voice-supervisor may come up after headless-server during cold startup; allow
    // probing local loopback defaults unless desktop autodetect is disabled (e.g. tests).
    if (voiceEnv.AIRI_NO_DESKTOP_AUTODETECT !== '1' && voiceEnv.NODE_ENV !== 'test') {
      return `http://127.0.0.1:${fallbackPort}`
    }
    return ''
  }

  // One relay for both entry points: POST /tts (JSON body, keeps the old blob path)
  // and GET /tts?text=... (renderer's `<audio src>` streaming path). A single
  // implementation keeps the sanitizer, speed clamp and upstream-cancel behaviour
  // from drifting apart between the two callers.
  async function serveTtsSpeech(req, res, {
    rawText = '',
    channel = 'studio',
    voice = 'tribbie',
    speed,
    model = 'tts-1',
    noStore = false,
  } = {}) {
    const ttsBase = resolveVoiceBase('AIRI_TTS_URL', 'tts', 8931)
    if (!ttsBase) return json(res, 503, { error: '本机语音合成服务 (TTS :8931) 未启动' }, req)
    // Both verbs share one contract: too-long input is rejected with 400, never silently cut.
    if (!rawText.trim())
      return json(res, 400, { ok: false, error: 'text 必填（GET /tts?text=... / POST {"text":...}）' }, req)
    if (rawText.length > MAX_TTS_TEXT_CHARS)
      return json(res, 400, { ok: false, error: `text 超长（上限 ${MAX_TTS_TEXT_CHARS} 字，实收 ${rawText.length} 字）` }, req)
    const speechChannel = channel === 'workspace' ? 'workspace' : 'studio'
    try {
      const pack = ensurePersonaPack(cfg)
      const cleanedSpeech = sanitizeSpeechText(rawText, {
        regexRules: pack.regexRules,
        channel: speechChannel,
        charName: pack.personaCard.name,
        preserveToneMarker: true,
        maxChars: MAX_TTS_TEXT_CHARS,
      })
      // Never fall back to the raw text: if the persona rules empty the line, the answer is
      // "nothing to say", not "say the un-cleaned original". A line with no letters/digits at
      // all (「。。。！！！」) is the same case — it used to reach the sidecar and come back as
      // an edge-tts `audio/mpeg`, which is the slow remote fallback for zero audio.
      if (!cleanedSpeech.trim() || !/[\p{L}\p{N}]/u.test(cleanedSpeech))
        return json(res, 400, { ok: false, error: '清洗后无可用文本（没有可朗读的字）' }, req)
      const reqSpeed = Number(speed)
      const clampedSpeed = Number.isFinite(reqSpeed) && reqSpeed > 0
        ? Math.max(0.65, Math.min(1.45, reqSpeed))
        : undefined
      // The local SAPI/edge TTS sidecar speaks the OpenAI audio-speech shape
      // (`/v1/audio/speech` + `{input, voice}`); the old `/tts` path never existed.
      // 只有本机 8931 桥支持 {"stream":true}（WAV 头 + 裸 PCM 分块）；
      // 外部 TTS 端点不能盲发这个字段。
      const localTts = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(ttsBase)
      const disconnected = new AbortController()
      res.once('close', () => disconnected.abort())
      const upstream = await fetch(`${ttsBase}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: String(model || 'tts-1'),
          input: cleanedSpeech,
          voice: String(voice || 'tribbie'),
          ...(clampedSpeed !== undefined ? { speed: clampedSpeed } : {}),
          ...(localTts ? { stream: true } : {}),
        }),
        // 长文本必须给足时间：2000 字整段合成实测要 437 s，1500 字 326 s，
        // 120 s 会让 1500/2000 字必然先超时（首字节 106/111 s 侥幸过线也不算稳）。
        // 上限按 sidecar 的最坏情况取：GSV_TOTAL_MS 180 s × 每 800 字一段 ⇒ 2000 字 3 段
        // 最多 540 s；600 s > 540 s 才保证「能力不被我们自己掐断」。取小了会在头已发出后
        // abort，客户端只拿到截断音频且没有状态码。
        signal: AbortSignal.any([disconnected.signal, AbortSignal.timeout(600_000)]),
      })
      if (upstream.ok && cfg.detectedCompat) cfg.detectedCompat.tts = true
      // 流式透传：首字节 = 模型吐第一块的时间（约 1.1–1.9 s），
      // 而不是整句合成完的时间（约 1.5–6 s，GPU 被占时更久）。
      if (localTts && upstream.ok && upstream.body) {
        const headers = {
          'content-type': upstream.headers.get('content-type') || 'audio/wav',
          ...corsHeaders(req),
        }
        // `<audio src>` must never reuse a cached wave: every GET is a fresh one-shot.
        if (noStore) headers['cache-control'] = 'no-store'
        // Let the page (and the probe) tell a real truncation from a short line.
        headers['x-tts-text-chars'] = String(cleanedSpeech.length)
        headers['access-control-expose-headers'] = 'x-tts-backend, x-tts-first-ms, x-tts-text-chars'
        // Surface the sidecar's own timing so the renderer probe can prove it streamed.
        for (const key of ['x-tts-backend', 'x-tts-first-ms']) {
          const v = upstream.headers.get(key)
          if (v) headers[key] = v
        }
        const upstreamLen = upstream.headers.get('content-length')
        if (upstreamLen) headers['content-length'] = upstreamLen
        // Before the first byte: the backend is already decided, so the page can ask while
        // it is still silent (see GET /tts/status) instead of guessing from elapsed time.
        // Keyed by both spellings: the page asks with what it sent (raw), the pipeline talks
        // about what it cleaned.
        rememberTtsResultFor({ voice, rawText, cleanedSpeech }, {
          backend: headers['x-tts-backend'] || '',
          contentType: headers['content-type'],
          streamed: true,
        })
        res.writeHead(upstream.status, headers)
        const stream = Readable.fromWeb(upstream.body)
        // 客户端提前挂断就取消上游，别让 GSV 继续烧 GPU。
        const cancelUpstream = () => {
          if (res.writableFinished) return
          try { stream.destroy() } catch {}
          try {
            const pending = upstream.body.cancel()
            if (pending && typeof pending.catch === 'function') pending.catch(() => {})
          }
          catch {}
        }
        res.on('close', cancelUpstream)
        stream.on('error', () => { try { res.destroy() } catch {} })
        return stream.pipe(res)
      }
      // 上游没有可读 body（edge 兜底 / 非 200 / 外部端点）时退回整块缓冲。
      const buf = Buffer.from(await upstream.arrayBuffer())
      const bufferedType = upstream.headers.get('content-type') || 'audio/wav'
      rememberTtsResultFor({ voice, rawText, cleanedSpeech }, {
        backend: bufferedType.includes('wav') ? 'buffered-wav' : 'remote-fallback',
        contentType: bufferedType,
        streamed: false,
      })
      res.writeHead(upstream.status, {
        'content-type': bufferedType,
        ...corsHeaders(req),
        ...(noStore ? { 'cache-control': 'no-store' } : {}),
        'x-tts-text-chars': String(cleanedSpeech.length),
      })
      return res.end(buf)
    }
    catch (err) {
      if (res.destroyed) return
      return json(res, 503, { error: `语音合成服务 (:8931) 暂不可用: ${err instanceof Error ? err.message : String(err)}` }, req)
    }
  }

  const httpServer = createServer({ maxHeaderSize: MAX_HEADER_BYTES }, async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders(req))
        return res.end()
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1')
      // Route matching uses the *raw* request target: `new URL()` normalises `%74` back to
      // `t`, so `/%74ts` would otherwise be a second way into a route that hits the GPU.
      const rawPathname = String(req.url || '/').split('?')[0]
      const pathname = decodeURIComponent(url.pathname)

      if (pathname === '/__runtime_patch.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
        return res.end(RUNTIME_PATCH_JS)
      }

      if (pathname === '/health') {
        const info = engine.getInfo()
        return json(res, 200, {
          ok: true,
          headless: true,
          version: 'headless-0.1.0',
          engineType: info.engineType,
          sdkError: info.sdkError,
          platform: process.platform,
          arch: process.arch,
          uptime: Date.now() - startedAt,
          sessionID: engine.currentSession,
          model: engine.activeModel,
          chain: cfg.models,
          live2dCore: getLive2dCoreInstallStatus(cfg),
          ws: cfg.workspaceDir,
          authRequired: Boolean(authToken),
        }, req)
      }

      const isModelsRoute = pathname.startsWith('/models/')
      const isStaticAssetRoute = pathname.startsWith('/runtime-assets/')
        || (isModelsRoute && isPublicModelPath(pathname))
        || pathname === '/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js'
        || Boolean(cfg.webDir && req.method === 'GET' && !isModelsRoute && !pathname.startsWith('/api/') && pathname !== '/events' && pathname !== '/persona/pack')
      if (authToken && !isStaticAssetRoute) {
        const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
        const headerToken = String(req.headers['x-airi-token'] || '').trim()
        const queryToken = pathname === '/events' ? String(url.searchParams.get('token') || '').trim() : ''
        const provided = bearer || headerToken || queryToken
        if (provided !== authToken) {
          return json(res, 401, { ok: false, error: 'unauthorized' }, req)
        }
      }

      if (pathname === '/mcp' && req.method === 'POST') {
        const rpc = await readJsonBody(req)
        const reply = await mcpHandler.handleRpc(rpc)
        if (reply === null) {
          res.writeHead(202, corsHeaders(req))
          return res.end()
        }
        return json(res, 200, reply, req)
      }

      if (pathname === '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          'connection': 'keep-alive',
          ...corsHeaders(req),
        })
        res.write(': connected\n\n')
        const client = { res, sessionID: url.searchParams.get('sessionID') || null }
        sseClients.add(client)
        const ping = setInterval(() => {
          try { res.write(': ping\n\n') } catch {}
        }, 15_000)
        req.on('close', () => {
          clearInterval(ping)
          sseClients.delete(client)
        })
        return
      }

      if (pathname === '/session' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const requested = body.sessionID ? String(body.sessionID) : null
        if (requested && !body.reset && !body.create && typeof engine.hasSession === 'function' && !(await engine.hasSession(requested))) {
          return json(res, 400, { ok: false, error: 'unknown session' })
        }
        return json(res, 200, await engine.ensureSession(body.title, requested, Boolean(body.reset), { channel: body.channel }))
      }
      if (pathname === '/sessions' && req.method === 'GET') {
        return json(res, 200, { currentSession: engine.currentSession, sessions: engine.readSessionsIndex() })
      }
      if (pathname === '/model' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, await engine.switchModel(body.model))
      }
      if (pathname === '/state' && req.method === 'GET') {
        return json(res, 200, await engine.getState(url.searchParams.get('sessionID'), url.searchParams.get('channel') || 'studio'))
      }
      if (pathname === '/chat' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const text = String(body.text || '')
        // Blank prompts and made-up session ids are rejected up front instead of creating
        // a session: otherwise a stray request could spawn an empty conversation and steal
        // the one the desktop UI was displaying. Omitting sessionID still creates one.
        if (!text.trim())
          return json(res, 400, { ok: false, error: 'empty text' })
        const requested = body.sessionID ? String(body.sessionID) : null
        if (requested && typeof engine.hasSession === 'function' && !(await engine.hasSession(requested)))
          return json(res, 400, { ok: false, error: 'unknown session' })
        return json(res, 200, await engine.chat(text, requested, { channel: body.channel }))
      }
      if (pathname === '/abort' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, await engine.abort(body.sessionID))
      }

      if (pathname === '/memories' && req.method === 'GET') {
        return json(res, 200, loadMemories(cfg, url.searchParams.get('q') || '', Number(url.searchParams.get('limit') || 40)))
      }
      if (pathname === '/memories' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, { ok: true, item: addMemoryItem(cfg, body.description, body.body, body.importance) })
      }
      if (pathname === '/memory/image' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, { ok: true, item: addImageMemory(cfg, body) })
      }

      if (pathname === '/qq/status' && req.method === 'GET') {
        return json(res, 200, { ok: true, ...qqClient.getStatus() })
      }
      if (pathname === '/qq/quiet') {
        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          const updated = saveQqConfig(cfg, { quietAll: Boolean(body.enabled) })
          return json(res, 200, {
            ok: true,
            enabled: updated.quietAll,
            detail: updated.quietAll ? '已开启全局免打扰：QQ 侧不再主动说话' : '已关闭全局免打扰',
          })
        }
        const qqCfg = readQqConfig(cfg)
        return json(res, 200, {
          ok: true,
          enabled: qqCfg.quietAll === true,
          detail: qqCfg.quietAll ? '全局免打扰中' : '正常说话',
        })
      }
      if (pathname === '/qq/image' && req.method === 'GET') {
        const rawUrl = url.searchParams.get('url') || ''
        const safeUrl = validateQqMediaUrl(rawUrl)
        const key = safeUrl ? qqMediaCacheKey(safeUrl) : null
        if (!safeUrl || !key)
          return json(res, 400, { error: 'invalid or disallowed image url' }, req)
        const cached = findCachedQqImage(key)
        if (cached) {
          try {
            const buf = readFileSync(cached.filePath)
            res.writeHead(200, {
              'content-type': QQ_IMAGE_EXT_MIME[cached.ext] || 'image/jpeg',
              'cache-control': 'public, max-age=86400',
              'x-qq-image-cache': 'hit',
              ...corsHeaders(req),
            })
            return res.end(buf)
          }
          catch {}
        }
        const fetched = await fetchAndCacheQqImage(safeUrl, key)
        if (!fetched)
          return json(res, 404, { error: 'image unavailable or expired' }, req)
        res.writeHead(200, {
          'content-type': QQ_IMAGE_EXT_MIME[fetched.ext] || 'image/jpeg',
          'cache-control': 'public, max-age=86400',
          'x-qq-image-cache': 'miss',
          ...corsHeaders(req),
        })
        return res.end(fetched.buf)
      }
      if (pathname === '/qq/sessions' && req.method === 'GET') {
        return json(res, 200, { ...listQqSessions(cfg), status: qqClient.getStatus() })
      }
      if (pathname === '/qq/messages' && req.method === 'GET') {
        const convo = url.searchParams.get('convo') || ''
        const includeWork = ['1', 'true', 'yes'].includes(String(url.searchParams.get('includeWork') || url.searchParams.get('include_work') || '').toLowerCase())
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 80)))
        const rawHost = String(req.headers.host || '')
        const safeHost = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(rawHost) ? rawHost : `127.0.0.1:${cfg.port}`
        const allWithWork = listQqMessages(cfg, convo, 250, true)
        const hiddenWork = allWithWork.filter(r => r.kind === 'work').length
        const pool = includeWork ? allWithWork : listQqMessages(cfg, convo, limit, false)
        const messages = pool.slice(-limit).map(r => (
          r.images?.length
            ? {
                ...r,
                images: r.images.map(u => (validateQqMediaUrl(u) ? `http://${safeHost}/qq/image?url=${encodeURIComponent(u)}` : u)),
              }
            : r
        ))
        return json(res, 200, { convo, messages, includeWork, hiddenWork })
      }
      if (pathname === '/qq/send' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const result = await sendQqMessage(cfg, body.convo, body.text)
        return json(res, result.ok ? 200 : 502, result)
      }
      if (pathname === '/onebot/event' && req.method === 'POST') {
        const ev = await readJsonBody(req)
        const out = await qqClient.handleEvent(ev, { allowReply: true })
        return json(res, 200, { ok: true, ...out })
      }

      if (pathname === '/schedule' && req.method === 'GET') {
        return json(res, 200, { ok: true, schedules: listSchedules(cfg) })
      }
      if (pathname === '/schedule' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, { ok: true, schedule: createSchedule(cfg, body) })
      }
      if (pathname === '/schedule' && req.method === 'DELETE') {
        const ok = deleteSchedule(cfg, url.searchParams.get('id') || '')
        return json(res, ok ? 200 : 404, { ok })
      }

      if (await gamesController.handleRequest(req, res, pathname, url)) {
        return
      }

      if (pathname === '/fleet/status') {
        return json(res, 200, {
          updatedAt: new Date().toISOString(),
          games: [],
          teamMessages: readTeamMessages(cfg, { limit: 25 }),
          pendingJobs: 0,
          memoryCount: loadMemories(cfg, '', 1).total,
          watchdog: { enabled: false, lastAt: '', summary: '内置一体化引擎运行中' },
        })
      }
      if (pathname === '/fleet/control' && req.method === 'POST') {
        return json(res, 200, { ok: false, message: '游戏执行器未在当前无头实例启用（可在「百宝箱」切换或安装游戏扩展）' })
      }
      if (pathname === '/watchdog' && req.method === 'POST') {
        return json(res, 200, { enabled: false, lastAt: new Date().toISOString(), summary: '无头一体化托管中' })
      }
      if (pathname === '/team/send' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const saved = await mcpHandler.callTool('comm_send', {
          from: 'airi',
          to: body.to || '',
          category: body.category || 'directive',
          message: String(body.message || ''),
        })
        if (saved?.ok === false) return json(res, 502, { ok: false, localSaved: true, busId: saved.id }, req)
        return json(res, 200, { ok: true, busId: saved?.id })
      }
      if (pathname === '/conductor/workers' && req.method === 'GET') {
        return json(res, 200, {
          ok: true,
          workers: conductor.listWorkers(url.searchParams.get('status') || ''),
        })
      }
      if (pathname === '/conductor/dispatch' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const worker = await conductor.dispatch(body)
          if (worker.status === 'failed') return json(res, 502, { ok: false, worker }, req)
          return json(res, 200, { ok: true, worker })
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/conductor/send' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const worker = await conductor.sendToWorker(body.workerId, body.message)
          return json(res, 200, { ok: true, worker })
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/conductor/abort' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const worker = await conductor.abortWorker(body.workerId, body.reason)
          return json(res, 200, { ok: true, worker })
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      // A1-HARDENING-01: Single-writer PersistentTaskStore endpoints with strict
      // fail-closed auth (separate 32-byte token from HMAC key), Host/Origin checks,
      // rate/capacity limits, and disabled external `/step` mutation endpoint.
      if (pathname === '/tasks' || pathname.startsWith('/tasks/')) {
        const A1_ALLOWED_KINDS = new Set(['recite', 'health_check', 'readonly_report'])
        const A1_MAX_TASKS = 100
        const A1_MAX_BODY_BYTES = 16 * 1024
        const A1_TOKEN_PATH = process.env.AIRI_TASKS_TOKEN_FILE || 'C:\\tmp\\airi-qq-brain\\a1-tasks.token'

        const hostHdr = String(req.headers.host || '').trim().toLowerCase()
        const hostOk = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(hostHdr)
        if (!hostOk) return json(res, 403, { ok: false, error: 'invalid_host' }, req)

        const originHdr = String(req.headers.origin || '').trim().toLowerCase()
        if (originHdr && !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(originHdr)) {
          return json(res, 403, { ok: false, error: 'cross_origin_denied' }, req)
        }

        let expectedToken = String(process.env.AIRI_TASKS_TOKEN || '').trim()
        if (!expectedToken) {
          try {
            if (existsSync(A1_TOKEN_PATH)) expectedToken = readFileSync(A1_TOKEN_PATH, 'utf8').trim()
          }
          catch { expectedToken = '' }
        }
        if (expectedToken.length < 32) {
          return json(res, 503, { ok: false, error: 'tasks_auth_not_configured' }, req)
        }
        const rawAuth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
          || String(req.headers['x-airi-tasks-token'] || '').trim()
        const aBuf = Buffer.from(rawAuth, 'utf8')
        const eBuf = Buffer.from(expectedToken, 'utf8')
        if (aBuf.length !== eBuf.length || !timingSafeEqual(aBuf, eBuf)) {
          return json(res, 401, { ok: false, error: 'tasks_unauthorized' }, req)
        }

        // Sliding 60s rate limit on mutating /tasks calls.
        if (req.method === 'POST') {
          const nowTs = Date.now()
          if (!globalThis.__airiTasksMutTimestamps) globalThis.__airiTasksMutTimestamps = []
          const tsList = globalThis.__airiTasksMutTimestamps
          while (tsList.length && nowTs - tsList[0] > 60_000) tsList.shift()
          if (tsList.length >= 30) return json(res, 429, { ok: false, error: 'tasks_rate_limited' }, req)
          const contentLen = Number(req.headers['content-length'] || 0)
          if (Number.isFinite(contentLen) && contentLen > A1_MAX_BODY_BYTES) {
            return json(res, 413, { ok: false, error: 'tasks_body_too_large' }, req)
          }
          tsList.push(nowTs)
        }

        // Explicitly disable external `/step` mutations: step state transitions stay internal to HeadlessServer.
        if (pathname.endsWith('/step')) {
          return json(res, 403, { ok: false, error: 'step_endpoint_disabled' }, req)
        }

        if (pathname.startsWith('/tasks/collab/')) {
          const key = pathname.slice('/tasks/collab/'.length)
          const body = req.method === 'POST' ? await readJsonBody(req) : null
          try {
            const { route } = await import('file:///E:/AI/DaFeiYuRuntime/A8/route.mjs')
            const [status, result] = route(req.method, key, body)
            return json(res, status, result, req)
          }
          catch {
            return json(res, 503, { ok: false, error: 'collab_unavailable' }, req)
          }
        }

        if (!engine?.taskStore) return json(res, 503, { ok: false, error: 'task_store_unavailable' }, req)

        if (pathname.startsWith('/tasks/diagnostics/jobs/')) {
          const key = pathname.slice('/tasks/diagnostics/jobs/'.length)
          const body = req.method === 'POST' ? await readJsonBody(req) : null
          try {
            const [status, value] = await diagnosticQueue.handle(req.method, key, body)
            return json(res, status, value, req)
          }
          catch {
            return json(res, 503, { ok: false, error: 'diagnostic_unavailable' }, req)
          }
        }
        if (req.method === 'GET' && ['/tasks/diagnostics/check', '/tasks/diagnostics/report'].includes(pathname)) {
          try {
            const summary = await inspectDesktop(pathname.split('/').at(-1), { engine, mcpHandler, conductor })
            return json(res, 200, summary, req)
          }
          catch {
            return json(res, 503, { ok: false, error: 'diagnostic_failed' }, req)
          }
        }
        if (pathname === '/tasks' && req.method === 'GET') {
          const state = url.searchParams.get('state') || undefined
          const rows = engine.taskStore.listTasks(state ? { state } : {}).slice(-50).map(t => ({
            id: t.id,
            goal: String(t.goal || '').slice(0, 120),
            state: t.state,
            recoveredFromCrash: Boolean(t.recoveredFromCrash),
            updatedAt: t.updatedAt,
            progress: engine.taskStore.getProgress(t.id),
          }))
          return json(res, 200, { ok: true, tasks: rows }, req)
        }
        if (pathname === '/tasks' && req.method === 'POST') {
          const allExisting = engine.taskStore.listTasks({})
          if (allExisting.length >= A1_MAX_TASKS) {
            return json(res, 429, { ok: false, error: 'tasks_capacity_reached' }, req)
          }
          const body = await readJsonBody(req)
          if (JSON.stringify(body || {}).length > A1_MAX_BODY_BYTES) {
            return json(res, 413, { ok: false, error: 'tasks_body_too_large' }, req)
          }
          const kind = String(body?.kind || '').trim()
          if (!A1_ALLOWED_KINDS.has(kind)) {
            return json(res, 403, { ok: false, error: `disallowed_task_kind:${kind || 'empty'}` }, req)
          }
          if (body?.id !== undefined && !/^[A-Za-z0-9_:-]{1,80}$/.test(String(body.id))) {
            return json(res, 400, { ok: false, error: 'invalid_task_id' }, req)
          }
          const rawSteps = Array.isArray(body?.steps) ? body.steps.slice(0, 20) : []
          const resCreate = engine.taskStore.createTask({
            id: body?.id ? String(body.id) : undefined,
            goal: String(body?.goal || kind).slice(0, 200),
            ownerId: body?.ownerId,
            convoHash: String(body?.convoHash || '').slice(0, 64),
            steps: rawSteps.map((s, idx) => ({
              id: String(s?.id || `s${idx}`).slice(0, 64),
              title: String(s?.title || s?.id || `step-${idx}`).slice(0, 120),
              idempotent: Boolean(s?.idempotent),
              maxAttempts: Number.isFinite(Number(s?.maxAttempts)) ? Math.min(3, Math.max(1, Number(s.maxAttempts))) : 2,
            })),
          })
          if (!resCreate.ok) return json(res, 409, resCreate, req)
          return json(res, 200, { ok: true, task: resCreate.task }, req)
        }
        if (req.method === 'GET') {
          const taskId = pathname.slice('/tasks/'.length).trim()
          if (!/^[A-Za-z0-9_:-]{1,80}$/.test(taskId)) return json(res, 400, { ok: false, error: 'invalid_task_id' }, req)
          const task = engine.taskStore.getTask(taskId)
          if (!task) return json(res, 404, { ok: false, error: 'task_not_found' }, req)
          return json(res, 200, { ok: true, task, progress: engine.taskStore.getProgress(taskId) }, req)
        }
        if (pathname.endsWith('/cancel') && req.method === 'POST') {
          const taskId = pathname.slice('/tasks/'.length, -'/cancel'.length).trim()
          if (!/^[A-Za-z0-9_:-]{1,80}$/.test(taskId)) return json(res, 400, { ok: false, error: 'invalid_task_id' }, req)
          const body = await readJsonBody(req).catch(() => ({}))
          const out = engine.taskStore.requestCancel(taskId, String(body?.reason || 'owner_cancel').slice(0, 80))
          return json(res, out?.ok === false ? 404 : 200, out, req)
        }
        return json(res, 405, { ok: false, error: 'method_not_allowed' }, req)
      }
      if (pathname === '/games/milestones') {
        return json(res, 200, { ok: true, milestones: {} })
      }
      if (pathname === '/daily-grind') {
        return json(res, 200, getDailyGrindSnapshot(cfg))
      }
      if (pathname === '/daily-grind/doctor' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const out = await handleDailyTool('bgi_doctor', { material: body?.material || '' }, { cfg })
          return json(res, out?.ok === false ? 500 : 200, out)
        }
        catch (err) {
          return json(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/daily-grind/mark' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const out = await handleDailyTool('daily_mark_report', body || {}, { cfg })
          return json(res, 200, out)
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/mcp-status') {
        return json(res, 200, {
          ok: true,
          toolsCount: mcpHandler.listAllTools().length,
          localCompat: cfg.detectedCompat || {},
        })
      }
      if (rawPathname === '/tts' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return serveTtsSpeech(req, res, {
          rawText: String(body.text ?? body.input ?? ''),
          channel: body.channel || 'studio',
          voice: String(body.voice || 'tribbie'),
          speed: body.speed ?? body.rate,
          model: String(body.model || 'tts-1'),
        })
      }
      // GET variant for `<audio src>`: the element can decode the wave header and the
      // first PCM frames while the model is still generating, instead of waiting for
      // the complete blob. 校验与清洗都在 serveTtsSpeech 里，与 POST 同一份口径。
      if (rawPathname === '/tts' && req.method === 'GET') {
        return serveTtsSpeech(req, res, {
          rawText: String(url.searchParams.get('text') ?? ''),
          channel: url.searchParams.get('channel') || 'studio',
          voice: url.searchParams.get('voice') || 'tribbie',
          speed: url.searchParams.get('speed') ?? undefined,
          model: url.searchParams.get('model') || 'tts-1',
          noStore: true,
        })
      }
      // Read-only peek at what the last synthesis for this line actually returned.
      // `<audio>` cannot read headers, so the renderer uses this while it is still silent
      // to tell `audio/wav` (keep waiting, a 2000-char line legitimately takes ~110 s to
      // its first byte) from `audio/mpeg` (sidecar fell back to the remote engine ⇒ go blob).
      if (rawPathname === '/tts/status' && req.method === 'GET') {
        const text = String(url.searchParams.get('text') ?? '').trim()
        const voice = url.searchParams.get('voice') || 'tribbie'
        if (!text) return json(res, 400, { ok: false, error: 'text 必填' }, req)
        const hit = ttsLastResult.get(`${voice}|${text}`)
        if (!hit) return json(res, 200, { ok: true, known: false }, req)
        return json(res, 200, {
          ok: true,
          known: Date.now() - hit.at <= TTS_RESULT_TTL_MS,
          backend: hit.backend,
          contentType: hit.contentType,
          streamed: hit.streamed,
        }, req)
      }
      if (pathname === '/stt' && req.method === 'POST') {
        const sttBase = resolveVoiceBase('AIRI_STT_URL', 'stt', 8932)
        if (!sttBase) return json(res, 503, { error: '本机语音识别服务 (STT :8932) 未启动' }, req)
        const rawBuf = await readRawBody(req, MAX_MEDIA_BODY_BYTES)
        if (!rawBuf.length) return json(res, 400, { ok: false, error: '未收到有效录音数据' })
        // The local faster-whisper sidecar expects `/v1/audio/transcriptions`;
        // a raw body posted to `/` returns 404.
        const filename = url.searchParams.get('filename') || 'mic.webm'
        const language = url.searchParams.get('language') || 'zh'
        const form = new FormData()
        form.append('file', new Blob([rawBuf], { type: req.headers['content-type'] || 'audio/webm' }), filename)
        form.append('model', url.searchParams.get('model') || 'whisper-1')
        form.append('language', language)
        try {
          const upstream = await fetch(`${sttBase}/v1/audio/transcriptions?filename=${encodeURIComponent(filename)}&language=${encodeURIComponent(language)}`, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(90_000),
          })
          if (upstream.ok && cfg.detectedCompat) cfg.detectedCompat.stt = true
          const data = await upstream.json().catch(() => ({}))
          return json(res, upstream.status, { ...data, ok: upstream.ok })
        }
        catch (err) {
          return json(res, 503, { ok: false, error: `语音识别服务 (:8932) 连接失败: ${err instanceof Error ? err.message : String(err)}` })
        }
      }
      if (pathname === '/persona/pack' && req.method === 'GET') {
        const pack = ensurePersonaPack(cfg)
        return json(res, 200, {
          ok: true,
          card: {
            id: pack.personaCard.id,
            name: pack.personaCard.name,
            personality: pack.personaCard.personality,
            examplesCount: pack.personaCard.examples?.length || 0,
            tags: pack.personaCard.tags || [],
          },
          worldCount: pack.worldEntries.length,
          worldEnabledCount: pack.worldEntries.filter(e => e.enabled).length,
          regexCount: pack.regexRules.length,
          regexEnabledCount: pack.regexRules.filter(r => r.enabled).length,
          worldEntries: pack.worldEntries.map(e => ({
            id: e.id,
            title: e.title,
            keys: e.keys,
            constant: e.constant,
            enabled: e.enabled,
            channels: e.channels || [],
            position: e.position,
            priority: e.priority,
            content: e.content,
          })),
          regexRules: pack.regexRules.map(r => ({
            id: r.id,
            name: r.name,
            placement: r.placement,
            enabled: r.enabled,
            channels: r.channels || [],
            scope: r.scope,
            pattern: r.pattern,
          })),
        })
      }
      if (pathname === '/persona/toggle' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          const pack = setPersonaEntryEnabled(cfg, body.kind, body.id, body.enabled)
          syncPersonaAgentsMd(cfg)
          return json(res, 200, {
            ok: true,
            worldEnabledCount: pack.worldEntries.filter(e => e.enabled).length,
            regexEnabledCount: pack.regexRules.filter(r => r.enabled).length,
          })
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/persona/import' && req.method === 'POST') {
        const ctype = String(req.headers['content-type'] || '').toLowerCase()
        let result
        if (ctype.includes('application/octet-stream') || ctype.includes('image/png')) {
          const rawBuf = await readRawBody(req, MAX_MEDIA_BODY_BYTES)
          result = importSillyTavernArtifact(cfg, {
            kind: url.searchParams.get('kind') || 'auto',
            rawBuffer: rawBuf,
          })
        }
        else {
          const body = await readJsonBody(req)
          if (typeof body.base64 === 'string') {
            result = importSillyTavernArtifact(cfg, {
              kind: body.kind || 'auto',
              rawBuffer: Buffer.from(body.base64, 'base64'),
            })
          }
          else {
            result = importSillyTavernArtifact(cfg, {
              kind: body.kind || 'auto',
              jsonBody: body.payload ?? body,
            })
          }
        }
        syncPersonaAgentsMd(cfg)
        return json(res, 200, result)
      }
      if (pathname === '/persona/compile' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const pack = ensurePersonaPack(cfg)
        const compiled = compilePromptPack(pack, body || {})
        return json(res, 200, { ok: true, ...compiled })
      }
      if (pathname === '/persona/transform-output' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const pack = ensurePersonaPack(cfg)
        const resOut = applyRegexPipeline(String(body.text || ''), pack.regexRules, {
          placement: body.placement || 'output',
          channel: body.channel || 'studio',
          userName: body.userName || '主人',
          charName: pack.personaCard.name,
        })
        return json(res, 200, { ok: true, ...resOut })
      }
      if (pathname === '/api/config' && req.method === 'GET') {
        const info = engine.getInfo()
        const qqCfg = readQqConfig(cfg)
        return json(res, 200, {
          ok: true,
          engineMode: cfg.engineMode,
          engineType: info.engineType,
          llmBaseUrl: cfg.llmBaseUrl,
          hasApiKey: Boolean(cfg.llmApiKey),
          models: cfg.models,
          activeModel: engine.activeModel,
          workerBaseUrl: cfg.workerBaseUrl || '',
          workerModel: cfg.workerModel || '',
          hasWorkerApiKey: Boolean(cfg.workerApiKey),
          maxContextTokens: cfg.maxContextTokens,
          workerContextTokens: cfg.workerContextTokens,
          sessionMaxTurns: cfg.sessionMaxTurns,
          sessionIdleRotateMinutes: cfg.sessionIdleRotateMinutes,
          sessionMaxTokens: cfg.sessionMaxTokens,
          sessionMinTurnsBeforeTokenRotate: cfg.sessionMinTurnsBeforeTokenRotate,
          vrcProxyUrl: cfg.vrcProxyUrl,
          remoteMcps: cfg.remoteMcps,
          localCompat: cfg.detectedCompat || {},
          live2dCore: getLive2dCoreInstallStatus(cfg),
          onebotHttpUrl: qqCfg.httpUrl,
          onebotWsUrl: qqCfg.wsUrl,
          hasOnebotToken: Boolean(qqCfg.token),
          qqSelfId: qqCfg.selfId,
          qqOwnerId: qqCfg.ownerId,
          qqQuietAll: qqCfg.quietAll,
          qqStatus: qqClient.getStatus(),
        })
      }
      if (pathname === '/api/config' && req.method === 'POST') {
        const patch = await readJsonBody(req)
        saveHeadlessConfig(cfg, patch)
        qqClient.reload()
        const info = await engine.reloadWithConfig(cfg)
        return json(res, 200, {
          ok: true,
          engine: info,
          llmBaseUrl: cfg.llmBaseUrl,
          hasApiKey: Boolean(cfg.llmApiKey),
          models: cfg.models,
          workerBaseUrl: cfg.workerBaseUrl || '',
          workerModel: cfg.workerModel || '',
          hasWorkerApiKey: Boolean(cfg.workerApiKey),
          maxContextTokens: cfg.maxContextTokens,
          workerContextTokens: cfg.workerContextTokens,
          sessionMaxTurns: cfg.sessionMaxTurns,
          sessionIdleRotateMinutes: cfg.sessionIdleRotateMinutes,
          sessionMaxTokens: cfg.sessionMaxTokens,
          sessionMinTurnsBeforeTokenRotate: cfg.sessionMinTurnsBeforeTokenRotate,
          qqStatus: qqClient.getStatus(),
        })
      }

      if (pathname === '/api/runtime/status') {
        return json(res, 200, {
          ok: true,
          engine: engine.getInfo(),
          live2dCore: getLive2dCoreInstallStatus(cfg),
          nodes: nodeRegistry.list(),
        })
      }
      if (pathname === '/api/runtime/install-live2d-core' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, await installLive2dCore(cfg, body))
      }
      if (pathname === '/api/runtime/install-engine' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const installed = installOpenCodeEngine(cfg, body.version)
        await engine.dispose()
        await engine.init()
        return json(res, 200, { ...installed, engine: engine.getInfo() })
      }

      if (pathname === '/api/nodes/register' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, { ok: true, node: nodeRegistry.register(body) })
      }
      if (pathname === '/api/nodes/list') {
        return json(res, 200, { ok: true, nodes: nodeRegistry.list() })
      }
      if (pathname === '/live2d' && req.method === 'GET') {
        return json(res, 200, { ok: true, ...live2dController.getState() })
      }
      if (pathname === '/live2d/catalog' && req.method === 'POST') {
        const body = await readJsonBody(req)
        return json(res, 200, { ok: true, ...live2dController.updateCatalog(body) })
      }
      if (pathname === '/live2d/perform' && req.method === 'POST') {
        const body = await readJsonBody(req)
        try {
          return json(res, 200, live2dController.perform(body, { broadcast }))
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/milltina/status' && req.method === 'GET') {
        const force = ['1', 'true'].includes(String(url.searchParams.get('force') || '').toLowerCase())
        return json(res, 200, { ok: true, ...(await milltinaBridge.getStatus(force)) })
      }
      if (pathname === '/milltina/intent' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const result = await milltinaBridge.sendIntent(body)
        return json(res, result.status || (result.ok ? 202 : 503), result)
      }
      if (pathname === '/milltina/speech' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const result = await milltinaBridge.sendSpeechEvent(body)
        return json(res, result.status || (result.ok ? 200 : 503), result)
      }
      if (pathname === '/xiaoai/status' && req.method === 'GET') {
        return json(res, 200, { ok: true, ...xiaoaiController.getStatus(), voiceLoop: xiaoaiVoiceLoop.getStatus() })
      }
      if (pathname === '/xiaoai/listen' && req.method === 'GET') {
        return json(res, 200, { ok: true, ...xiaoaiVoiceLoop.getStatus() })
      }
      if (pathname === '/xiaoai/listen' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          return json(res, 200, { ok: true, ...xiaoaiVoiceLoop.configure(body) })
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/xiaoai/listen/poll' && req.method === 'POST') {
        try {
          return json(res, 200, await xiaoaiVoiceLoop.pollOnce())
        }
        catch (err) {
          return json(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/xiaoai/listen/trigger' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          return json(res, 200, await xiaoaiVoiceLoop.triggerSyntheticTurn(body))
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/xiaoai/auth/qr' && req.method === 'POST') {
        try {
          return json(res, 200, await xiaoaiController.startQrLogin())
        }
        catch (err) {
          return json(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/xiaoai/auth/token' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          return json(res, 200, xiaoaiController.setManualToken(body))
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (pathname === '/xiaoai/speak' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          return json(res, 200, await xiaoaiController.speakCustom(body))
        }
        catch (err) {
          return json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }

      // Live2D Cubism Core self-bootstrapped writable override (served seamlessly if omitted from git repo)
      if (pathname === '/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js') {
        const runtimeCore = join(cfg.runtimeAssetsDir, 'live2d-core', 'live2dcubismcore.min.js')
        if (existsSync(runtimeCore)) {
          res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
          return res.end(readFileSync(runtimeCore))
        }
      }

      if (pathname.startsWith('/models/')) {
        // Vendored renderer assets (MediaPipe wasm bundle, face model, Live2D models).
        // MediaPipe loads the wasm loader through a cross-origin <script>, so the
        // route must answer with a wildcard CORS header instead of an origin echo.
        const rel = pathname.slice('/models/'.length)
        const root = resolve(cfg.modelRoot)
        const target = resolve(root, rel)
        const r = relative(root, target)
        if (!r || r.startsWith('..') || isAbsolute(r)) return json(res, 403, { error: 'forbidden' }, req)
        // The token check already ran above. Public MediaPipe files bypass it, and every other
        // file under the model root gets here only with a valid token or no configured token.
        const ext = extname(target).toLowerCase()
        if (!isSafeFileUnder(root, target)) return json(res, 404, { error: 'not found' }, req)
        res.writeHead(200, {
          'content-type': MIME_MAP[ext] || 'application/octet-stream',
          'cache-control': 'no-cache',
          'access-control-allow-origin': '*',
        })
        return res.end(readFileSync(target))
      }

      if (pathname.startsWith('/runtime-assets/')) {
        const rel = pathname.slice('/runtime-assets/'.length)
        const target = resolve(cfg.runtimeAssetsDir, rel)
        const root = resolve(cfg.runtimeAssetsDir)
        const r = relative(root, target)
        if (!r || r.startsWith('..') || isAbsolute(r)) return json(res, 403, { error: 'forbidden' }, req)
        if (isSafeFileUnder(root, target)) {
          const ext = extname(target).toLowerCase()
          res.writeHead(200, { 'content-type': MIME_MAP[ext] || 'application/octet-stream', 'cache-control': 'no-cache' })
          return res.end(readFileSync(target))
        }
      }

      if (cfg.webDir) {
        const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
        const root = resolve(cfg.webDir)
        let target = resolve(root, cleanRel)
        const r = relative(root, target)
        if (!r || r.startsWith('..') || isAbsolute(r)) return json(res, 403, { error: 'forbidden' }, req)
        if (!isSafeFileUnder(root, target) && !extname(cleanRel)) {
          target = join(root, 'index.html')
        }
        if (isSafeFileUnder(root, target)) {
          let buf = readFileSync(target)
          if (target.endsWith('.html')) {
            const injected = buf.toString('utf8').replace('<head>', '<head>\n  <script src="/__runtime_patch.js"></script>')
            buf = Buffer.from(injected, 'utf8')
          }
          const ext = extname(target).toLowerCase()
          res.writeHead(200, { 'content-type': MIME_MAP[ext] || 'application/octet-stream', 'cache-control': 'no-cache' })
          return res.end(buf)
        }
      }

      return json(res, 404, { error: 'not found' }, req)
    }
    catch (err) {
      const code = Number(err?.statusCode) || 500
      return json(res, code, { error: err instanceof Error ? err.message : String(err) }, req)
    }
  })

  let stopScheduler = null

  let stopA7
  async function start() {
    cfg.detectedCompat = await detectLocalDesktopCompat(envOverride || process.env)
    await new Promise((resolveListen, rejectListen) => {
      httpServer.once('error', rejectListen)
      httpServer.listen(cfg.port, cfg.host, () => resolveListen())
    })
    const addr = httpServer.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : cfg.port
    xiaoaiController.setTtsBaseUrl(`http://127.0.0.1:${actualPort}`)
    engine.setListenPort(actualPort)
    xiaoaiVoiceLoop.start()
    await engine.init()
    try { diagnosticQueue.start() }
    catch { console.warn('[diagnostics] Queue unavailable. Check the saved task file.') }
    stopScheduler = startHeadlessScheduler(cfg, { onBroadcast: broadcast })
    if (actualPort === 18810 && process.platform === 'win32') {
      try { stopA7 = (await import('file:///E:/AI/DaFeiYuRuntime/A8/watch.mjs')).watch() }
      catch { console.warn('A7 monitor unavailable') }
    }
    qqClient.start()
    return { port: actualPort, host: cfg.host, cfg, engineInfo: engine.getInfo() }
  }

  async function stop() {
    stopA7?.()
    xiaoaiVoiceLoop.stop()
    qqClient.stop()
    await diagnosticQueue.drain()
    conductor.dispose()
    gamesController.dispose?.()
    await xiaoaiController.dispose?.()
    if (stopScheduler) stopScheduler()
    for (const c of sseClients) {
      try { c.res.end() } catch {}
    }
    sseClients.clear()
    await engine.dispose()
    await new Promise(r => httpServer.close(() => r()))
  }

  return { start, stop, cfg, engine, mcpHandler, conductor }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const srv = await createHeadlessServer()
  const started = await srv.start()
  console.info(`[airi-headless] ready on http://${started.host}:${started.port} | engine=${started.engineInfo.engineType} | dataDir=${started.cfg.dataDir}`)
  const shutdown = async () => {
    await srv.stop()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}
