import { getCompanionBrainUrl } from './brain'

export interface QqSession {
  convo: string
  type: 'group' | 'private'
  id: number
  title: string
  lastText: string
  lastTs: string
  lastTsMs: number
  count: number
}

export interface QqMessage {
  convo: string
  type: 'group' | 'private'
  targetId: number
  nick: string
  text: string
  /** brain 输出的 UTC ISO 时间；展示必须按本地时区格式化，不要 slice。 */
  ts: string
  tsMs: number
  isSelf?: boolean
  /** bug4：历史上混进来的工单/执行叙述，brain 默认已过滤；带 includeWork=1 才会返回。 */
  kind?: 'chat' | 'work'
}

async function json<T>(path: string): Promise<T> {
  const res = await fetch(`${getCompanionBrainUrl()}${path}`)
  if (!res.ok)
    throw new Error(`${path} -> ${res.status}`)
  return res.json() as Promise<T>
}

export async function fetchQqSessions() {
  const data = await json<{ sessions: QqSession[], selfId: number, ownerId: number }>('/qq/sessions')
  return data
}

export async function fetchQqMessages(convo: string, limit = 120) {
  const data = await json<{ convo: string, messages: QqMessage[] }>(
    `/qq/messages?convo=${encodeURIComponent(convo)}&limit=${limit}`,
  )
  return data.messages
}

export async function sendQqMessage(convo: string, text: string) {
  const res = await fetch(`${getCompanionBrainUrl()}/qq/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ convo, text }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok)
    throw new Error(body?.error || `发送失败 ${res.status}`)
  return body
}
