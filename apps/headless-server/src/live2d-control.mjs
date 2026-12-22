/**
 * Runtime state & MCP/HTTP controller for desktop Live2D expressions and motions.
 *
 * The renderer (`opencode.vue` / `index.vue`) owns the Cubism Live2D runtime (`createLive2D()`)
 * and syncs its live registered expressions/motions to headless-server via `POST /live2d/catalog`.
 * Headless MCP (`live2d_perform`) and HTTP (`POST /live2d/perform`) broadcast commands over SSE
 * so both the studio view and desktop mascot play the exact requested expression, motion, or demo.
 */

export const DEFAULT_DEMO_INTERVAL_SECONDS = 1.8
export const MAX_DEMO_STEPS = 24

function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normalizeExpressionList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const name = String(item?.name || '').trim()
    const fileName = String(item?.fileName || '').trim()
    if (!name && !fileName) continue
    const key = name || fileName
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name: name || fileName, fileName: fileName || name })
  }
  return out
}

function normalizeMotionList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const fileName = String(item?.fileName || '').trim()
    const group = String(item?.group || '').trim()
    const index = Number.isFinite(Number(item?.index)) ? Math.max(0, Math.floor(Number(item.index))) : 0
    if (!fileName && !group) continue
    const key = fileName || `${group}:${index}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ group: group || fileName, fileName: fileName || group, index })
  }
  return out
}

export function createLive2dController() {
  const state = {
    synced: false,
    updatedAt: '',
    modelName: '',
    expressions: [],
    motions: [],
    lastCommand: null,
  }

  function updateCatalog(payload = {}) {
    state.synced = true
    state.updatedAt = new Date().toISOString()
    if (payload.modelName !== undefined)
      state.modelName = String(payload.modelName || '').trim()
    if (Array.isArray(payload.expressions))
      state.expressions = normalizeExpressionList(payload.expressions)
    if (Array.isArray(payload.motions))
      state.motions = normalizeMotionList(payload.motions)
    return getState()
  }

  function getState() {
    return {
      synced: state.synced,
      updatedAt: state.updatedAt || null,
      modelName: state.modelName || null,
      expressionsCount: state.expressions.length,
      motionsCount: state.motions.length,
      expressions: state.expressions.slice(),
      motions: state.motions.slice(),
      lastCommand: state.lastCommand ? { ...state.lastCommand } : null,
    }
  }

  function matchExpression(query) {
    const q = String(query || '').trim()
    if (!q) return null
    const lower = q.toLowerCase()
    const strip = s => s.toLowerCase().replace(/\.exp3\.json$/i, '')
    return state.expressions.find(e => e.name === q || e.fileName === q)
      || state.expressions.find(e => e.name.toLowerCase() === lower || e.fileName.toLowerCase() === lower)
      || state.expressions.find(e => strip(e.name) === strip(q) || strip(e.fileName) === strip(q))
      || state.expressions.find(e => e.name.toLowerCase().includes(lower) || e.fileName.toLowerCase().includes(lower))
      || null
  }

  function matchMotion(query, index) {
    const q = String(query || '').trim()
    if (!q) return null
    const lower = q.toLowerCase()
    const strip = s => s.toLowerCase().replace(/\.motion3\.json$/i, '')
    const wantIdx = Number.isFinite(Number(index)) ? Math.max(0, Math.floor(Number(index))) : null
    const matchesIndex = m => (wantIdx === null ? true : m.index === wantIdx)
    return state.motions.find(m => (m.fileName === q || m.group === q) && matchesIndex(m))
      || state.motions.find(m => (m.fileName.toLowerCase() === lower || m.group.toLowerCase() === lower) && matchesIndex(m))
      || state.motions.find(m => strip(m.group) === strip(q) && matchesIndex(m))
      || state.motions.find(m => m.fileName.toLowerCase() === lower || m.group.toLowerCase() === lower)
      || state.motions.find(m => m.group.toLowerCase().includes(lower) || m.fileName.toLowerCase().includes(lower))
      || null
  }

  function buildDemoSteps(args = {}) {
    if (Array.isArray(args.steps) && args.steps.length > 0) {
      return args.steps
        .slice(0, MAX_DEMO_STEPS)
        .map((step) => {
          const type = step?.type === 'motion' ? 'motion' : 'expression'
          const rawName = String(step?.name || step?.group || '').trim()
          if (!rawName) return null
          const durationSeconds = clampNumber(step?.durationSeconds ?? args.durationSeconds, 0.5, 15, DEFAULT_DEMO_INTERVAL_SECONDS)
          if (type === 'expression') {
            const matched = state.synced ? matchExpression(rawName) : null
            return { type, name: matched?.name || rawName, durationSeconds }
          }
          const matched = state.synced ? matchMotion(rawName, step?.index) : null
          return {
            type,
            name: matched?.fileName || rawName,
            group: matched?.group || rawName,
            index: matched?.index ?? (Number.isFinite(Number(step?.index)) ? Number(step.index) : 0),
            durationSeconds,
          }
        })
        .filter(Boolean)
    }

    if (!state.synced) return []
    const mode = args.mode === 'expressions' || args.mode === 'motions' ? args.mode : 'all'
    const limit = Math.max(1, Math.min(MAX_DEMO_STEPS, Math.floor(Number(args.limit || MAX_DEMO_STEPS))))
    const intervalSeconds = clampNumber(args.durationSeconds, 0.5, 15, DEFAULT_DEMO_INTERVAL_SECONDS)
    const steps = []

    if (mode === 'expressions' || mode === 'all') {
      for (const exp of state.expressions) {
        if (steps.length >= limit) break
        steps.push({ type: 'expression', name: exp.name, durationSeconds: intervalSeconds })
      }
    }
    if (mode === 'motions' || mode === 'all') {
      const seenGroups = new Set()
      for (const mot of state.motions) {
        if (steps.length >= limit) break
        const groupLower = mot.group.toLowerCase()
        if (groupLower === 'idle' || seenGroups.has(mot.group)) continue
        seenGroups.add(mot.group)
        steps.push({
          type: 'motion',
          name: mot.fileName,
          group: mot.group,
          index: mot.index,
          durationSeconds: intervalSeconds,
        })
      }
    }
    return steps
  }

  function perform(args = {}, { broadcast } = {}) {
    const action = String(args.action || 'list').trim().toLowerCase()
    if (action === 'list') {
      return { ok: true, action: 'list', ...getState() }
    }

    const commandId = `l2d-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    let event = null

    if (action === 'expression') {
      const targetName = String(args.name || '').trim()
      if (!targetName) throw new Error('live2d_perform(action="expression") 需要 name 参数')
      const matched = state.synced ? matchExpression(targetName) : null
      if (state.synced && state.expressions.length > 0 && !matched) {
        throw new Error(`未找到表情「${targetName}」，可用表情：${state.expressions.map(e => e.name).join('、')}`)
      }
      const rawDur = args.durationSeconds
      const durationSeconds = rawDur !== undefined && rawDur !== null && Number(rawDur) === 0
        ? 0
        : clampNumber(rawDur, 0.5, 120, 15)
      event = {
        type: 'live2d.perform',
        commandId,
        action: 'expression',
        name: matched?.name || targetName,
        durationSeconds,
      }
    }
    else if (action === 'motion') {
      const targetQuery = String(args.name || args.group || '').trim()
      if (!targetQuery) throw new Error('live2d_perform(action="motion") 需要 name 或 group 参数')
      const matched = state.synced ? matchMotion(targetQuery, args.index) : null
      if (state.synced && state.motions.length > 0 && !matched) {
        const groups = [...new Set(state.motions.map(m => m.group))].join('、')
        throw new Error(`未找到动作「${targetQuery}」，可用动作组：${groups}`)
      }
      event = {
        type: 'live2d.perform',
        commandId,
        action: 'motion',
        name: matched?.fileName || targetQuery,
        group: matched?.group || String(args.group || targetQuery),
        index: matched?.index ?? (Number.isFinite(Number(args.index)) ? Number(args.index) : 0),
        durationSeconds: clampNumber(args.durationSeconds, 0.5, 120, 10),
      }
    }
    else if (action === 'demo') {
      const steps = buildDemoSteps(args)
      const intervalSeconds = clampNumber(args.durationSeconds, 0.5, 15, DEFAULT_DEMO_INTERVAL_SECONDS)
      event = {
        type: 'live2d.perform',
        commandId,
        action: 'demo',
        mode: args.mode === 'expressions' || args.mode === 'motions' ? args.mode : 'all',
        limit: clampNumber(args.limit, 1, MAX_DEMO_STEPS, MAX_DEMO_STEPS),
        durationSeconds: intervalSeconds,
        ...(steps.length > 0 ? { steps } : {}),
      }
    }
    else if (action === 'reset') {
      event = {
        type: 'live2d.perform',
        commandId,
        action: 'reset',
      }
    }
    else {
      throw new Error(`Unsupported live2d_perform action: ${action}`)
    }

    state.lastCommand = { ...event, issuedAt: new Date().toISOString() }
    broadcast?.(null, event)
    return {
      ok: true,
      dispatched: true,
      synced: state.synced,
      command: event,
    }
  }

  return {
    updateCatalog,
    getState,
    perform,
  }
}
