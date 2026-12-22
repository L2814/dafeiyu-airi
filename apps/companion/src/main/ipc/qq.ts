import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { brainJson, brainPost } from './brain'
import { errorMessage, type IpcApi } from './types'
import {
  resolveQqBaseDirs,
  resolveQqExchangesPath,
  resolveQqOnebotConfigPath,
  readJsonFile,
  writeJsonAtomic,
} from './storage'

/**
 * QQ channels the renderer page calls through main. The data now lives behind
 * the brain's HTTP surface (`/qq/sessions|messages|send`), so these handlers are
 * a thin adapter from the old bridge shapes to the brain payloads.
 */

const DEFAULT_OWNER_ID = 100000001
const DEFAULT_SELF_ID = 100000002

const PERSONA_CARD_PATH = 'C:\\tmp\\airi-merged-card.json'
const DEFAULT_MAX_BYTES = 512 * 1024
const HARD_MAX_BYTES = 2 * 1024 * 1024

interface QqSyncConfig {
  contextDir: string
  ownerId: number
  selfId: number
}

function readQqSyncConfig(): QqSyncConfig {
  const { contextDir } = resolveQqBaseDirs()
  const cfgPath = resolveQqOnebotConfigPath()
  const fallback: QqSyncConfig = {
    contextDir,
    ownerId: DEFAULT_OWNER_ID,
    selfId: DEFAULT_SELF_ID,
  }
  try {
    if (!existsSync(cfgPath)) return fallback
    const raw = readJsonFile<any>(cfgPath, {})
    return {
      contextDir: typeof raw?.contextDir === 'string' && raw.contextDir.trim() ? raw.contextDir : fallback.contextDir,
      ownerId: Number.isFinite(Number(raw?.ownerId)) && Number(raw.ownerId) > 0 ? Number(raw.ownerId) : fallback.ownerId,
      selfId: Number.isFinite(Number(raw?.selfId)) && Number(raw.selfId) > 0 ? Number(raw.selfId) : fallback.selfId,
    }
  }
  catch {
    return fallback
  }
}

/** Writes a snapshot atomically; identical content keeps the mtime (the QQ cache key) still. */
function writeSnapshot(file: string, content: string): boolean {
  try {
    if (existsSync(file) && readFileSync(file, 'utf8') === content) return false
  }
  catch { /* fall through and write */ }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, content, 'utf8')
  try {
    renameSync(tmp, file)
  }
  catch {
    try {
      renameSync(tmp, file)
    }
    catch (error) {
      try {
        writeFileSync(file, content, 'utf8')
      }
      catch {
        throw error
      }
    }
  }
  return true
}

