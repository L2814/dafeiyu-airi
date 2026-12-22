import type { createContext } from '@moeru/eventa/adapters/electron/main'

import type { QqBridgeConversation, QqBridgeConversations, QqBridgeForwardNode, QqBridgeForwardResult, QqBridgeMedia, QqBridgeMediaResult, QqBridgeMessage, QqBridgePoke, QqBridgeQuote, QqBridgeRecent, QqBridgeSendResult, QqBridgeSocialRequest, QqBridgeSocialResult, QqBridgeVoiceRequest, QqBridgeVoiceResult } from '../../../shared/eventa/qq-bridge'

import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'

import { qqBridgeAvatar, qqBridgeForward, qqBridgeGetConversations, qqBridgeGetRecent, qqBridgeMedia, qqBridgeSendMessage, qqBridgeSendVoice, qqBridgeSocial } from '../../../shared/eventa/qq-bridge'
import { fetchQqAvatar, isValidQqId, MAX_AVATAR_BATCH_SIZE } from './qq-avatar'
import { createQqSender, findOwnerActiveAt, readAgentTokenFromStateFile } from './qq-send'

const DEFAULT_URL = 'http://127.0.0.1:3100'
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_MEDIA_BYTES = 6 * 1024 * 1024
const MAX_VOICE_BYTES = 8 * 1024 * 1024
const VOICE_FORMATS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'opus'])
const MEDIA_TIMEOUT_MS = 20_000
/**
 * The native OneBot service owns this file: the gateway url and token live there.
 * This module only reads it, so AIRI never compiles or logs the token.
 */
const ONEBOT_CONFIG_PATH = 'C:\\tmp\\airi-qq-onebot\\config.json'
const ONEBOT_DEFAULT_URL = 'http://127.0.0.1:3000'
const ONEBOT_TIMEOUT_MS = 6_000
const ONEBOT_MEDIA_TIMEOUT_MS = 6_000
const ONEBOT_PREVIEW_BUDGET_MS = 2_500
const ONEBOT_PREVIEW_CONCURRENCY = 8
const ONEBOT_FRIEND_PREVIEWS = 20
const ONEBOT_FORWARD_NODE_CHARS = 600
const ONEBOT_QUOTE_CHARS = 120
const MAX_MESSAGE_MEDIA = 4

/** Streams bytes with a hard cap so one huge picture cannot flood the IPC hop. */
async function readBoundedBytes(response: Response, limit: number): Promise<Uint8Array> {
  const body = response.body
  if (!body)
    return new Uint8Array(await response.arrayBuffer())
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done)
      break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => undefined)
      throw new Error(`response over ${limit} bytes`)
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}
const SESSION_KEY_PATTERN = /^(?:group|private):\d{1,20}$/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const MAX_CONVERSATIONS = 100
const MAX_MESSAGE_CHARS = 2000
const DEFAULT_STATE_FILE = 'state/social-v2.json'

/**
 * The bridge serves an admin console. Only a loopback HTTP origin with no
 * credentials, path, query or fragment may be used, so a mistyped or injected
 * `QQ_BRIDGE_URL` cannot silently point the main process at a remote host.
 */
export function validateBridgeBase(baseValue: string) {
  const raw = baseValue.trim()
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    throw new Error('Invalid QQ_BRIDGE_URL')
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname))
    throw new Error('QQ bridge must use a loopback HTTP URL')
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
    throw new Error('QQ bridge URL must not contain credentials, path, query or fragment')
  return url.port ? `http://${url.hostname === '[::1]' ? '[::1]' : url.hostname}:${url.port}` : `http://${url.hostname}`
}

export function isValidSessionKey(value: unknown): value is string {
  return typeof value === 'string' && SESSION_KEY_PATTERN.test(value)
}

export function normalizeAvatarRefs(input: unknown) {
  const refs = input && typeof input === 'object' && Array.isArray((input as { refs?: unknown }).refs)
    ? (input as { refs: unknown[] }).refs.slice(0, MAX_AVATAR_BATCH_SIZE)
    : []
  const unique = new Map<string, { kind: 'group' | 'user', id: string }>()
  for (const item of refs) {
    if (!item || typeof item !== 'object')
      continue
    const ref = item as Record<string, unknown>
    if ((ref.kind !== 'group' && ref.kind !== 'user') || !isValidQqId(ref.id))
      continue
    unique.set(`${ref.kind}:${ref.id}`, { kind: ref.kind, id: ref.id })
  }
  return unique
}

function text(value: unknown, limit = MAX_MESSAGE_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

function timestamp(...candidates: unknown[]): number | undefined {
  for (const candidate of candidates) {
    const value = Number(candidate)
    if (Number.isFinite(value) && value > 0) return value
  }
  return undefined
}

/** Projects a bridge message onto the fields the renderer is allowed to see. */
export function projectMessage(raw: unknown): QqBridgeMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const media = projectMedia(source.media)
  // A voice note arrives with no text at all. Dropping it here left the panel with nothing to show and
  // the sentence "[语音]" nowhere to come from, so the placeholder is written only when the media itself
  // already says the message is a voice note — the panel then renders the clip next to the label.
  const spoken = media.media?.some(entry => entry.kind === 'voice')
  const body = text(source.text) ?? text(source.plain) ?? (spoken ? '[语音]' : undefined)
  if (!body) return null
  const seq = Number(source.seq)
  const userId = String(source.userId ?? source.user_id ?? source.senderId ?? '')
  return {
    ...(Number.isSafeInteger(seq) && seq >= 0 ? { seq } : {}),
    ...(timestamp(source.time, source.at, source.ts) ? { at: timestamp(source.time, source.at, source.ts) } : {}),
    ...(text(source.sender, 80) ? { sender: text(source.sender, 80) } : {}),
    ...(isValidQqId(userId) ? { userId } : {}),
    isSelf: source.isSelf === true,
    // The bridge marks the owner's own messages separately; keeping the two flags
    // apart is what lets the companion tell "I said this" from "my human said this".
    ...(source.isOwner === true && source.isSelf !== true ? { isOwner: true } : {}),
    text: body,
    ...media,
    ...projectQuote(source.quoted),
    ...projectForward(source.forwardIds),
    ...projectKind(source.kind, source.poke),
  }
}

const MEDIA_NAME_RE = /\.(?:jpe?g|png|gif|webp|bmp|silk|amr|mp3|wav|ogg|m4a|opus)$/i
const MEDIA_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:qpic\.cn|qq\.com|qq\.com\.cn|gtimg\.cn)(?::\d+)?\//i
const ONEBOT_RECORD_TOKEN_RE = /^[\w.-]{1,200}$/

/**
 * Allows QQ CDN URLs, opaque OneBot record tokens, and supported local media paths.
 * Local paths are bounded to the configured media directory again when bytes are read.
 */
function isPathLikeMediaRef(value: string): boolean {
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith('\\\\')
}

export function isMediaRef(value: unknown): value is string {
  if (typeof value !== 'string')
    return false
  const candidate = value.trim()
  if (candidate.length < 1 || candidate.length > 1024)
    return false
  if (/^file:\/\//i.test(candidate))
    return false
  if (!isPathLikeMediaRef(candidate) && candidate.split(/[\\/]/).some(part => part === '..'))
    return false
  if (isPathLikeMediaRef(candidate))
    return MEDIA_NAME_RE.test(candidate)
  if (candidate !== '.' && candidate !== '..' && ONEBOT_RECORD_TOKEN_RE.test(candidate) && !candidate.includes('..'))
    return true
  if (MEDIA_URL_RE.test(candidate))
    return true
  if (MEDIA_NAME_RE.test(candidate))
    return true
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(candidate))
    return false
  if ((candidate.includes('/') || candidate.includes('\\')) && !isPathLikeMediaRef(candidate))
    return false
  const rejected = '<>|"?*'
  for (const char of candidate) {
    const code = char.charCodeAt(0)
    if (code < 32 || code === 127 || rejected.includes(char) || char === String.fromCharCode(92))
      return false
  }
  return true
}

