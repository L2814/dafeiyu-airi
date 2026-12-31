import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, screen, shell } from 'electron'
import { startPetWindowDrag } from './pet'
import { airiProfileDir, readJsonFile, writeJsonAtomic } from './storage'
import { emitTargetOptions, senderWebContents, type IpcApi, type InvokeHandlerOptions } from './types'

/**
 * Window / shell / app channels. The AIRI page treats the companion host as the
 * main Electron shell (title bar, fullscreen live stage, tray-driven window
 * controls), so these map onto the single BrowserWindow we own. Command-style
 * channels answer `{ ok: true }` so a raw invocation never resolves undefined.
 */

interface Rectangle {
  x: number
  y: number
  width: number
  height: number
}

let homeBounds: Rectangle | null = null
let fullscreenWorkArea: Rectangle | null = null

const MIN_WIDTH = 960
const MIN_HEIGHT = 640

function i18nFile(): string {
  return join(airiProfileDir(), 'companion-i18n.json')
}

function clampBounds(bounds: Rectangle): Rectangle {
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(MIN_WIDTH, Math.round(bounds.width)),
    height: Math.max(MIN_HEIGHT, Math.round(bounds.height)),
  }
}

function registerSenderLoop(params: {
  api: IpcApi
  channel: string
  eventName: string
  read: (targetWindow: BrowserWindow) => unknown
  equals?: (prev: any, next: any) => boolean
  intervalMs?: number
}) {
  const active = new Map<number, { timer: ReturnType<typeof setInterval>, reset: () => void }>()
  params.api.on(params.channel, (_payload: any, options?: InvokeHandlerOptions) => {
    const sender = senderWebContents(options)
    if (!sender || sender.isDestroyed())
      return
    const existing = active.get(sender.id)
    if (existing) {
      existing.reset()
      return
    }
    let last: any
    const tick = () => {
      if (sender.isDestroyed()) {
        clearInterval(entry.timer)
        active.delete(sender.id)
        return
      }
      const targetWin = BrowserWindow.fromWebContents(sender)
      if (!targetWin || targetWin.isDestroyed() || !targetWin.isVisible())
        return
      const value = params.read(targetWin)
      if (last !== undefined && params.equals?.(last, value))
        return
      last = value
      params.api.emit(params.eventName, value, emitTargetOptions(sender))
    }
    const timer = setInterval(tick, params.intervalMs ?? 33)
    const entry = {
      timer,
      reset: () => {
        last = undefined
        tick()
      },
    }
    active.set(sender.id, entry)
    sender.once('destroyed', () => {
      clearInterval(timer)
      active.delete(sender.id)
    })
    tick()
  })
}

