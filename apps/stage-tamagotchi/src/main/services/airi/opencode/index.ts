import type { ChildProcess } from 'node:child_process'

import type { createContext } from '@moeru/eventa/adapters/electron/main'

import process from 'node:process'

import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { app, desktopCapturer } from 'electron'

import {
  electronOpenCodeAbort,
  electronOpenCodeCaptureScreen,
  electronOpenCodeChunk,
  electronOpenCodeConfigure,
  electronOpenCodeGameLaunch,
  electronOpenCodeListWindows,
  electronOpenCodePrompt,
  electronOpenCodeQqQuiet,
  electronOpenCodeStatus,
} from '../../../../shared/eventa'
import { readQuietState, writeQuietState } from '../qq-quiet'

const OC_BRAIN_PORT = Number(process.env.OC_BRAIN_PORT || 18800)
const OC_BRAIN_URL = `http://127.0.0.1:${OC_BRAIN_PORT}`

let ownedChild: ChildProcess | null = null
let startingPromise: Promise<void> | null = null
let watchdogTimer: ReturnType<typeof setInterval> | null = null
let restartTimer: ReturnType<typeof setTimeout> | null = null
let consecutiveHealthFailures = 0
let disposing = false
const WATCHDOG_INTERVAL_MS = 20_000
const RESTART_COOLDOWN_MS = 10_000
let lastSpawnAt = 0

function resolveBrainSdkEntry(): string | undefined {
  const configured = process.env.OC_SDK_ENTRY
  if (configured && existsSync(configured))
    return configured
  const candidates: string[] = []
  const root = 'C:\\tmp\\oc-engine'
  try {
    for (const name of readdirSync(root)) {
      const candidate = join(root, name, 'node_modules', '@opencode', 'sdk', 'dist', 'index.js')
      if (existsSync(candidate))
        candidates.push(candidate)
    }
  }
  catch {}
  const known = join(root, '2.3.2', 'node_modules', '@opencode', 'sdk', 'dist', 'index.js')
  if (existsSync(known) && !candidates.includes(known))
    candidates.push(known)
  return candidates.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
}

