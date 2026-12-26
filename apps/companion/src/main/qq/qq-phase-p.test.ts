import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatSlangBlock, matchSlangEntries } from './qq-intelligence'
import {
  auditHumanizerRulesQq,
  classifyCacheWindowResetReason,
  computeStaticPrefixHash,
  formatStyleBlock,
  matchStyleSamples,
  resolveDraftCallReason,
} from './qq-phase-p'

describe('Phase P — Personality & Cognitive Efficiency', () => {
  it('P-01 resolves low-cardinality call reasons accurately', () => {
    expect(resolveDraftCallReason({ round: 0 })).toBe('direct_reply')
    expect(resolveDraftCallReason({ round: 1, proactive: true })).toBe('tool_followup')
    expect(resolveDraftCallReason({ round: 0, engineer: true })).toBe('engineer_turn')
    expect(resolveDraftCallReason({ round: 0, proactive: true })).toBe('proactive_check')
    expect(resolveDraftCallReason({ round: 0, observe: true })).toBe('group_observe')
  })

  it('P-02 classifies anchor resets and hashes static prefix deterministically', () => {
    expect(classifyCacheWindowResetReason({ hadAnchor: false, anchorIndex: -1, totalItems: 0, maxKeep: 28, reset: false })).toBe('empty_history')
    expect(classifyCacheWindowResetReason({ hadAnchor: true, anchorIndex: 4, totalItems: 20, maxKeep: 28, reset: false })).toBe('no_reset')
    expect(classifyCacheWindowResetReason({ hadAnchor: false, anchorIndex: -1, totalItems: 20, maxKeep: 28, reset: true })).toBe('initial_anchor')
    expect(classifyCacheWindowResetReason({ hadAnchor: true, anchorIndex: -1, totalItems: 20, maxKeep: 28, reset: true })).toBe('anchor_evicted')
    expect(classifyCacheWindowResetReason({ hadAnchor: true, anchorIndex: 0, totalItems: 30, maxKeep: 28, reset: true })).toBe('window_overflow')

    const h1 = computeStaticPrefixHash('static persona v1')
    const h2 = computeStaticPrefixHash('static persona v1')
    const h3 = computeStaticPrefixHash('static persona v2')
    expect(h1).toMatch(/^[0-9a-f]{8}$/)
    expect(h1).toBe(h2)
    expect(h1).not.toBe(h3)
  })

  it('P-03 matches 1-3 style samples within budget and respects suppress/owner_only', () => {
    const samples = [
      { scene: 'tired', context: '今天加班好累', reply: '这么晚才忙完？先去喝口水歇会儿', weight: 1.0 },
      { scene: 'game', context: '抽卡又歪了', reply: '草，这池子有毒吧', weight: 1.0 },
      { scene: 'owner_only', relationship: 'owner_only', context: '想你了', reply: '哼，才想起我呀', weight: 1.2 },
      { scene: 'casual', context: '晚饭吃啥', reply: '吃点热乎的，别又敷衍自己', weight: 0.9 },
    ]
    const matched = matchStyleSamples(samples, '今天加班好累想你了', { limit: 3, maxChars: 280, isOwnerPrivate: false })
    expect(matched.length).toBeGreaterThanOrEqual(1)
    expect(matched.length).toBeLessThanOrEqual(3)
    expect(matched.some(m => m.relationship === 'owner_only')).toBe(false)
    expect(matched[0].scene).toBe('tired')

    const block = formatStyleBlock(matched, 280)
    expect(block).toContain('语气风格参考')
    expect(block.length).toBeLessThanOrEqual(340)

    expect(matchStyleSamples(samples, '今天加班好累', { suppress: true })).toEqual([])
  })

  it('P-04 separates usable vs understand-only slang and enforces char budget', () => {
    const dict = [
      { term: 'yyds', meaning: '永远的神', usagePolicy: 'usable' },
      { term: '典中典', meaning: '经典桥段调侃', usagePolicy: 'understand-only' },
      { term: '老梗词', meaning: '测试词义'.repeat(30), usagePolicy: 'understand-only' },
    ]
    const matched = matchSlangEntries(dict, '这真是典中典 yyds 老梗词', 6)
    expect(matched).toHaveLength(3)

    const casualBlock = formatSlangBlock(matched, { maxChars: 420, allowActiveSlang: true })
    expect(casualBlock).toContain('仅理解含义，严禁主动使用')
    expect(casualBlock).toContain('典中典')
    expect(casualBlock).toContain('贴合语境时可自然顺着用')
    expect(casualBlock).toContain('yyds')

    // On deep/serious turns, suppress active usable slang section completely
    const deepBlock = formatSlangBlock(matched, { maxChars: 420, allowActiveSlang: false })
    expect(deepBlock).not.toContain('可自然顺着用')
    expect(deepBlock).toContain('仅理解含义')

    // Staged real legacy slang integration sanity check (read-only)
    const stagedPath = 'C:\\Users\\PC\\.gemini\\antigravity\\brain\\5d835714-9387-4015-9b6e-459297de4040\\scratch\\legacy-qq-staged\\slang-staged.json'
    if (existsSync(stagedPath)) {
      const staged = JSON.parse(readFileSync(stagedPath, 'utf8'))
      const sampleUnderstand = staged.find((x: any) => x.usagePolicy === 'understand-only')
      const sampleUsable = staged.find((x: any) => x.usagePolicy === 'usable')
      if (sampleUnderstand && sampleUsable) {
        const res = matchSlangEntries(staged, `${sampleUnderstand.term} ${sampleUsable.term}`, 6)
        const blk = formatSlangBlock(res, { maxChars: 420, allowActiveSlang: true })
        expect(blk).toContain('仅理解含义')
        expect(blk.length).toBeLessThanOrEqual(520)
      }
    }
  })

  it('P-06 flags boilerplate/enthusiasm/list/repeat-opener/slang-leak and bypasses deep/factual', () => {
    expect(auditHumanizerRulesQq({ draft: '原来如此！感谢你的分享。' }).map(i => i.code)).toContain('boilerplate_greeting')
    expect(auditHumanizerRulesQq({ draft: '太棒了！！！真的太厉害了！' }).map(i => i.code)).toContain('over_enthusiastic')
    expect(auditHumanizerRulesQq({ draft: '- 第一条\n- 第二条' }).map(i => i.code)).toContain('unrequested_list')
    expect(auditHumanizerRulesQq({ draft: '好呀，去喝水', recentSelfReplies: ['好呀，晚点说', '好呀，没问题'] }).map(i => i.code)).toContain('repeated_opener')
    expect(auditHumanizerRulesQq({ draft: '这波真是典中典', understandOnlyTerms: ['典中典'] }).map(i => i.code)).toContain('understand_only_slang_leak')

    // Natural casual line stays clean
    expect(auditHumanizerRulesQq({ draft: '草，这也能翻车啊' })).toEqual([])

    // Deep / factual / tool responses bypass style penalties
    expect(auditHumanizerRulesQq({ draft: '1. 先检查锁\n2. 再核对哈希', tier: 'deep' })).toEqual([])
    expect(auditHumanizerRulesQq({ draft: '- A\n- B', isFactualOrTool: true })).toEqual([])
  })
})