function projectMedia(raw: unknown): { media?: QqBridgeMedia[] } {
  if (!Array.isArray(raw))
    return {}
  const media: QqBridgeMedia[] = []
  for (const item of raw.slice(0, 4)) {
    if (!item || typeof item !== 'object')
      continue
    const source = item as Record<string, unknown>
    const kind = source.kind === 'face' || source.kind === 'sticker' || source.kind === 'video-file' || source.kind === 'voice' ? source.kind : 'image'
    const file = isMediaRef(source.file) ? String(source.file) : undefined
    const url = isMediaRef(source.url) ? String(source.url) : undefined
    const faceId = text(source.faceId, 40)
    if (!file && !url && !faceId)
      continue
    media.push({
      kind,
      ...(file ? { file } : {}),
      ...(url ? { url } : {}),
      ...(faceId ? { faceId } : {}),
      ...(text(source.emojiId, 60) ? { emojiId: text(source.emojiId, 60)! } : {}),
      ...(text(source.summary, 120) ? { summary: text(source.summary, 120)! } : {}),
    })
  }
  return media.length ? { media } : {}
}

function projectQuote(raw: unknown): { quoted?: QqBridgeQuote } {
  if (!raw || typeof raw !== 'object')
    return {}
  const source = raw as Record<string, unknown>
  const body = text(source.text, 120)
  const mediaCount = Array.isArray(source.media) ? source.media.length : 0
  if (!body && !mediaCount)
    return {}
  return {
    quoted: {
      ...(text(source.sender, 40) ? { sender: text(source.sender, 40)! } : {}),
      ...(body ? { text: body } : {}),
      mediaCount,
    },
  }
}

/**
 * Pokes and system notices are events, not speech: the panel draws them as a line across the
 * conversation instead of a bubble, so the kind and its target have to survive the projection.
 */
function projectKind(kind: unknown, poke: unknown): { kind?: 'poke' | 'system', poke?: QqBridgePoke } {
  if (kind !== 'poke' && kind !== 'system')
    return {}
  if (kind === 'system')
    return { kind }
  if (!poke || typeof poke !== 'object')
    return { kind }
  const source = poke as Record<string, unknown>
  const targetId = isValidQqId(String(source.targetId ?? '')) ? String(source.targetId) : undefined
  return {
    kind,
    poke: {
      ...(targetId ? { targetId } : {}),
      ...(source.targetIsSelf === true ? { atSelf: true } : {}),
    },
  }
}

function projectForward(raw: unknown): { forwardCount?: number, forwardIds?: string[] } {
  if (!Array.isArray(raw) || !raw.length)
    return {}
  const ids = raw.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, 3)
  return { forwardCount: raw.length, ...(ids.length ? { forwardIds: ids } : {}) }
}

/** Projects a conversation summary, dropping wake config and other console internals. */
export function projectConversation(raw: unknown): QqBridgeConversation | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  if (!isValidSessionKey(source.key)) return null
  const last = source.lastMessage && typeof source.lastMessage === 'object'
    ? source.lastMessage as Record<string, unknown>
    : null
  const preview = text(last?.text, 80)
  const unreadCount = Number(source.unreadCount)
  return {
    key: source.key,
    label: text(source.label, 80) ?? source.key,
    unreadCount: Number.isFinite(unreadCount) && unreadCount > 0 ? Math.floor(unreadCount) : 0,
    ...(preview
      ? {
          lastMessage: {
            ...(text(last?.sender, 80) ? { sender: text(last?.sender, 80) } : {}),
            text: preview,
            ...(timestamp(last?.at) ? { at: timestamp(last?.at) } : {}),
          },
        }
      : {}),
  }
}

export interface QqBridgeClientConfig {
  base: string
  token: string
}

export function resolveClientConfig(env: Record<string, string | undefined> = process.env): QqBridgeClientConfig {
  const base = validateBridgeBase(env.QQ_BRIDGE_URL || DEFAULT_URL)
  const token = env.QDB_CONSOLE_TOKEN?.trim()
  if (!token) throw new Error('Set QDB_CONSOLE_TOKEN in the AIRI process environment')
  return { base, token }
}

async function readBoundedText(response: Response, limit = MAX_RESPONSE_BYTES): Promise<string> {
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > limit)
    throw new Error('QQ bridge response exceeded size limit')
  if (!response.body)
    return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value)
        continue
      total += value.byteLength
      if (total > limit) {
        throw new Error('QQ bridge response exceeded size limit')
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8').decode(merged)
}

