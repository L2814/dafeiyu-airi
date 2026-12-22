import type { ConductorWorkerSnapshot } from '../components/opencode/types'
import { describe, expect, it } from 'vitest'
import { buildConductorAnnouncement, isSafeToAnnounceConductor } from './conductor-announcer'

function makeWorker(overrides: Partial<ConductorWorkerSnapshot> = {}): ConductorWorkerSnapshot {
  return {
    id: 'w-1',
    role: 'qa',
    roleLabel: '验证 QA',
    track: 'lite',
    title: '全量语音与 TTS 回归验证',
    goal: 'verify voice & tts',
    status: 'completed',
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:10Z',
    finishedAt: '2026-12-16T00:00:10Z',
    summary: '**27 项检查全部通过**，语音延迟维持在 1.1 秒左右。',
    outputText: '',
    tools: [],
    ...overrides,
  }
}

describe('conductor-announcer', () => {
  it('formats friendly completion and failure announcements without markdown noise', () => {
    const ok = buildConductorAnnouncement(makeWorker())
    expect(ok).not.toBeNull()
    expect(ok?.status).toBe('completed')
    expect(ok?.chatText).toContain('全量语音与 TTS 回归验证')
    expect(ok?.chatText).toContain('27 项检查全部通过')
    expect(ok?.spokenText).not.toContain('**')
    expect(ok?.spokenText).toContain('主人')

    const failed = buildConductorAnnouncement(makeWorker({
      id: 'w-2',
      status: 'failed',
      error: '服务 8932 端口超时未响应',
      summary: undefined,
    }))
    expect(failed?.status).toBe('failed')
    expect(failed?.chatText).toContain('服务 8932 端口超时未响应')
    expect(failed?.spokenText).toContain('遇到点报错')
  })

  it('ignores non-terminal or aborted workers', () => {
    expect(buildConductorAnnouncement(makeWorker({ status: 'running' }))).toBeNull()
    expect(buildConductorAnnouncement(makeWorker({ status: 'aborted' }))).toBeNull()
  })

  it('defers announcement while user or assistant audio/turn is active', () => {
    expect(isSafeToAnnounceConductor({ busy: false, speaking: false, recording: false, voiceStatus: 'listening' })).toBe(true)
    expect(isSafeToAnnounceConductor({ busy: false, speaking: false, recording: false, voiceStatus: 'off' })).toBe(true)
    expect(isSafeToAnnounceConductor({ busy: true, speaking: false, recording: false, voiceStatus: 'listening' })).toBe(false)
    expect(isSafeToAnnounceConductor({ busy: false, speaking: true, recording: false, voiceStatus: 'listening' })).toBe(false)
    expect(isSafeToAnnounceConductor({ busy: false, speaking: false, recording: true, voiceStatus: 'listening' })).toBe(false)
    expect(isSafeToAnnounceConductor({ busy: false, speaking: false, recording: false, voiceStatus: 'recording' })).toBe(false)
    expect(isSafeToAnnounceConductor({ busy: false, speaking: false, recording: false, voiceStatus: 'ducking' })).toBe(false)
    expect(isSafeToAnnounceConductor({ busy: false, speaking: false, recording: false, voiceStatus: 'transcribing' })).toBe(false)
  })
})
