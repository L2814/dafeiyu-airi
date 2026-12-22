import { createCompanionFarmControl } from '../ipc/games'
import { createQqOnebotService, type QqOnebotStatus } from './qq-onebot'

// The QQ bridge used to live in the stage-tamagotchi main process. It is a single
// long-lived service: it owns the OneBot websocket, the 15s ops/self-test watchdog,
// the proactive and reminder timers, and its own reconnect logic, so exactly one
// instance may exist per app run. Created once when the app is ready, stopped when
// the app really quits (not when the window hides - the tray keeps her alive).
let service: ReturnType<typeof createQqOnebotService> | null = null

export function startQqBridge(): void {
  if (service)
    return
  try {
    // Farm commands (星露谷 status/play/stop/goals/…) are answered by the IPC
    // host: it proxies the brain's game orchestrator and the shared goals board.
    service = createQqOnebotService({ farmControl: createCompanionFarmControl() })
    service.start()
    console.log('[companion] qq-onebot: started')
  }
  catch (error) {
    // A broken config or a missing brain sidecar must never take the shell down:
    // the window and the voice services are still worth having without QQ.
    service = null
    console.error('[companion] qq-onebot: failed to start:', error)
  }
}

export function reloadQqBridge(): void {
  if (!service) {
    startQqBridge()
    return
  }
  try {
    service.reload()
  }
  catch (error) {
    console.error('[companion] qq-onebot: failed to reload:', error)
  }
}

export function getQqBridgeStatus(): QqOnebotStatus {
  return service?.getStatus() ?? { running: false, wsConnected: false, lastEventTs: 0, selfId: 0 }
}

export function stopQqBridge(): void {
  const current = service
  service = null
  if (!current)
    return
  try {
    current.stop()
    console.log('[companion] qq-onebot: stopped')
  }
  catch (error) {
    console.error('[companion] qq-onebot: failed to stop:', error)
  }
}
