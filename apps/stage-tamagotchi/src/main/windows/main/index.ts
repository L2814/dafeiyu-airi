import type { BrowserWindow } from 'electron'

import type { FullscreenMode, FullscreenSurfaceId } from '../../../shared/eventa'
import type { I18n } from '../../libs/i18n'
import type { ServerChannel } from '../../services/airi/channel-server'
import type { GodotStageManager } from '../../services/airi/godot-stage'
import type { IOTraceRecordingService } from '../../services/airi/io-trace-recording'
import type { McpManager } from '../../services/airi/mcp-servers'
import type { AutoUpdater } from '../../services/electron/auto-updater'
import type { GlobalShortcutService } from '../../services/electron/global-shortcut'
import type { ChatWindowManager } from '../chat'
import type { DevtoolsWindowManager } from '../devtools'
import type { EditorWindowManager } from '../editor'
import type { NoticeWindowManager } from '../notice'
import type { OnboardingWindowManager } from '../onboarding'
import type { SettingsWindowManager } from '../settings'
import type { FullscreenPlace } from '../shared/fullscreen'
import type { SpotlightWindowManager } from '../spotlight'
import type { WidgetsWindowManager } from '../widgets'

import { initScreenCaptureForWindow } from '@proj-airi/electron-screen-capture/main'
import { screen } from 'electron'

import { watchWindow } from '../shared/window-guard'

/**
 * The main window of the desktop build.
 *
 * It used to create the legacy `AIRI` stage window (the `/shell` page). That page and that
 * window are gone: the desktop build ships the companion window, and the window services
 * (tray, caption, settings, onboarding) work on it instead.
 *
 * `chatWindow.ensureOpenCodeWindow()` is the one owner of the window: it creates the window,
 * registers the chat services on its Eventa context and loads the `/opencode` page.
 */
export async function setupMainWindow(params: {
  editorWindow: EditorWindowManager
  settingsWindow: SettingsWindowManager
  chatWindow: ChatWindowManager
  widgetsManager: WidgetsWindowManager
  noticeWindow: NoticeWindowManager
  autoUpdater: AutoUpdater
  onWindowCreated?: (window: BrowserWindow) => void
  serverChannel: ServerChannel
  godotStageManager: GodotStageManager
  mcpManager: McpManager
  i18n: I18n
  onboardingWindowManager: OnboardingWindowManager
  ioTraceRecording: IOTraceRecordingService
  globalShortcut: GlobalShortcutService
  inlayWindow: () => Promise<BrowserWindow>
  devtoolsWindow: DevtoolsWindowManager
  spotlightWindow: SpotlightWindowManager
  /**
   * Receives the function that shows a surface in fullscreen mode, for the settings entry points of the app. It
   * returns `false` unless the mode is `single-window`, so the caller opens settings elsewhere.
   */
  onFullscreenOpener?: (open: (surface: FullscreenSurfaceId, route?: string) => boolean) => void
  /** Reports when fullscreen mode starts and ends. */
  onFullscreenChange?: (active: boolean) => void
  /**
   * Reports each time the page tells the fullscreen mode that the user chose, and the mode before it. A fullscreen chat
   * has left a mode that went off by then.
   */
  onFullscreenModeChange?: (mode: FullscreenMode, previous: FullscreenMode) => void
  /** Receives the main window as a place of the fullscreen mode, so the mode can move here and away. */
  onFullscreenPlace?: (place: FullscreenPlace) => void
  /**
   * Receives the function that keeps this window above the others. The window of the `multi-window` mode covers the
   * screen, so it asks for it while it is open, and the character stays in view on the desktop.
   */
  onKeepAbove?: (keepAbove: (above: boolean) => void) => void
}) {
  // The companion window is created and loaded by the chat window manager. Adopting it here
  // keeps a single owner for the window, so the app never shows two of them.
  const window = await params.chatWindow.ensureOpenCodeWindow()

  params.onWindowCreated?.(window)

  // The model can look at what the companion shows.
  initScreenCaptureForWindow(window)

  // Last resort for a window that loses its screen: past an edge, or left on an unplugged monitor.
  // It moves the window back into view and never shows it on its own.
  watchWindow(window, {
    name: 'companion',
    workAreas: () => screen.getAllDisplays().map(display => display.workArea),
    isBusy: () => window.isFullScreen(),
  })

  return window
}
