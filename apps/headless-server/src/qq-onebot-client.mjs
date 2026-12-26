import { readFileSync } from 'node:fs'
import {
  appendQqHistory,
  listQqMessages,
  loadMemories,
  readQqConfig,
  sendQqMessage,
  syncPersonaAgentsMd,
} from './memory-store.mjs'
import { applyRegexPipeline, compilePromptPack, ensurePersonaPack } from './prompt-orchestration.mjs'
import { sanitizeNickname } from './agent-core/protocol.mjs'
import { SessionSerialQueue } from './agent-core/queue.mjs'
import { runNoToolAgentTurn } from './agent-core/workflow.mjs'

function promptNickname(nick, userId) {
  const cleanNick = sanitizeNickname(nick)
  if (cleanNick) return cleanNick
  const numericUserId = Number(userId)
  return Number.isSafeInteger(numericUserId) && numericUserId > 0 ? String(numericUserId) : '用户'
}

function extractOnebotTextAndImages(ev, selfId) {
  const segs = Array.isArray(ev.message) ? ev.message : []
  let atBot = false
  const images = []
  let text = ''

  if (segs.length > 0) {
    const parts = []
    for (const seg of segs) {
      if (!seg || typeof seg !== 'object') continue
      if (seg.type === 'text') {
        parts.push(String(seg.data?.text || ''))
      }
      else if (seg.type === 'at') {
        const qq = String(seg.data?.qq || '')
        if (qq === String(selfId) || qq === 'all') {
          if (qq === String(selfId)) atBot = true
          parts.push(`@${qq}`)
        }
        else if (qq) {
          parts.push(`@${qq}`)
        }
      }
      else if (seg.type === 'image') {
        const u = String(seg.data?.url || seg.data?.file || '')
        if (u.startsWith('http://') || u.startsWith('https://')) images.push(u)
        parts.push('[图片]')
      }
      else if (seg.type === 'record') {
        parts.push('[语音]')
      }
      else if (seg.type === 'reply') {
        parts.push('[引用]')
      }
    }
    text = parts.join('').trim()
  }
  else {
    text = String(ev.raw_message || '').trim()
    if (selfId && text.includes(`[CQ:at,qq=${selfId}]`)) atBot = true
    text = text.replace(/\[CQ:image,[^\]]*\]/g, '[图片]').replace(/\[CQ:at,qq=(\d+)\]/g, '@$1').trim()
  }

  return { text, images: images.slice(0, 4), atBot }
}

function buildOnebotWsUrl(wsUrl, token) {
  const clean = String(wsUrl || '').trim().replace(/\/+$/, '')
  if (!clean) return ''
  if (!token) return clean
  const sep = clean.includes('?') ? '&' : '?'
  return `${clean}${sep}access_token=${encodeURIComponent(token)}`
}

/**
 * Built-in standalone OneBot11 WebSocket receiver + responder for headless mode
 * (NAS Docker / Linux / Termux / clean server). Disabled when Windows Companion
 * owns the desktop `qq-onebot.ts` process (`AIRI_DISABLE_HEADLESS_ONEBOT_WS=1`).
 */
