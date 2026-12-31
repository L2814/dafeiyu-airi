import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, Menu, nativeImage, screen, session, shell, Tray } from 'electron'
import { installCompanionIpc, type IpcApi } from './ipc'
import { getActiveBrainUrl } from './ipc/brain'
import { disposeCompanionBrain, ensureCompanionBrainRunning } from './ipc/opencode'
import { disposeVrcLibrary } from './ipc/vrc-library'
import { attachPetWindowTracking, applyPetBoundsSafe, isPetClickThrough, setPetClickThrough } from './ipc/pet'
import {
  COMPANION_PET_DEFAULT_SIZE,
  COMPANION_PET_LIMITS,
  COMPANION_PET_SIZE_PRESETS,
  type CompanionPetBounds,
  defaultCompanionPetBounds,
  flushScheduledPetBounds,
  loadSavedPetBounds,
  resolveInitialPetBounds,
  savePetBoundsNow,
  scaleCompanionPetBounds,
  scheduleSavePetBounds,
  widthCompanionPetBounds,
} from './ipc/pet-state'
import { startQqBridge, stopQqBridge } from './qq'
import { ensureVoiceSupervisor } from './voice'

// Companion main window + transparent Live2D pet window + tray icon.
//
// The main window shows the unified AIRI OpenCode shell (`#/opencode`); the pet window
// renders the transparent desktop character (`?synced-leader=false&pet-window=1&desktop-window=1#/`)
// with global cursor gaze tracking across all displays and corners.

function resolveAiriRoot(): string {
  const candidates = [
    process.env.COMPANION_RENDERER_ROOT?.trim(),
    join(__dirname, '../../../stage-tamagotchi/out/bundle/renderer'),
    join(app.getAppPath(), '../stage-tamagotchi/out/bundle/renderer'),
    'E:\\airi\\apps\\stage-tamagotchi\\out\\bundle\\renderer',
    join(app.getPath('appData'), '..', 'Local', 'Temp', 'ref', 'airi', 'apps', 'stage-tamagotchi', 'out', 'bundle', 'renderer'),
  ].filter((p): p is string => Boolean(p))
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html')))
      return dir
  }
  return candidates[0]
}

const airiRoot = resolveAiriRoot()

const rendererRoot = join(__dirname, '../renderer/index.html')

// Name the app shows to the user (title bar, tray tooltip). Keep the suffix that follows it:
// the OpenCode watchdog / launcher looks for a window titled like the OpenCode shell.
const APP_DISPLAY_NAME = 'Open大肥鱼小姐'
const APP_WINDOW_TITLE = `${APP_DISPLAY_NAME} · OpenCode 直播伴侣`

// Window/tray icon prefers `apps/companion/resources/icon.ico` on Windows (multi-res native
// taskbar icon), falling back to `icon-512.png` and the legacy AIRI icon so a missing file
// can never make window creation throw.
const APP_USER_MODEL_ID = 'com.proj-airi.companion'

function resolveAppIconPath(): string | undefined {
  const names = process.platform === 'win32'
    ? ['icon.ico', 'icon-512.png']
    : ['icon-512.png']
  const candidates: string[] = []
  for (const name of names) {
    candidates.push(join(app.getAppPath(), 'resources', name))
    candidates.push(join(__dirname, '../../resources', name))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate))
      return candidate
  }
  const legacy = join(airiRoot, '..', '..', '..', 'resources', 'icon-512.png')
  if (existsSync(legacy)) {
    console.warn(`[companion] companion icon missing, falling back to legacy AIRI icon: ${legacy}`)
    return legacy
  }
  console.warn('[companion] companion icon missing; falling back to the default Electron icon')
  return undefined
}

const airiProfile = join(app.getPath('appData'), '@proj-airi', 'stage-tamagotchi')

function useAiriProfile() {
  // The companion keeps its own profile (`@proj-airi/companion`); the AIRI
  // storage (character card, backdrop, live2d settings) is copied into it by
  // tools/copy-airi-profile.ps1, so both apps can run side by side.
  void airiProfile
}

// Closing the companion window used to mean quitting the process: this app has a single
// window and `window-all-closed` calls `app.quit()`, so one close ended AIRI for good and
// there was no tray to bring her back. She hides to the tray instead, and the tray menu is
// the way to show her or to really quit.
let mainWindow: BrowserWindow | null = null
let petWindow: BrowserWindow | null = null
let companionTray: Tray | null = null
let companionIpc: IpcApi | null = null
let quitting = false
let mainWindowPendingInitialShow = true

function isMainWindowShowing(): boolean {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized())
}

function hidePetWindow(): void {
  if (petWindow && !petWindow.isDestroyed() && petWindow.isVisible())
    petWindow.hide()
}

