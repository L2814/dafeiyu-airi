/**
 * Folds the older half of a long conversation into a short first-person memory.
 *
 * Upstream's turn limit is a hard cut (default `-1`: send everything). With the
 * digest on, `chat.ts` sends only the last `DIGEST_KEEP_TURNS` turns, so anything
 * older would be lost unless this pass writes it down. It runs on a timer and
 * after she answers, one small request at a time, so the reply the owner waits
 * for never carries the cost.
 */
export interface HistoryDigestOptions {
  intervalMs?: number
  now?: () => number
}

export function useHistoryDigest(options: HistoryDigestOptions = {}) {
  const intervalMs = options.intervalMs ?? 60_000
  const now = options.now ?? (() => Date.now())
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastReason = ''

  async function tick() {
    if (running)
      return
    running = true
    try {
      const [
        { useChatStore },
        { useChatSessionStore },
        { useConsciousnessStore },
        { useTextGeneration },
        {
          composeDigestPrompt,
          dropVerbatimLines,
          countTurns,
          parseDigest,
          selectOlderMessages,
          shouldDigest,
          textOfDigestMessage,
          useHistoryDigestStore,
        },
        { useModelRolesStore },
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/chat'),
        import('@proj-airi/stage-ui/stores/chat/session-store'),
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/composables/text-generation'),
        import('@proj-airi/stage-ui/stores/modules/history-digest'),
        import('@proj-airi/stage-ui/stores/model-roles'),
      ])

      const chat = useChatStore()
      const sessions = useChatSessionStore()
      const digestStore = useHistoryDigestStore()
      const modelRoles = useModelRolesStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId || chat.sending)
        return

      const messages = (sessions.getSessionMessagesIfLoaded(sessionId) ?? []) as unknown as Array<Record<string, unknown>>
      const decision = shouldDigest({
        enabled: digestStore.enabled,
        turnCount: countTurns(messages as never),
        coveredMessages: digestStore.coveredOf(sessionId),
        messageCount: messages.length,
        keepTurns: digestStore.keepTurns,
      })
      if (!decision.digest) {
        if (decision.reason !== lastReason) {
          lastReason = decision.reason
          console.info('[digest] not folding:', decision.reason)
        }
        return
      }

      const older = selectOlderMessages(messages as never, digestStore.keepTurns)
      const lines = older
        .filter(message => message.role === 'user' || message.role === 'assistant')
        .filter(message => !message.notice && !message.proactive)
        .map(message => ({ role: message.role as 'user' | 'assistant', text: textOfDigestMessage(message as never) }))
        .filter(line => line.text.length > 0 && line.text.length < 4000)
      if (lines.length < 4) {
        lastReason = 'too little text to fold'
        return
      }

      const consciousness = useConsciousnessStore()
      const chatProviderId = consciousness.activeProvider
      const chatModel = consciousness.activeModel
      if (!chatProviderId || !chatModel) {
        if (lastReason !== 'no model') {
          lastReason = 'no model'
          console.info('[digest] not folding: no model to read the older turns with')
        }
        return
      }
      lastReason = ''

      const prompt = composeDigestPrompt(lines, digestStore.digestOf(sessionId))
      // Folding old turns is bulk reading: route it to the surface role if one is set.
      const routed = modelRoles.pick('surface', { providerId: chatProviderId, model: chatModel })
      const raw = await useTextGeneration().generateText({ providerId: routed.providerId, model: routed.model })(
        { turns: [{ type: 'user' as const, id: `history-digest-${now()}`, content: [{ type: 'text' as const, text: prompt }] }] },
        new AbortController().signal,
      )
      // A digest that copies a reply word for word turns into a script the companion recites every turn.
      const digest = dropVerbatimLines(
        parseDigest(raw),
        older
          .filter(message => message.role === 'assistant')
          .map(message => textOfDigestMessage(message as never)),
      )
      if (!digest) {
        console.info('[digest] the older turns held nothing worth keeping')
        return
      }

      digestStore.remember(sessionId, digest, messages.length, now())
      console.info('[digest] folded %d older messages into %d characters', older.length, digest.length)
    }
    catch (error) {
      console.warn('[digest] folding failed:', error)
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