async function readBridgeRecord(response: Response): Promise<Record<string, unknown>> {
  const body = await readBoundedText(response)
  if (!response.ok) {
    // The bridge explains refusals in Chinese (e.g. a missing console token).
    // Surface that text so the user can fix it, but never echo the payload.
    let detail = ''
    try {
      const parsed = JSON.parse(body) as { error?: unknown }
      detail = typeof parsed.error === 'string' ? parsed.error.slice(0, 200) : ''
    }
    catch {}
    throw new Error(`QQ bridge returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
  }
  let data: unknown
  try {
    data = JSON.parse(body)
  }
  catch {
    throw new Error('QQ bridge returned invalid JSON')
  }
  if (!data || typeof data !== 'object')
    throw new Error('QQ bridge returned an unexpected payload')
  const record = data as Record<string, unknown>
  if (record.ok === false)
    throw new Error(text(record.error, 200) ?? 'QQ bridge request failed')
  return record
}

async function bridgeGet(config: QqBridgeClientConfig, path: string, extraHeaders: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const { base, token } = config
  const response = await fetch(new URL(path, `${base}/`), {
    headers: { 'x-console-token': token, accept: 'application/json', ...extraHeaders },
    signal: AbortSignal.timeout(8_000),
    redirect: 'error',
  })
  return readBridgeRecord(response)
}

async function bridgePost(
  config: QqBridgeClientConfig,
  path: string,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const { base, token } = config
  const response = await fetch(new URL(path, `${base}/`), {
    method: 'POST',
    headers: {
      'x-console-token': token,
      'content-type': 'application/json',
      'accept': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  })
  return readBridgeRecord(response)
}

/**
 * Where the bridge keeps its voice library.
 *
 * The bridge resolves a relative `file` against `socialV2.voice.dir`, so main writes
 * into `<library>/tts/` and tells the bridge `tts/<name>` — the bridge never accepts
 * an absolute path from an AI turn, and neither should we.
 */
/**
 * Ask the human before anything leaves the machine, for text and voice alike.
 *
 * Both answers default to "cancel" and the dialog is the only place a send is
 * approved, so an unattended turn cannot speak into a group on its own.
 */
async function confirmQqDelivery(detail: { key: string, label: string, body: string }): Promise<boolean> {
  // Imported lazily so this module keeps working in non-Electron unit tests.
  const { dialog } = await import('electron')
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['发送', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: '发送到 QQ',
    message: `发送到 ${detail.label}（${detail.key}）？`,
    detail: detail.body.length > 800 ? `${detail.body.slice(0, 800)}…` : detail.body,
  })
  return response === 0
}

export function resolveVoiceLibrary(env: Record<string, string | undefined> = process.env): string {
  const configured = env.QDB_VOICE_DIR?.trim()
  if (configured)
    return configured
  // Forward slashes on purpose: a single-quoted Windows path eats its own backslashes, and the
  // resulting drive-relative mess (E:qq-project...) quietly writes the file somewhere that only
  // this process can find. join() takes forward slashes fine on Windows.
  const root = env.QDB_BRIDGE_ROOT?.trim() || 'E:/qq-project/deepseek-harness/qq-bridge-src'
  return join(root, 'audio')
}

/**
 * Hand a rendered line to the bridge as a voice message.
 *
 * The bytes come from the renderer's own TTS, so the voice is hers; the send goes
 * through the bridge's operator channel (console token), which is the same path the
 * CLI uses — the AI channel would refuse files that appeared outside the library.
 */
export async function sendVoiceToBridge(config: QqBridgeClientConfig, input: QqBridgeVoiceRequest): Promise<QqBridgeVoiceResult> {
  const key = typeof input?.key === 'string' ? input.key.trim() : ''
  if (!isValidSessionKey(key))
    return { ok: false, error: 'Invalid QQ session key' }

  const raw = typeof input?.audio === 'string' ? input.audio.trim() : ''
  if (!raw)
    return { ok: false, error: 'audio 是空的' }

  const format = String(input?.format ?? 'mp3').trim().toLowerCase()
  if (!VOICE_FORMATS.has(format))
    return { ok: false, error: `不支持的音频格式：${format}` }

  const bytes = Buffer.from(raw, 'base64')
  if (!bytes.byteLength)
    return { ok: false, error: 'audio 不是合法的 base64' }
  if (bytes.byteLength > MAX_VOICE_BYTES)
    return { ok: false, error: `语音超过 ${MAX_VOICE_BYTES} 字节上限` }

  const preview = (input?.label ? String(input.label) : '').trim() || `（${format} 语音，${Math.ceil(bytes.byteLength / 1024)} KB）`
  const approved = await confirmQqDelivery({ key, label: key, body: `用声音说：${preview}` }).catch(() => false)
  if (!approved)
    return { ok: false, error: '用户取消了发送' }

  const name = `airi-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.${format}`
  const folder = join(resolveVoiceLibrary(), 'tts')
  try {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, name), bytes)
  }
  catch (caught) {
    return { ok: false, error: `写不进语音库：${caught instanceof Error ? caught.message : String(caught)}` }
  }

  try {
    const data = await bridgePost(config, '/api/send/voice', {
      target: key,
      file: `tts/${name}`,
      ...(input?.label ? { label: String(input.label).slice(0, 100) } : {}),
      // The bridge's verification readback costs a round trip through QQ; the caller
      // decides what to do with `messageId` instead.
      verify: false,
    })
    return {
      ok: true,
      messageId: typeof data.messageId === 'string' ? data.messageId : undefined,
      detail: typeof data.detail === 'string' ? data.detail : undefined,
    }
  }
  catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}

/** Read-only client for the local QQ bridge. Both calls are GETs on fixed paths. */
export function createQqBridgeClient(config: QqBridgeClientConfig) {
  return {
    async conversations(): Promise<QqBridgeConversation[]> {
      const data = await bridgeGet(config, '/api/socialV2/states')
      const raw = Array.isArray(data.conversations) ? data.conversations : []
      return raw
        .map(projectConversation)
        .filter((item): item is QqBridgeConversation => item !== null)
        .slice(0, MAX_CONVERSATIONS)
    },
    async recent(key: unknown, requestedLimit: unknown = 20): Promise<QqBridgeRecent> {
      if (!isValidSessionKey(key))
        throw new Error('Invalid QQ session key')
      const asNumber = Math.floor(Number(requestedLimit))
      const limit = Math.max(1, Math.min(50, Number.isFinite(asNumber) ? asNumber : 20))
      const params = new URLSearchParams({ key, limit: String(limit) })
      const data = await bridgeGet(config, `/api/socialV2/recent?${params}`)
      const raw = Array.isArray(data.messages) ? data.messages : []
      const messages = raw
        .map(projectMessage)
        .filter((item): item is QqBridgeMessage => item !== null)
        .slice(-limit)
      return { ok: true, key, messages }
    },
    async forward(key: string, id: string, agentToken: string): Promise<QqBridgeForwardNode[]> {
      const params = new URLSearchParams({ key, id })
      const data = await bridgeGet(config, `/api/socialV2/forward-message?${params}`, { 'x-agent-token': agentToken })
      const nodes = Array.isArray(data.messages) ? data.messages : []
      return nodes
        .map((node: unknown) => {
          if (!node || typeof node !== 'object')
            return null
          const source = node as Record<string, unknown>
          const body = text(source.text, 600) ?? text(source.plain, 600)
          if (!body)
            return null
          return {
            ...(text(source.sender, 40) ? { sender: text(source.sender, 40)! } : {}),
            text: body,
          }
        })
        .filter((node: QqBridgeForwardNode | null): node is QqBridgeForwardNode => node !== null)
    },
    async media(ref: string, alt?: string): Promise<{ bytes: Uint8Array, mimeType: string }> {
      const params = new URLSearchParams({ file: ref })
      if (alt)
        params.set('alt', alt)
      const response = await fetch(`${config.base}/api/socialV2/media-cache?${params}`, {
        headers: { 'x-console-token': config.token },
        signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
        redirect: 'error',
      })
      if (!response.ok)
        throw new Error(`HTTP ${response.status}: ${await readBoundedText(response).catch(() => '')}`)
      const bytes = await readBoundedBytes(response, MAX_MEDIA_BYTES)
      return { bytes, mimeType: response.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg' }
    },
  }
}

/**
 * The bridge's richer social surface, dispatched by `action`.
 *
 * Auth mirrors the bridge's own split (verified against the live console): reads and
 * the memory/affinity ledgers accept the operator console token alone; session-scoped
 * writes and anything that leaves the machine go through the per-conversation agent
 * token plus the `x-agent-call` marker, exactly like the bridge's MCP tools. `confirm`
 * marks the actions that must pass the human approval dialog before they fire.
 */
interface QqSocialAction {
  method: 'GET' | 'POST'
  path: string
  auth: 'console' | 'agent'
  /** When set, a confirmation dialog with this verb is shown before the call. */
  confirm?: string
  /** POST body builder. */
  body?: (key: string, p: Record<string, unknown>) => Record<string, unknown>
  /** GET query builder. */
  query?: (key: string, p: Record<string, unknown>) => Record<string, string>
}

const str = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : String(value))
const optStr = (value: unknown): string | undefined => {
  const s = str(value).trim()
  return s || undefined
}

const QQ_SOCIAL_ACTIONS: Record<string, QqSocialAction> = {
  // ── reads (console token) ──────────────────────────────────────────────
  recall_history: { method: 'POST', path: '/api/socialV2/search-history', auth: 'console', body: (key, p) => ({ key, q: str(p.q), limit: p.limit ?? 12, ...(p.sinceMs ? { sinceMs: p.sinceMs } : {}) }) },
  recall: { method: 'POST', path: '/api/socialV2/recall', auth: 'console', body: (key, p) => ({ key, query: str(p.query), limit: p.limit ?? 12 }) },
  memory_list: { method: 'GET', path: '/api/socialV2/memory', auth: 'console', query: (key, p) => ({ key, ...(optStr(p.category) ? { category: optStr(p.category)! } : {}) }) },
  memory_events: { method: 'GET', path: '/api/socialV2/memory-event', auth: 'console', query: (key, p) => ({ key, limit: str(p.limit ?? 20) }) },
  slang: { method: 'GET', path: '/api/socialV2/slang/query', auth: 'console', query: (key, p) => ({ key, ...(optStr(p.q) ? { q: optStr(p.q)! } : {}) }) },
  active_members: { method: 'GET', path: '/api/socialV2/active-members', auth: 'console', query: (key, p) => ({ key, limit: str(p.limit ?? 10) }) },
  sticker_list: { method: 'GET', path: '/api/socialV2/sticker-list', auth: 'console', query: (key) => ({ key }) },
  affinity: { method: 'GET', path: '/api/affinity', auth: 'console', query: (key) => ({ key }) },
  // ── memory / persona / sticker management (console token = admin) ──────
  // SnowLuma gates these on the session allowlist ONLY when an agent token is
  // present; the console token is the admin path and bypasses that gate, so
  // AIRI can manage memory for any conversation it can read.
  memory_append: { method: 'POST', path: '/api/socialV2/memory-append', auth: 'console', body: (key, p) => ({ key, category: str(p.category), content: str(p.content), ...(p.extra && typeof p.extra === 'object' ? { extra: p.extra } : {}) }) },
  memory_remove: { method: 'POST', path: '/api/socialV2/memory-remove', auth: 'console', body: (key, p) => ({ key, category: str(p.category), ...(optStr(p.content) ? { content: optStr(p.content) } : {}), ...(optStr(p.target) ? { target: optStr(p.target) } : {}) }) },
  memory_event_add: { method: 'POST', path: '/api/socialV2/memory-event', auth: 'console', body: (key, p) => ({ action: 'add', text: str(p.text), scope: optStr(p.scope) ?? 'global', key }) },
  memory_event_remove: { method: 'POST', path: '/api/socialV2/memory-event', auth: 'console', body: (key, p) => ({ action: 'remove', key, ...(optStr(p.id) ? { id: optStr(p.id) } : {}), ...(optStr(p.text) ? { text: optStr(p.text) } : {}) }) },
  slang_submit: { method: 'POST', path: '/api/socialV2/slang/submit', auth: 'console', body: (key, p) => ({ key, content: str(p.content), ...(optStr(p.context) ? { context: optStr(p.context) } : {}), ...(optStr(p.meaning) ? { meaning: optStr(p.meaning) } : {}) }) },
  // affinity shift REQUIRES a valid per-session agent token (no allowlist gate).
  shift_affinity: { method: 'POST', path: '/api/affinity/shift', auth: 'agent', body: (key, p) => ({ key, userId: str(p.userId), delta: p.delta, reason: str(p.reason) }) },
  set_persona: { method: 'POST', path: '/api/socialV2/set-persona', auth: 'console', body: (key, p) => ({ key, ...(p.reset === true ? { reset: true } : { persona: str(p.persona) }) }) },
  collect_sticker: { method: 'POST', path: '/api/socialV2/collect-sticker', auth: 'console', body: (key, p) => ({ key, messageId: str(p.messageId), remark: optStr(p.remark) ?? '' }) },
  sticker_note: { method: 'POST', path: '/api/socialV2/sticker-note', auth: 'console', body: (key, p) => ({ key, stickerId: str(p.stickerId), ...(optStr(p.note) ? { note: optStr(p.note) } : {}), ...(Array.isArray(p.tags) ? { tags: p.tags.map(String) } : {}), ...(optStr(p.usage) ? { usage: optStr(p.usage) } : {}) }) },
  // ── sends (agent token + human approval) ───────────────────────────────
  send_sticker: { method: 'POST', path: '/api/socialV2/send-sticker', auth: 'agent', confirm: '发送表情', body: (key, p) => ({ key, stickerId: str(p.stickerId), ...(optStr(p.replyToMessageId) ? { replyToMessageId: optStr(p.replyToMessageId) } : {}), atUserId: p.atUserId ?? null }) },
  send_poke: { method: 'POST', path: '/api/socialV2/send-poke', auth: 'agent', confirm: '拍一拍', body: (key, p) => ({ key, ...(optStr(p.targetUserId) ? { targetUserId: optStr(p.targetUserId) } : {}) }) },
  send_image: { method: 'POST', path: '/api/socialV2/send-image', auth: 'agent', confirm: '发送图片', body: (key, p) => ({ key, imageRef: str(p.imageRef), ...(optStr(p.replyToMessageId) ? { replyToMessageId: optStr(p.replyToMessageId) } : {}), atUserId: p.atUserId ?? null }) },
  draw: { method: 'POST', path: '/api/socialV2/draw', auth: 'agent', confirm: 'AI 出图', body: (key, p) => ({ key, prompt: str(p.prompt), tier: str(p.tier), ...(optStr(p.replyToMessageId) ? { replyToMessageId: optStr(p.replyToMessageId) } : {}), atUserId: p.atUserId ?? null }) },
}

async function socialCall(config: QqBridgeClientConfig, input: QqBridgeSocialRequest): Promise<QqBridgeSocialResult> {
  const action = QQ_SOCIAL_ACTIONS[str(input?.action)]
  if (!action)
    return { ok: false, error: `未知的 QQ 能力：${str(input?.action)}` }
  const key = str(input?.key).trim()
  if (!isValidSessionKey(key))
    return { ok: false, error: '会话 key 必须是 group:<群号> 或 private:<QQ号>' }
  const params = (input?.params && typeof input.params === 'object' ? input.params : {}) as Record<string, unknown>

  try {
    let headers: Record<string, string> = {}
    if (action.auth === 'agent') {
      const agentToken = await readAgentTokenFromStateFile(process.env.QQ_BRIDGE_STATE_FILE || DEFAULT_STATE_FILE, key)
      if (!agentToken)
        return { ok: false, error: '拿不到该会话的 agent token（state/social-v2.json 里没有这个会话）；请先在 QQ 桥里激活该会话。' }
      headers = { 'x-agent-call': '1', 'x-agent-token': agentToken }
    }

    if (action.confirm) {
      const preview = action.confirm === 'AI 出图'
        ? `提示词：${str(params.prompt).slice(0, 200)}（档位 ${str(params.tier) || 'free'}）`
        : action.confirm === '发送表情'
          ? `表情 ${str(params.stickerId)}`
          : action.confirm === '拍一拍'
            ? `拍 ${optStr(params.targetUserId) ?? '当前对象'}`
            : str(params.imageRef).slice(0, 200)
      const approved = await confirmQqDelivery({ key, label: key, body: `${action.confirm}：${preview}` }).catch(() => false)
      if (!approved)
        return { ok: false, cancelled: true, error: '用户取消了发送' }
    }

    let data: Record<string, unknown>
    if (action.method === 'GET') {
      const query = new URLSearchParams(action.query ? action.query(key, params) : { key })
      data = await bridgeGet(config, `${action.path}?${query}`, headers)
    }
    else {
      data = await bridgePost(config, action.path, action.body ? action.body(key, params) : { key }, headers)
    }
    const { ok: _ok, ...rest } = data
    return { ok: true, data: rest }
  }
  catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}

/**
 * The retired console bridge still owns sends and social actions, but its token is gone.
 * Startup must not depend on it, because the read-only panel now uses native OneBot.
 */
function resolveLegacyBridgeConfig(): QqBridgeClientConfig {
  try {
    return resolveClientConfig()
  }
  catch {
    // NOTICE:
    // The console bridge is retired and QDB_CONSOLE_TOKEN is gone, yet main/index.ts calls
    // setupQqBridge outside try/catch, so this throw blanked the whole QQ panel at startup.
    // Removal condition: delete the legacy bridge client after sends and social actions move
    // to OneBot.
    return { base: DEFAULT_URL, token: '' }
  }
}

interface OnebotConfig {
  base: string
  token: string
  selfId: string
  ownerId: string
}

interface OnebotSegment {
  type: string
  data: Record<string, unknown> | undefined
}

/** Text, playable attachments, and reply metadata projected from a OneBot segment list. */
interface OnebotBody {
  text: string | undefined
  media: QqBridgeMedia[]
  replyId: string | undefined
  forwardId: string | undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined
  return value as Record<string, unknown>
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function onebotId(value: unknown): string | undefined {
  const id = String(value ?? '').trim()
  return /^\d{1,20}$/.test(id) ? id : undefined
}

let onebotConfigCache: { mtimeMs: number, config: OnebotConfig } | undefined

/**
 * Reads the connection details that the native OneBot service owns.
 *
 * The token stays in that file, so AIRI never compiles it in and never logs it.
 */
function readOnebotConfig(): OnebotConfig | undefined {
  try {
    const stat = statSync(ONEBOT_CONFIG_PATH)
    if (onebotConfigCache && onebotConfigCache.mtimeMs === stat.mtimeMs)
      return onebotConfigCache.config
    const source = asRecord(JSON.parse(readFileSync(ONEBOT_CONFIG_PATH, 'utf8')))
    if (!source)
      return undefined
    const config: OnebotConfig = {
      base: validateBridgeBase(text(source.httpUrl, 200) ?? ONEBOT_DEFAULT_URL),
      token: text(source.token, 500) ?? '',
      selfId: onebotId(source.selfId) ?? '',
      ownerId: onebotId(source.ownerId) ?? '',
    }
    onebotConfigCache = { mtimeMs: stat.mtimeMs, config }
    return config
  }
  catch {
    // A missing or malformed config means "the native service is not reachable".
    // The panel shows empty data instead of a rejected handler.
    return undefined
  }
}

async function withAbortTimeout<T>(ms: number, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await task(controller.signal)
  }
  finally {
    clearTimeout(timer)
  }
}

function parseJsonObject(source: string): unknown {
  try {
    return JSON.parse(source)
  }
  catch {
    throw new Error('原生 OneBot 返回了无效 JSON')
  }
}

async function requestOnebot(
  config: OnebotConfig,
  action: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(`${config.base}/${action}`, {
    method: 'POST',
    headers: {
      'authorization': `Bearer ${config.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(params),
    signal,
    redirect: 'error',
  })
  if (!response.ok)
    throw new Error(`原生 OneBot 返回 HTTP ${response.status}`)
  const envelope = asRecord(parseJsonObject(await readBoundedText(response, MAX_MEDIA_BYTES * 2)))
  if (!envelope)
    throw new Error('原生 OneBot 返回了无法识别的响应')
  if (envelope.status === 'failed')
    throw new Error(text(envelope.wording, 200) ?? text(envelope.message, 200) ?? '原生 OneBot 请求失败')
  const retcode = Number(envelope.retcode)
  if (Number.isFinite(retcode) && retcode !== 0)
    throw new Error(text(envelope.wording, 200) ?? `原生 OneBot retcode ${retcode}`)
  return envelope.data
}

function callOnebot(config: OnebotConfig, action: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return withAbortTimeout(ONEBOT_TIMEOUT_MS, signal => requestOnebot(config, action, params, signal))
}

function readOnebotSegments(raw: unknown): OnebotSegment[] {
  const segments: OnebotSegment[] = []
  for (const item of asArray(raw)) {
    const record = asRecord(item)
    const type = text(record?.type, 40)
    if (!record || !type)
      continue
    segments.push({ type, data: asRecord(record.data) })
  }
  return segments
}

function onebotJsonPrompt(raw: unknown): string | undefined {
  const source = text(raw, 4000)
  if (!source)
    return undefined
  try {
    const card = asRecord(parseJsonObject(source))
    return text(card?.prompt, 60) ?? text(card?.desc, 60) ?? text(card?.title, 60)
  }
  catch {
    return undefined
  }
}

function onebotSegmentText(segment: OnebotSegment): string | undefined {
  const data = segment.data
  switch (segment.type) {
    case 'text':
      return text(data?.text, MAX_MESSAGE_CHARS)
    case 'at': {
      const target = String(data?.qq ?? '').trim()
      if (!target)
        return '@'
      return target === 'all' || target === 'everyone' ? '@全体成员' : `@${target}`
    }
    case 'face':
    case 'mface':
      return '[表情]'
    case 'video':
      return '[视频]'
    case 'file': {
      const name = text(data?.name, 80) ?? text(data?.file, 80)
      return name ? `[文件 ${name}]` : '[文件]'
    }
    case 'json': {
      const prompt = onebotJsonPrompt(data?.data)
      return prompt ? `[卡片 ${prompt}]` : '[卡片]'
    }
    case 'share': {
      const title = text(data?.title, 60)
      return title ? `[链接 ${title}]` : '[链接]'
    }
    case 'music': {
      const title = text(data?.title, 60)
      return title ? `[音乐 ${title}]` : '[音乐]'
    }
    case 'location': {
      const title = text(data?.title, 60)
      return title ? `[位置 ${title}]` : '[位置]'
    }
    case 'contact':
      return '[名片]'
    case 'poke':
      return '[拍一拍]'
    case 'dice':
      return '[骰子]'
    case 'rps':
      return '[猜拳]'
    case 'markdown':
      return text(data?.content, MAX_MESSAGE_CHARS)
    default:
      return undefined
  }
}

function onebotSenderName(row: Record<string, unknown>): string | undefined {
  const sender = asRecord(row.sender)
  return text(sender?.card, 80) ?? text(sender?.nickname, 80) ?? text(sender?.name, 80) ?? text(row.sender, 80)
}

function onebotSenderId(row: Record<string, unknown>): string | undefined {
  const sender = asRecord(row.sender)
  return onebotId(sender?.user_id) ?? onebotId(row.user_id)
}

function onebotMessageId(row: Record<string, unknown>): string | undefined {
  const id = String(row.message_id ?? '').trim()
  if (!id)
    return undefined
  return id
}

function onebotImageMedia(data: Record<string, unknown> | undefined): QqBridgeMedia | undefined {
  const rawFile = data?.file
  const file = isMediaRef(rawFile) ? rawFile.trim() : undefined
  const rawUrl = data?.url
  const url = isMediaRef(rawUrl) ? rawUrl.trim() : undefined
  if (!file && !url)
    return undefined
  const summary = text(data?.summary, 120)
  return {
    kind: 'image',
    ...(file ? { file } : {}),
    ...(url ? { url } : {}),
    ...(summary ? { summary } : {}),
  }
}

/**
 * Keeps a OneBot record playable even when the gateway returns only its file token.
 *
 * @example
 * onebotVoiceMedia({ file: 'voice.silk' })
 * // => { kind: 'voice', file: 'voice.silk' }
 */
export function onebotVoiceMedia(data: Record<string, unknown> | undefined): QqBridgeMedia | undefined {
  const rawFile = data?.file
  const candidate = typeof rawFile === 'string' ? rawFile.trim().slice(0, 1024) : ''
  const file = candidate && isMediaRef(candidate) ? candidate : undefined
  const rawUrl = data?.url
  const url = isMediaRef(rawUrl) ? rawUrl.trim() : undefined
  if (!file && !url)
    return undefined
  return {
    kind: 'voice',
    ...(file ? { file } : {}),
    ...(url ? { url } : {}),
  }
}

function mapOnebotBody(rawSegments: unknown): OnebotBody {
  const parts: string[] = []
  const media: QqBridgeMedia[] = []
  let replyId: string | undefined
  let forwardId: string | undefined
  for (const segment of readOnebotSegments(rawSegments)) {
    if (segment.type === 'reply') {
      replyId = text(segment.data?.id, 80) ?? replyId
      continue
    }
    if (segment.type === 'image') {
      parts.push('[图片]')
      const entry = onebotImageMedia(segment.data)
      if (entry && media.length < MAX_MESSAGE_MEDIA)
        media.push(entry)
      continue
    }
    if (segment.type === 'record') {
      parts.push('[语音]')
      const entry = onebotVoiceMedia(segment.data)
      if (entry && media.length < MAX_MESSAGE_MEDIA)
        media.push(entry)
      continue
    }
    if (segment.type === 'forward') {
      const id = text(segment.data?.id, 80)
      if (id)
        forwardId = id
      parts.push('[合并转发]')
      continue
    }
    const placeholder = onebotSegmentText(segment)
    if (placeholder)
      parts.push(placeholder)
  }
  return {
    text: text(parts.join(''), MAX_MESSAGE_CHARS),
    media,
    replyId,
    forwardId,
  }
}

function onebotQuoteFromRow(row: Record<string, unknown>): QqBridgeQuote | undefined {
  const body = mapOnebotBody(row.message)
  if (!body.text && !body.media.length)
    return undefined
  const sender = onebotSenderName(row)
  const quotedText = text(body.text, ONEBOT_QUOTE_CHARS)
  return {
    ...(sender ? { sender: text(sender, 40) } : {}),
    ...(quotedText ? { text: quotedText } : {}),
    mediaCount: body.media.length,
  }
}

function onebotMessageFromRow(
  config: OnebotConfig,
  row: Record<string, unknown>,
  quotes: Map<string, QqBridgeQuote>,
): QqBridgeMessage | undefined {
  const body = mapOnebotBody(row.message)
  const bodyText = body.text ?? (body.replyId ? '[引用]' : undefined)
  if (!bodyText)
    return undefined
  const senderId = onebotSenderId(row)
  const sender = onebotSenderName(row)
  const seq = Number(row.message_seq ?? row.real_seq ?? row.message_id)
  const at = timestamp(row.time)
  const isSelf = senderId !== undefined && config.selfId !== '' && senderId === config.selfId
  const quoted = body.replyId === undefined ? undefined : quotes.get(body.replyId)
  const isOwner = senderId !== undefined && config.ownerId !== '' && senderId === config.ownerId && !isSelf
  return {
    ...(Number.isSafeInteger(seq) && seq >= 0 ? { seq } : {}),
    ...(at === undefined ? {} : { at }),
    ...(sender ? { sender } : {}),
    ...(isValidQqId(senderId) ? { userId: senderId } : {}),
    text: bodyText,
    ...(body.media.length ? { media: body.media } : {}),
    ...(quoted ? { quoted } : {}),
    ...(body.forwardId ? { forwardCount: 1, forwardIds: [body.forwardId] } : {}),
    isSelf,
    ...(isOwner ? { isOwner: true } : {}),
  }
}

async function requestOnebotHistory(
  config: OnebotConfig,
  key: string,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<Record<string, unknown>[]> {
  const separator = key.indexOf(':')
  const isGroup = key.slice(0, separator) === 'group'
  const id = Number(key.slice(separator + 1))
  const action = isGroup ? 'get_group_msg_history' : 'get_friend_msg_history'
  const params = isGroup ? { group_id: id, count: limit } : { user_id: id, count: limit }
  const data = signal
    ? await requestOnebot(config, action, params, signal)
    : await callOnebot(config, action, params)
  const record = asRecord(data)
  const rows = asArray(Array.isArray(data) ? data : record?.messages)
  const history: Record<string, unknown>[] = []
  for (const row of rows) {
    const item = asRecord(row)
    if (item)
      history.push(item)
  }
  return history
}

function sortOnebotHistory(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.slice().sort((left, right) => (timestamp(left.time) ?? 0) - (timestamp(right.time) ?? 0))
}

async function readOnebotRecent(config: OnebotConfig, key: string, limit: number): Promise<QqBridgeMessage[]> {
  const rows = sortOnebotHistory(await requestOnebotHistory(config, key, limit, undefined))
  const quotes = new Map<string, QqBridgeQuote>()
  for (const row of rows) {
    const quote = onebotQuoteFromRow(row)
    if (!quote)
      continue
    const messageId = onebotMessageId(row)
    if (messageId)
      quotes.set(messageId, quote)
    const realId = String(row.real_id ?? '').trim()
    if (realId && realId !== messageId)
      quotes.set(realId, quote)
  }
  const messages: QqBridgeMessage[] = []
  for (const row of rows) {
    const message = onebotMessageFromRow(config, row, quotes)
    if (message)
      messages.push(message)
  }
  return messages.slice(-limit)
}

function collectOnebotConversations(groups: unknown, friends: unknown): QqBridgeConversation[] {
  const conversations: QqBridgeConversation[] = []
  const seen = new Set<string>()
  const add = (key: string, label: string | undefined) => {
    if (seen.has(key))
      return
    seen.add(key)
    conversations.push({ key, label: label ?? key, unreadCount: 0 })
  }
  for (const item of asArray(groups)) {
    const row = asRecord(item)
    const id = onebotId(row?.group_id)
    if (!id)
      continue
    add(`group:${id}`, text(row?.group_name, 80) ?? text(row?.group_remark, 80))
  }
  for (const item of asArray(friends)) {
    const row = asRecord(item)
    const id = onebotId(row?.user_id)
    if (!id)
      continue
    add(`private:${id}`, text(row?.remark, 80) ?? text(row?.nickname, 80))
  }
  return conversations.slice(0, MAX_CONVERSATIONS)
}

async function fillOnebotPreviews(config: OnebotConfig, conversations: QqBridgeConversation[]): Promise<void> {
  const targets: QqBridgeConversation[] = []
  let friendTargets = 0
  for (const conversation of conversations) {
    if (conversation.key.startsWith('group:')) {
      targets.push(conversation)
      continue
    }
    if (friendTargets >= ONEBOT_FRIEND_PREVIEWS)
      continue
    targets.push(conversation)
    friendTargets += 1
  }
  if (!targets.length)
    return
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ONEBOT_PREVIEW_BUDGET_MS)
  const queue = targets.slice()
  const worker = async () => {
    for (;;) {
      const conversation = queue.shift()
      if (!conversation)
        return
      try {
        const rows = await requestOnebotHistory(config, conversation.key, 1, controller.signal)
        const last = rows[rows.length - 1]
        if (!last)
          continue
        const body = mapOnebotBody(last.message)
        const preview = text(body.text, 80)
        if (!preview)
          continue
        const sender = onebotSenderName(last)
        const at = timestamp(last.time)
        conversation.lastMessage = {
          ...(sender ? { sender: text(sender, 80) } : {}),
          text: preview,
          ...(at ? { at } : {}),
        }
      }
      catch {
        // A preview is a bonus. One failed history read must keep the conversation itself.
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(ONEBOT_PREVIEW_CONCURRENCY, targets.length) }, worker))
  }
  finally {
    clearTimeout(timer)
  }
}

