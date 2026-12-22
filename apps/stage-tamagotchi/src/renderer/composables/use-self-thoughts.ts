import { costCapDecision, DAILY_COST_CAP_STORAGE_KEY, normalizeDailyCostCapUsd } from '@proj-airi/stage-ui/stores/modules/agent-cost-cap'
import { planThought, composeThoughtPrompt, useSelfThoughtStore } from '@proj-airi/stage-ui/stores/modules/self-thoughts'

import { openWithSurface, ownerLineOf, SURFACE_OPEN_CONTEXT_MS } from './use-surface-opening'

/**
 * Lets the companion start a turn of her own.
 *
 * She lives in a bundle of "answer when asked" machinery: without a user
 * message there is no turn, so a quiet room stays quiet forever. This tick asks
 * `planThought` whether a thought is due — long enough since the last message,
 * nobody busy, window in front, not during quiet hours, under the hourly cap —
 * and if so sends it as a notice. A notice is the one channel the runtime
 * already has for "this is not the owner speaking", so the model can tell a
 * thought of its own from something the owner said.
 *
 * The window check matters: a thought spoken to an empty desk costs a full
 * round of tokens (the system prompt alone is tens of thousands) and reaches
 * nobody.
 */
export interface SelfThoughtOptions {
  /** How often to look at the clock. Cheap: most ticks decide nothing. */
  intervalMs?: number
  /** For tests and for a deliberate one-off. */
  now?: () => number
}

export function useSelfThoughts(options: SelfThoughtOptions = {}) {
  const intervalMs = options.intervalMs ?? 30_000
  const now = options.now ?? (() => Date.now())
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  // Only a change of mind is worth a line: the same reason every 30s drowns the log.
  let lastReason = ''

  // The owner's daily ceiling on autonomous spend, stored as a plain number. An absent or unreadable value reads
  // as undefined so the normalizer applies the default; a thrown localStorage (private mode, etc.) fails open.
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
      const [
        { useChatStore },
        { useChatSessionStore },
        { useConsciousnessStore },
        { useWorldStore },
        { useUsageStore },
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/chat'),
        import('@proj-airi/stage-ui/stores/chat/session-store'),
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/stores/modules/world'),
        import('@proj-airi/stage-ui/stores/usage'),
      ])

      const chat = useChatStore()
      const sessions = useChatSessionStore()
      const thoughts = useSelfThoughtStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId)
        return

      const messages = sessions.getSessionMessagesIfLoaded(sessionId) ?? []
      const last = messages.at(-1)
      const lastMessageAt = last ? (last.completedAt ?? last.createdAt) : undefined
      const lastOwner = [...messages].reverse().find(message => message.role === 'user')
      const lastOwnerMessageAt = lastOwner ? (lastOwner.completedAt ?? lastOwner.createdAt) : undefined

      const decision = planThought({
        now: now(),
        lastMessageAt,
        lastOwnerMessageAt,
        recentThoughts: thoughts.recentThoughts,
        busy: Boolean(chat.sending),
        visible: document.visibilityState === 'visible' && document.hasFocus(),
        hasModel: Boolean(useConsciousnessStore().activeModel),
      }, thoughts.config)

      if (!decision.think) {
        if (decision.reason !== lastReason) {
          lastReason = decision.reason
          console.info('[self-thoughts] staying quiet:', decision.reason)
        }
        return
      }
      lastReason = ''

      // A daily money ceiling on speaking up on her own. The owner's own messages are never capped — this only
      // stops autonomous speech once today's estimated spend reaches the ceiling, and fails open so an unreadable
      // spend or a disabled cap never silences her. The action budget bounds one turn; this bounds the whole day.
      const capUsd = normalizeDailyCostCapUsd(readStoredCostCap())
      const spentUsd = useUsageStore().today.costUsd
      const gate = costCapDecision({ capUsd, spentUsd })
      if (!gate.allowed) {
        const reason = `daily cost cap reached ($${spentUsd.toFixed(4)}/$${capUsd})`
        if (reason !== lastReason) {
          lastReason = reason
          console.info('[self-thoughts] staying quiet:', reason)
        }
        return
      }

      const world = useWorldStore()
      thoughts.noteThought(now())
      console.info('[self-thoughts] speaking up on her own', decision.occasion ?? 'for no reason')
      // Make a sound before the thought arrives. She has been quiet for twenty minutes, so the only thing
      // an opener can acknowledge is the owner's last line; the deep model then says the actual thought.
      // No recent line means no opener, and the tick costs nothing extra.
      const lastOwnerAt = lastOwner ? (lastOwner.completedAt ?? lastOwner.createdAt) : undefined
      await openWithSurface({
        ownerText: lastOwnerAt !== undefined && now() - lastOwnerAt <= SURFACE_OPEN_CONTEXT_MS ? ownerLineOf(lastOwner) : '',
        ownerName: world.ownerName,
        source: 'self',
      })
      await chat.notifyConversation(sessionId, {
        source: 'self',
        text: composeThoughtPrompt({ now: now(), ownerName: world.ownerName, occasion: decision.occasion }),
      })
    }
    catch (error) {
      console.warn('[self-thoughts] the thought did not start:', error)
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
