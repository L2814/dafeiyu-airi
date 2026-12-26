/**
 * Phase P2-SAFE — Safety hardening helpers addressing ChatGPT review findings
 * (REV-04 tool budget intersection, REV-06 phased AttentionGate w/ deadline,
 *  REV-07 understand-only explanation exemption, P2-S09 structured VoiceTrace).
 */
import {
  evaluateAttentionGate,
  filterToolsForBudget,
  type AttentionDecision,
  type ConversationState,
  type PromptBudgetPlan,
} from './qq-phase-p2'

// ---------------------------------------------------------------------------
// REV-04 / P2-S07: Tool Budget Intersection (can ONLY shrink, never expand!)
// ---------------------------------------------------------------------------
export function intersectToolsWithBudget<T extends { function?: { name?: string } }>(
  registeredAuthorizedEnabledTools: T[],
  budgetPlan: PromptBudgetPlan,
  coreKeepNames: Iterable<string> = [],
): T[] {
  const coreSet = new Set(coreKeepNames)
  const coreTools = registeredAuthorizedEnabledTools.filter((t) => {
    const n = t?.function?.name ?? ''
    return Boolean(n && coreSet.has(n))
  })
  const budgeted = filterToolsForBudget(registeredAuthorizedEnabledTools, budgetPlan)
  const seen = new Set<string>()
  const out: T[] = []
  for (const t of [...coreTools, ...budgeted]) {
    const n = t?.function?.name ?? ''
    if (!n || seen.has(n)) continue
    seen.add(n)
    out.push(t)
  }
  return out
}

// ---------------------------------------------------------------------------
// REV-06 / P2-S06: Phased AttentionGate rollout with anti-starvation deadline
// ---------------------------------------------------------------------------
export type AttentionRolloutPhase = 'shadow' | 'safe_ignore' | 'group_canary' | 'adaptive'

export interface PhasedAttentionResult extends AttentionDecision {
  phase: AttentionRolloutPhase
  enforced: boolean
  effectiveAction: AttentionDecision['action']
  starvationForced?: boolean
}

export function evaluateAttentionGatePhased(
  state: ConversationState,
  opts: {
    phase: AttentionRolloutPhase
    canaryGroups?: string[]
    waitStartedAtMs?: number
    nowMs?: number
    maxWaitMs?: number
    hasAcceptedTaskOrToolResult?: boolean
  },
): PhasedAttentionResult {
  const raw = evaluateAttentionGate(state)
  const maxWaitMs = opts.maxWaitMs ?? 8000
  const nowMs = opts.nowMs ?? Date.now()

  // Hard override: never drop owner direct requests, accepted tasks, or pending tool results.
  if (opts.hasAcceptedTaskOrToolResult || (state.relationship === 'owner_private' && state.directedAtBot)) {
    return {
      ...raw,
      phase: opts.phase,
      enforced: false,
      effectiveAction: raw.action === 'ignore' || raw.action === 'wait' ? 'simple_reply' : raw.action,
    }
  }

  // Anti-starvation deadline: `wait` can never reset forever.
  if (raw.action === 'wait' && typeof opts.waitStartedAtMs === 'number' && nowMs - opts.waitStartedAtMs >= maxWaitMs) {
    return {
      ...raw,
      phase: opts.phase,
      enforced: true,
      effectiveAction: 'simple_reply',
      starvationForced: true,
      reasonCode: `${raw.reasonCode}_DEADLINE_FLUSH`,
    }
  }

  if (opts.phase === 'shadow') {
    return { ...raw, phase: opts.phase, enforced: false, effectiveAction: raw.action === 'ignore' || raw.action === 'wait' ? 'simple_reply' : raw.action }
  }
  if (opts.phase === 'safe_ignore') {
    const safeDrop = raw.reasonCode === 'BOT_SPEAKER' || raw.reasonCode === 'QUIET_OR_BUSY'
    return { ...raw, phase: opts.phase, enforced: safeDrop, effectiveAction: safeDrop ? raw.action : (raw.action === 'ignore' || raw.action === 'wait' ? 'simple_reply' : raw.action) }
  }
  if (opts.phase === 'group_canary') {
    const inCanary = Boolean(opts.canaryGroups?.includes(state.convoKey))
    const enforce = inCanary && (raw.action === 'ignore' || raw.action === 'wait') && !state.directedAtBot
    return { ...raw, phase: opts.phase, enforced: enforce, effectiveAction: enforce ? raw.action : (raw.action === 'ignore' || raw.action === 'wait' ? 'simple_reply' : raw.action) }
  }
  return { ...raw, phase: opts.phase, enforced: true, effectiveAction: raw.action }
}

