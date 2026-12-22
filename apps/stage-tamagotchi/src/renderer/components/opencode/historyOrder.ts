import type { TranscriptEntry } from './types'

export interface RawBrainStateMessage {
  id?: string
  role: 'user' | 'assistant'
  text: string
}

/**
 * OpenCode `/state` returns `oc.message.list` in descending order (newest first),
 * whereas live chat/SSE turns append chronologically at the bottom (`oldest -> newest`).
 * Normalize `/state` history to chronological order so entering 直播间 or 工作舱
 * always lands on the latest messages at the bottom of the timeline.
 */
export function normalizeStateMessagesChronological<T extends RawBrainStateMessage>(messages: readonly T[]): T[] {
  if (messages.length <= 1)
    return [...messages]

  const firstId = messages[0]?.id
  const lastId = messages[messages.length - 1]?.id
  if (firstId && lastId) {
    if (firstId > lastId)
      return [...messages].reverse()
    if (firstId < lastId)
      return [...messages]
  }

  return [...messages].reverse()
}

export function mapBrainMessagesToEntries(
  messages: readonly RawBrainStateMessage[],
  assistantName: string,
): TranscriptEntry[] {
  return normalizeStateMessagesChronological(messages).map((m, i) => ({
    id: m.id || `hist-${i}`,
    role: m.role,
    sender: m.role === 'user' ? '主人' : assistantName,
    text: m.text,
  }))
}
