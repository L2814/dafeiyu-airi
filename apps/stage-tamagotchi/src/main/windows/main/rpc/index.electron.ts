import type { BrowserWindow, Rectangle } from 'electron'

import type { I18n } from '../../../libs/i18n'
import type { ServerChannel } from '../../../services/airi/channel-server'
import type { GodotStageManager } from '../../../services/airi/godot-stage'
import type { IOTraceRecordingService } from '../../../services/airi/io-trace-recording'
import type { McpManager } from '../../../services/airi/mcp-servers'
import type { AutoUpdater } from '../../../services/electron/auto-updater'
import type { GlobalShortcutService } from '../../../services/electron/global-shortcut'
import type { ChatWindowManager } from '../../chat'
import type { EditorWindowManager } from '../../editor'
import type { NoticeWindowManager } from '../../notice'
import type { OnboardingWindowManager } from '../../onboarding'
import type { SettingsWindowManager } from '../../settings'
import type { WidgetsWindowManager } from '../../widgets'

import { defineInvokeHandler } from '@moeru/eventa'
import { globalShortcut, ipcMain } from 'electron'

import { showWindow } from '../../../libs/electron/focus'

import {
  electronCenterMainWindow,
  electronChatButtonStateChanged,
  electronGetChatButtonState,
  electronMainPageMounted,
  electronOpenChat,
  electronOpenEditor,
  electronOpenInlay,
  electronOpenMainDevtools,
  electronOpenSettings,
  noticeWindowEventa,
} from '../../../../shared/eventa'
import { createWindowContext } from '../../../libs/electron/window-context'
import { createAuthService } from '../../../services/airi/auth'
import { createGodotStageService } from '../../../services/airi/godot-stage'
import { registerIOTraceRecording } from '../../../services/airi/io-trace-recording/register'
import { createMcpServersService } from '../../../services/airi/mcp-servers'
import { createOnboardingService } from '../../../services/airi/onboarding'
import { createWidgetsService } from '../../../services/airi/widgets'
import { createAutoUpdaterService } from '../../../services/electron'
import { setupBaseWindowElectronInvokes } from '../../shared/window'

export async function setupMainWindowElectronInvokes(params: {
  window: BrowserWindow
  editorWindow: EditorWindowManager
  settingsWindow: SettingsWindowManager
  chatWindow: ChatWindowManager
  widgetsManager: WidgetsWindowManager
  noticeWindow: NoticeWindowManager
  autoUpdater: AutoUpdater
  serverChannel: ServerChannel
  godotStageManager: GodotStageManager
  mcpManager: McpManager
  i18n: I18n
  onboardingWindowManager: OnboardingWindowManager
  ioTraceRecording: IOTraceRecordingService
  inlayWindow: () => Promise<BrowserWindow>
  globalShortcut: GlobalShortcutService
  /** Owns the main window's pin, which fullscreen mode overrides. */
  setPinned: (pinned: boolean) => void
  /** Centers the main window on its display, and returns its new bounds. Fullscreen mode centers the bounds it returns to. */
  center: () => Rectangle
}) {
  // TODO: once we refactored eventa to support window-namespaced contexts,
  // we can remove the setMaxListeners call below since eventa will be able to dispatch and
  // manage events within eventa's context system.
  ipcMain.setMaxListeners(0)

  const { context } = createWindowContext(params.window)

  await setupBaseWindowElectronInvokes({ context, window: params.window, serverChannel: params.serverChannel, i18n: params.i18n, setAlwaysOnTop: params.setPinned })
  // The stage renderer owns the voice host, so it registers the Push to Talk hold shortcut and receives its key events.
  params.globalShortcut.registerWindow({ context, window: params.window })
  createWidgetsService({ context, widgetsManager: params.widgetsManager, window: params.window })
  createAutoUpdaterService({ context, window: params.window, service: params.autoUpdater })
  defineInvokeHandler(context, electronMainPageMounted, () => params.autoUpdater.markMainPageMounted())
  createMcpServersService({ context, manager: params.mcpManager })
  createGodotStageService({ context, manager: params.godotStageManager, window: params.window })
  createOnboardingService({ context, onboardingWindowManager: params.onboardingWindowManager, mainWindow: params.window })
  createAuthService({ context, window: params.window })
  const stopIOTraceRecording = registerIOTraceRecording(context, params.ioTraceRecording)
  params.window.once('closed', stopIOTraceRecording)

  defineInvokeHandler(context, electronCenterMainWindow, () => params.center())
  // A frameless window has no title bar buttons, so without these two the only way to get her out
  // of the way is to quit the app — or to move the window, which is not the same thing.
  ipcMain.handle('airi:shell:window-action', (_event, action?: string) => {
    if (params.window.isDestroyed())
      return { ok: false }
    if (action === 'minimize') {
      params.window.minimize()
      return { ok: true, action: 'minimize' }
    }
    if (action === 'hide') {
      // Hidden, not minimized: a minimized window still owns the taskbar button and still shows up in
      // Alt+Tab. She lives in the tray after this, and the shortcut below is the way back.
      params.window.hide()
      return { ok: true, action: 'hide' }
    }
    showWindow(params.window)
    return { ok: true, action: 'show' }
  })

  // A window with no title bar can be hidden by a stray keyboard shortcut; the same shortcut has to
  // bring it back, or hiding is a way to lose her.
  const SHELL_SHORTCUT = 'Control+Alt+H'
  try {
    globalShortcut.register(SHELL_SHORTCUT, () => {
      if (params.window.isDestroyed())
        return
      if (params.window.isVisible() && !params.window.isMinimized())
        params.window.hide()
      else
        showWindow(params.window)
    })
  }
  catch (error) {
    // Another app owns the combination; the buttons still work.
    console.warn('[shell] could not register', SHELL_SHORTCUT, error)
  }
  params.window.once('closed', () => globalShortcut.unregister(SHELL_SHORTCUT))

  defineInvokeHandler(context, electronOpenMainDevtools, () => params.window.webContents.openDevTools({ mode: 'detach' }))
  defineInvokeHandler(context, electronOpenEditor, () => params.editorWindow.openWindow())
  // Speech opens the inlay without focus, so the user can keep working in another app while speaking.
  defineInvokeHandler(context, electronOpenInlay, async () => {
    const inlay = await params.inlayWindow()
    if (!inlay.isDestroyed() && !inlay.isVisible())
      inlay.showInactive()
  })
  defineInvokeHandler(context, electronOpenSettings, payload => params.settingsWindow.openWindow(payload?.route))
  defineInvokeHandler(context, electronOpenChat, () => params.chatWindow.toggle())
  defineInvokeHandler(context, electronGetChatButtonState, () => params.chatWindow.getButtonState())
  const stopChatButtonState = params.chatWindow.onButtonStateChange(state => context.emit(electronChatButtonStateChanged, state))
  params.window.once('closed', stopChatButtonState)
  defineInvokeHandler(context, noticeWindowEventa.openWindow, payload => params.noticeWindow.open(payload))
}
