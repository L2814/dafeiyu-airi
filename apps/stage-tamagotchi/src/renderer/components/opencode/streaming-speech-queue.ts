import { cleanTextForSpeech } from '../../utils/speech-clean'

export interface SpeechClausePiece {
  raw: string
  forBrain: string
  plain: string
}

export interface SpeechInterruptSnapshot {
  spokenText: string
  unspokenText: string
  capturedAt: number
}

const LEADING_TONE_TAG_RE = /^\s*[[【]\s*(小声|困|笑|累|急|安慰|问候|开心|赞|夸|感谢|惊讶|得意|谢|难过|认真|正经)\s*[\]】]\s*/
const HARD_END_CHARS = new Set(['。', '！', '？', '；', '\n'])
const SOFT_PAUSE_CHARS = new Set(['，', '、', '：'])
const MAX_CLAUSE_CHARS = 42
const MIN_HARD_SPLIT_SPOKEN_CHARS = 6
const SOFT_PAUSE_MIN_CHARS = 20
const MAX_UNCLOSED_HOLD_CHARS = 140
const INTERRUPT_CONTEXT_TTL_MS = 25_000

function countSpokenChars(text: string): number {
  let count = 0
  for (const ch of Array.from(String(text || ''))) {
    if (/[\p{L}\p{N}]/u.test(ch))
      count++
  }
  return count
}

function hasUnclosedSyntax(text: string, fromIndex: number): boolean {
  const slice = text.slice(fromIndex)
  if (slice.length > MAX_UNCLOSED_HOLD_CHARS)
    return false

  // Hold while inside a fenced code block (odd number of ``` occurrences)
  const fenceMatches = slice.match(/```/g)
  if (fenceMatches && fenceMatches.length % 2 === 1)
    return true

  // Hold while inside inline backticks
  const withoutFences = slice.replace(/```[\s\S]*?```/g, '')
  const tickMatches = withoutFences.match(/`/g)
  if (tickMatches && tickMatches.length % 2 === 1)
    return true

  // Track unmatched brackets / markdown link parens
  let roundDepth = 0
  let squareDepth = 0
  for (let i = 0; i < withoutFences.length; i++) {
    const ch = withoutFences[i]
    if (ch === '(' || ch === '（')
      roundDepth++
    else if ((ch === ')' || ch === '）') && roundDepth > 0)
      roundDepth--
    else if (ch === '[' || ch === '【')
      squareDepth++
    else if ((ch === ']' || ch === '】') && squareDepth > 0)
      squareDepth--
  }
  return roundDepth > 0 || squareDepth > 0
}

function isAsciiSentencePunct(text: string, idx: number): boolean {
  const ch = text[idx]
  if (ch !== '.' && ch !== '!' && ch !== '?')
    return false
  const prev = idx > 0 ? text[idx - 1] : ''
  const next = idx + 1 < text.length ? text[idx + 1] : ''
  // Avoid breaking decimals (3.14), file extensions (.ts), or ellipsis (...)
  if (ch === '.' && (/\d/.test(prev) || /\d/.test(next) || prev === '.' || next === '.'))
    return false
  if (ch === '.' && /[A-Za-z]/.test(next))
    return false
  return next === '' || /\s|[\u4E00-\u9FFF]/.test(next)
}

/**
 * Incrementally slice streaming LLM text into <= 42-char speakable clauses so
 * GPT-SoVITS can synthesize each clause on its fast single-pass path (`cut2 + parallel_infer`)
 * while the rest of the reply is still streaming or playing.
 */
