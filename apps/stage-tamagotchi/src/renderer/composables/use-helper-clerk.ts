/**
 * The clerk dispatcher: after she has answered the owner, turn a spoken promise
 * into a delegated helper job — and only then.
 *
 * OpenAmika's consent norm is "nothing runs before she speaks". AIRI's tool loop
 * runs inline during a turn, so this is an additive pass that never touches that
 * loop: a cheap periodic tick waits for a finished owner -> reply exchange, makes
 * one metered surface-role call to read what she promised, verifies the promise
 * with a verbatim quote from her own reply, and only then hands the task to the
 * helper agent (the paper doll animates the job). If she already called the helper
 * inline this turn, or the daily cost cap is reached, it stays quiet.
 */
import { costCapDecision, DAILY_COST_CAP_STORAGE_KEY, normalizeDailyCostCapUsd } from '@proj-airi/stage-ui/stores/modules/agent-cost-cap'

export interface HelperClerkOptions {
  /** How often to look for a finished exchange. Cheap: most ticks decide nothing. */
  intervalMs?: number
  /** For tests and for a deliberate one-off. */
  now?: () => number
}

/** The text of one stored message, whether it arrives as a string, content parts, or slices. */
function textOf(message: Record<string, unknown>) {
  const content = message.content
  if (typeof content === 'string')
    return content.trim()
  if (Array.isArray(content)) {
    return content
      .map(part => (part && typeof part === 'object' && (part as { type?: string }).type === 'text'
        ? String((part as { text?: unknown }).text ?? '')
        : ''))
      .join('')
      .trim()
  }
  const slices = message.slices
  if (Array.isArray(slices)) {
    return slices
      .filter(slice => slice && typeof slice === 'object' && (slice as { type?: string }).type === 'text')
      .map(slice => String((slice as { text?: unknown }).text ?? ''))
      .join('')
      .trim()
  }
  return ''
}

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

export function useHelperClerk(options: HelperClerkOptions = {}) {
  const intervalMs = options.intervalMs ?? 5_000
  const now = options.now ?? (() => Date.now())
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastProcessedId = ''
  let lastReason = ''

  function quiet(reason: string) {
    if (reason !== lastReason) {
      lastReason = reason
      console.info('[helper-clerk] quiet:', reason)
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
        { useHelperCapabilityStore },
        { useConsciousnessStore },
        { useModelRolesStore },
        { useTextGeneration },
        { useUsageStore },
        { composeClerkPrompt, exchangeUsedHelper, parseClerkDecision },
        { useHelperAgentStore },
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/chat'),
        import('@proj-airi/stage-ui/stores/chat/session-store'),
        import('@proj-airi/stage-ui/stores/modules/helper-capability'),
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/stores/model-roles'),
        import('@proj-airi/stage-ui/composables/text-generation'),
        import('@proj-airi/stage-ui/stores/usage'),
        import('@proj-airi/stage-ui/stores/modules/helper-clerk'),
        import('../stores/helper-agent'),
      ])

      const chat = useChatStore()
      const sessions = useChatSessionStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId || chat.sending)
        return

      // No helper, nothing to delegate to.
      if (!useHelperCapabilityStore().capability.available)
        return

      const messages = (sessions.getSessionMessagesIfLoaded(sessionId) ?? []) as unknown as Array<Record<string, unknown>>
      const last = messages.at(-1)
      // Only a finished, owner-driven answer is worth reading: half a reply has not
      // promised anything, and a proactive self-thought is not a promise to the owner.
      if (!last || last.role !== 'assistant' || !last.completedAt || last.notice || last.proactive)
        return
      if (last.id === lastProcessedId)
        return

      const herReply = textOf(last)
      if (!herReply) {
        lastProcessedId = String(last.id ?? '')
        return
      }

      // The owner words this reply answers: nearest preceding user message.
      let userIdx = -1
      for (let i = messages.length - 2; i >= 0; i--) {
        if (messages[i].role === 'user' && !messages[i].notice) {
          userIdx = i
          break
        }
      }
      if (userIdx < 0) {
        lastProcessedId = String(last.id ?? '')
        return
      }
      const exchange = messages.slice(userIdx)
      // She already dispatched the helper inline this turn: never dispatch twice.
      if (exchangeUsedHelper(exchange)) {
        lastProcessedId = String(last.id ?? '')
        quiet('she already used the helper this turn')
        return
      }
      const userText = textOf(messages[userIdx])

      const consciousness = useConsciousnessStore()
      const deep = { providerId: consciousness.activeProvider, model: consciousness.activeModel }
      if (!deep.providerId || !deep.model)
        return

      // One metered clerk call on the fast surface role, after the reply the owner
      // waits for is already done.
      const pick = useModelRolesStore().pick('surface', deep)
      const raw = await useTextGeneration().generateText(pick)(
        { turns: [{ type: 'user' as const, id: `helper-clerk-${now()}`, content: [{ type: 'text' as const, text: composeClerkPrompt(userText, herReply) }] }] },
        new AbortController().signal,
      )
      // Mark processed regardless of outcome so a single exchange is read once.
      lastProcessedId = String(last.id ?? '')

      const decision = parseClerkDecision(raw, herReply)
      if (!decision) {
        quiet('no quoted delegation promise')
        return
      }

      // Autonomous spending stays under the same daily cap as her self-thoughts.
      const capUsd = normalizeDailyCostCapUsd(readStoredCostCap())
      const spentUsd = useUsageStore().today.costUsd
      const gate = costCapDecision({ capUsd, spentUsd })
      if (!gate.allowed) {
        console.info(`[helper-clerk] staying quiet: daily cost cap reached ($${spentUsd.toFixed(4)}/$${capUsd})`)
        return
      }

      const jobId = await useHelperAgentStore().delegate(decision.task, userText)
      lastReason = ''
      console.info(`[helper-clerk] she promised "${decision.quote}" -> dispatched ${jobId}: ${decision.task}`)
    }
    catch (error) {
      console.warn('[helper-clerk] tick failed:', error)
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