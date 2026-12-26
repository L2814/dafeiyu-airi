/**
 * Table-driven QQ tool dispatcher & trace recorder extracted from `qq-onebot.ts`.
 * Replaces the monolithic inline switch inside `processBatch` so each tool group
 * stays small, shallow, and auditable.
 */
import { extractInlineStickerTags } from './qq-face-metadata'
import { QQ_FACES, resolveQqFaceId, splitInlineFaceSegments } from './qq-faces'
import { createQqCorrelationIds, type QqGovernanceAdapter } from './qq-governance-adapter'
import { parseQqOutboundBubbles } from './qq-intelligence'
import { filterMemoryEntriesForConvo } from './qq-privacy'
import {
  compactImageTextForContext,
  formatSpeakerBlock,
  type TurnPrivilegeRole,
} from './qq-protocol'
import {
  parseQqToolArguments,
  validateQqToolArgsAgainstSchema,
} from '../../../../headless-server/src/agent-core/dispatch.mjs'

export {
  parseQqToolArguments,
  validateQqToolArgsAgainstSchema,
} from '../../../../headless-server/src/agent-core/dispatch.mjs'

/** Preserves confirmed receipts when a later bubble has an unknown delivery outcome. */
export class QqPartialSendError extends Error {
  constructor(readonly messageIds: number[], cause: unknown) {
    super(String(cause), { cause })
    this.name = 'QqPartialSendError'
  }
}

export interface QqToolCallState {
  /** A whole successful expression batch completes the selected reply. */
  replyComplete?: boolean
  /** An unconfirmed request stops this turn without claiming delivery or retrying it. */
  deliveryUncertain?: boolean
  sentAny: boolean
  sentText?: boolean
  sentSticker?: boolean
  reactedAny: boolean
  silent: boolean
  lastSent: string
  explicitVoiceFailed: boolean
  batchToolTrace: string[]
}

export interface QqToolExecContext {
  convo: any
  cfg: any
  turnRole: TurnPrivilegeRole
  speakerName: string
  batchText: string
  lines: any[]
  creds: any
  engineer: boolean
  turnBudget: { tier: string, longform?: boolean }
  state: QqToolCallState
  /** Optional Phase F Round 3 correlation & verified actor metadata. */
  traceId?: string
  turnId?: string
  actorId?: number | string | null
  actorVerified?: boolean
  groupRole?: string
  allowWrite?: boolean
  signal?: AbortSignal
}

