/**
 * QQ 语音「首段缓存秒发 + 余段后台合成」两阶段发送的纯逻辑。
 *
 * 决策顺序（见 planVoiceSplit）：
 * 1. 整句命中 TTS 磁盘缓存 → 单条发完整语音（和原行为一致）。
 * 2. 整句未命中且开启 splitFirst：按标点找第一个完整小句（2 ~ firstMaxChars 字），
 *    小句命中缓存 → 首条发小句，余段切块后台合成后逐条发。
 * 3. 小句未命中且开启 openerInjection：按意图挑开场白（全部来自 prewarm pinned 列表），
 *    依次 lookup 直到命中 → 首条发开场白，余段是完整原文本（开场白不重复进正文）。
 * 4. 都未命中或配置关闭 → 不拆分，回退一次完整文本合成（原行为）。
 *
 * 本模块不碰 OneBot / Electron，只依赖注入的 fetch、合成与发送回调，方便单测。
 */
export interface VoiceSplitPolicy {
  /** 允许把长句拆成首段 + 余段。 */
  splitFirst: boolean
  /** 首段未命中时是否用开场白顶上。 */
  openerInjection: boolean
  /** 首段（小句 / 开场白）最长字数。 */
  firstMaxChars: number
  /** 余段每块目标字数。 */
  restChunkChars: number
  /** 余段最多几块（超出的并入最后一块）。 */
  maxRestChunks: number
}

export const DEFAULT_VOICE_SPLIT_POLICY: VoiceSplitPolicy = {
  splitFirst: true,
  openerInjection: true,
  firstMaxChars: 16,
  restChunkChars: 25,
  maxRestChunks: 2,
}

function intOr(value: unknown, fallback: number, min: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.floor(n))
}

/** 旧配置缺字段时回落到默认值，非法数值夹到安全范围。 */
export function normalizeVoiceSplitPolicy(raw: Partial<VoiceSplitPolicy> | undefined): VoiceSplitPolicy {
  const base = DEFAULT_VOICE_SPLIT_POLICY
  const r = raw ?? {}
  return {
    splitFirst: r.splitFirst !== false,
    openerInjection: r.openerInjection !== false,
    firstMaxChars: intOr(r.firstMaxChars, base.firstMaxChars, 2),
    restChunkChars: intOr(r.restChunkChars, base.restChunkChars, 2),
    maxRestChunks: intOr(r.maxRestChunks, base.maxRestChunks, 1),
  }
}

// ---------------------------------------------------------------------------
// TTS 缓存查询（POST /v1/tts/lookup）
// 任何非 200 / 非 ok / 非 hit / 超时 / 异常都当 miss，绝不让 lookup 阻断发送。
// ---------------------------------------------------------------------------
export interface TtsLookupResult {
  hit: boolean
  key?: string
  bytes?: number
  ext?: string
  voice?: string
}

export const TTS_LOOKUP_TIMEOUT_MS = 1200