// ---------------------------------------------------------------------------
// REV-07: Allow quoting `understand-only` slang when user explicitly asks its meaning
// ---------------------------------------------------------------------------
const EXPLANATION_ASK_RE = /什么意思|啥意思|指什么|怎么理解|解释一下|是什么意思|梗.*解释/

export function isSlangExplanationRequest(userText: string): boolean {
  return EXPLANATION_ASK_RE.test(String(userText ?? ''))
}

// ---------------------------------------------------------------------------
// VOICE-RECITE-01: Tightened recitation/repeat exemption, bounded
// VoiceRequestContext tracker, structured voice-history filter, and
// deterministic recitation segmenter (keeps casual voice maxChars=80 intact!).
// ---------------------------------------------------------------------------
const VOICE_NEGATION_RE = /(?:不要|别|不用|不必|停止|别再|不要再|不想听).{0,6}(?:念|读|背|唱|语音|发语音)/
const VOICE_RECITE_EXPLICIT_RE = /(?:念一下|念一遍|念出来|再念|重新念|读一下|读一遍|读出来|朗读|背一下|背一遍|背出来|唱一下|唱一遍|唱出来|发语音(?:念|读|背|唱|说)?|用语音(?:念|读|背|唱|说)?|语音念|语音读|语音背|语音唱|再发(?:一次|一遍)?语音|重新发语音|重发语音)/

export function isExplicitVoiceReciteRequest(incoming: string): boolean {
  const s = String(incoming ?? '').trim()
  if (!s || VOICE_NEGATION_RE.test(s)) return false
  return VOICE_RECITE_EXPLICIT_RE.test(s)
}

function normMatchChars(s: string): string {
  return String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function bigramOverlapMin(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return 0
  const sa = new Set<string>()
  for (let i = 0; i < a.length - 1; i++) sa.add(a.slice(i, i + 2))
  const sb = new Set<string>()
  for (let i = 0; i < b.length - 1; i++) sb.add(b.slice(i, i + 2))
  if (!sa.size || !sb.size) return 0
  let hit = 0
  for (const bg of sa) if (sb.has(bg)) hit++
  return hit / Math.min(sa.size, sb.size)
}

/**
 * When an incoming message explicitly contains a `[引用 ...]` block, only allow
 * `skipRepeatSelf` if the `qq_send_voice` candidate actually matches the quoted
 * target text — prevents the model from hallucinating and re-sending the previous
 * turn's voice line while passing repeat-self audit.
 */
const PURE_MEDIA_TAG_RE = /^(?:图片|视频|语音|动画表情|表情|文件|音频|转发消息)$/

export function matchesQuotedReciteTarget(incoming: string, candidate: string): boolean {
  const src = String(incoming ?? '')
  const quoteMatches = [...src.matchAll(/\[引用\s+[^\]]*?[:：]([^\]]+)\]/g)]
  if (!quoteMatches.length) return true
  const nc = normMatchChars(candidate)
  if (!nc) return false
  for (const m of quoteMatches) {
    const rawQ = String(m[1] ?? '').trim()
    const nq = normMatchChars(rawQ)
    // Pure media-only quotes (e.g. `[引用 我是狗妈老公：[视频]]`) cannot be text-matched.
    if (!nq || PURE_MEDIA_TAG_RE.test(nq)) return true
    // Short text quotes (<6 chars) must match verbatim — never pass unconditionally!
    if (nq.length < 6) {
      if (nc.includes(nq) || nq.includes(nc)) return true
      continue
    }
    if (nq.includes(nc) || nc.includes(nq)) return true
    if (bigramOverlapMin(nq, nc) >= 0.55) return true
  }
  return false
}

