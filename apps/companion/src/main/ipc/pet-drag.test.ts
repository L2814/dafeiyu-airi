import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  cursor: { x: 1000, y: 700 },
  workArea: { x: 0, y: 0, width: 1920, height: 1080 },
}))

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  BrowserWindow: {
    fromWebContents: vi.fn(),
    getAllWindows: () => [],
  },
  screen: {
    getCursorScreenPoint: () => state.cursor,
    getDisplayNearestPoint: () => ({ workArea: state.workArea }),
    getDisplayMatching: () => ({ workArea: state.workArea }),
  },
}))

import { emitTargetOptions, senderWebContents } from './types'
import { attachPetWindowTracking, registerPet, startPetWindowDrag } from './pet'

function createFakePetWindow(initial = { x: 1400, y: 500, width: 420, height: 560 }) {
  let bounds = { ...initial }
  const listeners = new Map<string, Set<(...args: any[]) => void>>()
  return {
    webContents: { id: 42 },
    isDestroyed: () => false,
    getBounds: () => ({ ...bounds }),
    setBounds: vi.fn((next: typeof bounds) => {
      bounds = { ...next }
    }),
    setPosition: vi.fn((x: number, y: number) => {
      bounds = { ...bounds, x, y }
    }),
    setIgnoreMouseEvents: vi.fn(),
    once: vi.fn((ev: string, fn: (...args: any[]) => void) => {
      const set = listeners.get(ev) ?? new Set()
      set.add(fn)
      listeners.set(ev, set)
    }),
    off: vi.fn((ev: string, fn: (...args: any[]) => void) => {
      listeners.get(ev)?.delete(fn)
    }),
    emitEvent(ev: string) {
      for (const fn of [...(listeners.get(ev) ?? [])]) {
        listeners.get(ev)?.delete(fn)
        fn()
      }
    },
  }
}

describe('companion pet drag & eventa envelope helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    state.cursor = { x: 1000, y: 700 }
    state.workArea = { x: 0, y: 0, width: 1920, height: 1080 }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('extracts sender from @moeru/eventa raw.ipcMainEvent.sender and builds emit target options', () => {
    const fakeSender = { id: 99 } as any
    expect(senderWebContents({ raw: { ipcMainEvent: { sender: fakeSender } } })).toBe(fakeSender)
    expect(senderWebContents({ raw: { sender: fakeSender } })).toBe(fakeSender)
    expect(senderWebContents({ raw: {} })).toBeNull()
    expect(emitTargetOptions(fakeSender)).toEqual({ raw: { ipcMainEvent: { sender: fakeSender } } })
  })

  it('moves pet window via setBounds preserving dimensions until drag-hold stops', async () => {
    const handlers = new Map<string, (payload: any, options?: any) => any>()
    const fakePet = createFakePetWindow({ x: 1400, y: 500, width: 420, height: 560 })
    registerPet(
      {
        on: (tag, h) => handlers.set(tag, h),
        emit: vi.fn(),
        window: () => null,
      },
      {
        getPetWindow: () => fakePet as any,
        getMainWindow: () => null,
        showMainWindow: vi.fn(),
      },
    )

    const dragPromise = startPetWindowDrag(fakePet as any)
    state.cursor = { x: 820, y: 580 }
    vi.advanceTimersByTime(20)

    expect(fakePet.setBounds).toHaveBeenCalledWith({
      x: 1220,
      y: 380,
      width: 420,
      height: 560,
    })

    handlers.get('eventa:invoke:pet:drag-hold')?.({ holding: false })
    await dragPromise
    expect(fakePet.off).toHaveBeenCalledWith('blur', expect.any(Function))
    expect(fakePet.off).toHaveBeenCalledWith('closed', expect.any(Function))
  })

  it('never triggers spin or black-face events when cursor circles around visible pet window', () => {
    const fakePet = {
      ...createFakePetWindow({ x: 800, y: 300, width: 420, height: 560 }),
      isVisible: () => true,
      on: vi.fn(),
    }
    const emitted: any[] = []
    attachPetWindowTracking(fakePet as any, {
      on: vi.fn(),
      emit: (_tag, payload) => emitted.push(payload),
      window: () => null,
    })

    const cx = 1010
    const cy = 580
    for (let deg = 0; deg <= 720; deg += 45) {
      const rad = (deg * Math.PI) / 180
      state.cursor = { x: Math.round(cx + Math.cos(rad) * 260), y: Math.round(cy + Math.sin(rad) * 260) }
      vi.advanceTimersByTime(60)
    }

    expect(emitted.length).toBeGreaterThan(5)
    for (const report of emitted) {
      expect(report.spin).toBe(0)
      expect(report.sweep).toBe(0)
    }
    fakePet.emitEvent('closed')
  })
})
