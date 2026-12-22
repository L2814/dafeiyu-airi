import { EMOTION_STORAGE_KEY, useEmotionContractStore } from '@proj-airi/stage-ui/stores/modules/emotion-contract'

/**
 * A slow clock for the emotion contract. Feelings fade on their own even when
 * nothing happens, so the state needs a heartbeat that lets time pass. Kept apart
 * from the store (which stays pure of timers) and registered once at boot, the
 * same shape as the helper clerk's tick.
 *
 * Also bridges windows: the pet window and the main stage are separate renderers
 * sharing one localStorage, so a `storage` event means another window felt
 * something — re-read it so the mood stays one shared state.
 */
export function useEmotionClock(options: { intervalMs?: number } = {}) {
  const intervalMs = options.intervalMs ?? 30_000
  const emotion = useEmotionContractStore()
  const timer = setInterval(() => emotion.tick(), intervalMs)
  const onStorage = (event: StorageEvent) => {
    if (event.key === EMOTION_STORAGE_KEY)
      emotion.reload()
  }
  window.addEventListener('storage', onStorage)
  return {
    stop: () => {
      clearInterval(timer)
      window.removeEventListener('storage', onStorage)
    },
  }
}