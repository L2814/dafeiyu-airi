import { PET_BUBBLE_CHANNEL, PET_BUBBLE_MAX_CHARS, parsePetRequest } from '@proj-airi/stage-ui/stores/modules/pet-chatter'

/**
 * Mirrors what she actually says in the chat window onto the desktop pet's bubble.
 *
 * The pet window is a separate renderer with its own (local) Pinia and no chat store, so it
 * cannot read the conversation directly. The main window watches its own session list and
 * broadcasts settled assistant replies on `PET_BUBBLE_CHANNEL`; the pet window renders them.
 *
 * Only settled text is mirrored: streaming partials would make the bubble flicker, and a
 * reply that is still being written is already visible in the chat window itself.
 *
 * The channel is bidirectional. The pet window cannot reach the model (it has no chat store
 * and no provider), so when the person types into the pet, the request arrives here and this
 * window sends the turn on their behalf. `call-her` is a nudge: she gets a notice turn, which
 * means whatever she answers is stored like any other reply instead of being a fake bubble.
 */
export interface PetMirrorOptions {
  intervalMs?: number
}

function textOf(message: unknown): string {
  if (!message || typeof message !== 'object')
    return ''
  const source = message as { content?: unknown, slices?: unknown }
  if (typeof source.content === 'string')
    return source.content
  if (Array.isArray(source.content))
    return source.content.map(part => (typeof part === 'string' ? part : (part as { text?: string })?.text ?? '')).join(' ')
  if (Array.isArray(source.slices))
    return source.slices.map(part => (part as { text?: string })?.text ?? '').join(' ')
  return ''
}

export function usePetMirror(options: PetMirrorOptions = {}) {
  const intervalMs = options.intervalMs ?? 2_000
  let channel: BroadcastChannel | undefined
  let lastKey = ''
  let timer: ReturnType<typeof setInterval> | undefined

  try {
    channel = new BroadcastChannel(PET_BUBBLE_CHANNEL)
  }
  catch {
    // No BroadcastChannel: nothing to mirror, and nothing else breaks.
    return { dispose() {} }
  }

  async function tick() {
    try {
      const { useChatSessionStore } = await import('@proj-airi/stage-ui/stores/chat/session-store')
      const sessions = useChatSessionStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId)
        return
      const messages = sessions.getSessionMessagesIfLoaded(sessionId) ?? []
      const lastAssistant = [...messages].reverse().find(message => message?.role === 'assistant')
      if (!lastAssistant)
        return
      const settled = Boolean((lastAssistant as { completedAt?: number }).completedAt)
      if (!settled)
        return
      const key = `${(lastAssistant as { id?: string }).id ?? ''}:${(lastAssistant as { completedAt?: number }).completedAt ?? 0}`
      if (key === lastKey)
        return
      const text = textOf(lastAssistant).replace(/\s+/g, ' ').trim().slice(0, PET_BUBBLE_MAX_CHARS)
      if (!text)
        return
      lastKey = key
      channel?.postMessage({ type: 'say', text, at: Date.now() })
    }
    catch {
      // The mirror is decoration; it must never take the chat window down.
    }
  }

  /**
   * Turns a request from the pet window into a real turn. Everything is best effort: a pet
   * that cannot reach the chat must not throw into the person's face.
   */
  // Every non-pet window runs this bootstrap, so several copies can hear the same request.
  // An id makes the copies idempotent; the text window below covers an id-less sender.
  const handled = new Set<string>()
  let lastTextAt = 0

  function alreadyHandled(request: { type: string, text?: string, id?: string }): boolean {
    if (request.id) {
      if (handled.has(request.id))
        return true
      handled.add(request.id)
      if (handled.size > 50)
        handled.delete(handled.values().next().value as string)
      return false
    }
    const now = Date.now()
    if (request.type === 'owner-say' && now - lastTextAt < 1_500)
      return true
    lastTextAt = now
    return false
  }

  async function handleRequest(data: unknown) {
    const request = parsePetRequest(data)
    if (!request)
      return
    if (alreadyHandled(request))
      return
    try {
      const { useChatSessionStore } = await import('@proj-airi/stage-ui/stores/chat/session-store')
      const sessions = useChatSessionStore()
      const sessionId = sessions.activeSessionId
      if (!sessionId)
        return
      const { useChatStore } = await import('@proj-airi/stage-ui/stores/chat')
      const chat = useChatStore()
      if (request.type === 'owner-say') {
        await chat.send({ sessionId, text: request.text })
        return
      }
      // She is being called over: a notice turn protects the owner voice (this is not the
      // person speaking) while still producing a stored reply.
      await chat.notifyConversation(sessionId, {
        source: 'pet',
        text: '（她在桌面上轻轻拽了拽你的衣角，想让你先开口。）',
      })
    }
    catch {
      // No session, no provider, a rejected turn — all of it is survivable.
    }
  }

  channel.onmessage = event => void handleRequest(event.data)

  timer = setInterval(tick, intervalMs)

  return {
    dispose() {
      if (timer)
        clearInterval(timer)
      channel?.close()
      channel = undefined
    },
  }
}