export function shouldExemptVoiceRepeatSelf(where: string, incoming: string): boolean {
  return where === 'qq_send_voice' && isExplicitVoiceReciteRequest(incoming)
}

export interface VoiceRequestContext {
  convoKey: string
  requestedBy: string
  mode: 'recite' | 'repeat'
  expiresAtMs: number
  remainingRepeatAllowance: number
}

const VOICE_FOLLOWUP_HINT_RE = /^(?:[？?！!。…]+|没出声|没声音|没发出去|没发出来|没听到|你没念|根本没|还是文字|复制粘贴|太短了|完整念|全部念|接着念|继续念|再来一遍)/

export class VoiceRequestTracker {
  private readonly active = new Map<string, VoiceRequestContext>()

  recordIfAsk(convoKey: string, requestedBy: string, incoming: string, nowMs = Date.now(), ttlMs = 180_000): VoiceRequestContext | null {
    const key = `${convoKey}::${requestedBy}`
    if (VOICE_NEGATION_RE.test(String(incoming ?? ''))) {
      this.active.delete(key)
      return null
    }
    if (isExplicitVoiceReciteRequest(incoming)) {
      const ctx: VoiceRequestContext = {
        convoKey,
        requestedBy,
        mode: /再发|重发|重新发/.test(incoming) ? 'repeat' : 'recite',
        expiresAtMs: nowMs + ttlMs,
        remainingRepeatAllowance: 2,
      }
      this.active.set(key, ctx)
      return ctx
    }
    return this.active.get(key) ?? null
  }

  hasActiveAllowance(convoKey: string, requestedBy: string, incoming: string, nowMs = Date.now()): boolean {
    if (isExplicitVoiceReciteRequest(incoming)) return true
    const key = `${convoKey}::${requestedBy}`
    const ctx = this.active.get(key)
    if (!ctx) return false
    if (nowMs > ctx.expiresAtMs || ctx.remainingRepeatAllowance <= 0) {
      this.active.delete(key)
      return false
    }
    return VOICE_FOLLOWUP_HINT_RE.test(String(incoming ?? '').replace(/^\[[^\]]+\][^:：]*[:：]\s*/s, '').trim())
  }

  consumeAllowance(convoKey: string, requestedBy: string, nowMs = Date.now()): boolean {
    const key = `${convoKey}::${requestedBy}`
    const ctx = this.active.get(key)
    if (!ctx || nowMs > ctx.expiresAtMs || ctx.remainingRepeatAllowance <= 0) {
      this.active.delete(key)
      return false
    }
    ctx.remainingRepeatAllowance -= 1
    if (ctx.remainingRepeatAllowance <= 0) this.active.delete(key)
    return true
  }
}

export interface StructuredSelfRecord {
  mediaKind?: 'text' | 'voice' | 'image' | 'sticker'
  text: string
}

/**
 * Extract the last `limit` voice records from the FULL self history (never truncating
 * mixed messages first!). Prefers structured `mediaKind === 'voice'`; falls back to
 * legacy `[语音]` prefix only when `mediaKind` is absent so plain text cannot spoof it.
 */
export function filterVoiceHistoryRecords(records: StructuredSelfRecord[], limit = 12): string[] {
  const out: string[] = []
  for (const r of records) {
    const raw = String(r?.text ?? '').trim()
    if (!raw) continue
    if (r.mediaKind === 'voice') {
      out.push(raw.replace(/^\[语音\]\s*/, '').trim())
    }
    else if (r.mediaKind === undefined && raw.startsWith('[语音]')) {
      out.push(raw.replace(/^\[语音\]\s*/, '').trim())
    }
  }
  return out.filter(Boolean).slice(-Math.max(1, limit))
}

