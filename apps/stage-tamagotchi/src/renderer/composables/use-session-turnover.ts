/**
 * Session turnover, run from the renderer bootstrap.
 *
 * Every few minutes it asks `evaluateTurnover()` whether this conversation has
 * outgrown itself. When it has (and someone turned the switch on), it writes a
 * handover note with the `surface` role's model, drops it into the history
 * digest so the new window starts knowing it, and opens a fresh session.
 *
 * Off by default: rotating the conversation you are talking in is destructive.
 * Turn it on with `localStorage['settings/session-turnover/enabled'] = 'true'`
 * (or the settings page later) once you have seen it stay quiet.
 */

/** Structural view of a stored message — the app cannot import core-agent's type. */
interface StoredMessage {
  role?: string
  content?: unknown
  createdAt?: number
  completedAt?: number
}

export interface SessionTurnoverOptions {
  intervalMs?: number
  /** Context budget in tokens, used to turn history size into a pressure ratio. */
  budgetTokens?: number
  now?: () => number
}

function textOf(message: StoredMessage): string {
  const content = (message as { content?: unknown }).content
  if (typeof content === 'string')
    return content
  if (Array.isArray(content))
    return content.map((part) => {
      const slice = part as { text?: string }
      return typeof slice?.text === 'string' ? slice.text : ''
    }).join(' ')
  return ''
}

function linesOf(messages: StoredMessage[]): string[] {
  return messages.map((message) => {
    const role = (message as { role?: string }).role
    const who = role === 'assistant' ? '你' : (role === 'user' ? '他' : role ?? '?')
    return `${who}：${textOf(message).trim()}`
  }).filter(line => line.length > 2)
}

export function useSessionTurnover(options: SessionTurnoverOptions = {}) {
  const intervalMs = options.intervalMs ?? 5 * 60_000
  const budgetTokens = options.budgetTokens ?? 64_000
  const now = options.now ?? (() => Date.now())

  let lastReason = ''
  let running = false

  async function check() {
    if (running)
      return { skipped: 'already checking' }
    running = true
    try {
      const [{ useChatSessionStore }, { useChatStore }, { useSessionTurnoverStore }] = await Promise.all([
        import('@proj-airi/stage-ui/stores/chat/session-store'),
        import('@proj-airi/stage-ui/stores/chat'),
        import('@proj-airi/stage-ui/stores/modules/session-turnover'),
      ])

      const sessions = useChatSessionStore()
      const chat = useChatStore()
      const turnover = useSessionTurnoverStore()

      const sessionId = sessions.activeSessionId
      const messages = (sessionId ? sessions.getSessionMessagesIfLoaded(sessionId) : undefined) as StoredMessage[] | undefined
      if (!sessionId || !messages || messages.length < 4)
        return { skipped: 'nothing worth handing over yet' }

      const first = messages[0] as StoredMessage
      const startedAt = first?.completedAt ?? first?.createdAt ?? now()
      const ageMs = Math.max(0, now() - startedAt)
      const historyChars = messages.reduce((sum, message) => sum + textOf(message).length, 0)
      const turnCount = messages.filter((message: StoredMessage) => (message as { role?: string }).role === 'user').length

      const verdict = (await import('@proj-airi/stage-ui/stores/modules/session-turnover')).evaluateTurnover({
        messageCount: messages.length,
        ageMs,
        pressureRatio: (historyChars / 4) / budgetTokens,
        turnCount,
        limits: turnover.limits,
      })

      if (!verdict.rotate) {
        if (verdict.reason !== lastReason) {
          lastReason = verdict.reason
          console.info('[turnover] staying in this conversation:', verdict.reason)
        }
        return { skipped: verdict.reason }
      }

      if (!turnover.enabled)
        return { skipped: `would rotate (${verdict.reason}) but the switch is off` }

      const [{ useConsciousnessStore }, { composeHandoffPrompt, parseHandoff }, { useHistoryDigestStore }, { useTextGeneration }] = await Promise.all([
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/stores/modules/session-turnover'),
        import('@proj-airi/stage-ui/stores/modules/history-digest'),
        import('@proj-airi/stage-ui/composables/text-generation'),
      ])

      const consciousness = useConsciousnessStore()
      const providerId = consciousness.activeProvider
      const model = consciousness.activeModel
      if (!providerId || !model)
        return { skipped: 'no model to write the handover with' }

      const generate = useTextGeneration().generateText({ providerId, model })
      const raw = await generate({
        turns: [{ type: 'user', id: 'handoff', content: [{ type: 'text', text: composeHandoffPrompt(linesOf(messages)) }] }],
      } as never, new AbortController().signal)
      const note = parseHandoff(raw)

      const persona = sessions.sessionMetas?.[sessionId]?.characterId ?? 'default'
      const nextId = await sessions.createSession(persona)
      if (!nextId)
        return { skipped: 'the new conversation could not be opened' }

      if (note) {
        const digest = useHistoryDigestStore()
        digest.remember(nextId, note, 0)
      }

      turnover.markRotated(now())
      chat.sending = false
      console.info('[turnover] handed over:', verdict.reason, '→ new conversation', nextId, note ? `with ${note.length} chars of notes` : 'with nothing to carry')

      return { rotated: true, nextId, noteChars: note.length, reason: verdict.reason }
    }
    catch (error) {
      console.warn('[turnover] could not hand over', error)
      return { skipped: String(error) }
    }
    finally {
      running = false
    }
  }

  const timer = setInterval(() => { void check() }, intervalMs)
  ;(globalThis as Record<string, unknown>).__airiTurnoverCheck = check

  console.info('[turnover] long conversations hand over when they outgrow the window')

  return {
    check,
    stop: () => clearInterval(timer),
  }
}
