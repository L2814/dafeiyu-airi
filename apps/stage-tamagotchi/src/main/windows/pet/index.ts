/**
 * The transparent desktop-pet window.
 *
 * She walks, and the desktop keeps its clicks: the page samples the silhouette of the current frame
 * and tells the main process whether this point belongs to her, so the window is click-through
 * everywhere else. She stays parked unless `AIRI_PET_ROAM=1` asks her to walk, and
 * `AIRI_PET_NO_ROAM=1` overrides that; `AIRI_PET_CLICK_THROUGH=1` makes her fully untouchable.
 *
 * Dragging: a press that travels picks her up (native click-drag), a press that stays put pets her.
 */

import type { BrowserWindow } from 'electron'

import { defineInvokeHandler } from '@moeru/eventa'

import { env } from 'node:process'

import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow as ElectronBrowserWindow, screen } from 'electron'

import { app } from 'electron'

import { baseUrl, getPreloadPath, getRendererRoot, load, withHashRoute } from '../../libs/electron/location'
import { createWindowContext } from '../../libs/electron/window-context'
import { electronAppQuit, electronOpenChat, electronOpenSettings, electronStartDraggingWindow, petAttention, petCursor, petCursorAt, petDragHold, petInteractive, petPauseRoam, petResize, petSetRoam } from '../../../shared/eventa'
import type { I18n } from '../../libs/i18n'
import type { ServerChannel } from '../../services/airi/channel-server'

import { protectPrivilegedWindowNavigation, setWindowAlwaysOnTop, setupBaseWindowElectronInvokes, transparentWindowConfig } from '../shared/window'
import { watchWindow } from '../shared/window-guard'
import { parseWindowRect, parseForeground, ledgeOf, climbEntry, type ScreenLedge } from './pet-ledge'
import { isPositionOnScreen, positionFilePath, readStoredPosition, writeStoredPosition } from './pet-position'
import { leashBounds } from './pet-roam'
import { resolvePetRoam } from './pet-roam-env'
import { initialRoamState, planStep } from './roam-plan'
import { boundsForWidth, scaleBounds } from './size'
import { setupPetTray } from './tray'
import { angleSwept, screenGaze } from './gaze'

// She is the whole point of this window now, so it is sized like the old stage rather than
// like the little sticker that used to stand here.
export const PET_WINDOW_WIDTH = 420
export const PET_WINDOW_HEIGHT = 560
/** One decision every 40 ms: ~25 moves a second, cheap enough for a background window. */
const TICK_MS = 40
const PET_LEASH = 200
const PET_SPEED = Number.parseInt(env.AIRI_PET_SPEED ?? '', 10) || 3

/**
 * She walks only when asked: `AIRI_PET_ROAM=1` turns walking on, `AIRI_PET_NO_ROAM=1` turns it back
 * off and wins over the other switch, and with neither set she stays parked. `resolvePetRoam` holds
 * the full truth table; this is only the read of `process.env`.
 */
export function isPetRoamEnabled(): boolean {
  return resolvePetRoam(env)
}

let petClickThrough = env.AIRI_PET_CLICK_THROUGH === '1'

export function isPetClickThrough(): boolean {
  return petClickThrough
}

export function setPetClickThrough(on: boolean): void {
  petClickThrough = on
}

/**
 * The page owns the silhouette test: main reports where the pointer is, the renderer answers with
 * `petInteractive` after sampling the alpha of the current frame. Reporting on every tick — not
 * only when the pointer moves — is what gives a resting cursor a verdict too.
 *
 * While the pointer is inside the window the walk waits: a pet that steps out from under the hand
 * reaching for her cannot be grabbed at all.
 */
const lastCursor = new Map<number, { at: number, report: { x: number, y: number, phase: string, gaze?: { x: number, y: number } } }>()
/**
 * Whether the person is working in some other window. It rides on the pulled cursor report because
 * events emitted from a single-window context never reach the renderer.
 */
let personAwayNow = false

