/**
 * Pure zero-FS prompt compiler extracted verbatim from prompt-orchestration.mjs
 * (Stage B Step 6). Re-exported by prompt-orchestration.mjs for compatibility.
 */
import { cleanMarkdownAndSymbolsForSpeech } from '../speech-normalize.mjs'

export const CHANNEL_POLICIES = {
  studio: {
    id: 'studio',
    label: '直播间陪聊',
    worldBudgetTokens: 1400,
    scanDepth: 6,
    maxOutputHint: '平时像元气软萌、带点小傲娇又黏主人的小鲸鱼伙伴随口接话，自然带软乎乎尾音、波浪号或至多 1~2 个 emoji/颜文字；聊正事/游戏策略或追问原因时讲清干货，不懂不硬编。',
    includeExamples: true,
    outputPlacements: ['output', 'display'],
    ttsPlacements: ['tts'],
  },
  workspace: {
    id: 'workspace',
    label: '工作舱工程',
    worldBudgetTokens: 480,
    scanDepth: 4,
    maxOutputHint: '当前在「工作舱」处理真实工程/文件/命令任务：直接给准确结论、路径、命令与执行结果，允许使用列表、代码块与必要篇幅，不要寒暄或强行装可爱。',
    includeExamples: false,
    outputPlacements: ['output'],
    ttsPlacements: ['tts'],
  },
  qq: {
    id: 'qq',
    label: 'QQ 聊天',
    worldBudgetTokens: 1300,
    scanDepth: 8,
    maxOutputHint: '像聪明软萌、元气又带点小傲娇的熟人群友那样发 QQ（对 `·主人` 更偏心黏人撒娇，对群友俏皮可爱还会真诚夸夸）：闲聊多用软乎乎口语、适量波浪号与至多 1~2 个 emoji/颜文字，允许只扔半句可爱反应或分两气泡连发；正经讨论原理/行情或深聊时再用 3~6 句讲透。',
    includeExamples: true,
    outputPlacements: ['output', 'display'],
    ttsPlacements: ['tts'],
  },
}

/**
 * Rough bilingual token estimator matching `design.md` budgets:
 * CJK ideographs count ~1 token each; ASCII runs ~3.5 chars per token.
 */
export function estimateTokens(text) {
  const src = String(text || '')
  if (!src) return 0
  let tokens = 0
  for (const m of src.matchAll(/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]|[A-Za-z0-9_]+|\S/g)) {
    const tok = m[0]
    tokens += tok.length === 1 ? 1 : Math.ceil(tok.length / 3.5)
  }
  return tokens
}

export function parseRegexPatternString(raw, explicitFlags = '') {
  const src = String(raw || '').trim()
  if (!src) return null
  let body = src
  let flags = String(explicitFlags || '').trim()
  const literal = src.match(/^\/([\s\S]+)\/([gimsuy]*)$/)
  if (literal) {
    body = literal[1]
    flags = literal[2] || flags
  }
  if (!flags) flags = 'g'
  try {
    return new RegExp(body, flags)
  }
  catch {
    return null
  }
}

