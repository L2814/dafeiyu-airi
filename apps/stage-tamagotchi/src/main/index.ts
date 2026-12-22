import type { FullscreenMode, FullscreenSurfaceId } from '../shared/eventa'
import type { QqBridgeAttention } from '../shared/eventa/qq-bridge'
import type { FileLoggerHandle } from './app/file-logger'
import { QQ_BRIDGE_ATTENTION_CHANNEL } from '../shared/eventa/qq-bridge'
import type { AutoUpdater } from './services/electron/auto-updater'
import type { SettingsWindowManager } from './windows/settings'
import type { FullscreenPlace } from './windows/shared/fullscreen'
import type { WorkspaceWindowManager } from './windows/workspace'

import process, { env, platform } from 'node:process'

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import messages from '@proj-airi/i18n/locales'

import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { Format, LogLevel, setGlobalFormat, setGlobalHookPostLog, setGlobalLogLevel, useLogg } from '@guiiai/logg'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { hasSelectedScreenCaptureSource, initScreenCaptureForMain } from '@proj-airi/electron-screen-capture/main'
import { app, BrowserWindow, ipcMain, Notification, protocol, session } from 'electron'
import { createLoggLogger, injeca } from 'injeca'
import { isLinux } from 'std-env'

import devIcon from '../../resources/icon-dev.png?asset'

import { openDebugger, setupDebugger } from './app/debugger'
import { nullFileLoggerHandle, setupFileLogger } from './app/file-logger'
import { resolveIsWayland } from './app/ozone'
import { installSingleInstanceGuard } from './app/single-instance'
import { trustSystemCACertificates } from './app/system-ca'
import { createArtistryConfig } from './configs/artistry'
import { createGlobalAppConfig } from './configs/global'
import { createIOTraceHubConfig } from './configs/io-trace-hub'
import { createIOTraceRecordingConfig } from './configs/io-trace-recording'
import { emitAppBeforeQuit, emitAppWindowAllClosed } from './libs/bootkit/lifecycle'
import { getRendererRoot, setElectronMainDirname } from './libs/electron/location'
import { createI18n } from './libs/i18n'
import { setupAppleSpeechTranscriptionService } from './services/airi/apple-speech-transcription'
import { setupAppleVisionService } from './services/airi/apple-vision'
import { setupServerChannel } from './services/airi/channel-server'
import { setupComputerUse } from './services/airi/computer-use'
import { setupDesktopSnapshot } from './services/airi/desktop-snapshot'
import { setupFarm } from './services/airi/farm'
import { setupQuietSwitch } from './services/airi/qq-quiet'
import { setupRoom } from './services/airi/room'
import { forwardRendererConsole } from './windows/shared/renderer-log'
import { createQqBridgeClient, resolveClientConfig, setupQqBridge } from './services/airi/qq-bridge'
import { ensureHelperServer } from './services/airi/helper'
import { setupMemoryEmbed } from './services/airi/memory-embed'
import { setupPetWindow } from './windows/pet'
import { setupDshWatch } from './services/airi/dsh-watch'
import { setupUsageLedger } from './services/airi/usage-ledger'
import { startQqWatch } from './services/airi/qq-watch'
import { isCameraCaptureAuthorized, setupCameraLook } from './services/airi/camera-look'
import { setupScreenLook } from './services/airi/screen-look'
import { setupGodotStageManager } from './services/airi/godot-stage'
import { setupHomeAssistant } from './services/airi/home-assistant'
import { setupBuiltInServer } from './services/airi/http-server'
import { createBrainService } from './services/airi/http-server/brain'
import { IOTraceHub } from './services/airi/io-trace-hub'
import { registerIOTraceHub } from './services/airi/io-trace-hub/register'
import { IOTraceRecordingService } from './services/airi/io-trace-recording'
import { recordHubRecords } from './services/airi/io-trace-recording/hub'
import { setupMcpManager } from './services/airi/mcp-servers'
import { setupExtensionHost } from './services/airi/plugins'
import { setupArtistryBridge } from './services/airi/widgets/artistry-bridge'
import { isExternallyUpdatedInstall, setupAutoUpdater } from './services/electron/auto-updater'
import { setupSherpawModelAssetsProtocol } from './services/electron/bundled-sherpaw-assets'
import { setupGlobalShortcutService } from './services/electron/global-shortcut'
import { setupPermissionHandlers } from './services/electron/media-permissions'
import { setupSherpawModelAssets } from './services/electron/sherpaw-model-assets'
import { setupTray } from './tray'
import { setupAboutWindowReusable } from './windows/about'
import { setupBeatSync } from './windows/beat-sync'
import { setupCaptionWindowManager } from './windows/caption'
import { setupChatWindowManager } from './windows/chat'
import { isDesktopOverlayEnabled, setupDesktopOverlayWindow } from './windows/desktop-overlay'
import { setupDevtoolsWindow } from './windows/devtools'
import { setupEditorWindowManager } from './windows/editor'
import { setupInlayWindowReusable } from './windows/inlay'
import { setupMainWindow } from './windows/main'
import { setupNoticeWindowManager } from './windows/notice'
import { setupOnboardingWindowManager } from './windows/onboarding'
import { setupSettingsWindowReusableFunc } from './windows/settings'
import { moveFullscreen } from './windows/shared/fullscreen'
import { setupSpotlightWindowManager } from './windows/spotlight'
import { setupWidgetsWindowManager } from './windows/widgets'
import { setupWorkspaceWindowManager } from './windows/workspace'

