import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'

export interface SurfaceOpenGate {
  enabled: boolean
  hasSurfaceRole: boolean
  speaking: boolean
  ownerText: string
}

export type SurfaceSpeakStatus
  = | 'spoken'
    | 'skipped-switch-off'
    | 'skipped-empty'
    | 'skipped-cancelled'
    | 'skipped-muted'
    | 'skipped-busy'
    | 'skipped-duplicate'
    | 'no-audio-host'
    | 'no-speech-provider'
    | 'failed'

export interface SurfaceOpenOptions {
  ownerText: string
  ownerName?: string
  source?: string
  signal?: AbortSignal
}

export interface SurfaceOpenResult {
  asked: boolean
  line?: string
  spoken?: SurfaceSpeakStatus
  reason?: string
}

interface SurfacePlaybackGroup {
  enqueue: (item: { id: string, audio: Blob, signal?: AbortSignal }) => Promise<unknown>
  finish: () => Promise<unknown>
}

interface SurfacePlaybackHost {
  openGroup: (label: string) => SurfacePlaybackGroup
}

interface SurfaceSpeakerHostSnapshot {
  playback?: SurfacePlaybackHost
  busy: boolean
  muted: boolean
}

interface SurfaceSpeakerDeps {
  enabled: () => boolean
  host: () => Promise<SurfaceSpeakerHostSnapshot>
  synthesize: (text: string, signal: AbortSignal) => Promise<Blob | undefined>
  playOutsideStage?: (audio: Blob) => Promise<boolean>
  now?: () => number
}

/** The one playback group an opener owns, so two openers queue behind each other instead of overlapping. */
export const SURFACE_SPEAK_GROUP_LABEL = 'surface-open'
/** How long the fast model gets before its line is no longer an opener but a late reply. */
export const SURFACE_OPEN_DEADLINE_MS = 2500

