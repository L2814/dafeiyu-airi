export interface ToolTrace {
  id?: string
  name: string
  /** Human-readable label from the brain (`截屏 screen_capture`); `name` stays the raw tool id. */
  displayName?: string
  source?: 'builtin' | 'opencode'
  status: 'running' | 'done' | 'error'
  args?: string
  output?: string
  expanded?: boolean
}

export interface TranscriptEntry {
  id: string
  role: 'user' | 'assistant' | 'gift'
  sender: string
  text: string
  giftEmoji?: string
  giftName?: string
  reasoning?: string
  tools?: ToolTrace[]
  showReasoning?: boolean
  ts?: string
}

export interface DanmakuItem {
  id: string
  text: string
  sender: string
  kind: 'chat' | 'gift' | 'reply' | 'alert'
  topPct: number
  durationSec: number
  colorClass: string
}

export interface HeadSpeechBubble {
  id: string
  speaker: string
  text: string
}

export interface GiftDefinition {
  id: string
  name: string
  emoji: string
  iconUrl?: string
  badge: string
  promptHint: string
}

export type ConductorRole = 'architect' | 'implementer' | 'reviewer' | 'qa' | 'custom'
export type ConductorTrack = 'opencode' | 'lite' | 'dsh-bus'
export type ConductorWorkerStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted'

export interface ConductorWorkerTool {
  id?: string
  name: string
  status: 'running' | 'done' | 'error'
  summary?: string
}

export interface ConductorWorkerSnapshot {
  id: string
  role: ConductorRole
  roleLabel: string
  track: ConductorTrack
  title: string
  goal: string
  editableScope?: string
  forbiddenScope?: string
  acceptanceCmd?: string
  expectedOutput?: string
  status: ConductorWorkerStatus
  sessionId?: string
  dshTaskId?: string
  model?: string
  createdAt: string
  updatedAt: string
  finishedAt?: string
  summary?: string
  outputText: string
  error?: string
  tools: ConductorWorkerTool[]
}

export interface CapturedGameWindow {
  id: string
  name: string
  gameHint?: string
  stream: MediaStream
}

export type StudioBackdropMode = 'sakura' | 'dream' | 'clear'
