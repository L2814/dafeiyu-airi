import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

export interface QqBridgeConversation {
  key: string
  label: string
  unreadCount: number
  lastMessage?: {
    sender?: string
    text?: string
    at?: number
  }
}

export interface QqBridgeMedia {
  kind: 'image' | 'sticker' | 'face' | 'video-file' | 'voice'
  /** QQ file name — the bridge turns it into bytes through its media cache. */
  file?: string
  /** Direct QQ image URL; a fallback when the file name no longer resolves. */
  url?: string
  faceId?: string
  emojiId?: string
  /** What the bridge already knows about this picture, e.g. "[表情:给你糖吃]". */
  summary?: string
}

/** A poke the bridge recognised as its own event rather than as text. */
export interface QqBridgePoke {
  /** Who got poked, when the bridge knew the id. */
  targetId?: string
  /** The target's display name as the bridge saw it. */
  targetName?: string
  /** The poke was aimed at the human who owns this machine. */
  atOwner?: boolean
  /** The poke was aimed at the companion's own account. */
  atSelf?: boolean
}

export interface QqBridgeQuote {
  sender?: string
  text?: string
  mediaCount: number
}

export interface QqBridgeMessage {
  seq?: number
  at?: number
  sender?: string
  /** Numeric QQ id when the bridge retained the sender identity. */
  userId?: string
  text: string
  /** Pictures, faces and short videos the message carried. */
  media?: QqBridgeMedia[]
  /** The message this one replies to, as the bridge already extracted it. */
  quoted?: QqBridgeQuote
  /** How many merged-forward messages are behind this one. */
  forwardCount?: number
  /** The forward ids, so the panel can ask the bridge to expand them on demand. */
  forwardIds?: string[]
  /** Event kind when the bridge named one ("poke", "system"); absent for ordinary chat. */
  kind?: 'poke' | 'system'
  /** Who poked whom, for the events the panel renders as a line instead of a bubble. */
  poke?: QqBridgePoke
  /** The companion's own account wrote it. */
  isSelf: boolean
  /** The owner typed it by hand — the companion should let them finish. */
  isOwner?: boolean
}

export interface QqBridgeStatus {
  ok: boolean
  error?: string
}

export interface QqBridgeConversations {
  ok: boolean
  conversations: QqBridgeConversation[]
  error?: string
}

export interface QqBridgeRecent {
  ok: boolean
  key?: string
  messages: QqBridgeMessage[]
  error?: string
}

export interface QqBridgeSendResult {
  ok: boolean
  key?: string
  /** The bridge message id of what was sent. */
  sent?: number
  cancelled?: boolean
  preempted?: boolean
  ownerActiveAt?: number
  dryRun?: boolean
  hint?: string
  warn?: string
  error?: string
}

export interface QqBridgeAttention {
  key: string
  label: string
  count: number
  at: number
  preview: string
  sender?: string
  /** Why she is looking at this conversation at all (see `evaluateQqWake`). */
  reason?: 'bootstrap' | 'private' | 'mention' | 'keyword' | 'question' | 'growth'
  /** The same reason in words, ready to show in a notice. */
  reasonText?: string
}

/**
 * Plain IPC channel for proactivity pushes. Main-process emits do not reach the
 * renderer's eventa context in this app, so the watcher sends on a raw channel
 * instead — the preload already exposes `ipcRenderer` to the renderer.
 */
export const QQ_BRIDGE_ATTENTION_CHANNEL = 'qq-bridge:attention'

export const qqBridgeGetConversations = defineInvokeEventa<QqBridgeConversations>('eventa:invoke:qq-bridge:conversations')
export const qqBridgeGetRecent = defineInvokeEventa<QqBridgeRecent, { key: string, limit?: number }>('eventa:invoke:qq-bridge:recent')
export const qqBridgeSendMessage = defineInvokeEventa<QqBridgeSendResult, { key: string, text: string, replyToMessageId?: number | string, force?: boolean }>('eventa:invoke:qq-bridge:send')

/**
 * Speak a line into a QQ conversation with her own voice.
 *
 * The bridge already knows how to turn a local audio file into a QQ voice message
 * (it converts to SILK on the way out), so this only has to hand it bytes: main
 * drops them into the bridge's voice library and asks the bridge to send that file.
 * Doing the TTS in the renderer keeps her real voice; doing the send in the bridge
 * keeps one place accountable for what leaves the machine.
 */
export interface QqBridgeVoiceRequest {
  key: string
  /** Raw base64 of the audio file, without a `data:` prefix. */
  audio: string
  /** Container of `audio`; anything the bridge's ffprobe understands. */
  format?: 'mp3' | 'wav' | 'ogg' | 'm4a' | 'opus'
  /** Shows up in the bridge's activity log, e.g. the first few words. */
  label?: string
}

export interface QqBridgeVoiceResult {
  ok: boolean
  messageId?: string
  /** Bridge's own description of what it sent, when it says anything. */
  detail?: string
  error?: string
}

export const qqBridgeSendVoice = defineInvokeEventa<QqBridgeVoiceResult, QqBridgeVoiceRequest>('eventa:invoke:qq-bridge:voice')

export interface QqBridgeMediaRequest {
  file?: string
  alt?: string
}

export interface QqBridgeMediaResult {
  ok: boolean
  /** `data:` URL so the panel never has to hold the console token. */
  dataUrl?: string
  mimeType?: string
  error?: string
}

export interface QqBridgeAvatarRef {
  kind: 'group' | 'user'
  id: string
}

export interface QqBridgeAvatarRequest {
  refs: QqBridgeAvatarRef[]
}

export interface QqBridgeAvatarResult {
  ok: boolean
  /** Valid QQ IDs mapped to image data URLs; missing IDs simply use the UI fallback. */
  avatars: Record<string, string>
}

export const qqBridgeMedia = defineInvokeEventa<QqBridgeMediaResult, QqBridgeMediaRequest>('eventa:invoke:qq-bridge:media')
export const qqBridgeAvatar = defineInvokeEventa<QqBridgeAvatarResult, QqBridgeAvatarRequest>('eventa:invoke:qq-bridge:avatar')

export interface QqBridgeForwardNode {
  sender?: string
  text: string
}

export interface QqBridgeForwardResult {
  ok: boolean
  messages: QqBridgeForwardNode[]
  total?: number
  error?: string
}

export const qqBridgeForward = defineInvokeEventa<QqBridgeForwardResult, { key: string, id: string }>('eventa:invoke:qq-bridge:forward')

/**
 * One generic channel for the bridge's richer social capabilities (memory, recall,
 * slang, affinity, stickers, poke, persona, draw). `action` selects the endpoint;
 * main owns the auth split (console token for reads, per-session agent token for
 * writes) and the human-approval gate for anything that leaves the machine, so the
 * renderer never holds a token and cannot bypass the confirmation dialog.
 */
export interface QqBridgeSocialRequest {
  action: string
  key: string
  params?: Record<string, unknown>
}

export interface QqBridgeSocialResult {
  ok: boolean
  /** The bridge's response payload (everything except its own `ok` flag). */
  data?: unknown
  /** The human declined the confirmation dialog for a send. */
  cancelled?: boolean
  error?: string
}

export const qqBridgeSocial = defineInvokeEventa<QqBridgeSocialResult, QqBridgeSocialRequest>('eventa:invoke:qq-bridge:social')

export const qqBridgeStatus = defineEventa<QqBridgeStatus>('eventa:event:qq-bridge:status')
