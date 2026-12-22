/**
 * Pure OpenCode Brain HTTP + SSE Skin Client (Plan B: OpenCode owns Brain, AIRI is Skin).
 * Talks directly to oc-brain runtime (default http://127.0.0.1:18800).
 */

import type {
  ConductorRole,
  ConductorTrack,
  ConductorWorkerSnapshot,
  ConductorWorkerTool,
} from '../components/opencode/types'
import type { Live2DPerformCommand } from './live2d-command'

let runtimeOverrideBase = ''

function resolveInitialBrainBase(): string {
  const envBase = import.meta.env.VITE_OC_BRAIN_URL?.trim()
  if (envBase) return envBase.replace(/\/+$/, '')
  if (typeof window !== 'undefined') {
    const qBase = new URLSearchParams(window.location.search).get('brainUrl')?.trim()
    if (qBase) return qBase.replace(/\/+$/, '')
    const stored = (() => {
      try { return localStorage.getItem('airi.brainUrl')?.trim() } catch { return '' }
    })()
    if (stored) return stored.replace(/\/+$/, '')
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      return window.location.origin
    }
  }
  return 'http://127.0.0.1:18800'
}

export function getBrainBase(): string {
  return runtimeOverrideBase || resolveInitialBrainBase()
}

export function setBrainBase(nextUrl: string): void {
  const clean = String(nextUrl || '').trim().replace(/\/+$/, '')
  runtimeOverrideBase = clean
  try {
    if (clean) localStorage.setItem('airi.brainUrl', clean)
    else localStorage.removeItem('airi.brainUrl')
  }
  catch {}
}

export const OC_BRAIN_BASE = resolveInitialBrainBase()

export interface BrainHealth {
  ok: boolean
  version?: string
  uptime?: number
  sessionID?: string | null
  model?: string
  ws?: string
}

export interface BrainToolEvent {
  type: 'tool.start' | 'tool.end'
  id?: string
  name: string
  /** Readable label for the chip; the brain keeps `name` as the raw tool id for compatibility. */
  displayName?: string
  source?: 'builtin' | 'opencode'
  input?: unknown
  ok?: boolean
  text?: string
}

export type BrainStreamEvent
  = | { type: 'text', text: string }
    | { type: 'reasoning', text: string }
    | { type: 'status', text: string, model?: string }
    | { type: 'tool.start', id?: string, name: string, displayName?: string, source?: 'builtin' | 'opencode', input?: unknown }
    | { type: 'tool.end', id?: string, name: string, displayName?: string, source?: 'builtin' | 'opencode', ok?: boolean, text?: string }
    | { type: 'usage', input: number, output: number, cacheRead?: number, cost?: number }
    | { type: 'error', code?: string | number, message: string }
    | { type: 'done', model?: string }
    | { type: 'session', sessionID: string, previousSessionID?: string, channel?: 'studio' | 'workspace', reason?: string, message?: string }
    | { type: 'conductor.worker.update', worker: ConductorWorkerSnapshot }
    | { type: 'conductor.worker.text', workerId: string, delta: string, summary?: string }
    | { type: 'conductor.worker.tool', workerId: string, tool: ConductorWorkerTool }
    | { type: 'conductor.worker.done', worker: ConductorWorkerSnapshot }
    | ({ type: 'live2d.perform' } & Live2DPerformCommand)

export interface BrainGameStatus {
  id: 'stardew' | 'rimworld' | 'factorio' | 'minecraft'
  name: string
  port: number
  online: boolean
  summary: string
  executorRunning?: boolean
  executorPid?: number
  healthNote?: string
  recentLogs?: string[]
}

export interface BrainTeamMessage {
  id: number
  ts: string
  from: string
  to?: string | null
  category: string
  message: string
}

export interface BrainFleetSnapshot {
  updatedAt: string
  games: BrainGameStatus[]
  teamMessages: BrainTeamMessage[]
  pendingJobs: number
  memoryCount: number
  watchdog: { enabled: boolean, lastAt: string, summary: string }
}

export interface BrainSessionMeta {
  id: string
  title: string
  model: string
  channel?: 'studio' | 'workspace' | 'qq'
  lastPromptTokens?: number
  createdAt: string
  updatedAt: string
  lastPreview: string
  turns: number
}

export interface BrainQqSession {
  convo: string
  type: 'group' | 'private'
  id: number
  title: string
  name?: string
  avatar?: string
  lastText: string
  lastTs: string
  lastTsMs: number
  count: number
}

export interface BrainQqMessage {
  convo: string
  type: 'group' | 'private'
  targetId: number
  ts: string
  tsMs: number
  userId: number
  nick: string
  text: string
  isSelf: boolean
  source: string
  images?: string[]
  quote?: string
  avatar?: string
}

