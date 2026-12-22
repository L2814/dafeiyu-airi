import type { ChatDraftHandover, ChatWindowMode } from '../../../shared/eventa'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createChatModeSwitch } from './mode-switch'

type ChatModeSwitch = ReturnType<typeof createChatModeSwitch>

/** The switch under test, which the window doubles need before it exists. */
interface ModeSwitchRef {
  current?: ChatModeSwitch
}

/**
 * A chat window with a composer. Opening it mounts the page one task later,
 * which takes the handed over draft and settles it, as `useChatDraftHandover`
 * does. A page that has mounted does the same when the switch offers a draft.
 *
 * @example
 * const floating = createWindowDouble('floating', modeSwitchRef, { restores: false })
 */
function createWindowDouble(mode: ChatWindowMode, modeSwitchRef: ModeSwitchRef, options: { restores: boolean }) {
  const window = {
    isOpen: false,
    /** `true` from the opening of the window until its page has mounted. */
    mounting: false,
    /** The unsent composer text while the window is open. */
    text: '',
    /** The page takes the draft and reports what happened to it. */
    receive() {
      const draft = modeSwitchRef.current?.takeDraft(mode)
      if (draft && options.restores)
        window.text = draft.text
      modeSwitchRef.current?.settleDraft(mode, !draft || options.restores)
    },
    open: vi.fn(async () => {
      if (window.isOpen)
        return
      window.isOpen = true
      window.mounting = true
      setTimeout(() => {
        window.mounting = false
        window.receive()
      })
    }),
    offerDraft: vi.fn(() => {
      if (window.isOpen && !window.mounting)
        setTimeout(() => window.receive())
    }),
    close: vi.fn(() => {
      window.isOpen = false
      window.mounting = false
      window.text = ''
    }),
    collectDraft: vi.fn(async (): Promise<ChatDraftHandover | undefined> => {
      if (!window.isOpen || !window.text)
        return undefined
      return { sessionId: 'session', text: window.text, attachments: [] }
    }),
  }
  return window
}

/** The double as the switch sees it. `ownsWindow` tells whether the window shows only the chat. */
function asModeWindow(double: ReturnType<typeof createWindowDouble>, ownsWindow: boolean) {
  return {
    ownsWindow,
    isOpen: () => double.isOpen,
    open: double.open,
    offerDraft: double.offerDraft,
    close: double.close,
    collectDraft: double.collectDraft,
  }
}

function setup(options: { floatingRestores: boolean, fullscreenRestores?: boolean }) {
  let mode: ChatWindowMode = 'floating'
  const modeSwitchRef: ModeSwitchRef = {}
  const floating = createWindowDouble('floating', modeSwitchRef, { restores: options.floatingRestores })
  const fullscreen = createWindowDouble('fullscreen', modeSwitchRef, { restores: options.fullscreenRestores ?? true })
  const modeSwitch = createChatModeSwitch({
    getMode: () => mode,
    setMode: next => mode = next,
    // The fullscreen chat shows in a window that shows other surfaces too.
    windows: { floating: asModeWindow(floating, true), fullscreen: asModeWindow(fullscreen, false) },
  })
  modeSwitchRef.current = modeSwitch

  floating.isOpen = true
  floating.text = 'unsent'
  return { floating, fullscreen, modeSwitch, getMode: () => mode }
}

