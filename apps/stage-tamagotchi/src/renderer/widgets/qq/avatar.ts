import type { QqBridgeAvatarRef, QqBridgeConversation, QqBridgeMessage } from '../../../shared/eventa/qq-bridge'

const QQ_ID = /^\d{1,20}$/
const AVATAR_DATA_URL = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/
const MAX_AVATAR_DATA_URL_CHARS = 360_000

export function conversationAvatarRef(key: string): QqBridgeAvatarRef | undefined {
  const match = /^(group|private):(\d{1,20})$/.exec(key)
  return match ? { kind: match[1] === 'group' ? 'group' : 'user', id: match[2]! } : undefined
}

export function avatarKey(kind: QqBridgeAvatarRef['kind'], id: string): string {
  return `${kind}:${id}`
}

export function isSafeAvatarDataUrl(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_AVATAR_DATA_URL_CHARS
    && AVATAR_DATA_URL.test(value)
}

export function collectAvatarRefs(
  currentKey: string,
  rows: readonly QqBridgeMessage[],
  conversations: readonly QqBridgeConversation[],
  maxRefs = 80,
): Map<string, QqBridgeAvatarRef> {
  const refs = new Map<string, QqBridgeAvatarRef>()
  const addConversation = (key: string) => {
    const ref = conversationAvatarRef(key)
    if (ref)
      refs.set(avatarKey(ref.kind, ref.id), ref)
  }

  addConversation(currentKey)
  for (const row of rows) {
    if (row.userId && QQ_ID.test(row.userId))
      refs.set(avatarKey('user', row.userId), { kind: 'user', id: row.userId })
  }
  for (const conversation of conversations)
    addConversation(conversation.key)

  return new Map([...refs.entries()].slice(0, Math.max(0, maxRefs)))
}
