/**
 * Pulls the facts out of a finished exchange and files them into her own memory.
 *
 * The memory tools already let her save a fact, but only when the owner says
 * "remember this". Everything else — a new keyboard, a deadline, a city — is
 * lost the moment the window closes. OpenAmika keeps a separate extraction pass
 * for exactly this; here it is one small request per quarter of an hour, made
 * after she has answered, so the reply the owner waits for never carries the
 * cost.
 *
 * Nothing here writes without a model: `parseExtractedFacts` refuses prose, and
 * `withoutKnownFacts` drops what the card already holds.
 */
export interface MemoryExtractionOptions {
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

export function useMemoryExtraction(options: MemoryExtractionOptions = {}) {
  const intervalMs = options.intervalMs ?? 25_000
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
        { useAiriCardStore },
        { useConsciousnessStore },
        { useMemoryStore },
        { useTextGeneration },
        { composeExtractionPrompt, dropNearDuplicates, EXTRACTION_EXCHANGE_LINES, parseExtractedFacts, shouldExtract, useMemoryExtractionStore, validateEvidence, withoutKnownFacts },
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/chat'),
        import('@proj-airi/stage-ui/stores/chat/session-store'),
        import('@proj-airi/stage-ui/stores/modules/airi-card'),
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/stores/memory'),
        import('@proj-airi/stage-ui/composables/text-generation'),
        import('@proj-airi/stage-ui/stores/modules/memory-extraction'),
      ])

      const chat = useChatStore()
      const sessions = useChatSessionStore()
      const extraction = useMemoryExtractionStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId || chat.sending)
        return

      const messages = (sessions.getSessionMessagesIfLoaded(sessionId) ?? []) as unknown as Array<Record<string, unknown>>
      const last = messages.at(-1)
      // Only a finished answer is worth reading: half a reply has not said anything yet.
      if (!last || last.role !== 'assistant' || !last.completedAt)
        return

      const lines = messages
        .filter(message => (message.role === 'user' || message.role === 'assistant') && !message.notice && !message.proactive)
        .map(message => ({ role: message.role as 'user' | 'assistant', text: textOf(message) }))
        .filter(line => line.text.length > 0 && line.text.length < 8000)
        .slice(-EXTRACTION_EXCHANGE_LINES)

      const decision = shouldExtract({
        enabled: extraction.enabled,
        now: now(),
        lastAt: extraction.lastAt,
        lineCount: lines.length,
      })
      if (!decision.extract) {
        if (decision.reason !== lastReason) {
          lastReason = decision.reason
          console.info('[memory] not extracting:', decision.reason)
        }
        return
      }

      // The last line is her own reply, so the owner did speak in this exchange.
      if (lines.at(-1)?.role !== 'assistant')
        return

      const consciousness = useConsciousnessStore()
      const chatProviderId = consciousness.activeProvider
      const chatModel = consciousness.activeModel
      if (!chatProviderId || !chatModel) {
        if (lastReason !== 'no model') {
          lastReason = 'no model'
          console.info('[memory] not extracting: no model to read the exchange with')
        }
        return
      }
      lastReason = ''

      const memory = useMemoryStore()
      const { embeddingTextOf, getMemoryEmbedder } = await import('@proj-airi/stage-ui/stores/modules/memory-retrieval')
      const existing = memory.entries.map(entry => entry.description)
      const existingTexts = memory.entries.map(entry => embeddingTextOf(entry))
      const prompt = composeExtractionPrompt(lines, existing)

      const conversation = {
        turns: [{ type: 'user' as const, id: `memory-extraction-${now()}`, content: [{ type: 'text' as const, text: prompt }] }],
      }
      // Extraction is bulk reading of a finished exchange: route it to the memoryWrite role.
      const { useModelRolesStore } = await import('@proj-airi/stage-ui/stores/model-roles')
      const routed = useModelRolesStore().pick('memoryWrite', { providerId: chatProviderId, model: chatModel })
      if (routed.model !== chatModel)
        console.info('[memory] extracting with the memoryWrite role:', routed.model)
      const raw = await useTextGeneration().generateText({ providerId: routed.providerId, model: routed.model })(
        conversation,
        new AbortController().signal,
      )
      // Parse, then drop anything whose quoted evidence is not actually in the exchange.
      const quoted = validateEvidence(parseExtractedFacts(raw), lines)
      const fresh = withoutKnownFacts(quoted, existing)
      // A rephrasing of a known fact is the failure the exact check cannot see.
      const embed = getMemoryEmbedder()
      const facts = embed && fresh.length > 0
        ? await dropNearDuplicates(fresh, existingTexts, texts => embed(texts))
        : fresh
      if (facts.length === 0) {
        extraction.markExtracted(now(), 0)
        console.info('[memory] the exchange held nothing new')
        return
      }

      const cardStore = useAiriCardStore()
      const persona = sessions.sessionMetas[sessionId]?.characterId || cardStore.activeCardId || 'default'
      let kept = 0
      for (const fact of facts) {
        const entry = await memory.write(fact, persona)
        if (entry)
          kept += 1
      }
      extraction.markExtracted(now(), kept)
      console.info(`[memory] kept ${kept} fact(s) from the last exchange`, facts.map(fact => fact.description))
      // Three facts about one cat are three lines of every index. Fold them into one that says all of it,
      // now that the new ones have landed. A failure here costs nothing: the entries stand as they are.
      const compacted = await memory.compactTopics(persona).catch(() => undefined)
      if (compacted && 'merged' in compacted && compacted.merged)
        console.info(`[memory] folded ${compacted.merged} entries into ${compacted.groups} topic(s)`)
    }
    catch (error) {
      console.warn('[memory] extraction failed:', error)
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