export function splitSpeakableClauses(buffer: string, flush: boolean): { clauses: string[], rest: string } {
  const clauses: string[] = []
  let start = 0
  let i = 0

  while (i < buffer.length) {
    const ch = buffer[i]
    const segLen = i - start + 1

    const isHard = HARD_END_CHARS.has(ch) || isAsciiSentencePunct(buffer, i)
    const isSoft = SOFT_PAUSE_CHARS.has(ch) || (ch === ',' && (i + 1 >= buffer.length || /\s/.test(buffer[i + 1])))

    if (isHard && !hasUnclosedSyntax(buffer, start)) {
      const piece = buffer.slice(start, i + 1).trim()
      const spokenLen = countSpokenChars(piece)
      // Avoid carving 1-5 char exclamations ("呜哇！", "唔…") into separate GPT-SoVITS calls when more text may follow
      if (piece && (spokenLen >= MIN_HARD_SPLIT_SPOKEN_CHARS || flush)) {
        if (Array.from(piece).length > MAX_CLAUSE_CHARS)
          clauses.push(...splitOversizedClause(piece))
        else
          clauses.push(piece)
        start = i + 1
        i = start
        continue
      }
      if (piece && !flush) {
        i++
        continue
      }
      if (!piece) {
        start = i + 1
        i = start
        continue
      }
    }

    if (isSoft && segLen >= SOFT_PAUSE_MIN_CHARS && !hasUnclosedSyntax(buffer, start)) {
      const piece = buffer.slice(start, i + 1).trim()
      if (piece) {
        if (Array.from(piece).length > MAX_CLAUSE_CHARS)
          clauses.push(...splitOversizedClause(piece))
        else
          clauses.push(piece)
      }
      start = i + 1
      i = start
      continue
    }

    if (Array.from(buffer.slice(start, i + 1)).length >= MAX_CLAUSE_CHARS && !hasUnclosedSyntax(buffer, start)) {
      const chunk = buffer.slice(start, i + 1)
      // Prefer splitting on last whitespace if it leaves at least 12 chars
      const lastSpace = chunk.lastIndexOf(' ')
      const cutAt = lastSpace >= 12 ? start + lastSpace + 1 : i + 1
      const piece = buffer.slice(start, cutAt).trim()
      if (piece)
        clauses.push(piece)
      start = cutAt
      i = start
      continue
    }

    i++
  }

  const tail = buffer.slice(start)
  if (flush) {
    const trimmed = tail.trim()
    if (trimmed) {
      if (Array.from(trimmed).length > MAX_CLAUSE_CHARS)
        clauses.push(...splitOversizedClause(trimmed))
      else
        clauses.push(trimmed)
    }
    // Coalesce tiny <6 spoken-char fragments with a neighbor so GPT-SoVITS always gets enough context
    const coalesced: string[] = []
    for (let k = 0; k < clauses.length; k++) {
      const cur = clauses[k]
      if (countSpokenChars(cur) < MIN_HARD_SPLIT_SPOKEN_CHARS) {
        if (k + 1 < clauses.length && Array.from(cur + clauses[k + 1]).length <= MAX_CLAUSE_CHARS + 8) {
          clauses[k + 1] = `${cur}${clauses[k + 1]}`
          continue
        }
        if (coalesced.length > 0 && Array.from(coalesced[coalesced.length - 1] + cur).length <= MAX_CLAUSE_CHARS + 8) {
          coalesced[coalesced.length - 1] = `${coalesced[coalesced.length - 1]}${cur}`
          continue
        }
      }
      coalesced.push(cur)
    }
    return { clauses: coalesced, rest: '' }
  }

  return { clauses, rest: tail }
}

function splitOversizedClause(text: string): string[] {
  const chars = Array.from(text)
  if (chars.length <= MAX_CLAUSE_CHARS)
    return text.trim() ? [text.trim()] : []

  const out: string[] = []
  let offset = 0
  while (offset < chars.length) {
    const slice = chars.slice(offset, offset + MAX_CLAUSE_CHARS).join('')
    if (offset + MAX_CLAUSE_CHARS >= chars.length) {
      if (slice.trim())
        out.push(slice.trim())
      break
    }
    let cut = slice.length
    for (let k = slice.length - 1; k >= 12; k--) {
      if (SOFT_PAUSE_CHARS.has(slice[k]) || slice[k] === ' ') {
        cut = k + 1
        break
      }
    }
    const chosen = chars.slice(offset, offset + cut).join('').trim()
    if (chosen)
      out.push(chosen)
    offset += cut
  }
  return out
}

