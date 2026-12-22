import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { defineEventa, defineInvokeEventa, defineInvokeHandler } from '@moeru/eventa'
import { registerBoards } from './boards'
import { createCompanionFarmControl, registerGames } from './games'
import { registerOpenCode } from './opencode'
import { registerPet } from './pet'
import { registerQq } from './qq'
import { registerRoom } from './room'
import { registerSettingsHub } from './settings-hub'
import { registerVrcLibrary } from './vrc-library'
import { errorMessage, type IpcApi, type IpcHandler, type InvokeHandlerOptions } from './types'
export type { IpcApi }
import { registerWindowShell } from './window'

/**
 * Companion main-process IPC host.
 *
 * The bundled AIRI renderer talks to Electron through `@moeru/eventa`'s
 * "eventa-message" envelope protocol, not through raw channel names. We host a
 * main-side eventa context, register the channels the page still calls, and
 * (for acceptance/debugging) mirror each tag as a plain `ipcMain.handle`.
 *
 * Without this module the page's buttons silently hang: there is no main-side
 * context, so every invoke waits for a reply that never comes.
 */

const CHANNELS = new Map<string, IpcHandler>()
const EVENT_LOG = 'C:\\tmp\\companion-eventa-events.log'
const EVENT_LOG_MAX_BYTES = 2 * 1024 * 1024
const FARM_DEBUG_TAG = 'companion:debug:farm-control'
const PING_TAG = 'companion:debug:ping'

let installed = false
let apiRef: IpcApi | null = null

function eventLog(line: string): void {
  try {
    if (!existsSync('C:\\tmp')) mkdirSync('C:\\tmp', { recursive: true })
    try {
      if (existsSync(EVENT_LOG) && statSync(EVENT_LOG).size > EVENT_LOG_MAX_BYTES) writeFileSync(EVENT_LOG, '')
    }
    catch { /* best effort */ }
    appendFileSync(EVENT_LOG, `${new Date().toISOString()} ${line}\n`, 'utf8')
  }
  catch { /* logging must never break IPC */ }
}

export interface InstallOptions {
  getWindow: () => BrowserWindow | null
  getPetWindow?: () => BrowserWindow | null
  showMainWindow?: () => void
  onClickThroughChanged?: () => void
  onPetBoundsChanged?: () => void
}

export function installCompanionIpc(options: InstallOptions): IpcApi {
  if (installed && apiRef) return apiRef

  const { context } = createContext(ipcMain)

  const api: IpcApi = {
    on: (tag, handler) => {
      if (CHANNELS.has(tag)) {
        console.warn(`[companion] ipc channel registered twice, keeping the first: ${tag}`)
        return
      }
      CHANNELS.set(tag, handler)
    },
    emit: (tag, payload, emitOptions) => {
      try {
        context.emit(defineEventa(tag) as never, payload as never, (emitOptions ?? undefined) as never)
      }
      catch (error) {
        console.warn(`[companion] eventa emit failed for ${tag}: ${errorMessage(error)}`)
      }
    },
    window: options.getWindow,
  }

  // Register feature modules first so we know every channel before wiring eventa.
  registerQq(api)
  registerOpenCode(api)
  registerGames(api)
  registerBoards(api)
  registerRoom(api)
  registerSettingsHub(api)
  registerVrcLibrary(api)
  registerWindowShell(api)
  registerPet(api, {
    getPetWindow: options.getPetWindow ?? (() => null),
    getMainWindow: options.getWindow,
    showMainWindow: options.showMainWindow ?? (() => {
      const w = options.getWindow()
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      }
    }),
    onClickThroughChanged: options.onClickThroughChanged,
    onBoundsChanged: options.onPetBoundsChanged,
  })

  // Debug channels used by the acceptance run (raw ipcMain.handle only).
  CHANNELS.set(PING_TAG, () => ({
    ok: true,
    time: Date.now(),
    channels: [...CHANNELS.keys()].sort(),
  }))
  const farmControl = createCompanionFarmControl()
  CHANNELS.set(FARM_DEBUG_TAG, (payload: any) => {
    const tool = typeof payload?.tool === 'string' ? payload.tool : 'status'
    const args = payload?.args && typeof payload.args === 'object' ? payload.args : {}
    return farmControl.call(tool, args)
  })

  // Passively record which eventa events the renderer actually sends. This is
  // the decisive list of channels the page owns, and it survives reloads.
  ipcMain.on('eventa-message', (_event, inner: any) => {
    try {
      const kind = inner?.type ?? inner?.payload?.id ?? '?'
      const id = inner?.id ?? inner?.payload?.id ?? '?'
      eventLog(`eventa-in ${String(kind)} id=${String(id)}`)
    }
    catch { /* ignore */ }
  })

  let registered = 0
  for (const [tag, handler] of CHANNELS) {
    try {
      defineInvokeHandler(context, defineInvokeEventa(tag) as any, (payload: any, handlerOptions?: any) => {
        eventLog(`eventa-handled ${tag}`)
        return handler(payload, handlerOptions as InvokeHandlerOptions)
      })
      registered += 1
    }
    catch (error) {
      console.error(`[companion] failed to register eventa handler ${tag}: ${errorMessage(error)}`)
    }
    // Mirror every invoke-style channel as a raw ipcMain.handle so the
    // acceptance harness (CDP page eval) can call it by channel name directly.
    if (!tag.startsWith('eventa:event:')) {
      try {
        ipcMain.handle(tag, (_event, payload) => handler(payload, { raw: _event }))
      }
      catch (error) {
        console.warn(`[companion] failed to register raw handler ${tag}: ${errorMessage(error)}`)
      }
    }
  }

  apiRef = api
  installed = true
  eventLog(`installed channels=${registered + (CHANNELS.size - registered)} eventa=${registered}`)
  console.log(`[companion] ipc host installed: ${CHANNELS.size} channels (${registered} eventa handlers)`)
  return api
}

/** Channel names registered by the host — used by the acceptance debug ping. */
export function registeredCompanionChannels(): string[] {
  return [...CHANNELS.keys()].sort()
}
