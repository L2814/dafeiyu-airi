/**
 * The ops track, run from the renderer bootstrap.
 *
 * Every `intervalMs` (15 minutes by default, and the interval is a live setting, not a
 * constant baked in at boot) it collects a snapshot of pure numbers, asks the `ops`
 * role's model what it makes of them, and applies only what is on the whitelist. It
 * never reads a message, never sends one, and its worst-case outcome is "she speaks a
 * little less often".
 *
 * Two rules this file keeps, because the alternative is a track that looks alive and is not:
 *
 * 1. Every number in the snapshot has to come from something real. A hardcoded `qqUnread: 0`
 *    tells the ops model the house is quiet when it may be on fire, so the count is read
 *    from the same read-only bridge contract the QQ panel uses — and when the bridge does
 *    not answer, that is reported instead of being reported as zero.
 * 2. A knob only counts as applied when a running consumer picked it up. Two of the four
 *    have no consumer yet (see `OPS_CADENCE_LIVE`); those are logged as `pending`.
 *
 * Off by default: an unsupervised model editing timers is exactly the kind of
 * thing that should be watched once before it is trusted.
 */

import type { Cadence, CadenceKey, OpsSnapshot } from '@proj-airi/stage-ui/stores/modules/ops-watch'
import { clampOpsTimeoutMs } from '@proj-airi/stage-ui/stores/modules/ops-watch'
import { createOpsRunGate } from '@proj-airi/stage-ui/stores/modules/ops-run-gate'

import { errorMessageFrom } from '@moeru/std'

export interface OpsWatchOptions {
  /** Fallback cadence, used only when the stored setting is unusable. */
  intervalMs?: number
  /** How long one check may run before it is abandoned and `running` is released. */
  timeoutMs?: number
  now?: () => number
}

/** The QQ bridge is a loopback process; if it is not answering in this long, it is not answering. */
const QQ_UNREAD_TIMEOUT_MS = 4_000
const SPEECH_HEALTH_TIMEOUT_MS = 2_000

/** A switch nobody has written yet reads as `undefined`, not as "off". */
function readSwitch(key: string): string | undefined {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage?.getItem(key) ?? undefined
  }
  catch {
    return undefined
  }
}

interface OpsCheckResult {
  skipped?: string
  verdict?: string
  notes?: string[]
  cadence?: Cadence
  applied?: CadenceKey[]
  pending?: CadenceKey[]
  snapshot?: OpsSnapshot
}

