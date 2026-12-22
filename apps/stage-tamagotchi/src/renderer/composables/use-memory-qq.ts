/**
 * Files what the owner said in a QQ conversation into her memory.
 *
 * The QQ watcher already notices a conversation that is worth an answer, but once it has answered, the
 * message it read is gone. Anything true the owner wrote there — a move, a deadline, a new phone — never
 * reaches memory, because memory only reads the exchange in this window.
 *
 * This pass reads the configured conversations, keeps the owner's own lines, and runs them through the
 * same extraction the desktop exchange uses. Two differences matter:
 *
 * - Only `isOwner && !isSelf` counts. A group holds other people, and their sentences are not facts about him.
 * - Everything written here carries the conversation it came from, so a later run can tell a group message
 *   from something he said face to face.
 *
 * It costs one cheap read of the conversation list, and a model call only when the owner wrote something
 * new and the last soak is far enough behind (`DEFAULT_QQ_GAP_MS`).
 */
import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'

import { qqBridgeGetConversations, qqBridgeGetRecent } from '../../shared/eventa/qq-bridge'

export interface MemoryQqOptions {
  /** How often to look. Most ticks cost one read of the conversation list and decide nothing. */
  intervalMs?: number
  /** For tests and for a deliberate one-off. */
  now?: () => number
  /** How many conversations one pass reads. The one with the newest owner line wins. */
  conversationsPerPass?: number
}

export function useMemoryQq(options: MemoryQqOptions = {}) {
  const intervalMs = options.intervalMs ?? 60_000
  const now = options.now ?? (() => Date.now())
  const conversationsPerPass = options.conversationsPerPass ?? 3
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastReason = ''

  function note(reason: string) {
    if (reason === lastReason)
      return
    lastReason = reason
    console.info('[memory] QQ soak:', reason)
  }

  async function tick() {
    if (running)
      return
    running = true
    try {
      const [
        { useMemoryStore },
        { useAiriCardStore },
        { useConsciousnessStore },
        { useTextGeneration },
        { dropNearDuplicates, parseExtractedFacts, validateEvidence, withoutKnownFacts },
        { embeddingTextOf, getMemoryEmbedder },
        qq,
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/memory'),
        import('@proj-airi/stage-ui/stores/modules/airi-card'),
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/composables/text-generation'),
        import('@proj-airi/stage-ui/stores/modules/memory-extraction'),
        import('@proj-airi/stage-ui/stores/modules/memory-retrieval'),
        import('@proj-airi/stage-ui/stores/modules/memory-qq'),
      ])

      const store = qq.useMemoryQqStore()
      // The switch is off by default: reading group chats is the owner's decision, and this pass reads them.
      const gate = qq.shouldExtractFromQq({ enabled: store.enabled, now: now(), lastAt: store.lastAt, lineCount: 1 })
      if (!gate.extract) {
        note(gate.reason)
        return
      }

      const { context } = createContext(window.electron.ipcRenderer)
      const getConversations = defineInvoke(context, qqBridgeGetConversations)
      const getRecent = defineInvoke(context, qqBridgeGetRecent)

      const list = await getConversations()
      if (!list.ok) {
        note(`the bridge listed no conversation: ${list.error ?? 'unknown'}`)
        return
      }
      // Newest activity first: the conversation he just wrote in is where the fact just happened.
      const ordered = [...list.conversations]
        .sort((left, right) => (right.lastMessage?.at ?? 0) - (left.lastMessage?.at ?? 0))
        .slice(0, conversationsPerPass)

      let picked: { key: string, label: string, lines: { role: 'user' | 'assistant', text: string }[], cursor: number, newest: number, remaining: number } | undefined
      for (const conversation of ordered) {
        const recent = await getRecent({ key: conversation.key, limit: qq.QQ_RECENT_LIMIT })
        if (!recent.ok)
          continue
        const scan = qq.scanOwnerLines(recent.messages, store.cursorOf(conversation.key))
        if (scan.lines.length === 0) {
          // Nothing of his in there. Move the cursor so the next pass reads further, not the same page again.
          store.markSeen(conversation.key, scan.cursor)
          continue
        }
        const newest = Math.max(...recent.messages.map(message => message.at ?? 0))
        if (picked && newest <= picked.newest)
          continue
        picked = { key: conversation.key, label: conversation.label, lines: scan.lines, cursor: scan.cursor, newest, remaining: scan.remaining }
      }

      if (!picked) {
        note('nothing new from the owner')
        return
      }

      const consciousness = useConsciousnessStore()
      const providerId = consciousness.activeProvider
      const model = consciousness.activeModel
      if (!providerId || !model) {
        // The lines are not marked as read: a pass without a model must not swallow what he said.
        note('no model to read the conversation with')
        return
      }

      const memory = useMemoryStore()
      const existing = memory.entries.map(entry => entry.description)
      const existingTexts = memory.entries.map(entry => embeddingTextOf(entry))
      const where = picked.label ? `QQ ${picked.key.startsWith('group:') ? '群' : '私聊'}「${picked.label}」` : 'QQ'
      const prompt = qq.composeQqExtractionPrompt(picked.lines, existing, where)

      const conversation = {
        turns: [{ type: 'user' as const, id: `memory-qq-${now()}`, content: [{ type: 'text' as const, text: prompt }] }],
      }
      const raw = await useTextGeneration().generateText({ providerId, model })(
        conversation,
        new AbortController().signal,
      )
      // Parse, then drop anything whose quoted evidence is not actually one of his lines.
      const quoted = validateEvidence(parseExtractedFacts(raw), picked.lines)
      const fresh = withoutKnownFacts(quoted, existing)
      // A rephrasing of a known fact is the failure the exact check cannot see.
      const embed = getMemoryEmbedder()
      const facts = embed && fresh.length > 0
        ? await dropNearDuplicates(fresh, existingTexts, texts => embed(texts))
        : fresh

      const cardStore = useAiriCardStore()
      const persona = cardStore.activeCardId || 'default'
      const tag = qq.qqSourceTag({ key: picked.key, label: picked.label })
      let kept = 0
      for (const fact of facts) {
        const entry = await memory.write(qq.tagQqFact(fact, tag), persona)
        if (entry)
          kept += 1
      }
      // The cursor sits after the lines this pass read, so a backlog behind it survives a pass that kept nothing.
      store.markExtracted(now(), { key: picked.key, cursor: picked.cursor, kept })
      if (picked.remaining > 0)
        console.info(`[memory] ${picked.remaining} more QQ line(s) of his wait for the next pass`)
      if (!kept) {
        note('the owner said nothing worth keeping')
        return
      }
      // Three lines about one cat are three lines of every index. Fold them once the new ones landed.
      await memory.compactTopics(persona).catch(() => undefined)
      console.info(`[memory] kept ${kept} fact(s) from ${tag}`, facts.map(fact => fact.description))
    }
    catch (error) {
      console.warn('[memory] QQ soak failed:', error)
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
