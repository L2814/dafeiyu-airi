import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildMemoryProvenance, createMemoryRecord, detectMemoryConflicts, filterMemoriesByAccess } from './agent-core/memory-schema.mjs'
import { ensurePersonaPack } from './prompt-orchestration.mjs'
import {
  archiveAndRotateJsonl,
  fetchAndCacheQqImage,
  findCachedQqImage,
  isWorkQqRecord,
  QQ_HISTORY_KEEP_ALL_MAX,
  QQ_HISTORY_PER_CONVO_MAX,
  QQ_IMAGE_EXT_MIME,
  qqMediaCacheKey,
  validateQqMediaUrl,
} from './qq-shared.mjs'

export {
  fetchAndCacheQqImage,
  findCachedQqImage,
  QQ_IMAGE_EXT_MIME,
  qqMediaCacheKey,
  validateQqMediaUrl,
}

function buildCapabilityLines(cfg) {
  const catalogFile = join(cfg.workspaceDir, 'TOOLS.md')
  return [
    '你不只是聊天，你在这台机器上有真实的手；**工具清单不在本提示词里，而在工具目录中**。',
    `- 简单聊天不用翻目录；只要涉及查记忆、Live2D 表情动作演示、日程提醒、QQ、联网搜索/网页/文件/命令/截屏、摄像头拍照、工作子窗口、天气时间或游戏控制（如 \`game_pack\` / \`game_bridge_call\` / 原神日常 / 智能家居），**找工具只用 \`tool_index({ query: "具体词" })\` 检索，最多 1–2 次，查到就停**（查网上新词或新模型优先用 \`web_search\`）。**不要整读 \`${catalogFile}\`，文件很大**；确需查 TOOLS.md 时只读相关片段（不要整读）；可先用 \`tool_index\` 定位工具名。`,
    '- 纯表达/闲聊请求（唱歌、写诗、讲故事、普通聊天）**直接文字回答**，不要为找“语音出口”去 grep、翻源码、读配置或查日志；只有用户明确要「发语音/读出来/语音消息/听声音」时才查语音工具。',
    '- 不要翻运行源码或日志确认某个工具怎么实现，工具用法以 `tool_index` 返回为准。',
    '- `memory_recall` 用具体关键词、`limit ≤ 8`，命中就停，禁止换关键词反复查。',
    '- 严禁凭记忆编造不存在的「管家/服务」或猜工具名；查完目录确认真没有，再如实告诉主人。',
  ]
}

export function readJsonSafe(file, fallback) {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  }
  catch {
    return fallback
  }
}

export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  const serialized = JSON.stringify(value, null, 2)
  writeFileSync(tmp, serialized, 'utf8')
  try {
    renameSync(tmp, file)
  }
  catch (renameErr) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    }
    catch {
      // Ignore cleanup failure when rethrowing write error.
    }
    // Windows fallback when target is temporarily locked; still throws if write fails.
    try {
      writeFileSync(file, serialized, 'utf8')
    }
    catch (writeErr) {
      throw writeErr instanceof Error ? writeErr : renameErr
    }
  }
}

export function loadMemories(cfg, query = '', limit = 40, accessCtx = null) {
  const raw = readJsonSafe(cfg.memoryFile, [])
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.memories) ? raw.memories : []
  const active = accessCtx
    ? filterMemoriesByAccess(list, accessCtx)
    : list.filter(m => m && !m.deleted)
  const q = String(query || '').trim().toLowerCase()
  if (!q) {
    return {
      total: active.length,
      filtered: active.length,
      items: active.slice(-Math.max(1, limit)).reverse(),
    }
  }
  const tokens = q.split(/[\s,，。？！!?、;；:：/]+/).filter(Boolean)
  const matched = active
    .map((m) => {
      const text = `${m.description || m.title || ''}\n${m.body || m.content || ''}`.toLowerCase()
      let score = text.includes(q) ? 10 : 0
      for (const tok of tokens) {
        if (text.includes(tok)) score += 3
      }
      return { item: m, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(x => x.item)

  return {
    total: active.length,
    filtered: matched.length,
    items: matched.slice(0, Math.max(1, limit)),
  }
}

function readExistingMemoryListStrict(file) {
  if (!existsSync(file)) return { ok: true, list: [] }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  }
  catch (err) {
    return { ok: false, error: `corrupted_memory_json:${err instanceof Error ? err.message : String(err)}` }
  }
  if (Array.isArray(parsed)) return { ok: true, list: parsed }
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.memories)) return { ok: true, list: parsed.memories }
  return { ok: false, error: 'invalid_memory_store_schema' }
}

