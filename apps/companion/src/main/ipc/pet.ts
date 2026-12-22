import { app, BrowserWindow, screen } from 'electron'
import { screenGaze } from '../../../../stage-tamagotchi/src/main/windows/pet/gaze'
import {
  type CompanionPetBounds,
  COMPANION_PET_DEFAULT_SIZE,
  COMPANION_PET_LIMITS,
  defaultCompanionPetBounds,
  savePetBoundsNow,
  scaleCompanionPetBounds,
  scheduleSavePetBounds,
  widthCompanionPetBounds,
} from './pet-state'
import { emitTargetOptions, senderWebContents, type IpcApi } from './types'

export interface PetCursorReport {
  x: number
  y: number
  phase: 'walking' | 'resting'
  facing: 1 | -1
  away: boolean
  gaze: { x: number, y: number }
  spin: number
  sweep: number
}

export interface PetControllerOptions {
  getPetWindow: () => BrowserWindow | null
  getMainWindow: () => BrowserWindow | null
  showMainWindow: () => void
  onClickThroughChanged?: () => void
  onBoundsChanged?: (bounds: CompanionPetBounds) => void
}

let petClickThrough = process.env.AIRI_PET_CLICK_THROUGH === '1'
let holdingDrag = false
let dragLoopTimer: ReturnType<typeof setInterval> | null = null
let dragResolve: (() => void) | null = null
const activePollTimers = new Map<number, ReturnType<typeof setInterval>>()
let latestReport: PetCursorReport = {
  x: -1,
  y: -1,
  phase: 'resting',
  facing: -1,
  away: false,
  gaze: { x: 0, y: 0 },
  spin: 0,
  sweep: 0,
}

export function isPetClickThrough(): boolean {
  return petClickThrough
}

export function setPetClickThrough(on: boolean, pet?: BrowserWindow | null): void {
  petClickThrough = on
  if (pet && !pet.isDestroyed())
    pet.setIgnoreMouseEvents(on, { forward: true })
}

let dragCleanup: (() => void) | null = null
let activeDragPet: BrowserWindow | null = null

export function applyPetBoundsSafe(pet: BrowserWindow, next: CompanionPetBounds): void {
  if (pet.isDestroyed())
    return
  const before = pet.getBounds()
  const sizeChanged = next.width !== before.width || next.height !== before.height
  if (sizeChanged) {
    (pet as unknown as { setMinimumSize?: (w: number, h: number) => void }).setMinimumSize?.(
      COMPANION_PET_LIMITS.minWidth,
      COMPANION_PET_LIMITS.minHeight,
    )
    ;(pet as unknown as { setMaximumSize?: (w: number, h: number) => void }).setMaximumSize?.(
      COMPANION_PET_LIMITS.maxWidth,
      COMPANION_PET_LIMITS.maxHeight,
    )
    ;(pet as unknown as { setResizable?: (resizable: boolean) => void }).setResizable?.(true)
  }
  pet.setBounds(next)
  if (sizeChanged)
    (pet as unknown as { setResizable?: (resizable: boolean) => void }).setResizable?.(false)
}

function finishActiveDrag() {
  if (dragLoopTimer) {
    clearInterval(dragLoopTimer)
    dragLoopTimer = null
  }
  if (activeDragPet && !activeDragPet.isDestroyed())
    savePetBoundsNow(activeDragPet.getBounds())
  activeDragPet = null
  dragCleanup?.()
  dragCleanup = null
  const done = dragResolve
  dragResolve = null
  done?.()
}