export function createClauseStreamTracker() {
  let processedCursor = 0
  let pendingRaw = ''
  let turnToneTag = ''
  let toneExtracted = false

  function reset() {
    processedCursor = 0
    pendingRaw = ''
    turnToneTag = ''
    toneExtracted = false
  }

  function formatPieces(rawPiece: string): SpeechClausePiece[] {
    const taggedRaw = turnToneTag && !LEADING_TONE_TAG_RE.test(rawPiece)
      ? `${turnToneTag} ${rawPiece}`
      : rawPiece
    const { plain } = cleanTextForSpeech(taggedRaw)
    if (!plain)
      return []
    const chunks = Array.from(plain).length > MAX_CLAUSE_CHARS ? splitOversizedClause(plain) : [plain]
    return chunks.map(chunk => ({
      raw: rawPiece,
      forBrain: turnToneTag ? `${turnToneTag} ${chunk}` : chunk,
      plain: chunk,
    }))
  }

  function pushText(fullRawText: string, flush = false): SpeechClausePiece[] {
    if (!toneExtracted && fullRawText) {
      const m = LEADING_TONE_TAG_RE.exec(fullRawText)
      if (m) {
        turnToneTag = `[${m[1]}]`
        toneExtracted = true
        processedCursor = Math.max(processedCursor, m[0].length)
      }
      else if (fullRawText.trim().length > 0 && !/^\s*[[【]/.test(fullRawText)) {
        toneExtracted = true
      }
      else if (flush || fullRawText.length > 20) {
        toneExtracted = true
      }
    }

    if (fullRawText.length > processedCursor) {
      pendingRaw += fullRawText.slice(processedCursor)
      processedCursor = fullRawText.length
    }

    if (!pendingRaw && !flush)
      return []

    const { clauses, rest } = splitSpeakableClauses(pendingRaw, flush)
    pendingRaw = rest

    const out: SpeechClausePiece[] = []
    for (const c of clauses)
      out.push(...formatPieces(c))
    return out
  }

  function splitFinalText(finalText: string): SpeechClausePiece[] {
    reset()
    return pushText(finalText, true)
  }

  return {
    reset,
    pushText,
    splitFinalText,
    hasPending: () => pendingRaw.trim().length > 0,
  }
}

interface QueuedSpeechItem {
  clause: SpeechClausePiece
  blobPromise: Promise<Blob | undefined> | null
  aborted: boolean
}

export interface StreamingSpeechQueueDeps {
  synthesizeBlob: (forBrain: string, plain: string, signal: AbortSignal) => Promise<Blob | undefined>
  playAudio: (audio: HTMLAudioElement, blobUrl: string, signal: AbortSignal) => Promise<void>
  onSpeakingChange: (speaking: boolean) => void
  onClausePlaying?: (text: string) => void
  onError?: (err: unknown) => void
  maxPrefetch?: number
}

function waitForAbort(signal: AbortSignal): Promise<'aborted'> {
  if (signal.aborted)
    return Promise.resolve('aborted')
  return new Promise<'aborted'>((resolve) => {
    signal.addEventListener('abort', () => resolve('aborted'), { once: true })
  })
}

export function createStreamingSpeechQueue(deps: StreamingSpeechQueueDeps) {
  const maxPrefetch = Math.max(1, deps.maxPrefetch ?? 2)
  let generation = 0
  let turnAbort: AbortController | null = null
  let items: QueuedSpeechItem[] = []
  let completedPlain: string[] = []
  let activeClause: SpeechClausePiece | null = null
  let activeAudio: HTMLAudioElement | null = null
  let activePump: { gen: number, done: Promise<void> } | null = null
  let playbackVolume = 1.0
  const recentSpoken: Array<{ text: string, at: number }> = []
  const RECENT_SPOKEN_TTL_MS = 25_000

  function recordSpokenHistory(text: string, nowMs = Date.now()) {
    const clean = String(text || '').trim()
    if (!clean)
      return
    recentSpoken.push({ text: clean, at: nowMs })
    while (recentSpoken.length > 0 && (recentSpoken.length > 32 || nowMs - recentSpoken[0].at > RECENT_SPOKEN_TTL_MS))
      recentSpoken.shift()
  }

  function startTurn() {
    clear()
    generation++
    turnAbort = new AbortController()
  }

  function ensureAbortController(): AbortController {
    if (!turnAbort || turnAbort.signal.aborted) {
      generation++
      turnAbort = new AbortController()
    }
    return turnAbort
  }

  function startPrefetch(item: QueuedSpeechItem, ctrl: AbortController) {
    if (item.blobPromise || item.aborted)
      return
    item.blobPromise = deps.synthesizeBlob(item.clause.forBrain, item.clause.plain, ctrl.signal)
      .catch(() => undefined)
  }

  function pumpPrefetch() {
    if (!turnAbort || turnAbort.signal.aborted)
      return
    const ctrl = turnAbort
    let inFlightOrReady = 0
    for (const item of items) {
      if (inFlightOrReady >= maxPrefetch)
        break
      startPrefetch(item, ctrl)
      inFlightOrReady++
    }
  }

  function pumpPlayback() {
    const myGen = generation
    if (activePump && activePump.gen === myGen)
      return

    const prevPump = activePump
    let resolveDone!: () => void
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    const myPump = { gen: myGen, done: donePromise }
    activePump = myPump

    void (async () => {
      try {
        if (prevPump)
          await prevPump.done.catch(() => {})
        if (generation !== myGen || items.length === 0)
          return

        deps.onSpeakingChange(true)
        while (generation === myGen && items.length > 0) {
          pumpPrefetch()
          const next = items.shift()!
          if (next.aborted)
            continue
          activeClause = next.clause
          const ctrl = ensureAbortController()
          startPrefetch(next, ctrl)
          pumpPrefetch()

          const blob = await Promise.race([
            next.blobPromise,
            waitForAbort(ctrl.signal).then(() => undefined),
          ])
          if (generation !== myGen || ctrl.signal.aborted)
            break
          if (!blob) {
            activeClause = null
            continue
          }

          const blobUrl = URL.createObjectURL(blob)
          const audio = new Audio(blobUrl)
          audio.volume = playbackVolume
          activeAudio = audio
          audio.addEventListener('playing', () => {
            if (generation !== myGen || ctrl.signal.aborted) return
            recordSpokenHistory(next.clause.plain)
            deps.onClausePlaying?.(next.clause.plain)
          }, { once: true })
          try {
            const outcome = await Promise.race([
              deps.playAudio(audio, blobUrl, ctrl.signal).then(() => 'played' as const),
              waitForAbort(ctrl.signal),
            ])
            if (outcome === 'played' && generation === myGen && !ctrl.signal.aborted)
              completedPlain.push(next.clause.plain)
          }
          catch (err) {
            if (!ctrl.signal.aborted)
              deps.onError?.(err)
          }
          finally {
            if (activeAudio === audio)
              activeAudio = null
            try {
              audio.pause()
              audio.removeAttribute('src')
              audio.load()
            }
            catch {}
            URL.revokeObjectURL(blobUrl)
          }
          activeClause = null
        }
      }
      finally {
        if (activePump === myPump)
          activePump = null
        if (generation === myGen && items.length === 0) {
          activeClause = null
          activeAudio = null
          deps.onSpeakingChange(false)
        }
        resolveDone()
      }
    })()
  }

  function enqueue(clauses: SpeechClausePiece[]) {
    if (!clauses.length)
      return
    ensureAbortController()
    for (const clause of clauses) {
      if (!clause.plain)
        continue
      items.push({ clause, blobPromise: null, aborted: false })
    }
    if (!items.length)
      return
    pumpPrefetch()
    void pumpPlayback()
  }

  function interruptAndSnapshot(nowMs = Date.now()): SpeechInterruptSnapshot | null {
    const hadAny = Boolean(activeClause || items.length || completedPlain.length)
    if (!hadAny)
      return null

    let spokenCurrent = ''
    let unspokenCurrent = ''
    if (activeClause) {
      const text = activeClause.plain
      const dur = activeAudio && Number.isFinite(activeAudio.duration) ? activeAudio.duration : 0
      const cur = activeAudio && Number.isFinite(activeAudio.currentTime) ? activeAudio.currentTime : 0
      const ratio = dur > 0.15 ? Math.max(0.1, Math.min(1, cur / dur)) : 0.45
      const cutIdx = Math.max(1, Math.round(text.length * ratio))
      spokenCurrent = text.slice(0, cutIdx)
      unspokenCurrent = text.slice(cutIdx)
    }

    const spokenText = [...completedPlain, spokenCurrent].join('').trim()
    const unspokenText = [unspokenCurrent, ...items.map(i => i.clause.plain)].join('').trim()

    clear()
    if (!spokenText && !unspokenText)
      return null
    return {
      spokenText,
      unspokenText,
      capturedAt: nowMs,
    }
  }

  function clear() {
    generation++
    turnAbort?.abort()
    turnAbort = null
    for (const item of items)
      item.aborted = true
    items = []
    completedPlain = []
    activeClause = null
    if (activeAudio) {
      try {
        activeAudio.pause()
        activeAudio.removeAttribute('src')
        activeAudio.load()
      }
      catch {}
      activeAudio = null
    }
    deps.onSpeakingChange(false)
  }

  function setVolume(vol: number) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 1))
    playbackVolume = clamped
    if (activeAudio) {
      try {
        activeAudio.volume = clamped
      }
      catch {}
    }
  }

  return {
    startTurn,
    enqueue,
    interruptAndSnapshot,
    clear,
    setVolume,
    isActive: () => Boolean(activePump || items.length > 0 || activeClause),
    getRecentSpoken: (nowMs = Date.now()) => {
      const cutoff = nowMs - RECENT_SPOKEN_TTL_MS
      return recentSpoken.filter(r => r.at >= cutoff).map(r => r.text)
    },
  }
}

