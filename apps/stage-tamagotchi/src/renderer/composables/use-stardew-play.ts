import { useStardewPlayStore } from '../stores/stardew-play'

/**
 * Heartbeat for the fast Stardew play engine: while a session is active, poll the
 * worker's progress so the stage shows her current action / turn / voice in near
 * real time. The worker itself runs the continuous play loop; this only observes it.
 */
export interface StardewPlayOptions {
  intervalMs?: number
}

export function useStardewPlay(options: StardewPlayOptions = {}) {
  const intervalMs = options.intervalMs ?? 2_000
  let timer: ReturnType<typeof setInterval> | undefined

  async function tick() {
    const store = useStardewPlayStore()
    // Always poll: the worker may be (re)started outside the store, and poll() derives
    // `active` from the worker's real state. Gating here would freeze the badge.
    await store.poll()
  }

  timer = setInterval(() => void tick(), intervalMs)

  return {
    tick,
    stop: () => {
      if (timer)
        clearInterval(timer)
      timer = undefined
    },
  }
}
