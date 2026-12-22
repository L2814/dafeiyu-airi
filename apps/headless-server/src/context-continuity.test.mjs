// Regression tests for "两句话就失忆" (amnesia after two exchanges).
// Covers: (1) handoff/long-term memory actually reaching the OpenCode turnPrompt,
// (2) tool-step assistant records flooding the recent-message window,
// (3) token rotation firing after one investigation round.
// Run with: node --test src/context-continuity.test.mjs
//
// 两条已知取舍（别再把它们当 bug 修回去）：
// ① `sessionMinTurnsBeforeTokenRotate = 4` 读到的 `turns` 是「本段已完成的轮数」，而 `incTurn`
//    在 `recordSessionMeta` 之前执行，所以门槛 4 实际表现为「第 5 条用户消息起才可能触发 token 轮转」。
// ② `turns = 1` 时即使 measured 已经 66k 也不做 token 轮转（minTurns 门槛），这一段靠 OpenCode
//    侧按 `limit.context` 自行 compaction 兜底；会话层只在轮数够了以后接管切分。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { DEFAULT_MAX_CONTEXT_TOKENS, DEFAULT_SESSION_MAX_TOKENS, DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE, loadHeadlessConfig } from './config.mjs'
import { HeadlessEngine, mapOcRawToSimpleMessages } from './engine.mjs'
import { compilePromptPack } from './prompt-orchestration.mjs'

function makeOcRaw() {
  const raw = []
  let created = 1_000
  const push = (type, text) => {
    raw.push({
      type,
      text,
      content: text ? [{ type: 'text', text }] : [],
      time: { created: created++ },
    })
  }
  push('user', '第一问：帮我看下 TTS')
  push('assistant', '好，我先查一下。')
  push('user', '第二问：端口是多少')
  // OpenCode emits one assistant record per tool step; most carry no text at all.
  for (let i = 0; i < 10; i++) push('assistant', '')
  for (let i = 1; i <= 7; i++) push('assistant', `工具结果 ${i}`)
  return raw
}

describe('mapOcRawToSimpleMessages', () => {
  it('drops empty tool steps before slicing, keeps the latest user line and order', () => {
    const out = mapOcRawToSimpleMessages(makeOcRaw(), 6)

    assert.equal(out.length, 7, 'recent user line is prepended to a 6-message window')
    assert.equal(out[0].role, 'user')
    assert.equal(out[0].content, '第二问：端口是多少')
    assert.ok(out.every(m => typeof m.content === 'string' && m.content.trim()), 'no empty content survives')
    assert.deepEqual(out.slice(1).map(m => m.content), [
      '工具结果 2',
      '工具结果 3',
      '工具结果 4',
      '工具结果 5',
      '工具结果 6',
      '工具结果 7',
    ], 'chronological order, newest last')
    assert.ok(out.slice(1).every(m => m.role === 'assistant'))
  })

  it('keeps both user lines when the window is large enough', () => {
    const out = mapOcRawToSimpleMessages(makeOcRaw(), 20)
    const users = out.filter(m => m.role === 'user').map(m => m.content)
    assert.deepEqual(users, ['第一问：帮我看下 TTS', '第二问：端口是多少'])
  })

  it('normalizes newest-first input (descending time.created) to the same order', () => {
    const ascending = makeOcRaw()
    const descending = [...ascending].reverse()
    assert.deepEqual(
      mapOcRawToSimpleMessages(descending, 6),
      mapOcRawToSimpleMessages(ascending, 6),
    )
  })

  it('returns [] for empty / non-array input', () => {
    assert.deepEqual(mapOcRawToSimpleMessages([], 6), [])
    assert.deepEqual(mapOcRawToSimpleMessages(null, 6), [])
  })

  it('treats a 0 limit as "one line", not as slice(-0) = everything', () => {
    // One windowed line + the prepended latest user line; definitely not the whole array.
    const out = mapOcRawToSimpleMessages(makeOcRaw(), 0)
    assert.equal(out.length, 2)
    assert.equal(out[0].role, 'user')
    assert.equal(out[0].content, '第二问：端口是多少')
    assert.equal(out[1].content, '工具结果 7')
  })
})

function minimalPack() {
  return {
    personaCard: {
      name: '大肥鱼小姐',
      description: '测试用角色',
      personality: '',
      scenario: '',
      systemPrompt: '保持简短口语。',
      examples: [],
      postHistoryInstructions: '',
      extensions: {},
    },
    worldEntries: [],
    regexRules: [],
  }
}