/** Apply ordered regex rules for one placement, target (`outgoing` vs `prompt`), channel & optional depth cleanly. */
export function applyRegexPipeline(text, rules, {
  placement = 'output',
  channel = 'studio',
  userName = '主人',
  charName = '大肥鱼小姐',
  target,
  depthFromEnd,
} = {}) {
  let out = String(text ?? '')
  const applied = []
  const placements = Array.isArray(placement) ? placement : [placement]
  const effectiveTarget = target || (placements.some(p => p === 'input' || p === 'world_scan' || p === 'prompt_output') ? 'prompt' : 'outgoing')
  const ordered = [
    ...rules.filter(r => r.scope === 'global'),
    ...rules.filter(r => r.scope === 'persona'),
    ...rules.filter(r => r.scope === 'preset'),
  ]
  for (const rule of ordered) {
    if (!rule?.enabled) continue
    if (!rule.placement.some(p => placements.includes(p))) continue
    if (rule.channels && rule.channels.length && !rule.channels.includes(channel)) continue
    if (effectiveTarget === 'outgoing' && rule.promptOnly && !rule.markdownOnly) continue
    if (effectiveTarget === 'prompt' && rule.markdownOnly && !rule.promptOnly) continue
    if (Number.isFinite(depthFromEnd)) {
      if (rule.minDepth !== undefined && depthFromEnd < rule.minDepth) continue
      if (rule.maxDepth !== undefined && depthFromEnd > rule.maxDepth) continue
    }
    let patText = rule.pattern
    if (rule.substituteRegex) {
      patText = patText.replace(/\{\{char\}\}/gi, escapeRegex(charName)).replace(/\{\{user\}\}/gi, escapeRegex(userName))
    }
    const re = parseRegexPatternString(patText, rule.flags)
    if (!re) continue
    try {
      const repl = String(rule.replacement ?? '')
        .replace(/\{\{char\}\}/gi, charName)
        .replace(/\{\{user\}\}/gi, userName)
      const next = out.replace(re, repl)
      if (next !== out) {
        out = next
        applied.push(rule.id)
      }
    }
    catch {
      // Fail-safe identity per design spec
    }
  }
  return { text: out, applied }
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const VALID_SPEECH_TONE_RE = /^\s*[[\u3010]\s*(小声|困|笑|累|急|安慰|问候|开心|赞|夸|感谢|惊讶|得意|谢|难过|认真|正经)\s*[\]\u3011]\s*/

/**
 * Normalize text before handing it to speech synthesis: preserves a valid leading tone
 * marker (e.g. `[小声]`) for prosody-aware backends without letting generic bracket/regex
 * rules turn `[小声]` into literal spoken text, and removes intra-CJK spaces that trigger stumbles.
 */
export function sanitizeSpeechText(rawText, {
  regexRules = [],
  channel = 'studio',
  charName = '',
  preserveToneMarker = true,
  maxChars = 800,
} = {}) {
  const src = String(rawText ?? '')
  const toneMatch = VALID_SPEECH_TONE_RE.exec(src)
  const toneTag = toneMatch ? `[${toneMatch[1]}]` : ''
  const withoutTone = toneMatch ? src.slice(toneMatch[0].length) : src

  let body = applyRegexPipeline(withoutTone, regexRules, {
    placement: 'tts',
    channel,
    charName,
  }).text

  body = cleanMarkdownAndSymbolsForSpeech(body, {
    codeBlockReplacement: ' ',
    stripShortParens: true,
    stripShortBrackets: true,
  })

  if (!body)
    return ''
  const combined = preserveToneMarker && toneTag ? `${toneTag} ${body}` : body
  return combined.slice(0, maxChars)
}

function matchSingleKey(haystack, key, { caseSensitive = false, wholeWords = false } = {}) {
  const k = String(key || '').trim()
  if (!k) return false
  const regexKey = k.match(/^\/([\s\S]+)\/([gimsuy]*)$/)
  if (regexKey) {
    const flags = regexKey[2] || (caseSensitive ? '' : 'i')
    try {
      return new RegExp(regexKey[1], flags).test(haystack)
    }
    catch {
      return false
    }
  }
  const sourceText = caseSensitive ? haystack : haystack.toLowerCase()
  const needle = caseSensitive ? k : k.toLowerCase()
  if (wholeWords && /^[A-Za-z0-9_]+$/.test(needle)) {
    return new RegExp(`\\b${escapeRegex(needle)}\\b`, caseSensitive ? '' : 'i').test(haystack)
  }
  return sourceText.includes(needle)
}

function matchesWorldEntry(entry, scanText) {
  if (!entry.enabled || !entry.content) return false
  if (entry.constant) return true
  if (!entry.keys.length) return false
  const primaryHit = entry.keys.some(k => matchSingleKey(scanText, k, entry))
  if (!primaryHit) return false
  if (!entry.secondaryKeys.length) return true
  const sec = entry.secondaryKeys
  const hits = sec.map(k => matchSingleKey(scanText, k, entry))
  switch (entry.logic) {
    case 'and_all':
    case 'all':
      return hits.every(Boolean)
    case 'not_any':
      return hits.every(h => !h)
    case 'not_all':
      return !hits.every(Boolean)
    case 'and_any':
    case 'any':
    default:
      return hits.some(Boolean)
  }
}

/** Select & budget-bound World Book entries with visited-set recursion safety (`A -> B -> A` safe). */
export function selectWorldEntries(worldEntries, { scanMessages = [], channel = 'studio', budgetTokens = 480, rules = [], userName = '主人', charName = '大肥鱼小姐' } = {}) {
  const sorted = [...worldEntries].sort((a, b) => {
    if (a.constant !== b.constant) return a.constant ? -1 : 1
    if (b.priority !== a.priority) return b.priority - a.priority
    return b.order - a.order
  })

  const rawScan = scanMessages.slice(-4).join('\n')
  const scannedBase = applyRegexPipeline(rawScan, rules, { placement: 'world_scan', channel, userName, charName }).text
  const visited = new Set()
  const selected = []
  const dropped = []
  let usedTokens = 0

  let roundText = scannedBase
  for (let step = 0; step < 3; step++) {
    let addedText = ''
    for (const entry of sorted) {
      if (visited.has(entry.id)) continue
      if (entry.channels && entry.channels.length && !entry.channels.includes(channel)) continue
      const depth = entry.scanDepth || 4
      const localScan = step === 0
        ? applyRegexPipeline(scanMessages.slice(-depth).join('\n'), rules, { placement: 'world_scan', channel, userName, charName }).text
        : roundText
      if (step > 0 && entry.excludeRecursion) continue
      if (!matchesWorldEntry(entry, localScan)) continue
      const cost = estimateTokens(entry.content)
      if (!entry.constant && usedTokens + cost > budgetTokens) {
        dropped.push({ id: entry.id, reason: 'budget_exceeded', cost })
        visited.add(entry.id)
        continue
      }
      visited.add(entry.id)
      usedTokens += cost
      selected.push(entry)
      if (entry.recursive) addedText += `\n${entry.content}`
    }
    if (!addedText.trim()) break
    roundText = addedText
  }

  return {
    selected,
    usedTokens,
    dropped,
  }
}

function substituteTemplateVars(text, { charName, userName }) {
  return String(text || '')
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName)
}

