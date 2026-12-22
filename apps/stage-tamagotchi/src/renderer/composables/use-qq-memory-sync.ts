/**
 * One memory between the desktop and native QQ.
 *
 * Native QQ (main process) is its own cognitive loop: it answers from an exported persona/memory
 * snapshot and logs exchanges to qq-exchanges.jsonl, but nothing it learns ever reaches the shared
 * IndexedDB memory, and its snapshot goes stale the moment the desktop learns something new.
 *
 * This pass closes both directions from the leader window, reusing the desktop memory store so
 * dedupe and protection apply exactly as they do for a desktop exchange:
 *
 * - QQ -> desktop: pull new native-qq log events from a byte cursor, keep the owner's own lines
 *   (a group holds other people; their sentences are not facts about him), run the same extraction
 *   pipeline as `use-memory-qq`, and write the facts on the active card tagged with their source.
 * - desktop -> QQ: push the live active card and the whole shared memory back to the snapshot files
 *   qq-onebot already hot-reads by mtime, so QQ answers from the same memory the desktop recalls.
 *
 * The cursor is only committed after an extraction consumed the events (or when they held nothing
 * of the owner's): a pass without a model, or inside the frequency gap, must not swallow what he said.
 */
import type { QqExchangeEntry } from '../../shared/eventa/qq-memory-sync'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'

import { qqMemoryReadExchanges, qqMemoryWriteContext } from '../../shared/eventa/qq-memory-sync'

export interface QqMemorySyncOptions {
  /** How often to look. Export runs every tick; extraction is gated separately. */
  intervalMs?: number
  /** Minimum time between model extractions, so a busy group does not pay for a call every minute. */
  extractionGapMs?: number
  /** For tests and for a deliberate one-off. */
  now?: () => number
}

const ENABLED_KEY = 'settings/qq-memory-sync/enabled'
const OFFSET_KEY = 'settings/qq-memory-sync/offset'
const LAST_EXTRACT_KEY = 'settings/qq-memory-sync/last-extract-at'
const OWNER_NICKS_KEY = 'settings/qq-memory-sync/owner-nicks'
/** First run seeds from the recent tail of the log, not the whole legacy backlog. */
const INITIAL_TAIL_BYTES = 64 * 1024
const MAX_CONVOS_PER_PASS = 3
const MAX_OWNER_LINES = 8
const MAX_ASSISTANT_LINES = 8
const MODEL_TIMEOUT_MS = 90_000

function loadNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key)
    const value = raw === null ? Number.NaN : Number(raw)
    return Number.isFinite(value) ? value : fallback
  }
  catch {
    return fallback
  }
}

function saveNumber(key: string, value: number) {
  try { localStorage.setItem(key, String(value)) }
  catch { /* private mode etc. — the pass still works, it just re-reads after a restart */ }
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : JSON.parse(raw) as T
  }
  catch {
    return fallback
  }
}

function saveJson(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) }
  catch { /* see saveNumber */ }
}

