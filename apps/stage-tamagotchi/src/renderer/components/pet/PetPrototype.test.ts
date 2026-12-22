// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'

import PetPrototype from './PetPrototype.vue'
import { electronStartDraggingWindow, petAttention } from '../../../shared/eventa'

const calls = vi.hoisted(() => ({
  openChat: vi.fn(async () => undefined),
  drag: vi.fn(async () => undefined),
  // Every other invoke (pausing the walk, asking her to speak) lands here, so the drag spy only
  // counts the channel that actually moves the window.
  other: vi.fn(async () => undefined),
}))

vi.mock('@proj-airi/electron-vueuse', () => ({
  useElectronEventaInvoke: () => calls.openChat,
}))

vi.mock('@moeru/eventa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moeru/eventa')>()
  return {
    ...actual,
    defineInvoke: (_context: unknown, definition: unknown) =>
      definition === electronStartDraggingWindow ? calls.drag : calls.other,
  }
})
const handlers = vi.hoisted(() => new Map<unknown, (payload: unknown) => void>())

vi.mock('@moeru/eventa/adapters/electron/renderer', () => ({
  // The component subscribes to the roam phase and to the attention pings, so the fake context
  // records listeners by event definition and the tests fire them by hand.
  createContext: () => ({
    context: {
      on: (definition: unknown, callback: (payload: unknown) => void) => {
        handlers.set(definition, callback)
        return () => handlers.delete(definition)
      },
      emit: () => {},
    },
  }),
}))
Object.defineProperty(window, 'electron', { value: { ipcRenderer: {} }, configurable: true })

describe('PetPrototype', () => {
  it('can be picked up anywhere on the card, but not by its buttons', async () => {
    const root = await mountPet()
    calls.drag.mockClear()

    // A press that stays put is a pat: no drag.
    root.querySelector('.pet-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, screenX: 100, screenY: 100 }))
    root.querySelector('.pet-shell')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await nextTick()
    expect(calls.drag).not.toHaveBeenCalled()

    // A press that travels picks her up.
    root.querySelector('.pet-shell')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, screenX: 100, screenY: 100 }))
    root.querySelector('.pet-shell')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, screenX: 140, screenY: 130 }))
    await nextTick()
    expect(calls.drag).toHaveBeenCalledTimes(1)
  })

  let app: ReturnType<typeof createApp> | undefined
  let host: HTMLElement | undefined

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = undefined
    host = undefined
    calls.openChat.mockClear()
  })

  async function mountPet() {
    host = document.createElement('div')
    document.body.append(host)
    app = createApp({ render: () => h(PetPrototype) })
    app.mount(host)
    await nextTick()
    return host
  }

  /** Nothing but her is on screen now: the buttons live in a right-click menu. */
  async function openMenu(root: HTMLElement) {
    root.querySelector('.pet-shell')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    await nextTick()
  }

  it('shows nothing but the pet until the menu is summoned', async () => {
    const root = await mountPet()
    expect(root.querySelector('.pet-menu')).toBeNull()
    expect(root.querySelector('.pet-actions')).toBeNull()
    // No decoration of mine: the halo and the floating bob are gone.
    expect(root.querySelector('.halo')).toBeNull()
    await openMenu(root)
    expect(root.querySelectorAll('.pet-menu button').length).toBeGreaterThan(3)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(root.querySelector('.pet-menu')).toBeNull()
  })

  it('shows touch feedback and updates the bubble', async () => {
    const root = await mountPet()
    root.querySelector('.pet-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, screenX: 10, screenY: 10 }))
    root.querySelector('.pet-shell')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await nextTick()
    expect(root.textContent).toContain('被你发现啦。')
    expect(root.querySelector('.pet-stage')?.classList.contains('mood-happy')).toBe(true)
  })

  it('shows choices, transitions on choice, and clears the choices', async () => {
    const root = await mountPet()
    await openMenu(root)
    root.querySelector<HTMLButtonElement>('[aria-label="打开互动选项"]')!.click()
    await nextTick()
    expect(root.querySelectorAll('.choices button')).toHaveLength(3)
    root.querySelector<HTMLButtonElement>('.choices button:nth-child(2)')!.click()
    await nextTick()
    expect(root.textContent).toContain('好呀，我们一起安静一会儿。')
    expect(root.querySelector('.choices')).toBeNull()
  })

  it('opens and closes the input without leaving a stale question', async () => {
    const root = await mountPet()
    await openMenu(root)
    root.querySelector<HTMLButtonElement>('[aria-label="输入消息"]')!.click()
    await nextTick()
    expect(root.querySelector('input[aria-label="输入消息"]')).not.toBeNull()
    expect(root.textContent).toContain('想告诉我什么？')
    await openMenu(root)
    root.querySelector<HTMLButtonElement>('[aria-label="打开互动选项"]')!.click()
    await nextTick()
    expect(root.querySelector('input[aria-label="输入消息"]')).toBeNull()
    expect(root.querySelectorAll('.choices button')).toHaveLength(3)
  })

  it('opens the existing chat window from the chat choice', async () => {
    const root = await mountPet()
    await openMenu(root)
    root.querySelector<HTMLButtonElement>('[aria-label="打开互动选项"]')!.click()
    await nextTick()
    root.querySelector<HTMLButtonElement>('.choices button:first-child')!.click()
    await nextTick()
    expect(calls.openChat).toHaveBeenCalledOnce()
    expect(root.querySelector('.choices')).toBeNull()
  })
  it('looks up when the person leaves for another app, and greets when they come back', async () => {
    const root = await mountPet()
    const fire = (definition: unknown, body: unknown) => {
      const listener = handlers.get(definition) as ((payload: unknown) => void) | undefined
      listener?.({ body })
    }

    fire(petAttention, { kind: 'away' })
    await nextTick()
    await nextTick()
    expect(root.querySelector('video')?.getAttribute('src')).toContain('look-around.webm')

    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    fire(petAttention, { kind: 'back' })
    await nextTick()
    await nextTick()
    expect(root.querySelector('.speech-bubble')?.textContent).toContain('回来啦')
    expect(root.querySelector('video')?.getAttribute('src')).toContain('click-wave.webm')
    random.mockRestore()
  })

})
