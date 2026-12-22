export function getCompanionBrainUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search)
    const fromQuery = params.get('brainUrl')?.trim()
    if (fromQuery) return fromQuery.replace(/\/+$/, '')
    const stored = window.localStorage.getItem('airi.brainUrl')?.trim()
    if (stored) return stored.replace(/\/+$/, '')
  }
  catch {}
  return 'http://127.0.0.1:18800'
}

export const BRAIN = getCompanionBrainUrl()

export interface SessionMeta {
  id: string
  title?: string
  model?: string
  updatedAt?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
}

export interface BrainEvent {
  type: 'text' | 'reasoning' | 'tool.start' | 'tool.end' | 'done' | 'status' | 'error' | string
  text?: string
  name?: string
  message?: string
  model?: string
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getCompanionBrainUrl()}${path}`, init)
  if (!res.ok)
    throw new Error(`${path} -> ${res.status}`)
  return await res.json() as T
}

export async function fetchSessions(): Promise<{ sessions: SessionMeta[], currentSession: string | null }> {
  const data = await json<{ sessions?: SessionMeta[], currentSession?: string | null }>('/sessions')
  const sessions = [...(data.sessions ?? [])].sort((a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? ''))
  return { sessions, currentSession: data.currentSession ?? null }
}

export async function fetchState(sessionID: string): Promise<{ messages: ChatMessage[], model: string, sessionID?: string, sessionReset?: boolean }> {
  try {
    const data = await json<{ messages?: ChatMessage[], model?: string }>(`/state?sessionID=${encodeURIComponent(sessionID)}`)
    return { messages: data.messages ?? [], model: data.model ?? '' }
  }
  catch (error) {
    // Brain restarts (engine upgrade, crash, watchdog) drop its in-memory session
    // while this window still holds the old id. Rebinding is unavoidable, but it
    // must not be silent: silence is exactly how "she forgot what we just said"
    // stays invisible in the UI.
    const message = String((error as Error)?.message ?? '')
    if (message.includes('500') || message.includes('404')) {
      console.error(`[brain] session ${sessionID} is gone (${message}); rebinding to a fresh session`)
      const rebind = await newSession().catch((err) => {
        console.error(`[brain] rebind failed: ${String(err)}`)
        return null
      })
      if (rebind) {
        const data = await json<{ messages?: ChatMessage[], model?: string }>(`/state?sessionID=${encodeURIComponent(rebind)}`)
        return { messages: data.messages ?? [], model: data.model ?? '', sessionID: rebind, sessionReset: true }
      }
    }
    throw error
  }
}

export async function newSession(title?: string): Promise<string> {
  const data = await json<{ sessionID: string }>('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title }),
  })
  return data.sessionID
}

export async function useSession(sessionID: string): Promise<void> {
  await json('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionID }),
  })
}

export async function renameSession(sessionID: string, title: string): Promise<void> {
  await json('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionID, title }),
  })
}

export async function sendChat(text: string): Promise<void> {
  await json('/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
}

export async function abortChat(): Promise<void> {
  await json('/abort', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
}

export function subscribeEvents(onEvent: (event: BrainEvent) => void, sessionID?: string | null): () => void {
  const base = getCompanionBrainUrl()
  const url = sessionID ? `${base}/events?sessionID=${encodeURIComponent(sessionID)}` : `${base}/events`
  const source = new EventSource(url)
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data) as BrainEvent)
    }
    catch {}
  }
  return () => source.close()
}