function keepClicksOff(pet: BrowserWindow, context: ReturnType<typeof createWindowContext>['context']): void {
  let interactive = false
  // A press that is already being carried never becomes click-through: the drag loop would lose
  // the button and the window would snap back to where it started.
  let holding = false
  // Someone can draw a circle around her from anywhere on the desktop, so this is tracked in
  // screen space around the middle of her window, and handed to the page as a timestamp when a
  // full turn is completed.
  let spinPrevious: { x: number, y: number } | null = null
  let spinPrevCursor: { x: number, y: number } | null = null
  let spinSwept = 0
  let spinMovedAt = 0
  let spinDoneAt = 0
  const timer = setInterval(() => {
    if (pet.isDestroyed())
      return
    const cursor = screen.getCursorScreenPoint()
    const bounds = pet.getBounds()
    const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width
      && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height
    // Sent even when the pointer is elsewhere (-1,-1): the walk phase rides along, and the
    // animation needs it whether or not the person is over the window.
    // Her gaze is measured against the screen, not this window: see gaze.ts for why.
    const { x: gazeX, y: gazeY, still } = screenGaze({
      cursor,
      workArea: screen.getDisplayMatching(bounds).workArea,
    })
    const gaze = {
      x: still ? 0 : Math.max(-1, Math.min(1, Number(gazeX.toFixed(3)))),
      y: still ? 0 : Math.max(-1, Math.min(1, Number(gazeY.toFixed(3)))),
    }
    // A circle counts only when the hand is off her body and around it, the way a person would
    // draw one. Anything closer is a stroke; anything much further is unrelated movement.
    const centerX = bounds.x + bounds.width / 2
    const centerY = bounds.y + bounds.height / 2
    {
      const dx = cursor.x - centerX
      const dy = centerY - cursor.y
      const radius = Math.hypot(dx, dy)
      const near = radius > bounds.width * 0.35 && radius < bounds.width * 4
      const moved = !spinPrevCursor
        || Math.hypot(cursor.x - spinPrevCursor.x, cursor.y - spinPrevCursor.y) > 6
      const nowMs = Date.now()
      if (near && moved) {
        if (spinPrevious && nowMs - spinMovedAt < 900)
          spinSwept += angleSwept(spinPrevious, { x: dx, y: dy })
        else
          spinSwept = 0
        spinPrevious = { x: dx, y: dy }
        spinPrevCursor = { x: cursor.x, y: cursor.y }
        spinMovedAt = nowMs
        if (Math.abs(spinSwept) >= Math.PI) {
          console.info(`[pet] spin swept ${spinSwept.toFixed(2)} rad`)
        }
        if (Math.abs(spinSwept) >= Math.PI * 2) {
          spinSwept = 0
          spinDoneAt = nowMs
        }
      }
      else if (nowMs - spinMovedAt > 1200) {
        spinPrevious = null
        spinPrevCursor = null
        spinSwept = 0
      }
    }
    const report = inside
      ? { x: cursor.x - bounds.x, y: cursor.y - bounds.y, phase: roamPhaseNow, facing: roamFacingNow, away: personAwayNow, gaze, spin: spinDoneAt, sweep: spinSwept }
      : { x: -1, y: -1, phase: roamPhaseNow, facing: roamFacingNow, away: personAwayNow, gaze, spin: spinDoneAt, sweep: spinSwept }
    lastCursor.set(pet.webContents.id, { at: Date.now(), report })
    context.emit(petCursor, report)

    if (isPetClickThrough()) {
      pet.setIgnoreMouseEvents(true, { forward: true })
    }
    else if (inside) {
      roamPausedUntil = Math.max(roamPausedUntil, Date.now() + 700)
      // Coming back in has to take the pointer back. The stage page cannot ask for it: a
      // click-through window never delivers the pointer events that would tell it to.
      if (!isPetClickThrough() && !interactive) {
        interactive = true
        pet.setIgnoreMouseEvents(false)
        console.info('[pet] she takes the mouse')
      }
    }

    if (!isPetClickThrough() && !inside && interactive && !holding) {
      interactive = false
      pet.setIgnoreMouseEvents(true, { forward: true })
      console.info('[pet] clicks pass through to the desktop')
    }
  }, 60)

  defineInvokeHandler(context, petCursorAt, () => lastCursor.get(pet.webContents.id)?.report ?? { x: -1, y: -1, phase: roamPhaseNow, facing: roamFacingNow })

  defineInvokeHandler(context, petDragHold, (payload) => {
    holding = Boolean(payload?.holding)
    if (isPetClickThrough())
      return
    if (holding && !interactive) {
      interactive = true
      pet.setIgnoreMouseEvents(false)
    }
  })

  defineInvokeHandler(context, petInteractive, (payload) => {
    if (isPetClickThrough())
      return
    const on = Boolean(payload?.on)
    if (on === interactive)
      return
    interactive = on
    pet.setIgnoreMouseEvents(!on, { forward: true })
    console.info(on ? '[pet] she takes the mouse' : '[pet] clicks pass through to the desktop')
  })
  pet.once('closed', () => clearInterval(timer))
}

