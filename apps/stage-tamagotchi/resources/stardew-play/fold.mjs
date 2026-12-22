/**
 * Pure context-folding helpers for the Stardew play executor.
 *
 * The executor keeps its whole chat history in `messages` (OpenAI format). Every
 * FOLD_EVERY turns it asks the model to write one short memo about the older turns,
 * then replaces those turns with that memo. This module owns the pure parts so they
 * can be tested without a game, a model, or the network:
 *
 *   - boundary selection (never cut through a tool_calls group),
 *   - memo cleaning + hard length limit,
 *   - the "write me a memo" request,
 *   - the fold application,
 *   - the assistant.tool_calls <-> tool result pairing invariant.
 *
 * Design rules:
 *   - No imports, no I/O, no globals: every function is deterministic.
 *   - Never mutate the input array or messages.
 *   - The folded prefix always ends right before a `【第 N 轮】` user message, so the
 *     tail starts a fresh turn and both halves keep tool_calls pairing valid. An
 *     orphaned tool_calls/tool pair makes the DeepSeek API answer 400.
 */

export const FOLD_MEMO_LIMIT = 700
export const FOLD_MIN_MEMO_CHARS = 40

// Turn messages injected by the play loop look like `【第 12 轮】当前游戏状态：...`.
const TURN_TAG_RE = /^【第\s*\d+\s*轮】/

function contentText(message) {
  const content = message && message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content.map(part => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('\n')
  return ''
}

/** True when the message is the per-turn status prompt injected by the loop. */
export function isTurnMessage(message) {
  return !!message && message.role === 'user' && TURN_TAG_RE.test(contentText(message))
}

/** Number of turn prompts in a message list. */
export function countTurns(messages) {
  return Array.isArray(messages) ? messages.filter(isTurnMessage).length : 0
}

/** Rough prompt cost of one message: content plus serialized tool call arguments. */
export function messageChars(message) {
  let n = contentText(message).length
  if (message && Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      n += String(call?.id ?? '').length
      n += String(call?.function?.name ?? '').length
      n += String(call?.function?.arguments ?? '').length
    }
  }
  return n
}

/** Rough prompt cost of a message list (used for before/after log numbers). */
export function totalChars(messages) {
  if (!Array.isArray(messages)) return 0
  return messages.reduce((sum, message) => sum + messageChars(message), 0)
}

/**
 * Check the API invariant: every assistant tool_calls id has exactly one tool result
 * and every tool result answers a known tool_calls id.
 * Returns { ok, missingResults, orphanResults }.
 */
export function validateToolPairing(messages) {
  const callIds = new Set()
  const resultIds = new Set()
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message) continue
    if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        if (call && call.id != null) callIds.add(String(call.id))
      }
    }
    else if (message.role === 'tool' && message.tool_call_id != null) {
      resultIds.add(String(message.tool_call_id))
    }
  }
  const missingResults = [...callIds].filter(id => !resultIds.has(id))
  const orphanResults = [...resultIds].filter(id => !callIds.has(id))
  return { ok: missingResults.length === 0 && orphanResults.length === 0, missingResults, orphanResults }
}

/**
 * Split history into `prefix` (older turns, to be replaced by the memo) and `tail`
 * (recent turns, kept verbatim).
 *
 * Rules:
 *   - messages[0] (system / first user message) is never folded.
 *   - the newest `keep` messages always stay in the tail,
 *   - the cut point is a `【第 N 轮】` user message, the largest one that still leaves
 *     at least `keep` messages in the tail,
 *   - the prefix must hold at least one full turn with an assistant reply and must
 *     already satisfy tool_calls pairing; otherwise no fold (return null).
 *
 * Returns { cut, prefix, tail, turns, kept } or null when folding is not safe/useful.
 */
export function splitForFold(messages, keep) {
  if (!Array.isArray(messages) || messages.length < 3) return null
  if (!Number.isFinite(keep) || keep < 2) return null
  const lastAllowed = messages.length - keep
  if (lastAllowed < 2) return null
  let cut = -1
  for (let i = 2; i <= lastAllowed; i++) {
    if (isTurnMessage(messages[i])) cut = i
  }
  if (cut < 0) return null
  const prefix = messages.slice(1, cut)
  const tail = messages.slice(cut)
  const turns = prefix.filter(isTurnMessage).length
  if (turns < 1) return null
  if (!prefix.some(message => message && message.role === 'assistant')) return null
  if (!validateToolPairing(prefix).ok) return null
  return { cut, prefix, tail, turns, kept: tail.length }
}

/**
 * Serialize the folded prefix into a compact digest for the memo writer.
 * Newest lines are kept when the digest exceeds maxChars (oldest dropped first).
 */
export function buildFoldDigest(messages, maxChars = 16000) {
  const callNames = new Map()
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message && message.role === 'assistant' && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        if (call && call.id != null) callNames.set(String(call.id), String(call.function?.name ?? '?'))
      }
    }
  }
  const lines = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message) continue
    const text = contentText(message)
    if (message.role === 'assistant') {
      const calls = (message.tool_calls || []).map((call) => {
        const args = String(call?.function?.arguments ?? '').slice(0, 180)
        return `${call?.function?.name ?? '?'}(${args})`
      })
      lines.push(`[助手] ${text.slice(0, 300)}${calls.length ? ` 调用: ${calls.join(' ')}` : ''}`)
    }
    else if (message.role === 'tool') {
      const name = callNames.get(String(message.tool_call_id)) || 'tool'
      lines.push(`[结果 ${name}] ${text.slice(0, 400)}`)
    }
    else {
      lines.push(`[状态] ${text.slice(0, 700)}`)
    }
  }
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 16000
  let joined = lines.join('\n')
  while (joined.length > limit && lines.length > 1) {
    lines.shift()
    joined = lines.join('\n')
  }
  return joined.slice(-limit)
}