describe('compilePromptPack memoriesText', () => {
  const handoff = '[自动新会话衔接（上下文已达 64.0k tokens）· 以下仅作背景记忆，不必机械复述]\n- 主人: 上一段在调 TTS 服务\n- 你: 已定位到端口 7864 未启动'
  const memoryLine = '- TTS 服务排查: 上次定位到 TTS 服务未启动，端口 7864'

  it('puts handoff + long-term memory into dynamicContextBlock (the only block OpenCode sees)', () => {
    const compiled = compilePromptPack(minimalPack(), {
      channel: 'studio',
      userInput: '继续刚才的排查',
      recentMessages: [],
      memoriesText: `${handoff}\n\n${memoryLine}`,
    })

    assert.match(compiled.dynamicContextBlock, /\[跨会话衔接与长期记忆\]/)
    assert.ok(compiled.dynamicContextBlock.includes('上一段在调 TTS 服务'))
    assert.ok(compiled.dynamicContextBlock.includes('端口 7864'))
  })

  it('keeps systemPrompt behavior unchanged without duplicating the text', () => {
    const compiled = compilePromptPack(minimalPack(), {
      channel: 'studio',
      userInput: '继续刚才的排查',
      recentMessages: [],
      memoriesText: `${handoff}\n\n${memoryLine}`,
    })

    assert.ok(compiled.systemPrompt.includes('上一段在调 TTS 服务'), 'lite path still gets memory in systemPrompt')
    const occurrences = compiled.systemPrompt.split('上一段在调 TTS 服务').length - 1
    assert.equal(occurrences, 1, 'memory text appears exactly once in systemPrompt')
    assert.ok(!compiled.systemPrompt.includes('[跨会话衔接与长期记忆]'), 'dynamic header is not leaked into systemPrompt')
  })

  it('adds no memory block when memoriesText is empty', () => {
    const compiled = compilePromptPack(minimalPack(), {
      channel: 'studio',
      userInput: '你好',
      recentMessages: [],
      memoriesText: '',
    })
    assert.ok(!compiled.dynamicContextBlock.includes('[跨会话衔接与长期记忆]'))
    assert.ok(compiled.dynamicContextBlock.includes('[频道:studio]'))
  })
})

function rotationStub(overrides = {}) {
  // Real prototype so `inspectRotationNeed` can reach `effectiveSessionMaxTokens()`, without paying
  // for the full constructor (no dirs, no OpenCode client).
  const stub = Object.create(HeadlessEngine.prototype)
  stub.cfg = {
    sessionMaxTurns: 24,
    // 36000 = the pre-fix ceiling; using it here isolates the new minimum-turn gate from the
    // default bump (the default ceiling is asserted separately below).
    sessionMaxTokens: 36000,
    maxContextTokens: 64000,
    sessionMinTurnsBeforeTokenRotate: 4,
    sessionIdleRotateMinutes: 45,
    ...overrides,
  }
  stub.sessionPromptTokens = new Map()
  return stub
}

function rotationNeed(stub, turns, tokens, nowMs = Date.now()) {
  stub.sessionPromptTokens.set('s1', tokens)
  return HeadlessEngine.prototype.inspectRotationNeed.call(
    stub,
    's1',
    { turns, updatedAt: new Date(nowMs).toISOString() },
    nowMs,
  )
}

