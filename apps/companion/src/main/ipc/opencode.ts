import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, statSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, join } from 'node:path'
import { app, desktopCapturer } from 'electron'
import {
  getActiveBrainUrl,
  getBrainRuntimePrefs,
  saveBrainRuntimePrefs,
  setIntegratedBrainUrl,
} from './brain'
import { airiProfileDir } from './storage'
import { reloadQqBridge } from '../qq'
import { errorMessage, type IpcApi, type InvokeHandlerOptions } from './types'

/**
 * OpenCode live-stage channels. The old AIRI shell proxied the brain's HTTP/SSE
 * API through Electron main; the companion host keeps that contract so the
 * renderer's settings panel, window picker and "game launch" buttons keep
 * working without the retired stage-tamagotchi shell.
 */

interface OpenCodeChunk {
  streamId: string
  kind: 'status' | 'reasoning' | 'text' | 'done' | 'error'
  text?: string
}

type ChunkKind = OpenCodeChunk['kind']

const CHUNK_TAG = 'eventa:event:electron:opencode:chunk'

interface BrainHealth {
  ok: boolean
  version?: string
  model?: string
  sessionID?: string
  ws?: string
}

async function checkBrainHealth(targetUrl = getActiveBrainUrl()): Promise<BrainHealth> {
  try {
    const res = await fetch(`${targetUrl}/health`, { signal: AbortSignal.timeout(1200) })
    if (!res.ok) return { ok: false }
    const data = await res.json() as any
    return {
      ok: data?.ok === true,
      version: typeof data?.version === 'string' ? data.version : undefined,
      model: typeof data?.model === 'string' ? data.model : undefined,
      sessionID: typeof data?.sessionID === 'string' ? data.sessionID : undefined,
      ws: typeof data?.ws === 'string' ? data.ws : undefined,
    }
  }
  catch {
    return { ok: false }
  }
}

function statusPayload(health: BrainHealth, fallbackModel?: string) {
  return {
    ready: health.ok,
    workspace: health.ws || 'C:/tmp/oc-brain/ws',
    providerId: 'deepseek',
    modelId: health.model || fallbackModel || 'deepseek-v4-flash',
    sessionId: health.sessionID || undefined,
  }
}

interface LaunchSpec {
  cmd: string
  args: string[]
  cwd: string
}

const LAUNCH_MAP: Record<string, LaunchSpec> = {
  stardew: {
    cmd: 'E:\\steam\\steamapps\\common\\Stardew Valley\\StardewModdingAPI.exe',
    args: [],
    cwd: 'E:\\steam\\steamapps\\common\\Stardew Valley',
  },
  factorio: {
    cmd: 'E:\\steam\\steamapps\\common\\Factorio\\bin\\x64\\factorio.exe',
    args: ['--mp-connect', '127.0.0.1:34197'],
    cwd: 'E:\\steam\\steamapps\\common\\Factorio\\bin\\x64',
  },
  rimworld: {
    cmd: 'E:\\steam\\steamapps\\common\\RimWorld\\RimWorldWin64.exe',
    args: [],
    cwd: 'E:\\steam\\steamapps\\common\\RimWorld',
  },
}

function detectGameHint(title: string): string | undefined {
  const lower = title.toLowerCase()
  if (lower.includes('stardew')) return 'stardew'
  if (lower.includes('factorio')) return 'factorio'
  if (lower.includes('rimworld')) return 'rimworld'
  if (lower.includes('minecraft')) return 'minecraft'
  return undefined
}

let brainChild: ChildProcess | null = null
let brainStarting: Promise<void> | null = null
let brainWatchdog: ReturnType<typeof setInterval> | null = null
let brainRestartTimer: ReturnType<typeof setTimeout> | null = null
let brainHealthMisses = 0
let brainDisposing = false
let brainLastSpawnAt = 0
let brainRestartFailures = 0
let brainDegraded = false
let brainDegradedAt = 0