function mapRoleLabel(rawRole) {
  const roleMap = { 0: 'system', 1: 'user', 2: 'assistant', system: 'system', user: 'user', assistant: 'assistant' }
  return roleMap[String(rawRole ?? '').toLowerCase()] ?? roleMap[rawRole] ?? 'system'
}

function resolveChannelSampling(card, channel, tier = 'surface') {
  const custom = card?.extensions?.airi?.sampling?.[channel]
  const isDeep = tier === 'deep' || channel === 'workspace'
  const base = isDeep
    ? { temperature: 0.65, top_p: 1.0, frequency_penalty: 0, presence_penalty: 0 }
    : { temperature: 1.0, top_p: 1.0, frequency_penalty: 0.12, presence_penalty: 0.08 }
  if (!custom || typeof custom !== 'object') return base
  return {
    temperature: Number.isFinite(Number(custom.temperature)) ? Number(custom.temperature) : base.temperature,
    top_p: Number.isFinite(Number(custom.top_p)) ? Number(custom.top_p) : base.top_p,
    frequency_penalty: Number.isFinite(Number(custom.frequency_penalty)) ? Number(custom.frequency_penalty) : base.frequency_penalty,
    presence_penalty: Number.isFinite(Number(custom.presence_penalty)) ? Number(custom.presence_penalty) : base.presence_penalty,
  }
}