function syncPetWindowWithMainWindow(): void {
  if (quitting || mainWindowPendingInitialShow) {
    hidePetWindow()
    rebuildTray()
    return
  }
  if (isMainWindowShowing())
    hidePetWindow()
  else
    showPetWindow()
  rebuildTray()
}

function currentPetBoundsSnapshot(): CompanionPetBounds {
  if (petWindow && !petWindow.isDestroyed())
    return petWindow.getBounds()
  const workAreas = screen.getAllDisplays().map(d => d.workArea)
  return resolveInitialPetBounds(loadSavedPetBounds(), workAreas, screen.getPrimaryDisplay().workArea)
}

function updatePetBoundsFromTray(transform: (current: CompanionPetBounds, workArea: Electron.Rectangle) => CompanionPetBounds): void {
  const current = currentPetBoundsSnapshot()
  const workArea = screen.getDisplayMatching(current).workArea
  const next = transform(current, workArea)
  if (petWindow && !petWindow.isDestroyed()) {
    applyPetBoundsSafe(petWindow, next)
    savePetBoundsNow(petWindow.getBounds())
  }
  else {
    savePetBoundsNow(next)
  }
  rebuildTray()
}

function rebuildTray() {
  if (!companionTray) return
  const petVisible = Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible())
  const petTopmost = Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isAlwaysOnTop())
  const petSize = currentPetBoundsSnapshot()
  const zoomPct = Math.round((petSize.width / COMPANION_PET_DEFAULT_SIZE.width) * 100)
  companionTray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示 AIRI 主界面', click: () => { showCompanion() } },
    {
      label: petVisible ? '隐藏桌面桌宠' : '显示桌面桌宠',
      click: () => {
        if (petWindow && !petWindow.isDestroyed() && petWindow.isVisible()) {
          hidePetWindow()
          rebuildTray()
        }
        else if (isMainWindowShowing()) {
          // Enforce mutual exclusivity: showing desktop pet hides the main window cleanly.
          mainWindow!.hide()
        }
        else {
          showPetWindow()
          rebuildTray()
        }
      },
    },
    {
      label: '桌宠总在最前',
      type: 'checkbox',
      checked: petTopmost,
      click: (item) => {
        if (petWindow && !petWindow.isDestroyed()) {
          petWindow.setAlwaysOnTop(item.checked, 'normal')
          if (item.checked) petWindow.showInactive()
        }
        rebuildTray()
      },
    },
    {
      label: '桌宠点她穿透',
      type: 'checkbox',
      checked: isPetClickThrough(),
      click: (item) => {
        setPetClickThrough(item.checked, petWindow)
        rebuildTray()
      },
    },
    { type: 'separator' },
    {
      label: `桌宠放大 (+12% · 当前 ${zoomPct}%)`,
      click: () => updatePetBoundsFromTray((cur, area) => scaleCompanionPetBounds(cur, 1.12, area)),
    },
    {
      label: '桌宠缩小 (-12%)',
      click: () => updatePetBoundsFromTray((cur, area) => scaleCompanionPetBounds(cur, 1 / 1.12, area)),
    },
    {
      label: '桌宠尺寸预设',
      submenu: COMPANION_PET_SIZE_PRESETS.map(preset => ({
        label: `${preset.label} (${preset.width}px)`,
        type: 'radio' as const,
        checked: Math.abs(petSize.width - preset.width) < 16,
        click: () => updatePetBoundsFromTray((cur, area) => widthCompanionPetBounds(cur, preset.width, area)),
      })),
    },
    {
      label: '重置桌宠位置与大小',
      click: () => updatePetBoundsFromTray((_cur, _area) => defaultCompanionPetBounds(screen.getPrimaryDisplay().workArea)),
    },
    { type: 'separator' },
    { label: '退出', click: () => quitCompanion() },
  ]))
}

function showPetWindow() {
  if (quitting || mainWindowPendingInitialShow || isMainWindowShowing())
    return
  if (!petWindow || petWindow.isDestroyed())
    petWindow = createPetWindow()
  if (petWindow.isMinimized())
    petWindow.restore()
  if (!petWindow.isVisible())
    petWindow.showInactive()
}

function destroyPetWindow() {
  if (petWindow && !petWindow.isDestroyed()) {
    savePetBoundsNow(petWindow.getBounds())
    petWindow.destroy()
  }
  petWindow = null
}