export function createHeadlessQqClient(cfg, engine, env = process.env) {
  let ws = null
  let reconnectTimer = null
  let stopped = false
  let backoffMs = 3000
  const replyQueue = new SessionSerialQueue({ maxDepth: 24, ttlMs: 120_000 })
  const status = {
    mode: env.AIRI_DISABLE_HEADLESS_ONEBOT_WS === '1' ? 'desktop-companion' : 'standalone-ws',
    wsConnected: false,
    wsUrl: '',
    selfId: 0,
    lastEventAt: '',
    lastError: '',
  }

  async function maybeAutoReply(qqCfg, convo, incomingNick, incomingUserId, incomingText, isGroup, atBot) {
    try {
      const modelIncomingNick = promptNickname(incomingNick, incomingUserId)
      if (qqCfg.quietAll) return
      if (qqCfg.selfId && convo === `private:${qqCfg.selfId}`) return

      const nameHit = qqCfg.names.some(n => n && incomingText.includes(n))
      const shouldReply = isGroup ? (atBot || nameHit) : (qqCfg.privateAllowList.length === 0 || qqCfg.privateAllowList.includes(Number(convo.split(':')[1] || 0)))
      if (!shouldReply) return

      syncPersonaAgentsMd(cfg)
      const pack = ensurePersonaPack(cfg)
      const memHits = loadMemories(cfg, incomingText, 5).items.map(m => `- ${m.description}: ${m.body}`).join('\n')
      const recent = listQqMessages(cfg, convo, 12).map(m => ({
        role: m.isSelf ? 'assistant' : 'user',
        content: m.isSelf ? m.text : `${promptNickname(m.nick, m.userId)}: ${m.text}`,
      }))
      const compiled = compilePromptPack(pack, {
        channel: 'qq',
        userName: modelIncomingNick,
        userInput: incomingText,
        recentMessages: recent,
        memoriesText: memHits,
        capabilityBlock: `你正在 QQ ${isGroup ? '群聊' : '私聊'} 中简短自然地回复「${modelIncomingNick}」，不要输出工具名、JSON 或长篇说教。`,
      })
      const messagesForModel = [
        ...(recent.length <= 2 ? compiled.exampleMessages : []),
        ...recent,
      ]
      const ownerId = Number(qqCfg.ownerId || 0)
      const targetId = Number(convo.split(':')[1] || 0)
      const turn = await runNoToolAgentTurn({
        message: {
          sessionId: convo,
          channel: 'qq',
          identity: { userId: incomingUserId, displayName: incomingNick },
          text: incomingText,
          triggers: { atBot, nameHit },
        },
        ids: { selfId: Number(qqCfg.selfId || 0), ownerId },
        isOwnerPrivate: !isGroup && ownerId > 0 && targetId === ownerId,
        activeModel: 'headless-qq',
        complete: () => engine.completeQqReply(compiled.systemPrompt, messagesForModel),
        transformOutput: rawReply => applyRegexPipeline(rawReply, pack.regexRules, {
          placement: 'output',
          channel: 'qq',
          userName: modelIncomingNick,
          charName: compiled.charName,
        }).text.trim(),
      })
      const reply = turn.response.segments[0]?.text || ''
      if (!reply) return
      await sendQqMessage(cfg, convo, reply)
    }
    catch (err) {
      status.lastError = err instanceof Error ? err.message : String(err)
    }
  }

  async function handleEvent(ev, { allowReply = true } = {}) {
    if (!ev || typeof ev !== 'object') return { handled: false }
    status.lastEventAt = new Date().toISOString()
    if (ev.self_id) status.selfId = Number(ev.self_id)

    if (ev.post_type !== 'message') return { handled: true, ignored: ev.post_type || 'unknown' }
    const qqCfg = readQqConfig(cfg)
    const selfId = Number(ev.self_id || qqCfg.selfId || 0)
    if (selfId && Number(ev.user_id) === selfId) return { handled: true, self: true }

    const isGroup = ev.message_type === 'group'
    const targetId = isGroup ? Number(ev.group_id || 0) : Number(ev.user_id || 0)
    if (!targetId) return { handled: false }
    if (isGroup && qqCfg.whitelistGroups.length > 0 && !qqCfg.whitelistGroups.includes(targetId)) {
      return { handled: true, filtered: 'not-whitelisted' }
    }

    const { text, images, atBot } = extractOnebotTextAndImages(ev, selfId)
    if (!text && images.length === 0) return { handled: false }
    const convo = isGroup ? `group:${targetId}` : `private:${targetId}`
    const nick = String(ev.sender?.card || ev.sender?.nickname || ev.user_id || '用户')

    appendQqHistory(cfg, {
      convo,
      type: isGroup ? 'group' : 'private',
      id: targetId,
      userId: Number(ev.user_id || 0),
      nick,
      text: text || '[图片]',
      images,
      isSelf: false,
      kind: 'chat',
      source: 'onebot',
      ...(ev.message_id !== undefined ? { messageId: ev.message_id } : {}),
    })

    if (allowReply && status.mode === 'standalone-ws') {
      const queued = replyQueue.enqueue(convo, () => maybeAutoReply(qqCfg, convo, nick, Number(ev.user_id || 0), text, isGroup, atBot))
      if (!queued.accepted) {
        status.lastError = `reply queue full (${convo})`
      }
      else {
        void queued.done.catch(err => {
          status.lastError = err instanceof Error ? err.message : String(err)
        })
      }
    }
    return { handled: true, convo }
  }

  function closeSocket() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (ws) {
      try { ws.close() } catch {}
      ws = null
    }
    status.wsConnected = false
  }

  function connect() {
    if (stopped || env.AIRI_DISABLE_HEADLESS_ONEBOT_WS === '1') return
    const qqCfg = readQqConfig(cfg)
    status.wsUrl = qqCfg.wsUrl
    status.selfId = qqCfg.selfId || status.selfId
    if (!qqCfg.enable || !qqCfg.wsUrl || typeof WebSocket !== 'function') return

    closeSocket()
    const wsUrl = buildOnebotWsUrl(qqCfg.wsUrl, qqCfg.token)
    try {
      const sock = new WebSocket(wsUrl)
      ws = sock
      sock.addEventListener('open', () => {
        status.wsConnected = true
        status.lastError = ''
        backoffMs = 3000
      })
      sock.addEventListener('message', (msg) => {
        try {
          const ev = JSON.parse(String(msg.data || '{}'))
          void handleEvent(ev, { allowReply: true }).catch(err => {
            status.lastError = err instanceof Error ? err.message : String(err)
          })
        }
        catch {}
      })
      sock.addEventListener('error', () => {
        status.lastError = `WS error (${qqCfg.wsUrl})`
      })
      sock.addEventListener('close', () => {
        if (ws === sock) ws = null
        status.wsConnected = false
        if (!stopped) {
          reconnectTimer = setTimeout(connect, backoffMs)
          backoffMs = Math.min(backoffMs * 2, 30_000)
        }
      })
    }
    catch (err) {
      status.lastError = err instanceof Error ? err.message : String(err)
    }
  }

  return {
    start() {
      stopped = false
      connect()
    },
    reload() {
      closeSocket()
      if (!stopped) connect()
    },
    stop() {
      stopped = true
      closeSocket()
    },
    handleEvent,
    getStatus() {
      const qqCfg = readQqConfig(cfg)
      return {
        ...status,
        enable: qqCfg.enable,
        httpUrl: qqCfg.httpUrl,
        wsUrl: qqCfg.wsUrl,
        selfId: qqCfg.selfId || status.selfId,
        ownerId: qqCfg.ownerId,
        quietAll: qqCfg.quietAll,
        hasToken: Boolean(qqCfg.token),
      }
    },
  }
}
