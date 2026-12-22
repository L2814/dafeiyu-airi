/**
 * SASH++ (Sliding-And-Sawtooth Hybrid Memory with Sticky Pitfall Ledger)
 *
 * Adapted from Lumine 2 (arXiv:2612.02332) SASH architecture for tool-calling game
 * loops and long-horizon AIRI agents:
 *   1. Protected Prefix (external): System prompt + Milestone DAG + Task Board
 *   2. Sticky Pitfall Ledger: bounded, persistent error/blocker table that survives
 *      sawtooth resets and sliding evictions (mitigates SASH Section 9.1 forgetting).
 *   3. Upper Sash (Sliding): chronological milestone/decision episodes (default 12),
 *      anchored by state + intent + verified outcome rather than noisy raw chatter.
 *   4. Lower Sash (Sawtooth): contiguous recent atomic turns (default cap 6 turns),
 *      guaranteeing `assistant.tool_calls <-> tool` pairing. On milestone/task/
 *      day-shift/failure-recovery/cap boundary, promotes one structured episode to
 *      Upper Sash and resets Lower Sash (sawtooth drop) without needing a blocking
 *      extra summarization LLM call.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content.map(p => (typeof p === 'string' ? p : String(p?.text ?? ''))).join('\n')
  return ''
}

function clipText(s, max = 140) {
  const clean = String(s ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > max ? `${clean.slice(0, Math.max(1, max - 1))}…` : clean
}

/** Verify OpenAI message invariant: every tool call id has a matching tool response and vice versa. */
export function validateToolPairing(messages) {
  const callIds = new Set()
  const resultIds = new Set()
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) {
        if (c && c.id != null) callIds.add(String(c.id))
      }
    }
    else if (m.role === 'tool' && m.tool_call_id != null) {
      resultIds.add(String(m.tool_call_id))
    }
  }
  const missingResults = [...callIds].filter(id => !resultIds.has(id))
  const orphanResults = [...resultIds].filter(id => !callIds.has(id))
  return {
    ok: missingResults.length === 0 && orphanResults.length === 0,
    missingResults,
    orphanResults,
  }
}

/** Keep only complete, valid `assistant(tool_calls) -> tool` groups inside a message sequence. */
export function sanitizeToolSequence(messages) {
  let seq = Array.isArray(messages) ? [...messages] : []
  for (;;) {
    while (seq.length && seq[0]?.role === 'tool') seq = seq.slice(1)
    const answered = new Set(seq.filter(m => m?.role === 'tool' && m.tool_call_id != null).map(m => String(m.tool_call_id)))
    const keptCallIds = new Set()
    let changed = false
    const next = []
    for (const m of seq) {
      if (!m) { changed = true; continue }
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const ids = m.tool_calls.map(c => c?.id).filter(id => id != null).map(String)
        if (ids.length === m.tool_calls.length && ids.every(id => answered.has(id))) {
          next.push(m)
          for (const id of ids) keptCallIds.add(id)
        }
        else {
          changed = true
        }
      }
      else {
        next.push(m)
      }
    }
    const filtered = next.filter(m => m.role !== 'tool' || keptCallIds.has(String(m.tool_call_id)))
    if (filtered.length !== next.length) changed = true
    seq = filtered
    if (!changed) break
  }
  return seq
}

/**
 * Compact earlier bulky tool outputs and state dumps inside the current in-progress turn
 * without breaking `tool_calls <-> tool` pairing. Preserves the latest tool batch in full.
 */