function createPetWindow(): BrowserWindow {
  const workAreas = screen.getAllDisplays().map(d => d.workArea)
  const initialBounds = resolveInitialPetBounds(loadSavedPetBounds(), workAreas, screen.getPrimaryDisplay().workArea)
  const pet = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: COMPANION_PET_LIMITS.minWidth,
    minHeight: COMPANION_PET_LIMITS.minHeight,
    maxWidth: COMPANION_PET_LIMITS.maxWidth,
    maxHeight: COMPANION_PET_LIMITS.maxHeight,
    x: initialBounds.x,
    y: initialBounds.y,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    icon: resolveAppIconPath(),
    focusable: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
    },
  })
  const persistPetBounds = (immediate = false) => {
    if (pet.isDestroyed())
      return
    const bounds = pet.getBounds()
    if (immediate)
      savePetBoundsNow(bounds)
    else
      scheduleSavePetBounds(bounds)
  }
  attachPetWindowTracking(pet, companionIpc ?? undefined)
  pet.once('ready-to-show', () => {
    if (!quitting && !mainWindowPendingInitialShow && !isMainWindowShowing())
      pet.showInactive()
    else
      pet.hide()
    rebuildTray()
  })
  pet.on('moved', () => persistPetBounds(false))
  pet.on('resized', () => {
    persistPetBounds(false)
    rebuildTray()
  })
  pet.on('show', rebuildTray)
  pet.on('hide', () => {
    persistPetBounds(true)
    rebuildTray()
  })
  pet.on('close', () => persistPetBounds(true))
  pet.webContents.on('did-fail-load', (_event, code, description) => console.error(`[pet] did-fail-load ${code}: ${description}`))
  pet.webContents.on('render-process-gone', (_event, details) => console.error(`[pet] render-process-gone ${details.reason}`))
  pet.on('closed', () => {
    flushScheduledPetBounds()
    if (petWindow === pet) petWindow = null
    rebuildTray()
  })
  const petPage = join(airiRoot, 'index.html')
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl)
    void pet.loadURL(`${devServerUrl}?synced-leader=false&desktop-window=1#/`)
  else if (existsSync(petPage))
    void pet.loadURL(`${pathToFileURL(petPage).href}?synced-leader=false&desktop-window=1#/`)
  else
    void pet.loadFile(rendererRoot, { query: { 'synced-leader': 'false', 'desktop-window': '1' }, hash: '/' })
  return pet
}

function resolveTrayIcon() {
  // Prefer the companion icon; a missing file must not take the companion down, so fall back
  // to the AIRI shell icon and finally to an empty image.
  const appIcon = resolveAppIconPath()
  if (appIcon) {
    const img = nativeImage.createFromPath(appIcon)
    return appIcon.toLowerCase().endsWith('.ico') ? img : img.resize({ width: 16, height: 16 })
  }
  const stageAppRoot = join(airiRoot, '..', '..', '..')
  const candidates = [
    join(stageAppRoot, 'resources', 'icon.png'),
    join(__dirname, '../renderer/icon.png'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate))
      return nativeImage.createFromPath(candidate).resize({ width: 16, height: 16 })
  }
  return nativeImage.createEmpty()
}

function showCompanion() {
  mainWindowPendingInitialShow = false
  if (!mainWindow || mainWindow.isDestroyed())
    mainWindow = createWindow()
  if (mainWindow.isMinimized())
    mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  syncPetWindowWithMainWindow()
}

function quitCompanion() {
  quitting = true
  destroyPetWindow()
  app.quit()
}

function setupTray() {
  if (companionTray)
    return
  companionTray = new Tray(resolveTrayIcon())
  companionTray.setToolTip(APP_WINDOW_TITLE)
  rebuildTray()
  companionTray.on('click', () => { showCompanion() })
}

function createWindow(): BrowserWindow {
  const appIcon = resolveAppIconPath()
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: APP_WINDOW_TITLE,
    icon: appIcon,
    backgroundColor: '#f8fafc',
    // Same chrome as AIRI's own windows: the page header becomes the title bar.
    titleBarStyle: 'hidden',
    ...(process.platform === 'win32'
      ? { titleBarOverlay: { color: '#f8fafc', symbolColor: '#334155', height: 44 } }
      : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      sandbox: false,
    },
  })
  if (appIcon && process.platform === 'win32') {
    window.setIcon(nativeImage.createFromPath(appIcon))
  }

  let initialShowFallback: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    initialShowFallback = null
    if (!quitting && !window.isDestroyed() && mainWindowPendingInitialShow) {
      mainWindowPendingInitialShow = false
      window.setTitle(APP_WINDOW_TITLE)
      if (process.env.AIRI_BACKGROUND_RECOVERY !== '1')
        window.show()
      syncPetWindowWithMainWindow()
    }
  }, 8000)

  window.once('ready-to-show', () => {
    if (initialShowFallback) {
      clearTimeout(initialShowFallback)
      initialShowFallback = null
    }
    mainWindowPendingInitialShow = false
    window.setTitle(APP_WINDOW_TITLE)
    if (process.env.AIRI_BACKGROUND_RECOVERY !== '1')
      window.show()
    syncPetWindowWithMainWindow()
  })

  // Keep desktop pet strictly inverse to main window visibility:
  // main visible -> pet hidden; main minimized/hidden/closed -> pet visible.
  window.on('show', syncPetWindowWithMainWindow)
  window.on('hide', syncPetWindowWithMainWindow)
  window.on('minimize', syncPetWindowWithMainWindow)
  window.on('restore', syncPetWindowWithMainWindow)
  window.webContents.on('did-fail-load', () => {
    mainWindowPendingInitialShow = false
    syncPetWindowWithMainWindow()
  })

  // Prevent renderer bundle without <title> from clearing the OS window title
  // to "", which breaks OpenCode watchdog / launcher window-title detection.
  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  // The close button hides the companion the way AIRI's own windows do. Quitting is the tray
  // menu's job, so closing the window (or any window that ends up here) can never stop her.
  window.on('close', (event) => {
    if (quitting)
      return
    event.preventDefault()
    window.hide()
  })

  window.on('closed', () => {
    mainWindowPendingInitialShow = false
    if (mainWindow === window)
      mainWindow = null
    syncPetWindowWithMainWindow()
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  const airiPage = join(airiRoot, 'index.html')
  const useAiriPage = process.env.COMPANION_UI !== 'own' && existsSync(airiPage)

  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  }
  else if (useAiriPage) {
    const brainUrl = getActiveBrainUrl()
    const url = `${pathToFileURL(airiPage).href}?synced-leader=true&fullscreen-host=main-window&brainUrl=${encodeURIComponent(brainUrl)}#/opencode`
    void window.loadURL(url)
  }
  else {
    void window.loadFile(rendererRoot)
  }

  return window
}