export interface PetWindowActions {
  /**
   * Shows the chat window. The pet asks for "open", never "toggle": the chat is usually already on
   * screen, and toggling it would fold the window the person just asked for.
   */
  openChat: () => Promise<void>
  /**
   * Opens the settings window. The controls island on this stage asks for it, and without a
   * handler in this window the button looks broken because the invoke never resolves.
   */
  openSettings: (route?: string) => Promise<void>
  /** The stage page reads the pointer and the window bounds through these services. */
  serverChannel: ServerChannel
  i18n: I18n
}

let petWindow: BrowserWindow | null = null
let roamTimer: ReturnType<typeof setInterval> | null = null
/** While the pointer holds her, the roam plan must not fight it for the window position. */
let roamPausedUntil = 0
/**
 * Asks Windows for the foreground window's rectangle. Emits `left,top,width,height` on one line and
 * nothing at all when there is no window to stand on.
 */
const LEDGE_PROBE_SCRIPT = [
  'Add-Type -Namespace W -Name U -MemberDefinition @"',
  '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
  '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);',
  'public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '"@',
  '$h = [W.U]::GetForegroundWindow()',
  'if ($h -eq [IntPtr]::Zero) { exit 1 }',
  '$r = New-Object W.U+RECT',
  '[void][W.U]::GetWindowRect($h, [ref]$r)',
  'if ($r.Right -le $r.Left) { exit 1 }',
  '$sb = New-Object System.Text.StringBuilder 256',
  '[void][W.U]::GetWindowText($h, $sb, 256)',
  '"$($h.ToInt64())|$($sb.ToString())"',
  '"$($r.Left),$($r.Top),$($r.Right - $r.Left),$($r.Bottom - $r.Top)"',
].join("\n")

type RoamPhase = 'walking' | 'resting' | 'climbing' | 'descending' | 'watching' | 'perched'
/** What the roam plan is doing right now, piggybacked on the cursor reports. */
let roamPhaseNow: RoamPhase = 'resting'
let roamFacingNow: 1 | -1 = -1

/**
 * The top edge of whatever window the person has in front. `GetForegroundWindow` is the only way to
 * ask Windows this question without a native addon, so a short-lived PowerShell call does it; a
 * probe that fails simply means "no ledge today", never a broken roam loop.
 */
function probeLedge(floorY: number): Promise<ScreenLedge | null> {
  return new Promise((resolve) => {
    let scriptPath = ''
    try {
      // A file keeps the P/Invoke quoting out of the command line entirely.
      scriptPath = join(app.getPath('temp'), 'airi-pet-ledge.ps1')
      writeFileSync(scriptPath, LEDGE_PROBE_SCRIPT, 'utf8')
    }
    catch {
      resolve(null)
      return
    }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], { timeout: 2_500, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve(null)
        return
      }
      const lines = stdout.trim().split(/\r?\n/)
      const rect = parseWindowRect(lines[lines.length - 1] ?? '')
      if (!rect) {
        resolve(null)
        return
      }
      const { workArea } = screen.getPrimaryDisplay()
      const found = ledgeOf(rect, { width: PET_WINDOW_WIDTH, height: PET_WINDOW_HEIGHT }, workArea)
      if (!found || found.y >= floorY - 40) {
        resolve(null)
        return
      }
      resolve(found)
    })
  })
}

