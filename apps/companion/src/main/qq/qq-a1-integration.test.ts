import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PersistentTaskStore } from '../../../../headless-server/src/agent-core/task-store.mjs'
import {
  BackgroundTaskRunner,
  buildRecitationTaskSteps,
  formatTaskProgressForQq,
} from './qq-a1-task-runner'
import {
  cancelHeadlessTask,
  createHeadlessTask,
  formatHeadlessTaskLine,
  listHeadlessTasks,
} from './qq-a1-headless-client'
import { splitRecitationSegments } from './qq-phase-p-safe'

describe('A1-INTEGRATION-01 isolated acceptance suite (A1-S01..S09)', () => {
  it('A1-S02 governance gate blocks Batch C / unauthorized tools inside background tasks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a1-int-gov-'))
    try {
      const store = new PersistentTaskStore(join(dir, 'tasks.json'))
      const runner = new BackgroundTaskRunner(store)
      let executed = 0
      const res = await runner.runTask({
        taskId: 't-gov-block',
        goal: 'attempt locked tool',
        ownerId: 1,
        parentAllowedScopes: ['host:local'],
        parentAllowedTools: ['okm_launch'],
        budget: { maxTokens: 5000, maxDurationMs: 10000, maxToolCalls: 5 },
        authorizeTool: (tool) => (tool === 'okm_launch' ? { allowed: false, reason: 'BATCH_C_LOCKED' } : { allowed: true }),
        steps: [{
          id: 's1',
          worker: 'okm',
          goal: 'launch',
          allowedTools: ['okm_launch'],
          execute: async () => { executed++; return { ok: true, summary: 'bad', tokensUsed: 10, toolCallsUsed: 1 } },
        }],
      })
      expect(executed).toBe(0)
      expect(res.finalState).toBe('blocked')
      expect(res.stoppedReason).toContain('BATCH_C_LOCKED')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('A1-S04 pre-call budget reservation stops BEFORE exceeding remaining token budget', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a1-int-bud-'))
    try {
      const store = new PersistentTaskStore(join(dir, 'tasks.json'))
      const runner = new BackgroundTaskRunner(store)
      let calls = 0
      const res = await runner.runTask({
        taskId: 't-budget-reserve',
        goal: 'expensive step',
        ownerId: 1,
        parentAllowedScopes: ['ro:fs'],
        parentAllowedTools: ['read_file'],
        budget: { maxTokens: 1000, maxDurationMs: 10000, maxToolCalls: 5 },
        steps: [{
          id: 's1',
          worker: 'engineering',
          goal: 'huge analysis',
          estimatedTokens: 2500,
          execute: async () => { calls++; return { ok: true, summary: 'ran', tokensUsed: 2500, toolCallsUsed: 1 } },
        }],
      })
      expect(calls).toBe(0)
      expect(res.finalState).toBe('waiting')
      expect(res.stoppedReason).toBe('BUDGET_RESERVATION_EXCEEDED')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('A1-S05/S06/S07 recitation workflow enforces cancellation, unknown-receipt pause, and zero duplicate sends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a1-int-recite-'))
    try {
      const store = new PersistentTaskStore(join(dir, 'tasks.json'))
      const runner = new BackgroundTaskRunner(store)
      const poem = '君不见黄河之水天上来，奔流到海不复回。君不见高堂明镜悲白发，朝如青丝暮成雪。人生得意须尽欢，莫使金樽空对月。天生我材必有用，千金散尽还复来。'
      const { segments } = splitRecitationSegments(poem, { maxSegmentChars: 30, maxTotalChars: 2000, maxSegments: 3 })
      expect(segments.length).toBe(3)

      const sent: number[] = []
      const stepsUnknown = buildRecitationTaskSteps({
        taskId: 't-recite-unk',
        segments,
        synthesize: async () => ({ ok: true, bytes: 2000 }),
        deliver: async (_seg, idx) => {
          if (idx === 1) return { ok: false, unknown: true }
          sent.push(idx)
          return { ok: true, messageId: 100 + idx }
        },
      })
      const unk = await runner.runTask({
        taskId: 't-recite-unk',
        goal: 'recite poem',
        ownerId: 1,
        parentAllowedScopes: ['qq:owner_private'],
        parentAllowedTools: ['qq_send_voice'],
        budget: { maxTokens: 100, maxDurationMs: 10000, maxToolCalls: 10 },
        steps: stepsUnknown,
      })
      expect(unk.finalState).toBe('waiting')
      expect(unk.stoppedReason).toBe('SIDE_EFFECT_UNKNOWN_VERIFY_FIRST')
      expect(sent).toEqual([0])

      // Cancellation after segment 0 preserves segment 0 receipt and refuses to start segment 1.
      const sentCancel: number[] = []
      const cancelRunner = new BackgroundTaskRunner(store)
      const cancelRes = await cancelRunner.runTask({
        taskId: 't-recite-cancel',
        goal: 'recite cancellable',
        ownerId: 1,
        parentAllowedScopes: ['qq:owner_private'],
        parentAllowedTools: ['qq_send_voice'],
        budget: { maxTokens: 100, maxDurationMs: 10000, maxToolCalls: 10 },
        steps: buildRecitationTaskSteps({
          taskId: 't-recite-cancel',
          segments,
          synthesize: async () => ({ ok: true, bytes: 2000 }),
          deliver: async (_seg, idx) => {
            sentCancel.push(idx)
            cancelRunner.cancel('t-recite-cancel')
            return { ok: true, messageId: 200 + idx }
          },
        }),
      })
      expect(cancelRes.finalState).toBe('waiting')
      expect(cancelRes.stoppedReason).toBe('CANCELLED_BY_OWNER')
      expect(sentCancel).toEqual([0])
      expect(cancelRes.verificationEvidence['recite-seg-0']).toBe('receipt_id:200')

      // Idempotent resume completes remaining segments with zero duplicate delivery of segment 0.
      const sentResume: number[] = []
      const resumed = await runner.runTask({
        taskId: 't-recite-resume',
        goal: 'recite resume',
        ownerId: 1,
        parentAllowedScopes: ['qq:owner_private'],
        parentAllowedTools: ['qq_send_voice'],
        budget: { maxTokens: 100, maxDurationMs: 10000, maxToolCalls: 10 },
        resumeCompletedStepIds: ['recite-seg-0'],
        steps: buildRecitationTaskSteps({
          taskId: 't-recite-resume',
          segments,
          synthesize: async () => ({ ok: true, bytes: 2000 }),
          deliver: async (_seg, idx) => {
            sentResume.push(idx)
            return { ok: true, messageId: 300 + idx }
          },
        }),
      })
      expect(resumed.finalState).toBe('completed')
      expect(sentResume).toEqual([1, 2])
      expect(formatTaskProgressForQq(resumed)).toContain('已完成 3 步')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('A1-S03/S09 real child-process crash leaves persisted task state recoverable on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a1-int-crash-'))
    const storePath = join(dir, 'tasks.json')
    const taskStoreMod = join(__dirname, '../../../../headless-server/src/agent-core/task-store.mjs').replace(/\\/g, '/')
    try {
      const code = `
        import { PersistentTaskStore } from 'file:///${taskStoreMod}'
        const store = new PersistentTaskStore(${JSON.stringify(storePath)})
        store.createTask({ id: 't-crash', goal: 'recite', ownerId: 1, convoHash: 'h1', steps: [{ id: 's1', name: 'seg1', idempotent: true }, { id: 's2', name: 'seg2', idempotent: true }] })
        store.transition('t-crash', 'planning', 'plan')
        store.transition('t-crash', 'running', 'start')
        process.exit(42)
      `
      const exitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' })
        child.on('error', reject)
        child.on('close', c => resolve(c ?? -1))
      })
      expect(exitCode).toBe(42)
      const persisted = JSON.parse(readFileSync(storePath, 'utf8'))
      expect(persisted.tasks?.[0]?.id || persisted['t-crash']?.id || JSON.stringify(persisted)).toContain('t-crash')
      const reloaded = new PersistentTaskStore(storePath)
      expect(reloaded.load().ok).toBe(true)
      const recBefore = reloaded.getTask('t-crash')
      expect(recBefore).toBeTruthy()
      expect(recBefore.state).toBe('running')
      const recovery = reloaded.recoverRunningTasks('test_crash_recovery')
      expect(recovery.recoveredIds).toContain('t-crash')
      const recAfter = reloaded.getTask('t-crash')
      expect(recAfter.state).toBe('waiting')
      expect(recAfter.recoveredFromCrash).toBe(true)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('A1-S03 HTTP single-writer /tasks client enforces allowlist, lists progress, and cancels cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a1-http-'))
    const store = new PersistentTaskStore(join(dir, 'tasks.json'))
    const allowedKinds = new Set(['recite', 'health_check', 'readonly_report'])
    const srv = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const send = (code: number, obj: any) => {
          res.writeHead(code, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(obj))
        }
        if (req.method === 'GET' && url.pathname === '/tasks') {
          return send(200, { ok: true, tasks: store.listTasks().map((t: any) => ({ id: t.id, goal: t.goal, state: t.state, progress: store.getProgress(t.id) })) })
        }
        if (req.method === 'POST' && url.pathname === '/tasks') {
          const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          if (!allowedKinds.has(b.kind)) return send(403, { ok: false, error: `disallowed_task_kind:${b.kind}` })
          const out = store.createTask({ id: b.id, goal: b.goal, steps: b.steps || [] })
          return send(out.ok ? 200 : 409, out)
        }
        if (req.method === 'POST' && url.pathname.endsWith('/cancel')) {
          const id = url.pathname.slice('/tasks/'.length, -'/cancel'.length)
          return send(200, store.requestCancel(id, 'owner_cancel'))
        }
        send(404, { ok: false })
      })
    })
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
    const addr = srv.address() as any
    const baseUrl = `http://127.0.0.1:${addr.port}`
    try {
      const denied = await createHeadlessTask({ kind: 'shell' as any, goal: 'bad' }, { baseUrl })
      expect(denied.ok).toBe(false)
      expect(denied.status).toBe(403)

      const ok = await createHeadlessTask({ id: 'h-1', kind: 'recite', goal: '念诗测试', steps: [{ id: 's1', idempotent: true }] }, { baseUrl })
      expect(ok.ok).toBe(true)

      const listed = await listHeadlessTasks({ baseUrl })
      expect(listed.ok).toBe(true)
      expect(listed.tasks.length).toBe(1)
      expect(formatHeadlessTaskLine(listed.tasks[0])).toContain('念诗测试')

      const cancelled = await cancelHeadlessTask('h-1', 'owner_cancel', { baseUrl })
      expect(cancelled.ok).toBe(true)
    }
    finally {
      await new Promise<void>(r => srv.close(() => r()))
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('TTS boundary check: gsvRequestBody strips leading punctuation and picks cut0/cut2/cut5 safely', () => {
    const src = readFileSync('C:/Users/PC/Documents/deepseek-harness/default-workspace/sapi-tts-server.mjs', 'utf8')
    const pickStart = src.indexOf('function pickSplit(')
    const pickEnd = src.indexOf('\n// One GPU, one queue.', pickStart)
    const spokenStart = src.indexOf('function gsvSpokenChars(')
    const spokenEnd = src.indexOf('function gsvDragLimitMs(', spokenStart)
    const bodyStart = src.indexOf('function gsvRequestBody(')
    const bodyEnd = src.indexOf('\n/**\n * `res.write()`', bodyStart)
    const normalizedEnd = bodyEnd > bodyStart ? bodyEnd : src.indexOf('async function writeChunk(', bodyStart)
    const fn = new Function(`${src.slice(pickStart, pickEnd)}\n${src.slice(spokenStart, spokenEnd)}\n${src.slice(bodyStart, normalizedEnd)}\nreturn { pickSplit, gsvRequestBody }`)()
    const settings = { temperature: 0.65, topK: 10, topP: 0.9, repetitionPenalty: 1.35 }

    // Short Chinese line -> cut0, tighter temp, appends full stop
    const shortBody = JSON.parse(fn.gsvRequestBody('。呜，好的', false, settings, 'ref.wav', 'prompt', 1.05))
    expect(shortBody.text).toBe('呜，好的。')
    expect(shortBody.text_split_method).toBe('cut0')
    expect(shortBody.temperature).toBeLessThanOrEqual(0.45)

    // Long text (>40 chars after stripping leading punctuation) -> cut5
    const longBody = JSON.parse(fn.gsvRequestBody('……今天天气真不错，我们在海边散步聊了好久关于星露谷和小鲸鱼还有珊瑚礁的有趣故事呢，你觉得开心吗？', false, settings, 'ref.wav', 'prompt', 1.05))
    expect(longBody.text.startsWith('……')).toBe(false)
    expect(longBody.text_split_method).toBe('cut5')

    // English decimals & abbreviations preserved intact
    const engBody = JSON.parse(fn.gsvRequestBody('Dr. AI measured 3.14 seconds cleanly.', false, settings, 'ref.wav', 'prompt', 1.05))
    expect(engBody.text).toContain('Dr. AI')
    expect(engBody.text).toContain('3.14')
  })
})
