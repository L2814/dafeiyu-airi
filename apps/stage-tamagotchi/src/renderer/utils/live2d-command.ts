import type { Live2DContext } from '@proj-airi/stage-ui-live2d'

export interface Live2DCommandStep {
  type: 'expression' | 'motion'
  name: string
  group?: string
  index?: number
  durationSeconds?: number
}

export interface Live2DPerformCommand {
  commandId?: string
  action: 'expression' | 'motion' | 'demo' | 'reset'
  name?: string
  group?: string
  index?: number
  durationSeconds?: number
  mode?: 'expressions' | 'motions' | 'all'
  limit?: number
  steps?: Live2DCommandStep[]
}

const DEFAULT_DEMO_INTERVAL_MS = 1800
const MAX_DEMO_STEPS = 24
const IDLE_CANDIDATES = ['IDLE.motion3.json', 'idle.motion3.json', 'Idle.motion3.json']

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function clampSeconds(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n))
    return fallback
  return Math.min(max, Math.max(min, n))
}

export function listLive2DCatalog(live2d: Live2DContext) {
  const expressions = (live2d.expressions.enabled.value || []).map(item => ({
    name: item.name,
    fileName: item.fileName,
  }))
  const motions = (live2d.motions.enabled.value || []).map(item => ({
    group: item.group,
    fileName: item.fileName,
    index: item.index,
  }))
  return { expressions, motions }
}

export function resolveLive2DExpressionName(live2d: Live2DContext, query?: string): string | undefined {
  const q = String(query || '').trim()
  if (!q)
    return undefined
  const list = live2d.expressions.enabled.value || []
  const lower = q.toLowerCase()
  const strip = (s: string) => s.toLowerCase().replace(/\.exp3\.json$/i, '')

  return (
    list.find(e => e.name === q || e.fileName === q)?.name
    ?? list.find(e => e.name.toLowerCase() === lower || e.fileName.toLowerCase() === lower)?.name
    ?? list.find(e => strip(e.name) === strip(q) || strip(e.fileName) === strip(q))?.name
    ?? list.find(e => e.name.toLowerCase().includes(lower) || e.fileName.toLowerCase().includes(lower))?.name
  )
}

export function resolveLive2DMotionFile(live2d: Live2DContext, query?: string, preferredIndex?: number): string | undefined {
  const q = String(query || '').trim()
  if (!q)
    return undefined
  const list = live2d.motions.enabled.value || []
  const lower = q.toLowerCase()
  const strip = (s: string) => s.toLowerCase().replace(/\.motion3\.json$/i, '')
  const wantIdx = Number.isFinite(Number(preferredIndex)) ? Math.max(0, Math.floor(Number(preferredIndex))) : null
  const idxOk = (idx: number) => wantIdx === null || idx === wantIdx

  return (
    list.find(m => (m.fileName === q || m.group === q) && idxOk(m.index))?.fileName
    ?? list.find(m => (m.fileName.toLowerCase() === lower || m.group.toLowerCase() === lower) && idxOk(m.index))?.fileName
    ?? list.find(m => strip(m.group) === strip(q) && idxOk(m.index))?.fileName
    ?? list.find(m => m.fileName.toLowerCase() === lower || m.group.toLowerCase() === lower)?.fileName
    ?? list.find(m => m.group.toLowerCase().includes(lower) || m.fileName.toLowerCase().includes(lower))?.fileName
  )
}

function resolveIdleFile(live2d: Live2DContext): string | undefined {
  for (const candidate of IDLE_CANDIDATES) {
    if (live2d.motions.resolve(candidate))
      return candidate
  }
  return resolveLive2DMotionFile(live2d, 'IDLE')
}

export function estimateCommandHoldMs(cmd: Live2DPerformCommand): number {
  if (cmd.action === 'reset')
    return 0
  if (cmd.action === 'demo') {
    const count = cmd.steps?.length || Math.min(MAX_DEMO_STEPS, Number(cmd.limit || 12))
    const stepMs = clampSeconds(cmd.durationSeconds, 0.5, 15, DEFAULT_DEMO_INTERVAL_MS / 1000) * 1000
    return Math.min(60_000, count * stepMs + 1500)
  }
  if (cmd.action === 'expression' && cmd.durationSeconds !== undefined && Number(cmd.durationSeconds) === 0)
    return 120_000
  const fallback = cmd.action === 'motion' ? 10 : 15
  return clampSeconds(cmd.durationSeconds, 0.5, 120, fallback) * 1000 + 800
}

/**
 * Executes remote/MCP Live2D commands (`live2d.perform`) against one `Live2DContext`.
 * Deduplicates `commandId` so BroadcastChannel + SSE fan-out never double-plays on one window,
 * and cancels older in-flight demo or timed motion holds when a newer command or reset arrives.
 */