async function readOnebotConversations(): Promise<QqBridgeConversation[]> {
  const config = readOnebotConfig()
  if (!config)
    return []
  const [groups, friends] = await Promise.allSettled([
    callOnebot(config, 'get_group_list'),
    callOnebot(config, 'get_friend_list'),
  ])
  const conversations = collectOnebotConversations(
    groups.status === 'fulfilled' ? groups.value : undefined,
    friends.status === 'fulfilled' ? friends.value : undefined,
  )
  await fillOnebotPreviews(config, conversations)
  conversations.sort((left, right) => (right.lastMessage?.at ?? 0) - (left.lastMessage?.at ?? 0))
  return conversations
}

function sniffOnebotMime(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF)
    return 'image/jpeg'
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47)
    return 'image/png'
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38)
    return 'image/gif'
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50)
    return 'image/webp'
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4D)
    return 'image/bmp'
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)
    return 'audio/mpeg'
  if (bytes.length >= 2 && bytes[0] === 0xFF && ((bytes[1] ?? 0) & 0xE0) === 0xE0)
    return 'audio/mpeg'
  if (bytes.length >= 5 && bytes[0] === 0x23 && bytes[1] === 0x21 && bytes[2] === 0x41 && bytes[3] === 0x4D && bytes[4] === 0x52)
    return 'audio/amr'
  return undefined
}