export function startPetWindowDrag(pet: BrowserWindow): Promise<void> {
  finishActiveDrag()
  if (pet.isDestroyed() || petClickThrough)
    return Promise.resolve()

  const startCursor = screen.getCursorScreenPoint()
  const startBounds = pet.getBounds()
  const startedAt = Date.now()
  activeDragPet = pet
  holdingDrag = true

  return new Promise((resolve) => {
    dragResolve = resolve
    const cancel = () => {
      holdingDrag = false
      finishActiveDrag()
    }
    pet.once('blur', cancel)
    pet.once('closed', cancel)
    dragCleanup = () => {
      if (!pet.isDestroyed()) {
        pet.off('blur', cancel)
        pet.off('closed', cancel)
      }
    }
    dragLoopTimer = setInterval(() => {
      if (pet.isDestroyed() || !holdingDrag || petClickThrough || Date.now() - startedAt > 20_000) {
        cancel()
        return
      }
      const cursor = screen.getCursorScreenPoint()
      const nx = startBounds.x + (cursor.x - startCursor.x)
      const ny = startBounds.y + (cursor.y - startCursor.y)
      const area = screen.getDisplayNearestPoint(cursor).workArea
      const clampedX = Math.max(area.x - Math.round(startBounds.width * 0.5), Math.min(area.x + area.width - Math.round(startBounds.width * 0.5), nx))
      const clampedY = Math.max(area.y - Math.round(startBounds.height * 0.25), Math.min(area.y + area.height - 40, ny))
      const nextBounds = { x: clampedX, y: clampedY, width: startBounds.width, height: startBounds.height }
      // Use setBounds with fixed width/height so Windows fractional DPI scaling does not drift window size.
      pet.setBounds(nextBounds)
      scheduleSavePetBounds(nextBounds, 240)
    }, 16)
  })
}

export function attachPetWindowTracking(pet: BrowserWindow, api?: IpcApi): void {
  const wcId = pet.webContents.id
  const prev = activePollTimers.get(wcId)
  if (prev)
    clearInterval(prev)

  let interactiveNow = !petClickThrough
  pet.setIgnoreMouseEvents(petClickThrough, { forward: true })

  const sampleOnce = () => {
    if (pet.isDestroyed() || !pet.isVisible())
      return
    const cursor = screen.getCursorScreenPoint()
    const bounds = pet.getBounds()
    const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width
      && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height
    const { x: gazeX, y: gazeY, still } = screenGaze({
      cursor,
      workArea: screen.getDisplayMatching(bounds).workArea,
    })
    const gaze = {
      x: still ? 0 : Math.max(-1, Math.min(1, Number(gazeX.toFixed(3)))),
      y: still ? 0 : Math.max(-1, Math.min(1, Number(gazeY.toFixed(3)))),
    }

    const away = !BrowserWindow.getAllWindows().some(w => !w.isDestroyed() && w.isFocused())
    latestReport = {
      x: inside ? cursor.x - bounds.x : -1,
      y: inside ? cursor.y - bounds.y : -1,
      phase: 'resting',
      facing: -1,
      away,
      gaze,
      spin: 0,
      sweep: 0,
    }

    if (petClickThrough) {
      if (interactiveNow) {
        interactiveNow = false
        pet.setIgnoreMouseEvents(true, { forward: true })
      }
    }
    else if ((inside || holdingDrag) && !interactiveNow) {
      interactiveNow = true
      pet.setIgnoreMouseEvents(false)
    }
    else if (!inside && !holdingDrag && interactiveNow) {
      interactiveNow = false
      pet.setIgnoreMouseEvents(true, { forward: true })
    }

    if (api && !pet.isDestroyed())
      api.emit('eventa:event:pet:cursor', latestReport, emitTargetOptions(pet.webContents))
  }

  sampleOnce()
  const ensureTimer = () => {
    if (pet.isDestroyed() || !pet.isVisible() || activePollTimers.has(wcId))
      return
    activePollTimers.set(wcId, setInterval(sampleOnce, 60))
  }
  const stopTimer = () => {
    const t = activePollTimers.get(wcId)
    if (t) {
      clearInterval(t)
      activePollTimers.delete(wcId)
    }
  }
  ensureTimer()
  pet.on('show', () => {
    sampleOnce()
    ensureTimer()
  })
  pet.on('hide', () => {
    stopTimer()
    holdingDrag = false
    finishActiveDrag()
    interactiveNow = false
    if (!pet.isDestroyed())
      pet.setIgnoreMouseEvents(true, { forward: true })
  })
  pet.once('closed', () => {
    stopTimer()
    holdingDrag = false
    finishActiveDrag()
  })
}

