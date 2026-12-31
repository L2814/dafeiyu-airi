export function checkToolOutcome(name, result) {
  if (result?.ok === false || result?.success === false || result?.isError === true
    || ['failed', 'error', 'cancelled', 'aborted'].includes(result?.status)
    || (Number.isInteger(result?.exitCode) && result.exitCode !== 0)) {
    const code = result.exitCode ?? result.status ?? 'failed'
    throw new Error(`${name} failed (${code}): ${String(result.error?.message || result.error || result.message || 'no success receipt').slice(0, 240)}`)
  }
  return result
}

export function verifyFileBytes(expected, actual) {
  if (!actual.equals(expected))
    throw new Error('Write not verified. Read the file before retrying.')
  return { ok: true, verified: true, bytes: actual.length }
}

export function readBusReceipt(text) {
  const line = text.split(/\r?\n/).find(s => s.trim().startsWith('data:'))
  const rpc = JSON.parse(line ? line.trim().slice(5).trim() : text)
  if (rpc?.error || !rpc?.result) throw new Error('Missing bus receipt')
  const result = checkToolOutcome('bus', rpc.result)
  const raw = result.content?.[0]?.text
  if (typeof raw !== 'string') return result
  if (!raw.trim()) throw new Error('Empty bus receipt')
  if (!/^[\s]*[\[{]/.test(raw)) return { raw }
  return checkToolOutcome('bus', JSON.parse(raw))
}

export function sdkOutcome(event, name) {
  if (event.type !== 'session.tool.success') return 'error'
  const d = event.data ?? event.properties ?? event
  const state = d.part?.state ?? d.state ?? d
  const meta = state.metadata ?? d.metadata ?? d.output?.metadata ?? {}
  if (state.status === 'failed' || state.status === 'error') return 'error'
  if (name === 'shell' || name === 'bash') {
    const code = meta.exit ?? meta.exitCode ?? d.exitCode
    if (Number.isInteger(code)) return code === 0 ? 'done' : 'error'
    if (meta.status === 'running') return 'running'
    return 'unverified'
  }
  try {
    checkToolOutcome(name, d.output ?? d.result)
    return 'done'
  }
  catch {
    return 'error'
  }
}
