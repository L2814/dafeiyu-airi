import type { ConductorWorkerSnapshot } from '../components/opencode/types'
import type { ContinuousVoiceStatus } from '../components/opencode/useContinuousVoiceCall'

export interface ConductorAnnouncement {
  workerId: string
  status: 'completed' | 'failed'
  title: string
  chatText: string
  spokenText: string
  danmakuText: string
}

export interface ConductorAnnounceGateState {
  busy: boolean
  speaking: boolean
  recording: boolean
  voiceStatus: ContinuousVoiceStatus
}

const ACTIVE_VOICE_STATES = new Set<ContinuousVoiceStatus>(['recording', 'ducking', 'transcribing'])

function compactInlineText(raw: string): string {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*`~>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function summarizeWorkerResult(worker: ConductorWorkerSnapshot, maxChars: number): string {
  const raw = worker.status === 'failed'
    ? (worker.error || worker.summary || worker.outputText || '执行异常中断')
    : (worker.summary || worker.outputText || '已完成检查')
  const compact = compactInlineText(raw)
  if (!compact)
    return worker.status === 'failed' ? '执行遇到了一点报错' : '任务已经顺利跑完了'
  if (compact.length <= maxChars)
    return compact
  return `${compact.slice(0, maxChars).trim()}…`
}

/** Determine whether live voice / chat state is idle enough to proactively announce a completed background worker. */
export function isSafeToAnnounceConductor(state: ConductorAnnounceGateState): boolean {
  if (state.busy || state.speaking || state.recording)
    return false
  return !ACTIVE_VOICE_STATES.has(state.voiceStatus)
}

/** Build chat bubble, spoken TTS line, and danmaku text for a terminal background conductor worker. */
export function buildConductorAnnouncement(worker: ConductorWorkerSnapshot): ConductorAnnouncement | null {
  if (worker.status !== 'completed' && worker.status !== 'failed')
    return null

  const title = compactInlineText(worker.title || '后台任务') || '后台任务'
  const shortTitle = title.length > 20 ? `${title.slice(0, 20)}…` : title
  const roleLabel = compactInlineText(worker.roleLabel || '后台助手') || '后台助手'
  const chatDetail = summarizeWorkerResult(worker, 260)
  const spokenDetail = summarizeWorkerResult(worker, 96)

  if (worker.status === 'failed') {
    return {
      workerId: worker.id,
      status: 'failed',
      title,
      chatText: `⚠️ 后台助手「${roleLabel}」处理「${title}」时卡住了：${chatDetail}`,
      spokenText: `主人，刚才在后台跑的${shortTitle}遇到点报错，${spokenDetail}`,
      danmakuText: `后台任务失败：${shortTitle}`,
    }
  }

  return {
    workerId: worker.id,
    status: 'completed',
    title,
    chatText: `🫧 后台助手「${roleLabel}」把「${title}」搞定啦~ ${chatDetail}`,
    spokenText: `主人，刚才放到后台的${shortTitle}已经跑好啦，${spokenDetail}`,
    danmakuText: `后台已完成：${shortTitle}`,
  }
}