export function addMemoryItemSafe(cfg, description, body = '', importance = 5, source = 'headless', meta = {}, trustedContext = null) {
  const existing = readExistingMemoryListStrict(cfg.memoryFile)
  if (!existing.ok) return existing
  const list = existing.list
  const rawMeta = meta && typeof meta === 'object' ? { ...meta } : {}
  // FIX-01-H: Strip caller/model-controllable reserved provenance fields before building record.
  delete rawMeta.sourceConvo
  delete rawMeta.sourceActor
  delete rawMeta.sourceRuntime
  delete rawMeta.sourceEventId
  delete rawMeta.provenanceStatus
  delete rawMeta.runtimeTrusted
  delete rawMeta.outboundAllowed
  const hasTrusted = Boolean(trustedContext && typeof trustedContext === 'object')
  const declaredScope = typeof rawMeta.scope === 'string' && rawMeta.scope.trim() ? rawMeta.scope.trim() : null
  const effectiveScope = hasTrusted && typeof trustedContext.scope === 'string' && trustedContext.scope.trim()
    ? trustedContext.scope.trim()
    : (declaredScope || 'public')
  const provenance = buildMemoryProvenance(
    { scope: effectiveScope },
    hasTrusted
      ? {
          scope: effectiveScope,
          sourceConvo: trustedContext.sourceConvo,
          sourceActor: trustedContext.sourceActor,
          sourceRuntime: trustedContext.sourceRuntime || source || 'headless',
          sourceEventId: trustedContext.sourceEventId,
          provenanceStatus: trustedContext.provenanceStatus,
        }
      : null,
  )
  // Positional runtime `source` (not model meta) is safe to record even when unverified.
  if (!provenance.sourceRuntime && typeof source === 'string' && source.trim()) {
    provenance.sourceRuntime = source.trim()
  }
  // Refuse unattributed / non-owner persistent writes missing trusted runtime context (FIX-01-H + W3-4 attribution guard).
  if (!hasTrusted && effectiveScope !== 'owner') {
    return { ok: false, error: 'untrusted_context_denied_for_non_owner_scope' }
  }
  const outboundAllowed = hasTrusted && provenance.provenanceStatus === 'verified'
  const item = createMemoryRecord({
    ...rawMeta,
    description,
    body,
    importance,
    source,
    layer: rawMeta.layer || 'semantic',
    scope: effectiveScope,
  })
  Object.assign(item, provenance, { outboundAllowed })
  if (!hasTrusted) {
    item.validationStatus = 'unverified'
  }
  const conflicts = detectMemoryConflicts(list, item)
  if (conflicts.length > 0) {
    item.conflictsWith = [...new Set([...item.conflictsWith, ...conflicts])]
  }
  list.push(item)
  try {
    writeJsonAtomic(cfg.memoryFile, list)
    return { ok: true, item }
  }
  catch (err) {
    return { ok: false, error: `write_failed:${err instanceof Error ? err.message : String(err)}` }
  }
}

/**
 * Only verified, non-disputed, non-deprecated memories with `outboundAllowed !== false`
 * may be promoted into proactive outbound messages (prevents rumor/misattribution leaks).
 */
export function isMemoryEligibleForOutbound(item) {
  if (!item || typeof item !== 'object') return false
  if (item.outboundAllowed === false) return false
  if (item.provenanceStatus !== 'verified') return false
  if (item.validationStatus === 'disputed' || item.validationStatus === 'deprecated') return false
  return Boolean(item.sourceConvo && item.sourceActor)
}

export function addMemoryItem(cfg, description, body = '', importance = 5, source = 'headless', meta = {}, trustedContext = null) {
  const res = addMemoryItemSafe(cfg, description, body, importance, source, meta, trustedContext)
  if (!res.ok) {
    throw new Error(`addMemoryItem failed: ${res.error}`)
  }
  return res.item
}

export function buildRuntimeCapabilityBlock(cfg) {
  return [
    `当前运行数据目录: \`${cfg.dataDir}\` | 工作区: \`${cfg.workspaceDir}\` | 工具目录: \`${join(cfg.workspaceDir, 'TOOLS.md')}\``,
    '## 工具目录（先查目录，再动手）',
    ...buildCapabilityLines(cfg),
    '## 能力边界',
    '- 文件只写在 workspace 内；跨目录读写及删改/停服/开关真实设备等高风险操作，先向主人确认；',
    '- 执行命令、打开网页、截屏前一句说明目的，做完用 ≤20 字简要汇报结果；本机截图与隐私输出不外传。',
  ].join('\n')
}