/** Plain JSON copy: Vue reactive proxies cannot travel through structured-clone IPC. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

interface QqExchange {
  convo: string
  ts: number
  ownerLines: string[]
  assistantLines: string[]
}

export function useQqMemorySync(options: QqMemorySyncOptions = {}) {
  const intervalMs = options.intervalMs ?? 60_000
  const extractionGapMs = options.extractionGapMs ?? 5 * 60_000
  const now = options.now ?? (() => Date.now())
  let running = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastReason = ''

  function note(reason: string) {
    if (reason === lastReason)
      return
    lastReason = reason
    console.info('[qq-memory-sync]', reason)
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
        { dropNearDuplicates, MAX_BODY_CHARS, MAX_DESCRIPTION_CHARS, parseExtractedFacts, validateEvidence, withoutKnownFacts },
        { embeddingTextOf, getMemoryEmbedder },
        { composeQqExtractionPrompt },
      ] = await Promise.all([
        import('@proj-airi/stage-ui/stores/memory'),
        import('@proj-airi/stage-ui/stores/modules/airi-card'),
        import('@proj-airi/stage-ui/stores/modules/consciousness'),
        import('@proj-airi/stage-ui/composables/text-generation'),
        import('@proj-airi/stage-ui/stores/modules/memory-extraction'),
        import('@proj-airi/stage-ui/stores/modules/memory-retrieval'),
        import('@proj-airi/stage-ui/stores/modules/memory-qq'),
      ])

      const { context } = createContext(window.electron.ipcRenderer)
      const readExchanges = defineInvoke(context, qqMemoryReadExchanges)
      const writeContext = defineInvoke(context, qqMemoryWriteContext)

      const memory = useMemoryStore()
      const cardStore = useAiriCardStore()
      await memory.ready()

      // ---- desktop -> QQ: refresh the snapshot the native service hot-reads ----
      try {
        const card = cardStore.activeCard
        const persona = card ? plain(card) : null
        const entries = plain(memory.entries)
        const pushed = await writeContext({ persona, memory: entries })
        if (!pushed.ok)
          note(`context push failed: ${pushed.error ?? 'unknown'}`)
      }
      catch (error) {
        note(`context push failed: ${error instanceof Error ? error.message : String(error)}`)
      }

      if (!loadJson<boolean>(ENABLED_KEY, true)) {
        note('sync is off')
        return
      }
      if (memory.enabled === false) {
        note('memory is off; QQ facts wait')
        return
      }

      // ---- QQ -> desktop: pull new log events from the byte cursor ----
      let offset = loadNumber(OFFSET_KEY, -1)
      let result = await readExchanges({ offset: Math.max(0, offset) })
      if (!result.ok) {
        note(`exchange read failed: ${result.error ?? 'unknown'}`)
        return
      }
      if (offset < 0) {
        // First run: soak the recent tail, not months of legacy bridge turns.
        offset = Math.max(0, result.fileBytes - INITIAL_TAIL_BYTES)
        result = await readExchanges({ offset })
        if (!result.ok) {
          note(`exchange read failed: ${result.error ?? 'unknown'}`)
          return
        }
      }

      const ownerId = result.ownerId ?? 0
      const native = result.entries.filter(entry => entry.kind === 'native-qq')

      // Whose lines count: the owner's nick is learned from his wake events (userId match).
      const ownerNicks = new Set<string>(loadJson<string[]>(OWNER_NICKS_KEY, []))
      for (const entry of native) {
        if (entry.event === 'wake' && ownerId && String(entry.userId) === String(ownerId) && typeof entry.nick === 'string' && entry.nick.trim())
          ownerNicks.add(entry.nick.trim())
      }
      saveJson(OWNER_NICKS_KEY, [...ownerNicks])

      // Rebuild exchanges: a reply-done carries the incoming batch; the send events before it
      // carry her bubbles (replyPreview only keeps the last one).
      const pendingSends = new Map<string, string[]>()
      const exchanges: QqExchange[] = []
      let sawGroupReplyDone = false
      for (const entry of native) {
        const convo = typeof entry.convo === 'string' ? entry.convo : ''
        if (!convo)
          continue
        if (entry.event === 'send' || entry.event === 'send-voice') {
          if (typeof entry.preview === 'string' && entry.preview.trim()) {
            const list = pendingSends.get(convo) ?? []
            list.push(entry.preview.trim())
            pendingSends.set(convo, list)
          }
          continue
        }
        if (entry.event !== 'reply-done')
          continue
        const sends = pendingSends.get(convo) ?? []
        pendingSends.set(convo, [])
        if (!entry.sent)
          continue
        if (convo.startsWith('group:'))
          sawGroupReplyDone = true
        const incoming = String(entry.incoming ?? '').split('\n').map(line => line.trim()).filter(Boolean)
        let ownerLines: string[]
        if (ownerId && convo === `private:${ownerId}`) {
          ownerLines = incoming
        }
        else if (convo.startsWith('group:')) {
          ownerLines = incoming.filter(line => [...ownerNicks].some(nick => line.startsWith(`${nick}:`)))
        }
        else {
          // Someone else's private chat: not the owner's facts.
          continue
        }
        if (ownerLines.length === 0)
          continue
        const assistantLines = sends.length > 0 ? sends : (typeof entry.replyPreview === 'string' && entry.replyPreview.trim() ? [entry.replyPreview.trim()] : [])
        exchanges.push({ convo, ts: typeof entry.ts === 'number' ? entry.ts : now(), ownerLines, assistantLines })
      }

      const commitOffset = () => {
        saveNumber(OFFSET_KEY, result.nextOffset)
        offset = result.nextOffset
      }

      if (exchanges.length === 0) {
        // Nothing of the owner's in this chunk. Safe to move on only when group lines could be
        // judged at all — without a known owner nick a group reply-done is unread, not empty.
        if (ownerNicks.size > 0 || !sawGroupReplyDone) {
          commitOffset()
          note('no new owner exchanges')
        }
        else {
          note('waiting to learn the owner nick before reading group lines')
        }
        return
      }

      const lastExtractAt = loadNumber(LAST_EXTRACT_KEY, 0)
      if (lastExtractAt && now() - lastExtractAt < extractionGapMs) {
        note('soaked recently; the new exchanges wait for the next gap')
        return
      }
      const consciousness = useConsciousnessStore()
      const providerId = consciousness.activeProvider
      const model = consciousness.activeModel
      if (!providerId || !model) {
        // The events are not marked read: a pass without a model must not swallow what he said.
        note('no model to extract QQ facts with')
        return
      }

      const persona = cardStore.activeCardId || 'default'
      const existing = memory.entries.map(entry => entry.description)
      const existingTexts = memory.entries.map(entry => embeddingTextOf(entry))
      const embed = getMemoryEmbedder()

      // Newest conversation first; at most a few model calls per pass.
      const byConvo = new Map<string, QqExchange[]>()
      for (const exchange of exchanges) {
        const list = byConvo.get(exchange.convo) ?? []
        list.push(exchange)
        byConvo.set(exchange.convo, list)
      }
      const convos = [...byConvo.entries()]
        .sort((left, right) => Math.max(...right[1].map(e => e.ts)) - Math.max(...left[1].map(e => e.ts)))
        .slice(0, MAX_CONVOS_PER_PASS)

      let kept = 0
      const keptDescriptions: string[] = []
      for (const [convo, list] of convos) {
        // Keep the most recent lines within the caps, in chronological order.
        const ordered = [...list].sort((a, b) => a.ts - b.ts)
        const lines: { role: 'user' | 'assistant', text: string }[] = []
        let ownerCount = 0
        let assistantCount = 0
        let newestTs = 0
        for (let i = ordered.length - 1; i >= 0; i--) {
          const exchange = ordered[i]
          const owners = exchange.ownerLines.slice(0, Math.max(0, MAX_OWNER_LINES - ownerCount))
          const assistants = exchange.assistantLines.slice(-Math.max(0, MAX_ASSISTANT_LINES - assistantCount))
          if (owners.length === 0 && assistants.length === 0)
            continue
          const block = [
            ...owners.map(text => ({ role: 'user' as const, text })),
            ...assistants.map(text => ({ role: 'assistant' as const, text })),
          ]
          lines.unshift(...block)
          ownerCount += owners.length
          assistantCount += assistants.length
          newestTs = Math.max(newestTs, exchange.ts)
          if (ownerCount >= MAX_OWNER_LINES && assistantCount >= MAX_ASSISTANT_LINES)
            break
        }
        if (ownerCount === 0)
          continue

        const id = convo.slice(convo.indexOf(':') + 1) || convo
        const where = `QQ ${convo.startsWith('group:') ? '群' : '私聊'} ${id}`
        const prompt = composeQqExtractionPrompt(lines, existing, where)
        const conversation = {
          turns: [{ type: 'user' as const, id: `qq-memory-sync-${now()}`, content: [{ type: 'text' as const, text: prompt }] }],
        }
        const raw = await useTextGeneration().generateText({ providerId, model })(
          conversation,
          AbortSignal.timeout(MODEL_TIMEOUT_MS),
        )
        const quoted = validateEvidence(parseExtractedFacts(raw), lines)
        const fresh = withoutKnownFacts(quoted, existing)
        const facts = embed && fresh.length > 0
          ? await dropNearDuplicates(fresh, existingTexts, texts => embed(texts))
          : fresh

        const tag = convo.startsWith('group:') ? `[QQ对话·群${id}]` : `[QQ对话·私聊${id}]`
        const saidAt = new Date(newestTs || now()).toISOString()
        for (const fact of facts) {
          const room = Math.max(20, MAX_DESCRIPTION_CHARS - tag.length)
          const description = `${fact.description.trim().slice(0, room)}${tag}`
          const body = `${tag} ${fact.body.trim()}`.slice(0, MAX_BODY_CHARS)
          // Promises and shared emotional moments are protected: the memory store pins
          // importance >= 5 and decayExempt for these categories before the row lands.
          const category = fact.factType === 'assistant_commitment'
            ? 'promise'
            : fact.factType === 'shared_event' ? 'shared_event' : undefined
          const entry = await memory.write({
            description,
            body,
            ...(category ? { category, importance: category === 'promise' ? 6 : 5 } : {}),
            saidAt,
          }, persona)
          if (entry) {
            kept += 1
            keptDescriptions.push(description)
            existing.push(entry.description)
            existingTexts.push(embeddingTextOf(entry))
          }
        }
      }

      // Every conversation this pass read was consumed (or held nothing worth keeping).
      saveNumber(LAST_EXTRACT_KEY, now())
      commitOffset()
      if (kept > 0) {
        await memory.compactTopics(persona).catch(() => undefined)
        console.info(`[qq-memory-sync] kept ${kept} fact(s) from QQ`, keptDescriptions)
      }
      else {
        note('the owner said nothing worth keeping')
      }
    }
    catch (error) {
      console.warn('[qq-memory-sync] pass failed:', error)
    }
    finally {
      running = false
    }
  }

  timer = setInterval(() => void tick(), intervalMs)

  const handle = {
    tick,
    stop: () => {
      if (timer)
        clearInterval(timer)
      timer = undefined
    },
    state: () => ({
      offset: loadNumber(OFFSET_KEY, -1),
      lastExtractAt: loadNumber(LAST_EXTRACT_KEY, 0),
      ownerNicks: loadJson<string[]>(OWNER_NICKS_KEY, []),
      enabled: loadJson<boolean>(ENABLED_KEY, true),
    }),
  }
  // A deliberate handle for the console / CDP: trigger a pass or inspect the cursor by hand.
  try {
    (window as unknown as Record<string, unknown>).__airiQqMemorySync = handle
  }
  catch { /* not essential */ }
  return handle
}