const CLAUSE_BREAKS = ['，', '。', '！', '？', '；', '、', ',', '.', '!', '?', ';', '…', '~', '～']
const TRAILING_NOISE = /[\s，。、；：,.;:!！?？~～…#\-—「」『』"'“”‘’()（）[\]【】《》]+$/u

/**
 * Decides whether to ask the fast model for an opener. Ordered from cheapest to most specific so the
 * log line names the first reason that stopped it.
 */
export function shouldOpenWithSurface(gate: SurfaceOpenGate): { open: true } | { open: false, reason: string } {
  if (!gate.enabled)
    return { open: false, reason: 'switched off' }
  if (!gate.hasSurfaceRole)
    return { open: false, reason: 'no model is picked for the surface role' }
  if (gate.speaking)
    return { open: false, reason: 'she is already speaking' }
  if (gate.ownerText.trim().length === 0)
    return { open: false, reason: 'there is nothing to open on' }
  return { open: true }
}

/**
 * The prompt for the fast model. It asks for one line that acknowledges without answering: if it
 * answers, the real reply repeats it, and the two voices contradict each other.
 */
export function composeSurfaceOpenPrompt(ownerText: string, ownerName = '对方'): string {
  return [
    '你是她的嘴替，只负责「先应一声」，不负责回答。',
    `${ownerName}刚说：${ownerText.trim().slice(0, 400)}`,
    '只输出一句话，2–24 个字，像随口应门那样自然。',
    '不要回答问题，不要提问，不要总结，不要引号，不要解释。',
    `不要描述${ownerName}的动作或想法，不要替${ownerName}说话，不要提到摸、抱这类身体接触。`,
    '例：嗯，我在。/ 听见了。/ 等一下，我想想。',
  ].join('\n')
}

/**
 * Reads the fast model's answer. It keeps the first line, drops quotes and a leading "她：", and
 * refuses anything that reads like a full reply (a question, or longer than the cap).
 */
export function parseSurfaceOpen(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const firstLine = raw.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0)
  if (!firstLine)
    return undefined
  const stripped = firstLine
    .replace(/^她[:：]\s*/, '')
    .replace(/^[「『"'“”]+/, '')
    .replace(/[」』"'“”]+$/, '')
    .replace(/^[-*•]\s*/, '')
    .trim()
  if (stripped.length < 2 || stripped.length > 24)
    return undefined
  if (/[?？]/.test(stripped))
    return undefined
  if (!/[\u3400-\u9FFF]/.test(stripped))
    return undefined
  return stripped
}

/**
 * Makes a line speakable inside the opener character budget, cutting on clause boundaries
 * when possible rather than truncating mid-word.
 */
export function clampSurfaceLine(text: string, max = 24): string | undefined {
  const flat = text.replace(/\s+/gu, ' ').trim()
  if (!flat || !/[\p{L}\p{N}]/u.test(flat))
    return undefined
  const characters = Array.from(flat)
  if (characters.length <= max)
    return flat
  const head = characters.slice(0, max).join('')
  let breakAt = -1
  for (const mark of CLAUSE_BREAKS)
    breakAt = Math.max(breakAt, head.lastIndexOf(mark))
  const cut = (breakAt > 0 ? head.slice(0, breakAt) : head).replace(TRAILING_NOISE, '').trim()
  return cut.length >= 2 ? cut : undefined
}

/**
 * The identity of a line for the dedupe window. Spacing and punctuation are noise: "嗯，我在。" and
 * "嗯 我在" are the same thing to say twice.
 */
export function dedupeKeyOf(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
}

/**
 * Builds a speaker over one host.
 *
 * The speaker owns the parts that need memory across calls: the dedupe window and the open group. It
 * resolves as soon as the line is queued, never when it has finished playing — a caller about to
 * write the reply must not wait for the opener to finish.
 */
export function createSurfaceSpeaker(deps: SurfaceSpeakerDeps) {
  const now = deps.now ?? (() => Date.now())
  const spokenAt = new Map<string, number>()
  const synthesising = new Set<string>()
  let open: { playback: SurfacePlaybackHost, group: SurfacePlaybackGroup, queued: number } | undefined
  let sequence = 0

  function forgetOldLines(at: number) {
    if (spokenAt.size < 64)
      return
    for (const [key, spoken] of spokenAt) {
      if (at - spoken >= 8_000)
        spokenAt.delete(key)
    }
  }

  function groupFor(playback: SurfacePlaybackHost) {
    if (open && open.playback === playback)
      return open
    open = {
      playback,
      group: playback.openGroup(SURFACE_SPEAK_GROUP_LABEL),
      queued: 0,
    }
    return open
  }

  async function speak(text: string, options: { source?: string, signal?: AbortSignal } = {}): Promise<SurfaceSpeakStatus> {
    if (!deps.enabled())
      return 'skipped-switch-off'
    const line = clampSurfaceLine(text)
    if (!line)
      return 'skipped-empty'
    const signal = options.signal
    if (signal?.aborted)
      return 'skipped-cancelled'
    const snapshot = await deps.host()
    if (snapshot.muted)
      return 'skipped-muted'
    if (snapshot.busy)
      return 'skipped-busy'
    if (!snapshot.playback && !deps.playOutsideStage)
      return 'no-audio-host'

    const key = dedupeKeyOf(line)
    const at = now()
    const last = spokenAt.get(key)
    if (synthesising.has(key) || (last !== undefined && at - last < 8_000))
      return 'skipped-duplicate'

    synthesising.add(key)
    try {
      let audio: Blob | undefined
      try {
        audio = await deps.synthesize(line, signal ?? new AbortController().signal)
      }
      catch (error) {
        if (signal?.aborted)
          return 'skipped-cancelled'
        console.warn(`[surface] the opener could not be synthesised (${options.source ?? 'unknown source'})`, error)
        return 'failed'
      }

      if (!audio)
        return 'no-speech-provider'
      if (audio.size === 0)
        return 'failed'
      if (signal?.aborted)
        return 'skipped-cancelled'

      if (!snapshot.playback) {
        if (!(await deps.playOutsideStage?.(audio) ?? false))
          return 'no-audio-host'
        spokenAt.set(key, at)
        forgetOldLines(at)
        return 'spoken'
      }

      const entry = groupFor(snapshot.playback)
      const clipId = `${SURFACE_SPEAK_GROUP_LABEL}:${++sequence}`
      entry.queued++
      entry.group.enqueue({
        id: clipId,
        audio,
        ...(signal ? { signal } : {}),
      }).catch((error) => {
        console.warn('[surface] the opener could not be queued', error)
      }).finally(() => {
        entry.queued--
        if (entry.queued === 0) {
          if (open === entry)
            open = undefined
          entry.group.finish().catch(() => {})
        }
      })

      spokenAt.set(key, at)
      forgetOldLines(at)
      return 'spoken'
    }
    finally {
      synthesising.delete(key)
    }
  }

  return { speak }
}

/**
 * The speaker the companion uses.
 *
 * Off by default (`settings/surface-opening/enabled`): an install that never turns it on keeps every
 * current behaviour, including staying silent while it thinks.
 */
export const useSurfaceOpeningVoiceStore = defineStore('surface-opening-voice', () => {
  const enabled = useLocalStorageManualReset('settings/surface-opening/enabled', false)
  /** The same key the speech output controls write, so muting replies mutes openers too. */
  const outputMuted = useLocalStorage('settings/speech/output-muted', false)

  async function host(): Promise<SurfaceSpeakerHostSnapshot> {
    const [{ useVoiceStore }, { useSpeakingStore }] = await Promise.all([
      import('../voice'),
      import('../audio'),
    ])
    const voice = useVoiceStore()
    const speaking = useSpeakingStore()
    return {
      playback: voice.controller.playback as SurfacePlaybackHost | undefined,
      busy: voice.activeTurns.length > 0 || Boolean(speaking.nowSpeaking),
      muted: outputMuted.value === true,
    }
  }

  async function synthesize(text: string, signal: AbortSignal): Promise<Blob | undefined> {
    const { useSpeechStore } = await import('./speech')
    return await (useSpeechStore() as any).synthesizeLine(text, signal)
  }

  /**
   * Plays a line through a throwaway element. Resolves false when the browser refuses to play, which
   * the caller reports as `no-audio-host` rather than pretending she said something.
   */
  async function playOutsideStage(audio: Blob): Promise<boolean> {
    if (typeof Audio === 'undefined')
      return false
    const url = URL.createObjectURL(audio)
    const element = new Audio(url)
    try {
      await element.play()
    }
    catch (error) {
      URL.revokeObjectURL(url)
      console.warn('[surface] the opener could not be played outside the stage', error)
      return false
    }
    element.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true })
    element.addEventListener('error', () => URL.revokeObjectURL(url), { once: true })
    return true
  }

  const speaker = createSurfaceSpeaker({
    enabled: () => enabled.value === true,
    host,
    synthesize,
    playOutsideStage,
  })

  /** Queues one transient line. Never a chat message, never a turn, never a memory. */
  function speakEphemeral(text: string, options: { source?: string, signal?: AbortSignal } = {}) {
    return speaker.speak(text, options)
  }

  /**
   * Says a short line before the reply exists, and hands control back to the reply.
   */
  async function openWithSurface(options: SurfaceOpenOptions): Promise<SurfaceOpenResult> {
    const source = options.source ?? 'unknown'
    const note = (reason: string) => console.info('[surface]', `source=${source}`, reason)
    if (enabled.value !== true) {
      note('switched off')
      return { asked: false, reason: 'switched off' }
    }
    const ownerText = options.ownerText.trim()
    if (!ownerText) {
      note('nothing to open on')
      return { asked: false, reason: 'there is nothing to open on' }
    }

    const [{ useConsciousnessStore }, { useModelRolesStore }, { isRoleRouted }] = await Promise.all([
      import('./consciousness'),
      import('../model-roles'),
      import('./model-roles'),
    ])
    const consciousness = useConsciousnessStore()
    const roles = useModelRolesStore() as any
    const deep = {
      providerId: consciousness.activeProvider,
      model: consciousness.activeModel,
    }
    if (!deep.providerId || !deep.model) {
      note('no model picked for the reply')
      return { asked: false, reason: 'no model is picked for the reply' }
    }

    const snapshot = await host()
    const decision = shouldOpenWithSurface({
      enabled: true,
      hasSurfaceRole: isRoleRouted(roles.sanitized(), 'surface', deep),
      ownerText,
      speaking: snapshot.busy,
    })
    if (!decision.open) {
      note(`quiet: ${decision.reason}`)
      return { asked: false, reason: decision.reason }
    }

    const pick = roles.pick('surface', deep)
    note(`asking ${pick.providerId}/${pick.model} for one line while ${deep.model} thinks`)
    const askedAt = Date.now()
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort('the opener missed its window'), SURFACE_OPEN_DEADLINE_MS)
    const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal

    let raw: unknown
    try {
      const { useTextGeneration } = await import('../../composables/text-generation')
      raw = await (useTextGeneration().generateText(pick) as any)({
        turns: [
          {
            type: 'system',
            id: 'surface-open-instructions',
            authority: 'system',
            content: [{ type: 'text', text: '你只回一句话，不解释，不提问，不总结。' }],
          },
          {
            type: 'user',
            id: `surface-open-${askedAt}`,
            content: [{ type: 'text', text: composeSurfaceOpenPrompt(ownerText, options.ownerName) }],
          },
        ],
      }, signal)
    }
    catch {
      // Timed out or fast model failed: fall through and let the main reply proceed silently.
    }
    finally {
      clearTimeout(timer)
    }

    const line = parseSurfaceOpen(raw)
    if (!line) {
      note('the fast model said nothing usable')
      return { asked: true, reason: 'the fast model said nothing usable' }
    }

    const spoken = await speakEphemeral(line, {
      source: options.source,
      signal: options.signal,
    })
    note(spoken === 'spoken' ? `said it: ${line}` : `could not say it: ${spoken}`)
    return {
      asked: true,
      line,
      spoken,
    }
  }

  function resetState() {
    enabled.reset()
  }

  return {
    enabled,
    speakEphemeral,
    openWithSurface,
    resetState,
  }
})
