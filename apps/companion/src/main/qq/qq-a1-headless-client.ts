import { existsSync, readFileSync } from 'node:fs'

/**
 * Thin RPC client for HeadlessServer's single-writer PersistentTaskStore (`/tasks`).
 * Companion/QQ NEVER opens `agent-tasks.json` directly to prevent dual-writer races.
 * Authenticates via a dedicated >=32-byte random token (separate from audit HMAC key)
 * which is never logged or exposed to model prompts.
 */
export interface HeadlessTaskSummary {
  id: string
  goal: string
  state: string
  recoveredFromCrash?: boolean
  updatedAt?: number
  progress?: { total?: number, completed?: number, failed?: number, waiting?: number }
}

export interface HeadlessTaskClientOptions {
  baseUrl?: string
  authToken?: string
  tokenFilePath?: string
  timeoutMs?: number
}

const DEFAULT_TASKS_TOKEN_FILE = 'C:\\tmp\\airi-qq-brain\\a1-tasks.token'

function resolveTasksToken(explicit?: string, filePath?: string): string {
  const fromArg = String(explicit ?? '').trim()
  if (fromArg) return fromArg
  const fromEnv = String(process.env.AIRI_TASKS_TOKEN ?? '').trim()
  if (fromEnv) return fromEnv
  const fp = filePath || process.env.AIRI_TASKS_TOKEN_FILE || DEFAULT_TASKS_TOKEN_FILE
  try {
    if (existsSync(fp)) return readFileSync(fp, 'utf8').trim()
  }
  catch { /* fail closed server-side */ }
  return ''
}

function buildHeaders(authToken?: string, tokenFilePath?: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = resolveTasksToken(authToken, tokenFilePath)
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

export async function listHeadlessTasks(opts: HeadlessTaskClientOptions = {}): Promise<{ ok: boolean, tasks: HeadlessTaskSummary[], error?: string }> {
  const baseUrl = (opts.baseUrl || process.env.AIRI_HEADLESS_URL || 'http://127.0.0.1:18810').replace(/\/+$/, '')
  try {
    const res = await fetch(`${baseUrl}/tasks`, {
      method: 'GET',
      headers: buildHeaders(opts.authToken, opts.tokenFilePath),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 2500),
    })
    if (!res.ok) return { ok: false, tasks: [], error: `HTTP_${res.status}` }
    const data = await res.json() as any
    return { ok: Boolean(data?.ok), tasks: Array.isArray(data?.tasks) ? data.tasks : [] }
  }
  catch (err) {
    return { ok: false, tasks: [], error: String(err).slice(0, 120) }
  }
}

export async function createHeadlessTask(
  input: { id?: string, kind: 'recite' | 'health_check' | 'readonly_report', goal: string, convoHash?: string, steps?: Array<{ id: string, title?: string, idempotent?: boolean }> },
  opts: HeadlessTaskClientOptions = {},
): Promise<{ ok: boolean, task?: any, error?: string, status?: number }> {
  const baseUrl = (opts.baseUrl || process.env.AIRI_HEADLESS_URL || 'http://127.0.0.1:18810').replace(/\/+$/, '')
  try {
    const res = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: buildHeaders(opts.authToken, opts.tokenFilePath),
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
    })
    const data = await res.json().catch(() => ({})) as any
    if (!res.ok) return { ok: false, status: res.status, error: String(data?.error || `HTTP_${res.status}`) }
    return { ok: true, status: res.status, task: data?.task }
  }
  catch (err) {
    return { ok: false, error: String(err).slice(0, 120) }
  }
}

export async function cancelHeadlessTask(
  taskId: string,
  reason = 'owner_cancel',
  opts: HeadlessTaskClientOptions = {},
): Promise<{ ok: boolean, error?: string, status?: number }> {
  const baseUrl = (opts.baseUrl || process.env.AIRI_HEADLESS_URL || 'http://127.0.0.1:18810').replace(/\/+$/, '')
  try {
    const res = await fetch(`${baseUrl}/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
      headers: buildHeaders(opts.authToken, opts.tokenFilePath),
      body: JSON.stringify({ reason }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
    })
    const data = await res.json().catch(() => ({})) as any
    if (!res.ok) return { ok: false, status: res.status, error: String(data?.error || `HTTP_${res.status}`) }
    return { ok: Boolean(data?.ok), status: res.status }
  }
  catch (err) {
    return { ok: false, error: String(err).slice(0, 120) }
  }
}

export function formatHeadlessTaskLine(t: HeadlessTaskSummary): string {
  const done = t.progress?.completed ?? 0
  const total = t.progress?.total ?? 0
  const crashed = t.recoveredFromCrash ? '（崩溃恢复待确认）' : ''
  return `- [${t.state}] ${t.goal || t.id} (${done}/${total})${crashed}`
}
