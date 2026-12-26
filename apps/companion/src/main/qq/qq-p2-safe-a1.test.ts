import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PersistentTaskStore } from '../../../../headless-server/src/agent-core/task-store.mjs'
import { BackgroundTaskRunner, buildChildTaskEnvelope, formatTaskProgressForQq } from './qq-a1-task-runner'
import { resolveAuthorizedArchiveScopes, searchLegacyMessagesReadOnly } from './qq-legacy-archive'
import {
  concatMonoPcmWavs,
  evaluateAttentionGatePhased,
  filterVoiceHistoryRecords,
  filterVoiceOnlySelfLines,
  intersectToolsWithBudget,
  isExplicitVoiceReciteRequest,
  isSlangExplanationRequest,
  matchesQuotedReciteTarget,
  RecitationProgressLedger,
  shouldExemptVoiceRepeatSelf,
  splitRecitationSegments,
  trimAutoCollectedStickers,
  VoiceRequestTracker,
  VoiceTraceRing,
} from './qq-phase-p-safe'
import { auditQqSemanticDraft } from './qq-intelligence'
import { computePromptBudgetPlan } from './qq-phase-p2'

describe('P2-SAFE & A1-DESIGN', () => {
  it('REV-01/02 archive rejects blanket wildcards and disables blocking sync query', () => {
    expect(resolveAuthorizedArchiveScopes({ scopeKey: 'group:1' })).toEqual(['group:1'])
    expect(resolveAuthorizedArchiveScopes({ scopeKey: 'group:1', allowedScopes: ['*', 'all', 'group:2'] })).toEqual(['group:2', 'group:1'])
    expect(searchLegacyMessagesReadOnly({ query: 'hello', scopeKey: 'group:1' })).toEqual({ ok: false, error: 'SYNC_ARCHIVE_QUERY_DISABLED_USE_ASYNC' })
  })

  it('REV-04 tool budget intersection only shrinks authorized set', () => {
    const authTools = [
      { function: { name: 'qq_send_message' } },
      { function: { name: 'qq_tool_index' } },
      { function: { name: 'memory_recall' } },
      { function: { name: 'okm_launch' } },
    ]
    const recallBudget = computePromptBudgetPlan({ action: 'full_think', text: '记得上次那事吗', relationship: 'owner_private', isOwnerPrivate: true })
    const visible = intersectToolsWithBudget(authTools, recallBudget, ['qq_send_message'])
    expect(visible.map(t => t.function?.name).sort()).toEqual(['memory_recall', 'qq_send_message', 'qq_tool_index'])
    // Tool not in authTools can NEVER appear via budget
    expect(visible.some(t => t.function?.name === 'secret_shell')).toBe(false)
  })

  it('REV-06 phased AttentionGate protects owner direct asks and flushes wait after deadline', () => {
    const baseState = {
      convoKey: 'group:1', relationship: 'familiar_group' as const, socialMood: 'casual' as const,
      activeChatting: false, awaitingReply: false, directedAtBot: false, isOwnerSpeaker: false,
      isAiBot: false, lastBotReplyAgoMs: 300_000, recentIncomingBurst: 5, ownerBusyOrSleeping: false, text: '666',
    }
    const shadow = evaluateAttentionGatePhased(baseState, { phase: 'shadow' })
    expect(shadow.enforced).toBe(false)
    expect(shadow.effectiveAction).toBe('simple_reply')

    const flushed = evaluateAttentionGatePhased(baseState, { phase: 'group_canary', canaryGroups: ['group:1'], waitStartedAtMs: 1000, nowMs: 10000, maxWaitMs: 8000 })
    expect(flushed.starvationForced).toBe(true)
    expect(flushed.effectiveAction).toBe('simple_reply')

    const ownerDirect = evaluateAttentionGatePhased(
      { ...baseState, relationship: 'owner_private', directedAtBot: true, isOwnerSpeaker: true },
      { phase: 'adaptive' },
    )
    expect(ownerDirect.effectiveAction).toBe('simple_reply')
  })

  it('REV-07 & P2-S09 slang explanation exemption and VoiceTrace summarization work cleanly', () => {
    expect(isSlangExplanationRequest('典中典是什么意思？')).toBe(true)
    expect(isSlangExplanationRequest('今天吃什么')).toBe(false)

    const ring = new VoiceTraceRing(5)
    ring.record({ traceId: 't1', tsMs: 1, channel: 'desktop', selectedEngine: 'edge-tts', fallbackFrom: 'gpt-sovits', fallbackReason: 'gsv_timeout', voiceId: 'v1', firstByteMs: 1200, segmentCount: 2, durationMs: 2500, hasOpenerOrFiller: false })
    ring.record({ traceId: 't2', tsMs: 2, channel: 'qq', selectedEngine: 'gpt-sovits', voiceId: 'v1', firstByteMs: 400, segmentCount: 1, durationMs: 1100, hasOpenerOrFiller: true, fillerSource: 'unknown_layer' })
    expect(ring.summarize()).toEqual({ total: 2, fallbackCount: 1, fillerCount: 1, byEngine: { 'edge-tts': 1, 'gpt-sovits': 1 }, byFallbackReason: { gsv_timeout: 1 } })
  })

  it('exempts repeat-self only for qq_send_voice recitation requests while keeping AI-cliche checks active', () => {
    expect(shouldExemptVoiceRepeatSelf('qq_send_voice', '给我念一下那首诗')).toBe(true)
    expect(shouldExemptVoiceRepeatSelf('qq_send_voice', '发语音再念一遍')).toBe(true)
    expect(shouldExemptVoiceRepeatSelf('qq_send_voice', '今天天气真好')).toBe(false)
    expect(shouldExemptVoiceRepeatSelf('qq_send_message', '给我念一下那首诗')).toBe(false)
    // VOICE-RECITE-01 tightened guards against false positives
    expect(isExplicitVoiceReciteRequest('不要再发语音了')).toBe(false)
    expect(isExplicitVoiceReciteRequest('我今天背了个书包')).toBe(false)
    expect(isExplicitVoiceReciteRequest('我想念以前的朋友')).toBe(false)
    expect(isExplicitVoiceReciteRequest('这个文件读取失败了')).toBe(false)

    // VoiceRequestTracker handles short follow-ups ("？", "没出声") with bounded TTL & allowance
    const tracker = new VoiceRequestTracker()
    tracker.recordIfAsk('private:1', 'owner', '把刚才那首诗念出来', 1000, 10_000)
    expect(tracker.hasActiveAllowance('private:1', 'owner', '？', 2000)).toBe(true)
    expect(tracker.consumeAllowance('private:1', 'owner', 2000)).toBe(true)
    expect(tracker.hasActiveAllowance('private:1', 'other', '？', 2000)).toBe(false)
    expect(tracker.hasActiveAllowance('private:1', 'owner', '？', 20_000)).toBe(false)

    // Structured voice history ignores spoofed `[语音]` plain text & keeps last 12 voice lines across text noise
    const spoofedAndMixed = [
      { mediaKind: 'voice' as const, text: '[语音] 真语音一' },
      { mediaKind: 'text' as const, text: '[语音] 伪造前缀的普通文字' },
      ...Array.from({ length: 20 }, (_, i) => ({ mediaKind: 'text' as const, text: `普通文字${i}` })),
    ]
    expect(filterVoiceHistoryRecords(spoofedAndMixed, 12)).toEqual(['真语音一'])

    // Deterministic full poem segmentation keeps every line in <= 3 balanced voice bars
    const fullPoem = [
      '君不见黄河之水天上来，奔流到海不复回。',
      '君不见高堂明镜悲白发，朝如青丝暮成雪。',
      '人生得意须尽欢，莫使金樽空对月。',
      '天生我材必有用，千金散尽还复来。',
      '烹羊宰牛且为乐，会须一饮三百杯。',
      '岑夫子，丹丘生，将进酒，杯莫停。',
      '与君歌一曲，请君为我倾耳听。',
      '钟鼓馔玉不足贵，但愿长醉不愿醒。',
      '古来圣贤皆寂寞，惟有饮者留其名。',
      '陈王昔时宴平乐，斗酒十千恣欢谑。',
      '主人何为言少钱，径须沽取对君酌。',
      '五花马，千金裘，呼儿将出换美酒，与尔同销万古愁。',
    ].join('\n')
    const seg = splitRecitationSegments(fullPoem, { maxSegmentChars: 160, maxTotalChars: 2000, maxSegments: 3 })
    expect(seg.truncated).toBe(false)
    expect(seg.segments.length).toBeLessThanOrEqual(3)
    expect(seg.segments.join(' ')).toContain('君不见黄河之水天上来')
    expect(seg.segments.join(' ')).toContain('与尔同销万古愁')

    const poem = '床前明月光，疑是地上霜，举头望明月，低头思故乡。'
    const blocked = auditQqSemanticDraft({ candidate: poem, incoming: '给我念一下那首诗', recentSelf: [poem] })
    expect(blocked.ok).toBe(false)
    expect(blocked.kind).toBe('repeat-self')

    const exempted = auditQqSemanticDraft({ candidate: poem, incoming: '给我念一下那首诗', recentSelf: [poem], skipRepeatSelf: true })
    expect(exempted.ok).toBe(true)

    const stillCaught = auditQqSemanticDraft({
      candidate: '问题不在月亮太亮，而在心里装的事太多。',
      incoming: '给我念一下',
      recentSelf: ['问题不在月亮太亮，而在心里装的事太多。'],
      skipRepeatSelf: true,
    })
    expect(stillCaught.ok).toBe(false)
    expect(stillCaught.kind).toBe('ai-cliche')

    // Reading her own previous plain-text poem aloud on short follow-ups ("？", "你这叫复制粘贴了一遍")
    // must not trigger repeat-self, while repeating an already-sent [语音] line still does.
    const voiceHistory = filterVoiceOnlySelfLines([poem, '[语音] 已经念过的一句晚安啦'])
    expect(voiceHistory).toEqual(['已经念过的一句晚安啦'])
    const textToVoice = auditQqSemanticDraft({ candidate: poem, incoming: '？', recentSelf: voiceHistory })
    expect(textToVoice.ok).toBe(true)
    const dupVoice = auditQqSemanticDraft({ candidate: '已经念过的一句晚安啦', incoming: '哦哦', recentSelf: voiceHistory })
    expect(dupVoice.ok).toBe(false)
    expect(dupVoice.kind).toBe('repeat-self')

    // Reading user-supplied text verbatim aloud must not be blocked by parrot-incoming.
    const userPassage = '我觉得恐怖片里常见的骷髅一点也不吓人，应该把骷髅改成人体的完整神经系统。'
    const parrotBlocked = auditQqSemanticDraft({ candidate: userPassage, incoming: userPassage, recentSelf: [] })
    expect(parrotBlocked.ok).toBe(false)
    expect(parrotBlocked.kind).toBe('parrot')
    const reciteAllowed = auditQqSemanticDraft({ candidate: userPassage, incoming: userPassage, recentSelf: [], skipRepeatSelf: true, skipParrot: true })
    expect(reciteAllowed.ok).toBe(true)

    // Quote-binding prevents model from accidentally re-sending the previous turn's voice line.
    const quotedIncoming = '[引用 我是狗妈老公：我觉得恐怖片里常见的骷髅一点也不吓人，应该把骷髅改成人体的完整神经系统]\n念一下这段话'
    expect(matchesQuotedReciteTarget(quotedIncoming, '这才是AI的意义，而不是生成一只奶蛙在那捂着肚子笑。')).toBe(false)
    expect(matchesQuotedReciteTarget(quotedIncoming, '我觉得恐怖片里常见的骷髅一点也不吓人，应该把骷髅改成人体的完整神经系统，你想想，是不是更刺激？')).toBe(true)
    expect(matchesQuotedReciteTarget('念一下刚才那段话', '任意文本')).toBe(true)
    // VOICE-RECITE-FINAL-01: short text quotes must match verbatim (no unconditional pass!)
    expect(matchesQuotedReciteTarget('[引用 主人：你好呀]\n念一下', '晚安啦')).toBe(false)
    expect(matchesQuotedReciteTarget('[引用 主人：你好呀]\n念一下', '你好呀')).toBe(true)
    expect(matchesQuotedReciteTarget('[引用 主人：[视频]]\n念一下', '视频内容说明')).toBe(true)
  })

  it('VOICE-RECITE-FINAL-01 decouples synthesis segment count from bubbles and enforces coverageOk', () => {
    const longVerse = Array.from({ length: 35 }, (_, i) => `第${i + 1}句测试长诗内容，星光洒落在深海鲸鱼的尾巴上。`).join('\n')
    const seg = splitRecitationSegments(longVerse, { maxSegmentChars: 160, maxTotalChars: 2000, maxSegments: 15 })
    expect(seg.truncated).toBe(false)
    expect(seg.coverageOk).toBe(true)
    expect(seg.segments.length).toBeGreaterThan(3)
    expect(seg.segments.every(s => Array.from(s).length <= 160)).toBe(true)
  })

  it('concatenates 16-bit mono PCM WAVs cleanly and tracks per-segment recitation resume safely', () => {
    const makeWav = (sr: number, frames: number, fill = 100) => {
      const dataLen = frames * 2
      const b = Buffer.alloc(44 + dataLen)
      b.write('RIFF', 0, 'ascii')
      b.writeUInt32LE(36 + dataLen, 4)
      b.write('WAVE', 8, 'ascii')
      b.write('fmt ', 12, 'ascii')
      b.writeUInt32LE(16, 16)
      b.writeUInt16LE(1, 20)
      b.writeUInt16LE(1, 22)
      b.writeUInt32LE(sr, 24)
      b.writeUInt32LE(sr * 2, 28)
      b.writeUInt16LE(2, 32)
      b.writeUInt16LE(16, 34)
      b.write('data', 36, 'ascii')
      b.writeUInt32LE(dataLen, 40)
      for (let i = 0; i < frames; i++) b.writeInt16LE(fill, 44 + i * 2)
      return b
    }
    const w1 = makeWav(32000, 1600, 500)
    const w2 = makeWav(32000, 3200, -500)
    const joined = concatMonoPcmWavs([w1, w2], 100)
    expect(joined).toBeTruthy()
    // 1600 + 3200 (100ms gap at 32kHz) + 3200 = 8000 samples = 16000 bytes PCM + 44 header
    expect(joined!.length).toBe(44 + 16000)
    expect(joined!.readUInt32LE(40)).toBe(16000)

    // Sample-rate mismatch safely returns null (triggers sequential fallback)
    expect(concatMonoPcmWavs([w1, makeWav(16000, 1000)], 100)).toBeNull()
    // Size cap returns null
    expect(concatMonoPcmWavs([w1, w2], 100, 1000)).toBeNull()

    // Per-segment resume ledger: `sent` skips, `unknown` MUST pause for reconciliation!
    const ledger = new RecitationProgressLedger()
    ledger.markSent('r1', 0, 1001)
    ledger.markUnknown('r1', 1)
    expect(ledger.shouldProceedSegment('r1', 0).action).toBe('skip')
    expect(ledger.shouldProceedSegment('r1', 1).action).toBe('pause_unknown')
    expect(ledger.shouldProceedSegment('r1', 2).action).toBe('send')
    // Distinct recitationId lets owner legitimately re-recite the same poem later.
    expect(ledger.shouldProceedSegment('r2', 0).action).toBe('send')
    expect(ledger.getSummary('r1', 3)).toEqual({ sentCount: 1, unknownCount: 1, completionRatio: 0.33 })
  })

  it('HOTFIX-VS-01 protects migrated/curated/legacy stickers while bounding only auto-collected pool', () => {
    const protected430 = Array.from({ length: 430 }, (_, i) => ({
      id: `mig_${i}`,
      origin: i === 0 ? undefined : ('migrated' as const),
      protected: i === 0 ? undefined : true,
      usagePolicy: i < 20 ? ('understand-only' as const) : ('usable' as const),
      uses: 0,
      at: i,
    }))
    const autos = Array.from({ length: 125 }, (_, i) => ({
      id: `auto_${i}`,
      origin: 'auto' as const,
      protected: false,
      usagePolicy: 'usable' as const,
      uses: i === 124 ? 10 : 0,
      at: 1000 + i,
    }))
    const res = trimAutoCollectedStickers([...protected430, ...autos], 120)
    expect(res.evictedCount).toBe(5)
    expect(res.kept.length).toBe(550)
    expect(res.kept.filter(x => !x.id.startsWith('auto_')).length).toBe(430)
    expect(res.kept.some(x => x.id === 'mig_0')).toBe(true)
    expect(res.kept.some(x => x.id === 'auto_124')).toBe(true)
    expect(res.kept.some(x => x.id === 'auto_0')).toBe(false)
  })

  it('A1-DESIGN TaskEnvelope blocks scope/tool escalation and BackgroundTaskRunner enforces verifier + budget + crash recovery', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a1-runner-'))
    try {
      expect(buildChildTaskEnvelope({
        taskId: 't1', stepId: 's1', worker: 'engineering', goal: 'fix',
        parentAllowedScopes: ['repo:a'], parentAllowedTools: ['read_file'],
        parentBudget: { maxTokens: 1000, maxDurationMs: 10000, maxToolCalls: 5 },
        requestedTools: ['delete_prod'],
      }).ok).toBe(false)

      const store = new PersistentTaskStore(join(dir, 'tasks.json'))
      const runner = new BackgroundTaskRunner(store)

      // Verifier failure prevents false completion even when execute returns ok:true
      const verFail = await runner.runTask({
        taskId: 't-ver-fail', goal: 'build feature', ownerId: 1,
        parentAllowedScopes: ['wt:r5'], parentAllowedTools: ['edit', 'test'],
        budget: { maxTokens: 5000, maxDurationMs: 30000, maxToolCalls: 10 },
        steps: [{
          id: 's1', worker: 'engineering', goal: 'patch',
          execute: async () => ({ ok: true, summary: 'patched', tokensUsed: 200, toolCallsUsed: 2 }),
          verify: () => ({ passed: false, evidence: 'unit_test_failed' }),
        }],
      })
      expect(verFail.finalState).toBe('failed')
      expect(verFail.stoppedReason).toBe('VERIFICATION_FAILED:s1')
      expect(formatTaskProgressForQq(verFail)).toContain('失败')

      // Unknown side effect pauses instead of blindly retrying
      const unk = await runner.runTask({
        taskId: 't-unk', goal: 'run external action', ownerId: 1,
        parentAllowedScopes: ['device:lamp'], parentAllowedTools: ['control'],
        budget: { maxTokens: 5000, maxDurationMs: 30000, maxToolCalls: 10 },
        steps: [{
          id: 's1', worker: 'device', goal: 'toggle',
          execute: async () => ({ ok: false, summary: 'timeout', tokensUsed: 50, toolCallsUsed: 1, sideEffectState: 'unknown' }),
        }],
      })
      expect(unk.finalState).toBe('waiting')
      expect(unk.stoppedReason).toBe('SIDE_EFFECT_UNKNOWN_VERIFY_FIRST')

      // Full happy path completes with independent verification evidence
      const okRes = await runner.runTask({
        taskId: 't-ok', goal: 'fix bug', ownerId: 1,
        parentAllowedScopes: ['wt:r5'], parentAllowedTools: ['edit', 'test'],
        budget: { maxTokens: 5000, maxDurationMs: 30000, maxToolCalls: 10 },
        steps: [
          {
            id: 's1', worker: 'engineering', goal: 'patch',
            execute: async () => ({ ok: true, summary: 'done', tokensUsed: 300, toolCallsUsed: 3 }),
            verify: () => ({ passed: true, evidence: 'vitest_334_passed' }),
          },
          {
            id: 's2', worker: 'engineering', goal: 'build',
            execute: async () => ({ ok: true, summary: 'built', tokensUsed: 150, toolCallsUsed: 1 }),
            verify: () => ({ passed: true, evidence: 'sha256_verified' }),
          },
        ],
      })
      expect(okRes.finalState).toBe('completed')
      expect(okRes.completedSteps).toEqual(['s1', 's2'])
      expect(okRes.tokensUsed).toBe(450)
      expect(okRes.verificationEvidence.s1).toBe('vitest_334_passed')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
