import type { IpcMain } from 'electron'
import { ipcMain } from 'electron'
import { resolveClientConfig } from '../qq-bridge'

/**
 * The shell needs one switch: is she only watching the groups, or is she in the room with them.
 *
 * The truth lives in the bridge (`config.json` → `socialV2.quiet.enabled`), because that is where
 * quiet-watch reads it. Copying the value into renderer state would let the two drift apart the
 * moment the config is edited by hand, so every read goes to the bridge.
 */
export interface QuietState {
  enabled: boolean
  detail?: string
}

const CONFIG_PATH = '/api/config'
const PATCH_KEY = 'socialV2.quiet.enabled'

async function bridgeFetch(path: string, init: RequestInit & { timeoutMs?: number } = {}) {
  const { base, token } = resolveClientConfig()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 5_000)
  try {
    return await fetch(`${base}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-console-token': token, ...(init.headers ?? {}) },
    })
  }
  finally {
    clearTimeout(timer)
  }
}

export async function readQuietState(): Promise<QuietState> {
  try {
    const response = await bridgeFetch(CONFIG_PATH)
    if (!response.ok)
      return { enabled: true, detail: `HTTP ${response.status}` }
    const body = await response.json() as { data?: { socialV2?: { quiet?: { enabled?: boolean } } } }
    const quiet = body?.data?.socialV2?.quiet
    // An absent block means the bridge is running its built-in default, which is "quiet on".
    return { enabled: quiet?.enabled !== false }
  }
  catch (error) {
    return { enabled: true, detail: error instanceof Error ? error.message : String(error) }
  }
}

export async function writeQuietState(enabled: boolean): Promise<QuietState> {
  const response = await bridgeFetch(CONFIG_PATH, {
    method: 'POST',
    // Leaf path, not a whole object: the bridge refuses patches that would drop sibling keys.
    body: JSON.stringify({ patch: { [PATCH_KEY]: Boolean(enabled) } }),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`bridge refused the change (HTTP ${response.status}) ${text.slice(0, 160)}`)
  }
  return readQuietState()
}

export function setupQuietSwitch() {
  ipcMain.handle('airi:qq-quiet', async (_event, payload?: { enabled?: boolean }) => {
    if (typeof payload?.enabled !== 'boolean')
      return await readQuietState()
    try {
      return await writeQuietState(payload.enabled)
    }
    catch (error) {
      return { enabled: !payload.enabled, detail: error instanceof Error ? error.message : String(error) }
    }
  })
}

export function disposeQuietSwitch(ipc: IpcMain = ipcMain) {
  ipc.removeHandler('airi:qq-quiet')
}