export function syncPersonaAgentsMd(cfg) {
  mkdirSync(cfg.workspaceDir, { recursive: true })
  const agentsPath = join(cfg.workspaceDir, 'AGENTS.md')
  const pack = ensurePersonaPack(cfg)
  const card = pack.personaCard
  const constantLore = pack.worldEntries
    .filter(e => e.enabled && e.constant && e.content)
    .slice(0, 4)
    .map(e => `- ${e.content}`)
    .join('\n')
  const examples = (card.examples || [])
    .slice(0, 10)
    .map(ex => `- ${ex.user} → ${ex.assistant}`)
    .join('\n')

  const personaSections = [
    `你是「${card.name}」。`,
    card.description ? `## 你是谁\n${card.description}` : '',
    card.personality ? `## 性格特征\n${card.personality}` : '',
    card.scenario ? `## 场景\n${card.scenario}` : '',
    constantLore ? `## 常驻设定\n${constantLore}` : '',
    examples ? `## 说话示例（学口吻与短句断句，别原样照抄）\n${examples}` : '',
    card.systemPrompt ? `## 角色准则\n${card.systemPrompt}` : '',
    card.postHistoryInstructions ? `## 临场口语约束\n${card.postHistoryInstructions}` : '',
  ].filter(Boolean).join('\n\n')

  const markerStart = '<!-- AIRI-HEADLESS-RUNTIME -->'
  const markerEnd = '<!-- /AIRI-HEADLESS-RUNTIME -->'
  const block = [
    markerStart,
    buildRuntimeCapabilityBlock(cfg),
    '## 频道与输出提示',
    '- 直播间/QQ 场景下保持短句口语；当输入标明「[频道:workspace]」处理工程/代码任务时，优先完整准确地输出路径、命令与结论。',
    '- 无论是直播间陪伴还是工作舱研发，遇到耗时的多步排查、全量测试、打包构建、多文件改码或长日志分析时，优先用 `conductor_dispatch` 派发给独立后台子窗口执行（本地选 `track: "auto"`，需外部 DSH/Roundtable 联动选 `track: "dsh-bus"`），先用一句轻松口吻告诉主人“已交到后台跑啦”并继续陪聊不冷场；需要追踪时用 `conductor_list` / `conductor_read` 核对真实结论，绝不凭空编造未核实的结果。',
    '- 历史里偶尔残留的极长回复不是范例，请按当前频道与人设表达。',
    markerEnd,
  ].join('\n')
  const next = `${personaSections}\n\n${block}\n`
  if (!existsSync(agentsPath) || readFileSync(agentsPath, 'utf8') !== next) {
    writeFileSync(agentsPath, next, 'utf8')
  }
  return agentsPath
}

export function readQqConfig(cfg) {
  const saved = readJsonSafe(cfg.qqConfigFile, {})
  return {
    enable: saved?.enable !== false,
    httpUrl: String(saved?.httpUrl || cfg.onebotHttpUrl || '').trim().replace(/\/+$/, ''),
    wsUrl: String(saved?.wsUrl || cfg.onebotWsUrl || '').trim().replace(/\/+$/, ''),
    token: String(saved?.token || cfg.onebotToken || '').trim(),
    ownerId: Number(saved?.ownerId || cfg.qqOwnerId || 0),
    selfId: Number(saved?.selfId || cfg.qqSelfId || 0),
    whitelistGroups: Array.isArray(saved?.whitelistGroups) ? saved.whitelistGroups.map(Number).filter(n => n > 0) : [],
    names: Array.isArray(saved?.names) && saved.names.length ? saved.names.map(String) : ['大肥鱼', '肥鱼', 'AIRI', 'airi'],
    keywords: Array.isArray(saved?.keywords) ? saved.keywords.map(String) : [],
    privateAllowList: Array.isArray(saved?.privateAllowList) ? saved.privateAllowList.map(Number).filter(n => n > 0) : [],
    quietAll: saved?.quietAll === true,
    allowGroupSchedule: saved?.allowGroupSchedule === true,
  }
}