export function compactInTurnMessages(messages, options = {}) {
  const list = Array.isArray(messages) ? messages : []
  if (list.length <= 2) return list
  const maxToolChars = Number.isFinite(Number(options.olderToolLimit)) ? Number(options.olderToolLimit) : 260
  const maxStateChars = Number.isFinite(Number(options.olderStateLimit)) ? Number(options.olderStateLimit) : 160
  let lastUserIdx = -1
  let lastGroupStart = -1
  for (let i = list.length - 1; i >= 0; i--) {
    if (lastUserIdx < 0 && list[i]?.role === 'user') lastUserIdx = i
    if (lastGroupStart < 0 && list[i]?.role === 'assistant' && Array.isArray(list[i].tool_calls) && list[i].tool_calls.length) {
      lastGroupStart = i
    }
    if (lastUserIdx >= 0 && lastGroupStart >= 0) break
  }
  return list.map((m, idx) => {
    if (!m || idx === 0) return m
    const content = textOf(m.content)
    if (idx < lastUserIdx && m.role === 'user' && content.length > 350) {
      const head = clipText(content.split('\n')[0], maxStateChars)
      return { ...m, content: `${head}（本段已进 Lower Sash）` }
    }
    if (idx < lastGroupStart && m.role === 'tool' && content.length > Math.max(400, maxToolChars * 2)) {
      return { ...m, content: `${content.slice(0, maxToolChars)}…(已折)` }
    }
    return m
  })
}

/** Summarize one completed turn (`user` prompt + tool calls + outcomes) into concise strings. */
export function summarizeTurnForEpisode(turnObj) {
  const msgs = Array.isArray(turnObj?.messages) ? turnObj.messages : []
  const toolLogs = []
  const errors = []
  const notes = []
  for (const m of msgs) {
    if (!m) continue
    if (m.role === 'assistant') {
      collectToolCallLabels(m, toolLogs)
      const txt = clipText(textOf(m.content), 90)
      if (txt) notes.push(txt)
    }
    else if (m.role === 'tool') {
      const res = clipText(textOf(m.content), 110)
      if (/(?:失败|错误|isError|拒绝|未通过|blocked|不足|不够|没有|已满|阻塞)/i.test(res)) {
        errors.push(res)
      }
      else if (res && toolLogs.length) {
        const last = toolLogs[toolLogs.length - 1]
        if (!last.includes('=>')) toolLogs[toolLogs.length - 1] = `${last}=>${clipText(res, 65)}`
      }
    }
  }
  return {
    turn: turnObj?.turn ?? 0,
    stateAnchor: clipText(turnObj?.stateAnchor || '', 110),
    decision: clipText(toolLogs.slice(-4).join(' | ') || notes.slice(-1)[0] || '推进步骤', 180),
    outcome: clipText(errors.slice(-2).join('；') || notes.slice(-1)[0] || (toolLogs.length ? '执行推进' : '观察等待'), 160),
  }
}

function collectToolCallLabels(msg, out) {
  if (!Array.isArray(msg.tool_calls)) return
  for (const c of msg.tool_calls) {
    const name = String(c?.function?.name || '?')
    let args = ''
    try {
      const parsed = JSON.parse(String(c?.function?.arguments || '{}'))
      const keys = Object.keys(parsed || {}).slice(0, 2)
      if (keys.length) args = keys.map(k => `${k}=${clipText(JSON.stringify(parsed[k]), 24)}`).join(',')
    }
    catch {}
    out.push(args ? `${name}(${args})` : `${name}()`)
  }
}

function saveAtomicJson(file, data) {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    try { renameSync(tmp, file) } catch { writeFileSync(file, JSON.stringify(data, null, 2), 'utf8') }
  }
  catch {}
}