export function useOpsWatch(options: OpsWatchOptions = {}) {
  const now = options.now ?? (() => Date.now())
  const budget = clampOpsTimeoutMs(options.timeoutMs)
  const runGate = createOpsRunGate()

  let running = false
  let runningSince = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let disarm: (() => void) | undefined
  let startedAt = now()
  let armed: { enabled: boolean, effectiveIntervalMs: number } | undefined

  async function check(): Promise<OpsCheckResult> {
    if (runGate.isStopped())
      return { skipped: 'the track was stopped' }

    if (running) {
      // The deadline inside releases this in the normal case; this is the belt for a
      // promise that ignores an abort and never settles at all.
      if (now() - runningSince < budget * 2 + 30_000)
        return { skipped: 'already checking' }
      running = false
      runGate.invalidate()
    }

    running = true
    runningSince = now()
    const mine = runGate.begin()

    try {
      const {
        applyLocalStorageKnob,
        composeOpsPrompt,
        OPS_CADENCE_LIVE,
        parseOpsVerdict,
        TURNOVER_MAX_MESSAGES_KEY,
        useOpsWatchStore,
        withTimeout,
      } = await import('@proj-airi/stage-ui/stores/modules/ops-watch')

      const ops = useOpsWatchStore()
      if (!ops.enabled)
        return { skipped: 'the ops track is off' }

      const deadline = budget

      const outcome = await withTimeout(async (signal) => {
        const [
          { useChatSessionStore },
          { useMemoryStore },
          { useImageMemoryStore },
          { useUsageStore },
          { useSessionTurnoverStore },
          { useConsciousnessStore },
          { useModelRolesStore },
          { useTextGeneration },
          { useSelfThoughtStore },
        ] = await Promise.all([
          import('@proj-airi/stage-ui/stores/chat/session-store'),
          import('@proj-airi/stage-ui/stores/memory'),
          import('@proj-airi/stage-ui/stores/image-memory'),
          import('@proj-airi/stage-ui/stores/usage'),
          import('@proj-airi/stage-ui/stores/modules/session-turnover'),
          import('@proj-airi/stage-ui/stores/modules/consciousness'),
          import('@proj-airi/stage-ui/stores/model-roles'),
          import('@proj-airi/stage-ui/composables/text-generation'),
          import('@proj-airi/stage-ui/stores/modules/self-thoughts'),
        ])

        const sessions = useChatSessionStore()
        const memory = useMemoryStore()
        const images = useImageMemoryStore()
        const usage = useUsageStore()
        const turnover = useSessionTurnoverStore()
        const consciousness = useConsciousnessStore()
        const roles = useModelRolesStore()

        const activeMessages = (sessions.activeSessionId ? sessions.getSessionMessagesIfLoaded(sessions.activeSessionId) : undefined) ?? []
        const today = usage.today

        const speechLocalHealthy = await probeSpeech(SPEECH_HEALTH_TIMEOUT_MS)
        const unread = await readQqUnread(QQ_UNREAD_TIMEOUT_MS)

        const snapshot: OpsSnapshot = {
          uptimeMinutes: (now() - startedAt) / 60_000,
          sessions: Object.keys(sessions.sessionMetas ?? {}).length,
          activeSessionMessages: activeMessages.length,
          memories: (memory.entries ?? []).length,
          memoryImages: (images.entries ?? []).length,
          qqUnread: unread.count,
          qqUnreadKnown: unread.known,
          todayTurns: today?.rounds ?? 0,
          todayTokens: today?.totalTokens ?? 0,
          todayCostUsd: today?.costUsd ?? 0,
          lastTurnover: turnover.lastRotatedAt ? new Date(turnover.lastRotatedAt).toLocaleString('zh-CN') : '从没换过',
          speechLocalHealthy,
        }

        const pick = roles.pick('ops', {
          providerId: consciousness.activeProvider,
          model: consciousness.activeModel,
        })
        const providerId = pick.providerId
        const model = pick.model
        if (!providerId || !model)
          return { skipped: 'no model to run the ops check with' } as OpsCheckResult

        const generate = useTextGeneration().generateText({ providerId, model })
        // The deadline's signal, not a fresh never-aborted one: a call that hangs has to
        // be cancellable, otherwise the timeout only stops waiting for it.
        const raw = await generate({
          turns: [{ type: 'user', id: 'ops', content: [{ type: 'text', text: composeOpsPrompt(snapshot) }] }],
        }, signal)

        if (!runGate.isCurrent(mine, Boolean(ops.enabled)))
          return { skipped: runGate.isStopped() ? 'the track was stopped' : !ops.enabled ? 'the ops track is off' : 'superseded' } as OpsCheckResult

        const verdict = parseOpsVerdict(raw)
        const accepted = ops.applyCadence(verdict.cadence)

        const applied: CadenceKey[] = []
        const pending: CadenceKey[] = []

        if (accepted.includes('thoughtsMinGapMs')) {
          const gap = ops.cadence.thoughtsMinGapMs
          if (Number.isFinite(gap) && gap! > 0) {
            const thoughts = useSelfThoughtStore()
            // Replacing the object (not mutating it) is what makes the persisted setting
            // and every reader of `config` see the new gap immediately.
            thoughts.config = { ...thoughts.config, minGapMs: gap! }
            if (thoughts.config.minGapMs === gap)
              applied.push('thoughtsMinGapMs')
            else
              pending.push('thoughtsMinGapMs')
          }
        }

        if (accepted.includes('turnoverMaxMessages')) {
          const wanted = ops.cadence.turnoverMaxMessages
          const written = Number.isFinite(wanted)
            ? applyLocalStorageKnob(TURNOVER_MAX_MESSAGES_KEY, wanted!)
            : false
          // Written and *seen* are different things: the store's `limits` is a computed
          // over the ref that key backs, so reading it back is the only proof it landed.
          const live = written && Number(turnover.limits.maxMessages) === wanted
          if (live)
            applied.push('turnoverMaxMessages')
          else
            pending.push('turnoverMaxMessages')
        }

        // Accepted, stored, and knowingly not on any timer in this build.
        for (const key of accepted) {
          if (OPS_CADENCE_LIVE[key])
            continue
          if (!pending.includes(key))
            pending.push(key)
        }

        ops.appendLog({
          at: now(),
          verdict: verdict.verdict,
          notes: verdict.notes,
          cadence: verdict.cadence,
          applied,
          pending,
        })

        console.info(
          '[ops]',
          verdict.verdict,
          verdict.notes.join(' / ') || 'no notes',
          JSON.stringify(verdict.cadence),
          applied.length ? `applied: ${applied.join(',')}` : 'nothing applied',
          pending.length ? `pending: ${pending.join(',')}` : '',
        )

        return { verdict: verdict.verdict, notes: verdict.notes, cadence: verdict.cadence, applied, pending, snapshot }
      }, deadline)

      if (outcome.timedOut) {
        // Invalidate work that ignores AbortSignal before releasing the lock.
        if (runGate.invalidate(mine))
          running = false
        console.warn('[ops] the check exceeded', deadline, 'ms and was abandoned; the next one will run on schedule')
        return { skipped: 'timed out' }
      }

      return outcome.value
    }
    catch (error) {
      console.warn('[ops] the check did not finish', error)
      return { skipped: String(error) }
    }
    finally {
      if (runGate.owns(mine))
        running = false
    }
  }

  async function probeSpeech(timeoutMs: number): Promise<boolean> {
    try {
      const res = await fetch('http://127.0.0.1:8931/health', { signal: AbortSignal.timeout(timeoutMs) })
      return res.ok
    }
    catch {
      return false
    }
  }

  /**
   * Unread conversations, from the same contract the QQ panel reads. The console token
   * stays in the main process: this only asks the already-authenticated IPC handler.
   */
  async function readQqUnread(timeoutMs: number): Promise<{ count: number, known: boolean }> {
    try {
      const [{ qqBridgeGetConversations }, { getElectronEventaContext }, { defineInvoke }, { sumUnreadCounts, withTimeout }] = await Promise.all([
        import('../../shared/eventa/qq-bridge'),
        import('@proj-airi/electron-vueuse'),
        import('@moeru/eventa'),
        import('@proj-airi/stage-ui/stores/modules/ops-watch'),
      ])

      const invoke = defineInvoke(getElectronEventaContext(), qqBridgeGetConversations)
      const result = await withTimeout(() => invoke(), timeoutMs)

      if (result.timedOut)
        return { count: 0, known: false }

      const payload = result.value
      if (!payload || payload.ok === false)
        return { count: 0, known: false }

      return { count: sumUnreadCounts(payload.conversations ?? []), known: true }
    }
    catch (error) {
      // No bridge in this build, no token in the environment, or the handler threw:
      // all the same fact for the ops model — the number is unknown, not zero.
      console.info('[ops] QQ unread is not readable right now', errorMessageFrom(error))
      return { count: 0, known: false }
    }
  }

  function armTimer(state: { enabled: boolean, effectiveIntervalMs: number }) {
    if (runGate.isStopped())
      return
    armed = state
    if (timer)
      clearInterval(timer)
    timer = undefined

    if (!state.enabled) {
      console.info('[ops] the track is off; no clock is armed')
      return
    }

    const every = state.effectiveIntervalMs
    timer = setInterval(() => void check(), every)
    console.info('[ops] numbers, every', Math.round(every / 60_000), 'min')
  }

  void (async () => {
    try {
      const { OPS_ENABLED_KEY, useOpsWatchStore } = await import('@proj-airi/stage-ui/stores/modules/ops-watch')
      const { watch } = await import('vue')
      if (runGate.isStopped())
        return
      // Read before constructing the useLocalStorage store: its default may immediately
      // write the key, which would otherwise erase the distinction between absent and false.
      const enabledBeforeStore = readSwitch(OPS_ENABLED_KEY)
      const ops = useOpsWatchStore()

      // The track used to run unconditionally. An absent key keeps that behaviour once;
      // a key saying false is a decision someone made, and it stands.
      if (enabledBeforeStore === undefined) {
        ops.enabled = true
        console.info('[ops] the switch had never been set; keeping the track running as before')
      }

      armTimer({ enabled: Boolean(ops.enabled), effectiveIntervalMs: ops.effectiveIntervalMs })

      // The setting is a live control: turning the track on, or changing how often it
      // runs, re-arms the clock instead of waiting for the next restart.
      const stopEnabled = watch(() => Boolean(ops.enabled), enabled => armTimer({
        enabled,
        effectiveIntervalMs: ops.effectiveIntervalMs,
      }))
      const stopInterval = watch(() => ops.effectiveIntervalMs, (ms) => {
        if (armed?.enabled)
          armTimer({ enabled: true, effectiveIntervalMs: ms })
      })

      if (runGate.isStopped()) {
        stopEnabled()
        stopInterval()
        return
      }
      disarm = () => {
        stopEnabled()
        stopInterval()
      }
    }
    catch (error) {
      // No pinia (a bare module import in a test, say): keep the old behaviour with the
      // fallback cadence rather than leaving the track silently absent.
      console.warn('[ops] the setting is not readable; falling back to the configured cadence', error)
      const fallback = Number(options.intervalMs)
      const every = Number.isFinite(fallback) && fallback > 0 ? fallback : 15 * 60_000
      armTimer({ enabled: true, effectiveIntervalMs: every })
    }
  })()

  console.info('[ops] the third track watches numbers on a clock, not the conversation')

  return {
    check,
    stop: () => {
      runGate.stop()
      running = false
      armed = undefined
      if (timer)
        clearInterval(timer)
      timer = undefined
      disarm?.()
      disarm = undefined
    },
    resetClock: () => { startedAt = now() },
  }
}