// TODO: once we refactored eventa to support window-namespaced contexts,
// we can remove the setMaxListeners call below since eventa will be able to dispatch and
// manage events within eventa's context system.
ipcMain.setMaxListeners(100)

setElectronMainDirname(dirname(fileURLToPath(import.meta.url)))
protocol.registerSchemesAsPrivileged([{
  scheme: 'airi-model',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}, {
  scheme: 'airi-sherpaw',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}])
setGlobalFormat(Format.Pretty)
setGlobalLogLevel(LogLevel.Log)
setupDebugger()
trustSystemCACertificates()

const log = useLogg('main').useGlobalConfig()

const appUserDataPath = env.APP_USER_DATA_PATH?.trim()
if (appUserDataPath) {
  app.setPath('userData', appUserDataPath)
}

// Thanks to [@blurymind](https://github.com/blurymind),
//
// When running Electron on Linux, navigator.gpu.requestAdapter() fails.
// In order to enable WebGPU and process the shaders fast enough, we need the following
// command line switches to be set.
//
// https://github.com/electron/electron/issues/41763#issuecomment-2051725363
// https://github.com/electron/electron/issues/41763#issuecomment-3143338995
if (isLinux) {
  // NOTICE:
  // All enabled features must be joined into a single comma-separated string
  // instead of calling appendSwitch('enable-features', ...) once per feature.
  // Root cause: Chromium's commandLine stores switches by key, so each
  // appendSwitch('enable-features', ...) call overwrites the previous value and
  // only the last feature survives.
  // Source: Chromium base::CommandLine behavior; see
  // https://github.com/electron/electron/issues/41763 for the WebGPU setup this supports.
  // Removal condition: never for the join itself; this block can be deleted once
  // WebGPU works on Linux Electron without manual feature switches.
  const enabledFeatures = [
    'SharedArrayBuffer',
  ]

  app.commandLine.appendSwitch('enable-unsafe-webgpu')

  // The whole app talks to two or three LLM endpoints, all of them reachable directly. A system proxy that rewrites
  // or inspects chat completions therefore costs more than it gives: when it misbehaves the failure arrives as a
  // remote 500 with someone else's traceback inside, which reads like a model outage. Opt out with AIRI_NO_PROXY=1.
  if (process.env.AIRI_NO_PROXY === '1') {
    // `--no-proxy-server` alone is not enough on every platform: a proxy in TUN mode or a rule that matches the
    // process still catches the traffic. The direct proxy server plus a catch-all bypass list covers Chromium's paths.
    app.commandLine.appendSwitch('no-proxy-server')
    app.commandLine.appendSwitch('proxy-server', 'direct://')
    app.commandLine.appendSwitch('proxy-bypass-list', '*')
  }

  // Check explicit command-line switches before falling back to session environment variables.
  // When running with XWayland (e.g. '--ozone-platform=x11'), session variables like WAYLAND_DISPLAY
  // are still inherited from the Wayland desktop, but Chromium uses the explicitly specified Ozone backend.
  // Treat explicit 'auto' as an unresolved platform selection and resolve using session environment variables.
  const isWayland = resolveIsWayland({
    explicitOzonePlatform: app.commandLine.getSwitchValue('ozone-platform'),
    ozonePlatformHint: app.commandLine.getSwitchValue('ozone-platform-hint'),
    env,
  })

  if (isWayland) {
    enabledFeatures.push('GlobalShortcutsPortal', 'UseOzonePlatform', 'WaylandWindowDecorations')
    if (!app.commandLine.hasSwitch('ozone-platform-hint')) {
      app.commandLine.appendSwitch('ozone-platform-hint', 'auto')
    }
  }
  else {
    // NOTICE:
    // Vulkan must only be enabled on non-Wayland sessions, otherwise GPU
    // initialization fails or rendering glitches appear.
    // Root cause: Vulkan is incompatible with '--ozone-platform=wayland' in
    // Chromium's surface factory; the Wayland Ozone backend cannot present
    // Vulkan surfaces.
    // Source: Chromium Ozone/Wayland surface factory; workaround tracked via
    // https://github.com/electron/electron/issues/41763 (WebGPU on Linux).
    // Removal condition: when Chromium/Electron supports Vulkan with the Wayland
    // Ozone backend, drop the isWayland guard and always push 'Vulkan'.
    enabledFeatures.push('Vulkan')
  }

  app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','))
}