function resolveOnebotMime(declared: string, bytes: Uint8Array): string {
  const mime = declared.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mime.startsWith('image/') || mime.startsWith('audio/'))
    return mime
  const sniffed = sniffOnebotMime(bytes)
  if (sniffed)
    return sniffed
  throw new Error('QQ 媒体返回了不支持的格式')
}

async function downloadOnebotMedia(url: string): Promise<{ bytes: Uint8Array, mimeType: string }> {
  return withAbortTimeout(ONEBOT_MEDIA_TIMEOUT_MS, async (signal) => {
    const response = await fetch(url, {
      signal,
      redirect: 'follow',
      headers: { accept: 'image/*,audio/*' },
    })
    if (!response.ok)
      throw new Error(`QQ 媒体返回 HTTP ${response.status}`)
    const bytes = await readBoundedBytes(response, MAX_MEDIA_BYTES)
    if (!bytes.byteLength)
      throw new Error('QQ 媒体内容为空')
    return { bytes, mimeType: resolveOnebotMime(response.headers.get('content-type') ?? '', bytes) }
  })
}

function decodeOnebotBase64(raw: string): { bytes: Uint8Array, mimeType: string } {
  const prefix = 'base64://'
  const payload = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
  const bytes = Buffer.from(payload, 'base64')
  if (!bytes.byteLength)
    throw new Error('OneBot 返回的媒体内容为空')
  if (bytes.byteLength > MAX_MEDIA_BYTES)
    throw new Error('OneBot 返回的媒体超过大小限制')
  return { bytes, mimeType: resolveOnebotMime('', bytes) }
}