describe('inspectRotationNeed token gate', () => {
  it('does not rotate a 2-turn session that hit 45k through tool output', () => {
    assert.equal(rotationNeed(rotationStub(), 2, 45000), null)
  })

  it('still rotates once the session has 6 turns', () => {
    const need = rotationNeed(rotationStub(), 6, 45000)
    assert.equal(need?.reason, 'tokens')
    assert.match(need.detail, /45\.0k tokens/)
  })

  it('the minimum-turn gate wins even far above the token ceiling', () => {
    assert.equal(rotationNeed(rotationStub(), 2, 90000), null)
    assert.equal(rotationNeed(rotationStub(), 3, 90000), null)
    assert.equal(rotationNeed(rotationStub(), 4, 90000)?.reason, 'tokens')
  })

  it('defaults to 54400 (0.85 × context) and 4 minimum turns', () => {
    assert.equal(DEFAULT_SESSION_MAX_TOKENS, 54400)
    assert.equal(DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE, 4)
    assert.ok(DEFAULT_SESSION_MAX_TOKENS < DEFAULT_MAX_CONTEXT_TOKENS, 'session ceiling must stay below limit.context')
    assert.equal(rotationNeed(rotationStub({ sessionMaxTokens: DEFAULT_SESSION_MAX_TOKENS }), 6, 54399), null)
    assert.equal(rotationNeed(rotationStub({ sessionMaxTokens: DEFAULT_SESSION_MAX_TOKENS }), 6, 54400)?.reason, 'tokens')
  })

  it('derives 0.85 × context when the session ceiling equals or exceeds it', () => {
    const equal = rotationStub({ sessionMaxTokens: 64000, maxContextTokens: 64000 })
    assert.equal(HeadlessEngine.prototype.effectiveSessionMaxTokens.call(equal), 54400)
    assert.equal(rotationNeed(equal, 6, 60000)?.reason, 'tokens')

    const above = rotationStub({ sessionMaxTokens: 80000, maxContextTokens: 64000 })
    assert.equal(HeadlessEngine.prototype.effectiveSessionMaxTokens.call(above), 54400)
    assert.equal(rotationNeed(above, 6, 60000)?.reason, 'tokens')
  })

  it('leaves an explicit lower ceiling untouched (live config stores 56000)', () => {
    const stub = rotationStub({ sessionMaxTokens: 56000, maxContextTokens: 64000 })
    assert.equal(HeadlessEngine.prototype.effectiveSessionMaxTokens.call(stub), 56000)
    assert.equal(rotationNeed(stub, 6, 55999), null)
    assert.equal(rotationNeed(stub, 6, 56000)?.reason, 'tokens')
  })

  it('honours env overrides end-to-end through loadHeadlessConfig', () => {
    const dir = mkdtempSync(join(tmpdir(), 'airi-ctx-cfg-'))
    try {
      const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_SESSION_MAX_TOKENS: '20000' })
      assert.equal(cfg.sessionMaxTokens, 20000)
      assert.equal(cfg.sessionMinTurnsBeforeTokenRotate, 4)
      assert.equal(cfg.maxContextTokens, DEFAULT_MAX_CONTEXT_TOKENS)

      const stub = Object.create(HeadlessEngine.prototype)
      stub.cfg = cfg
      stub.sessionPromptTokens = new Map()
      assert.equal(rotationNeed(stub, 1, 25000), null, 'one 25k turn must not rotate')
      assert.equal(rotationNeed(stub, 4, 25000)?.reason, 'tokens')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows disabling the gate via sessionMinTurnsBeforeTokenRotate = 0', () => {
    assert.equal(rotationNeed(rotationStub({ sessionMinTurnsBeforeTokenRotate: 0 }), 1, 45000)?.reason, 'tokens')
  })

  it('treats an explicit 0 as "token rotation off" instead of the default ceiling', () => {
    const stub = rotationStub({ sessionMaxTokens: 0, maxContextTokens: 64000 })
    assert.equal(HeadlessEngine.prototype.effectiveSessionMaxTokens.call(stub), 0)
    assert.equal(rotationNeed(stub, 6, 66000), null)
  })

  it('keeps AIRI_SESSION_MAX_TOKENS=0 disabled end-to-end', () => {
    const dir = mkdtempSync(join(tmpdir(), 'airi-ctx-off-'))
    try {
      const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_SESSION_MAX_TOKENS: '0' })
      assert.equal(cfg.sessionMaxTokens, 0)
      const stub = Object.create(HeadlessEngine.prototype)
      stub.cfg = cfg
      stub.sessionPromptTokens = new Map()
      assert.equal(HeadlessEngine.prototype.effectiveSessionMaxTokens.call(stub), 0)
      assert.equal(rotationNeed(stub, 6, 66000), null)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the turns rule ahead of the token rule', () => {
    assert.equal(rotationNeed(rotationStub(), 24, 0)?.reason, 'turns')
  })
})