// Packaged builds use the bundle icon (`build/icon.icon` or `build/icon.icns`).
// Dev runs use the Electron default icon, so replace it with a marked dev icon.
if (is.dev)
  app.dock?.setIcon(devIcon)
electronApp.setAppUserModelId('ai.moeru.airi')

// Track the real user-facing AIRI window because the process also owns hidden utility windows.
// The second-instance handler should restore the main UI instead of accidentally surfacing internals.
let userFacingMainWindow: BrowserWindow | undefined
let settingsWindowManager: SettingsWindowManager | undefined
let workspaceWindowManager: WorkspaceWindowManager | undefined
/** The fullscreen mode that the user chose, as the main window page reports it. */
let fullscreenMode: FullscreenMode = 'off'
/** Shows a surface in the fullscreen mode of the main window, and returns `false` unless the mode is `single-window`. */
let openFullscreenInMainWindow: ((surface: FullscreenSurfaceId, route?: string) => boolean) | undefined
/** The main window as a place of the fullscreen mode, once it exists. */
let mainWindowPlace: FullscreenPlace | undefined
/** Keeps the main window above the others, for the window of the `multi-window` mode that covers the screen under it. */
let keepMainWindowAbove: ((above: boolean) => void) | undefined
let extensionManagementWebContentsId: number | undefined

/** Opens settings where the fullscreen mode says: in the main window, in the window of the `multi-window` mode, or in the settings window. */
async function openSettings(route?: string) {
  if (openFullscreenInMainWindow?.('settings', route))
    return
  if (fullscreenMode === 'multi-window' && workspaceWindowManager) {
    await workspaceWindowManager.open('settings', route)
    return
  }
  await settingsWindowManager?.openWindow(route)
}

/** The settings window as a place of the fullscreen mode. It shows settings while the mode is off. */
const settingsWindowPlace: FullscreenPlace = {
  pack: async () => {
    const route = settingsWindowManager?.shownRoute()
    return route ? { surface: 'settings', surfaces: [{ id: 'settings', state: route }] } : undefined
  },
  close: async () => {
    settingsWindowManager?.closeWindow()
    return true
  },
  // Settings carry the route that shows. The settings window shows only settings, so other surfaces stay behind.
  open: async (pack) => {
    const settings = pack.surfaces.find(entry => entry.id === 'settings')
    if (settings)
      await settingsWindowManager?.openWindow(typeof settings.state === 'string' ? settings.state : undefined)
  },
}

/** The move in progress. Each change of the window mode waits for the move before it, so two moves never interleave. */
let fullscreenMove: Promise<void> = Promise.resolve()

/** The place where the fullscreen mode shows in a mode. */
function placeOf(mode: FullscreenMode): FullscreenPlace | undefined {
  if (mode === 'single-window')
    return mainWindowPlace
  if (mode === 'multi-window')
    return workspaceWindowManager?.place
  return settingsWindowPlace
}

/** Shows the chat in the fullscreen mode, in the window that the mode names. */
async function openFullscreenChat() {
  if (fullscreenMode === 'multi-window')
    await workspaceWindowManager?.open('chat')
  else
    openFullscreenInMainWindow?.('chat')
}

