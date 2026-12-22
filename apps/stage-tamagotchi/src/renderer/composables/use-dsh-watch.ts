/**
 * Lets her notice that the coding session next door just finished.
 *
 * `/goal`-style proactivity already covers "nobody has said anything in a while"; this is the other
 * half — somebody *was* working, and now they stopped. It is a spoken line, not a chat turn: a notice
 * would cost a full system prompt and put words in her mouth that the model did not write.
 */

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'

import { dshActivity } from '../../shared/eventa'

/** Lines she may say. Short, and about the work rather than about itself. */
export const DSH_FINISHED_LINES = [
  '忙完了？',
  '跑通了吗？',
  '刚才敲得好快。',
] as const

/** At most one remark per this window: a compiler run every minute must not turn into a metronome. */
export const DSH_REMARK_COOLDOWN_MS = 20 * 60_000

export interface DshWatchOptions {
  pollMs?: number
  cooldownMs?: number
  now?: () => number
  /** Injected in tests. */
  line?: () => string
}

export function useDshWatch(options: DshWatchOptions = {}) {
  const pollMs = options.pollMs ?? 6_000
  const cooldownMs = options.cooldownMs ?? DSH_REMARK_COOLDOWN_MS
  const now = options.now ?? (() => Date.now())
  const ask = useElectronEventaInvoke(dshActivity)

  let wasBusy = false
  let lastSaidAt = 0
  let stopped = false
  let timer: ReturnType<typeof setInterval> | undefined

  async function tick() {
    if (stopped)
      return
    let report: { busy: boolean } | undefined
    try {
      report = await ask(undefined as never)
    }
    catch (error) {
      console.warn('[dsh] could not read the session next door', error)
      return
    }
    if (!report)
      return

    const finished = wasBusy && !report.busy
    wasBusy = report.busy
    if (!finished)
      return
    if (now() - lastSaidAt < cooldownMs)
      return
    // A remark said to an empty desk is noise; the point is that somebody is there to hear it.
    if (typeof document !== 'undefined' && (!document.hasFocus() || document.visibilityState !== 'visible')) {
      console.info('[dsh] held back: nobody is looking at the window')
      return
    }

    lastSaidAt = now()
    try {
      const { useSurfaceOpeningVoiceStore } = await import('@proj-airi/stage-ui/stores/modules/surface-opening-voice')
      const index = Math.floor(Math.random() * DSH_FINISHED_LINES.length)
      const line = options.line?.() ?? DSH_FINISHED_LINES[index]
      const outcome = await useSurfaceOpeningVoiceStore().speakEphemeral(line, { source: 'dsh' })
      console.info('[dsh] he stopped working, she said:', line, `(${outcome})`)
    }
    catch (error) {
      console.warn('[dsh] could not say anything about it', error)
    }
  }

  timer = setInterval(() => void tick(), pollMs)
  void tick()

  return {
    stop: () => {
      stopped = true
      if (timer)
        clearInterval(timer)
    },
  }
}