useAiriProfile()

// A second launch (the desktop shortcut, another copy) must raise the running companion
// instead of starting a second process that could fight over the same profile.
// `--raise-only` lets the lifecycle launcher nudge an existing instance without ever
// turning into an unmanaged background copy if the first instance exited mid-race.
if (!app.requestSingleInstanceLock()) {
  app.quit()
}
else if (process.argv.includes('--raise-only')) {
  app.quit()
}
else {
  app.on('second-instance', () => showCompanion())

  if (process.platform === 'win32')
    app.setAppUserModelId(APP_USER_MODEL_ID)

  app.whenReady().then(async () => {
    // Allow renderer microphone/camera/screen capture cleanly for bundled file:// & localhost origins.
    session.defaultSession.setPermissionCheckHandler((_wc, _permission, requestingOrigin) => {
      return !requestingOrigin || requestingOrigin.startsWith('file://') || requestingOrigin.startsWith('http://127.0.0.1') || requestingOrigin.startsWith('http://localhost')
    })
    session.defaultSession.setPermissionRequestHandler((wc, _permission, callback) => {
      const originUrl = wc?.getURL() || ''
      callback(originUrl.startsWith('file://') || originUrl.startsWith('http://127.0.0.1') || originUrl.startsWith('http://localhost'))
    })

    // The bundled AIRI page talks to main through @moeru/eventa envelopes; the
    // stage-tamagotchi shell used to host that context. Install our host before
    // the window loads so the first button click has a handler waiting.
    companionIpc = installCompanionIpc({
      getWindow: () => mainWindow,
      getPetWindow: () => petWindow,
      showMainWindow: showCompanion,
      onClickThroughChanged: rebuildTray,
      onPetBoundsChanged: rebuildTray,
    })

    await ensureCompanionBrainRunning()
    mainWindow = createWindow()
    // Pre-warm the desktop pet window hidden; sync shows it automatically once mainWindow hides/minimizes.
    petWindow = createPetWindow()
    setupTray()

    // The stage-tamagotchi main process used to own both of these; the companion is
    // the only app now, so it starts them itself. QQ is a service in this process;
    // voice is the external supervisor those services live in.
    startQqBridge()
    ensureVoiceSupervisor()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0)
        mainWindow = createWindow()
      else
        showCompanion()
    })
  })

  app.on('before-quit', () => {
    quitting = true
    if (petWindow && !petWindow.isDestroyed())
      savePetBoundsNow(petWindow.getBounds())
    flushScheduledPetBounds()
  })

  // The QQ bridge must stop explicitly: it holds a websocket and several timers, and
  // a hard process exit would leave the OneBot side thinking it is still connected.
  app.on('will-quit', () => {
    try {
      if (process.env.AIRI_QUIT_RECEIPT)
        writeFileSync(process.env.AIRI_QUIT_RECEIPT, JSON.stringify({ pid: process.pid, at: Date.now() }))
    }
    catch (error) {
      console.warn('Cannot record companion quit', error)
    }

    destroyPetWindow()
    disposeCompanionBrain()
    void disposeVrcLibrary()
    stopQqBridge()
  })

  // Every platform keeps the process alive: the tray is where the companion lives, and the
  // window is only one way to look at her.
  // Keep running until the tray menu says otherwise (see `quitCompanion`).
  app.on('window-all-closed', () => {
  })
}
