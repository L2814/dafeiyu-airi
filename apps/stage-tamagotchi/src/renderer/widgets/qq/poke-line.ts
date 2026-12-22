import type { QqBridgeMessage } from '../../../shared/eventa/qq-bridge'

/**
 * Pokes arrive as text with a bracketed prefix and a raw QQ number for the target. Inside the
 * panel they read better as one plain sentence, and the person looking at the panel is "you".
 */
export function pokeSentence(message: Pick<QqBridgeMessage, 'text' | 'sender' | 'isSelf' | 'poke'>): string {
  const who = message.isSelf ? '她' : (message.sender || '某人')
  if (message.poke?.atSelf)
    return `${who} 拍了拍她`
  const target = message.poke?.targetId
  if (target)
    return `${who} 拍了拍 ${target}`
  return (message.text || '').replace(/^\[拍一拍\]\s*/, '')
}

/** System notices already carry their own wording; only the bracket prefix is noise. */
export function noticeSentence(message: Pick<QqBridgeMessage, 'text'>): string {
  return (message.text || '').replace(/^\[(?:系统消息|群消息|系统)\]\s*/, '')
}
