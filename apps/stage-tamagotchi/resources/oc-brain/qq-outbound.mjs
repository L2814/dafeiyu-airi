/** Send plain QQ text, or an explicitly voice-tagged line as a OneBot record segment. */
export function parseExplicitVoice(text) {
  const value = String(text ?? '').trim()
  if (value === '[语音]')
    return { kind: 'invalid', text: '' }
  const match = value.match(/^\[语音\]\s*([\s\S]+)$/)
  if (!match)
    return { kind: 'text', text: value }
  const spoken = match[1].trim()
  return spoken ? { kind: 'voice', text: spoken } : { kind: 'invalid', text: '' }
}

/** Injectable transport keeps the exact TTS→record path testable without real QQ. */
export async function sendQqMessage({ convo, text, cfg, ttsUrl, fetchImpl = fetch }) {
  const parsed = parseExplicitVoice(text)
  if (parsed.kind === 'invalid')
    throw new Error('voice text is empty')
  if (!['private', 'group'].includes(convo.kind) || !Number.isSafeInteger(Number(convo.id)) || Number(convo.id) <= 0)
    throw new Error('invalid QQ conversation')

  let message = parsed.text
  let timeoutMs = 15000
  if (parsed.kind === 'voice') {
    const speech = await fetchImpl(`${String(ttsUrl).replace(/\/$/, '')}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: parsed.text.slice(0, 300), voice: 'tribbie' }),
      signal: AbortSignal.timeout(60000),
    })
    if (!speech.ok)
      throw new Error(`TTS HTTP ${speech.status}`)
    const bytes = Buffer.from(await speech.arrayBuffer())
    if (!bytes.length)
      throw new Error('TTS returned empty audio')
    message = [{ type: 'record', data: { file: `base64://${bytes.toString('base64')}` } }]
    timeoutMs = 60000
  }

  const baseHttp = String(cfg.httpUrl || 'http://127.0.0.1:3000').replace(/\/$/, '')
  const endpoint = convo.kind === 'group' ? '/send_group_msg' : '/send_private_msg'
  const payload = convo.kind === 'group'
    ? { group_id: Number(convo.id), message }
    : { user_id: Number(convo.id), message }
  const headers = { 'content-type': 'application/json' }
  if (cfg.token)
    headers.authorization = `Bearer ${cfg.token}`
  const response = await fetchImpl(`${baseHttp}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const result = await response.json().catch(() => ({}))
  const messageId = result.data?.message_id ?? null
  const failed = String(result.status ?? '').toLowerCase() === 'failed' || (result.retcode !== undefined && Number(result.retcode) !== 0) || Boolean(result.error)
  const ok = response.ok && !failed && (result.status === 'ok' || result.retcode === 0 || messageId !== null)
  if (!ok)
    throw new Error(`OneBot HTTP ${response.status}: ${String(result.message || result.wording || '').slice(0, 120)}`)
  if (parsed.kind === 'voice' && (!Number.isSafeInteger(Number(messageId)) || Number(messageId) === 0))
    throw new Error('OneBot voice response has no valid message_id')
  return { kind: parsed.kind, text: parsed.text, messageId, payload }
}