export function registerQq(api: IpcApi) {
  // --- conversations ------------------------------------------------------
  api.on('eventa:invoke:qq-bridge:conversations', async () => {
    try {
      const data = await brainJson<any>('/qq/sessions', { timeoutMs: 5000 })
      const sessions: any[] = Array.isArray(data?.sessions) ? data.sessions : []
      return {
        ok: true,
        conversations: sessions.map(session => ({
          key: String(session?.convo ?? session?.key ?? ''),
          label: String(session?.title || session?.name || session?.convo || ''),
          unreadCount: 0,
          lastMessage: session?.lastText || session?.lastTsMs
            ? {
                sender: String(session?.name || session?.title || ''),
                text: String(session?.lastText ?? ''),
                at: Number(session?.lastTsMs) || Date.parse(String(session?.lastTs ?? '')) || 0,
              }
            : undefined,
        })),
      }
    }
    catch (error) {
      return { ok: false, conversations: [], error: errorMessage(error) }
    }
  })

  // --- one conversation's recent messages ---------------------------------
  api.on('eventa:invoke:qq-bridge:recent', async (payload: any) => {
    const key = typeof payload?.key === 'string' ? payload.key : ''
    if (!key) return { ok: false, messages: [], error: '缺少会话 key' }
    try {
      const limit = Math.max(20, Math.min(200, Number(payload?.limit) || 80))
      const data = await brainJson<any>(`/qq/messages?convo=${encodeURIComponent(key)}&limit=${limit}`, { timeoutMs: 5000 })
      const records: any[] = Array.isArray(data?.messages) ? data.messages : []
      return {
        ok: true,
        key,
        messages: records.map(record => ({
          seq: Number(record?.messageId ?? record?.seq ?? 0) || undefined,
          at: Number(record?.tsMs ?? record?.ts ?? 0) || undefined,
          sender: record?.nick ?? record?.sender ?? undefined,
          userId: record?.userId !== undefined ? String(record.userId) : undefined,
          text: String(record?.text ?? ''),
          isSelf: record?.isSelf === true,
          isOwner: record?.isOwner === true,
        })),
      }
    }
    catch (error) {
      return { ok: false, key, messages: [], error: errorMessage(error) }
    }
  })

  // --- send one message ---------------------------------------------------
  api.on('eventa:invoke:qq-bridge:send', async (payload: any) => {
    const key = typeof payload?.key === 'string' ? payload.key : ''
    const text = typeof payload?.text === 'string' ? payload.text : ''
    if (!key || !text.trim()) return { ok: false, key, error: '缺少会话 key 或内容' }
    try {
      const result = await brainPost<any>('/qq/send', { convo: key, text }, 20000)
      return {
        ok: result?.ok !== false,
        key,
        sent: Number(result?.messageId) || undefined,
        error: result?.ok === false ? String(result?.error ?? '发送失败') : undefined,
      }
    }
    catch (error) {
      return { ok: false, key, error: errorMessage(error) }
    }
  })

  // --- QQ -> desktop memory (byte-cursor log tail) ------------------------
  api.on('eventa:invoke:qq-memory-sync:read-exchanges', async (request: any) => {
    const cfg = readQqSyncConfig()
    const exchangesFile = resolveQqExchangesPath()
    const base = { entries: [] as any[], nextOffset: 0, fileBytes: 0, ownerId: cfg.ownerId, selfId: cfg.selfId }
    try {
      if (!existsSync(exchangesFile)) return { ok: true, ...base }
      const size = statSync(exchangesFile).size
      let offset = Number.isFinite(request?.offset) ? Math.max(0, Math.floor(request.offset)) : 0
      if (offset > size) offset = 0
      const maxBytes = Math.min(HARD_MAX_BYTES, Math.max(4096, Math.floor(request?.maxBytes ?? DEFAULT_MAX_BYTES)))
      const want = Math.min(maxBytes, size - offset)
      if (want <= 0) return { ok: true, ...base, nextOffset: offset, fileBytes: size }

      const handle = await open(exchangesFile, 'r')
      let chunk: Buffer
      try {
        const buffer = Buffer.alloc(want)
        const { bytesRead } = await handle.read(buffer, 0, want, offset)
        chunk = buffer.subarray(0, bytesRead)
      }
      finally {
        await handle.close()
      }

      const lastNewline = chunk.lastIndexOf(0x0A)
      let nextOffset: number
      let complete: Buffer
      if (lastNewline >= 0) {
        nextOffset = offset + lastNewline + 1
        complete = chunk.subarray(0, lastNewline + 1)
      }
      else if (offset + chunk.length >= size) {
        nextOffset = size
        complete = chunk
      }
      else if (chunk.length >= maxBytes) {
        nextOffset = offset + maxBytes
        complete = Buffer.alloc(0)
      }
      else {
        return { ok: true, ...base, nextOffset: offset, fileBytes: size }
      }

      const entries: any[] = []
      for (const line of complete.toString('utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const parsed = JSON.parse(line)
          if (parsed && typeof parsed === 'object' && typeof parsed.ts === 'number') entries.push(parsed)
        }
        catch { /* a torn line is not worth failing the whole read */ }
      }
      return { ok: true, entries, nextOffset, fileBytes: size, ownerId: cfg.ownerId, selfId: cfg.selfId }
    }
    catch (error) {
      return { ok: false, error: errorMessage(error), ...base }
    }
  })

  // --- desktop -> QQ persona / memory snapshot ----------------------------
  api.on('eventa:invoke:qq-memory-sync:write-context', async (request: any) => {
    try {
      const cfg = readQqSyncConfig()
      mkdirSync(cfg.contextDir, { recursive: true })
      let personaWritten = false
      let memoryWritten = false

      const persona = request?.persona
      if (persona && typeof persona === 'object' && (persona.name || persona.description || persona.systemPrompt)) {
        let payload = JSON.stringify(persona, null, 2)
        try {
          const fromCard = readFileSync(PERSONA_CARD_PATH, 'utf8')
          JSON.parse(fromCard)
          payload = fromCard
        }
        catch { /* merged card missing: keep the renderer card */ }
        personaWritten = writeSnapshot(join(cfg.contextDir, 'persona.json'), payload)
      }

      const memory = request?.memory
      if (Array.isArray(memory) && memory.length > 0) {
        memoryWritten = writeSnapshot(join(cfg.contextDir, 'memory.json'), JSON.stringify(memory))
      }
      return { ok: true, personaWritten, memoryWritten }
    }
    catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  })

  // --- global quiet switch ------------------------------------------------
  api.on('eventa:invoke:electron:opencode:qq-quiet', async (payload: any) => {
    try {
      const cfgPath = resolveQqOnebotConfigPath()
      const config = readJsonFile<any>(cfgPath, {})
      if (payload && typeof payload.enabled === 'boolean') {
        config.quietAll = payload.enabled
        writeJsonAtomic(cfgPath, config)
        await brainPost('/qq/quiet', { enabled: payload.enabled }, 2500).catch(() => {})
        return {
          enabled: payload.enabled,
          detail: payload.enabled ? '已开启全局免打扰：QQ 侧不再主动说话' : '已关闭全局免打扰',
        }
      }
      const enabled = config?.quietAll === true
      return { enabled, detail: enabled ? '全局免打扰中' : '正常说话' }
    }
    catch (error) {
      return { enabled: false, detail: `免打扰状态读写失败：${errorMessage(error)}` }
    }
  })
}