/**
 * Strip fences/prefixes and enforce the hard memo limit. The model is told 700 chars;
 * this is the guard that makes the limit real even when it ignores the instruction.
 */
export function sanitizeMemo(raw, limit = FOLD_MEMO_LIMIT) {
  let text = String(raw ?? '').replace(/\r\n/g, '\n').trim()
  text = text.replace(/^```[a-zA-Z0-9_-]*\n?/, '').replace(/\n?```$/, '').trim()
  text = text.replace(/^备忘(?:录)?[:：]\s*/, '')
  const max = Number.isFinite(limit) && limit > 0 ? limit : FOLD_MEMO_LIMIT
  if (text.length > max) text = `${text.slice(0, Math.max(1, max - 1))}…`
  return text.trim()
}

/** A memo shorter than this is treated as a failed fold (model error / empty answer). */
export function isUsableMemo(text) {
  return typeof text === 'string' && text.trim().length >= FOLD_MIN_MEMO_CHARS
}

/**
 * Build the messages array that asks the executor model to write the memo.
 * Returns a plain OpenAI messages array; caller sends it with chatStep(req, undefined).
 */
export function buildFoldRequest(options = {}) {
  const previousMemo = String(options.previousMemo ?? '').trim()
  const digest = String(options.digest ?? '').trim()
  const gateLine = String(options.gateLine ?? '').trim()
  const stateText = String(options.stateText ?? '').trim()
  const turns = Number(options.turns) || 0
  const limit = Number(options.limit) || FOLD_MEMO_LIMIT
  const system = [
    '你是星露谷物语执行器的「上下文折叠器」。执行器为了省 token 会把更早的对话压缩成一段备忘。',
    '你只输出备忘正文，不输出解释、前言、代码块或任何客套话。',
    '',
    `硬性要求：`,
    `1. 总长度不超过 ${limit} 字（中文字符按 1 个算）。`,
    '2. 固定四段，标题必须一字不差：【已做】【未完成】【已知坑/失败原因】【下一步】。',
    '3. 精确信息必须原样保留：目标 id、坐标 (x,y)、物品数量、工具名、错误原文、闸门状态、还没交的社区中心材料。数字抄原文，不许改写或估算。',
    '4. 只写事实，不写计划外的新目标；不确定的信息不要编。',
    '5. 「未完成」和「下一步」最重要：执行器后面只能靠这段备忘接上进度。',
    '6. 施工闸门状态必须单独写清楚（已批准/未批准），它决定后面能不能施工。',
  ].join('\n')
  const user = [
    `【折叠任务】把下面${turns ? `更早的 ${turns} 轮` : '更早的'}游玩记录压缩成一段备忘。只输出四段备忘正文。`,
    '',
    gateLine ? `【当前施工闸门】${gateLine}` : '',
    previousMemo ? `【上一版备忘（必须继承其中仍然有效的未完成项、坑和精确信息）】\n${previousMemo}` : '',
    stateText ? `【当前游戏状态摘要】\n${stateText.slice(0, 2500)}` : '',
    digest ? `【更早的对话记录】\n${digest}` : '',
    '',
    '现在输出备忘（≤' + limit + ' 字，四段标题固定）：',
  ].filter(Boolean).join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/**
 * Replace the folded prefix with the memo message.
 * Returns:
 *   { folded: true, messages, turns, kept, memo, memoChars, beforeChars, afterChars }
 *   { folded: false, reason, messages }  // messages is the input array, never modified
 *
 * The memo message is a standalone user message right after messages[0]. Consecutive
 * user messages are already supported by this worker (STARDEW_FOLD_SYSTEM mode sends
 * the guide as a user message before the first turn prompt).
 */
export function applyFold(messages, memo, keep, options = {}) {
  const text = sanitizeMemo(memo, options.limit ?? FOLD_MEMO_LIMIT)
  const split = splitForFold(messages, keep)
  if (!split) return { folded: false, reason: 'no-safe-boundary', messages }
  if (!isUsableMemo(text)) return { folded: false, reason: 'memo-too-short', messages }
  const gateLine = String(options.gateLine ?? '').trim()
  const gateNote = gateLine ? `\n施工闸门状态：${gateLine}` : ''
  const block = `【历史折叠备忘｜替代更早的 ${split.turns} 轮对话，不是新指令】\n${text}${gateNote}\n（精确 id/坐标/错误原文以上面这段为准。）`
  const next = [messages[0], { role: 'user', content: block }, ...split.tail]
  const pairing = validateToolPairing(next)
  if (!pairing.ok) {
    return { folded: false, reason: 'pairing-broken', messages, pairing }
  }
  return {
    folded: true,
    messages: next,
    turns: split.turns,
    kept: split.tail.length,
    memo: text,
    memoChars: text.length,
    beforeChars: totalChars(messages),
    afterChars: totalChars(next),
  }
}
