import { onScopeDispose } from 'vue'

import { useFarmPresenceStore } from '@proj-airi/stage-ui/stores/modules/farm-presence'
import { useIntervalFn } from '@vueuse/core'

/**
 * Mirrors the main process' room snapshot into the renderer store.
 *
 * 20 seconds is a compromise: the watcher itself polls the game every 15s, and a
 * conversation never needs to-the-second accuracy about where she is. Reading is
 * cheap (one IPC round trip, no file scan in the renderer).
 */
const REFRESH_MS = 20_000

export function useFarmPresenceSync() {
  const store = useFarmPresenceStore()
  let lastLine = ''

  const read = async () => {
    try {
      const snapshot = await (window as any).electron?.ipcRenderer?.invoke('airi:room:snapshot')
      if (!snapshot)
        return
      const game = snapshot.game ?? {}
      store.set({
        playing: snapshot.pose === 'out',
        where: game.where,
        clock: game.clock,
        action: game.action,
        updatedAt: snapshot.at,
      })
      const line = store.line
      if (line !== lastLine) {
        lastLine = line
        console.info(line ? `[farm-presence] ${line}` : '[farm-presence] back in the room')
      }
    }
    catch {
      // A room that is not running yet is not an error worth reporting every 20s.
    }
  }

  void read()
  // `immediate: false` does not mean "skip the first tick": in vueuse it leaves the
  // timer stopped, so the mirror would freeze at whatever the mount-time read saw.
  const { pause } = useIntervalFn(read, REFRESH_MS)
  onScopeDispose(() => pause())
}