/** Lets only the window that shows the settings interface manage extensions, until that window closes. */
function trackExtensionManagementWindow(window: BrowserWindow) {
  const webContentsId = window.webContents.id
  extensionManagementWebContentsId = webContentsId
  window.once('closed', () => {
    if (extensionManagementWebContentsId === webContentsId)
      extensionManagementWebContentsId = undefined
  })
}
const shouldStartMainProcess = installSingleInstanceGuard({ app, getWindow: () => userFacingMainWindow })

if (shouldStartMainProcess) {
  initScreenCaptureForMain()
}

// The turn's cost lines ([budget], [memory], [prompt], [tools]) exist only in a renderer console, and the turn runs
// in whichever window hosts the chat. Registered before any window exists, so the first one is covered too.
app.on('web-contents-created', (_event, contents) => forwardRendererConsole(contents))

let fileLogger: FileLoggerHandle = nullFileLoggerHandle
let skipFileLogging = false

app.whenReady().then(async () => {
  if (!shouldStartMainProcess) {
    return
  }

  setupSherpawModelAssetsProtocol(getRendererRoot)
  setupSherpawModelAssets(createContext(ipcMain).context)
  setupPermissionHandlers(session.defaultSession, hasSelectedScreenCaptureSource, isCameraCaptureAuthorized)

  // The companion's helper: a real MCP server, seeded into mcp.json before the first window loads,
  // because the renderer lists MCP tools once, early. A `helper` entry the human wrote is never replaced.
  if (env.AIRI_HELPER_MCP) {
    await ensureHelperServer({
      serverPath: env.AIRI_HELPER_MCP,
      notesPath: env.AIRI_HELPER_NOTES,
      city: env.AIRI_WORLD_CITY,
      nodeBinary: env.AIRI_NODE_BIN,
    })
      .then(outcome => console.info('[helper]', outcome.status, outcome.reason ?? outcome.configPath))
      .catch(error => console.warn('[helper] could not seed mcp.json:', error))
  }

  // Initialize file logger and register the hook
  fileLogger = await setupFileLogger()

  // Register the global hook for file logging
  setGlobalHookPostLog((_, formatted) => {
    if (skipFileLogging || fileLogger.logFileFd === null)
      return
    void fileLogger.appendLog(formatted)
  })

  injeca.setLogger(createLoggLogger(useLogg('injeca').useGlobalConfig()))
  injeca.getContainer().logging = true

  const appConfig = injeca.provide('configs:app', () => createGlobalAppConfig())
  const artistryConfig = injeca.provide('configs:artistry', () => createArtistryConfig())
  const ioTraceRecordingConfig = injeca.provide('configs:io-trace-recording', () => createIOTraceRecordingConfig())
  const ioTraceHubConfig = injeca.provide('configs:io-trace-hub', () => createIOTraceHubConfig())
  const electronApp = injeca.provide('host:electron:app', () => app)
  const autoUpdater = injeca.provide('services:auto-updater', {
    dependsOn: { appConfig },
    build: ({ dependsOn }) => setupAutoUpdater({
      enabled: !isExternallyUpdatedInstall(),
      getStoredUpdateLane: () => dependsOn.appConfig.get()?.updateChannel,
      setStoredUpdateLane: (lane) => {
        const currentConfig = dependsOn.appConfig.get()
        dependsOn.appConfig.update({
          ...currentConfig,
          updateChannel: lane,
        })
      },
    }),
  })

  const i18n = injeca.provide('libs:i18n', {
    dependsOn: { appConfig },
    // Translated locales hold only the strings that are translated, so a missing
    // key shows English, as it does in the renderers.
    build: ({ dependsOn }) => createI18n({ messages, locale: dependsOn.appConfig.get()?.language, fallbackLocale: 'en' }),
  })

  const serverChannel = injeca.provide('modules:channel-server', {
    dependsOn: { app: electronApp },
    build: async ({ on }) => setupServerChannel({ on }),
  })

  const airiHttpServer = injeca.provide('modules:airi-http-server', {
    build: async ({ on }) => {
      const server = setupBuiltInServer({ servers: [createBrainService()] })
      on('start', async () => {
        try {
          await server.start()
        }
        catch (error) {
          log.withError(error).error('Failed to start AIRI built-in HTTP servers')
        }
      })
      on('stop', () => server.stop())
      return server
    },
  })

  const godotStageManager = injeca.provide('modules:godot-stage-manager', {
    build: async () => setupGodotStageManager(),
  })

  const appleSpeechTranscription = injeca.provide('modules:apple-speech-transcription', {
    build: ({ on }) => setupAppleSpeechTranscriptionService({ on }),
  })

  const appleVision = injeca.provide('modules:apple-vision', {
    build: ({ on }) => setupAppleVisionService({ on }),
  })

  const mcpManager = injeca.provide('modules:mcp-manager', {
    build: async () => setupMcpManager(),
  })

  const ioTraceHub = injeca.provide('services:io-trace-hub', {
    dependsOn: { config: ioTraceHubConfig },
    build: ({ dependsOn, on }) => {
      const hub = new IOTraceHub({
        getStoredCollecting: () => dependsOn.config.get()?.collecting ?? false,
        setStoredCollecting: collecting => dependsOn.config.update({ collecting }),
      })
      const unregister = registerIOTraceHub(hub)
      on('stop', unregister)
      return hub
    },
  })

  const ioTraceRecording = injeca.provide('services:io-trace-recording', {
    dependsOn: { config: ioTraceRecordingConfig, hub: ioTraceHub },
    build: ({ dependsOn, on }) => {
      const service = new IOTraceRecordingService({
        directory: join(app.getPath('userData'), 'io-traces'),
        getStoredEnabled: () => dependsOn.config.get()?.enabled ?? false,
        setStoredEnabled: enabled => dependsOn.config.update({ enabled }),
        sensitivityOf: dependsOn.hub.collector.sensitivityOf,
      })
      const stopFlightDumps = dependsOn.hub.onFlightDump((dump) => {
        service.writeFlightDump(dump).catch(error => log.withError(error).error('Failed to write trace flight dump'))
      })
      const stopRecording = recordHubRecords(dependsOn.hub, service, error => log.withError(error).error('Failed to record trace record'))
      on('start', async () => {
        try {
          await service.restore()
        }
        catch (error) {
          log.withError(error).error('Failed to restore IO trace recording')
        }
      })
      // injeca runs the stop hooks of one service in reverse order, so one hook keeps this order:
      // stop the record feeds, then dispose the service.
      on('stop', () => {
        stopRecording()
        stopFlightDumps()
        return service.dispose()
      })
      return service
    },
  })

  const widgetsManager = injeca.provide('windows:widgets', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupWidgetsWindowManager(dependsOn),
  })

  const pluginHost = injeca.provide('modules:plugin-host', {
    dependsOn: { serverChannel, widgetsManager },
    build: ({ dependsOn }) => setupExtensionHost({
      ...dependsOn,
      getExtensionManagementWebContentsId: () => extensionManagementWebContentsId,
    }),
  })

  const globalShortcut = injeca.provide('services:global-shortcut', () => setupGlobalShortcutService())

  // Beat Sync uses a background renderer because Web Audio processing needs a DOM runtime.
  const beatSync = injeca.provide('windows:beat-sync', () => setupBeatSync())

  const devtoolsMarkdownStressWindow = injeca.provide('windows:devtools:markdown-stress', () => setupDevtoolsWindow())

  const onboardingWindowManager = injeca.provide('windows:onboarding', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupOnboardingWindowManager(dependsOn),
  })

  const noticeWindow = injeca.provide('windows:notice', {
    dependsOn: { i18n, serverChannel },
    build: ({ dependsOn }) => setupNoticeWindowManager(dependsOn),
  })

  const aboutWindow = injeca.provide('windows:about', {
    dependsOn: { autoUpdater, i18n, serverChannel },
    build: ({ dependsOn }) => setupAboutWindowReusable(dependsOn),
  })
  const inlayWindow = injeca.provide('windows:inlay', {
    dependsOn: { i18n, serverChannel, globalShortcut },
    build: ({ dependsOn }) => setupInlayWindowReusable(dependsOn),
  })

  const chatWindow = injeca.provide('windows:chat', {
    dependsOn: { widgetsManager, serverChannel, mcpManager, i18n },
    build: ({ dependsOn }) => setupChatWindowManager({
      ...dependsOn,
      getMainWindow: () => userFacingMainWindow,
      // NOTICE:
      // Settings, the main window, and the fullscreen window depend on Chat
      // through injeca, so Chat cannot depend on them. They exist before any
      // window takes input, so Chat resolves them lazily.
      // Removal condition: none of them depends on Chat.
      openSettingsWindow: openSettings,
      openFullscreenChat,
    }),
  })

  const spotlightWindow = injeca.provide('windows:spotlight', {
    dependsOn: { serverChannel, i18n, chatWindow, globalShortcut, appConfig },
    build: ({ dependsOn }) => setupSpotlightWindowManager(dependsOn),
  })

  const editorWindow = injeca.provide('windows:editor', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupEditorWindowManager(dependsOn),
  })

  const settingsWindow = injeca.provide('windows:settings', {
    dependsOn: { widgetsManager, beatSync, autoUpdater, devtoolsWindow: devtoolsMarkdownStressWindow, editorWindow, serverChannel, godotStageManager, mcpManager, i18n, globalShortcut, spotlightWindow, ioTraceRecording },
    build: async ({ dependsOn }) => {
      settingsWindowManager = setupSettingsWindowReusableFunc({
        ...dependsOn,
        getMainWindow: () => userFacingMainWindow,
        onWindowCreated: trackExtensionManagementWindow,
      })
      // Every settings entry point asks this manager, so the fullscreen mode decides here where settings open.
      return { ...settingsWindowManager, openWindow: openSettings }
    },
  })

  const workspaceWindow = injeca.provide('windows:workspace', {
    dependsOn: { chatWindow, widgetsManager, autoUpdater, devtoolsWindow: devtoolsMarkdownStressWindow, editorWindow, serverChannel, godotStageManager, mcpManager, i18n, globalShortcut, spotlightWindow, ioTraceRecording },
    build: ({ dependsOn }) => {
      workspaceWindowManager = setupWorkspaceWindowManager({
        ...dependsOn,
        getMainWindow: () => userFacingMainWindow,
        isActive: () => fullscreenMode === 'multi-window',
        openSettings,
        onWindowCreated: trackExtensionManagementWindow,
        // The window covers the screen, so the main window stays above it and the character stays in view.
        onOpenChange: open => keepMainWindowAbove?.(open),
      })
      return workspaceWindowManager
    },
  })

  const mainWindow = injeca.provide('windows:main', {
    dependsOn: { editorWindow, settingsWindow, workspaceWindow, chatWindow, widgetsManager, noticeWindow, beatSync, autoUpdater, serverChannel, godotStageManager, mcpManager, i18n, onboardingWindowManager, inlayWindow, appleSpeechTranscription, appleVision, ioTraceRecording, globalShortcut, spotlightWindow, devtoolsWindow: devtoolsMarkdownStressWindow },
    build: async ({ dependsOn }) => setupMainWindow({
      ...dependsOn,
      onWindowCreated: (window) => {
        userFacingMainWindow = window
      },
      onFullscreenOpener: (open) => {
        openFullscreenInMainWindow = open
      },
      // The plugin host lets only the settings interface manage extensions. Settings show in the fullscreen mode of
      // the main window, so while it lasts, that interface is the main window.
      // Settings can already show in another window when the main window leaves the mode. That window keeps the role.
      onFullscreenChange: (active) => {
        const mainWindowId = userFacingMainWindow?.webContents.id
        if (active)
          extensionManagementWebContentsId = mainWindowId
        else if (extensionManagementWebContentsId === mainWindowId)
          extensionManagementWebContentsId = undefined
      },
      onKeepAbove: (keepAbove) => {
        keepMainWindowAbove = keepAbove
      },
      onFullscreenPlace: (place) => {
        mainWindowPlace = place
      },
      // What the mode shows moves to the place of the new mode, with every surface and its state.
      onFullscreenModeChange: (mode, previous) => {
        fullscreenMode = mode
        fullscreenMove = fullscreenMove
          .then(() => moveFullscreen(placeOf(previous), placeOf(mode)))
          .catch(error => log.withError(error).error('Failed to move the fullscreen mode to the new window mode'))
      },
    }),
  })

  const captionWindow = injeca.provide('windows:caption', {
    dependsOn: { mainWindow, serverChannel, i18n },
    build: async ({ dependsOn }) => setupCaptionWindowManager(dependsOn),
  })

  const tray = injeca.provide('app:tray', {
    dependsOn: { mainWindow, settingsWindow, captionWindow, widgetsWindow: widgetsManager, serverChannel, beatSyncBgWindow: beatSync, aboutWindow, inlayWindow, i18n, appConfig },
    build: async ({ dependsOn }) => setupTray(dependsOn),
  })

  // Desktop grounding overlay — gated by AIRI_DESKTOP_OVERLAY=1
  // injeca.start() builds every registered service, so the overlay needs no consumer.
  if (isDesktopOverlayEnabled()) {
    injeca.provide('windows:desktop-overlay', {
      dependsOn: { mcpManager, serverChannel, i18n },
      build: async ({ dependsOn }) => setupDesktopOverlayWindow(dependsOn),
    })
  }

  injeca.invoke({
    dependsOn: { mainWindow, tray, serverChannel, airiHttpServer, godotStageManager, pluginHost, mcpManager, onboardingWindow: onboardingWindowManager, widgetsWindow: widgetsManager, spotlightWindow, artistryConfig, chatWindow, i18n },
    callback: async (deps) => {
      const { context } = createContext(ipcMain)
      setupComputerUse(context)
      setupQqBridge(context)
      setupScreenLook(context)
      setupCameraLook(context)
      // What the desktop looks like, for the read-only snapshot tool. The renderer cannot read the
      // window list itself, so the host captures and the renderer decides what to show the model.
      setupDesktopSnapshot(context)
  // Memory retrieval keeps the embedding key in this process; the renderer only ranks.
  setupMemoryEmbed(context)
  // Her room: a static page on loopback, rendering whatever the clock and the game know.
  // The farm mod's MCP server, when the game is running: she is not in the room, she is out.
  setupFarm()
  // The room window is offline, but the loopback server stays on by default: the pet's
  // Live2D avatar and the farm presence read its snapshot and URL. To turn the server off
  // too, change `!== '0'` below to `=== '1'`.
  if (process.env.AIRI_ROOM_ENABLED !== '0') {
    setupRoom().catch((error) => {
      console.warn('[room] the room could not be started', error)
    })
  }
  // The pet that walks along the bottom of the screen; off unless AIRI_PET_ROAM=1.
  setupPetWindow({ openChat: () => deps.chatWindow.open(), openSettings, serverChannel: deps.serverChannel, i18n: deps.i18n }).catch((error) => {
    console.warn('[pet] the desktop pet could not be shown', error)
  })
  setupUsageLedger(context)
  setupDshWatch(context)
  setupQuietSwitch()

      // Open the chat next to the stage so voice can be exercised by hand: QQ_CHAT_DEMO=1 at launch.
      // The page reports its mounted surfaces after load, so the request waits for it.
      if (process.env.QQ_CHAT_DEMO === '1') {
        setTimeout(() => {
          void deps.chatWindow.open().catch(() => {})
        }, 12_000)
      }
      // Preview the read-only QQ panel without an LLM turn: QQ_PANEL_DEMO=1 at launch.
      // Push first, always: openWindow alone shows an empty window that waits for widget data forever.
      // One window now: QQ is a view inside the shell, not a panel of its own. The panelless
      // route is tried first so attention clicks never spawn a second window.
      const showShellView = (view: 'home' | 'her' | 'qq') => {
        const target = BrowserWindow.getAllWindows()
          .find(window => window.webContents.getURL().includes('fullscreen-host=main-window'))
        if (!target)
          return false
        if (target.isMinimized())
          target.restore()
        target.show()
        target.focus()
        target.webContents.send('shell:view', view)
        return true
      }
      const openQqPanel = async () => {
        if (showShellView('qq'))
          return
        await deps.widgetsWindow.pushWidget({
          id: 'qq-panel',
          componentName: 'qq',
          componentProps: {},
          size: 'm',
          windowSize: { width: 980, height: 720, minWidth: 640, minHeight: 480 },
        })
      }
      if (process.env.QQ_PANEL_DEMO === '1')
        await openQqPanel()

      // Preview the usage ledger without an LLM turn: USAGE_PANEL_DEMO=1 at launch.
      if (process.env.USAGE_PANEL_DEMO === '1') {
        await deps.widgetsWindow.pushWidget({
          id: 'usage-panel',
          componentName: 'usage',
          componentProps: {},
          size: 'm',
          windowSize: { width: 420, height: 560, minWidth: 320, minHeight: 380 },
        })
      }

      // Proactivity: notice QQ messages the human is not answering, without being asked: QQ_WATCH=1.
      if (process.env.QQ_WATCH === '1') {
        try {
          const pollMs = Number(process.env.QQ_WATCH_POLL_MS ?? 45_000)
          const pushAttention = (attention: QqBridgeAttention) => {
            // A raw channel, because main-process emits do not reach the renderer's eventa context here.
            for (const window of BrowserWindow.getAllWindows())
              window.webContents.send(QQ_BRIDGE_ATTENTION_CHANNEL, attention)
          }
          const watcher = startQqWatch({
            client: createQqBridgeClient(resolveClientConfig()),
            emit: pushAttention,
            // A focused AIRI window means the human is here and will read it themselves.
            isHumanPresent: () => BrowserWindow.getAllWindows().some(window => window.isFocused()),
            // The attention itself is pushed to the windows (the badge there), so a system toast
            // is a second, louder copy of the same news. It is opt-in: QQ_NOTIFY_SYSTEM=1.
            notify: ({ title, body }) => {
              if (process.env.QQ_NOTIFY_SYSTEM !== '1')
                return
              if (!Notification.isSupported())
                return
              const notification = new Notification({ title, body })
              notification.on('click', () => {
                void openQqPanel().catch(() => {})
              })
              notification.show()
            },
          }, Number.isFinite(pollMs) && pollMs >= 5_000 ? pollMs : 45_000)
          app.on('before-quit', () => watcher.stop())
          console.info('[qq-watch] watching the QQ bridge for news the human is not answering')
          // Self-test: inject an attention every so often so the notice path can be exercised without
          // waiting for somebody to type in a group. QQ_WATCH_DEMO=1.
          if (process.env.QQ_WATCH_DEMO === '1') {
            setInterval(() => {
              pushAttention({
                key: 'group:0',
                label: '自测群',
                count: 1,
                at: Date.now(),
                preview: '有人刚刚说了一句（自测注入，不是真实消息）',
              })
              console.info('[qq-watch] demo attention emitted')
            }, 25_000)
          }
        }
        catch (error) {
          // Without a bridge token the rest of the app still runs; proactivity is the optional part.
          console.warn('[qq-watch] not started:', error)
        }
      }
      setupHomeAssistant(context)
      await setupArtistryBridge({
        widgetsManager: deps.widgetsWindow,
        context,
        artistryConfig: deps.artistryConfig,
      })
    },
  })

  // The update launcher keeps a new bundle only after it reports healthy, and rolls it back otherwise. The updater service
  // reports it when every module has started and the main window has mounted its page.
  let updates: AutoUpdater | undefined
  injeca.invoke({
    dependsOn: { autoUpdater },
    callback: (deps) => {
      updates = deps.autoUpdater
    },
  })

  injeca.start()
    .then(() => updates?.markMainReady())
    .catch(err => log.withError(err).error('Failed to start injeca'))

  // Extra
  openDebugger()

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))

}).catch((err) => {
  log.withError(err).error('Error during app initialization')
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  emitAppWindowAllClosed()

  if (platform !== 'darwin') {
    app.quit()
  }
})