/**
 * For backward compatibility with plain string lists in callers/tests.
 */
export function filterVoiceOnlySelfLines(lines: string[]): string[] {
  return filterVoiceHistoryRecords(lines.map(text => ({ text })), 12)
}

/**
 * Deterministic verse/sentence segmenter for full recitation (`mode: 'recite'`).
 * Preserves verbatim text (no summarizing or line drops up to `maxTotalChars`).
 */
export function splitRecitationSegments(
  input: string,
  opts: { maxSegmentChars?: number, maxTotalChars?: number, maxSegments?: number } = {},
): { segments: string[], truncated: boolean, totalChars: number, coverageOk: boolean } {
  const maxTotal = opts.maxTotalChars ?? 2000
  const maxSeg = opts.maxSegmentChars ?? 160
  // Decoupled from QQ delivery bubble count (concatMonoPcmWavs stitches up to 15 synthesis segments into 1 voice bar).
  const maxSegments = opts.maxSegments ?? 15
  const clean = String(input ?? '').replace(/\r\n/g, '\n').trim()
  if (!clean) return { segments: [], truncated: false, totalChars: 0, coverageOk: true }
  const totalChars = Array.from(clean).length
  const truncated = totalChars > maxTotal
  const capped = truncated ? Array.from(clean).slice(0, maxTotal).join('') : clean

  const units = capped
    .split(/(?<=[。！？；\n])/)
    .map(u => u.replace(/\n+/g, ' ').trim())
    .filter(Boolean)
  if (!units.length) return { segments: [], truncated, totalChars, coverageOk: false }

  const segments: string[] = []
  let cur = ''
  for (const u of units) {
    if (!cur) {
      cur = u
      continue
    }
    if (Array.from(cur).length + Array.from(u).length + 1 <= maxSeg) {
      cur = `${cur} ${u}`
    }
    else {
      segments.push(cur)
      cur = u
    }
  }
  if (cur) segments.push(cur)

  const finalSegments = segments.length > maxSegments
    ? [...segments.slice(0, maxSegments - 1), segments.slice(maxSegments - 1).join(' ')]
    : segments
  const normExpected = capped.replace(/\s+/g, '')
  const normActual = finalSegments.join('').replace(/\s+/g, '')
  const coverageOk = !truncated && normExpected === normActual
  return { segments: finalSegments, truncated, totalChars, coverageOk }
}

/**
 * Parse a standard RIFF/WAVE buffer into its `fmt ` chunk and raw `data` PCM bytes.
 * Returns null for non-WAV or malformed inputs.
 */
function parsePcmWavSimple(buf: Buffer): { fmt: Buffer, pcm: Buffer, channels: number, sampleRate: number, bitsPerSample: number, blockAlign: number } | null {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null
  let off = 12
  let fmt: Buffer | null = null
  let pcm: Buffer | null = null
  while (off + 8 <= buf.length) {
    const id = buf.subarray(off, off + 4).toString('ascii')
    const size = buf.readUInt32LE(off + 4)
    const start = off + 8
    const end = Math.min(buf.length, start + size)
    if (id === 'fmt ') fmt = buf.subarray(start, end)
    else if (id === 'data') pcm = buf.subarray(start, end)
    off = start + size + (size % 2)
  }
  if (!fmt || !pcm || fmt.length < 16) return null
  const audioFormat = fmt.readUInt16LE(0)
  const channels = fmt.readUInt16LE(2)
  const sampleRate = fmt.readUInt32LE(4)
  const blockAlign = fmt.readUInt16LE(12)
  const bitsPerSample = fmt.readUInt16LE(14)
  if (audioFormat !== 1 || channels !== 1 || bitsPerSample !== 16 || !sampleRate || blockAlign !== 2) return null
  return { fmt, pcm, channels, sampleRate, bitsPerSample, blockAlign }
}

