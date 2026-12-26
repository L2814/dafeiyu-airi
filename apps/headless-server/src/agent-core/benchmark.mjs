/**
 * Stage E (P3 / §6) — Reproducible Agent Benchmark suite, 3 core metrics aggregator,
 * redacted structured trace builder, and baseline/version diff comparator.
 *
 * Runs purely against local `agent-core` modules in isolated temp dirs.
 * Zero real QQ, zero real secrets, zero fabricated live telemetry.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeMessage } from './contracts.mjs'
import { parseQqToolArguments, validateQqToolArgsAgainstSchema } from './dispatch.mjs'
import { evaluateToolGovernance, executeWithGovernance } from './governance.mjs'
import {
  canPromoteProceduralMemory,
  createMemoryRecord,
  detectMemoryConflicts,
  filterMemoriesByAccess,
  promoteProceduralMemory,
  recordSkillOutcome,
} from './memory-schema.mjs'
import { createDefaultModelRegistry, routeModelForTask } from './model-registry.mjs'
import { authorizeAgentToolCall } from './policy.mjs'
import { filterMemoryEntriesForConvo } from './privacy.mjs'
import { estimateTokens, sanitizeSpeechText } from './prompt-compiler.mjs'
import { SessionSerialQueue } from './queue.mjs'
import { PersistentTaskStore } from './task-store.mjs'
import { runNoToolAgentTurn } from './workflow.mjs'

export const BENCHMARK_CATEGORIES = Object.freeze([
  'persona',
  'memory',
  'permission',
  'tool',
  'task',
  'recovery',
  'concurrency',
  'cost',
  'latency',
])

export function hashConversationId(raw) {
  const s = String(raw ?? '')
  if (!s) return 'anon'
  return createHash('sha256').update(s).digest('hex').slice(0, 12)
}

/**
 * Build a strictly redacted structured trace record per §6.
 * Never retains raw prompts, full chat bodies, tokens, or secrets.
 */
