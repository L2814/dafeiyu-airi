import { join } from 'node:path'
import { airiProfileDir, readJsonFile, writeJsonAtomic } from './storage'

/**
 * Brain client + runtime mode management for the companion host.
 *
 * Integrated mode runs bundled `apps/headless-server` directly inside the
 * companion lifecycle on a loopback port so AIRI operates standalone without
 * external `C:\tmp` scripts, while still supporting legacy `:18800` or
 * remote NAS servers via `brain-runtime.json`.
 */

export type BrainRuntimeMode = 'integrated' | 'external' | 'remote'

export interface BrainRuntimePrefs {
  mode: BrainRuntimeMode
  remoteUrl: string
}

const DEFAULT_PORT = Number(process.env.OC_BRAIN_PORT || 18800)

export const OC_BRAIN_URL = (process.env.OC_BRAIN_URL || `http://127.0.0.1:${DEFAULT_PORT}`).replace(/\/$/, '')

let integratedBrainUrl = ''

function runtimePrefsFile(): string {
  return join(airiProfileDir(), 'brain-runtime.json')
}

export function getBrainRuntimePrefs(): BrainRuntimePrefs {
  const raw = readJsonFile<Partial<BrainRuntimePrefs>>(runtimePrefsFile(), {})
  const mode: BrainRuntimeMode = raw.mode === 'external' || raw.mode === 'remote' ? raw.mode : 'integrated'
  const remoteUrl = String(raw.remoteUrl || '').trim().replace(/\/+$/, '')
  return { mode, remoteUrl }
}

export function saveBrainRuntimePrefs(patch: Partial<BrainRuntimePrefs>): BrainRuntimePrefs {
  const cur = getBrainRuntimePrefs()
  const next: BrainRuntimePrefs = {
    mode: patch.mode === 'integrated' || patch.mode === 'external' || patch.mode === 'remote'
      ? patch.mode
      : cur.mode,
    remoteUrl: patch.remoteUrl !== undefined
      ? String(patch.remoteUrl).trim().replace(/\/+$/, '')
      : cur.remoteUrl,
  }
  writeJsonAtomic(runtimePrefsFile(), next)
  return next
}

export function setIntegratedBrainUrl(url: string): void {
  integratedBrainUrl = url.replace(/\/+$/, '')
}

export function getActiveBrainUrl(): string {
  const envOverride = process.env.OC_BRAIN_URL?.trim()
  if (envOverride) return envOverride.replace(/\/+$/, '')
  const prefs = getBrainRuntimePrefs()
  if (prefs.mode === 'remote' && prefs.remoteUrl) return prefs.remoteUrl
  if (prefs.mode === 'external') return `http://127.0.0.1:${DEFAULT_PORT}`
  return integratedBrainUrl || 'http://127.0.0.1:18810'
}

interface BrainOptions {
  method?: string
  body?: unknown
  timeoutMs?: number
}

export async function brainJson<T = any>(path: string, options: BrainOptions = {}): Promise<T> {
  const { method = 'GET', body, timeoutMs = 8000 } = options
  const res = await fetch(`${getActiveBrainUrl()}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  let data: any = null
  if (text) {
    try {
      data = JSON.parse(text)
    }
    catch {
      data = text
    }
  }
  if (!res.ok) {
    const reason = data && typeof data === 'object' ? (data.error || data.message) : undefined
    throw new Error(reason ? String(reason) : `brain ${method} ${path} -> HTTP ${res.status}`)
  }
  return data as T
}

export function brainPost<T = any>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  return brainJson<T>(path, { method: 'POST', body, timeoutMs })
}

/** Close a TCP port check: used to report Stardew's MCP bridge availability. */
export function probeTcpPort(port: number, host = '127.0.0.1', timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    void import('node:net').then(({ connect }) => {
      const socket = connect({ port, host })
      const timer = setTimeout(() => {
        socket.destroy()
        finish(false)
      }, timeoutMs)
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.destroy()
        finish(true)
      })
      socket.once('error', () => {
        clearTimeout(timer)
        socket.destroy()
        finish(false)
      })
    }).catch(() => finish(false))
  })
}