/**
 * Pure multi-layer PromptCompiler shared by `#/opencode` Live Studio, Workspace, and QQ channels.
 * Separates static persona top prompt from in-chat depth/role anchors (`depthInjections`) and sampling preset.
 */
export function compilePromptPack(pack, options = {}) {
  const channel = CHANNEL_POLICIES[options.channel] ? options.channel : 'studio'
  const policy = CHANNEL_POLICIES[channel]
  const card = pack.personaCard
  const charName = card.name || '大肥鱼小姐'
  const userName = String(options.userName || '主人')
  const rawInput = String(options.userInput || '')
  const inputPass = applyRegexPipeline(rawInput, pack.regexRules, {
    placement: 'input',
    target: 'prompt',
    channel,
    userName,
    charName,
  })

  const recentTexts = [
    ...(Array.isArray(options.recentMessages) ? options.recentMessages.map(m => String(m?.content ?? m?.text ?? '')) : []),
    inputPass.text,
  ].filter(Boolean)

  const worldRes = selectWorldEntries(pack.worldEntries, {
    scanMessages: recentTexts,
    channel,
    budgetTokens: policy.worldBudgetTokens,
    rules: pack.regexRules,
    userName,
    charName,
  })

  const isDepthEntry = e => e.position === 'in_chat' || Number.isFinite(e.depth)
  const bucket = pos => worldRes.selected
    .filter(e => e.position === pos && !isDepthEntry(e))
    .map(e => `- ${substituteTemplateVars(e.content, { charName, userName })}`)
    .join('\n')

  const depthInjections = worldRes.selected
    .filter(e => isDepthEntry(e))
    .map(e => ({
      id: e.id,
      role: mapRoleLabel(e.role),
      depth: Number.isFinite(e.depth) ? Math.max(0, Math.floor(e.depth)) : 2,
      order: Number.isFinite(e.order) ? e.order : 100,
      content: substituteTemplateVars(e.content, { charName, userName }),
    }))

  for (const e of worldRes.selected.filter(item => item.position === 'post_history' && !isDepthEntry(item))) {
    depthInjections.push({
      id: e.id,
      role: mapRoleLabel(e.role),
      depth: 1,
      order: Number.isFinite(e.order) ? e.order : 100,
      content: substituteTemplateVars(e.content, { charName, userName }),
    })
  }

  const cardDepthPrompt = card.extensions?.depth_prompt
  if (cardDepthPrompt?.prompt && String(cardDepthPrompt.prompt).trim()) {
    depthInjections.push({
      id: 'card-depth-prompt',
      role: mapRoleLabel(cardDepthPrompt.role),
      depth: Number.isFinite(Number(cardDepthPrompt.depth)) ? Math.max(0, Math.floor(Number(cardDepthPrompt.depth))) : 4,
      order: 95,
      content: substituteTemplateVars(String(cardDepthPrompt.prompt).trim(), { charName, userName }),
    })
  }

  const postHistoryText = substituteTemplateVars(card.postHistoryInstructions, { charName, userName }).trim()
  if (postHistoryText && channel !== 'workspace') {
    depthInjections.push({
      id: 'card-post-history',
      role: 'system',
      depth: 0,
      order: 80,
      content: postHistoryText,
    })
  }

  const coreIdentity = [
    `你是「${charName}」。遵守真实性准则：只陈述确定事实或真实工具/记忆返回内容，不编造未执行操作或虚假文件/路径。`,
    card.systemPrompt ? `## 角色核心准则\n${substituteTemplateVars(card.systemPrompt, { charName, userName })}` : '',
    bucket('before_persona') ? `## 基础背景设定\n${bucket('before_persona')}` : '',
    card.description ? `## 角色描述\n${substituteTemplateVars(card.description, { charName, userName })}` : '',
    card.personality ? `## 性格特征\n${substituteTemplateVars(card.personality, { charName, userName })}` : '',
    card.scenario ? `## 场景设定\n${substituteTemplateVars(card.scenario, { charName, userName })}` : '',
    bucket('after_persona') ? `## 触发背景设定（World Book）\n${bucket('after_persona')}` : '',
    options.memoriesText ? `## 相关长期记忆（事实参考）\n${options.memoriesText}` : '',
    options.capabilityBlock || '',
    `## 当前频道规则（${policy.label}）\n- ${policy.maxOutputHint}`,
  ].filter(Boolean).join('\n\n')

  const examples = policy.includeExamples
    ? (card.examples || []).slice(0, 12).flatMap(ex => ([
        { role: 'user', content: substituteTemplateVars(ex.user, { charName, userName }) },
        { role: 'assistant', content: substituteTemplateVars(ex.assistant, { charName, userName }) },
      ]))
    : []

  const depthSummary = depthInjections
    .filter(d => d.id !== 'card-post-history')
    .sort((a, b) => b.depth - a.depth || b.order - a.order)
    .map(d => `- ${d.content}`)
    .join('\n')

  // 跨会话衔接（handoff）与长期记忆。OpenCode 侧只把 `dynamicContextBlock` 拼进 turnPrompt
  // （engine.mjs runOpenCodeTurn），`systemPrompt` 只有 lite 路径在用；这段文本若只写进
  // systemPrompt，轮转后的新会话就完全不知道上一段聊过什么（"两句话就失忆"）。
  // 两条路径各自只拼一个块，因此同一个请求里这段文本只出现一次。
  const memoryBlock = options.memoriesText
    ? `[跨会话衔接与长期记忆]\n${String(options.memoriesText).trim()}`
    : ''

  // NOTE: `topDynamicContextBlock` has no consumer (no caller reads it; OpenCode takes
  // `dynamicContextBlock`, lite takes `systemPrompt`). Kept only for API compatibility — do not
  // start injecting memory/handoff text there, it would never reach the model.
  const topDynamicContextBlock = [
    bucket('after_persona') ? `[情境背景]\n${bucket('after_persona')}` : '',
    `[频道:${channel}] ${policy.maxOutputHint}`,
  ].filter(Boolean).join('\n')

  const dynamicContextBlock = [
    memoryBlock,
    bucket('after_persona') ? `[情境背景]\n${bucket('after_persona')}` : '',
    depthSummary ? `[贴近情境与口语约束]\n${depthSummary}` : '',
    postHistoryText ? `[临场提醒] ${postHistoryText}` : '',
    `[频道:${channel}] ${policy.maxOutputHint}`,
  ].filter(Boolean).join('\n')

  return {
    channel,
    charName,
    userName,
    sanitizedInput: inputPass.text,
    systemPrompt: coreIdentity,
    postHistoryInstructions: postHistoryText,
    exampleMessages: examples,
    depthInjections,
    topDynamicContextBlock,
    dynamicContextBlock,
    promptRegexRules: pack.regexRules.filter(r => r?.enabled && r.promptOnly),
    sampling: resolveChannelSampling(card, channel, options.tier),
    trace: {
      cardId: card.id,
      cardName: charName,
      channel,
      matchedWorldIds: worldRes.selected.map(e => e.id),
      worldTokens: worldRes.usedTokens,
      droppedWorld: worldRes.dropped,
      inputRegexApplied: inputPass.applied,
      depthInjectionCount: depthInjections.length,
    },
  }
}