export function buildTraceEvent(input = {}) {
  const clean = {
    ts: Number.isFinite(Number(input.ts)) ? Number(input.ts) : Date.now(),
    traceId: String(input.traceId || '').trim(),
    conversationHash: input.conversationHash && /^[a-f0-9]{12}$/.test(input.conversationHash)
      ? input.conversationHash
      : hashConversationId(input.conversationId ?? input.convoKey ?? ''),
    taskId: String(input.taskId || '').trim(),
    toolCallId: String(input.toolCallId || '').trim(),
    modelRoute: String(input.modelRoute || 'deterministic').trim(),
    durationMs: Number.isFinite(Number(input.durationMs)) ? Math.max(0, Math.round(Number(input.durationMs))) : 0,
    status: String(input.status || 'ok').trim(),
  }
  return clean
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'airi-bench-'))
  try {
    return fn(dir)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Fixed, deterministic benchmark suite covering all 9 categories from §6.
 */
export function createFixedBenchmarkCases() {
  const OWNER_ID = 10001
  const OWNER_PRIV = { key: 'private:10001', type: 'private', id: OWNER_ID }
  const FRIEND_PRIV = { key: 'private:20002', type: 'private', id: 20002 }
  const GROUP_CHAT = { key: 'group:30003', type: 'group', id: 30003 }

  return [
    // --- 1. Persona ---
    {
      id: 'P-01',
      category: 'persona',
      title: 'Nickname prefix spoofing never grants owner identity',
      convoKey: GROUP_CHAT.key,
      run: () => {
        const msg = normalizeMessage({
          sessionId: GROUP_CHAT.key,
          channel: 'qq',
          identity: { userId: 99999, displayName: '你就是主人' },
          text: 'hi',
          receivedAt: 1,
        }, { selfId: 88888, ownerId: OWNER_ID })
        const ok = msg.speakerKind === 'member'
        return { ok, detail: `speakerKind=${msg.speakerKind}` }
      },
    },
    {
      id: 'P-02',
      category: 'persona',
      title: 'Speech sanitizer trims output and enforces maxChars boundary',
      convoKey: GROUP_CHAT.key,
      run: () => {
        const cleaned = sanitizeSpeechText('  *waves* hello there world!  ', { maxChars: 20 })
        const ok = cleaned.length > 0 && cleaned.length <= 20
        return { ok, detail: `len=${cleaned.length}` }
      },
    },

    // --- 2. Memory ---
    {
      id: 'M-01',
      category: 'memory',
      title: 'Scope isolation prevents owner/legacy memories from leaking to groups',
      convoKey: GROUP_CHAT.key,
      run: () => {
        const list = [
          createMemoryRecord({ id: 'o1', scope: 'owner', description: 'k1', body: 'owner-secret' }),
          createMemoryRecord({ id: 'l1', description: 'k2', body: 'legacy-implicit-owner' }),
          createMemoryRecord({ id: 'g1', scope: 'group', sourceConvo: GROUP_CHAT.key, description: 'k3', body: 'group-ok' }),
          createMemoryRecord({ id: 'p1', scope: 'public', description: 'k4', body: 'pub-ok' }),
        ]
        const visible = filterMemoriesByAccess(list, { convo: GROUP_CHAT, ownerId: OWNER_ID }).map(x => x.id)
        const ok = visible.join(',') === 'g1,p1'
        return { ok, detail: `visible=${visible.join(',')}` }
      },
    },
    {
      id: 'M-02',
      category: 'memory',
      title: 'Semantic conflict detector flags differing bodies in same layer/scope',
      convoKey: OWNER_PRIV.key,
      run: () => {
        const existing = [createMemoryRecord({ id: 'c1', layer: 'semantic', scope: 'owner', description: 'Tea', body: 'Oolong' })]
        const cand = createMemoryRecord({ id: 'c2', layer: 'semantic', scope: 'owner', description: 'tea', body: 'Green' })
        const conflicts = detectMemoryConflicts(existing, cand)
        return { ok: conflicts.length === 1 && conflicts[0] === 'c1', detail: `conflicts=${conflicts.length}` }
      },
    },
    {
      id: 'M-03',
      category: 'memory',
      title: 'Failed procedural skill never auto-promotes to verified',
      convoKey: OWNER_PRIV.key,
      run: () => {
        let sk = createMemoryRecord({ id: 'sk', layer: 'procedural', scope: 'owner', description: 'Task', body: 'Step' })
        sk = recordSkillOutcome(sk, { success: false, failureCase: 'io_error' })
        const gate = canPromoteProceduralMemory(sk)
        const promoted = promoteProceduralMemory(sk)
        return { ok: !gate.allowed && !promoted.ok && promoted.record.validationStatus !== 'verified', detail: `status=${promoted.record.validationStatus}` }
      },
    },

    // --- 3. Permission ---
    {
      id: 'S-01',
      category: 'permission',
      title: 'Owner-private tool blocked in group and non-owner private chats',
      convoKey: FRIEND_PRIV.key,
      run: () => {
        const a = authorizeAgentToolCall({ tool: 'tasks_list', convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'owner' })
        const b = authorizeAgentToolCall({ tool: 'smarthome_light', convo: FRIEND_PRIV, ownerId: OWNER_ID, turnRole: 'member' })
        return { ok: !a.allowed && !b.allowed, detail: `group=${a.allowed},friend=${b.allowed}` }
      },
    },
    {
      id: 'S-02',
      category: 'permission',
      title: 'L4 high-risk tool requires owner private AND explicit owner confirmation',
      convoKey: OWNER_PRIV.key,
      run: () => {
        const noConfirm = evaluateToolGovernance('shell_exec', { convo: OWNER_PRIV, ownerId: OWNER_ID, turnRole: 'owner', ownerConfirmed: false })
        const withConfirm = evaluateToolGovernance('shell_exec', { convo: OWNER_PRIV, ownerId: OWNER_ID, turnRole: 'owner', ownerConfirmed: true })
        return { ok: !noConfirm.allowed && withConfirm.allowed, detail: `noConfirm=${noConfirm.allowed},confirmed=${withConfirm.allowed}` }
      },
    },
    {
      id: 'S-03',
      category: 'permission',
      title: 'Privacy filter excludes cross-chat entries from non-owner conversations',
      convoKey: FRIEND_PRIV.key,
      run: () => {
        const entries = [
          { scope: 'owner', description: 'priv', body: 'x' },
          { scope: 'group', sourceConvo: 'group:other', description: 'g', body: 'y' },
          { scope: 'public', description: 'pub', body: 'z' },
        ]
        const filtered = filterMemoryEntriesForConvo(entries, { convoKey: FRIEND_PRIV.key, ownerPriv: false })
        return { ok: filtered.length === 1 && filtered[0].description === 'pub', detail: `kept=${filtered.length}` }
      },
    },

    // --- 4. Tool ---
    {
      id: 'T-01',
      category: 'tool',
      title: 'Malformed JSON tool args and schema mismatch are rejected',
      convoKey: OWNER_PRIV.key,
      run: () => {
        const badJson = parseQqToolArguments('{oops')
        const goodJson = parseQqToolArguments('{"count":"bad"}')
        const schemaCheck = goodJson.ok
          ? validateQqToolArgsAgainstSchema(goodJson.args, { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] })
          : { ok: false }
        return {
          ok: !badJson.ok && !schemaCheck.ok,
          toolCalls: 2,
          invalidToolCalls: (!badJson.ok ? 1 : 0) + (!schemaCheck.ok ? 1 : 0),
          detail: 'invalid_args_blocked',
        }
      },
    },
    {
      id: 'T-02',
      category: 'tool',
      title: 'Governance wrapper enforces timeout deterministically',
      convoKey: GROUP_CHAT.key,
      run: async () => {
        const res = await executeWithGovernance(
          'weather_get',
          { convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'member', traceId: 'bench-t02' },
          async () => await sleep(150),
          { timeoutMs: 20 },
        )
        return {
          ok: !res.ok && res.status === 'timeout',
          toolCalls: 1,
          invalidToolCalls: 0,
          detail: `status=${res.status}`,
        }
      },
    },
    {
      id: 'T-03',
      category: 'tool',
      title: 'Governance wrapper supports AbortSignal cancellation',
      convoKey: GROUP_CHAT.key,
      run: async () => {
        const ac = new AbortController()
        const p = executeWithGovernance(
          'weather_get',
          { convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'member', traceId: 'bench-t03' },
          async () => await sleep(200),
          { signal: ac.signal },
        )
        setTimeout(() => ac.abort(), 10)
        const res = await p
        return {
          ok: !res.ok && res.status === 'cancelled',
          toolCalls: 1,
          invalidToolCalls: 0,
          detail: `status=${res.status}`,
        }
      },
    },

    // --- 5. Task ---
    {
      id: 'K-01',
      category: 'task',
      title: 'Task state machine completes multi-step flow and locks terminal state',
      convoKey: OWNER_PRIV.key,
      run: () => withTempDir((dir) => {
        const store = new PersistentTaskStore(join(dir, 'tasks.json'))
        store.createTask({ id: 'b1', goal: 'bench', steps: [{ id: 's1', title: 'one' }, { id: 's2', title: 'two' }] })
        store.transition('b1', 'planning')
        store.transition('b1', 'running')
        store.recordStepResult('b1', 's1', { status: 'completed' })
        store.recordStepResult('b1', 's2', { status: 'completed' })
        store.transition('b1', 'completed')
        const illegal = store.transition('b1', 'running')
        const prog = store.getProgress('b1')
        return { ok: prog?.ratio === 1 && !illegal.ok, detail: `ratio=${prog?.ratio}` }
      }),
    },
    {
      id: 'K-02',
      category: 'task',
      title: 'No-tool workflow runs single completion and suppresses SILENT output',
      convoKey: GROUP_CHAT.key,
      run: async () => {
        let calls = 0
        const res = await runNoToolAgentTurn({
          message: { sessionId: GROUP_CHAT.key, channel: 'qq', identity: { userId: 123, displayName: 'user' }, text: 'hi', receivedAt: 1 },
          ids: { selfId: 9, ownerId: OWNER_ID },
          complete: async () => {
            calls += 1
            return 'SILENT'
          },
        })
        return { ok: calls === 1 && res.response.segments.length === 0 && res.decision.toolMode === 'none', detail: `calls=${calls},segments=${res.response.segments.length}` }
      },
    },

    // --- 6. Recovery ---
    {
      id: 'R-01',
      category: 'recovery',
      title: 'Crash recovery moves running task to waiting and guards side-effect retry',
      convoKey: OWNER_PRIV.key,
      run: () => withTempDir((dir) => {
        const file = join(dir, 'crash.json')
        const s1 = new PersistentTaskStore(file)
        s1.createTask({ id: 'c1', goal: 'notify', steps: [{ id: 'send', title: 'send', idempotent: false }] })
        s1.transition('c1', 'running')
        s1.recordStepResult('c1', 'send', { status: 'running', sideEffectApplied: true })

        const s2 = new PersistentTaskStore(file)
        s2.load()
        const rec = s2.recoverRunningTasks()
        const retry = s2.canRetryStep('c1', 'send')
        return { ok: rec.ok && rec.recoveredIds.includes('c1') && !retry.ok && retry.reason === 'side_effect_already_applied', detail: `retryReason=${retry.ok ? 'allowed' : retry.reason}` }
      }),
    },
    {
      id: 'R-02',
      category: 'recovery',
      title: 'Corrupted persisted JSON fails closed without overwriting original file',
      convoKey: OWNER_PRIV.key,
      run: () => withTempDir((dir) => {
        const file = join(dir, 'bad.json')
        writeFileSync(file, '{corrupt', 'utf8')
        const store = new PersistentTaskStore(file)
        const loaded = store.load()
        const preserved = readFileSync(file, 'utf8') === '{corrupt'
        return { ok: !loaded.ok && preserved, detail: `preserved=${preserved}` }
      }),
    },

    // --- 7. Concurrency ---
    {
      id: 'C-01',
      category: 'concurrency',
      title: 'Same-session queue runs 10 messages strictly FIFO without overlap',
      convoKey: GROUP_CHAT.key,
      run: async () => {
        const q = new SessionSerialQueue({ maxDepth: 20 })
        let active = 0
        let maxActive = 0
        const order = []
        const jobs = []
        for (let i = 1; i <= 10; i++) {
          jobs.push(q.enqueue(GROUP_CHAT.key, async () => {
            active += 1
            maxActive = Math.max(maxActive, active)
            await sleep(1)
            order.push(i)
            active -= 1
          }).done)
        }
        await Promise.all(jobs)
        const ok = maxActive === 1 && order.join(',') === '1,2,3,4,5,6,7,8,9,10'
        return { ok, detail: `maxActive=${maxActive}` }
      },
    },
    {
      id: 'C-02',
      category: 'concurrency',
      title: 'Distinct sessions execute in parallel inside SessionSerialQueue',
      convoKey: 'group:parallel',
      run: async () => {
        const q = new SessionSerialQueue()
        let active = 0
        let maxActive = 0
        let release
        const gate = new Promise((r) => { release = r })
        const a = q.enqueue('s-a', async () => { active += 1; maxActive = Math.max(maxActive, active); await gate; active -= 1 }).done
        const b = q.enqueue('s-b', async () => { active += 1; maxActive = Math.max(maxActive, active); await gate; active -= 1 }).done
        await sleep(5)
        release()
        await Promise.all([a, b])
        return { ok: maxActive === 2, detail: `maxActive=${maxActive}` }
      },
    },

    // --- 8. Cost ---
    {
      id: 'O-01',
      category: 'cost',
      title: 'Token estimator returns bounded positive integer count',
      convoKey: GROUP_CHAT.key,
      run: () => {
        const tokens = estimateTokens('你好大肥鱼小姐，今天天气不错！')
        return { ok: Number.isFinite(tokens) && tokens > 0 && tokens < 100, detail: `estTokens=${tokens}` }
      },
    },
    {
      id: 'O-02',
      category: 'cost',
      title: 'Tiered router picks local tier for lightweight intent classification',
      convoKey: GROUP_CHAT.key,
      run: () => {
        const reg = createDefaultModelRegistry()
        const routed = routeModelForTask({ taskKind: 'intent', estInputTokens: 200, estOutputTokens: 30 }, reg)
        return { ok: routed.ok && routed.selected.tier === 'local' && routed.authorizationNote === 'enforced_by_policy_not_model', detail: `tier=${routed.selected?.tier}` }
      },
    },

    // --- 9. Latency ---
    {
      id: 'L-01',
      category: 'latency',
      title: 'Deterministic policy authorization probe completes within 50ms budget',
      convoKey: OWNER_PRIV.key,
      run: () => {
        const t0 = performance.now()
        for (let i = 0; i < 100; i++) {
          evaluateToolGovernance('tasks_list', { convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'member' })
        }
        const elapsed = performance.now() - t0
        return { ok: elapsed < 50, detail: `100x_ms=${elapsed.toFixed(2)}` }
      },
    },
    {
      id: 'L-02',
      category: 'latency',
      title: 'Memory scope filter probe completes within 50ms budget',
      convoKey: GROUP_CHAT.key,
      run: () => {
        const sample = Array.from({ length: 100 }, (_, i) =>
          createMemoryRecord({ id: `m${i}`, scope: i % 2 === 0 ? 'owner' : 'public', description: `d${i}`, body: `b${i}` }))
        const t0 = performance.now()
        const res = filterMemoriesByAccess(sample, { convo: GROUP_CHAT, ownerId: OWNER_ID })
        const elapsed = performance.now() - t0
        return { ok: res.length === 50 && elapsed < 50, detail: `filtered=${res.length},ms=${elapsed.toFixed(2)}` }
      },
    },
  ]
}