/** Just the handle and title of the foreground window: what the attention ping needs. */
function probeForeground(): Promise<{ hwnd: string, title: string } | null> {
  return new Promise((resolve) => {
    let scriptPath = ''
    try {
      scriptPath = join(app.getPath('temp'), 'airi-pet-attention.ps1')
      writeFileSync(scriptPath, LEDGE_PROBE_SCRIPT, 'utf8')
    }
    catch {
      resolve(null)
      return
    }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], { timeout: 2_500, windowsHide: true }, (error, stdout) => {
      resolve(error ? null : parseForeground(stdout))
    })
  })
}

/** The strip of screen the pet may walk along, already shrunk by its own width. */
export function petTrack(workArea: { x: number, y: number, width: number, height: number }) {
  return {
    minX: workArea.x,
    maxX: Math.max(workArea.x, workArea.x + workArea.width - PET_WINDOW_WIDTH),
    floorY: workArea.y + workArea.height - PET_WINDOW_HEIGHT,
  }
}

/**
 * Lets the person drag the window by its own surface. The pet window is frameless and
 * transparent, so a CSS drag region would swallow clicks on the character; the native
 * click-drag plugin moves the window only while the pointer is held down.
 */
async function startNativeDrag(window: BrowserWindow): Promise<void> {
  if (process.platform === 'linux')
    return
  try {
    // Activation is what lets the plugin capture the pointer; without it the drag silently no-ops.
    window.setFocusable(true)
    window.focus()
    // The plugin is a CJS module whose exports are assigned at runtime (`module.exports = require(...)`
    // pointing at a prebuilt .node), so Node's ESM loader cannot infer the named export: destructuring
    // `{ startDrag }` yields undefined and the drag throws a TypeError that the catch below turns into a
    // quiet warning — the window then simply refuses to move. Read it off the module or its default.
    const dragModule = await import('electron-click-drag-plugin') as {
      startDrag?: (handle: Buffer) => void
      default?: { startDrag?: (handle: Buffer) => void }
    }
    const startDrag = dragModule.startDrag ?? dragModule.default?.startDrag
    if (typeof startDrag !== 'function')
      throw new TypeError('electron-click-drag-plugin did not expose startDrag')
    startDrag(window.getNativeWindowHandle())
  }
  catch (error) {
    console.error('[pet] the window could not be dragged', error)
  }
  finally {
    // Hand the keyboard back to whatever the person was typing into.
    if (!window.isDestroyed())
      window.setFocusable(false)
  }
}