export function registerPet(api: IpcApi, options: PetControllerOptions): void {
  const resolvePet = (ipcOptions?: { raw?: unknown }) => {
    const sender = senderWebContents(ipcOptions)
    if (sender) {
      const fromSender = BrowserWindow.fromWebContents(sender)
      if (fromSender && fromSender === options.getPetWindow())
        return fromSender
    }
    return options.getPetWindow()
  }

  api.on('eventa:invoke:pet:cursor-at', (_payload, ipcOptions) => {
    const pet = resolvePet(ipcOptions)
    if (pet && !pet.isDestroyed()) {
      const cursor = screen.getCursorScreenPoint()
      const bounds = pet.getBounds()
      const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width
        && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height
      const { x: gazeX, y: gazeY, still } = screenGaze({
        cursor,
        workArea: screen.getDisplayMatching(bounds).workArea,
      })
      latestReport = {
        ...latestReport,
        x: inside ? cursor.x - bounds.x : -1,
        y: inside ? cursor.y - bounds.y : -1,
        gaze: {
          x: still ? 0 : Math.max(-1, Math.min(1, Number(gazeX.toFixed(3)))),
          y: still ? 0 : Math.max(-1, Math.min(1, Number(gazeY.toFixed(3)))),
        },
      }
    }
    return latestReport
  })

  api.on('eventa:invoke:pet:interactive', (_payload, ipcOptions) => {
    const pet = resolvePet(ipcOptions)
    if (!pet || pet.isDestroyed())
      return
    // Keep pointer-tracking live; click-through is governed cleanly by the tray/env switch
    // so PetPrototype's missing <video> element never disables mouse touches unexpectedly.
    pet.setIgnoreMouseEvents(petClickThrough, { forward: true })
  })

  api.on('eventa:invoke:pet:drag-hold', (payload) => {
    holdingDrag = Boolean(payload?.holding)
    if (!holdingDrag)
      finishActiveDrag()
  })

  api.on('eventa:invoke:pet:resize', (payload, ipcOptions) => {
    const pet = resolvePet(ipcOptions)
    if (!pet || pet.isDestroyed())
      return { width: COMPANION_PET_DEFAULT_SIZE.width, height: COMPANION_PET_DEFAULT_SIZE.height }
    const before = pet.getBounds()
    const workArea = screen.getDisplayMatching(before).workArea
    const after = payload?.resetPosition
      ? defaultCompanionPetBounds(workArea, before)
      : payload?.width !== undefined
        ? widthCompanionPetBounds(before, Number(payload.width), workArea)
        : scaleCompanionPetBounds(before, Number(payload?.factor ?? 1), workArea)
    if (
      after.width !== before.width
      || after.height !== before.height
      || after.x !== before.x
      || after.y !== before.y
    ) {
      applyPetBoundsSafe(pet, after)
    }
    const now = pet.getBounds()
    savePetBoundsNow(now)
    options.onBoundsChanged?.(now)
    return { width: now.width, height: now.height }
  })

  api.on('eventa:invoke:pet:pause-roam', () => undefined)
  api.on('eventa:invoke:pet:set-roam', () => ({ roaming: false }))

  api.on('eventa:invoke:electron:windows:chat:open', () => {
    options.showMainWindow()
    return { ok: true }
  })
  api.on('eventa:invoke:electron:windows:settings:open', () => {
    options.showMainWindow()
    return { ok: true }
  })
  api.on('eventa:invoke:electron:windows:onboarding:open', () => {
    options.showMainWindow()
    return { ok: true }
  })
  api.on('eventa:invoke:electron:windows:inlay:open', () => undefined)

  // Unused directly in companion mode; avoids warning logs when shared pages probe tray/app flags.
  void app
}