export interface BrainMemoryItem {
  id: string
  description: string
  body: string
  importance: number
  source: string
  createdAt: string
}

export interface BrainDailyLedger {
  betterGiReady: boolean
  betterGiRoot?: string
  gameExePath?: string
  gameExeExists?: boolean
  oneDragonConfigs?: Array<{ file: string, name: string }>
  scriptGroups?: Array<{ file: string, name: string, projects: number }>
  ledger: Record<'genshin' | 'starrail', {
    lastRunDate: string
    status: string
    summary: string
    tasks: string[]
  }>
}

export interface BrainMilestoneStage {
  id: string
  stage: number
  title: string
  check: string
  macros: string
}

export interface BrainGameMilestoneState {
  gameId: string
  currentStageIndex: number
  current: BrainMilestoneStage
  completed: string[]
  dag: BrainMilestoneStage[]
  executorRunning?: boolean
  brainMode?: string
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getBrainBase()}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  const data = await res.json()
  if (!res.ok)
    throw new Error(data?.error || `HTTP ${res.status}`)
  return data as T
}

export const brainApi = {
  health: () => reqJson<BrainHealth>('/health'),
  ensureSession: (reset = false, channel?: 'studio' | 'workspace', title?: string) =>
    reqJson<{ sessionID: string, model: string, channel?: string }>('/session', {
      method: 'POST',
      body: JSON.stringify({
        title: title || (channel === 'workspace' ? '大肥鱼工作舱' : '大肥鱼 OpenCode'),
        reset,
        ...(channel ? { channel } : {}),
      }),
    }),
  switchSession: (sessionID: string) =>
    reqJson<{ sessionID: string, model: string }>('/session', {
      method: 'POST',
      body: JSON.stringify({ sessionID }),
    }),
  sessions: () => reqJson<{ currentSession: string | null, sessions: BrainSessionMeta[] }>('/sessions'),
  switchModel: (model: string) =>
    reqJson<{ ok: boolean, model: string, sessionID?: string }>('/model', {
      method: 'POST',
      body: JSON.stringify({ model }),
    }),
  state: (sessionID?: string, channel?: 'studio' | 'workspace') => {
    const params = new URLSearchParams()
    if (sessionID) params.set('sessionID', sessionID)
    if (channel) params.set('channel', channel)
    const qs = params.toString()
    return reqJson<{ sessionID: string | null, model: string, messages: Array<{ id?: string, role: 'user' | 'assistant', text: string }> }>(
      `/state${qs ? `?${qs}` : ''}`,
    )
  },
  chat: (text: string, sessionID?: string, extras?: { screenshotDataUrl?: string, screenTitle?: string, channel?: 'studio' | 'workspace' }) =>
    reqJson<{ sessionID: string, model: string, accepted: boolean, rotatedFrom?: string, rotateReason?: string, rotateMessage?: string }>('/chat', {
      method: 'POST',
      body: JSON.stringify({ text, sessionID, ...extras }),
    }),
  personaPack: () => reqJson<{
    ok: boolean
    card: { id: string, name: string, personality: string, examplesCount: number, tags: string[] }
    worldCount: number
    worldEnabledCount: number
    regexCount: number
    regexEnabledCount: number
    worldEntries?: Array<{
      id: string
      title: string
      keys: string[]
      constant: boolean
      enabled: boolean
      channels: string[]
      position: string
      priority: number
      content: string
    }>
    regexRules?: Array<{
      id: string
      name: string
      placement: string[]
      enabled: boolean
      channels: string[]
      scope: string
      pattern: string
    }>
  }>('/persona/pack'),
  togglePersonaRule: (kind: 'worldbook' | 'regex', id: string, enabled: boolean) =>
    reqJson<{ ok: boolean, worldEnabledCount: number, regexEnabledCount: number }>('/persona/toggle', {
      method: 'POST',
      body: JSON.stringify({ kind, id, enabled }),
    }),
  async importPersonaFile(file: File, kind: 'auto' | 'card' | 'worldbook' | 'regex' = 'auto'): Promise<{
    ok: boolean
    kind: string
    cardName: string
    worldImported: number
    regexImported: number
  }> {
    const ab = await file.arrayBuffer()
    const res = await fetch(`${getBrainBase()}/persona/import?kind=${encodeURIComponent(kind)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: ab,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok)
      throw new Error(data?.error || `导入失败 HTTP ${res.status}`)
    return data
  },
  transformOutput: (text: string, placement: 'output' | 'display' | 'tts' = 'output', channel: 'studio' | 'workspace' | 'qq' = 'studio') =>
    reqJson<{ ok: boolean, text: string, applied: string[] }>('/persona/transform-output', {
      method: 'POST',
      body: JSON.stringify({ text, placement, channel }),
    }),
  abort: (sessionID?: string) =>
    reqJson<{ ok: boolean }>('/abort', {
      method: 'POST',
      body: JSON.stringify({ sessionID }),
    }),
  fleetStatus: async (): Promise<BrainFleetSnapshot> => {
    const raw = await reqJson<Partial<BrainFleetSnapshot>>('/fleet/status')
    return {
      updatedAt: raw?.updatedAt || new Date().toISOString(),
      games: Array.isArray(raw?.games) ? raw.games : [],
      teamMessages: Array.isArray(raw?.teamMessages) ? raw.teamMessages : [],
      pendingJobs: Number(raw?.pendingJobs || 0),
      memoryCount: Number(raw?.memoryCount || 0),
      watchdog: raw?.watchdog && typeof raw.watchdog === 'object'
        ? {
            enabled: Boolean(raw.watchdog.enabled),
            lastAt: String(raw.watchdog.lastAt || ''),
            summary: String(raw.watchdog.summary || '内置一体化引擎运行中'),
          }
        : { enabled: false, lastAt: '', summary: '内置一体化引擎运行中' },
    }
  },
  fleetControl: (gameId: BrainGameStatus['id'], action: 'start' | 'stop' | 'restart', goal?: string) =>
    reqJson<{ ok: boolean, message: string, pid?: number }>('/fleet/control', {
      method: 'POST',
      body: JSON.stringify({ gameId, action, goal }),
    }),
  watchdog: (payload: { enabled?: boolean, runNow?: boolean }) =>
    reqJson<{ enabled: boolean, lastAt: string, summary: string }>('/watchdog', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  teamSend: (to: string, message: string, category = 'directive') =>
    reqJson<{ ok: boolean, busId?: number }>('/team/send', {
      method: 'POST',
      body: JSON.stringify({ to, message, category }),
    }),
  conductorWorkers: (status = '') =>
    reqJson<{ ok: boolean, workers: ConductorWorkerSnapshot[] }>(
      `/conductor/workers${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),
  conductorDispatch: (payload: {
    role?: ConductorRole
    roleLabel?: string
    title: string
    goal: string
    editableScope?: string
    forbiddenScope?: string
    acceptanceCmd?: string
    expectedOutput?: string
    context?: string
    track?: 'auto' | ConductorTrack
    target?: string
  }) =>
    reqJson<{ ok: boolean, worker: ConductorWorkerSnapshot }>('/conductor/dispatch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  conductorSend: (workerId: string, message: string) =>
    reqJson<{ ok: boolean, worker: ConductorWorkerSnapshot }>('/conductor/send', {
      method: 'POST',
      body: JSON.stringify({ workerId, message }),
    }),
  conductorAbort: (workerId: string, reason?: string) =>
    reqJson<{ ok: boolean, worker: ConductorWorkerSnapshot }>('/conductor/abort', {
      method: 'POST',
      body: JSON.stringify({ workerId, reason }),
    }),
  qqStatus: () => reqJson<{ ok: boolean, mode?: string, wsConnected?: boolean, httpUrl?: string, wsUrl?: string, selfId?: number, ownerId?: number, quietAll?: boolean }>('/qq/status'),
  qqQuiet: (enabled?: boolean) =>
    enabled === undefined
      ? reqJson<{ ok: boolean, enabled: boolean, detail: string }>('/qq/quiet')
      : reqJson<{ ok: boolean, enabled: boolean, detail: string }>('/qq/quiet', {
          method: 'POST',
          body: JSON.stringify({ enabled }),
        }),
  qqSessions: () => reqJson<{ sessions: BrainQqSession[], selfId: number, ownerId: number, httpUrl?: string, wsUrl?: string, quietAll?: boolean, status?: Record<string, any> }>('/qq/sessions'),
  qqMessages: (convo: string, limit = 80) =>
    reqJson<{ convo: string, messages: BrainQqMessage[] }>(`/qq/messages?convo=${encodeURIComponent(convo)}&limit=${limit}`),
  qqSend: (convo: string, text: string) =>
    reqJson<{ ok: boolean, retcode?: number, error?: string }>('/qq/send', {
      method: 'POST',
      body: JSON.stringify({ convo, text }),
    }),
  getConfig: () => reqJson<Record<string, any>>('/api/config'),
  saveConfig: (patch: Record<string, any>) =>
    reqJson<Record<string, any>>('/api/config', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  memories: (q = '', limit = 40) =>
    reqJson<{ total: number, filtered: number, items: BrainMemoryItem[] }>(
      `/memories?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),
  addMemory: (description: string, body = '', importance = 5) =>
    reqJson<{ ok: boolean, item: BrainMemoryItem }>('/memories', {
      method: 'POST',
      body: JSON.stringify({ description, body, importance }),
    }),
  dailyGrindStatus: () => reqJson<BrainDailyLedger>('/daily-grind'),
  gameMilestones: async (): Promise<{ ok: boolean, milestones: Record<string, BrainGameMilestoneState> }> => {
    const raw = await reqJson<{ ok: boolean, milestones?: Record<string, Partial<BrainGameMilestoneState> & { totalStages?: number }> }>('/games/milestones')
    const out: Record<string, BrainGameMilestoneState> = {}
    for (const [k, v] of Object.entries(raw?.milestones || {})) {
      if (!v) continue
      const dag = Array.isArray(v.dag) ? v.dag : []
      out[k] = {
        gameId: String(v.gameId || k),
        currentStageIndex: Number(v.currentStageIndex || 0),
        current: v.current!,
        completed: Array.isArray(v.completed) ? v.completed : [],
        dag,
        executorRunning: v.executorRunning,
        brainMode: v.brainMode,
      }
    }
    return { ok: Boolean(raw?.ok), milestones: out }
  },
  advanceMilestone: (gameId: string, evidence = '手动确认达标') =>
    reqJson<{ ok: boolean, progress?: string }>('/games/milestones/advance', {
      method: 'POST',
      body: JSON.stringify({ gameId, evidence }),
    }),
  /**
   * GET URL for the `<audio src>` streaming TTS path (A plan).
   * The media element starts decoding the wave header + first PCM frames as they arrive,
   * so playback begins at first-audio instead of after the whole wave has been buffered.
   * Falls back to `tts()` (blob) at the call site when the stream cannot be played.
   */
  ttsUrl(text: string, voice = 'tribbie', speed?: number, channel: 'studio' | 'workspace' = 'studio'): string {
    const params = new URLSearchParams({ text, voice, channel })
    if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0)
      params.set('speed', String(speed))
    return `${getBrainBase().replace(/\/+$/, '')}/tts?${params.toString()}`
  },
  /**
   * What did the bridge actually answer for this line? `<audio>` cannot read response
   * headers, so the page asks this while it is still silent: `audio/wav` means "keep
   * waiting" (a long line legitimately takes >100 s to its first byte), `audio/mpeg`
   * means the sidecar fell back to the slow remote engine.
   */
  async ttsStatus(text: string, voice = 'tribbie'): Promise<{ known: boolean, backend?: string, contentType?: string, streamed?: boolean } | null> {
    try {
      const params = new URLSearchParams({ text, voice })
      const res = await fetch(`${getBrainBase().replace(/\/+$/, '')}/tts/status?${params.toString()}`)
      if (!res.ok)
        return null
      return await res.json()
    }
    catch {
      return null
    }
  },
  async tts(text: string, voice = 'tribbie', channel: 'studio' | 'workspace' = 'studio', speed?: number, signal?: AbortSignal): Promise<Blob> {
    const cleanSpeed = typeof speed === 'number' && Number.isFinite(speed) && speed > 0 ? speed : undefined
    const res = await fetch(`${getBrainBase()}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, channel, ...(cleanSpeed !== undefined ? { speed: cleanSpeed } : {}) }),
      signal,
    })
    if (!res.ok)
      throw new Error(`TTS HTTP ${res.status}`)
    return res.blob()
  },
  async sttDetailed(blob: Blob, filename = 'mic.webm'): Promise<{
    text: string
    level?: { seconds?: number, peak?: number, rms?: number }
    backend?: string
    model?: string
  }> {
    const res = await fetch(`${getBrainBase()}/stt?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm' },
      body: blob,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok)
      throw new Error(data?.error || `STT HTTP ${res.status}`)
    return {
      text: String(data?.text || ''),
      level: data?.level,
      backend: data?.backend,
      model: data?.model,
    }
  },
  async stt(blob: Blob, filename = 'mic.webm'): Promise<string> {
    const res = await this.sttDetailed(blob, filename)
    return res.text
  },
  syncLive2dCatalog: (payload: {
    modelName?: string
    expressions: Array<{ name: string, fileName: string }>
    motions: Array<{ group: string, fileName: string, index: number }>
  }) =>
    reqJson<{ ok: boolean, synced: boolean, expressionsCount: number, motionsCount: number }>('/live2d/catalog', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  subscribeEvents(sessionID: string | null, onEvent: (evt: BrainStreamEvent) => void, onStatus?: (open: boolean) => void): () => void {
    const url = `${getBrainBase()}/events${sessionID ? `?sessionID=${encodeURIComponent(sessionID)}` : ''}`
    const es = new EventSource(url)
    es.onopen = () => onStatus?.(true)
    es.onerror = () => onStatus?.(false)
    es.onmessage = (e) => {
      try {
        const evt = JSON.parse(e.data) as BrainStreamEvent
        onEvent(evt)
      }
      catch {}
    }
    return () => es.close()
  },
}
