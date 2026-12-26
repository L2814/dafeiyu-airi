/**
 * Phase P Batch 2 — ConversationState, AttentionGate, PromptBudgetManager,
 * and Unified Voice Expression Plan (P2-1, P2-2, P2-3).
 *
 * Pure deterministic code: zero extra LLM calls, zero side effects on live data or OutboundGateway.
 * Discovery of tools here NEVER grants execution permission (governance layer remains authoritative).
 */

// ---------------------------------------------------------------------------
// P2-1: ConversationState + Low-cost AttentionGate
// ---------------------------------------------------------------------------
export type AttentionAction = 'ignore' | 'wait' | 'simple_reply' | 'full_think'
export type RelationshipScope = 'owner_private' | 'owner_group' | 'familiar_group' | 'non_owner_private' | 'stranger' | 'bot'
export type SocialMood = 'casual' | 'joke' | 'discussion' | 'conflict' | 'serious_help' | 'quiet'

export interface ConversationState {
  convoKey: string
  relationship: RelationshipScope
  socialMood: SocialMood
  activeChatting: boolean
  awaitingReply: boolean
  directedAtBot: boolean
  isOwnerSpeaker: boolean
  isAiBot: boolean
  lastBotReplyAgoMs: number
  recentIncomingBurst: number
  ownerBusyOrSleeping: boolean
  text: string
  needsMemoryRecall?: boolean
  needsTools?: boolean
}

export interface AttentionDecision {
  action: AttentionAction
  reasonCode: string
  waitMs?: number
  allowActiveSlang: boolean
  allowSticker: boolean
}

const SERIOUS_OR_TECH_RE = /报错|崩溃|异常|回滚|部署|密钥|密码|权限|漏洞|哈希|sha256|vitest|代码|bug|故障|救命|急事|生病|难受|医院|吵架|分手/i
const RECALL_RE = /记得|以前|上次|那天|之前说过|老梗|黑历史|去年|上个月|那次/
const JOKE_RE = /哈哈|笑死|草|离谱|绷不住|典|逆天|awsl|yyds/i

export function inferSocialMood(text: string, ownerBusyOrSleeping = false): SocialMood {
  const t = String(text ?? '').trim()
  if (ownerBusyOrSleeping) return 'quiet'
  if (!t) return 'casual'
  if (SERIOUS_OR_TECH_RE.test(t)) return 'serious_help'
  if (JOKE_RE.test(t)) return 'joke'
  if (t.length >= 60 || /[？?].{0,20}(为什么|怎么|区别|原因)/.test(t)) return 'discussion'
  return 'casual'
}

export function evaluateAttentionGate(state: ConversationState): AttentionDecision {
  // Never burn cloud tokens reacting to other bots in loops.
  if (state.isAiBot) {
    return { action: 'ignore', reasonCode: 'BOT_SPEAKER', allowActiveSlang: false, allowSticker: false }
  }

  const mood = state.socialMood || inferSocialMood(state.text, state.ownerBusyOrSleeping)
  const serious = mood === 'serious_help' || mood === 'conflict'
  const needsRecall = Boolean(state.needsMemoryRecall || RECALL_RE.test(state.text))
  const needsDeep = Boolean(serious || state.needsTools || needsRecall || state.text.length >= 120)

  // Quiet / busy owner: only respond when directly addressed or urgent serious help.
  if (state.ownerBusyOrSleeping && !state.directedAtBot && !serious) {
    return { action: 'ignore', reasonCode: 'QUIET_OR_BUSY', allowActiveSlang: false, allowSticker: false }
  }

  // Rapid burst from same group without addressing bot: batch/wait briefly instead of firing per line.
  if (!state.directedAtBot && state.recentIncomingBurst >= 3 && state.relationship !== 'owner_private') {
    return { action: 'wait', reasonCode: 'BURST_DEBOUNCE', waitMs: 4000, allowActiveSlang: false, allowSticker: false }
  }

  // Undirected non-owner chatter when not actively chatting: prefer silence over wasteful brain calls.
  if (!state.directedAtBot && !state.awaitingReply && state.relationship !== 'owner_private') {
    if (!state.isOwnerSpeaker && state.lastBotReplyAgoMs > 90_000) {
      return { action: 'ignore', reasonCode: 'UNDIRECTED_COLD_CHAT', allowActiveSlang: false, allowSticker: false }
    }
    if (mood === 'conflict') {
      return { action: 'ignore', reasonCode: 'AVOID_CONFLICT_INTRUSION', allowActiveSlang: false, allowSticker: false }
    }
  }

  // Directly addressed or active conversation
  if (needsDeep) {
    return {
      action: 'full_think',
      reasonCode: serious ? 'SERIOUS_OR_TECH' : (needsRecall ? 'MEMORY_RECALL' : 'COMPLEX_OR_TOOL'),
      allowActiveSlang: !serious,
      allowSticker: !serious,
    }
  }

  return {
    action: 'simple_reply',
    reasonCode: state.directedAtBot ? 'DIRECT_CASUAL' : 'ACTIVE_CASUAL',
    allowActiveSlang: mood === 'casual' || mood === 'joke',
    allowSticker: mood === 'casual' || mood === 'joke',
  }
}