function normalizeEchoText(raw: string): string {
  return String(raw || '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
}

function charBigrams(s: string): Set<string> {
  const out = new Set<string>()
  const chars = Array.from(s)
  for (let i = 0; i < chars.length - 1; i++)
    out.add(chars[i] + chars[i + 1])
  return out
}

/**
 * Detect when STT accidentally transcribed the assistant's own speaker output
 * (common when a desktop speaker sits close to a webcam/speakerphone microphone).
 */
export function isLikelySelfEcho(transcript: string, recentSpokenClauses: string[]): boolean {
  const norm = normalizeEchoText(transcript)
  if (!norm || !recentSpokenClauses.length)
    return false

  const normClauses = recentSpokenClauses.map(normalizeEchoText).filter(Boolean)
  if (!normClauses.length)
    return false

  const combined = normClauses.join('')
  // Short 2-3 char replies only match when exact/near-exact to avoid blocking real "好呀"/"嗯"
  if (norm.length <= 3)
    return norm.length >= 2 && normClauses.some(c => c === norm || (c.length <= 6 && c.includes(norm)))

  // Substring containment in either direction for >= 4 char transcripts
  if (combined.includes(norm))
    return true
  if (normClauses.some(c => c.length >= 4 && norm.includes(c)))
    return true

  // Character-bigram overlap handles minor homophone/typo variations from STT
  const uBigrams = charBigrams(norm)
  if (uBigrams.size >= 3) {
    const cBigrams = charBigrams(combined)
    let hits = 0
    for (const bg of uBigrams) {
      if (cBigrams.has(bg))
        hits++
    }
    if (hits / uBigrams.size >= 0.6)
      return true
  }
  return false
}

export function buildInterruptionPromptContext(
  recognizedUserText: string,
  snapshot: SpeechInterruptSnapshot | null | undefined,
  nowMs = Date.now(),
): string {
  const cleanUser = String(recognizedUserText || '').trim()
  if (!cleanUser || !snapshot)
    return cleanUser
  if (nowMs - snapshot.capturedAt > INTERRUPT_CONTEXT_TTL_MS)
    return cleanUser

  const spokenTail = snapshot.spokenText.slice(-48)
  const unspokenHead = snapshot.unspokenText.slice(0, 60)
  if (!spokenTail && !unspokenHead)
    return cleanUser

  const parts: string[] = []
  if (spokenTail)
    parts.push(`你刚说到「${spokenTail}」时被用户打断`)
  if (unspokenHead)
    parts.push(`未说完部分：「${unspokenHead}」`)
  return `[系统语音状态：${parts.join('，')}。请自然承接刚才的话题或直接回应用户的插话。]\n${cleanUser}`
}