// Mirrors supervise-airi.mjs:53 APP_RESTART_LIMIT. Respawning a brain that keeps
// dying every 2s cannot heal it, and each respawn drops every in-memory `ses_…`
// (engine.mjs constructor), which the UI then silently rebinds — that is exactly
// how "she forgot what we just said" happens.
const BRAIN_RESTART_LIMIT = 3
const BRAIN_RESTART_BASE_MS = 2000
const BRAIN_RESTART_MAX_MS = 30_000
const BRAIN_STABLE_MS = 60_000
const BRAIN_DEGRADED_COOLDOWN_MS = 5 * 60_000

function resolveBrainSdkEntry(): string | undefined {
  const configured = process.env.OC_SDK_ENTRY?.trim()
  if (configured && existsSync(configured)) return configured
  const candidates: string[] = []
  const root = 'C:\\tmp\\oc-engine'
  try {
    for (const name of readdirSync(root)) {
      const cand = join(root, name, 'node_modules', '@opencode', 'sdk', 'dist', 'index.js')
      if (existsSync(cand)) candidates.push(cand)
    }
  }
  catch {}
  const known = join(root, '2.3.2', 'node_modules', '@opencode', 'sdk', 'dist', 'index.js')
  if (existsSync(known) && !candidates.includes(known)) candidates.push(known)
  return candidates.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
}