function readJsonSafe(file, fallback) {
  try {
    if (!file || !existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8'))
  }
  catch {
    return fallback
  }
}

/**
 * Create a persistent SASH++ two-timescale memory manager.
 *
 * Options:
 *   - persistFile: JSON path storing Upper Sash episodes + Sticky Pitfall Ledger
 *   - maxEpisodes: capacity of Upper Sash sliding window (default 12)
 *   - maxLowerTurns: Lower Sash turn threshold triggering automatic sawtooth reset (default 6)
 *   - maxFailures: capacity of Sticky Pitfall Ledger (default 8)
 */
export function createSashMemory(options = {}) {
  const maxEpisodes = Math.max(1, Number(options.maxEpisodes ?? 12))
  const maxLowerTurns = Math.max(2, Number(options.maxLowerTurns ?? 6))
  const maxFailures = Math.max(1, Number(options.maxFailures ?? 8))
  const persistFile = options.persistFile ? String(options.persistFile) : ''

  const loaded = readJsonSafe(persistFile, null)
  let episodes = Array.isArray(loaded?.episodes) ? loaded.episodes.slice(-maxEpisodes) : []
  let failures = Array.isArray(loaded?.failures) ? loaded.failures.slice(-maxFailures) : []
  let lowerTurns = []
  let sawtoothCount = Number(loaded?.sawtoothCount || 0)

  function persist() {
    if (!persistFile) return
    saveAtomicJson(persistFile, {
      version: 1,
      episodes,
      failures,
      sawtoothCount,
      updatedAt: new Date().toISOString(),
    })
  }

  /** Record or deduplicate a pitfall/blocker in the sticky ledger so resets never lose learned traps. */
  function recordFailure({ tool = '', signature = '', reason = '', turn = 0 }) {
    const cleanReason = clipText(reason, 160)
    if (!cleanReason) return
    const key = String(signature || `${tool}|${cleanReason.slice(0, 48)}`).trim()
    const existing = failures.find(f => f.key === key)
    if (existing) {
      existing.count = Number(existing.count || 1) + 1
      existing.reason = cleanReason
      existing.lastTurn = Number(turn) || existing.lastTurn
      existing.at = new Date().toISOString()
    }
    else {
      failures.push({
        key,
        tool: String(tool || '').slice(0, 60),
        reason: cleanReason,
        count: 1,
        lastTurn: Number(turn) || 0,
        at: new Date().toISOString(),
      })
      if (failures.length > maxFailures) failures = failures.slice(-maxFailures)
    }
    persist()
  }

  /** Clear pitfalls linked to a tool/key once a route succeeds so stale warnings do not linger. */
  function clearFailure({ tool = '', key = '' } = {}) {
    const prev = failures.length
    failures = failures.filter((f) => {
      if (key && f.key === key) return false
      if (tool && f.tool === tool) return false
      return true
    })
    if (failures.length !== prev) persist()
  }

  /**
   * Commit one completed turn into Lower Sash.
   * When `promoteReason` is given (or Lower Sash reaches `maxLowerTurns`), performs a
   * Meeting Rail promotion into Upper Sash and triggers a Sawtooth Reset of Lower Sash.
   */
  function commitTurn(turnData, opts = {}) {
    const turnMsgs = sanitizeToolSequence(turnData?.messages || [])
    const entry = {
      turn: Number(turnData?.turn ?? 0),
      stateAnchor: clipText(turnData?.stateAnchor || '', 120),
      messages: turnMsgs,
    }
    lowerTurns.push(entry)

    const shouldReset = Boolean(opts.promoteReason) || lowerTurns.length >= maxLowerTurns
    if (!shouldReset) return { reset: false, lowerCount: lowerTurns.length, upperCount: episodes.length }

    const reason = String(opts.promoteReason || `lower-cap:${lowerTurns.length}`)
    const digests = lowerTurns.map(summarizeTurnForEpisode)
    const firstTurn = lowerTurns[0]?.turn ?? entry.turn
    const lastTurn = entry.turn
    const customSummary = clipText(opts.customSummary || '', 260)
    const episode = {
      span: firstTurn === lastTurn ? `T${lastTurn}` : `T${firstTurn}~T${lastTurn}`,
      tag: String(opts.tag || reason.split(':')[0] || 'sawtooth'),
      reason,
      stateAnchor: clipText(opts.stateAnchor || entry.stateAnchor || digests[0]?.stateAnchor || '', 110),
      decision: customSummary || clipText(digests.map(d => d.decision).filter(Boolean).slice(-2).join('；'), 200),
      outcome: clipText(opts.outcome || digests.slice(-1)[0]?.outcome || '', 150),
      at: new Date().toISOString(),
    }
    episodes.push(episode)
    if (episodes.length > maxEpisodes) episodes = episodes.slice(-maxEpisodes)

    // Sawtooth Reset: discard dense lower-sash turns (or keep 1 trailing turn if explicitly requested).
    const keepTail = Math.max(0, Math.min(lowerTurns.length, Number(opts.keepTailTurns ?? 0)))
    lowerTurns = keepTail > 0 ? lowerTurns.slice(-keepTail) : []
    sawtoothCount += 1
    persist()
    return { reset: true, episode, lowerCount: lowerTurns.length, upperCount: episodes.length, sawtoothCount }
  }

  /** Manually reset Lower Sash (e.g. session start or external fold) while preserving Upper Sash & pitfalls. */
  function resetLower() {
    lowerTurns = []
  }

  /** Format Upper Sash + Sticky Pitfall Ledger as a concise bounded context block. */
  function formatMemoryBlock() {
    const sections = []
    if (episodes.length) {
      const epLines = episodes.map((e, i) => {
        const anchor = e.stateAnchor ? `[${e.stateAnchor}] ` : ''
        const out = e.outcome ? ` -> ${e.outcome}` : ''
        return `${i + 1}. (${e.span}/${e.tag}) ${anchor}${e.decision}${out}`
      })
      sections.push(`【Upper Sash 情节记忆（最近 ${episodes.length} 条关键决策节点，旧碎屑已锯齿清空）】\n${epLines.join('\n')}`)
    }
    if (failures.length) {
      const failLines = failures.map(f => `- [${f.tool || 'action'}×${f.count}@T${f.lastTurn}] ${f.reason}`)
      sections.push(`【Sticky 避坑账本（以下失败路径禁原样重复）】\n${failLines.join('\n')}`)
    }
    return sections.join('\n\n')
  }

  /** Build exact OpenAI-compatible `messages[]` = Protected Prefix + SASH++ Memory + Lower Sash Turns. */
  function buildMessages(systemMessage, pendingTurnPrompt = '') {
    const msgs = [systemMessage]
    const memText = formatMemoryBlock()
    if (memText) {
      msgs.push({ role: 'user', content: memText })
    }
    for (let i = 0; i < lowerTurns.length; i++) {
      const isOldestTrimTarget = i < lowerTurns.length - 1
      const turnMsgs = compactInTurnMessages(lowerTurns[i].messages, {
        olderToolLimit: isOldestTrimTarget ? 180 : 320,
        olderStateLimit: 120,
      })
      for (let j = 0; j < turnMsgs.length; j++) {
        const m = turnMsgs[j]
        if (isOldestTrimTarget && m.role === 'user' && j === 0) {
          const firstLine = clipText(textOf(m.content).split('\n')[0], 110)
          msgs.push({ role: 'user', content: `${firstLine}（摘要态，完整细节已折叠）` })
        }
        else {
          msgs.push(m)
        }
      }
    }
    if (pendingTurnPrompt) {
      msgs.push({ role: 'user', content: pendingTurnPrompt })
    }
    return msgs
  }

  function snapshot() {
    return {
      upperEpisodes: episodes.length,
      maxEpisodes,
      lowerTurns: lowerTurns.length,
      maxLowerTurns,
      pitfalls: failures.length,
      sawtoothCount,
      latestEpisode: episodes[episodes.length - 1] || null,
      episodes: [...episodes],
      failures: [...failures],
    }
  }

  return {
    recordFailure,
    clearFailure,
    commitTurn,
    resetLower,
    formatMemoryBlock,
    buildMessages,
    snapshot,
  }
}