export function saveQqConfig(cfg, patch = {}) {
  const current = readJsonSafe(cfg.qqConfigFile, {})
  const next = {
    ...(current && typeof current === 'object' ? current : {}),
    ...(patch.enable !== undefined ? { enable: Boolean(patch.enable) } : {}),
    ...(patch.httpUrl !== undefined ? { httpUrl: String(patch.httpUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.wsUrl !== undefined ? { wsUrl: String(patch.wsUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.token !== undefined && patch.token !== '' ? { token: String(patch.token).trim() } : {}),
    ...(patch.ownerId !== undefined ? { ownerId: Number(patch.ownerId) || 0 } : {}),
    ...(patch.selfId !== undefined ? { selfId: Number(patch.selfId) || 0 } : {}),
    ...(Array.isArray(patch.whitelistGroups) ? { whitelistGroups: patch.whitelistGroups.map(Number).filter(n => n > 0) } : {}),
    ...(patch.quietAll !== undefined ? { quietAll: Boolean(patch.quietAll) } : {}),
  }
  writeJsonAtomic(cfg.qqConfigFile, next)
  return readQqConfig(cfg)
}

export function readGroupNames(cfg) {
  if (!cfg.qqGroupNamesFile) return {}
  const raw = readJsonSafe(cfg.qqGroupNamesFile, {})
  return raw && typeof raw === 'object' ? raw : {}
}

function resolveRecordConvo(r, qqCfg) {
  if (r?.convo) return String(r.convo)
  const targetId = Number(r?.id || r?.targetId || r?.group_id || r?.userId || 0)
  if (r?.type === 'group' && targetId > 0) return `group:${targetId}`
  if (targetId > 0) return `private:${targetId}`
  return qqCfg.ownerId ? `private:${qqCfg.ownerId}` : 'private:0'
}

function parseExplicitVoice(text) {
  const value = String(text ?? '').trim()
  if (value === '[语音]') return { kind: 'invalid', text: '' }
  const match = value.match(/^\[语音\]\s*([\s\S]+)$/)
  if (!match) return { kind: 'text', text: value }
  const spoken = match[1].trim()
  return spoken ? { kind: 'voice', text: spoken } : { kind: 'invalid', text: '' }
}

export function addImageMemory(cfg, payload = {}) {
  const desc = String(payload.description || 'QQ 图片').trim().slice(0, 200)
  const body = String(payload.body || '').trim().slice(0, 800)
  return addMemoryItem(cfg, desc, body, Number(payload.importance) || 5)
}

export function appendRotatingJsonl(filePath, line, maxBytes = 5 * 1024 * 1024) {
  if (!filePath) return
  mkdirSync(dirname(filePath), { recursive: true })
  try {
    if (existsSync(filePath) && statSync(filePath).size >= maxBytes) {
      const rotated = `${filePath}.1`
      try { if (existsSync(rotated)) unlinkSync(rotated) } catch {}
      renameSync(filePath, rotated)
    }
  } catch {}
  const payload = String(line).endsWith('\n') ? String(line) : `${line}\n`
  appendFileSync(filePath, payload, 'utf8')
}

export function appendQqHistory(cfg, record) {
  archiveAndRotateJsonl(cfg.qqHistoryFile)
  const payload = `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`
  mkdirSync(dirname(cfg.qqHistoryFile), { recursive: true })
  appendFileSync(cfg.qqHistoryFile, payload, 'utf8')
}

let qqHistoryCache = { key: '', data: null }

function parseQqHistoryIndex(cfg) {
  const qqCfg = readQqConfig(cfg)
  const filePath = cfg.qqHistoryFile
  if (!filePath || !existsSync(filePath)) {
    return { qqCfg, byConvo: new Map(), sessionStats: new Map(), recentAll: [] }
  }
  let st
  try { st = statSync(filePath) }
  catch { return { qqCfg, byConvo: new Map(), sessionStats: new Map(), recentAll: [] } }
  const cacheKey = `${filePath}:${st.mtimeMs}:${st.size}:${qqCfg.selfId}:${qqCfg.ownerId}`
  if (qqHistoryCache.key === cacheKey && qqHistoryCache.data) {
    return { qqCfg, ...qqHistoryCache.data }
  }

  const byConvo = new Map()
  const sessionStats = new Map()
  const recentAll = []
  const lines = readFileSync(filePath, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    try {
      const r = JSON.parse(line)
      const isWork = isWorkQqRecord(r)
      const resolvedConvo = resolveRecordConvo(r, qqCfg)
      const [type, rawId] = resolvedConvo.split(':')
      const targetId = Number(rawId || 0)
      const tsMs = typeof r.ts === 'number' ? r.ts : Date.parse(r.ts || '') || Date.now()
      const userId = Number(r.userId || 0)
      const isSelf = Boolean(r.isSelf || (qqCfg.selfId && userId === qqCfg.selfId) || r.sender === '大肥鱼小姐')
      const nick = String(r.nick || r.sender || (isSelf ? '大肥鱼小姐' : '用户'))
      const text = String(r.text || '')
      const rec = {
        convo: resolvedConvo,
        type: type === 'group' ? 'group' : 'private',
        targetId,
        ts: new Date(tsMs).toISOString(),
        tsMs,
        userId,
        nick,
        text,
        kind: isWork ? 'work' : (r.kind || 'chat'),
        isSelf,
        source: r.source || 'qq',
        ...(Array.isArray(r.images) && r.images.length ? { images: r.images.slice(0, 4) } : {}),
        ...(r.quote ? { quote: String(r.quote).slice(0, 200) } : {}),
        ...(r.messageId !== undefined ? { messageId: r.messageId } : {}),
      }
      let bucket = byConvo.get(resolvedConvo)
      if (!bucket) { bucket = []; byConvo.set(resolvedConvo, bucket) }
      bucket.push(rec)
      if (bucket.length > QQ_HISTORY_PER_CONVO_MAX)
        bucket.shift()
      recentAll.push(rec)
      if (recentAll.length > QQ_HISTORY_KEEP_ALL_MAX)
        recentAll.shift()
      if (!isWork) {
        const s = sessionStats.get(resolvedConvo) || {
          convo: resolvedConvo,
          type: rec.type,
          id: targetId,
          count: 0,
          lastTsMs: 0,
          lastTs: '',
          lastText: '',
          lastNick: '',
          lastIsSelf: false,
        }
        s.count += 1
        if (tsMs >= s.lastTsMs) {
          s.lastTsMs = tsMs
          s.lastTs = rec.ts
          s.lastText = `${nick}: ${text}`.slice(0, 80)
          s.lastNick = nick
          s.lastIsSelf = isSelf
        }
        sessionStats.set(resolvedConvo, s)
      }
    }
    catch {}
  }
  const data = { byConvo, sessionStats, recentAll }
  qqHistoryCache = { key: cacheKey, data }
  return { qqCfg, ...data }
}

export function listQqSessions(cfg) {
  const { qqCfg, sessionStats } = parseQqHistoryIndex(cfg)
  const groupNames = readGroupNames(cfg)
  const map = new Map()
  if (qqCfg.ownerId > 0) {
    const ownerConvo = `private:${qqCfg.ownerId}`
    map.set(ownerConvo, {
      convo: ownerConvo,
      type: 'private',
      id: qqCfg.ownerId,
      title: `主人私聊 (${qqCfg.ownerId})`,
      name: '主人私聊',
      avatar: `https://q.qlogo.cn/headimg_dl?dst_uin=${qqCfg.ownerId}&spec=100`,
      lastText: '点击查看与主人的跨端对话',
      lastTs: '',
      lastTsMs: 0,
      count: 0,
    })
  }
  for (const gid of qqCfg.whitelistGroups) {
    const c = `group:${gid}`
    const gname = groupNames[String(gid)]?.name || ''
    map.set(c, {
      convo: c,
      type: 'group',
      id: gid,
      title: gname || `QQ群 ${gid}`,
      name: gname,
      avatar: `https://p.qlogo.cn/gh/${gid}/${gid}/100`,
      lastText: '白名单群聊',
      lastTs: '',
      lastTsMs: 0,
      count: 0,
    })
  }
  for (const [convo, s] of sessionStats) {
    const numId = s.id
    const isGroup = s.type === 'group'
    const prev = map.get(convo) || {
      convo,
      type: isGroup ? 'group' : 'private',
      id: numId,
      title: isGroup
        ? (groupNames[String(numId)]?.name || `QQ群 ${numId}`)
        : `${s.lastNick || '用户'} (${numId})`,
      name: isGroup ? (groupNames[String(numId)]?.name || '') : (s.lastNick || '用户'),
      avatar: isGroup
        ? (numId ? `https://p.qlogo.cn/gh/${numId}/${numId}/100` : '')
        : (numId ? `https://q.qlogo.cn/headimg_dl?dst_uin=${numId}&spec=100` : ''),
      lastText: '',
      lastTs: '',
      lastTsMs: 0,
      count: 0,
    }
    prev.count = s.count
    if (s.lastTsMs >= prev.lastTsMs) {
      prev.lastTsMs = s.lastTsMs
      prev.lastTs = s.lastTs
      prev.lastText = s.lastText
      if (prev.type === 'private' && !s.lastIsSelf && numId > 0 && numId !== qqCfg.ownerId && s.lastNick) {
        prev.title = `${s.lastNick} (${numId})`
      }
    }
    map.set(convo, prev)
  }
  return {
    sessions: [...map.values()].sort((a, b) => b.lastTsMs - a.lastTsMs),
    selfId: qqCfg.selfId || 0,
    ownerId: qqCfg.ownerId || 0,
    httpUrl: qqCfg.httpUrl || '',
    wsUrl: qqCfg.wsUrl || '',
    quietAll: qqCfg.quietAll === true,
  }
}

export function listQqMessages(cfg, convo, limit = 80, includeWork = false) {
  const { byConvo, recentAll } = parseQqHistoryIndex(cfg)
  let pool = convo ? (byConvo.get(convo) || []) : recentAll
  if (!includeWork)
    pool = pool.filter(r => r.kind !== 'work')
  const safeLimit = Math.min(QQ_HISTORY_PER_CONVO_MAX, Math.max(1, Number(limit) || 80))
  return pool.slice(-safeLimit)
}

export async function sendQqMessage(cfg, convo, text) {
  const qqCfg = readQqConfig(cfg)
  if (!qqCfg.httpUrl) {
    return { ok: false, error: '未配置 OneBot HTTP 地址，请前往「百宝箱」填写或设置 AIRI_ONEBOT_HTTP_URL' }
  }
  const parsed = parseExplicitVoice(text)
  if (parsed.kind === 'invalid') {
    return { ok: false, error: '语音内容为空' }
  }
  const isGroup = String(convo).startsWith('group:')
  const targetId = Number(String(convo).split(':')[1] || 0)
  if (!targetId) {
    return { ok: false, error: `无效的会话 ID: ${convo}` }
  }

  let message = parsed.text
  let timeoutMs = 12_000
  if (parsed.kind === 'voice') {
    const ttsBase = String(process.env.AIRI_TTS_URL || (cfg.detectedCompat?.tts ? 'http://127.0.0.1:8931' : '')).replace(/\/+$/, '')
    if (!ttsBase) {
      return { ok: false, error: '语音合成失败，未检测到 TTS 服务 (:8931 / AIRI_TTS_URL)' }
    }
    const speech = await fetch(`${ttsBase}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: parsed.text.slice(0, 300), voice: 'tribbie' }),
      signal: AbortSignal.timeout(45_000),
    })
    if (!speech.ok) {
      return { ok: false, error: `TTS HTTP ${speech.status}` }
    }
    const bytes = Buffer.from(await speech.arrayBuffer())
    if (!bytes.length) {
      return { ok: false, error: 'TTS 返回空音频' }
    }
    message = [{ type: 'record', data: { file: `base64://${bytes.toString('base64')}` } }]
    timeoutMs = 45_000
  }

  const endpoint = isGroup ? '/send_group_msg' : '/send_private_msg'
  const payload = isGroup
    ? { group_id: targetId, message }
    : { user_id: targetId, message }

  const headers = { 'content-type': 'application/json' }
  if (qqCfg.token) headers.authorization = `Bearer ${qqCfg.token}`
  const res = await fetch(`${qqCfg.httpUrl}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await res.json().catch(() => ({}))
  const messageId = data.data?.message_id ?? null
  if (res.ok && (data.status === 'ok' || Number(data.retcode) === 0 || messageId !== null)) {
    const displayText = parsed.kind === 'voice' ? `[语音] ${parsed.text}` : parsed.text
    appendQqHistory(cfg, {
      convo,
      type: isGroup ? 'group' : 'private',
      id: targetId,
      text: displayText,
      nick: '大肥鱼小姐',
      sender: '大肥鱼小姐',
      userId: qqCfg.selfId || 0,
      images: [],
      isSelf: true,
      kind: 'chat',
      source: 'onebot',
      ...(messageId !== null ? { messageId } : {}),
    })
    return { ok: true, retcode: 0, message_id: messageId, kind: parsed.kind }
  }
  return { ok: false, retcode: data.retcode ?? res.status, error: data.message || data.wording || `HTTP ${res.status}` }
}