function resolveHeadlessServerEntry(): string | null {
  const candidates = [
    process.env.AIRI_HEADLESS_ENTRY?.trim(),
    process.resourcesPath ? join(process.resourcesPath, 'headless-server', 'src', 'server.mjs') : '',
    join(__dirname, '../../../headless-server/src/server.mjs'),
    join(app.getAppPath(), '../headless-server/src/server.mjs'),
    'E:\\airi\\apps\\headless-server\\src\\server.mjs',
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function findAvailablePort(preferredPort: number): Promise<number> {
  return new Promise((resolvePort) => {
    const tryListen = (port: number) => {
      const srv = createNetServer()
      srv.unref()
      srv.once('error', () => {
        if (port !== 0) tryListen(0)
        else resolvePort(18810)
      })
      srv.listen(port, '127.0.0.1', () => {
        const addr = srv.address()
        const resolved = typeof addr === 'object' && addr ? addr.port : preferredPort
        srv.close(() => resolvePort(resolved))
      })
    }
    tryListen(preferredPort)
  })
}

function resolveBrainScript(): string | null {
  const candidates = [
    process.env.OC_BRAIN_SCRIPT?.trim(),
    join(__dirname, '../../../stage-tamagotchi/resources/oc-brain/oc-brain.mjs'),
    join(app.getAppPath(), '../stage-tamagotchi/resources/oc-brain/oc-brain.mjs'),
    'E:\\airi\\apps\\stage-tamagotchi\\resources\\oc-brain\\oc-brain.mjs',
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function stopBrainChildProcess(): void {
  const child = brainChild
  brainChild = null
  if (!child || child.killed || child.pid === undefined) return
  try {
    child.kill()
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
    }
  }
  catch {}
}

export async function ensureCompanionBrainRunning(): Promise<void> {
  if (brainDisposing) return
  if (brainStarting) return brainStarting
  brainStarting = (async () => {
    const prefs = getBrainRuntimePrefs()
    if (prefs.mode === 'remote') return

    const useIntegrated = prefs.mode === 'integrated' && Boolean(resolveHeadlessServerEntry())
    const activeUrl = getActiveBrainUrl()
    const h = await checkBrainHealth(activeUrl)
    if (h.ok) {
      brainHealthMisses = 0
      brainRestartFailures = 0
      brainDegraded = false
      return
    }

    const nodeBin = process.execPath.toLowerCase().endsWith('electron.exe')
      ? (existsSync('C:\\Program Files\\nodejs\\node.exe') ? 'C:\\Program Files\\nodejs\\node.exe' : 'node')
      : process.execPath
    const userData = process.env.AIRI_STAGE_USER_DATA?.trim() || airiProfileDir()
    const logDir = join(userData, 'logs')
    mkdirSync(logDir, { recursive: true })
    const logPath = join(logDir, useIntegrated ? 'headless-server.log' : 'oc-brain.log')
    try {
      if (existsSync(logPath) && statSync(logPath).size > 5 * 1024 * 1024) {
        try { renameSync(logPath, `${logPath}.1`) }
        catch { appendFileSync(logPath, `\n--- companion brain restart ${new Date().toISOString()} ---\n`) }
      }
    }
    catch {}
    const logFd = openSync(logPath, 'a')
    const sdkEntry = resolveBrainSdkEntry()
    brainLastSpawnAt = Date.now()

    let scriptPath: string | null = null
    let spawnEnv: NodeJS.ProcessEnv = { ...process.env }
    let spawnUrl = activeUrl

    if (useIntegrated) {
      scriptPath = resolveHeadlessServerEntry()
      const port = await findAvailablePort(Number(process.env.AIRI_INTEGRATED_PORT || 18810))
      spawnUrl = `http://127.0.0.1:${port}`
      setIntegratedBrainUrl(spawnUrl)
      spawnEnv = {
        ...process.env,
        AIRI_HOST: '127.0.0.1',
        AIRI_PORT: String(port),
        AIRI_DATA_DIR: join(userData, 'headless-data'),
        // Companion hosts the native OneBot11 desktop QQ service (`qq-onebot.ts`);
        // prevent headless-server from opening a duplicate WS connection.
        AIRI_DISABLE_HEADLESS_ONEBOT_WS: '1',
        ...(sdkEntry ? { OC_SDK_ENTRY: sdkEntry } : {}),
      }
    }
    else {
      scriptPath = resolveBrainScript()
      if (!scriptPath) {
        try { closeSync(logFd) } catch {}
        return
      }
      spawnEnv = {
        ...process.env,
        OC_BRAIN_PORT: String(new URL(activeUrl).port || 18800),
        AIRI_USER_DATA: userData,
        ...(sdkEntry ? { OC_SDK_ENTRY: sdkEntry } : {}),
      }
    }

    const child = spawn(nodeBin, [scriptPath!], {
      cwd: dirname(scriptPath!),
      env: {
        ...spawnEnv,
        ...(nodeBin === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    })
    try { closeSync(logFd) } catch {}
    brainChild = child
    child.on('exit', (code, signal) => {
      if (brainChild === child) brainChild = null
      if (brainDisposing || brainRestartTimer) return
      if (Date.now() - brainLastSpawnAt >= BRAIN_STABLE_MS) brainRestartFailures = 0
      brainRestartFailures += 1
      if (brainRestartFailures >= BRAIN_RESTART_LIMIT) {
        brainDegraded = true
        brainDegradedAt = Date.now()
        console.error(`[companion] brain exited ${brainRestartFailures}x consecutively (code=${String(code)} signal=${String(signal)}); cooling down before retry — DEGRADED. See ${logPath}`)
        return
      }
      const backoff = Math.min(BRAIN_RESTART_MAX_MS, BRAIN_RESTART_BASE_MS * 2 ** (brainRestartFailures - 1))
      const delay = Math.max(backoff, 10_000 - (Date.now() - brainLastSpawnAt))
      console.warn(`[companion] brain exited (code=${String(code)} signal=${String(signal)}); restart ${brainRestartFailures}/${BRAIN_RESTART_LIMIT} in ${delay}ms`)
      brainRestartTimer = setTimeout(() => {
        brainRestartTimer = null
        if (!brainDisposing) void ensureCompanionBrainRunning()
      }, delay)
    })
    console.warn(`[companion] spawned ${useIntegrated ? 'integrated headless-server' : 'oc-brain'} PID=${child.pid} -> ${spawnUrl}`)

    // Wait briefly so mainWindow opens with a ready integrated server
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && brainChild === child) {
      const ready = await checkBrainHealth(spawnUrl)
      if (ready.ok) break
      await new Promise(r => setTimeout(r, 150))
    }
  })().finally(() => {
    brainStarting = null
  })
  return brainStarting
}

export function startCompanionBrainWatchdog(): void {
  brainDisposing = false
  void ensureCompanionBrainRunning()
  if (brainWatchdog) return
  brainWatchdog = setInterval(async () => {
    if (brainDisposing || brainStarting) return
    if (brainDegraded) {
      if (Date.now() - brainDegradedAt < BRAIN_DEGRADED_COOLDOWN_MS) return
      brainDegraded = false
      brainRestartFailures = 0
      console.warn('[companion] attempting recovery from degraded brain state')
    }
    const h = await checkBrainHealth()
    if (h.ok) {
      brainHealthMisses = 0
      return
    }
    brainHealthMisses += 1
    if (brainHealthMisses < 2 || Date.now() - brainLastSpawnAt < 10_000) return
    brainHealthMisses = 0
    stopBrainChildProcess()
    await ensureCompanionBrainRunning()
  }, 20_000)
}

export function disposeCompanionBrain(): void {
  brainDisposing = true
  if (brainWatchdog) {
    clearInterval(brainWatchdog)
    brainWatchdog = null
  }
  if (brainRestartTimer) {
    clearTimeout(brainRestartTimer)
    brainRestartTimer = null
  }
  stopBrainChildProcess()
}

export function registerOpenCode(api: IpcApi) {
  startCompanionBrainWatchdog()
  api.on('eventa:invoke:electron:opencode:status', async () => {
    await ensureCompanionBrainRunning()
    return statusPayload(await checkBrainHealth())
  })

  api.on('eventa:invoke:electron:opencode:configure', async (payload: any) => {
    const modelId = typeof payload?.modelId === 'string' ? payload.modelId : ''
    if (modelId) {
      try {
        await fetch(`${getActiveBrainUrl()}/model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelId }),
          signal: AbortSignal.timeout(4000),
        })
      }
      catch { /* brain may be restarting; status still reports reality */ }
    }
    return statusPayload(await checkBrainHealth(), modelId)
  })

  api.on('eventa:invoke:electron:opencode:prompt', async (payload: any, options?: InvokeHandlerOptions) => {
    const text = String(payload?.text ?? '').trim()
    const streamId = String(payload?.streamId ?? `oc-${Date.now().toString(36)}`)
    const target = options?.raw
    const emitChunk = (kind: ChunkKind, chunkText?: string) => {
      api.emit(CHUNK_TAG, { streamId, kind, text: chunkText } satisfies OpenCodeChunk, target ? { raw: target } : undefined)
    }

    emitChunk('status', '正在提交给 OpenCode…')
    const res = await fetch(`${getActiveBrainUrl()}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    const accepted = await res.json().catch(() => ({})) as any
    if (!res.ok || accepted?.error) {
      const message = String(accepted?.error ?? `brain /chat -> HTTP ${res.status}`)
      emitChunk('error', message)
      throw new Error(message)
    }

    const sessionID = typeof accepted?.sessionID === 'string' ? accepted.sessionID : ''
    let answer = ''
    const eventsRes = await fetch(`${getActiveBrainUrl()}/events?sessionID=${encodeURIComponent(sessionID)}`)
    if (!eventsRes.ok || !eventsRes.body) {
      emitChunk('error', `brain /events -> HTTP ${eventsRes.status}`)
      throw new Error(`brain /events -> HTTP ${eventsRes.status}`)
    }

    const reader = eventsRes.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finished = false
    while (!finished) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() ?? ''
      for (const block of blocks) {
        const dataLine = block.split('\n').find(line => line.startsWith('data:'))
        if (!dataLine) continue
        const raw = dataLine.slice(5).trim()
        if (!raw) continue
        let event: any
        try {
          event = JSON.parse(raw)
        }
        catch {
          continue
        }
        if (event?.type === 'text') {
          answer += String(event.text ?? '')
          emitChunk('text', event.text)
        }
        else if (event?.type === 'reasoning') {
          emitChunk('reasoning', String(event.text ?? ''))
        }
        else if (event?.type === 'error') {
          emitChunk('error', String(event.message ?? 'OpenCode 报错'))
        }
        else if (event?.type === 'done') {
          emitChunk('done', answer)
          finished = true
          break
        }
      }
    }
    if (!finished) emitChunk('done', answer)
    return { streamId, sessionId: sessionID, answer }
  })

  api.on('eventa:invoke:electron:opencode:abort', async () => {
    try {
      await fetch(`${getActiveBrainUrl()}/abort`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(4000),
      })
    }
    catch { /* best effort */ }
    return { ok: true }
  })

  api.on('eventa:invoke:electron:opencode:list-windows', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: false,
      })
      const windows = sources
        .filter(source => source.name && !source.thumbnail.isEmpty())
        .map(source => ({
          id: source.id,
          name: source.name,
          thumbnailDataUrl: source.thumbnail.toDataURL(),
          gameHint: detectGameHint(source.name),
        }))
      windows.sort((a, b) => Number(b.gameHint !== undefined) - Number(a.gameHint !== undefined))
      return windows.slice(0, 24)
    }
    catch {
      return []
    }
  })

  api.on('eventa:invoke:electron:opencode:game-launch', async (payload: any) => {
    const gameId = String(payload?.gameId ?? '')
    const spec = LAUNCH_MAP[gameId]
    if (!spec) return { ok: false, message: `未知游戏：${gameId || '(空)'}` }
    if (!existsSync(spec.cmd)) return { ok: false, message: `未找到游戏可执行文件：${spec.cmd}` }
    try {
      // detached must be false: SMAPI exits within ~90ms under DETACHED_PROCESS.
      const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, detached: false, stdio: 'ignore', windowsHide: false })
      child.unref()
      return { ok: true, message: '已启动游戏' }
    }
    catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  })

  api.on('eventa:invoke:electron:opencode:capture-screen', async (payload: any) => {
    try {
      const windowId = typeof payload?.windowId === 'string' ? payload.windowId : ''
      const sources = await desktopCapturer.getSources({
        types: windowId ? ['window', 'screen'] : ['screen'],
        thumbnailSize: { width: 1280, height: 720 },
        fetchWindowIcons: false,
      })
      const target = (windowId ? sources.find(source => source.id === windowId) : undefined)
        ?? sources.find(source => !source.thumbnail.isEmpty())
      if (!target) return { ok: false }
      return { ok: true, dataUrl: target.thumbnail.toDataURL(), activeTitle: target.name }
    }
    catch {
      return { ok: false }
    }
  })

  api.on('eventa:invoke:electron:brain:get-runtime', async () => {
    const prefs = getBrainRuntimePrefs()
    const activeUrl = getActiveBrainUrl()
    let serverConfig: Record<string, any> | null = null
    let health: any = { ok: false }
    try {
      health = await checkBrainHealth(activeUrl)
      const res = await fetch(`${activeUrl}/api/config`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) serverConfig = await res.json()
    }
    catch {}
    return {
      mode: prefs.mode,
      remoteUrl: prefs.remoteUrl,
      activeUrl,
      ready: Boolean(health.ok),
      engineType: serverConfig?.engineType || (prefs.mode === 'external' ? 'external-oc-brain' : 'lite'),
      engineMode: serverConfig?.engineMode || 'auto',
      llmBaseUrl: serverConfig?.llmBaseUrl || '',
      hasApiKey: Boolean(serverConfig?.hasApiKey),
      models: Array.isArray(serverConfig?.models) ? serverConfig.models : [],
      activeModel: serverConfig?.activeModel || health.model || '',
      live2dCoreInstalled: Boolean(serverConfig?.live2dCore?.installed),
      localCompat: serverConfig?.localCompat || {},
      onebotHttpUrl: serverConfig?.onebotHttpUrl || '',
      onebotWsUrl: serverConfig?.onebotWsUrl || '',
      hasOnebotToken: Boolean(serverConfig?.hasOnebotToken),
      qqSelfId: Number(serverConfig?.qqSelfId || 0),
      qqOwnerId: Number(serverConfig?.qqOwnerId || 0),
      qqQuietAll: serverConfig?.qqQuietAll === true,
    }
  })

  api.on('eventa:invoke:electron:brain:save-runtime', async (payload: any) => {
    const prevMode = getBrainRuntimePrefs().mode
    const nextPrefs = saveBrainRuntimePrefs({
      mode: payload?.mode,
      remoteUrl: payload?.remoteUrl,
    })
    if (prevMode !== nextPrefs.mode || nextPrefs.mode === 'remote') {
      stopBrainChildProcess()
      await ensureCompanionBrainRunning()
    }
    const activeUrl = getActiveBrainUrl()
    let saveError = ''
    if (
      payload?.llmBaseUrl !== undefined
      || payload?.llmApiKey !== undefined
      || payload?.modelChain !== undefined
      || payload?.engineMode !== undefined
      || payload?.onebotHttpUrl !== undefined
      || payload?.onebotWsUrl !== undefined
      || payload?.onebotToken !== undefined
      || payload?.qqOwnerId !== undefined
      || payload?.qqSelfId !== undefined
    ) {
      try {
        const res = await fetch(`${activeUrl}/api/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llmBaseUrl: payload.llmBaseUrl,
            llmApiKey: payload.llmApiKey,
            modelChain: payload.modelChain,
            engineMode: payload.engineMode,
            onebotHttpUrl: payload.onebotHttpUrl,
            onebotWsUrl: payload.onebotWsUrl,
            onebotToken: payload.onebotToken,
            qqOwnerId: payload.qqOwnerId,
            qqSelfId: payload.qqSelfId,
          }),
          signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) saveError = `HTTP ${res.status}`
        else if (
          payload?.onebotHttpUrl !== undefined
          || payload?.onebotWsUrl !== undefined
          || payload?.onebotToken !== undefined
          || payload?.qqOwnerId !== undefined
          || payload?.qqSelfId !== undefined
        ) {
          reloadQqBridge()
        }
      }
      catch (err) {
        saveError = errorMessage(err)
      }
    }
    const health = await checkBrainHealth(activeUrl)
    let serverConfig: Record<string, any> | null = null
    try {
      const cfgRes = await fetch(`${activeUrl}/api/config`, { signal: AbortSignal.timeout(2000) })
      if (cfgRes.ok) serverConfig = await cfgRes.json()
    }
    catch {}
    return {
      ok: !saveError,
      error: saveError || undefined,
      mode: nextPrefs.mode,
      remoteUrl: nextPrefs.remoteUrl,
      activeUrl,
      ready: Boolean(health.ok),
      engineType: serverConfig?.engineType || 'lite',
      engineMode: serverConfig?.engineMode || 'auto',
      llmBaseUrl: serverConfig?.llmBaseUrl || '',
      hasApiKey: Boolean(serverConfig?.hasApiKey),
      models: Array.isArray(serverConfig?.models) ? serverConfig.models : [],
      activeModel: serverConfig?.activeModel || health.model || '',
      live2dCoreInstalled: Boolean(serverConfig?.live2dCore?.installed),
      onebotHttpUrl: serverConfig?.onebotHttpUrl || '',
      onebotWsUrl: serverConfig?.onebotWsUrl || '',
      hasOnebotToken: Boolean(serverConfig?.hasOnebotToken),
      qqSelfId: Number(serverConfig?.qqSelfId || 0),
      qqOwnerId: Number(serverConfig?.qqOwnerId || 0),
      qqQuietAll: serverConfig?.qqQuietAll === true,
    }
  })

  api.on('eventa:invoke:electron:brain:install-live2d-core', async (payload: any) => {
    const activeUrl = getActiveBrainUrl()
    const res = await fetch(`${activeUrl}/api/runtime/install-live2d-core`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(60_000),
    })
    return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }))
  })
}