/**
 * Concatenate multiple 16-bit mono PCM WAV buffers into a single WAV with a short natural
 * silence gap between segments so multi-segment recitations arrive as 1 clean QQ voice bar.
 * Returns null if formats differ or total size exceeds `maxTotalBytes` (caller falls back to sequential).
 */
export function concatMonoPcmWavs(wavs: Buffer[], silenceGapMs = 180, maxTotalBytes = 8 * 1024 * 1024): Buffer | null {
  if (!Array.isArray(wavs) || wavs.length === 0) return null
  if (wavs.length === 1) return wavs[0]
  const parsed = wavs.map(parsePcmWavSimple)
  if (parsed.some(p => !p)) return null
  const first = parsed[0]!
  for (const p of parsed.slice(1)) {
    if (p!.sampleRate !== first.sampleRate || p!.channels !== first.channels || p!.bitsPerSample !== first.bitsPerSample) {
      return null
    }
  }
  const gapFrames = Math.max(0, Math.floor((first.sampleRate * silenceGapMs) / 1000))
  const gap = gapFrames > 0 ? Buffer.alloc(gapFrames * first.blockAlign) : Buffer.alloc(0)
  const chunks: Buffer[] = []
  let dataLen = 0
  for (let i = 0; i < parsed.length; i++) {
    if (i > 0 && gap.length > 0) {
      chunks.push(gap)
      dataLen += gap.length
    }
    chunks.push(parsed[i]!.pcm)
    dataLen += parsed[i]!.pcm.length
  }
  if (44 + dataLen > maxTotalBytes) return null
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + dataLen, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(first.channels, 22)
  header.writeUInt32LE(first.sampleRate, 24)
  header.writeUInt32LE(first.sampleRate * first.blockAlign, 28)
  header.writeUInt16LE(first.blockAlign, 32)
  header.writeUInt16LE(first.bitsPerSample, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(dataLen, 40)
  return Buffer.concat([header, ...chunks])
}

export interface RecitationSegmentState {
  status: 'sent' | 'unknown'
  messageId?: number
  atMs: number
}

/**
 * Tracks per-segment delivery receipts for recitation (both stitched and sequential).
 * Identities are separated by caller-supplied `recitationId` (per-request UUID) rather
 * than bare text hash so owners can legitimately re-recite the same poem later.
 * `unknown` ALWAYS pauses (`'pause_unknown'`) instead of silently skipping forward!
 */
export class RecitationProgressLedger {
  private readonly records = new Map<string, Map<number, RecitationSegmentState>>()

  shouldProceedSegment(recitationId: string, index: number): { action: 'send' | 'skip' | 'pause_unknown', state?: RecitationSegmentState } {
    const st = this.records.get(recitationId)?.get(index)
    if (!st) return { action: 'send' }
    if (st.status === 'unknown') return { action: 'pause_unknown', state: st }
    return { action: 'skip', state: st }
  }

  shouldSkipSegment(recitationId: string, index: number): { skip: boolean, state?: RecitationSegmentState } {
    const res = this.shouldProceedSegment(recitationId, index)
    return { skip: res.action !== 'send', state: res.state }
  }

  markSent(recitationId: string, index: number, messageId: number, nowMs = Date.now()): void {
    let map = this.records.get(recitationId)
    if (!map) {
      map = new Map()
      this.records.set(recitationId, map)
    }
    map.set(index, { status: 'sent', messageId, atMs: nowMs })
  }

  markUnknown(recitationId: string, index: number, nowMs = Date.now()): void {
    let map = this.records.get(recitationId)
    if (!map) {
      map = new Map()
      this.records.set(recitationId, map)
    }
    map.set(index, { status: 'unknown', atMs: nowMs })
  }

  getSummary(recitationId: string, totalSegments: number): { sentCount: number, unknownCount: number, completionRatio: number } {
    const map = this.records.get(recitationId)
    let sentCount = 0
    let unknownCount = 0
    if (map) {
      for (const s of map.values()) {
        if (s.status === 'sent') sentCount++
        else if (s.status === 'unknown') unknownCount++
      }
    }
    const denom = Math.max(1, totalSegments)
    return { sentCount, unknownCount, completionRatio: Number((sentCount / denom).toFixed(2)) }
  }
}

// ---------------------------------------------------------------------------
// HOTFIX-VS-01: Sticker pool retention (protect migrated/curated/legacy entries
// from ever being evicted by auto-collected group memes).
// ---------------------------------------------------------------------------
export type StickerOrigin = 'curated' | 'migrated' | 'manual' | 'auto'
export type StickerUsagePolicy = 'usable' | 'understand-only' | 'blocked'

export interface StickerRetentionLike {
  origin?: StickerOrigin
  protected?: boolean
  usagePolicy?: StickerUsagePolicy
  uses?: number
  at?: number
}

export function trimAutoCollectedStickers<T extends StickerRetentionLike>(
  stickers: T[],
  maxAuto: number,
): { kept: T[], evictedCount: number } {
  const protectedPool: T[] = []
  const autoPool: T[] = []
  for (const s of stickers) {
    // Missing origin on legacy records defaults to protected so nothing is silently lost.
    if (s.protected === true || s.origin !== 'auto') protectedPool.push(s)
    else autoPool.push(s)
  }
  const bound = Math.max(0, Math.floor(maxAuto))
  if (autoPool.length <= bound) {
    return { kept: [...protectedPool, ...autoPool], evictedCount: 0 }
  }
  autoPool.sort((a, b) => ((Number(b.uses) || 0) - (Number(a.uses) || 0)) || ((Number(b.at) || 0) - (Number(a.at) || 0)))
  const keptAuto = autoPool.slice(0, bound)
  return { kept: [...protectedPool, ...keptAuto], evictedCount: autoPool.length - keptAuto.length }
}

// ---------------------------------------------------------------------------
// P2-S09: Structured redacted VoiceTrace recorder (pinpoints filler / Edge fallback)
// ---------------------------------------------------------------------------
export interface VoiceTraceRecord {
  traceId: string
  tsMs: number
  channel: 'desktop' | 'qq'
  selectedEngine: 'gpt-sovits' | 'edge-tts' | 'sapi' | 'none'
  fallbackFrom?: string
  fallbackReason?: string
  voiceId: string
  firstByteMs: number
  segmentCount: number
  durationMs: number
  hasOpenerOrFiller: boolean
  fillerSource?: string
}

export class VoiceTraceRing {
  private readonly records: VoiceTraceRecord[] = []
  constructor(private readonly maxEntries = 200) {}

  record(entry: VoiceTraceRecord): void {
    this.records.push({
      ...entry,
      voiceId: String(entry.voiceId || 'default').slice(0, 48),
      fallbackReason: entry.fallbackReason ? String(entry.fallbackReason).slice(0, 80) : undefined,
      fillerSource: entry.fillerSource ? String(entry.fillerSource).slice(0, 48) : undefined,
    })
    if (this.records.length > this.maxEntries) {
      this.records.splice(0, this.records.length - this.maxEntries)
    }
  }

  recent(limit = 20): VoiceTraceRecord[] {
    return this.records.slice(-Math.max(1, limit))
  }

  summarize() {
    let fallbackCount = 0
    let fillerCount = 0
    const byEngine: Record<string, number> = {}
    const byFallbackReason: Record<string, number> = {}
    for (const r of this.records) {
      byEngine[r.selectedEngine] = (byEngine[r.selectedEngine] || 0) + 1
      if (r.fallbackFrom || r.fallbackReason) {
        fallbackCount++
        const k = r.fallbackReason || 'unspecified'
        byFallbackReason[k] = (byFallbackReason[k] || 0) + 1
      }
      if (r.hasOpenerOrFiller) fillerCount++
    }
    return { total: this.records.length, fallbackCount, fillerCount, byEngine, byFallbackReason }
  }
}