export async function setupPetWindow(actions: PetWindowActions): Promise<BrowserWindow | null> {
  const { workArea } = screen.getPrimaryDisplay()
  const track = petTrack(workArea)
  // She sleeps where she was put: the stored spot only matters if that monitor still exists.
  const stored = readStoredPosition(positionFilePath(app.getPath('userData')))
  // A climb can leave her parked on a window's top edge. Starting the day there would look like
  // she is stuck in the sky, so anything within a band of the very top comes back down to the floor.
  if (stored) {
    const area = screen.getPrimaryDisplay().workArea
    if (stored.y < area.y + 80)
      stored.y = area.y + area.height - PET_WINDOW_HEIGHT
  }
  const displays = screen.getAllDisplays().map(display => display.workArea)
  const start = stored && isPositionOnScreen(stored, displays, PET_WINDOW_WIDTH, PET_WINDOW_HEIGHT)
    ? stored
    : { x: track.maxX, y: track.floorY }

  petWindow = new ElectronBrowserWindow({
    ...transparentWindowConfig(),
    width: PET_WINDOW_WIDTH,
    height: PET_WINDOW_HEIGHT,
    x: start.x,
    y: start.y,
    resizable: false,
    // She is a normal window now, not an overlay: an always-on-top window survives Win+D and
    // cannot be pushed aside, which made her something to fight instead of something to have
    // around. Off the top layer she hides with everything else and comes back with it.
    skipTaskbar: false,
    // Focusable is granted for the duration of a drag and revoked right after (see startNativeDrag):
    // the plugin captures the pointer on activation, but a permanently focusable window steals the
    // keyboard focus of whatever the person is typing into.
    // window that refuses focus never receives that capture, so dragging silently did nothing.
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    // Without the shared preload the renderer cannot reach ipcRenderer at all and the app
    // never boots inside this window (it shows an empty page).
    // sandbox: false for the same reason the chat and overlay windows set it — the shared
    // preload is a bundled CJS chunk that a sandboxed preload cannot require.
    webPreferences: { preload: getPreloadPath(), sandbox: false },
  })
  const created = petWindow
  protectPrivilegedWindowNavigation(created)
  const petContext = createWindowContext(created)
  // The stage page this window now shows is upstream's own: it asks main for the cursor, the
  // window bounds and the i18n strings through the same invokes the main window gets. Without
  // them the page still draws her, but she stops following the pointer and the page cannot tell
  // whether the cursor is over her.
  await setupBaseWindowElectronInvokes({
    context: petContext.context,
    window: created,
    serverChannel: actions.serverChannel,
    i18n: actions.i18n,
  })
  created.once('closed', () => petContext.dispose())
  /**
   * She floats above every window, which means a window the person just asked for opens
   * underneath her and the click looks like it did nothing. Step out of the top layer while that
   * window is on screen and climb back on top once it is gone. Watching for "gone" beats waiting
   * for a close event: these windows are reused, so closing is not the only way they leave.
   */
  const yieldTopLayerUntilGone = (fragment: string) => {
    const stillThere = () => ElectronBrowserWindow.getAllWindows().some(win =>
      win !== created && !win.isDestroyed() && win.isVisible() && win.webContents.getURL().includes(fragment))
    created.setAlwaysOnTop(false)
    const timer = setInterval(() => {
      if (stillThere())
        return
      clearInterval(timer)
      created.setAlwaysOnTop(true)
    }, 400)
    created.once('closed', () => clearInterval(timer))
  }
  // The island's quit button went through an invoke only the main window answered, so it was a
  // button that did nothing here.
  defineInvokeHandler(petContext.context, electronAppQuit, () => {
    app.quit()
  })
  defineInvokeHandler(petContext.context, electronOpenChat, async () => {
    await actions.openChat()
    yieldTopLayerUntilGone('#/chat')
  })
  defineInvokeHandler(petContext.context, electronOpenSettings, async (payload) => {
    await actions.openSettings(payload?.route)
    yieldTopLayerUntilGone('#/settings')
  })
  defineInvokeHandler(petContext.context, electronStartDraggingWindow, () => startNativeDrag(created))
  defineInvokeHandler(petContext.context, petResize, (payload) => {
    const before = created.getBounds()
    const after = payload?.width !== undefined
      ? boundsForWidth(before, payload.width)
      : scaleBounds(before, payload?.factor ?? 1)
    if (after.width !== before.width || after.height !== before.height) {
      created.setBounds(after)
      console.info('[pet] resized', `${before.width}x${before.height} -> ${after.width}x${after.height}`)
    }
    const now = created.getBounds()
    return { width: now.width, height: now.height }
  })
  defineInvokeHandler(petContext.context, petPauseRoam, (payload) => {
    roamPausedUntil = Date.now() + (payload?.ms ?? 8_000)
    console.info('[pet] the hand has her; walking waits')
  })
  // She has to be reachable by the mouse, and the desktop is shared with windows that would
  // otherwise cover her: the tray menu's "先躲一会儿" and "总在最前" are what get her out of the
  // way, so being on top is a default that can be turned off rather than a decision taken away.
  setWindowAlwaysOnTop(created, true)
  // Pointer reporting stays active in click-through mode so the renderer can follow the desktop
  // cursor at all screen coordinates. The environment flag controls only native click handling.
  keepClicksOff(created, petContext.context)
  created.setIgnoreMouseEvents(isPetClickThrough(), { forward: true })

  created.on('closed', () => {
    stopRoaming()
    petWindow = null
  })

  await load(
    created,
    withHashRoute(baseUrl(getRendererRoot()), '/', {
      query: {
        // The desktop window is a picture of her on the wallpaper, not a conversation
        // owner (ownsConversation in main.ts excludes desktopWindow). As a leader-only
        // renderer it could win the synced-pinia election and then execute chat turns it
        // is not wired for — the turn stalls forever (sending=true, no prompt completes).
        // Follower-only keeps the main shell as the sole leader that runs turns; this
        // window just mirrors her state, like desktop-overlay does.
        'synced-leader': 'false',
        'desktop-window': '1',
        // Tells the renderer to play the trot loop, so a roaming window at least looks like
        // it is walking instead of sliding across the desktop.
        ...(isPetRoamEnabled() ? { 'pet-roam': '1' } : {}),
      },
    }),
  )
  created.showInactive()

  // She notices where the person went by asking Windows which window is in front — focus events
  // never fire for other applications, and `getFocusedWindow()` says nothing about them.
  let lastForeground = ''
  let probingAttention = false
  const attentionTimer = setInterval(() => {
    if (created.isDestroyed() || probingAttention)
      return
    probingAttention = true
    void probeForeground()
      .then((found) => {
        probingAttention = false
        if (!found || found.hwnd === lastForeground)
          return
        lastForeground = found.hwnd
        const ours = /AIRI|Chat|Widgets|BeatSync|@proj-airi/i.test(found.title)
        const kind = ours ? 'back' : 'away'
        console.info('[pet] the front window is now', found.title || '(untitled)', '=>', kind)
        personAwayNow = kind === 'away'
        petContext.context.emit(petAttention, { kind })
      })
      .catch(() => {
        probingAttention = false
      })
  }, 9_000)
  created.once('closed', () => clearInterval(attentionTimer))

  const positionFile = positionFilePath(app.getPath('userData'))
  const leashFrom = (x: number) => ({ minX: x - PET_LEASH, maxX: x + PET_LEASH })
  const beginRoam = (startAt?: { x: number, y: number } | null) => {
    if (roamTimer)
      return
    const at = startAt ?? { x: created.getBounds().x, y: created.getBounds().y }
    startRoaming(created, (phase) => { roamPhaseNow = phase }, {
      initial: at,
      leash: leashFrom(at.x),
      onMoved: position => writeStoredPosition(positionFile, position),
      // Climbing onto window edges is the one behaviour that genuinely gets in the way, so it
      // stays behind its own switch.
      probeLedge: env.AIRI_PET_CLIMB === '1' ? () => probeLedge(track.floorY) : undefined,
    })
  }
  defineInvokeHandler(petContext.context, petSetRoam, ({ on }) => {
    if (on) {
      beginRoam()
      return { roaming: true }
    }
    stopRoaming()
    roamPhaseNow = 'resting'
    return { roaming: false }
  })
  // No taskbar button, no title bar: off screen means no way back. The guard seats her on a
  // display, or shows her without focus if she turned invisible. A drag counts as busy — the
  // pointer may carry her past an edge and home again.
  const unwatchGuard = watchWindow(created, {
    name: 'pet',
    workAreas: () => screen.getAllDisplays().map(display => display.workArea),
    expectVisible: () => true,
    isBusy: () => created.isFocusable(),
    // The walk writes the position 25 times a second from its own state, so a correction would be
    // undone in 40 ms. Start her walking again from the spot the guard chose instead.
    onCorrected: () => {
      if (!roamTimer)
        return
      stopRoaming()
      beginRoam(created.getBounds())
    },
  })
  created.once('closed', () => unwatchGuard())

  // The tray is the way back from every state she can get herself into — hidden, click-through,
  // or pushed off the side of a display — without restarting the app.
  const disposeTray = setupPetTray(created)
  created.once('closed', () => disposeTray())

  if (isPetRoamEnabled())
    beginRoam(start)
  return created
}