// ---------------------------------------------------------------------------
// P2-2: PromptBudgetManager + Task-scoped Tool Set Selector
// ---------------------------------------------------------------------------
export type PromptScene = 'casual' | 'continuous' | 'recall' | 'tool_task' | 'deep'
export type ToolScopeCategory = 'none' | 'memory' | 'reminder' | 'desktop_read' | 'engineering' | 'search'

export interface PromptBudgetPlan {
  scene: PromptScene
  maxInputTokens: number
  maxStyleSamples: number
  maxSlangChars: number
  maxHistoryTurns: number
  visibleToolCategories: ToolScopeCategory[]
  allowLegacyArchiveSearch: boolean
}

export function computePromptBudgetPlan(input: {
  action: AttentionAction
  text: string
  relationship: RelationshipScope
  isOwnerPrivate: boolean
  activeTurns?: number
}): PromptBudgetPlan {
  const t = String(input.text ?? '')
  const wantsReminder = /提醒|闹钟|定时|明天.*叫|几点/.test(t)
  const wantsSearch = /搜一下|查一下|新闻|最新|查天气|天气预报|天气怎么样|多少钱|价格|官网/.test(t)
  const wantsDesktop = /屏幕|桌面|窗口|正在看|帮我看看/.test(t)
  const wantsRecall = RECALL_RE.test(t)
  const wantsEng = /代码|报错|编译|部署|回滚|日志|哈希|测试|git|okm|cwagent/i.test(t)

  const cats = new Set<ToolScopeCategory>()
  if (wantsRecall) cats.add('memory')
  if (wantsReminder && input.isOwnerPrivate) cats.add('reminder')
  if (wantsSearch) cats.add('search')
  if (wantsDesktop && input.isOwnerPrivate) cats.add('desktop_read')
  if (wantsEng && input.isOwnerPrivate) cats.add('engineering')

  if (input.action === 'ignore' || input.action === 'wait') {
    return {
      scene: 'casual',
      maxInputTokens: 0,
      maxStyleSamples: 0,
      maxSlangChars: 0,
      maxHistoryTurns: 0,
      visibleToolCategories: [],
      allowLegacyArchiveSearch: false,
    }
  }

  if (wantsEng && input.isOwnerPrivate) {
    return {
      scene: 'deep',
      maxInputTokens: 12000,
      maxStyleSamples: 0,
      maxSlangChars: 0,
      maxHistoryTurns: 18,
      visibleToolCategories: [...cats],
      allowLegacyArchiveSearch: wantsRecall,
    }
  }

  if (cats.size > 0 && !wantsRecall) {
    return {
      scene: 'tool_task',
      maxInputTokens: 10000,
      maxStyleSamples: 1,
      maxSlangChars: 240,
      maxHistoryTurns: 16,
      visibleToolCategories: [...cats],
      allowLegacyArchiveSearch: false,
    }
  }

  if (wantsRecall) {
    return {
      scene: 'recall',
      maxInputTokens: 8000,
      maxStyleSamples: 2,
      maxSlangChars: 300,
      maxHistoryTurns: 16,
      visibleToolCategories: ['memory'],
      allowLegacyArchiveSearch: true,
    }
  }

  if ((input.activeTurns ?? 0) >= 6 || input.action === 'full_think') {
    return {
      scene: 'continuous',
      maxInputTokens: 6000,
      maxStyleSamples: 3,
      maxSlangChars: 420,
      maxHistoryTurns: 16,
      visibleToolCategories: [],
      allowLegacyArchiveSearch: false,
    }
  }

  return {
    scene: 'casual',
    maxInputTokens: 3000,
    maxStyleSamples: 2,
    maxSlangChars: 320,
    maxHistoryTurns: 10,
    visibleToolCategories: [],
    allowLegacyArchiveSearch: false,
  }
}

/** Map a tool name to a coarse category strictly for context-size scoping (NOT authorization!). */
export function categorizeQqToolForBudget(toolName: string): ToolScopeCategory | 'other' {
  const n = String(toolName ?? '').toLowerCase()
  if (n.includes('memory') || n.includes('recall') || n.includes('archive')) return 'memory'
  if (n.includes('remind') || n.includes('habit') || n.includes('schedule')) return 'reminder'
  if (n.includes('web_search') || n.includes('web_fetch') || n.includes('search')) return 'search'
  if (n.includes('screen') || n.includes('desktop') || n.includes('window')) return 'desktop_read'
  if (n.startsWith('okm_') || n.startsWith('cwagent_') || n.startsWith('farm_') || n.includes('tool_index')) return 'engineering'
  return 'other'
}