async function readOnebotRecordFile(file: string): Promise<{ bytes: Uint8Array, mimeType: string }> {
  const configuredRoot = process.env.QDB_VOICE_DIR?.trim() || join(process.env.QDB_BRIDGE_ROOT?.trim() || 'E:/qq-project/deepseek-harness/qq-bridge-src', 'audio')
  const allowedRoot = await realpath(resolve(configuredRoot))
  const pathLike = isPathLikeMediaRef(file)
  const candidate = pathLike ? resolve(file) : resolve(allowedRoot, file)
  const resolved = await realpath(candidate)
  const rel = relative(allowedRoot, resolved)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error('OneBot 音频路径不在允许的语音目录内')
  if (!/\.(?:silk|amr|mp3|wav|ogg|m4a|opus)$/i.test(basename(resolved)))
    throw new Error('OneBot 返回了不支持的音频文件类型')
  const info = await stat(resolved)
  if (!info.isFile() || info.size <= 0 || info.size > MAX_MEDIA_BYTES)
    throw new Error('OneBot 音频文件为空或超过大小限制')
  const bytes = await readFile(resolved)
  if (!bytes.byteLength || bytes.byteLength > MAX_MEDIA_BYTES)
    throw new Error('OneBot 音频文件为空或超过大小限制')
  const sniffed = sniffOnebotMime(bytes)
  const ext = basename(resolved).split('.').pop()?.toLowerCase()
  const mimeType = sniffed?.startsWith('audio/') ? sniffed : ext === 'silk' ? 'audio/silk' : ext === 'opus' ? 'audio/opus' : undefined
  if (!mimeType)
    throw new Error('OneBot 返回的文件不是可识别的音频')
  return { bytes, mimeType }
}