export function getPetWindow(): BrowserWindow | null {
  return petWindow
}

type RoamMode = 'wander' | 'seek' | 'climb' | 'perch' | 'descend'

export interface PetRoamOptions {
  /** Where the person last left her, if that spot still exists. */
  initial?: { x: number, y: number } | null
  /** Horizontal stretch she may walk along; without it she gets the whole desktop. */
  leash?: { minX: number, maxX: number }
  /** Finds a ledge to climb onto; absent means she never leaves the floor. */
  probeLedge?: () => Promise<ScreenLedge | null>
  /** Called with the position to remember, debounced by the caller of the write. */
  onMoved?: (position: { x: number, y: number }) => void
}

/**
 * What she does with her day.
 *
 * The floor is home: she pads along the bottom of the work area, and now and then she walks over to
 * where the pointer is and stands there looking up. Every so often she climbs onto the top edge of
 * the window the person is working in, walks along it, and hops back down. Everything is driven from
 * one 40 ms tick so that the hand-move detector, the click-through pause and the animation phase all
 * see the same position.
 */
export function startRoaming(window: BrowserWindow, onPhase?: (phase: RoamPhase) => void, options: PetRoamOptions = {}): void {
  stopRoaming()

  const { workArea } = screen.getPrimaryDisplay()
  const track = petTrack(workArea)
  // Walking the whole desktop is what makes a pet feel like it is in the way, so the walk is
  // leashed to a stretch around wherever the person put her.
  const leash = options.leash
    ? leashBounds((options.leash.minX + options.leash.maxX) / 2, PET_LEASH, track)
    : { minX: track.minX, maxX: track.maxX }
  const config = {
    speed: PET_SPEED,
    // Long stops read as "the pet is frozen"; a few seconds is enough to look alive.
    dwell: [20, 70] as [number, number],
    turnChance: 0.5,
    bounds: leash,
  }

  let mode: RoamMode = 'wander'
  let state = initialRoamState(options.initial?.x ?? track.maxX, -1)
  let currentY = options.initial?.y ?? track.floorY
  let target: number | null = null
  let targetThenClimb = false
  let ledge: ScreenLedge | null = null
  let climbFromY = currentY
  let climbToY = currentY
  let climbStartedAt = 0
  let modeUntil = 0

  // What we last asked Electron to apply. The window's own position lags a frame behind, so
  // comparing against the plan (not against the window) is what tells a drag apart from our step.
  let lastAppliedX = state.x
  let lastAppliedY = currentY
  let lastLogged = 0
  let lastPhase: RoamPhase = 'resting'
  let watchingUntil = 0
  let perchRestUntil = 0
  let nextClimbAt = Date.now() + 40_000
  let nextGlanceAt = Date.now() + 12_000
  let probing = false
  let lastSavedAt = 0

  const report = (phase: RoamPhase) => {
    if (phase === lastPhase)
      return
    lastPhase = phase
    onPhase?.(phase)
  }

  const settle = () => {
    state = { ...state, walking: false }
    report('resting')
  }

  /** One directed step toward `target`; returns true once she is standing on it. */
  const stepToward = (goal: number): boolean => {
    const distance = goal - state.x
    if (Math.abs(distance) <= 10) {
      state = { ...state, x: goal, walking: false }
      return true
    }
    const facing: 1 | -1 = distance > 0 ? 1 : -1
    const step = Math.min(Math.abs(distance), config.speed)
    state = { ...state, x: state.x + step * facing, facing, walking: true }
    roamFacingNow = facing
    return false
  }

  const beginClimb = (nextLedge: ScreenLedge) => {
    ledge = nextLedge
    climbFromY = currentY
    climbToY = nextLedge.y
    climbStartedAt = Date.now()
    mode = 'climb'
    report('climbing')
  }

  const beginDescent = () => {
    climbFromY = currentY
    climbToY = track.floorY
    climbStartedAt = Date.now()
    mode = 'descend'
    report('descending')
  }

  console.info('[pet] roam plan starts at', Math.round(state.x), 'y', currentY, 'timer', Boolean(roamTimer))
  roamTimer = setInterval(() => {
    if (window.isDestroyed()) {
      stopRoaming()
      return
    }

    const now = Date.now()
    const [windowX, windowY] = window.getPosition()

    // Held in the hand, or the person is working in another window: stand still, and keep the plan
    // anchored where the window actually is so nothing teleports when she is released. While they
    // are away she stays at her spot typing instead of wandering off.
    if (now < roamPausedUntil || personAwayNow) {
      state = { ...state, x: windowX, walking: false }
      currentY = windowY
      lastAppliedX = windowX
      lastAppliedY = windowY
      settle()
      // Standing still is a pose of its own: without this the renderer keeps forcing the trot loop.
      report('resting')
      return
    }

    // Moved by hand between ticks (native drag): adopt the new position instead of overriding it.
    if (Math.abs(windowX - lastAppliedX) > 4 || Math.abs(windowY - lastAppliedY) > 4) {
      state = { ...state, x: windowX, walking: false, wait: 30 }
      currentY = windowY
      lastAppliedX = windowX
      lastAppliedY = windowY
      mode = 'wander'
      ledge = null
      target = null
      settle()
      // A dragged window is a decision: remember it.
      if (now - lastSavedAt > 800) {
        lastSavedAt = now
        options.onMoved?.({ x: windowX, y: windowY })
      }
      return
    }

    if (mode === 'wander') {
      // Now and then: go and stand where the pointer is (but not on top of it).
      if (now > nextGlanceAt) {
        nextGlanceAt = now + 25_000 + Math.random() * 25_000
        const cursor = screen.getCursorScreenPoint()
        const wanted = Math.round(cursor.x - PET_WINDOW_WIDTH / 2)
        if (Math.abs(wanted - state.x) > 120) {
          // Seeking must obey the leash too, or she walks off to the pointer and leaves her patch.
          target = Math.min(Math.max(wanted, config.bounds.minX), config.bounds.maxX)
          targetThenClimb = false
          mode = 'seek'
        }
      }

      // Now and then: climb onto the window the person is working in.
      if (now > nextClimbAt && options.probeLedge && !probing) {
        nextClimbAt = now + 70_000 + Math.random() * 60_000
        probing = true
        void options.probeLedge().then((found) => {
          probing = false
          if (!found)
            return
          ledge = found
          target = climbEntry(found, Math.random)
          targetThenClimb = true
          mode = 'seek'
        }).catch(() => {
          probing = false
        })
      }

      const { state: next, moved } = planStep(state, config)
      state = next
      if (!moved) {
        report(state.walking ? 'walking' : now < watchingUntil ? 'watching' : 'resting')
        return
      }
    }
    else if (mode === 'seek') {
      if (target == null) {
        mode = 'wander'
        return
      }
      const arrived = stepToward(target)
      if (arrived) {
        if (targetThenClimb && ledge) {
          targetThenClimb = false
          beginClimb(ledge)
          lastAppliedX = Math.round(state.x)
          window.setPosition(lastAppliedX, Math.round(climbFromY), false)
          return
        }
        target = null
        mode = 'wander'
        // She walked over to the pointer: stand there and look at them instead of marching off.
        watchingUntil = now + 6_000
        state = { ...state, wait: 150 }
      }
    }
    else if (mode === 'climb' || mode === 'descend') {
      const progress = Math.min(1, (now - climbStartedAt) / 900)
      currentY = Math.round(climbFromY + (climbToY - climbFromY) * progress)
      if (progress >= 1) {
        if (mode === 'climb') {
          mode = 'perch'
          modeUntil = now + 25_000 + Math.random() * 20_000
          // She sits down first and dozes on the ledge before walking along it: a title bar is a
          // narrow place, and standing perfectly still up there reads as a pasted sprite.
          perchRestUntil = now + 5_000 + Math.random() * 4_000
          state = { ...state, walking: false, wait: 120 }
          report('perched')
        }
        else {
          mode = 'wander'
          state = { ...state, walking: true, wait: 0 }
          report('walking')
        }
      }
    }
    else if (mode === 'perch' && now < perchRestUntil) {
      report('perched')
    }
    else if (mode === 'perch') {
      if (!ledge || now > modeUntil) {
        beginDescent()
      }
      else {
        const perch = { ...config, bounds: { minX: ledge.minX, maxX: ledge.maxX } }
        const { state: next } = planStep(state, perch)
        state = next
      }
    }

    lastAppliedX = Math.round(state.x)
    lastAppliedY = Math.round(currentY)
    window.setPosition(lastAppliedX, lastAppliedY, false)

    // Wander turns her own way in planStep, so the facing has to be read every tick, not only
    // when a seek step recomputes it.
    roamFacingNow = state.facing

    if (mode === 'wander' || mode === 'seek' || mode === 'perch')
      report(state.walking ? 'walking' : now < watchingUntil ? 'watching' : 'resting')

    if (now - lastLogged > 5000 || lastLogged === 0) {
      lastLogged = now
      console.info('[pet] roaming', mode, Math.round(state.x), Math.round(currentY), state.walking ? 'walking' : 'resting')
    }
    if (now - lastSavedAt > 5000) {
      lastSavedAt = now
      options.onMoved?.({ x: lastAppliedX, y: lastAppliedY })
    }
  }, TICK_MS)
}

export function stopRoaming(): void {
  if (roamTimer) {
    clearInterval(roamTimer)
    roamTimer = null
  }
}