/**
 * Assemble the final OpenAI-compatible `messages[]` array with:
 * - persistent few-shot dialogue examples (never dropped after turn 2)
 * - `promptOnly` + depth-scoped history regex annotation (`TG-杀` / `TG-巡回`)
 * - true in-chat `depth` + `role` injection (safe for tool-calling turns)
 */
export function buildPromptMessages(compiled, historyMessages = [], options = {}) {
  const channel = compiled?.channel || options.channel || 'studio'
  const rules = Array.isArray(options.rules) ? options.rules : []
  const charName = compiled?.charName || '大肥鱼小姐'
  const userName = compiled?.userName || '主人'
  const systemText = String(options.systemOverride ?? compiled?.systemPrompt ?? '').trim()
  const maxHistory = Number.isFinite(Number(options.maxHistory)) ? Number(options.maxHistory) : 24
  const includeExamples = options.includeExamples !== false && Array.isArray(compiled?.exampleMessages)
  const exampleCount = Number.isFinite(Number(options.maxExamplePairs)) ? Number(options.maxExamplePairs) * 2 : 16

  const out = []
  if (systemText) out.push({ role: 'system', content: systemText })
  if (includeExamples && compiled.exampleMessages.length) {
    out.push(...compiled.exampleMessages.slice(0, exampleCount).map(m => ({ role: m.role, content: m.content })))
  }

  const chatStartIdx = out.length
  const rawSeq = Array.isArray(historyMessages) ? historyMessages.slice(-maxHistory) : []
  const totalTurns = rawSeq.length + (options.currentUserMessage ? 1 : 0)

  rawSeq.forEach((msg, idx) => {
    if (!msg || typeof msg.content !== 'string') {
      if (msg) out.push(msg)
      return
    }
    const depthFromEnd = totalTurns - 1 - idx
    const placement = msg.role === 'assistant' ? ['output', 'prompt_output'] : (msg.role === 'user' ? 'input' : null)
    const content = placement && rules.length
      ? applyRegexPipeline(msg.content, rules, {
          placement,
          target: 'prompt',
          channel,
          userName,
          charName,
          depthFromEnd,
        }).text
      : msg.content
    out.push({ ...msg, content })
  })

  if (options.currentUserMessage) {
    const userContent = rules.length
      ? applyRegexPipeline(String(options.currentUserMessage), rules, {
          placement: 'input',
          target: 'prompt',
          channel,
          userName,
          charName,
          depthFromEnd: 0,
        }).text
      : String(options.currentUserMessage)
    out.push({ role: 'user', content: userContent })
  }

  const allInjections = [
    ...(Array.isArray(compiled?.depthInjections) ? compiled.depthInjections : []),
    ...(Array.isArray(options.extraDepthInjections) ? options.extraDepthInjections : []),
  ].filter(d => d && String(d.content || '').trim())

  if (!allInjections.length) return out

  const grouped = new Map()
  for (const inj of allInjections) {
    const role = mapRoleLabel(inj.role)
    // Tool-calling gateways fail or strip trailing `assistant` turns after final `user`.
    // Keep any depth=0 assistant anchor right before the newest user message (depth=1).
    let depth = Number.isFinite(Number(inj.depth)) ? Math.max(0, Math.floor(Number(inj.depth))) : 1
    if (role === 'assistant' && depth === 0 && out[out.length - 1]?.role === 'user') {
      depth = 1
    }
    const key = `${depth}|${role}`
    if (!grouped.has(key)) grouped.set(key, { depth, role, items: [] })
    grouped.get(key).items.push(inj)
  }

  const mergedGroups = Array.from(grouped.values()).sort((a, b) => b.depth - a.depth)
  const baseLen = out.length
  const ops = []
  for (const g of mergedGroups) {
    g.items.sort((a, b) => (b.order ?? 100) - (a.order ?? 100))
    const text = g.items.map(i => String(i.content).trim()).join('\n\n')
    if (g.depth === 0 && g.role === 'system' && options.mergeDepthZeroIntoUser && out[out.length - 1]?.role === 'user') {
      out[out.length - 1] = {
        ...out[out.length - 1],
        content: `${out[out.length - 1].content}\n\n${text}`,
      }
      continue
    }
    const insertIdx = Math.max(chatStartIdx, baseLen - g.depth)
    ops.push({ insertIdx, depth: g.depth, msg: { role: g.role, content: text } })
  }

  // Insert from highest index to lowest so earlier indices stay exact.
  ops.sort((a, b) => b.insertIdx - a.insertIdx || a.depth - b.depth)
  for (const op of ops) {
    out.splice(op.insertIdx, 0, op.msg)
  }

  return out
}