async function resolveOnebotMedia(ref: string, alt: string | undefined): Promise<{ bytes: Uint8Array, mimeType: string }> {
  for (const candidate of [ref, alt]) {
    if (!candidate || !/^https?:\/\//i.test(candidate))
      continue
    try {
      return await downloadOnebotMedia(candidate)
    }
    catch {
      // A QQ image URL can expire. Fall through to the OneBot resolver below.
    }
  }
  const config = readOnebotConfig()
  if (!config)
    throw new Error('原生 OneBot 配置不可用，暂时读不到该媒体')
  try {
    const image = asRecord(await callOnebot(config, 'get_image', { file: ref }))
    const rawUrl = image?.url
    const url = isMediaRef(rawUrl) ? rawUrl.trim() : undefined
    if (url)
      return await downloadOnebotMedia(url)
    const imageBase64 = image?.base64
    const base64 = typeof imageBase64 === 'string' ? imageBase64.trim() : ''
    if (base64)
      return decodeOnebotBase64(base64)
  }
  catch {
    // A record reference may not resolve as an image. Try the audio resolver next.
  }
  const record = asRecord(await callOnebot(config, 'get_record', { file: ref, out_format: 'mp3' }))
  const recordFile = record?.file
  const file = typeof recordFile === 'string' ? recordFile.trim() : ''
  if (file.startsWith('base64://'))
    return decodeOnebotBase64(file)
  if (file && /^https?:\/\//i.test(file))
    return downloadOnebotMedia(file)
  if (file && /^file:\/\//i.test(file)) {
    try {
      const localPath = fileURLToPath(file)
      if (!isPathLikeMediaRef(localPath) || !/\.(?:silk|amr|mp3|wav|ogg|m4a|opus)$/i.test(localPath))
        throw new Error('unsupported local audio url')
      return await readOnebotRecordFile(localPath)
    }
    catch {
      throw new Error('OneBot 本地语音文件不可读取或不在允许目录内')
    }
  }
  if (file && !/^[a-z][a-z\d+.-]*:\/\//i.test(file)) {
    const normalized = file.replace(/\\/g, '/')
    if (normalized.split('/').some(part => part === '..'))
      throw new Error('OneBot 音频路径不在允许的语音目录内')
    try {
      return await readOnebotRecordFile(normalized)
    }
    catch {
      throw new Error('OneBot 本地语音文件不可读取或不在允许目录内')
    }
  }
  throw new Error('原生 OneBot 没有返回可用的媒体地址')
}

function onebotForwardSender(node: Record<string, unknown>): string | undefined {
  const sender = asRecord(node.sender)
  return text(sender?.card, 40)
    ?? text(sender?.nickname, 40)
    ?? text(sender?.name, 40)
    ?? onebotId(node.user_id)
    ?? text(node.sender, 40)
}

async function readOnebotForward(config: OnebotConfig, id: string): Promise<QqBridgeForwardNode[]> {
  const data = await callOnebot(config, 'get_forward_msg', { id }).catch(() => callOnebot(config, 'get_forward_msg', { message_id: id }))
  const record = asRecord(data)
  const rows = asArray(Array.isArray(data) ? data : record?.messages)
  const nodes: QqBridgeForwardNode[] = []
  for (const item of rows) {
    const node = asRecord(item)
    if (!node)
      continue
    const body = mapOnebotBody(node.message)
    const nodeText = text(body.text, ONEBOT_FORWARD_NODE_CHARS) ?? text(node.raw_message, ONEBOT_FORWARD_NODE_CHARS)
    if (!nodeText)
      continue
    const sender = onebotForwardSender(node)
    nodes.push({ ...(sender ? { sender } : {}), text: nodeText })
  }
  return nodes
}

export function setupQqBridge(context: ReturnType<typeof createContext>['context']) {
  const config = resolveLegacyBridgeConfig()
  const client = createQqBridgeClient(config)
  const sender = createQqSender({
    resolveLabel: async (key) => {
      try {
        const list = await client.conversations()
        return list.find(item => item.key === key)?.label ?? key
      }
      catch {
        return key
      }
    },
    readAgentToken: key => readAgentTokenFromStateFile(
      process.env.QQ_BRIDGE_STATE_FILE || DEFAULT_STATE_FILE,
      key,
    ),
    deliver: async ({ key, text: message, agentToken, replyToMessageId }) => {
      const data = await bridgePost(
        config,
        '/api/socialV2/send-message',
        { key, messages: [message], ...(replyToMessageId ? { replyToMessageId } : {}) },
        { 'x-agent-token': agentToken },
      )
      return {
        sent: Number(data.sent) || 0,
        failed: Number(data.failed) || 0,
        ...(typeof data.hint === 'string' ? { hint: data.hint } : {}),
        ...(typeof data.warn === 'string' ? { warn: data.warn } : {}),
      }
    },
    confirm: async ({ key, label, text: message }) => confirmQqDelivery({ key, label, body: message }),
    ownerActive: async (key) => {
      // Recent messages are the only place the owner's presence is visible; the
      // states endpoint carries no sender identity. A failed read means "unknown",
      // and an unknown presence must not block the human's own request.
      const recent = await client.recent(key, 30)
      return findOwnerActiveAt(recent.messages, Date.now())
    },
    dryRun: process.env.QQ_SEND_DRY_RUN === '1',
  })
  const disposeConversations = defineInvokeHandler(context, qqBridgeGetConversations, async (): Promise<QqBridgeConversations> => {
    try {
      return { ok: true, conversations: await readOnebotConversations() }
    }
    catch (error) {
      return { ok: false, conversations: [], error: errorMessageFrom(error) ?? 'QQ 会话读取失败' }
    }
  })
  const disposeRecent = defineInvokeHandler(context, qqBridgeGetRecent, async (input): Promise<QqBridgeRecent> => {
    const key = input?.key
    if (!isValidSessionKey(key))
      return { ok: false, messages: [], error: '会话 key 必须是 group:<群号> 或 private:<QQ号>' }
    const requested = Math.floor(Number(input?.limit))
    const limit = Number.isFinite(requested) ? Math.min(50, Math.max(1, requested)) : 20
    const onebotConfig = readOnebotConfig()
    if (!onebotConfig)
      return { ok: false, key, messages: [], error: '原生 OneBot 配置不可用，暂时读不到消息' }
    try {
      return { ok: true, key, messages: await readOnebotRecent(onebotConfig, key, limit) }
    }
    catch (error) {
      return { ok: false, key, messages: [], error: errorMessageFrom(error) ?? 'QQ 消息读取失败' }
    }
  })
  const disposeForward = defineInvokeHandler(context, qqBridgeForward, async (input): Promise<QqBridgeForwardResult> => {
    const key = input?.key
    const id = input?.id?.trim()
    if (!isValidSessionKey(key) || !id || id.length > 80)
      return { ok: false, messages: [], error: '会话或转发 id 不合法' }
    // NOTICE:
    // The old bridge forward endpoint is retired. Native OneBot exposes get_forward_msg,
    // which returns nodes only while the gateway keeps them cached.
    // Removal condition: revisit when the gateway supplies a stable forward store.
    const onebotConfig = readOnebotConfig()
    if (!onebotConfig)
      return { ok: false, messages: [], error: '原生 OneBot 配置不可用，暂时读不到合并转发' }
    try {
      const nodes = await readOnebotForward(onebotConfig, id)
      return { ok: true, messages: nodes, total: nodes.length }
    }
    catch (error) {
      return { ok: false, messages: [], error: errorMessageFrom(error) ?? '合并转发读取失败' }
    }
  })
  const disposeMedia = defineInvokeHandler(context, qqBridgeMedia, async (input): Promise<QqBridgeMediaResult> => {
    const ref = input?.file?.trim()
    if (!ref || !isMediaRef(ref))
      return { ok: false, error: '媒体标识不被接受（只允许 QQ 文件名或图床直链）' }
    const alt = input?.alt?.trim()
    try {
      const { bytes, mimeType } = await resolveOnebotMedia(ref, isMediaRef(alt) ? alt : undefined)
      return { ok: true, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`, mimeType }
    }
    catch (error) {
      return { ok: false, error: errorMessageFrom(error) ?? '媒体读取失败' }
    }
  })
  const disposeSend = defineInvokeHandler(context, qqBridgeSendMessage, async (input): Promise<QqBridgeSendResult> => {
    return sender.send({ key: input?.key, text: input?.text, replyToMessageId: input?.replyToMessageId, force: input?.force })
  })
  const disposeVoice = defineInvokeHandler(context, qqBridgeSendVoice, async (input) => {
    try {
      return await sendVoiceToBridge(resolveClientConfig(), input)
    }
    catch (error) {
      return { ok: false, error: errorMessageFrom(error) ?? '语音桥接不可用' }
    }
  })
  const disposeAvatar = defineInvokeHandler(context, qqBridgeAvatar, async (input) => {
    const avatars: Record<string, string> = {}
    const unique = normalizeAvatarRefs(input)
    const entries = [...unique.entries()]
    let cursor = 0
    const worker = async () => {
      while (cursor < entries.length) {
        const [key, ref] = entries[cursor++]!
        try {
          const dataUrl = await fetchQqAvatar(ref.kind, ref.id)
          if (dataUrl)
            avatars[key] = dataUrl
        }
        catch (caught) {
          const maskedId = ref.id.length > 4 ? `${ref.id.slice(0, 2)}…${ref.id.slice(-2)}` : '****'
          console.warn('[qq/avatar] unable to fetch', ref.kind, maskedId, caught instanceof Error ? caught.message : String(caught))
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker))
    return { ok: true, avatars }
  })
  const disposeSocial = defineInvokeHandler(context, qqBridgeSocial, async (input): Promise<QqBridgeSocialResult> => {
    try {
      return await socialCall(resolveClientConfig(), input)
    }
    catch (error) {
      return { ok: false, error: errorMessageFrom(error) ?? '社交桥接不可用' }
    }
  })
  return {
    dispose() {
      disposeConversations?.()
      disposeRecent?.()
      disposeMedia?.()
      disposeForward?.()
      disposeSend?.()
      disposeVoice?.()
      disposeAvatar?.()
      disposeSocial?.()
    },
  }
}