export function filterToolsForBudget<T extends { function?: { name?: string } }>(
  allowedTools: T[],
  plan: PromptBudgetPlan,
): T[] {
  if (!plan.visibleToolCategories.length) return []
  const want = new Set(plan.visibleToolCategories)
  return allowedTools.filter((t) => {
    const name = t?.function?.name ?? ''
    if (!name) return false
    const cat = categorizeQqToolForBudget(name)
    // Always keep qq_tool_index when a tool task needs discovery.
    if (name === 'qq_tool_index') return true
    return cat !== 'other' && want.has(cat)
  })
}

// ---------------------------------------------------------------------------
// P2-3: Unified Voice Expression Plan (eliminates QQ filler openers & engine switching)
// ---------------------------------------------------------------------------
export type VoiceChannel = 'desktop' | 'qq'
export type VoiceEngineId = 'gpt-sovits' | 'edge-tts' | 'none'

export interface VoiceExpressionPlan {
  channel: VoiceChannel
  sendVoice: boolean
  preferredEngine: VoiceEngineId
  allowFallbackToEdge: boolean
  allowOpenerFiller: boolean
  allowMidUtteranceSwitch: boolean
  segments: string[]
  reasonCode: string
}

export function splitSemanticVoiceSegments(text: string, maxChars = 48): string[] {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return []
  if (t.length <= maxChars) return [t]
  const rawParts = t.split(/(?<=[。！？!?；;])/).map(s => s.trim()).filter(Boolean)
  const out: string[] = []
  let cur = ''
  for (const p of rawParts) {
    if (!cur) {
      cur = p
    }
    else if (cur.length + p.length <= maxChars) {
      cur += p
    }
    else {
      out.push(cur)
      cur = p
    }
  }
  if (cur) out.push(cur)
  return out
}

export function buildUnifiedVoiceExpressionPlan(opts: {
  channel: VoiceChannel
  text: string
  explicitVoiceRequested: boolean
  gptSovitsReady: boolean
  isSeriousOrLongCode?: boolean
}): VoiceExpressionPlan {
  const text = String(opts.text ?? '').trim()
  if (!text) {
    return {
      channel: opts.channel,
      sendVoice: false,
      preferredEngine: 'none',
      allowFallbackToEdge: false,
      allowOpenerFiller: false,
      allowMidUtteranceSwitch: false,
      segments: [],
      reasonCode: 'EMPTY_TEXT',
    }
  }
  if (opts.isSeriousOrLongCode) {
    return {
      channel: opts.channel,
      sendVoice: false,
      preferredEngine: 'none',
      allowFallbackToEdge: false,
      allowOpenerFiller: false,
      allowMidUtteranceSwitch: false,
      segments: [text],
      reasonCode: 'TEXT_PREFERRED_FOR_TECHNICAL',
    }
  }

  // Desktop prioritizes voice consistency (NEVER silently fall back first sentence to Edge TTS!).
  if (opts.channel === 'desktop') {
    if (!opts.gptSovitsReady) {
      return {
        channel: 'desktop',
        sendVoice: false,
        preferredEngine: 'none',
        allowFallbackToEdge: false,
        allowOpenerFiller: false,
        allowMidUtteranceSwitch: false,
        segments: [text],
        reasonCode: 'DESKTOP_WAIT_GSV_NO_EDGE_FALLBACK',
      }
    }
    return {
      channel: 'desktop',
      sendVoice: true,
      preferredEngine: 'gpt-sovits',
      allowFallbackToEdge: false,
      allowOpenerFiller: false,
      allowMidUtteranceSwitch: false,
      segments: splitSemanticVoiceSegments(text, 44),
      reasonCode: 'DESKTOP_UNIFIED_GSV',
    }
  }

  // QQ never injects meaningless filler openers before the real reply.
  if (!opts.explicitVoiceRequested) {
    return {
      channel: 'qq',
      sendVoice: false,
      preferredEngine: 'none',
      allowFallbackToEdge: false,
      allowOpenerFiller: false,
      allowMidUtteranceSwitch: false,
      segments: [text],
      reasonCode: 'QQ_TEXT_DEFAULT',
    }
  }

  return {
    channel: 'qq',
    sendVoice: true,
    preferredEngine: opts.gptSovitsReady ? 'gpt-sovits' : 'edge-tts',
    allowFallbackToEdge: !opts.gptSovitsReady, // only select before synthesis starts; never switch mid-reply!
    allowOpenerFiller: false,
    allowMidUtteranceSwitch: false,
    segments: splitSemanticVoiceSegments(text, 48),
    reasonCode: opts.gptSovitsReady ? 'QQ_UNIFIED_GSV_NO_FILLER' : 'QQ_SINGLE_EDGE_NO_FILLER',
  }
}
