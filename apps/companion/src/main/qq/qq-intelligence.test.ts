import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ModelCooldownTracker } from './qq-protocol'
import {
  applyRegexPipelineLocal,
  assembleQqSystemPrompt,
  auditQqSemanticDraft,
  bubblePauseMs,
  buildQqModelAttempts,
  buildQqTimeSenseBlock,
  classifyModelAttemptFailure,
  classifyQqTurnDifficulty,
  compilePersonaPackLocal,
  formatGroupImpressionsBlock,
  formatSlangBlock,
  isAiBotUser,
  looksMachineToneQq,
  matchSlangEntries,
  parseQqOutboundBubbles,
  resolveAutoQuoteMessageId,
  rewriteMachineToneQq,
  sanitizeQqSpeechText,
  stripCatTailTick,
  verifyOutgoingGroupClaims,
} from './qq-intelligence'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('qq-intelligence dynamic routing, anti-parrot audit & local persona fallback', () => {
  it('uses direct temp=1.0 non-thinking on casual surface banter while promoting deep/owner/technical turns', () => {
    const casual = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: false,
      text: '在干嘛呀',
    })
    expect(casual.tier).toBe('surface')
    expect(casual.maxTokens).toBeGreaterThanOrEqual(300)
    expect(casual.enableThinking).toBe(false)
    expect(casual.reasoningEffort).toBe('none')
    expect(casual.temperature).toBe(1.0)

    const tech = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: false,
      text: 'poiyomi 和 liltoon 在 VRC 里原理区别大吗？',
    })
    expect(tech.tier).toBe('deep')
    expect(tech.maxTokens).toBeGreaterThanOrEqual(600)
    expect(tech.enableThinking).toBe(true)
    expect(tech.temperature).toBeLessThan(0.9)

    const depthAsk = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: true,
      text: '让她提供有深度的聊天',
    })
    expect(depthAsk.tier).toBe('deep')
  })

  it('orders non-free models directly to primary/backup creds without hitting dead free gateways', () => {
    const cd = new ModelCooldownTracker()
    const attempts = buildQqModelAttempts({
      preferredModels: ['deepseek-v4-pro', 'deepseek-v4.1-flash'],
      freeGatewayUrl: 'http://127.0.0.1:7864/v1',
      freeGatewayKey: 'free-key',
      primaryCreds: { baseUrl: 'http://127.0.0.1:7863/v1', apiKey: 'wb-key', model: 'deepseek-v4.1-flash' },
      backupCreds: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'ds-key', model: 'deepseek-chat' },
      cooldown: cd,
    })
    expect(attempts.some(a => a.lane === 'free-gateway')).toBe(false)
    expect(attempts[0]).toMatchObject({ baseUrl: 'http://127.0.0.1:7863/v1', model: 'deepseek-v4-pro', lane: 'brain' })
    expect(attempts[1]).toMatchObject({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', lane: 'backup-brain' })
    expect(attempts[2]).toMatchObject({ baseUrl: 'http://127.0.0.1:7863/v1', model: 'deepseek-v4.1-flash', lane: 'brain' })
    expect(attempts[3]).toMatchObject({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', lane: 'backup-brain' })
  })

  it('routes worker GPT models cleanly to workerCreds with backup fallback and classifies inquisitive slang deeply', () => {
    const cd = new ModelCooldownTracker()
    const attempts = buildQqModelAttempts({
      preferredModels: ['gpt-6.2-sol'],
      freeGatewayUrl: 'http://127.0.0.1:7864/v1',
      freeGatewayKey: 'free-key',
      primaryCreds: { baseUrl: 'http://127.0.0.1:7863/v1', apiKey: 'wb-key', model: 'deepseek-v4.1-flash' },
      workerCreds: { baseUrl: 'https://queqiaoapi.com/v1', apiKey: 'q-key', model: 'gpt-6.2-sol' },
      backupCreds: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'ds-key', model: 'deepseek-chat' },
      cooldown: cd,
    })
    expect(attempts[0]).toMatchObject({ baseUrl: 'https://queqiaoapi.com/v1', model: 'gpt-6.2-sol', lane: 'worker' })
    expect(attempts[1]).toMatchObject({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', lane: 'backup-brain' })

    const ask = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: false,
      text: '这个报错啥意思啊，怎么回事？',
    })
    expect(ask.tier).toBe('deep')

    const freeAliasAttempts = buildQqModelAttempts({
      preferredModels: ['hy4flash-free', 'hy4flash'],
      freeGatewayUrl: 'http://127.0.0.1:7864/v1',
      freeGatewayKey: 'free-key',
      primaryCreds: { baseUrl: 'http://127.0.0.1:7863/v1', apiKey: 'wb-key', model: 'hy4flash' },
      cooldown: cd,
    })
    expect(freeAliasAttempts[0]).toMatchObject({ baseUrl: 'http://127.0.0.1:7864/v1', model: 'hy4-flash-free', lane: 'free-gateway' })
    expect(freeAliasAttempts[1]).toMatchObject({ baseUrl: 'http://127.0.0.1:7863/v1', model: 'hy4flash', lane: 'brain' })

    const wbFreeAttempts = buildQqModelAttempts({
      preferredModels: ['hy4-flash-free', 'hy4flash'],
      freeGatewayUrl: 'http://127.0.0.1:7863/v1',
      freeGatewayKey: 'wb-key',
      primaryCreds: { baseUrl: 'http://127.0.0.1:7863/v1', apiKey: 'wb-key', model: 'hy4flash-free' },
      cooldown: cd,
    })
    expect(wbFreeAttempts[0]).toMatchObject({ baseUrl: 'http://127.0.0.1:7863/v1', model: 'hy4flash-free', lane: 'brain' })
    expect(wbFreeAttempts[1]).toMatchObject({ baseUrl: 'http://127.0.0.1:7863/v1', model: 'hy4flash', lane: 'brain' })
  })

  it('catches fuzzy bigram self-repeats, burned hollow cop-outs, incoming parroting, and catgirl tics', () => {
    // 1) Fuzzy self-repeat like today's "硬挤出来的" across turns
    const rep = auditQqSemanticDraft({
      candidate: '啊？我刚才那串就是硬挤出来的，超过三百字就现原形了呗，短剧就算了哈哈',
      recentSelf: ['那我刚才那串就是硬挤出来的，超过三百字就现原形了呗'],
    })
    expect(rep.ok).toBe(false)
    expect(['repeat-self', 'hollow-copout']).toContain(rep.kind)

    // 2) Hollow cop-out ("我深度在哪 我也不知道啊")
    const hollow = auditQqSemanticDraft({
      candidate: '那我深度在哪 我也不知道啊 我先去翻翻书算不算有深度',
      recentSelf: [],
    })
    expect(hollow.ok).toBe(false)
    expect(hollow.kind).toBe('hollow-copout')

    // 3) Catgirl tic parroting ("我就有脸出镜了喵") while preserving actual cat discussion
    const catFix = auditQqSemanticDraft({
      candidate: '那等你哪天本地跑起数字人，我就有脸出镜了喵',
      recentSelf: [],
    })
    expect(catFix.ok).toBe(false)
    expect(catFix.kind).toBe('cat-tail')
    expect(catFix.fixedText).toBe('那等你哪天本地跑起数字人，我就有脸出镜了')
    expect(stripCatTailTick('我家猫刚才叫了一声喵')).toBe('我家猫刚才叫了一声喵')

    // 4) Incoming echo parrot
    const parrot = auditQqSemanticDraft({
      candidate: '确实本地部署实时数字人才能做到出镜',
      incoming: '[12:01] 我是狗妈老公(uid:1)·主人：\n　　本地部署实时的数字人才能做到出镜',
      recentSelf: [],
    })
    expect(parrot.ok).toBe(false)
    expect(parrot.kind).toBe('parrot')

    // 5) Casual symmetric AI explainer & em-dash clichés caught cleanly while deep technical prose passes
    const sym = auditQqSemanticDraft({
      candidate: '几个亿的token听着多，实际按它那套调用扣下来也就那么回事，别真信换算表。',
      recentSelf: [],
      tier: 'surface',
    })
    expect(sym.ok).toBe(false)
    expect(sym.kind).toBe('ai-cliche')

    const dashFix = auditQqSemanticDraft({
      candidate: '这玩意看著挺虚——别真信它',
      recentSelf: [],
      tier: 'surface',
    })
    expect(dashFix.ok).toBe(false)
    expect(dashFix.kind).toBe('ai-cliche')
    expect(dashFix.fixedText).toBe('这玩意看著挺虚，别真信它')

    const deepPass = auditQqSemanticDraft({
      candidate: 'Poiyomi 不是捏模工具，而是通过 Surface Shader 把轮廓光与 Matcap 叠在一起。',
      recentSelf: [],
      tier: 'deep',
    })
    expect(deepPass.ok).toBe(true)

    // 6) Genuine insightful reply passes cleanly
    const good = auditQqSemanticDraft({
      candidate: 'Poiyomi 是 VRC 里改材质光影的 Shader，不是捏模工具，做发光描边跟 Matcap 挺顺手的。',
      incoming: '[12:00] 群友A(uid:2)·群友：\n　　poiyomi 是干嘛的？',
      recentSelf: ['刚才在看直播间弹幕呢'],
    })
    expect(good.ok).toBe(true)
  })

  it('compiles local headless-data WorldBook & output Regex seamlessly with distinct peer userName', () => {
    const dir = makeTempDir('airi-qq-local-pack-')
    const prevAutodetect = process.env.AIRI_NO_DESKTOP_AUTODETECT
    process.env.AIRI_NO_DESKTOP_AUTODETECT = '1'
    try {
      const compiled = compilePersonaPackLocal(dir, {
        userInput: '给我们展开说说它底层原理，我想有深度的聊聊',
        userName: '辉夜',
      })
      expect(compiled).not.toBeNull()
      expect(compiled!.userName).toBe('辉夜')
      const matched = (compiled!.trace?.matchedWorldIds as string[]) || []
      expect(matched).toContain('wb-deep-mode')
      expect(matched).toContain('wb-honesty-unknown')
      expect(matched).toContain('wb-qq-peer-boundary')

      const cleaned = applyRegexPipelineLocal(dir, '好的！我这就告诉你了喵，随时告诉我哦', '辉夜')
      expect(cleaned).not.toContain('好的！')
      expect(cleaned).not.toContain('了喵')
      expect(cleaned).not.toContain('随时告诉我')
    }
    finally {
      process.env.AIRI_NO_DESKTOP_AUTODETECT = prevAutodetect
    }
  })

  it('allows cute emojis, tildes, and kaomojis while catching AI spam and cleaning TTS text', () => {
    const dir = makeTempDir('airi-qq-cute-pack-')
    const prevAutodetect = process.env.AIRI_NO_DESKTOP_AUTODETECT
    process.env.AIRI_NO_DESKTOP_AUTODETECT = '1'
    try {
      // Cute 1-3 emojis, tildes, and kaomoji pass machine-tone audit cleanly
      expect(looksMachineToneQq('呜呀！被主人拍拍啦~ 那我要再贴近一点 (*/ω＼*)💕🐳')).toBe('')
      expect(looksMachineToneQq('嘿嘿嘿好耶~ ヽ(✿ﾟ▽ﾟ)ノ✨')).toBe('')

      // Excessive emojis / AI bullet icons get cleaned down to 2 cute emojis without mangling kaomoji
      expect(looksMachineToneQq('太棒啦🎉🥳🎊🎁🎈')).toBe('emoji刷屏')
      expect(rewriteMachineToneQq('太棒啦🎉🥳🎊🎁🎈', 'emoji刷屏', 'surface')).toBe('太棒啦🎉🥳')
      expect(rewriteMachineToneQq('此外，**(*/ω＼*)** 我超开心！🎉🎊🥳🎈', '书面连接词', 'surface')).toBe('(*/ω＼*) 我超开心！🎉🎊')
      expect(looksMachineToneQq('✅ 第一步\n📌 第二步')).toBe('emoji刷屏')
      expect(rewriteMachineToneQq('第一，先看日志；第二，再改配置。', '排比/罗列', 'surface')).toBe('')

      // Output regex preserves kaomoji + gentle "好的呀~" while still stripping "*摇尾巴*"
      const keptCute = applyRegexPipelineLocal(dir, '好的呀~ (*/ω＼*) 马上来啦🐳', '主人')
      expect(keptCute).toBe('好的呀~ (*/ω＼*) 马上来啦🐳')
      const strippedStage = applyRegexPipelineLocal(dir, '哼哼 *摇尾巴* (｡･ω･｡)', '主人')
      expect(strippedStage).not.toContain('*摇尾巴*')
      expect(strippedStage).toContain('(｡･ω･｡)')

      // TTS strips kaomoji/emoji/tilde and collapses intra-CJK stumble spaces while returning '' for pure-emoji bubbles
      expect(sanitizeQqSpeechText(dir, '[开心] 呜哇~ 真的嘛！(*/ω＼*) 🐳')).toBe('[开心] 呜哇真的嘛！')
      expect(sanitizeQqSpeechText(dir, '好耶太棒啦 [doge] [比心]')).toBe('好耶太棒啦')
      expect(sanitizeQqSpeechText(dir, '🐳✨ (｡･ω･｡)~')).toBe('')

      // New WorldBook reactions trigger without hitting token budget
      const cuteCompiled = compilePersonaPackLocal(dir, {
        userInput: '[10:30] 主人(uid:1)·主人：摸摸头~ 给你买了奶茶，看看我新做的模型好看吗',
        userName: '主人',
      })
      const matchedCute = (cuteCompiled!.trace?.matchedWorldIds as string[]) || []
      const dropped = (cuteCompiled!.trace?.droppedWorld as Array<{ id: string }>) || []
      expect(matchedCute).toContain('wb-clingy-owner')
      expect(matchedCute).toContain('wb-praise-happy')
      expect(matchedCute).toContain('wb-milk-tea-gift')
      expect(matchedCute).toContain('wb-compliment-others')
      expect(dropped).toEqual([])
    }
    finally {
      process.env.AIRI_NO_DESKTOP_AUTODETECT = prevAutodetect
    }
  })

  it('keeps private capability answers intact while still blocking fabricated group claims per sentence', () => {
    const baseInput = {
      convoType: 'private' as const,
      convoId: 100000001,
      knownGroupIds: new Set([200000004]),
      groupNames: new Map([[200000004, '小鲸鱼测试群']]),
      whitelistGroups: [200000004],
      hasSpokenInGroup: () => false,
    }

    const capDraft = '暗号是「蓝鲸咖啡」呀，主人考不倒我的~ 🐳\n\n我现在能看见 QQ 收发消息、查聊天记录和长期记忆、联网搜索、设提醒，也能查农场执行器和智能家居那些工具。'
    expect(verifyOutgoingGroupClaims({ ...baseInput, text: capDraft })).toEqual({
      text: capDraft,
      blocked: false,
      violations: [],
    })

    const honestDenial = '我没有加群的能力，也看不到没被拉进去的群。'
    expect(verifyOutgoingGroupClaims({ ...baseInput, text: honestDenial }).blocked).toBe(false)

    const mixedDraft = '暗号是「蓝鲸咖啡」。我早就加进群 999999 了。'
    const mixedOut = verifyOutgoingGroupClaims({ ...baseInput, text: mixedDraft })
    expect(mixedOut.blocked).toBe(true)
    expect(mixedOut.text).toContain('暗号是「蓝鲸咖啡」。')
    expect(mixedOut.text).toContain('（更正）我没有加群的能力，也没在群 999999里。')

    const unscopedMixed = '暗号是「蓝鲸咖啡」。我已经加进去了，我在里面发过言。'
    const unscopedOut = verifyOutgoingGroupClaims({ ...baseInput, text: unscopedMixed })
    expect(unscopedOut.blocked).toBe(true)
    expect(unscopedOut.text).toContain('暗号是「蓝鲸咖啡」。')
    expect(unscopedOut.text).toContain('（更正）我没有加群的能力')

    const groupSelfTest = verifyOutgoingGroupClaims({
      ...baseInput,
      convoType: 'group',
      convoId: 200000001,
      text: '我已经在这个群里发过言了',
    })
    expect(groupSelfTest.blocked).toBe(true)
    expect(groupSelfTest.violations[0]).toMatchObject({ kind: 'spoke', gid: 200000001 })
  })

  it('parses multi-bubble payloads, computes length-paced delay, and avoids redundant auto-quotes', () => {
    expect(parseQqOutboundBubbles(undefined, ['呜哇！', '等等我看看', ''])).toEqual(['呜哇！', '等等我看看'])
    expect(parseQqOutboundBubbles('["第一句", "第二句"]')).toEqual(['第一句', '第二句'])
    expect(parseQqOutboundBubbles('半句<<<SPLIT>>>下一句')).toEqual(['半句', '下一句'])
    expect(parseQqOutboundBubbles('普通单句')).toEqual(['普通单句'])

    expect(bubblePauseMs('嗯')).toBe(450)
    expect(bubblePauseMs('嗯'.repeat(30))).toBe(1100)
    expect(bubblePauseMs('嗯'.repeat(100))).toBe(1800)

    // Private immediate reply skips auto-quote; delayed reply >=10m quotes
    expect(resolveAutoQuoteMessageId({ convoType: 'private', directedMessageIds: [1001], totalBatchLines: 1, ageMinutes: 0 })).toBeUndefined()
    expect(resolveAutoQuoteMessageId({ convoType: 'private', directedMessageIds: [1001], totalBatchLines: 1, ageMinutes: 15 })).toBe(1001)
    // Group multi-person batch quotes unambiguous single directed line; single fresh line stays clean
    expect(resolveAutoQuoteMessageId({ convoType: 'group', directedMessageIds: [2002], totalBatchLines: 1, ageMinutes: 0 })).toBeUndefined()
    expect(resolveAutoQuoteMessageId({ convoType: 'group', directedMessageIds: [2002], totalBatchLines: 3, ageMinutes: 0 })).toBe(2002)
    expect(resolveAutoQuoteMessageId({ convoType: 'group', directedMessageIds: [2002, 2003], totalBatchLines: 3, ageMinutes: 0 })).toBeUndefined()
  })

  it('builds time-sense awareness and keeps KV-cache static prefix byte-identical across turns', () => {
    const now = 1_760_000_000_000
    const fresh = buildQqTimeSenseBlock(now - 30_000, now)
    expect(fresh.agoMinutes).toBe(1)
    expect(fresh.text).toContain('1 分钟内')

    const mid = buildQqTimeSenseBlock(now - 25 * 60_000, now)
    expect(mid.agoMinutes).toBe(25)
    expect(mid.text).toContain('25 分钟前')
    expect(mid.text).toContain('刚看到')

    const stale = buildQqTimeSenseBlock(now - 180 * 60_000, now)
    expect(stale.agoMinutes).toBe(180)
    expect(stale.text).toContain('3 小时')
    expect(stale.text).toContain('旧消息')

    const staticSections = ['IDENTITY', 'PERSONA', 'RULES', 'HONESTY']
    const sys1 = assembleQqSystemPrompt({ staticSections, dynamicSections: ['MEM_A', 'NOW_1'] })
    const sys2 = assembleQqSystemPrompt({ staticSections, dynamicSections: ['MEM_B', 'NOW_2'] })
    const sharedPrefix = staticSections.join('\n\n')
    expect(sys1.startsWith(sharedPrefix)).toBe(true)
    expect(sys2.startsWith(sharedPrefix)).toBe(true)
    expect(sys1.slice(0, sharedPrefix.length)).toBe(sys2.slice(0, sharedPrefix.length))
  })

  it('matches group slang & impressions, detects AI blacklist bots, and classifies sensitive/context-length fallback', () => {
    const slangDict = {
      绝绝子: '非常厉害或好笑的反讽/夸赞',
      典: '指某套路又一次典型重演',
      未提及词: '不应出现',
    }
    const matched = matchSlangEntries(slangDict, '这波操作真是绝绝子，太典了吧')
    expect(matched.map(m => m.term)).toEqual(['绝绝子', '典'])
    expect(formatSlangBlock(matched)).toContain('绝绝子：非常厉害')

    const imps = {
      '10001': { nick: '阿伟', impression: '喜欢半夜发癫写Rust', tags: ['熬夜', '梗王'] },
      '10002': '爱发猫猫图的好心群友',
    }
    const impBlock = formatGroupImpressionsBlock(imps, [{ userId: 10001, nick: '阿伟' }, { userId: 99999, nick: '路人' }])
    expect(impBlock).toContain('阿伟(uid:10001)：喜欢半夜发癫写Rust；标签：熬夜、梗王')
    expect(impBlock).not.toContain('10002')

    expect(isAiBotUser(3889001, [3889001, 3889002])).toBe(true)
    expect(isAiBotUser(1376012433, ['1376012433', 2569272808])).toBe(true)
    expect(isAiBotUser(100000001, [3889001])).toBe(false)

    // Sensitive & prompt-length trigger immediate fallback without 10m global cooldown
    expect(classifyModelAttemptFailure({ finishReason: 'sensitive' })).toEqual({ kind: 'sensitive', retryNextAttempt: true, cooldownMs: 0 })
    expect(classifyModelAttemptFailure({ finishReason: 'content_filter' })).toEqual({ kind: 'sensitive', retryNextAttempt: true, cooldownMs: 0 })
    expect(classifyModelAttemptFailure({ status: 400, errBody: '{"error":{"code":1261,"message":"Prompt exceeds max length"}}' })).toEqual({ kind: 'context_length', retryNextAttempt: true, cooldownMs: 0 })
    expect(classifyModelAttemptFailure({ status: 429, errBody: 'rate limit exceeded' })).toEqual({ kind: 'rate_limit', retryNextAttempt: true, cooldownMs: 600_000 })
  })

  it('activates longform budget and skips casual em-dash rewriting for requested multi-thousand-word summaries', () => {
    const plotAsk = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: true,
      text: '所以天降之物的剧情是什么，怎么个事呀',
      baseMaxTokens: 1024,
    })
    expect(plotAsk.tier).toBe('deep')
    expect(plotAsk.longform).toBe(false)

    const longSummary = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: true,
      text: '细说 给我来个不超过2万字的详细剧情总结',
      baseMaxTokens: 1024,
    })
    expect(longSummary.tier).toBe('deep')
    expect(longSummary.longform).toBe(true)
    expect(longSummary.maxTokens).toBeGreaterThanOrEqual(4096)
    expect(longSummary.enableThinking).toBe(true)

    const roundAfterSearch = classifyQqTurnDifficulty({
      isOwnerPrivate: false,
      isOwnerSpeaker: true,
      text: '细说 给我来个不超过2万字的详细剧情总结',
      toolRound: 1,
      baseMaxTokens: 1024,
    })
    expect(roundAfterSearch.longform).toBe(true)
    expect(roundAfterSearch.maxTokens).toBeGreaterThanOrEqual(4096)

    const longAudit = auditQqSemanticDraft({
      candidate: '第一部分：伊卡洛斯的降临——这一切改变了他原本平静的生活。其实问题不在日常，而在空美町背后的西纳普斯阴谋。',
      incoming: '细说 给我来个不超过2万字的详细剧情总结',
      recentSelf: [],
      tier: 'deep',
      longform: true,
    })
    expect(longAudit.ok).toBe(true)
  })
})