describe('pendingHandoff peek/clear', () => {
  it('peek does not delete; clear does', () => {
    const stub = { pendingHandoff: new Map([['ses_1', 'digest']]) }
    assert.equal(HeadlessEngine.prototype.peekPendingHandoff.call(stub, 'ses_1'), 'digest')
    assert.equal(stub.pendingHandoff.get('ses_1'), 'digest', 'peek must not consume')
    HeadlessEngine.prototype.clearPendingHandoff.call(stub, 'ses_1')
    assert.equal(stub.pendingHandoff.has('ses_1'), false)
  })

  it('consumePendingHandoff remains read-and-delete for compatibility', () => {
    const stub = { pendingHandoff: new Map([['ses_1', 'digest']]) }
    assert.equal(HeadlessEngine.prototype.consumePendingHandoff.call(stub, 'ses_1'), 'digest')
    assert.equal(stub.pendingHandoff.has('ses_1'), false)
  })
})

function turnEngine(dir, promptImpl) {
  mkdirSync(join(dir, 'memory'), { recursive: true })
  const cfg = {
    dataDir: dir,
    memoryFile: join(dir, 'memory', 'memories.json'),
    personaCardFile: join(dir, 'persona-card.json'),
    worldbookFile: join(dir, 'worldbook.json'),
    regexRulesFile: join(dir, 'regex-rules.json'),
    port: 0,
    models: ['deepseek-chat'],
    sessionMaxTurns: 24,
    sessionMaxTokens: DEFAULT_SESSION_MAX_TOKENS,
    maxContextTokens: DEFAULT_MAX_CONTEXT_TOKENS,
    sessionMinTurnsBeforeTokenRotate: DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE,
    sessionIdleRotateMinutes: 45,
  }
  const engine = new HeadlessEngine(cfg, { mcpHandler: { listAllTools: () => [] }, broadcast: () => {} })
  engine.engineType = 'opencode'
  engine.oc = {
    message: { list: async () => ({ data: [] }) },
    sessions: { prompt: promptImpl },
  }
  // Keep the harness offline: SDK round-trips and the settle poll are not under test here.
  engine.ensureSessionProvider = async () => {}
  engine.waitForExecutionDone = () => Promise.resolve({ ok: true })
  engine.settleTurnText = async () => ''
  return engine
}

describe('handoff survives a session-id alias swap', () => {
  it('carries the digest onto the new id and drops the old one', () => {
    const stub = { pendingHandoff: new Map([['ses_old', 'digest']]) }
    assert.equal(HeadlessEngine.prototype.carryHandoffAlias.call(stub, 'ses_old', 'ses_new'), 'digest')
    assert.equal(stub.pendingHandoff.has('ses_old'), false, 'old key must not keep the digest')
    assert.equal(HeadlessEngine.prototype.peekPendingHandoff.call(stub, 'ses_new'), 'digest')
  })

  it('is a no-op with no digest or an unchanged id', () => {
    const stub = { pendingHandoff: new Map() }
    assert.equal(HeadlessEngine.prototype.carryHandoffAlias.call(stub, 'a', 'b'), '')
    assert.equal(stub.pendingHandoff.size, 0)
    assert.equal(HeadlessEngine.prototype.carryHandoffAlias.call(stub, 'a', 'a'), '')
  })

  it('retry branch (session not found -> fresh session, prompt fails again) keeps the handoff reachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'airi-ctx-retry-'))
    try {
      const engine = turnEngine(dir, async () => { throw new Error('session not found') })
      engine.ensureSession = async () => ({ sessionID: 'ses_fresh' })
      engine.pendingHandoff.set('ses_old', 'digest')

      await engine.runOpenCodeTurn('ses_old', '继续刚才的排查', 'studio')

      assert.equal(engine.pendingHandoff.get('ses_old'), undefined, 'old key must be empty')
      assert.equal(engine.peekPendingHandoff('ses_fresh'), 'digest', 'fresh id must still see the handoff')
      assert.equal(engine.resolveSessionID('ses_old'), 'ses_fresh')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('clears both keys once the retried prompt succeeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'airi-ctx-retry-ok-'))
    try {
      let calls = 0
      const engine = turnEngine(dir, async () => {
        calls += 1
        if (calls === 1) throw new Error('session not found')
      })
      engine.ensureSession = async () => ({ sessionID: 'ses_fresh' })
      engine.pendingHandoff.set('ses_old', 'digest')

      await engine.runOpenCodeTurn('ses_old', '继续刚才的排查', 'studio')

      assert.equal(calls, 2)
      assert.equal(engine.pendingHandoff.size, 0, 'no orphan digest under either key')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