export async function lookupTtsCache(options: {
  baseUrl: string
  input: string
  voice: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<TtsLookupResult> {
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = Math.max(100, options.timeoutMs ?? TTS_LOOKUP_TIMEOUT_MS)
  try {
    const res = await fetchFn(`${options.baseUrl.replace(/\/+$/, '')}/v1/tts/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: options.input, voice: options.voice }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { hit: false }
    const data = await res.json() as { ok?: unknown, hit?: unknown, key?: unknown, bytes?: unknown, ext?: unknown, voice?: unknown }
    if (data?.ok !== true || data?.hit !== true) return { hit: false }
    return {
      hit: true,
      key: typeof data.key === 'string' ? data.key : undefined,
      bytes: typeof data.bytes === 'number' ? data.bytes : undefined,
      ext: typeof data.ext === 'string' ? data.ext : undefined,
      voice: typeof data.voice === 'string' ? data.voice : undefined,
    }
  }
  catch {
    return { hit: false }
  }
}

// ---------------------------------------------------------------------------
// 首段小句切分：按标点找第一个完整小句，保留标点，长度 2 ~ maxChars。
// ---------------------------------------------------------------------------
const CLAUSE_PUNCT = /[，。！？!?~～…]/
const CLAUSE_PUNCT_RUN = /[，。！？!?~～…]+/

/** 找到第一个完整小句；小句过长、过短、没标点或余段为空都返回 null（不算命中）。 */
export function findClauseSplit(text: string, maxChars: number): { first: string, rest: string } | null {
  const src = String(text ?? '').trim()
  if (!src || maxChars < 2) return null
  const re = new RegExp(CLAUSE_PUNCT_RUN.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const end = m.index + m[0].length
    const first = src.slice(0, end).trim()
    if (first.length < 2) continue
    if (first.length > maxChars) return null
    const rest = src.slice(end).replace(/^[\s，。！？!?~～…]+/, '').trim()
    if (!rest) return null
    return { first, rest }
  }
  return null
}

// ---------------------------------------------------------------------------
// 开场白库（每个词都在 TTS prewarm pinned 列表中）
// ---------------------------------------------------------------------------
export type OpenerIntent = 'goodnight' | 'comfort' | 'greeting' | 'default'

export const OPENER_BANK: Record<OpenerIntent, string[]> = {
  goodnight: ['晚安', '晚安啦', '早点休息'],
  comfort: ['辛苦啦', '别急嘛', '我陪你', '没事啦', '别难过', '别担心', '抱抱你', '摸摸头', '你最棒啦', '加油呀'],
  greeting: ['在呢', '我在呢', '你好呀', '来啦', '怎么啦', '我在听呢'],
  default: ['嗯嗯', '好呀', '收到', '明白啦', '知道啦', '好的呀', '嘿嘿', '我想想', '让我想想', '我看一下', '我来看看', '等一下'],
}

export function classifyOpenerIntent(text: string): OpenerIntent {
  const t = String(text ?? '')
  if (/晚安|睡|早点休息/.test(t)) return 'goodnight'
  if (/辛苦|累|难过|担心|疼|抱抱|摸摸/.test(t)) return 'comfort'
  if (/你好|早安|早呀|在吗|嗨|早上好|中午好|下午好|晚上好|回来|在不在/.test(t)) return 'greeting'
  return 'default'
}

/** 把上次用过的开场白挪到队尾，保证下一次首选不会连续重复同一个。 */
export function openerCandidates(intent: OpenerIntent, lastOpener?: string): string[] {
  const list = OPENER_BANK[intent] ?? OPENER_BANK.default
  if (!lastOpener) return [...list]
  const idx = list.indexOf(lastOpener)
  if (idx < 0) return [...list]
  return [...list.slice(idx + 1), ...list.slice(0, idx), list[idx]]
}

// ---------------------------------------------------------------------------
// 余段切块：按 restChunkChars 在标点处切，最多 maxChunks 块，超出并入最后一块。
// ---------------------------------------------------------------------------
export function splitRestChunks(rest: string, chunkChars: number, maxChunks: number): string[] {
  const src = String(rest ?? '').trim()
  if (!src) return []
  const limit = Math.max(2, Math.floor(chunkChars))
  const max = Math.max(1, Math.floor(maxChunks))
  const pieces: string[] = []
  let cursor = 0
  while (cursor < src.length) {
    let end = Math.min(src.length, cursor + limit)
    if (end < src.length) {
      // 窗口内尽量靠最后一个标点断开，断点太靠前（只剩 1 个字）时退回硬切。
      for (let i = end - 1; i > cursor + 1; i--) {
        if (CLAUSE_PUNCT.test(src[i])) {
          end = i + 1
          break
        }
      }
    }
    const piece = src.slice(cursor, end).trim()
    if (piece) pieces.push(piece)
    cursor = end
  }
  if (pieces.length <= max) return pieces
  const head = pieces.slice(0, max - 1)
  const tail = pieces.slice(max - 1).join('').trim()
  return [...head, ...(tail ? [tail] : [])]
}

// ---------------------------------------------------------------------------
// 单条语音的决策
// ---------------------------------------------------------------------------
export type VoiceFirstSource = 'full-cache' | 'clause-hit' | 'opener' | 'none'

export interface VoiceSplitPlan {
  firstSource: VoiceFirstSource
  /** 首条要念的文本。 */
  firstText: string
  /** 全部要发的语音文本（首条 + 余段块）。 */
  bubbles: string[]
  /** 余段块（不含首条）。 */
  restChunks: string[]
  opener?: string
  /** 原始完整文本（用于日志预览和回退）。 */
  fullText: string
}

function singlePlan(fullText: string, firstSource: VoiceFirstSource): VoiceSplitPlan {
  return { firstSource, firstText: fullText, bubbles: [fullText], restChunks: [], fullText }
}

export async function planVoiceSplit(input: {
  text: string
  policy: VoiceSplitPolicy
  lookupHit: (text: string) => Promise<boolean>
  lastOpener?: string
}): Promise<VoiceSplitPlan> {
  const full = String(input.text ?? '').trim()
  if (!full) return { firstSource: 'none', firstText: '', bubbles: [], restChunks: [], fullText: '' }
  const policy = input.policy

  // 1) 整句缓存命中：零延迟发完整语音。
  if (await input.lookupHit(full)) return singlePlan(full, 'full-cache')

  // 短文本不拆：完整文本已在上一步查过（miss），这里直接回退。
  if (full.length <= policy.firstMaxChars) return singlePlan(full, 'none')

  // 2) 第一个完整小句命中缓存。
  if (policy.splitFirst) {
    const clause = findClauseSplit(full, policy.firstMaxChars)
    if (clause && await input.lookupHit(clause.first)) {
      const restChunks = splitRestChunks(clause.rest, policy.restChunkChars, policy.maxRestChunks)
      if (restChunks.length) {
        return {
          firstSource: 'clause-hit',
          firstText: clause.first,
          bubbles: [clause.first, ...restChunks],
          restChunks,
          fullText: full,
        }
      }
    }
  }

  // 3) 开场白顶上（只对需要拆分的长文本生效）。
  if (policy.openerInjection) {
    const intent = classifyOpenerIntent(full)
    for (const opener of openerCandidates(intent, input.lastOpener)) {
      if (await input.lookupHit(opener)) {
        const restChunks = splitRestChunks(full, policy.restChunkChars, policy.maxRestChunks)
        if (!restChunks.length) break
        return {
          firstSource: 'opener',
          firstText: opener,
          bubbles: [opener, ...restChunks],
          restChunks,
          opener,
          fullText: full,
        }
      }
    }
  }

  // 4) 回退一次完整文本合成。
  return singlePlan(full, 'none')
}

// ---------------------------------------------------------------------------
// 两阶段发送编排：首条带 reply/at，余段逐块合成发送且不带 reply/at。
// 首条失败向上抛；首条已成功后余段失败只记日志并保留首条成功。
// ---------------------------------------------------------------------------
export interface VoiceSplitSynthesized {
  buf: Buffer
  backend?: string
}

export interface VoiceSplitSendArgs {
  text: string
  buf: Buffer
  first: boolean
  index: number
}

export interface RunVoiceSplitInput {
  plan: VoiceSplitPlan
  convoKey: string
  synthesize: (text: string) => Promise<VoiceSplitSynthesized>
  /** 返回 null 表示 stale / 跳过，不再继续后续气泡。 */
  send: (args: VoiceSplitSendArgs) => Promise<number | null>
  isStale?: (text: string) => boolean
  onDesktop?: (buf: Buffer, text: string, index: number) => void
  log: (entry: Record<string, unknown>) => void
  now?: () => number
}

export interface RunVoiceSplitResult {
  messageId: number | null
  sent: number
  plannedBubbles: number
  chunkCount: number
  firstMs: number
  restMs: number
  restFailed: boolean
}

export async function runVoiceSplit(input: RunVoiceSplitInput): Promise<RunVoiceSplitResult> {
  const now = input.now ?? Date.now
  const plan = input.plan
  const logBase = {
    event: 'voice-split',
    convo: input.convoKey,
    firstSource: plan.firstSource,
    ...(plan.opener ? { opener: plan.opener } : {}),
    plannedBubbles: plan.bubbles.length,
    preview: plan.fullText.slice(0, 80),
  }
  const t0 = now()
  const firstSynth = await input.synthesize(plan.firstText)
  if (input.isStale?.(plan.firstText)) {
    input.log({ ...logBase, bubbles: 0, chunkCount: 0, firstMs: now() - t0, restMs: 0, stale: true })
    return { messageId: null, sent: 0, plannedBubbles: plan.bubbles.length, chunkCount: 0, firstMs: now() - t0, restMs: 0, restFailed: false }
  }
  const firstId = await input.send({ text: plan.firstText, buf: firstSynth.buf, first: true, index: 0 })
  if (firstId == null) {
    input.log({ ...logBase, bubbles: 0, chunkCount: 0, firstMs: now() - t0, restMs: 0, stale: true })
    return { messageId: null, sent: 0, plannedBubbles: plan.bubbles.length, chunkCount: 0, firstMs: now() - t0, restMs: 0, restFailed: false }
  }
  input.onDesktop?.(firstSynth.buf, plan.firstText, 0)
  const firstMs = now() - t0

  let sent = 1
  let chunkCount = 0
  let restFailed = false
  let restMs = 0
  if (plan.restChunks.length) {
    const r0 = now()
    for (let i = 0; i < plan.restChunks.length; i++) {
      const chunk = plan.restChunks[i]
      if (input.isStale?.(chunk)) break
      try {
        const synth = await input.synthesize(chunk)
        if (input.isStale?.(chunk)) break
        const id = await input.send({ text: chunk, buf: synth.buf, first: false, index: i + 1 })
        if (id == null) break
        input.onDesktop?.(synth.buf, chunk, i + 1)
        sent += 1
        chunkCount += 1
      }
      catch (error) {
        restFailed = true
        input.log({
          event: 'voice-split-rest-failed',
          convo: input.convoKey,
          chunkIndex: i + 1,
          error: String(error).slice(0, 200),
          preview: chunk.slice(0, 80),
        })
        break
      }
    }
    restMs = now() - r0
  }

  input.log({ ...logBase, bubbles: sent, chunkCount, firstMs, restMs })
  return { messageId: firstId, sent, plannedBubbles: plan.bubbles.length, chunkCount, firstMs, restMs, restFailed }
}