export function createLive2DCommandRunner(live2d: Live2DContext) {
  let disposed = false
  let generation = 0
  let activeHoldUntil = 0
  const seenCommandIds: string[] = []
  const seenSet = new Set<string>()

  function markSeen(commandId?: string): boolean {
    if (!commandId)
      return true
    if (seenSet.has(commandId))
      return false
    seenSet.add(commandId)
    seenCommandIds.push(commandId)
    if (seenCommandIds.length > 64) {
      const oldest = seenCommandIds.shift()
      if (oldest)
        seenSet.delete(oldest)
    }
    return true
  }

  async function restoreIdle() {
    if (disposed)
      return
    await live2d.expressions.resetExecution()
    const idle = resolveIdleFile(live2d)
    if (idle)
      await live2d.motions.execute(idle)
  }

  async function runExpression(name: string | undefined, durationSeconds?: number) {
    const resolved = resolveLive2DExpressionName(live2d, name)
    if (!resolved)
      return false
    const isPersistent = durationSeconds !== undefined && Number(durationSeconds) === 0
    const duration = isPersistent ? 0 : clampSeconds(durationSeconds, 0.5, 120, 15)
    activeHoldUntil = isPersistent ? Number.POSITIVE_INFINITY : Date.now() + duration * 1000
    return await live2d.expressions.execute({
      name: resolved,
      duration,
    })
  }

  async function runMotion(nameOrGroup: string | undefined, index?: number) {
    const resolved = resolveLive2DMotionFile(live2d, nameOrGroup, index)
    if (!resolved)
      return false
    return await live2d.motions.execute(resolved)
  }

  function buildFallbackDemoSteps(cmd: Live2DPerformCommand): Live2DCommandStep[] {
    if (Array.isArray(cmd.steps) && cmd.steps.length > 0)
      return cmd.steps.slice(0, MAX_DEMO_STEPS)

    const limit = Math.max(1, Math.min(MAX_DEMO_STEPS, Math.floor(Number(cmd.limit || MAX_DEMO_STEPS))))
    const intervalSeconds = clampSeconds(cmd.durationSeconds, 0.5, 15, DEFAULT_DEMO_INTERVAL_MS / 1000)
    const mode = cmd.mode === 'expressions' || cmd.mode === 'motions' ? cmd.mode : 'all'
    const steps: Live2DCommandStep[] = []

    if (mode === 'expressions' || mode === 'all') {
      for (const exp of live2d.expressions.enabled.value || []) {
        if (steps.length >= limit)
          break
        steps.push({ type: 'expression', name: exp.name, durationSeconds: intervalSeconds })
      }
    }
    if (mode === 'motions' || mode === 'all') {
      const seenGroups = new Set<string>()
      for (const mot of live2d.motions.enabled.value || []) {
        if (steps.length >= limit)
          break
        if (mot.group.toLowerCase() === 'idle' || seenGroups.has(mot.group))
          continue
        seenGroups.add(mot.group)
        steps.push({ type: 'motion', name: mot.fileName, group: mot.group, index: mot.index, durationSeconds: intervalSeconds })
      }
    }
    return steps
  }

  async function execute(cmd: Live2DPerformCommand): Promise<{ executed: boolean, stepsRun?: number }> {
    if (disposed || !cmd)
      return { executed: false }
    if (!markSeen(cmd.commandId))
      return { executed: false }

    generation += 1
    const token = generation

    if (cmd.action === 'reset') {
      activeHoldUntil = 0
      await restoreIdle()
      return { executed: true }
    }

    if (cmd.action === 'expression') {
      const ok = await runExpression(cmd.name, cmd.durationSeconds)
      if (!ok)
        activeHoldUntil = 0
      return { executed: ok }
    }

    if (cmd.action === 'motion') {
      const targetQuery = cmd.name || cmd.group
      const resolved = resolveLive2DMotionFile(live2d, targetQuery, cmd.index)
      if (!resolved) {
        activeHoldUntil = 0
        return { executed: false }
      }
      const durSec = clampSeconds(cmd.durationSeconds, 0.5, 120, 10)
      const endAt = Date.now() + durSec * 1000
      activeHoldUntil = endAt
      const ok = await live2d.motions.execute(resolved)
      if (!ok) {
        activeHoldUntil = 0
        return { executed: false }
      }
      // Keep repeatable non-IDLE motions refreshed until the requested hold duration elapses
      const isIdle = resolved.toLowerCase().includes('idle')
      if (!isIdle && durSec > 2.2) {
        void (async () => {
          while (!disposed && token === generation && Date.now() < endAt) {
            const sliceMs = Math.min(2200, Math.max(200, endAt - Date.now()))
            await sleep(sliceMs)
            if (disposed || token !== generation)
              return
            if (Date.now() + 300 < endAt)
              await live2d.motions.execute(resolved)
          }
          if (!disposed && token === generation) {
            activeHoldUntil = 0
            await restoreIdle()
          }
        })()
      }
      return { executed: true }
    }

    if (cmd.action === 'demo') {
      const steps = buildFallbackDemoSteps(cmd)
      activeHoldUntil = Date.now() + estimateCommandHoldMs(cmd)
      let ran = 0
      for (const step of steps) {
        if (disposed || token !== generation)
          break
        const waitMs = clampSeconds(step.durationSeconds ?? cmd.durationSeconds, 0.5, 15, DEFAULT_DEMO_INTERVAL_MS / 1000) * 1000
        if (step.type === 'motion') {
          await live2d.expressions.resetExecution()
          if (await runMotion(step.name || step.group, step.index))
            ran += 1
        }
        else {
          if (await runExpression(step.name, waitMs / 1000))
            ran += 1
        }
        await sleep(waitMs)
      }
      if (!disposed && token === generation) {
        activeHoldUntil = 0
        await restoreIdle()
      }
      return { executed: ran > 0, stepsRun: ran }
    }

    return { executed: false }
  }

  function dispose() {
    disposed = true
    generation += 1
    activeHoldUntil = 0
  }

  return {
    execute,
    dispose,
    getActiveHoldUntil: () => activeHoldUntil,
  }
}