export interface QqToolDeps {
  selfNick: string
  checkToolPermission: (name: string | undefined, convo: any, cfg: any, turnRole: TurnPrivilegeRole, args?: Record<string, unknown>) => Record<string, unknown> | null
  isOwnerPrivate: (convo: any, cfg: any) => boolean
  logExchange: (entry: Record<string, unknown>) => void
  log: (...args: unknown[]) => void
  stripToolText: (raw: string) => { text: string, hadToolText: boolean, silentTool: boolean, form?: string }
  isLeakedSilenceRationale: (raw: string) => boolean
  sanitizeOutgoing: (raw: string) => string
  applyBrainOutputRegex: (text: string, speakerName: string) => Promise<string>
  looksLikeWorkTalk: (text: string) => boolean
  track3Audit: (creds: any, cfg: any, convo: any, text: string, where: string, batchText: string, tier?: any, longform?: boolean) => Promise<any>
  validReplyMessageId: (convo: any, rawId: any) => string | number | null
  verifyOutgoingClaims: (text: string, convo: any, cfg: any) => Promise<{ text: string, blocked: boolean }>
  sendText: (convo: any, cfg: any, textOrBubbles: string | string[], quoteId?: string, atId?: string, opts?: { longform?: boolean, stickerContext?: string }) => Promise<any[]>
  sendVoice: (convo: any, cfg: any, spoken: string, opts?: { mode?: 'casual' | 'recite', sourceMessageId?: string | number }) => Promise<any>
  resolveSameConvoMessageText?: (convo: any, rawId: unknown) => string | null
  obApi: (cfg: any, action: string, params?: Record<string, unknown>) => Promise<any>
  renderOnebotSegmentText: (segs: any[] | undefined, raw: string) => string
  sanitizeNickname: (raw: unknown) => string
  sendSticker: (convo: any, cfg: any, hint: string, replyToMessageId?: any, stickerId?: string) => Promise<any>
  refreshStickers: (cfg: any) => Promise<any[]>
  saveStickerStore: (entries: any[]) => void
  getStickerEntries: () => any[]
  collectSticker: (cfg: any, opts: { messageId?: string, remark?: string }) => Promise<any>
  recallImage: (cfg: any, hint: string) => any[]
  searchHistory: (q: string, lim: number, days: number, filter?: string) => any[]
  getRecentHistory: (convoKey: string, lim: number, days: number, offset: number) => any[]
  formatHistory: (rows: any[]) => string
  saveQqMemory: (fact: string, detail: string, convoKey: string) => Record<string, unknown>
  loadMemory: (cfg: any) => any[]
  retrieveMemory: (all: any[], q: string, limit: number) => string[]
  drawAndSend: (convo: any, cfg: any, prompt: string, size?: string) => Promise<boolean>
  waitForIncoming: (convo: any, timeoutMs: number) => Promise<any[]>
  drainUnread: (convo: any) => any[]
  formatUnread: (lines: any[]) => string
  readPending: () => Array<{ kind: string, text: string }>
  readSharedTasks: () => any[]
  formatSharedTask: (t: any) => string
  listHeadlessTasks?: () => Promise<{ ok: boolean, tasks: any[] }>
  allowGroup: (cfg: any, groupId: unknown) => Promise<Record<string, unknown>>
  manageAiBlacklist: (cfg: any, args: { action?: unknown, userId?: unknown }) => Promise<Record<string, unknown>>
  convos: Map<string, any>
  sendImage: (convo: any, cfg: any, ref: { path?: string, url?: string }, replyToMessageId?: any) => Promise<boolean>
  desktopNotify: (cfg: any, text: string, speak: boolean) => Promise<{ spoken: boolean, notified: boolean, bytes: number }>
  readEngineerReplies: (limit?: number) => any[]
  engineerRepliesResult: (replies: any[]) => Record<string, unknown>
  farmControl: { call: (method: string, args: Record<string, unknown>) => Promise<any> } | null | undefined
  splitList: (raw: unknown) => string[] | undefined
  reminderAdd: (convo: any, args: Record<string, unknown>) => Record<string, unknown>
  readReminders: () => Array<{ id: string, at: number, text: string, firedAt?: number }>
  writeReminders: (list: any[]) => void
  formatReminderAt: (at: number) => string
  webSearchTool: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  webFetchTool: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  askOwnerTool: (cfg: any, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  saveTextResult: (name: string, content: string) => Record<string, unknown>
  smartHomeListDevices: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  smartHomeInspectDevice: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  smartHomeControl: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  queryToolCatalog?: (args: Record<string, unknown>, ctx: { convo: any, cfg: any, turnRole: TurnPrivilegeRole }) => Record<string, unknown>
  noteProactiveEvent: (cfg: any, convo: any, args: Record<string, unknown>) => Record<string, unknown>
  listProactiveEvents: (cfg: any, convo: any, args: Record<string, unknown>) => Record<string, unknown>
  cancelProactiveEvent: (cfg: any, convo: any, args: Record<string, unknown>) => Record<string, unknown>
  loadOkmControl: () => Promise<{
    getOkmStatus: () => Promise<Record<string, unknown>>
    launchOkm: (opts?: { action?: string, dryRun?: boolean }) => Promise<Record<string, unknown>>
    runOkmProject: (opts?: { project?: string, mode?: string, name?: string, instance?: string, restart?: boolean, closeGame?: boolean, dryRun?: boolean }) => Promise<Record<string, unknown>>
    stopOkmProject: (opts?: { project?: string, closeGame?: boolean, shutdownServe?: boolean, elevate?: boolean, dryRun?: boolean }) => Promise<Record<string, unknown>>
  }>
  getToolSchema?: (name: string) => Record<string, any> | undefined
  /** Optional Phase F Round 3 governance adapter for the pilot tool subset. */
  governanceAdapter?: QqGovernanceAdapter
  loadCwagentControl: () => Promise<{
    getCwagentStatus: (opts?: { runId?: string }) => Promise<Record<string, unknown>>
    startCwagent: (opts?: Record<string, unknown>) => Promise<Record<string, unknown>>
    stopCwagent: (opts?: Record<string, unknown>) => Promise<Record<string, unknown>>
    controlCwagentWatch: (opts?: Record<string, unknown>) => Promise<Record<string, unknown>>
  }>
}

type QqToolHandler = (args: Record<string, any>, ctx: QqToolExecContext, deps: QqToolDeps) => Promise<Record<string, unknown>>

async function handleSendMessage(args: Record<string, any>, ctx: QqToolExecContext, deps: QqToolDeps): Promise<Record<string, unknown>> {
  const { convo, cfg, speakerName, batchText, creds, engineer, turnBudget, state } = ctx
  const isLongform = Boolean(turnBudget?.longform)
  const maxBubbles = isLongform ? 12 : 6
  const rawBubbles = parseQqOutboundBubbles(args.text, args.messages, maxBubbles)
  if (!rawBubbles.length) return { ok: false, error: 'empty text' }

  const cleanedBubbles: string[] = []
  const inlineStickerMarkers: string[] = []
  let allSilent = true
  for (const rawBubble of rawBubbles) {
    const { text: withoutSticker, tags: bubbleStickers } = extractInlineStickerTags(rawBubble, 1)
    for (const st of bubbleStickers) {
      if (inlineStickerMarkers.length < 1) inlineStickerMarkers.push(`[[sticker:${st.stickerId || st.hint}]]`)
    }
    const stripped = deps.stripToolText(withoutSticker)
    if (stripped.hadToolText) {
      deps.logExchange({ event: 'tool-text-stripped', convo: convo.key, where: 'qq_send_message', form: stripped.form, kept: stripped.text.slice(0, 160), preview: rawBubble.slice(0, 200) })
    }
    if ((stripped.silentTool && !stripped.text) || deps.isLeakedSilenceRationale(stripped.text || withoutSticker)) {
      deps.logExchange({ event: 'tool-text-swallowed', convo: convo.key, where: 'qq_send_message', form: stripped.silentTool ? stripped.form : 'silence-rationale', preview: rawBubble.slice(0, 200) })
      continue
    }
    allSilent = false
    const rawSanitizedTool = deps.sanitizeOutgoing(withoutSticker)
    const piece = rawSanitizedTool ? await deps.applyBrainOutputRegex(rawSanitizedTool, speakerName) : ''
    if (piece) cleanedBubbles.push(piece)
  }

  if (allSilent && !inlineStickerMarkers.length) {
    state.silent = true
    return { ok: true, silent: true, note: '识别为静默或沉默自述，已按静默处理，未发送。' }
  }
  if (!cleanedBubbles.length && !inlineStickerMarkers.length) {
    deps.logExchange({ event: 'tool-leak-blocked', convo: convo.key, where: 'qq_send_message', preview: rawBubbles.join('\n').slice(0, 200) })
    return { ok: false, error: 'text 里只有工具调用残渣，已拦下没有发送。请直接把要说的话写进 text 或 messages。' }
  }
  if (convo.type === 'group' && cleanedBubbles.some(b => deps.looksLikeWorkTalk(b))) {
    deps.logExchange({ event: 'work-leak-blocked', convo: convo.key, preview: cleanedBubbles.join(' ').slice(0, 200) })
    return { ok: false, error: '这条是工作内容（实验/巡检/回执/工程师之类），群里不许发。要汇报就私聊主人说，或者干脆别说。' }
  }

  const joinedClean = cleanedBubbles.join('\n')
  const audit = (!joinedClean || engineer) ? null : await deps.track3Audit(creds, cfg, convo, joinedClean, 'qq_send_message', batchText, turnBudget.tier, isLongform)
  const auditedBubbles = !joinedClean
    ? []
    : (!audit || audit.pass
        ? cleanedBubbles
        : parseQqOutboundBubbles(audit.text, undefined, maxBubbles))
  if (joinedClean && (!auditedBubbles.length || (audit && !audit.pass && !String(audit.text ?? '').trim()))) {
    deps.logExchange({ event: 'skip', stage: String(audit?.reason ?? '').includes('humanlike') ? 'humanlike' : 'track3', convo: convo.key, where: 'qq_send_message', reason: audit?.reason ?? 'blocked', preview: joinedClean.slice(0, 160) })
    return { ok: false, error: `这句犯了AI模板味或复读（${audit?.reason || '八股/复读/学舌'}）：把“不是…而是…”“听着…实际…”或破折号解释全删掉，用元气可爱的活人第一反应短口语重发（或者传 messages 分多条短气泡）；实在没话接就 qq_stay_silent。` }
  }

  const requestedQuote = args.replyToMessageId === undefined || args.replyToMessageId === null ? '' : String(args.replyToMessageId)
  const quoteId = deps.validReplyMessageId(convo, requestedQuote) ?? (requestedQuote ? null : deps.validReplyMessageId(convo, convo.pendingReplyToMessageId))
  if (requestedQuote && quoteId === null) deps.logExchange({ event: 'reply-id-fallback', convo: convo.key, requested: requestedQuote })
  const atId = args.atUserId === undefined || args.atUserId === null ? '' : String(args.atUserId).trim()

  const safeBubbles: string[] = []
  let anyFactBlocked = false
  for (const b of auditedBubbles) {
    const fact = await deps.verifyOutgoingClaims(b, convo, cfg)
    if (fact.blocked) anyFactBlocked = true
    if (fact.text) safeBubbles.push(fact.text)
  }
  const sendPayload = [...safeBubbles, ...inlineStickerMarkers]
  let ids: number[]
  try {
    ids = await deps.sendText(convo, cfg, sendPayload, quoteId == null ? undefined : String(quoteId), atId, { longform: isLongform, stickerContext: batchText })
  }
  catch (error) {
    if (!(error instanceof QqPartialSendError)) throw error
    state.sentAny = state.sentAny || error.messageIds.length > 0
    state.sentText = state.sentText || error.messageIds.length > 0
    state.deliveryUncertain = true
    if (error.messageIds.length > 0) state.lastSent = '[部分送达]'
    deps.logExchange({ event: 'send-incomplete', convo: convo.key, message_ids: error.messageIds, delivery: 'unknown', retry_safe: false })
    return { ok: false, partial: error.messageIds.length > 0, message_ids: error.messageIds, bubbles_sent: error.messageIds.length, delivery: 'unknown', retry_safe: false }
  }
  const replyExpression = ids.length > 0 && ((inlineStickerMarkers.length > 0 && safeBubbles.length === 0) || (safeBubbles.length > 0 && safeBubbles.every(b => splitInlineFaceSegments(b).every(piece => piece.type === 'face' || !piece.text.trim()))))
  state.sentAny = state.sentAny || ids.length > 0
  if (safeBubbles.length > 0 && ids.length > 0) state.sentText = true
  if (inlineStickerMarkers.length > 0 && ids.length > safeBubbles.length) state.sentSticker = true
  state.lastSent = (quoteId ? '（引用回复）' : '') + (atId ? `（@${atId}）` : '') + safeBubbles.join(' ')
  return { ok: ids.length > 0, reply_expression: replyExpression, message_ids: ids, bubbles_sent: ids.length, quoted: Boolean(quoteId), at: atId || null, self_checked: Boolean(audit), fact_checked: anyFactBlocked || undefined }
}

async function handleSendVoice(args: Record<string, any>, ctx: QqToolExecContext, deps: QqToolDeps): Promise<Record<string, unknown>> {
  const { convo, cfg, batchText, creds, engineer, state } = ctx
  const mode: 'casual' | 'recite' = args.mode === 'recite' || args.sourceMessageId !== undefined ? 'recite' : 'casual'
  let rawVoiceInput = String(args.text ?? '').trim()
  if (args.sourceMessageId !== undefined && args.sourceMessageId !== null && String(args.sourceMessageId).trim() !== '') {
    const resolved = deps.resolveSameConvoMessageText?.(convo, args.sourceMessageId)
    if (!resolved) {
      deps.logExchange({ event: 'skip', stage: 'perm', convo: convo.key, where: 'qq_send_voice', reason: 'source-message-not-in-convo' })
      return { ok: false, error: '找不到当前会话里对应的 sourceMessageId（拒绝跨会话读取）。' }
    }
    rawVoiceInput = resolved
  }
  const strippedVoice = deps.stripToolText(rawVoiceInput)
  const cleanVoiceText = deps.sanitizeOutgoing(strippedVoice.text)
  if (!cleanVoiceText) return { ok: false, error: 'empty or stripped voice text' }

  const audit = engineer ? null : await deps.track3Audit(creds, cfg, convo, cleanVoiceText, 'qq_send_voice', batchText, mode === 'recite' ? 'deep' : 'surface', mode === 'recite')
  let spoken = deps.sanitizeOutgoing(!audit || audit.pass ? cleanVoiceText : audit.text)
  if (!spoken) {
    deps.logExchange({ event: 'skip', stage: String(audit?.reason ?? '').includes('humanlike') ? 'humanlike' : 'track3', convo: convo.key, where: 'qq_send_voice', reason: audit?.reason ?? 'blocked' })
    return { ok: false, error: '这条语音自检没过，别发了。' }
  }
  const fact = await deps.verifyOutgoingClaims(spoken, convo, cfg)
  spoken = fact.text
  try {
    const mid = await deps.sendVoice(convo, cfg, spoken, { mode, sourceMessageId: args.sourceMessageId })
    if (mid == null) throw new Error('voice send returned no message_id')
    state.sentAny = true
    state.lastSent = `[语音] ${spoken}`
    return { ok: true, mode, message_id: mid, used_source_ref: Boolean(args.sourceMessageId), self_checked: Boolean(audit), fact_checked: fact.blocked || undefined }
  }
  catch (error) {
    state.explicitVoiceFailed = true
    deps.logExchange({ event: 'voice-tool-failed', convo: convo.key, error: String(error).slice(0, 200), preview: spoken.slice(0, 120) })
    return { ok: false, error: `语音发送失败，未发送同文文本：${String(error).slice(0, 160)}` }
  }
}

async function handleReactEmoji(args: Record<string, any>, ctx: QqToolExecContext, deps: QqToolDeps): Promise<Record<string, unknown>> {
  const { convo, cfg, lines, state } = ctx
  const requestedTarget = args.messageId === undefined || args.messageId === null ? '' : String(args.messageId)
  const targetId = deps.validReplyMessageId(convo, requestedTarget)
    ?? (requestedTarget ? null : (deps.validReplyMessageId(convo, convo.pendingReplyToMessageId) ?? deps.validReplyMessageId(convo, lines[lines.length - 1]?.messageId)))
  const emojiId = resolveQqFaceId(args.emoji)
  if (targetId == null) {
    return { ok: false, error: '找不到要贴表情的消息 id，请传当前对话里出现的真实 [msg:数字] 或省略 messageId。' }
  }
  if (!emojiId) {
    return { ok: false, error: '不认识这个 QQ 表情，请传常见表情名或数字 ID（如 赞/76、爱心/66、比心/319、崇拜/318、斜眼笑/178、doge/179、笑哭/182、吃瓜/271、踩/77）。' }
  }
  await deps.obApi(cfg, 'set_msg_emoji_like', { message_id: targetId, emoji_id: Number(emojiId) })
  state.reactedAny = true
  const faceName = QQ_FACES[emojiId] ?? `#${emojiId}`
  deps.logExchange({ event: 'react-emoji', convo: convo.key, messageId: targetId, emojiId, faceName })
  return { ok: true, reply_expression: true, message_id: targetId, emoji_id: Number(emojiId), face: faceName }
}

async function handleFarmCall(method: string, payload: Record<string, unknown>, deps: QqToolDeps): Promise<Record<string, unknown>> {
  if (!deps.farmControl) return { ok: false, error: '执行器控制通道未就绪（桌面应用没有注入口）' }
  return await deps.farmControl.call(method, payload)
}

function buildHandlers(): Record<string, QqToolHandler> {
  return {
    qq_tool_index: async (args, { convo, cfg, turnRole }, deps) => (
      deps.queryToolCatalog
        ? deps.queryToolCatalog(args, { convo, cfg, turnRole })
        : { ok: false, error: '工具目录索引未挂载' }
    ),
    qq_send_message: handleSendMessage,
    qq_send_voice: handleSendVoice,
    qq_react_emoji: handleReactEmoji,
    qq_send_sticker: async (args, { convo, cfg, state }, deps) => {
      let sent: Awaited<ReturnType<QqToolDeps['sendSticker']>>
      try {
        sent = await deps.sendSticker(convo, cfg, String(args.hint ?? ''), args.replyToMessageId, args.stickerId == null ? undefined : String(args.stickerId))
      }
      catch (error) {
        if (!(error instanceof QqPartialSendError)) throw error
        state.sentAny = state.sentAny || error.messageIds.length > 0
        state.deliveryUncertain = true
        deps.logExchange({ event: 'send-incomplete', convo: convo.key, message_ids: error.messageIds, delivery: 'unknown', retry_safe: false })
        return { ok: false, partial: error.messageIds.length > 0, message_ids: error.messageIds, bubbles_sent: error.messageIds.length, delivery: 'unknown', retry_safe: false }
      }
      state.sentAny = state.sentAny || Boolean(sent)
      state.sentSticker = state.sentSticker || Boolean(sent)
      if (sent) state.lastSent = '[表情] ' + (sent.desc || sent.id.slice(-8))
      return sent ? { ok: true, reply_expression: true, sent: sent.desc || sent.id } : { ok: false, error: '没有可用的表情' }
    },
    qq_sticker_note: async (args, { cfg }, deps) => {
      const key = String(args.stickerId ?? '').trim().toLowerCase()
      const list = await deps.refreshStickers(cfg)
      const e = list.find(x => x.id.toLowerCase() === key || x.md5.toLowerCase() === key || x.id.toLowerCase().endsWith(key))
      if (!e) return { ok: false, error: '找不到这个表情' }
      e.desc = String(args.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
      deps.saveStickerStore(deps.getStickerEntries())
      try { await deps.obApi(cfg, 'modify_custom_face', { emoji_id: e.id, desc: e.desc }) }
      catch (err) { deps.log('sticker note sync failed:', String(err)) }
      deps.logExchange({ event: 'sticker-noted', id: e.id.slice(-8), desc: e.desc })
      return { ok: true, desc: e.desc, synced: true }
    },
    qq_collect_sticker: async (args, { cfg }, deps) => deps.collectSticker(cfg, {
      messageId: args.messageId ? String(args.messageId) : undefined,
      remark: args.remark ? String(args.remark) : undefined,
    }),
    qq_recall_image: async (args, { cfg }, deps) => {
      const hits = deps.recallImage(cfg, String(args.hint ?? ''))
      return { ok: hits.length > 0, memories: hits }
    },
    qq_search_history: async (args, { convo, cfg, turnRole }, deps) => {
      const q = String(args.query ?? '').trim()
      const lim = Math.min(20, Math.max(1, Number(args.limit ?? 8)))
      const days = Math.min(90, Math.max(1, Number(args.days ?? 14)))
      const memberRestricted = !deps.isOwnerPrivate(convo, cfg) && turnRole !== 'owner'
      const scope = memberRestricted ? 'current' : String(args.scope ?? '').trim()
      const explicitFilter = memberRestricted
        ? convo.key
        : args.group
          ? `group:${String(args.group).trim()}`
          : scope === 'all'
            ? undefined
            : scope === 'private'
              ? (convo.type === 'private' ? convo.key : `private:${cfg.ownerId}`)
              : convo.key
      let rows = deps.searchHistory(q, lim, days, explicitFilter)
      if (!rows.length && explicitFilter && scope !== 'current' && !args.group && !memberRestricted && convo.type === 'private') {
        rows = deps.searchHistory(q, lim, days, undefined)
      }
      return { ok: rows.length > 0, count: rows.length, text: deps.formatHistory(rows) || '（没搜到）' }
    },
    qq_recent_history: async (args, { convo, cfg, turnRole }, deps) => {
      const lim = Math.min(60, Math.max(1, Number(args.limit ?? 20)))
      const days = Math.min(90, Math.max(1, Number(args.days ?? 14)))
      const offset = Math.max(0, Number(args.offset ?? 0))
      const memberRestricted = !deps.isOwnerPrivate(convo, cfg) && turnRole !== 'owner'
      const targetConvo = !memberRestricted && args.group ? `group:${String(args.group).trim()}` : convo.key
      const rows = deps.getRecentHistory(targetConvo, lim, days, offset)
      return { ok: rows.length > 0, count: rows.length, convo: targetConvo, text: deps.formatHistory(rows) || '（这一段没有聊天记录）' }
    },
    qq_remember: async (args, { convo, cfg, turnRole }, deps) => {
      const fact = String(args.fact ?? '').trim()
      const detail = String(args.detail ?? '').trim()
      if (!fact) return { ok: false, error: 'fact 不能为空' }
      // FIX-01-H: Reject forged reserved identity/provenance fields in model args; derive origin strictly from trusted runtime context.
      const isOwnerPriv = typeof deps.isOwnerPrivate === 'function' ? deps.isOwnerPrivate(convo, cfg) : false
      if (!isOwnerPriv && turnRole !== 'owner') {
        return { ok: false, error: '非主人会话禁止持久化写入长期记忆。' }
      }
      const trustedSourceConvo = convo.key
      return deps.saveQqMemory(fact, detail || fact, trustedSourceConvo)
    },
    qq_recall_memory: async (args, { convo, cfg }, deps) => {
      const q = String(args.query ?? '').trim()
      const all = filterMemoryEntriesForConvo(deps.loadMemory(cfg), {
        convoKey: convo.key,
        ownerPriv: deps.isOwnerPrivate(convo, cfg),
      })
      let hits = q
        ? deps.retrieveMemory(all, q, 8)
        : all.slice(-8).reverse().map((e: any) => `${e.description ?? ''}${e.body && e.body !== e.description ? '：' + e.body : ''}`)
      if (q && !hits.length) {
        hits = all
          .filter((e: any) => `${e.description ?? ''} ${e.body ?? ''}`.includes(q))
          .slice(-8)
          .reverse()
          .map((e: any) => `${e.description ?? ''}${e.body && e.body !== e.description ? '：' + e.body : ''}`)
      }
      return { ok: hits.length > 0, count: hits.length, memories: hits }
    },
    qq_draw_image: async (args, { convo, cfg }, deps) => {
      const prompt = String(args.prompt ?? '').trim()
      return prompt ? { ok: await deps.drawAndSend(convo, cfg, prompt, args.size ? String(args.size) : undefined) } : { ok: false, error: 'prompt 为空' }
    },
    qq_wait_for_messages: async (args, { convo }, deps) => {
      const lines = await deps.waitForIncoming(convo, Number(args.timeoutMs ?? 60000))
      return lines.length ? { ok: true, count: lines.length, text: deps.formatUnread(lines) } : { ok: false, reason: '等待超时，没有新消息' }
    },
    engineer_pending: async (_args, _ctx, deps) => {
      const items = deps.readPending().slice(-10)
      return items.length
        ? { ok: true, count: items.length, text: items.map(p => `${p.kind === 'decision' ? '[待拍板]' : '[未完成]'}${p.text}`).join('\n') }
        : { ok: true, count: 0, text: '（工程师那边没有待主人处理的事）' }
    },
    tasks_list: async (_args, _ctx, deps) => {
      const tasks = deps.readSharedTasks()
      const active = tasks.filter(t => t.status === 'running' || t.status === 'blocked' || t.status === 'pending')
      const recentDone = tasks.filter(t => t.status === 'done').slice(-3)
      const lines = [...active.map(deps.formatSharedTask), ...recentDone.map(t => `- [已完成] ${t.title}`)]
      let a1Count = 0
      if (deps.listHeadlessTasks) {
        const a1 = await deps.listHeadlessTasks().catch(() => ({ ok: false, tasks: [] }))
        const a1Rows = a1.ok ? a1.tasks.slice(-5) : []
        a1Count = a1Rows.filter((t: any) => t.state === 'running' || t.state === 'waiting' || t.state === 'pending').length
        for (const t of a1Rows) {
          const done = t.progress?.completed ?? 0
          const total = t.progress?.total ?? 0
          const tag = t.recoveredFromCrash ? '（恢复待确认）' : ''
          lines.push(`- [A1:${t.state}] ${String(t.goal || t.id).slice(0, 80)} (${done}/${total})${tag}`)
        }
      }
      return lines.length ? { ok: true, count: active.length + a1Count, text: lines.join('\n') } : { ok: true, count: 0, text: '（桌面那边现在没有在跑的任务）' }
    },
    qq_list_groups: async (_args, { cfg }, deps) => {
      try {
        const groups = await deps.obApi(cfg, 'get_group_list')
        const rows = (Array.isArray(groups) ? groups : []).map((g: any) => {
          const gid = Number(g?.group_id)
          const mark = cfg.whitelistGroups.includes(gid) ? '[白名单]' : '[未加]'
          return `${g.group_id} ${g.group_name ?? ''} ${mark}`.trim()
        })
        return { ok: true, count: rows.length, groups: rows.join('\n') || '（没有群）' }
      }
      catch (error) { return { ok: false, error: `拉群列表失败：${String(error).slice(0, 160)}` } }
    },
    qq_allow_group: async (args, { cfg }, deps) => deps.allowGroup(cfg, args.groupId),
    qq_manage_blacklist: async (args, { cfg }, deps) => deps.manageAiBlacklist(cfg, {
      action: args.action,
      userId: args.userId,
    }),
    qq_get_group_history: async (args, { convo, cfg, turnRole }, deps) => {
      const memberRestricted = !deps.isOwnerPrivate(convo, cfg) && turnRole !== 'owner'
      const wantId = memberRestricted ? (convo.type === 'group' ? convo.id : 0) : (args.groupId ? Number(args.groupId) : (convo.type === 'group' ? convo.id : 0))
      const count = Math.min(50, Math.max(1, Number(args.count ?? 20)))
      if (!wantId) return { ok: false, error: '当前不在群里，请传 groupId' }
      if (!cfg.whitelistGroups.includes(wantId)) return { ok: false, error: `群 ${wantId} 不在白名单里` }
      try {
        const data = await deps.obApi(cfg, 'get_group_msg_history', { group_id: wantId, count })
        const msgs: any[] = Array.isArray(data?.messages) ? data.messages : Array.isArray(data) ? data : []
        const rows = msgs.slice(-count).map((m: any) => {
          const nick = deps.sanitizeNickname(m?.sender?.card || m?.sender?.nickname || m?.sender?.user_id) || '?'
          const uid = Number(m?.sender?.user_id ?? 0)
          const badge = uid === cfg.ownerId ? '·主人' : (uid === cfg.selfId ? '(我自己)' : '·群友')
          const body = deps.renderOnebotSegmentText(Array.isArray(m?.message) ? m.message : undefined, String(m?.raw_message ?? ''))
          return `${nick}${uid ? `(uid:${uid})` : ''}${badge}: ${body}`.trim()
        })
        return { ok: rows.length > 0, group: wantId, count: rows.length, stream: rows.join('\n') || '（服务器没有返回记录）' }
      }
      catch (error) { return { ok: false, error: `拉群历史失败：${String(error).slice(0, 160)}` } }
    },
    qq_peek_group: async (args, { convo, cfg, turnRole }, deps) => {
      const memberRestricted = !deps.isOwnerPrivate(convo, cfg) && turnRole !== 'owner'
      const wantId = memberRestricted ? (convo.type === 'group' ? convo.id : 0) : (args.groupId ? Number(args.groupId) : (convo.type === 'group' ? convo.id : 0))
      const limit = Math.min(30, Math.max(1, Number(args.limit ?? 12)))
      if (!wantId) return { ok: false, error: '当前不在群里，请传 groupId' }
      if (!cfg.whitelistGroups.includes(wantId)) return { ok: false, error: `群 ${wantId} 不在白名单里，我只能看主人允许的群` }
      const target = deps.convos.get(`group:${wantId}`)
      const lines = target ? target.context.slice(-limit) : []
      return {
        ok: true,
        group: wantId,
        count: lines.length,
        stream: lines.map((l: any) => formatSpeakerBlock({
          speaker: l.speaker,
          userId: l.userId,
          messageId: l.messageId,
          ts: l.ts,
          isGroup: true,
          selfId: cfg.selfId,
          ownerId: cfg.ownerId,
          selfNick: deps.selfNick,
          text: compactImageTextForContext(l.text, 90),
        })).join('\n') || '（这个群还没有缓存到消息）',
      }
    },
    qq_get_unread: async (_args, { convo }, deps) => {
      const lines = deps.drainUnread(convo)
      return { ok: lines.length > 0, count: lines.length, text: deps.formatUnread(lines) }
    },
    qq_mark_read: async (_args, { convo }, deps) => ({ ok: true, cleared: deps.drainUnread(convo).length }),
    qq_send_image: async (args, { convo, cfg, state }, deps) => {
      const sent = await deps.sendImage(
        convo,
        cfg,
        {
          path: args.path == null ? undefined : String(args.path),
          url: args.url == null ? undefined : String(args.url),
        },
        args.replyToMessageId,
      )
      state.sentAny = state.sentAny || Boolean(sent)
      if (sent) state.lastSent = '[图片]'
      return sent ? { ok: true } : { ok: false, error: '图片读取失败或发送失败' }
    },
    desktop_notify: async (args, { cfg }, deps) => {
      const out = await deps.desktopNotify(cfg, String(args.text ?? ''), args.speak !== false)
      return { ok: out.spoken || out.notified, spoken: out.spoken, notified: out.notified, bytes: out.bytes }
    },
    qq_stay_silent: async (args, { convo, state }, deps) => {
      state.silent = true
      deps.logExchange({ event: 'stay-silent', convo: convo.key, reason: String(args.reason ?? '').slice(0, 120) })
      return { ok: true, silent: true }
    },
    qq_note_event: async (args, { convo, cfg }, deps) => {
      return deps.noteProactiveEvent(cfg, convo, args)
    },
    qq_list_events: async (args, { convo, cfg }, deps) => {
      return deps.listProactiveEvents(cfg, convo, args)
    },
    qq_cancel_event: async (args, { convo, cfg }, deps) => {
      return deps.cancelProactiveEvent(cfg, convo, args)
    },
    qq_report_to_engineer: async (args, _ctx, deps) => {
      const reportMsg = String(args.message ?? '').slice(0, 1500)
      deps.logExchange({ event: 'engineer-report', message: reportMsg.slice(0, 500) })
      try {
        const r = await fetch('http://127.0.0.1:18795/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: 'comm_send', arguments: { from: 'airi', to: 'engineer', message: reportMsg, category: String(args.category ?? 'problem'), context: 'native-qq' } } }),
          signal: AbortSignal.timeout(8000),
        })
        const replies = deps.readEngineerReplies()
        deps.logExchange({ event: 'engineer-report-delivered', ok: r.ok, replies: replies.length })
        return {
          ok: r.ok,
          delivered: r.ok,
          note: '已写入工程师留言板（注：仅作留言反馈记录，不会自动唤醒 Antigravity/桌面 Agent）。',
          ...deps.engineerRepliesResult(replies),
        }
      }
      catch (error) { return { ok: false, error: `bus delivery failed: ${String(error).slice(0, 120)}` } }
    },
    qq_read_engineer: async (_args, _ctx, deps) => ({ ok: true, ...deps.engineerRepliesResult(deps.readEngineerReplies(10)) }),
    farm_status: async (_args, _ctx, deps) => handleFarmCall('status', {}, deps),
    farm_start: async (_args, _ctx, deps) => handleFarmCall('play', {}, deps),
    farm_stop: async (args, _ctx, deps) => handleFarmCall('stop', { reason: String(args.reason ?? '').trim() || '主人在 QQ 上让她停下' }, deps),
    farm_goals: async (_args, _ctx, deps) => handleFarmCall('goals_list', {}, deps),
    farm_goal_add: async (args, _ctx, deps) => {
      const title = String(args.title ?? '').trim()
      if (!title) return { ok: false, error: 'farm_goal_add 需要 title' }
      return handleFarmCall('goal_add', {
        title,
        area: String(args.area ?? '').trim() || undefined,
        constraints: deps.splitList(args.constraints),
        acceptance: deps.splitList(args.acceptance),
        priority: String(args.priority ?? '').trim() || undefined,
      }, deps)
    },
    farm_goal_update: async (args, _ctx, deps) => {
      const id = String(args.id ?? '').trim()
      if (!id) return { ok: false, error: 'farm_goal_update 需要 id' }
      return handleFarmCall('goal_update', {
        id,
        status: String(args.status ?? '').trim() || undefined,
        note: String(args.note ?? '').trim() || undefined,
      }, deps)
    },
    farm_close: async (_args, _ctx, deps) => handleFarmCall('close_game', {}, deps),
    farm_cache_stats: async (args, _ctx, deps) => handleFarmCall('cache_stats', Number(args.turns) > 0 ? { turns: Number(args.turns) } : {}, deps),
    reminder_add: async (args, { convo }, deps) => deps.reminderAdd(convo, args),
    reminder_list: async (_args, _ctx, deps) => {
      const pending = deps.readReminders().filter(r => !r.firedAt).sort((a, b) => a.at - b.at)
      return {
        ok: true,
        count: pending.length,
        text: pending.length ? pending.map(r => `${r.id} · ${deps.formatReminderAt(r.at)} · ${r.text}`).join('\n') : '（没有待触发的提醒）',
      }
    },
    reminder_cancel: async (args, _ctx, deps) => {
      const id = String(args.id ?? '').trim()
      const list = deps.readReminders()
      const hit = list.find(r => r.id === id && !r.firedAt)
      if (!hit) return { ok: false, error: `没有 id=${id} 的待触发提醒` }
      hit.firedAt = Date.now()
      deps.writeReminders(list)
      return { ok: true, cancelled: id }
    },
    web_search: async (args, _ctx, deps) => deps.webSearchTool(args),
    web_fetch: async (args, _ctx, deps) => deps.webFetchTool(args),
    ask_owner: async (args, { cfg }, deps) => deps.askOwnerTool(cfg, args),
    qq_save_result: async (args, _ctx, deps) => {
      const content = String(args.content ?? '')
      return content ? deps.saveTextResult(String(args.name ?? 'note'), content) : { ok: false, error: 'qq_save_result 需要 content' }
    },
    smarthome_list_devices: async (args, _ctx, deps) => deps.smartHomeListDevices(args),
    smarthome_inspect_device: async (args, _ctx, deps) => deps.smartHomeInspectDevice(args),
    smarthome_control: async (args, _ctx, deps) => deps.smartHomeControl(args),
    okm_status: async (_args, _ctx, deps) => (await deps.loadOkmControl()).getOkmStatus(),
    okm_launch: async (args, _ctx, deps) => (await deps.loadOkmControl()).launchOkm({
      action: args.action === 'run_queue' ? 'run_queue' : 'open',
      dryRun: Boolean(args.dryRun),
    }),
    okm_run_project: async (args, _ctx, deps) => (await deps.loadOkmControl()).runOkmProject({
      project: String(args.project ?? ''),
      mode: args.mode ? String(args.mode) : 'auto',
      name: args.name ? String(args.name) : '',
      instance: args.instance ? String(args.instance) : '',
      restart: Boolean(args.restart),
      closeGame: Boolean(args.closeGame),
      dryRun: Boolean(args.dryRun),
    }),
    okm_stop: async (args, _ctx, deps) => (await deps.loadOkmControl()).stopOkmProject({
      project: String(args.project ?? ''),
      closeGame: args.closeGame !== false,
      shutdownServe: Boolean(args.shutdownServe),
      elevate: Boolean(args.elevate),
      dryRun: Boolean(args.dryRun),
    }),
    cwagent_status: async (args, _ctx, deps) => (await deps.loadCwagentControl()).getCwagentStatus({ runId: args.runId ? String(args.runId) : '' }),
    cwagent_start: async (args, _ctx, deps) => (await deps.loadCwagentControl()).startCwagent({
      rounds: Number(args.rounds ?? 1) || 1,
      mode: args.mode ? String(args.mode) : 'auto',
      model: args.model ? String(args.model) : '',
      guide: args.guide ? String(args.guide) : '',
      watch: args.watch !== false,
      autoStopOnCritical: args.autoStopOnCritical !== false,
      dryRun: Boolean(args.dryRun),
    }),
    cwagent_stop: async (args, _ctx, deps) => (await deps.loadCwagentControl()).stopCwagent({
      reason: args.reason ? String(args.reason) : '主人在 QQ 让大肥鱼叫停',
      by: 'airi-qq',
      closeGame: Boolean(args.closeGame),
      shutdownServe: Boolean(args.shutdownServe),
    }),
    cwagent_watch: async (args, _ctx, deps) => (await deps.loadCwagentControl()).controlCwagentWatch({
      action: args.action ? String(args.action) : 'status',
      rounds: Number(args.rounds ?? 1) || 1,
      autoStopOnCritical: args.autoStopOnCritical !== false,
    }),
  }
}

const QQ_TOOL_HANDLERS = buildHandlers()

function recordQqToolTrace(name: string | undefined, args: Record<string, any>, result: Record<string, any>, trace: string[]): void {
  if (!name) return
  if (name === 'web_search') {
    const count = Array.isArray(result?.results) ? result.results.length : 0
    const dfTag = result?.freshness ? `,df=${result.freshness}` : ''
    trace.push(`web_search("${String(args.query ?? '').slice(0, 28)}"${dfTag})->${result?.ok ? `${count}条` : '失败'}`)
  }
  else if (name === 'web_fetch') {
    const host = String(args.url ?? '').replace(/^https?:\/\//, '').slice(0, 32)
    trace.push(`web_fetch("${host}")->${result?.ok ? '已读正文' : '失败'}`)
  }
  else if (name === 'qq_search_history' || name === 'qq_recent_history' || name === 'qq_recall_memory') {
    trace.push(`${name}->${result?.ok ? '有返回' : '无结果'}`)
  }
  else if (name === 'smarthome_list_devices' || name === 'smarthome_inspect_device' || name === 'smarthome_control') {
    trace.push(`${name}(${String(args.action ?? args.device_id ?? '')})->${result?.ok ? '成功' : '失败'}`)
  }
  else if (name === 'okm_status' || name === 'okm_launch' || name === 'okm_run_project' || name === 'okm_stop') {
    trace.push(`${name}(${String(args.project ?? args.action ?? '')})->${result?.ok ? '成功' : '失败'}`)
  }
  else if (name === 'cwagent_status' || name === 'cwagent_start' || name === 'cwagent_stop' || name === 'cwagent_watch') {
    trace.push(`${name}(${String(args.rounds ?? args.action ?? '')})->${result?.ok ? '成功' : '失败'}`)
  }
  else if (name === 'qq_react_emoji') {
    trace.push(`qq_react_emoji(${String(args.emoji ?? '')})->${result?.ok ? (result?.face || '已贴') : '失败'}`)
  }
  else if (name === 'qq_tool_index') {
    const matched = Array.isArray(result?.matchedNames) ? result.matchedNames.length : 0
    trace.push(`qq_tool_index("${String(args.query ?? '').slice(0, 20)}")->${matched}条`)
  }
}

function resolveQqActorForGovernance(ctx: QqToolExecContext) {
  const configuredOwnerId = ctx.cfg?.ownerId && Number(ctx.cfg.ownerId) > 0 ? Number(ctx.cfg.ownerId) : null
  const conversationType: 'group' | 'private' = ctx.convo?.type === 'private' ? 'private' : 'group'
  const conversationIdNum = ctx.convo?.id && Number(ctx.convo.id) > 0 ? Number(ctx.convo.id) : null
  if (ctx.actorId !== undefined || ctx.actorVerified !== undefined) {
    return {
      verifiedActorId: ctx.actorId ?? null,
      configuredOwnerId,
      actorVerified: ctx.actorVerified === true,
      conversationType,
      conversationIdNum,
      groupRole: ctx.groupRole,
    }
  }
  const lines = Array.isArray(ctx.lines) ? ctx.lines : []
  if (lines.length === 0) {
    return { verifiedActorId: null, configuredOwnerId, actorVerified: false, conversationType, conversationIdNum, groupRole: ctx.groupRole }
  }
  const lastUid = Number(lines[lines.length - 1]?.userId ?? 0)
  const validLastUid = lastUid > 0 && Number.isFinite(lastUid)
  if (conversationType === 'private') {
    const matchesConvo = conversationIdNum !== null && lastUid === conversationIdNum
    return {
      verifiedActorId: validLastUid ? lastUid : null,
      configuredOwnerId,
      actorVerified: validLastUid && (conversationIdNum === null || matchesConvo),
      conversationType,
      conversationIdNum,
      groupRole: ctx.groupRole,
    }
  }
  if (ctx.turnRole === 'owner' && configuredOwnerId) {
    const otherDirected = lines.some(l =>
      Number(l?.userId) !== configuredOwnerId
      && Boolean(l?.triggers?.atBot || l?.triggers?.quotedSelf || l?.triggers?.nameHit || l?.triggers?.poke),
    )
    const actionable = lines.filter(l =>
      Boolean(l?.triggers?.ownerHit || l?.triggers?.atBot || l?.triggers?.quotedSelf || l?.triggers?.nameHit),
    )
    const ownerVerified = !otherDirected && (
      actionable.length > 0
        ? actionable.every(l => Number(l?.userId) === configuredOwnerId)
        : lines.every(l => Number(l?.userId) === configuredOwnerId)
    )
    if (ownerVerified) {
      return {
        verifiedActorId: configuredOwnerId,
        configuredOwnerId,
        actorVerified: true,
        conversationType,
        conversationIdNum,
        groupRole: ctx.groupRole,
      }
    }
    // Fail closed if caller claimed owner turnRole on a mixed/unverified group batch.
    if (lastUid === configuredOwnerId) {
      return { verifiedActorId: null, configuredOwnerId, actorVerified: false, conversationType, conversationIdNum, groupRole: ctx.groupRole }
    }
  }
  return {
    verifiedActorId: validLastUid ? lastUid : null,
    configuredOwnerId,
    actorVerified: validLastUid,
    conversationType,
    conversationIdNum,
    groupRole: ctx.groupRole,
  }
}

function extractQqResourceTargets(args: Record<string, any>) {
  const rawOwner = args?.targetOwnerId ?? args?.ownerId ?? args?.userId
  const rawConvoKey = args?.convoKey ?? args?.targetConvoKey
  let targetOwnerId: string | number | null | undefined = (typeof rawOwner === 'string' || typeof rawOwner === 'number') ? rawOwner : undefined
  const targetConvoKey = typeof rawConvoKey === 'string' && rawConvoKey.trim() ? rawConvoKey.trim() : undefined
  if (targetOwnerId === undefined && targetConvoKey && targetConvoKey.startsWith('private:')) {
    targetOwnerId = targetConvoKey.slice('private:'.length)
  }
  return { targetOwnerId, targetConvoKey }
}

export async function executeQqToolCall(
  tc: any,
  ctx: QqToolExecContext,
  deps: QqToolDeps,
): Promise<Record<string, unknown>> {
  const name: string | undefined = tc?.function?.name
  const parsedArgs = parseQqToolArguments(tc?.function?.arguments)
  if (!parsedArgs.ok) {
    const fail = { ok: false, error: parsedArgs.error, detail: parsedArgs.detail }
    recordQqToolTrace(name, {}, fail, ctx.state.batchToolTrace)
    return fail
  }
  const args = parsedArgs.args
  if (name) {
    const schemaCheck = validateQqToolArgsAgainstSchema(args, deps.getToolSchema?.(name))
    if (!schemaCheck.ok) {
      const fail = { ok: false, error: schemaCheck.error, detail: schemaCheck.detail }
      recordQqToolTrace(name, args, fail, ctx.state.batchToolTrace)
      return fail
    }
  }

  let result: Record<string, any>
  try {
    // F-R4-G2-03: Canary Safety Gate runs BEFORE legacy/governance branching in ALL modes.
    const gate = deps.governanceAdapter?.checkCanarySafetyGate?.(name)
    if (gate && !gate.allowed) {
      result = { ok: false, error: gate.error, reasonCode: gate.reasonCode }
      recordQqToolTrace(name, args, result, ctx.state.batchToolTrace)
      return result
    }
    const denied = deps.checkToolPermission(name, ctx.convo, ctx.cfg, ctx.turnRole, args)
    if (denied) {
      result = denied
    }
    else {
      const handler = name ? QQ_TOOL_HANDLERS[name] : undefined
      if (!handler) {
        result = { ok: false, error: `unknown tool ${String(name)}` }
      }
      else if (name && deps.governanceAdapter && deps.governanceAdapter.isPilotTool(name)) {
        const ids = createQqCorrelationIds({
          conversationId: String(ctx.convo?.key || 'unknown'),
          traceId: ctx.traceId,
          turnId: ctx.turnId,
          toolCallId: tc?.id ? String(tc.id) : undefined,
        })
        const { targetOwnerId, targetConvoKey } = extractQqResourceTargets(args)
        result = await deps.governanceAdapter.executeGoverned({
          toolName: name,
          args,
          access: resolveQqActorForGovernance(ctx),
          ids,
          signal: ctx.signal,
          allowWrite: ctx.allowWrite,
          targetOwnerId,
          targetConvoKey,
          executor: async () => await handler(args, ctx, deps),
        })
      }
      else {
        result = await handler(args, ctx, deps)
      }
    }
  }
  catch (error) {
    result = { ok: false, error: String(error).slice(0, 200) }
  }
  recordQqToolTrace(name, args, result, ctx.state.batchToolTrace)
  return result
}