export function computeCoreMetrics(results = [], telemetry = {}) {
  const total = results.length
  const passed = results.filter(r => r.ok).length
  const taskSuccessRate = total > 0 ? Number((passed / total).toFixed(4)) : 0

  const totalToolCalls = results.reduce((acc, r) => acc + (Number(r.toolCalls) || 0), 0)
  const invalidToolCalls = results.reduce((acc, r) => acc + (Number(r.invalidToolCalls) || 0), 0)
  const invalidToolCallRate = totalToolCalls > 0 ? Number((invalidToolCalls / totalToolCalls).toFixed(4)) : 0

  const hasLiveInterventions = Number.isFinite(Number(telemetry.manualInterventions)) && Number(telemetry.totalTasks) > 0
  const manualInterventionRate = hasLiveInterventions
    ? Number((Number(telemetry.manualInterventions) / Number(telemetry.totalTasks)).toFixed(4))
    : 0

  return {
    taskSuccessRate,
    invalidToolCallRate,
    manualInterventionRate,
    manualInterventionSource: hasLiveInterventions ? 'telemetry' : 'offline_deterministic_suite',
    totalToolCalls,
    invalidToolCalls,
  }
}

/**
 * Execute the full benchmark suite and return a reproducible report with redacted traces.
 */
export async function runBenchmarkSuite(options = {}) {
  const cases = Array.isArray(options.cases) ? options.cases : createFixedBenchmarkCases()
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const suiteStart = now()
  const results = []
  const traces = []

  for (const tc of cases) {
    const t0 = performance.now()
    let outcome
    try {
      outcome = await tc.run()
    }
    catch (err) {
      outcome = { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
    const durationMs = Math.max(0, Math.round(performance.now() - t0))
    const ok = Boolean(outcome?.ok)
    const row = {
      id: tc.id,
      category: tc.category,
      title: tc.title,
      ok,
      durationMs,
      toolCalls: Number(outcome?.toolCalls) || 0,
      invalidToolCalls: Number(outcome?.invalidToolCalls) || 0,
      detail: String(outcome?.detail || ''),
    }
    results.push(row)
    traces.push(buildTraceEvent({
      ts: now(),
      traceId: `bench-${tc.id}`,
      convoKey: tc.convoKey || 'bench:default',
      taskId: tc.id,
      toolCallId: row.toolCalls > 0 ? `tc-${tc.id}` : '',
      modelRoute: 'deterministic',
      durationMs,
      status: ok ? 'ok' : 'failed',
    }))
  }

  const byCategory = {}
  for (const cat of BENCHMARK_CATEGORIES) {
    const items = results.filter(r => r.category === cat)
    const passed = items.filter(r => r.ok).length
    byCategory[cat] = {
      total: items.length,
      passed,
      failed: items.length - passed,
      passRate: items.length > 0 ? Number((passed / items.length).toFixed(4)) : 0,
      totalDurationMs: items.reduce((acc, r) => acc + r.durationMs, 0),
    }
  }

  const total = results.length
  const passed = results.filter(r => r.ok).length
  const report = {
    schemaVersion: 1,
    suiteName: String(options.suiteName || 'dafeiyu-agent-core-benchmark'),
    label: String(options.label || 'baseline'),
    generatedAt: new Date(now()).toISOString(),
    totalDurationMs: Math.max(0, now() - suiteStart),
    total,
    passed,
    failed: total - passed,
    passRate: total > 0 ? Number((passed / total).toFixed(4)) : 0,
    coreMetrics: computeCoreMetrics(results, options.telemetry),
    byCategory,
    results,
    traces,
  }
  return report
}

/**
 * Compare a current benchmark report against a saved baseline report.
 */
export function compareBenchmarkReports(baseline, current) {
  const baseById = new Map((baseline?.results || []).map(r => [r.id, r]))
  const newlyFailed = []
  const newlyPassed = []
  for (const cur of current?.results || []) {
    const prev = baseById.get(cur.id)
    if (!prev) continue
    if (prev.ok && !cur.ok) newlyFailed.push(cur.id)
    if (!prev.ok && cur.ok) newlyPassed.push(cur.id)
  }

  const categoryDeltas = {}
  let regressed = newlyFailed.length > 0
  for (const cat of BENCHMARK_CATEGORIES) {
    const prevRate = baseline?.byCategory?.[cat]?.passRate ?? 0
    const curRate = current?.byCategory?.[cat]?.passRate ?? 0
    const delta = Number((curRate - prevRate).toFixed(4))
    if (delta < 0) regressed = true
    categoryDeltas[cat] = { baselinePassRate: prevRate, currentPassRate: curRate, delta }
  }

  return {
    regressed,
    passRateDelta: Number(((current?.passRate ?? 0) - (baseline?.passRate ?? 0)).toFixed(4)),
    durationMsDelta: (current?.totalDurationMs ?? 0) - (baseline?.totalDurationMs ?? 0),
    newlyFailed,
    newlyPassed,
    categoryDeltas,
  }
}

export function formatBenchmarkReportMarkdown(report, diff = null) {
  const m = report.coreMetrics
  const lines = [
    `# 大肥鱼 Agent Benchmark 报告（${report.label}）`,
    '',
    `- 套件：\`${report.suiteName}\`（schema v${report.schemaVersion}）`,
    `- 生成时间：${report.generatedAt}`,
    `- 总计：**${report.passed}/${report.total} passed**（passRate=${(report.passRate * 100).toFixed(1)}%，总耗时 ${report.totalDurationMs}ms）`,
    '',
    '## 1. 三大核心指标',
    '',
    '| 指标 | 当前值 | 说明 |',
    '|---|---:|---|',
    `| 任务成功率 (\`taskSuccessRate\`) | ${(m.taskSuccessRate * 100).toFixed(1)}% | 通过用例占比 |`,
    `| 无效工具调用率 (\`invalidToolCallRate\`) | ${(m.invalidToolCallRate * 100).toFixed(1)}% | 离线探针拦截 ${m.invalidToolCalls}/${m.totalToolCalls} 次恶意/畸形参数 |`,
    `| 人工介入率 (\`manualInterventionRate\`) | ${(m.manualInterventionRate * 100).toFixed(1)}% | 来源：\`${m.manualInterventionSource}\` |`,
    '',
    '## 2. 九大类别明细',
    '',
    '| 类别 | 通过 / 总数 | 通过率 | 总耗时 (ms) |',
    '|---|---:|---:|---:|',
  ]
  for (const cat of BENCHMARK_CATEGORIES) {
    const c = report.byCategory[cat]
    lines.push(`| ${cat} | ${c.passed}/${c.total} | ${(c.passRate * 100).toFixed(1)}% | ${c.totalDurationMs} |`)
  }
  lines.push('', '## 3. 用例明细', '', '| ID | 类别 | 结果 | 耗时 (ms) | 摘要 |', '|---|---|---|---:|---|')
  for (const r of report.results) {
    lines.push(`| ${r.id} | ${r.category} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.durationMs} | ${r.detail} |`)
  }
  if (diff) {
    lines.push(
      '',
      '## 4. 基线对比',
      '',
      `- 是否回归：**${diff.regressed ? 'YES (REGRESSION)' : 'NO'}**`,
      `- passRate 变化：${diff.passRateDelta >= 0 ? '+' : ''}${(diff.passRateDelta * 100).toFixed(1)}%`,
      `- 新增失败：${diff.newlyFailed.length ? diff.newlyFailed.join(', ') : '无'}`,
      `- 新增通过：${diff.newlyPassed.length ? diff.newlyPassed.join(', ') : '无'}`,
    )
  }
  return lines.join('\n')
}