function resolveBrainScript(): string | null {
  const candidates = [
    join(process.cwd(), 'resources', 'oc-brain', 'oc-brain.mjs'),
    join(app.getAppPath(), 'resources', 'oc-brain', 'oc-brain.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'resources', 'oc-brain', 'oc-brain.mjs'),
    'C:\\Users\\PC\\AppData\\Local\\Temp\\ref\\airi\\apps\\stage-tamagotchi\\resources\\oc-brain\\oc-brain.mjs',
  ]
  for (const p of candidates) {
    if (existsSync(p))
      return p
  }
  return null
}

async function checkBrainHealth(): Promise<{ ok: boolean, version?: string, model?: string, sessionID?: string | null, ws?: string }> {
  try {
    const res = await fetch(`${OC_BRAIN_URL}/health`, { signal: AbortSignal.timeout(1200) })
    if (!res.ok)
      return { ok: false }
    const data = await res.json() as { ok?: boolean, version?: string, model?: string, sessionID?: string | null, ws?: string }
    return {
      ok: Boolean(data?.ok),
      version: data?.version,
      model: data?.model,
      sessionID: data?.sessionID,
      ws: data?.ws,
    }
  }
  catch {
    return { ok: false }
  }
}

/**
 * Ensures the canonical standalone OpenCode Brain (`resources/oc-brain/oc-brain.mjs`)
 * is live on http://127.0.0.1:18800 so AIRI Desktop Skin & browser share one brain.
 */
export async function ensureOpenCodeBrainRunning(): Promise<void> {
  if (startingPromise)
    return startingPromise
  startingPromise = (async () => {
    const h = await checkBrainHealth()
    if (h.ok) {
      console.warn(`[opencode-brain-supervisor] adopted live oc-brain at ${OC_BRAIN_URL} (version=${h.version || '1.0'})`)
      return
    }
    const scriptPath = resolveBrainScript()
    if (!scriptPath) {
      console.warn('[opencode-brain-supervisor] oc-brain.mjs not found')
      return
    }
    const nodeBin = process.execPath.toLowerCase().endsWith('electron.exe') ? 'C:\\Program Files\\nodejs\\node.exe' : process.execPath
    const userData = app.getPath('userData')
    const logDir = join(userData, 'logs')
    mkdirSync(logDir, { recursive: true })
    const logPath = join(logDir, 'oc-brain.log')
    try {
      if (existsSync(logPath) && statSync(logPath).size > 5 * 1024 * 1024) {
        const rotated = `${logPath}.1`
        try {
          renameSync(logPath, rotated)
        }
        catch {
          appendFileSync(logPath, `\n--- oc-brain restart ${new Date().toISOString()} ---\n`)
        }
      }
    }
    catch {}
    const logFd = openSync(logPath, 'a')
    const sdkEntry = resolveBrainSdkEntry()
    lastSpawnAt = Date.now()
    const child = spawn(nodeBin, [scriptPath], {
      cwd: dirname(scriptPath),
      env: {
        ...process.env,
        OC_BRAIN_PORT: String(OC_BRAIN_PORT),
        AIRI_USER_DATA: userData,
        ...(sdkEntry ? { OC_SDK_ENTRY: sdkEntry } : {}),
      },
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    })
    try {
      closeSync(logFd)
    }
    catch {}
    ownedChild = child
    child.on('exit', (code, signal) => {
      if (ownedChild === child)
        ownedChild = null
      console.warn(`[opencode-brain-supervisor] oc-brain PID=${child.pid} exited code=${code ?? 'null'} signal=${signal ?? 'none'}`)
      if (!disposing && !restartTimer) {
        const delay = Math.max(2000, RESTART_COOLDOWN_MS - (Date.now() - lastSpawnAt))
        restartTimer = setTimeout(() => {
          restartTimer = null
          if (!disposing)
            void ensureOpenCodeBrainRunning()
        }, delay)
      }
    })
    console.warn(`[opencode-brain-supervisor] spawned oc-brain PID=${child.pid} -> ${OC_BRAIN_URL}`)
  })().finally(() => {
    startingPromise = null
  })
  return startingPromise
}

function startBrainWatchdog() {
  if (watchdogTimer)
    return
  watchdogTimer = setInterval(async () => {
    if (disposing || startingPromise)
      return
    const h = await checkBrainHealth()
    if (h.ok) {
      consecutiveHealthFailures = 0
      return
    }
    consecutiveHealthFailures += 1
    console.warn(`[opencode-brain-supervisor] health miss ${consecutiveHealthFailures} (${OC_BRAIN_URL}/health)`)
    if (consecutiveHealthFailures < 2)
      return
    if (Date.now() - lastSpawnAt < RESTART_COOLDOWN_MS)
      return
    consecutiveHealthFailures = 0
    if (ownedChild && !ownedChild.killed) {
      try {
        ownedChild.kill()
      }
      catch {}
      ownedChild = null
    }
    await ensureOpenCodeBrainRunning()
  }, WATCHDOG_INTERVAL_MS)
}

/**
 * Compatibility IPC bridge to oc-brain (:18800) so legacy settings/opencode.vue keeps working
 * while the main OpenCode Skin (/opencode) talks directly to oc-brain over HTTP + SSE.
 */
export function createOpenCodeService(params: { context: ReturnType<typeof createContext>['context'] }) {
  disposing = false
  void ensureOpenCodeBrainRunning().then(() => startBrainWatchdog())

  defineInvokeHandler(params.context, electronOpenCodeStatus, async () => {
    await ensureOpenCodeBrainRunning()
    const h = await checkBrainHealth()
    return {
      ready: h.ok,
      workspace: h.ws || 'C:/tmp/oc-brain/ws',
      providerId: 'deepseek',
      modelId: h.model || 'deepseek-v4-flash',
      sessionId: h.sessionID || undefined,
    }
  })

  defineInvokeHandler(params.context, electronOpenCodeConfigure, async (payload) => {
    await ensureOpenCodeBrainRunning()
    if (payload?.modelId) {
      await fetch(`${OC_BRAIN_URL}/model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: payload.modelId }),
      }).catch(() => {})
    }
    const h = await checkBrainHealth()
    return {
      ready: h.ok,
      workspace: h.ws || 'C:/tmp/oc-brain/ws',
      providerId: 'deepseek',
      modelId: h.model || payload?.modelId || 'deepseek-v4-flash',
      sessionId: h.sessionID || undefined,
    }
  })

  defineInvokeHandler(params.context, electronOpenCodePrompt, async (payload, options) => {
    await ensureOpenCodeBrainRunning()
    const text = String(payload?.text ?? '').trim()
    const streamId = String(payload?.streamId ?? `oc-${Date.now().toString(36)}`)
    const target = options?.raw
    const emit = (chunk: { streamId: string, kind: 'status' | 'reasoning' | 'text' | 'done' | 'error', text?: string }) => {
      try {
        if (target)
          void params.context.emit(electronOpenCodeChunk, chunk, { raw: target })
        else
          void params.context.emit(electronOpenCodeChunk, chunk)
      }
      catch {}
    }

    const res = await fetch(`${OC_BRAIN_URL}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    const accepted = await res.json() as { sessionID?: string, error?: string }
    if (!res.ok || accepted.error)
      throw new Error(accepted.error || 'oc-brain /chat 失败')

    // Stream SSE until done so settings/opencode.vue test box also gets the answer
    const sseRes = await fetch(`${OC_BRAIN_URL}/events?sessionID=${encodeURIComponent(accepted.sessionID || '')}`)
    const reader = sseRes.body?.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let answer = ''
    if (reader) {
      while (true) {
        const { done, value } = await reader.read()
        if (done)
          break
        buf += decoder.decode(value, { stream: true })
        const parts = buf.split('\n\n')
        buf = parts.pop() || ''
        for (const block of parts) {
          const line = block.split('\n').find(l => l.startsWith('data:'))
          if (!line)
            continue
          try {
            const evt = JSON.parse(line.slice(5).trim()) as { type?: string, text?: string, message?: string }
            if (evt.type === 'text' && evt.text) {
              answer += evt.text
              emit({ streamId, kind: 'text', text: evt.text })
            }
            else if (evt.type === 'error') {
              emit({ streamId, kind: 'error', text: evt.message || 'OpenCode 报错' })
            }
            else if (evt.type === 'done') {
              emit({ streamId, kind: 'done', text: answer })
              return { streamId, sessionId: accepted.sessionID, answer }
            }
          }
          catch {}
        }
      }
    }
    return { streamId, sessionId: accepted.sessionID, answer }
  })

  defineInvokeHandler(params.context, electronOpenCodeAbort, async () => {
    await fetch(`${OC_BRAIN_URL}/abort`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {})
    return { ok: true }
  })

  defineInvokeHandler(params.context, electronOpenCodeListWindows, async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: false,
      })
      const detectHint = (title: string): string | undefined => {
        const lower = title.toLowerCase()
        if (lower.includes('stardew'))
          return 'stardew'
        if (lower.includes('factorio'))
          return 'factorio'
        if (lower.includes('rimworld'))
          return 'rimworld'
        if (lower.includes('minecraft'))
          return 'minecraft'
        return undefined
      }
      return sources
        .filter(s => s.name && !s.thumbnail.isEmpty())
        .sort((a, b) => Number(Boolean(detectHint(b.name))) - Number(Boolean(detectHint(a.name))))
        .slice(0, 24)
        .map(s => ({
          id: s.id,
          name: s.name,
          thumbnailDataUrl: s.thumbnail.toDataURL(),
          gameHint: detectHint(s.name),
        }))
    }
    catch {
      return []
    }
  })

  defineInvokeHandler(params.context, electronOpenCodeGameLaunch, async ({ gameId }) => {
    const launchMap: Record<string, { cmd: string, args: string[], cwd?: string }> = {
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
    const spec = launchMap[gameId]
    if (!spec || !existsSync(spec.cmd))
      return { ok: false, message: `未找到 ${gameId} 可执行文件，请先检查本地游戏安装或启动对应执行器` }
    try {
      // detached 必须是 false：Electron 主进程用 DETACHED_PROCESS 起 SMAPI 时没有控制台，
      // SMAPI 在 Program.Main 里设置 Console.Title 会抛 IOException，进程 90ms 内以 0xE0434352 退出。
      const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, detached: false, stdio: 'ignore', windowsHide: false })
      child.unref()
      return { ok: true, message: `已启动 ${gameId} 游戏客户端（等待窗口出现后即可一键投屏）` }
    }
    catch (err) {
      return { ok: false, message: `启动失败：${errorMessageFrom(err) ?? '未知错误'}` }
    }
  })

  defineInvokeHandler(params.context, electronOpenCodeQqQuiet, async (payload) => {
    if (typeof payload?.enabled !== 'boolean')
      return await readQuietState()
    try {
      return await writeQuietState(payload.enabled)
    }
    catch (err) {
      return { enabled: !payload.enabled, detail: errorMessageFrom(err) ?? '写入失败' }
    }
  })

  defineInvokeHandler(params.context, electronOpenCodeCaptureScreen, async (payload) => {
    try {
      const types: Array<'screen' | 'window'> = payload?.windowId ? ['window', 'screen'] : ['screen']
      const sources = await desktopCapturer.getSources({
        types,
        thumbnailSize: { width: 1280, height: 720 },
        fetchWindowIcons: false,
      })
      const target = (payload?.windowId && sources.find(s => s.id === payload.windowId))
        || sources.find(s => !s.thumbnail.isEmpty())
      if (!target)
        return { ok: false }
      return {
        ok: true,
        dataUrl: target.thumbnail.toDataURL(),
        activeTitle: target.name,
      }
    }
    catch {
      return { ok: false }
    }
  })
}

export async function disposeOpenCode() {
  disposing = true
  if (watchdogTimer) {
    clearInterval(watchdogTimer)
    watchdogTimer = null
  }
  if (restartTimer) {
    clearTimeout(restartTimer)
    restartTimer = null
  }
  if (ownedChild && !ownedChild.killed) {
    try {
      ownedChild.kill()
    }
    catch {}
    ownedChild = null
  }
}