export function registerWindowShell(api: IpcApi) {
  const win = () => api.window()
  const senderWindow = (options?: InvokeHandlerOptions) => {
    const sender = senderWebContents(options)
    const target = sender ? BrowserWindow.fromWebContents(sender) : null
    return target && !target.isDestroyed() ? target : win()
  }
  const boundsOf = (targetWindow?: BrowserWindow | null): Rectangle => {
    const window = targetWindow ?? win()
    if (!window) return { x: 0, y: 0, width: 1180, height: 780 }
    return window.getBounds()
  }

  registerSenderLoop({
    api,
    channel: 'eventa:event:electron:screen:start-loop-get-cursor-screen-point',
    eventName: 'eventa:event:electron:screen:cursor-screen-point',
    read: () => screen.getCursorScreenPoint(),
    equals: (a, b) => a?.x === b?.x && a?.y === b?.y,
  })
  registerSenderLoop({
    api,
    channel: 'eventa:event:electron:window:start-loop-get-bounds',
    eventName: 'eventa:event:electron:window:bounds',
    read: w => w.getBounds(),
    equals: (a, b) => a?.x === b?.x && a?.y === b?.y && a?.width === b?.width && a?.height === b?.height,
  })

  api.on('eventa:invoke:electron:screen:get-all-displays', () => screen.getAllDisplays())
  api.on('eventa:invoke:electron:screen:get-primary-display', () => screen.getPrimaryDisplay())
  api.on('eventa:invoke:electron:screen:get-cursor-screen-point', () => screen.getCursorScreenPoint())
  api.on('eventa:invoke:electron:window:get-bounds', (_payload: any, options?: InvokeHandlerOptions) => boundsOf(senderWindow(options)))

  api.on('eventa:invoke:electron:window:set-bounds', (payload: any) => {
    const window = win()
    if (!window) return { ok: false }
    // Electron's setBounds takes an argument list, so the old shell sends [Rectangle, animate?].
    const [target, animate] = Array.isArray(payload) ? payload : [payload?.bounds ?? payload, payload?.animate]
    if (!target || typeof target !== 'object') return { ok: false }
    window.setBounds(clampBounds(target as Rectangle), animate === true)
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:resize', (payload: any) => {
    const window = win()
    if (!window) return { ok: false }
    const current = window.getBounds()
    const deltaX = Number(payload?.deltaX) || 0
    const deltaY = Number(payload?.deltaY) || 0
    const direction = String(payload?.direction ?? '')
    const next: Rectangle = { ...current }
    if (direction.includes('e')) next.width = current.width + deltaX
    if (direction.includes('w')) {
      next.x = current.x + deltaX
      next.width = current.width - deltaX
    }
    if (direction.includes('s')) next.height = current.height + deltaY
    if (direction.includes('n')) {
      next.y = current.y + deltaY
      next.height = current.height - deltaY
    }
    window.setBounds(clampBounds(next))
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:close', () => {
    win()?.close()
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:minimize', () => {
    win()?.minimize()
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:toggle-maximize', () => {
    const window = win()
    if (!window) return { ok: false }
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return { ok: true, maximized: window.isMaximized() }
  })

  api.on('eventa:invoke:electron:window:get-controls-state', () => {
    const window = win()
    return {
      systemControls: process.platform === 'darwin',
      fullscreen: window?.isFullScreen() === true,
      maximized: window?.isMaximized() === true,
      minimizable: window?.isMinimizable() !== false,
      maximizable: window?.isMaximizable() !== false,
      closable: window?.isClosable() !== false,
    }
  })

  api.on('eventa:invoke:electron:window:get-lifecycle-state', () => {
    const window = win()
    return {
      focused: window?.isFocused() === true,
      minimized: window?.isMinimized() === true,
      reason: 'snapshot',
      updatedAt: Date.now(),
      visible: window?.isVisible() === true,
    }
  })

  api.on('eventa:invoke:electron:window:set-always-on-top', (payload: any, options?: InvokeHandlerOptions) => {
    const sender = senderWebContents(options)
    const target = (sender ? BrowserWindow.fromWebContents(sender) : null) ?? win()
    target?.setAlwaysOnTop(payload === true)
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:set-ignore-mouse-events', (_payload: any) => {
    // Pet click-through is managed by pet IPC + tray; main companion stays interactive.
    return { ok: true }
  })

  api.on('eventa:invoke:electron:start-dragging-window', (_payload: any, options?: InvokeHandlerOptions) => {
    const sender = senderWebContents(options)
    const target = sender ? BrowserWindow.fromWebContents(sender) : null
    if (target && !target.isDestroyed() && target !== win()) {
      return startPetWindowDrag(target).then(() => ({ ok: true }))
    }
    // Frameless title bar drag is handled by CSS/OS; nothing to do here for main window.
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:center-system-controls', () => {
    // macOS traffic-light placement hook; no-op on Windows.
    return { ok: true }
  })

  api.on('eventa:invoke:electron:windows:main:center', (): Rectangle => {
    const window = win()
    if (!window) return boundsOf()
    const display = screen.getDisplayMatching(window.getBounds())
    const area = display.workArea
    const current = window.getBounds()
    const next = clampBounds({
      x: Math.round(area.x + (area.width - current.width) / 2),
      y: Math.round(area.y + (area.height - current.height) / 2),
      width: current.width,
      height: current.height,
    })
    window.setBounds(next)
    return next
  })

  // --- live-stage fullscreen ------------------------------------------------
  api.on('eventa:invoke:electron:windows:main:fullscreen:enter', () => {
    const window = win()
    if (!window) {
      return {
        bounds: boundsOf(),
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      }
    }
    homeBounds = window.getBounds()
    const display = screen.getDisplayMatching(homeBounds)
    fullscreenWorkArea = display.workArea
    return { bounds: homeBounds, workArea: fullscreenWorkArea }
  })

  api.on('eventa:invoke:electron:windows:main:fullscreen:bounds', (payload: any) => {
    const window = win()
    if (!window) return { ok: false }
    const target = payload?.bounds ?? payload
    if (!target || typeof target !== 'object') return { ok: false }
    window.setBounds(clampBounds(target as Rectangle), payload?.duration === undefined)
    return { ok: true }
  })

  api.on('eventa:invoke:electron:windows:main:fullscreen:state', () => {
    // Deliberately undefined until the page has staged a fullscreen session:
    // the renderer treats undefined as "no live stage is open".
    if (!homeBounds || !fullscreenWorkArea) return undefined
    return { home: homeBounds, workArea: fullscreenWorkArea }
  })

  api.on('eventa:invoke:electron:fullscreen:exit', () => {
    const window = win()
    if (window && homeBounds) window.setBounds(homeBounds)
    homeBounds = null
    fullscreenWorkArea = null
    return { ok: true }
  })

  api.on('eventa:invoke:electron:fullscreen:mode', () => {
    // Surface routing is renderer-owned; host keeps a single window.
    return { ok: true }
  })

  api.on('eventa:invoke:electron:fullscreen:surface-changed', () => {
    // Renderer tells us which surface is mounted; nothing to host.
    return { ok: true }
  })

  api.on('eventa:invoke:electron:main-window:page-mounted', (_payload, ipcOptions) => {
    // Only reveal the main companion shell when its own renderer finishes mounting,
    // not when the desktop pet window calls mainPageMounted on boot.
    const window = win()
    const sender = senderWebContents(ipcOptions)
    if (process.env.AIRI_BACKGROUND_RECOVERY !== '1' && window && sender === window.webContents && !window.isVisible())
      window.show()
    return { ok: true }
  })

  api.on('eventa:invoke:electron:window:backdrop:update', () => {
    return {}
  })

  // --- app ----------------------------------------------------------------
  api.on('eventa:invoke:electron:app:get-version', () => app.getVersion())
  api.on('eventa:invoke:electron:app:is-windows', () => process.platform === 'win32')
  api.on('eventa:invoke:electron:app:is-linux', () => process.platform === 'linux')
  api.on('eventa:invoke:electron:app:is-macos', () => process.platform === 'darwin')
  api.on('eventa:invoke:electron:app:is-wayland', () => process.env.WAYLAND_DISPLAY !== undefined || process.env.XDG_SESSION_TYPE === 'wayland')
  api.on('eventa:invoke:electron:app:quit', () => {
    app.quit()
    return { ok: true }
  })
  api.on('eventa:invoke:electron:app:open-user-data-folder', async () => {
    const path = app.getPath('userData')
    mkdirSync(path, { recursive: true })
    await shell.openPath(path)
    return { path }
  })
  api.on('eventa:invoke:electron:app:login-item:get', () => ({
    supported: process.platform === 'win32' || process.platform === 'darwin',
    openAtLogin: app.getLoginItemSettings().openAtLogin,
  }))
  api.on('eventa:invoke:electron:app:login-item:set', (payload: any) => {
    const enabled = payload === true || payload?.enabled === true
    try {
      app.setLoginItemSettings({ openAtLogin: enabled })
    }
    catch { /* unsupported on some Linux desktops */ }
    return { supported: true, openAtLogin: enabled }
  })

  // --- i18n ---------------------------------------------------------------
  api.on('eventa:invoke:electron:i18n:get-locale', () => {
    try {
      const file = readJsonFile<{ locale?: string }>(i18nFile(), {})
      if (typeof file?.locale === 'string' && file.locale) return file.locale
    }
    catch { /* fall through */ }
    return app.getLocale() || 'zh-CN'
  })
  api.on('eventa:invoke:electron:i18n:set-locale', (payload: any) => {
    const locale = typeof payload === 'string' ? payload : String(payload?.locale ?? '')
    if (!locale) return { ok: false }
    const dir = airiProfileDir()
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeJsonAtomic(i18nFile(), { locale })
    return { ok: true, locale }
  })

  // --- renderer startup compatibility stubs (companion shell) -------------
  // Prevent 5s timeouts and "Failed to list plugin xsai tools" warnings on startup
  // when the bundled stage renderer runs inside the slim companion host.
  api.on('eventa:invoke:electron:io-trace-hub:ping', () => Date.now())
  api.on('eventa:invoke:dsh:activity', () => ({ busy: false, at: Date.now(), lastWriteAt: 0 }))
  api.on('eventa:invoke:electron:mcp:list-tools', () => [])
  api.on('eventa:invoke:electron:mcp:get-runtime-status', () => ({ servers: [], updatedAt: Date.now() }))
  api.on('eventa:invoke:electron:plugins:tools:list-xsai', () => ({ prompts: [], tools: [] }))
  api.on('eventa:invoke:electron:mcp:call-tool', () => ({
    isError: true,
    content: [{ type: 'text', text: 'Companion shell does not host MCP tool proxy directly.' }],
  }))
}
