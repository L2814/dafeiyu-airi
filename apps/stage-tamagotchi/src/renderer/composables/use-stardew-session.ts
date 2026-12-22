import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { costCapDecision, DAILY_COST_CAP_STORAGE_KEY, normalizeDailyCostCapUsd } from '@proj-airi/stage-ui/stores/modules/agent-cost-cap'
import { composePlayPrompt, planSessionTurn, useStardewSessionStore } from '@proj-airi/stage-ui/stores/modules/stardew-session'

import { electronMcpGetRuntimeStatus } from '../../shared/eventa'

/**
 * The outer loop that keeps her playing Stardew Valley.
 *
 * A chat turn ends when the model writes a reply, so a single "go play" turn only
 * buys a handful of actions. This tick is the game's heartbeat: while a play session
 * is active it fires another continuation turn (state → act → state) on a cooldown,
 * yielding to a live owner conversation and bounded by turn/time ceilings and the
 * daily cost cap. It mirrors `useSelfThoughts` — same notice channel, same gates —
 * but driven by an active game session instead of an idle clock.
 */
export interface StardewSessionOptions {
  intervalMs?: number
  now?: () => number
}

const STOP_INTENT = /别玩|不玩|停下|停一下|停止|别种|别钓|stop playing|stop the game/i

export function useStardewSession(options: StardewSessionOptions = {}) {
  const intervalMs = options.intervalMs ?? 5_000
  const now = options.now ?? (() => Date.now())
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastReason = ''
  let disconnectStreak = 0
  const runtimeStatus = useElectronEventaInvoke(electronMcpGetRuntimeStatus)

  function readStoredCostCap(): number | undefined {
    try {
      const raw = globalThis.localStorage?.getItem(DAILY_COST_CAP_STORAGE_KEY)
      if (raw == null)
        return undefined
      const parsed = Number(raw)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    catch {
      return undefined
    }
  }

  async function tick() {
    if (running)
      return
    running = true
    try {
      const session = useStardewSessionStore()
      if (!session.active)
        return

      const [
        { useChatStore },
        { useChatSessionStore },
        { useUsageStore },
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/chat'),
        import('@proj-airi/stage-ui/stores/chat/session-store'),
        import('@proj-airi/stage-ui/stores/usage'),
      ])
      const chat = useChatStore()
      const sessions = useChatSessionStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId)
        return

      const messages = sessions.getSessionMessagesIfLoaded(sessionId) ?? []
      const lastOwner = [...messages].reverse().find(message => message.role === 'user' && !message.notice)
      const ownerLastAt = lastOwner ? (lastOwner.completedAt ?? lastOwner.createdAt) : undefined
      const ownerText = typeof lastOwner?.content === 'string' ? lastOwner.content : ''

      // The owner asking her to stop ends the session outright.
      if (ownerText && STOP_INTENT.test(ownerText) && ownerLastAt !== undefined && now() - ownerLastAt < 60_000) {
        session.stop('主人让你停下')
        return
      }

      let gameConnected = false
      try {
        const status = await runtimeStatus()
        gameConnected = status.servers.some(server => server.name === 'stardew' && server.state === 'running')
        if (!gameConnected)
          console.info('[stardew-session] stardew server not running:', JSON.stringify(status.servers.map(s => ({ name: s.name, state: s.state }))))
      }
      catch (error) {
        console.warn('[stardew-session] runtime status check failed:', error)
        gameConnected = false
      }
      // A single flicker (reconnect, busy game thread) should not end the session;
      // only a sustained disconnect does.
      disconnectStreak = gameConnected ? 0 : disconnectStreak + 1
      const effectivelyConnected = gameConnected || disconnectStreak < 3

      const decision = planSessionTurn({
        active: session.active,
        now: now(),
        startedAt: session.startedAt,
        turnsPlayed: session.turnsPlayed,
        lastTurnAt: session.lastTurnAt,
        busy: Boolean(chat.sending),
        ownerLastAt,
        gameConnected: effectivelyConnected,
      })

      if (decision.stop) {
        session.stop(decision.stop)
        return
      }
      if (!decision.go) {
        if (decision.reason !== lastReason) {
          lastReason = decision.reason
          console.info('[stardew-session] holding:', decision.reason)
        }
        return
      }
      lastReason = ''

      const capUsd = normalizeDailyCostCapUsd(readStoredCostCap())
      const spentUsd = useUsageStore().today.costUsd
      const gate = costCapDecision({ capUsd, spentUsd })
      if (!gate.allowed) {
        session.stop(`今日自主额度已用尽（$${spentUsd.toFixed(4)}/$${capUsd}）`)
        return
      }

      session.noteTurn()
      console.info('[stardew-session] continuation turn', session.turnsPlayed)
      await chat.notifyConversation(sessionId, {
        source: 'stardew-session',
        text: composePlayPrompt(session.turnsPlayed - 1),
      })
    }
    catch (error) {
      console.warn('[stardew-session] continuation did not start:', error)
    }
    finally {
      running = false
    }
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