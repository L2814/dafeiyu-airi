/**
 * Phase F Round 6 (F-R6-02) — OneBot11 HTTP/action transport implementing OutboundTransport.
 *
 * Maps real OneBot11 actions (`send_private_msg` / `send_group_msg`) and receipts cleanly
 * into deterministic TransportOutcome states without blind retries on uncertain outcomes.
 */
import type { OutboundIntent, OutboundTransport, TransportOutcome } from './qq-outbound-gateway'

export interface OneBotActionCaller {
  (action: string, params: Record<string, unknown>, timeoutMs?: number): Promise<any>
}

export function buildOneBotMessageSegments(intent: OutboundIntent): Array<Record<string, unknown>> {
  if (Array.isArray(intent.payload.rawSegments) && intent.payload.rawSegments.length > 0) {
    return intent.payload.rawSegments
  }
  const segs: Array<Record<string, unknown>> = []
  if (intent.payload.replyToMessageId !== undefined && intent.payload.replyToMessageId !== null && String(intent.payload.replyToMessageId).trim()) {
    segs.push({ type: 'reply', data: { id: String(intent.payload.replyToMessageId).trim() } })
  }
  if (intent.payload.atUserId !== undefined && intent.payload.atUserId !== null && String(intent.payload.atUserId).trim()) {
    segs.push({ type: 'at', data: { qq: String(intent.payload.atUserId).trim() } })
  }
  if (intent.kind === 'text') {
    segs.push({ type: 'text', data: { text: String(intent.payload.text ?? '') } })
  }
  else if (intent.kind === 'voice') {
    segs.push({ type: 'record', data: { file: String(intent.payload.audioRef ?? '') } })
  }
  else if (intent.kind === 'sticker') {
    segs.push({ type: 'image', data: { file: String(intent.payload.stickerId ?? intent.payload.audioRef ?? ''), sub_type: 1 } })
  }
  return segs
}

function classifyOneBotError(err: unknown): TransportOutcome {
  const msg = String((err as any)?.message ?? err ?? '')
  const code = String((err as any)?.code ?? (err as any)?.cause?.code ?? '')
  const name = String((err as any)?.name ?? '')
  if (name === 'AbortError' || name === 'TimeoutError' || /timeout|timed\s*out/i.test(msg)) {
    return { status: 'timeout' }
  }
  // Connection definitely never accepted bytes => retryable pre-send error.
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || /ECONNREFUSED|ENOTFOUND/i.test(msg)) {
    return { status: 'retryable_error', reasonCode: code || 'CONNECT_REFUSED' }
  }
  // Explicit OneBot 4xx client rejection / muted / invalid target => permanent failure.
  if (/retcode=(?:100|1400|1401|1403|1404|4\d\d)|HTTP\s+4\d\d|muted|forbidden/i.test(msg)) {
    return { status: 'permanent_error', reasonCode: 'ONEBOT_REJECTED' }
  }
  // Anything else after dispatch starts (reset, lost response, 502/504) => unknown!
  return { status: 'lost_response' }
}

export function createOneBotOutboundTransport(
  callAction: OneBotActionCaller,
  options: { timeoutMs?: number } = {},
): OutboundTransport {
  const timeoutMs = options.timeoutMs ?? 15_000
  return {
    send: async (intent: OutboundIntent): Promise<TransportOutcome> => {
      const action = intent.target.type === 'group' ? 'send_group_msg' : 'send_private_msg'
      const idField = intent.target.type === 'group' ? 'group_id' : 'user_id'
      const params: Record<string, unknown> = {
        [idField]: Number(intent.target.id),
        message: buildOneBotMessageSegments(intent),
      }
      try {
        const res = await callAction(action, params, timeoutMs)
        const data = res && typeof res === 'object' && 'data' in res ? res.data : res
        if (res && typeof res === 'object' && 'retcode' in res && Number(res.retcode) !== 0) {
          const rc = Number(res.retcode)
          if (rc === 100 || rc >= 1400 && rc < 1500) {
            return { status: 'permanent_error', reasonCode: `ONEBOT_RETCODE_${rc}` }
          }
          return { status: 'lost_response' }
        }
        return { status: 'sent', messageId: data?.message_id }
      }
      catch (err) {
        return classifyOneBotError(err)
      }
    },
  }
}