describe('createChatModeSwitch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('carries the draft through a quick fullscreen then floating switch', async () => {
    // ROOT CAUSE:
    //
    // The draft waited in one slot. The fullscreen chat took it, and the
    // floating window that the second switch created found nothing.
    //
    // Each switch now collects the draft from the window it closes.
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true })

    await Promise.all([modeSwitch.switchTo('fullscreen', 'floating'), modeSwitch.switchTo('floating', 'fullscreen')])

    expect(getMode()).toBe('floating')
    expect(fullscreen.isOpen).toBe(false)
    expect(floating.isOpen).toBe(true)
    expect(floating.text).toBe('unsent')
  })

  it('keeps the previous window and its draft when the new window cannot restore it', async () => {
    // ROOT CAUSE:
    //
    // The previous window closed once the new one had loaded, before the new
    // one had restored anything. A restore that failed lost the draft.
    //
    // The previous window now closes only after the new one reports the
    // draft restored. Otherwise the new window closes and the mode goes back.
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true, fullscreenRestores: false })

    await expect(modeSwitch.switchTo('fullscreen', 'floating')).rejects.toThrow('could not restore the draft')

    expect(getMode()).toBe('floating')
    expect(fullscreen.close).toHaveBeenCalled()
    expect(floating.close).not.toHaveBeenCalled()
    expect(floating.text).toBe('unsent')
  })

  it('leaves the open window alone when the mode does not change', async () => {
    // A pin or placement change saves the preferences through the same
    // switch. Treating the open window as the next one would wait for a draft
    // it never settles, and the rollback would then close it.
    const { floating, fullscreen, modeSwitch } = setup({ floatingRestores: true })

    await modeSwitch.switchTo('floating', 'floating')

    expect(floating.collectDraft).not.toHaveBeenCalled()
    expect(floating.open).not.toHaveBeenCalled()
    expect(floating.close).not.toHaveBeenCalled()
    expect(fullscreen.open).not.toHaveBeenCalled()
  })

  it('does not let the window being closed take or settle the draft', async () => {
    const { floating, fullscreen, modeSwitch } = setup({ floatingRestores: true, fullscreenRestores: false })
    // The fullscreen page reloads during the switch and reports like a new page.
    fullscreen.open.mockImplementationOnce(async () => {
      fullscreen.isOpen = true
      setTimeout(() => {
        expect(modeSwitch.takeDraft('floating')).toBeUndefined()
        modeSwitch.settleDraft('floating', true)
        modeSwitch.takeDraft('fullscreen')
        modeSwitch.settleDraft('fullscreen', false)
      })
    })

    await expect(modeSwitch.switchTo('fullscreen', 'floating')).rejects.toThrow('could not restore the draft')

    expect(floating.isOpen).toBe(true)
  })

  it('waits for a slow restore, and gives up on a window that never reports', async () => {
    vi.useFakeTimers()
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true })
    // The new page reports only after the synchronized session arrives.
    fullscreen.open.mockImplementationOnce(async () => {
      fullscreen.isOpen = true
      setTimeout(() => {
        modeSwitch.takeDraft('fullscreen')
        modeSwitch.settleDraft('fullscreen', true)
      }, 5_000)
    })
    const slowSwitch = modeSwitch.switchTo('fullscreen', 'floating')
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(slowSwitch).resolves.toBeUndefined()
    expect(floating.isOpen).toBe(false)

    // A page that never mounts never reports, and it must not hold the queue forever.
    floating.open.mockImplementationOnce(async () => {
      floating.isOpen = true
      floating.mounting = true
    })
    const stuckSwitch = expect(modeSwitch.switchTo('floating', 'fullscreen')).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10_000)
    await stuckSwitch
    expect(getMode()).toBe('fullscreen')
    expect(floating.close).toHaveBeenCalled()
  })

  it('drops the handed over draft once the switch ends', async () => {
    const { modeSwitch } = setup({ floatingRestores: true })

    await modeSwitch.switchTo('fullscreen', 'floating')

    expect(modeSwitch.takeDraft('fullscreen')).toBeUndefined()
  })

  // The fullscreen island shows the chat in any saved mode, and its window shows settings too. Showing the saved mode
  // must not close that window.
  it('closes the other chat windows when it shows the saved mode, and keeps a window that shows more than the chat', async () => {
    const { floating, fullscreen, modeSwitch } = setup({ floatingRestores: true })

    await modeSwitch.switchTo('fullscreen', 'floating')
    floating.isOpen = true
    await modeSwitch.show()

    expect(fullscreen.isOpen).toBe(true)
    expect(floating.isOpen).toBe(false)
  })

  // The fullscreen chat lives in the main window, and a switch treats it like any other chat window.
  it('carries the draft into the fullscreen chat and out to the floating chat', async () => {
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true })

    await modeSwitch.switchTo('fullscreen', 'floating')

    expect(getMode()).toBe('fullscreen')
    expect(fullscreen.text).toBe('unsent')
    expect(floating.isOpen).toBe(false)

    await modeSwitch.switchTo('floating', 'fullscreen')

    expect(getMode()).toBe('floating')
    expect(floating.text).toBe('unsent')
    expect(fullscreen.isOpen).toBe(false)
  })

  it('moves the chat from the window that asks, when that is not the window of the saved mode', async () => {
    // ROOT CAUSE:
    //
    // A switch started from the window of the saved mode. The fullscreen island shows the chat in any saved mode, so
    // choosing the saved mode there did nothing.
    //
    // A switch now starts from the window where the user chose.
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true })
    fullscreen.isOpen = true
    fullscreen.text = 'typed in the fullscreen chat'

    await modeSwitch.switchTo('floating', 'fullscreen')

    expect(getMode()).toBe('floating')
    expect(floating.isOpen).toBe(true)
    expect(floating.text).toBe('typed in the fullscreen chat')
    expect(fullscreen.isOpen).toBe(false)
  })

  it('keeps a window that was open before the switch when it cannot restore the draft', async () => {
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true, fullscreenRestores: false })
    fullscreen.isOpen = true
    fullscreen.text = 'typed in the fullscreen chat'

    await expect(modeSwitch.switchTo('fullscreen', 'floating')).rejects.toThrow('could not restore the draft')

    expect(getMode()).toBe('floating')
    expect(fullscreen.close).not.toHaveBeenCalled()
    expect(fullscreen.isOpen).toBe(true)
    expect(floating.text).toBe('unsent')
  })

  it('closes the window of the mode it leaves, even though that window shows other surfaces', async () => {
    const { floating, fullscreen, modeSwitch, getMode } = setup({ floatingRestores: true })
    fullscreen.isOpen = true
    fullscreen.text = 'typed in the fullscreen chat'

    await modeSwitch.switchTo('floating', 'fullscreen')

    expect(getMode()).toBe('floating')
    expect(floating.text).toBe('typed in the fullscreen chat')
    expect(fullscreen.isOpen).toBe(false)
  })

  it('ignores the report of a take that came before the switch', async () => {
    const { floating, fullscreen, modeSwitch } = setup({ floatingRestores: true })
    fullscreen.isOpen = true
    fullscreen.text = 'typed in the fullscreen chat'
    // The floating page took nothing when it mounted, and that report arrives only now.
    floating.offerDraft.mockImplementationOnce(() => {
      modeSwitch.settleDraft('floating', true)
      setTimeout(() => floating.receive())
    })

    await modeSwitch.switchTo('floating', 'fullscreen')

    expect(floating.text).toBe('typed in the fullscreen chat')
  })
})