let appExiting = false

// Clean up server and intervals when app quits
async function handleAppExit() {
  if (appExiting)
    return

  appExiting = true

  let exitedNormally = true

  /**
   * Safely execute fn and log any errors that occur, marking the exit as abnormal
   * if an error is caught.
   *
   * @param operation - A verb phrase describing the operation.
   * @param fn - Any function to execute. It can be either sync or async.
   * @returns A promise that resolves when the operation is complete.
   */
  async function logIfError(operation: string, fn: () => unknown): Promise<void> {
    try {
      await fn()
    }
    catch (error) {
      exitedNormally = false
      log.withError(error).error(`[app-exit] Failed to ${operation}:`)
    }
  }

  await Promise.all([
    logIfError('execute onAppBeforeQuit hooks', () => emitAppBeforeQuit()),
    logIfError('stop injeca', () => injeca.stop()),
  ])

  // Prevent the global log hook from trying to write to the file after close() is called,
  // which would cause a recursive failure if close() itself throws.
  skipFileLogging = true
  await logIfError('flush file logs', () => fileLogger.close()) // Ensure all logs are flushed

  if (!exitedNormally) {
    app.exit(1)
  }
  else {
    app.quit()
  }
}

process.on('SIGINT', () => handleAppExit())

app.on('before-quit', (event) => {
  if (appExiting)
    return

  event.preventDefault()
  handleAppExit()
})
