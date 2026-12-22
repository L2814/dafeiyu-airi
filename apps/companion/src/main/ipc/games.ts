import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { QqFarmControl } from '../qq/qq-onebot'
import { brainJson, brainPost, probeTcpPort } from './brain'
import { STARDEW_BOARD_DIR, STARDEW_GOALS_FILE, readJsonFile, writeJsonAtomic } from './storage'
import { errorMessage, type IpcApi } from './types'

/**
 * Game-center channels and the Stardew farm-control adapter injected into the
 * QQ OneBot service. Game lifecycle is owned by the brain's game orchestrator
 * (`/games/up|down|status`); the desktop shell only needs to launch SMAPI
 * directly when the user clicks "启动游戏" from the panel, and to expose the
 * executor's goal board to QQ farm commands.
 */

const STARDEW_MCP_PORT = 18080
const GAME_DIR = 'E:\\Steam\\steamapps\\common\\Stardew Valley'
const SMAPI_EXE = 'StardewModdingAPI.exe'

interface StardewLaunchResult {
  ok: boolean
  launched: boolean
  alreadyRunning: boolean
  mcpReady: boolean
  port: number
  error?: string
}

interface StardewCloseResult {
  ok: boolean
  matched: number
  graceful: boolean
  forced: boolean
  error?: string
}

interface GameCenterStatus {
  stardew: { mcpPortListening: boolean, mcpReady: boolean }
  executor: { model: string, models: string[], plannerModel: string, plannerModels: string[] }
  supportedGames: Array<{ id: string, name: string, status: 'available' | 'planned' }>
}

interface FarmGoal {
  id: string
  title: string
  area?: string
  priority?: string
  status?: string
  createdAt?: number
  updatedAt?: number
  [key: string]: unknown
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Accepts both the array form and the `{ goals: [...] }` wrapper the executor writes. */
function readGoalsRaw(): { wrapper: boolean, goals: FarmGoal[] } {
  const raw = readJsonFile<any>(STARDEW_GOALS_FILE, [])
  if (Array.isArray(raw)) return { wrapper: false, goals: raw as FarmGoal[] }
  if (raw && Array.isArray(raw.goals)) return { wrapper: true, goals: raw.goals as FarmGoal[] }
  return { wrapper: false, goals: [] }
}

function writeGoalsRaw(wrapper: boolean, goals: FarmGoal[]): void {
  const raw = readJsonFile<any>(STARDEW_GOALS_FILE, [])
  if (wrapper && raw && !Array.isArray(raw) && Array.isArray(raw.goals)) {
    writeJsonAtomic(STARDEW_GOALS_FILE, { ...raw, goals })
  }
  else if (!wrapper && Array.isArray(raw)) {
    writeJsonAtomic(STARDEW_GOALS_FILE, goals)
  }
  else {
    writeJsonAtomic(STARDEW_GOALS_FILE, goals)
  }
}

function activeGoals(goals: FarmGoal[], limit = 5): FarmGoal[] {
  const rank: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 }
  return goals
    .filter(goal => goal && !['done', 'completed', 'cancelled', 'canceled', 'archived', 'paused'].includes(String(goal.status ?? '')))
    .sort((a, b) => (rank[String(a.priority ?? 'normal')] ?? 9) - (rank[String(b.priority ?? 'normal')] ?? 9))
    .slice(0, limit)
}

function newGoalId(): string {
  return `g-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function findStringArray(node: unknown, key: string, depth = 0): string[] | undefined {
  if (!node || typeof node !== 'object' || depth > 4) return undefined
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findStringArray(item, key, depth + 1)
      if (found) return found
    }
    return undefined
  }
  const record = node as Record<string, unknown>
  const value = record[key]
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value as string[]
  for (const value of Object.values(record)) {
    const found = findStringArray(value, key, depth + 1)
    if (found) return found
  }
  return undefined
}

function findString(node: unknown, key: string, depth = 0): string | undefined {
  if (!node || typeof node !== 'object' || depth > 4) return undefined
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findString(item, key, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  const record = node as Record<string, unknown>
  const value = record[key]
  if (typeof value === 'string' && value) return value
  for (const value of Object.values(record)) {
    const found = findString(value, key, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

interface StardewStepState {
  running: boolean
  steps: Record<string, boolean>
  detail: string
}

/** Pull the Stardew entry out of the brain game-orchestrator status payload. */
function extractStardewStatus(data: any): StardewStepState {
  const container = data?.games && typeof data.games === 'object' ? data.games : data
  const entry = container?.stardew
  if (!entry || typeof entry !== 'object') return { running: false, steps: {}, detail: 'brain 未返回星露谷状态' }
  const steps: Record<string, boolean> = {}
  const rawSteps = entry.steps && typeof entry.steps === 'object' ? entry.steps : {}
  for (const [key, value] of Object.entries(rawSteps)) {
    if (typeof value === 'boolean') steps[key] = value
    else if (value && typeof value === 'object' && typeof (value as any).ok === 'boolean') steps[key] = (value as any).ok
  }
  return {
    running: entry.running === true,
    steps,
    detail: typeof entry.note === 'string' ? entry.note : '',
  }
}

async function fetchGameCenterStatus(): Promise<GameCenterStatus> {
  const portListening = await probeTcpPort(STARDEW_MCP_PORT)
  let stardew: GameCenterStatus['stardew'] = { mcpPortListening: portListening, mcpReady: portListening }
  let executor: GameCenterStatus['executor'] = { model: '', models: [], plannerModel: '', plannerModels: [] }
  try {
    const data = await brainJson<any>('/games/status', { timeoutMs: 5000 })
    const stardewStatus = extractStardewStatus(data)
    const bridgeStep = stardewStatus.steps.bridge === true
      || stardewStatus.steps.mcp === true
      || stardewStatus.steps.game === true
    stardew = { mcpPortListening: portListening, mcpReady: portListening && (bridgeStep || stardewStatus.running) }
  }
  catch { /* keep the TCP-only view */ }
  try {
    const fleet = await brainJson<any>('/fleet/status', { timeoutMs: 4000 })
    const models = findStringArray(fleet, 'models')
    const model = findString(fleet, 'model')
    if (models || model) {
      executor = {
        model: model ?? '',
        models: models ?? (model ? [model] : []),
        plannerModel: findString(fleet, 'plannerModel') ?? '',
        plannerModels: findStringArray(fleet, 'plannerModels') ?? [],
      }
    }
  }
  catch { /* fleet status is informational */ }
  return {
    stardew,
    executor,
    supportedGames: [
      { id: 'stardew', name: '星露谷物语', status: 'available' },
      { id: 'rimworld', name: '环世界', status: 'available' },
      { id: 'factorio', name: '异星工厂', status: 'available' },
    ],
  }
}

function describeStardewStatus(state: StardewStepState): string {
  const parts = [
    `运行=${state.running ? '是' : '否'}`,
    `游戏=${state.steps.game ? '✓' : '✗'}`,
    `MCP桥=${state.steps.bridge || state.steps.mcp ? '✓' : '✗'}`,
    `存档=${state.steps.save ? '✓' : '✗'}`,
    `执行器=${state.steps.executor ? '✓' : '✗'}`,
  ]
  return parts.join(' / ') + (state.detail ? `\n${state.detail}` : '')
}

function loadStardewStatus(): Promise<StardewStepState> {
  return brainJson<any>('/games/status', { timeoutMs: 5000 }).then(extractStardewStatus)
}

/**
 * Farm-control implementation handed to the QQ service. `qq-onebot.ts` calls
 * `call(tool, args)`; `text` is dropped straight into a QQ reply.
 */
export function createCompanionFarmControl(): QqFarmControl {
  return {
    call: async (tool, args) => {
      try {
        switch (tool) {
          case 'status': {
            const state = await loadStardewStatus()
            return { ok: true, text: `星露谷：${describeStardewStatus(state)}` }
          }
          case 'play': {
            const result = await brainPost<any>('/games/up', { game: 'stardew' }, 120000)
            return { ok: result?.ok !== false, text: `开始星露谷：${result?.ok !== false ? '已下发启动（要等一会儿切到标题/读档）' : String(result?.error ?? '启动失败')}` }
          }
          case 'stop':
          case 'close_game': {
            const result = await brainPost<any>('/games/down', { game: 'stardew' }, 60000)
            return { ok: result?.ok !== false, text: `关闭星露谷：${result?.ok !== false ? '已下线游戏、MCP 桥与执行器' : String(result?.error ?? '关闭失败')}` }
          }
          case 'goals_list': {
            const { goals } = readGoalsRaw()
            const active = activeGoals(goals, 8)
            if (active.length === 0) return { ok: true, text: '星露谷目标板里没有进行中的目标。' }
            const lines = active.map((goal, index) => `${index + 1}. [${goal.priority ?? 'normal'}] ${goal.title}${goal.area ? `（${goal.area}）` : ''} · ${goal.status ?? 'open'}`)
            return { ok: true, text: `星露谷进行中目标（${active.length}）：\n${lines.join('\n')}` }
          }
          case 'goal_add': {
            const title = String((args as any)?.title ?? '').trim()
            if (!title) return { ok: false, text: '缺少目标标题' }
            const { wrapper, goals } = readGoalsRaw()
            const now = Date.now()
            const goal: FarmGoal = {
              id: newGoalId(),
              title,
              area: typeof (args as any)?.area === 'string' ? (args as any).area : '综合',
              priority: ['urgent', 'high', 'normal', 'low'].includes(String((args as any)?.priority)) ? (args as any).priority : 'normal',
              status: 'open',
              createdAt: now,
              updatedAt: now,
            }
            if (typeof (args as any)?.detail === 'string') goal.detail = (args as any).detail
            goals.push(goal)
            writeGoalsRaw(wrapper, goals)
            return { ok: true, text: `已加入星露谷目标：${title}（${goal.id}）` }
          }
          case 'goal_update': {
            const id = String((args as any)?.id ?? '')
            if (!id) return { ok: false, text: '缺少目标 id' }
            const { wrapper, goals } = readGoalsRaw()
            const goal = goals.find(item => String(item?.id) === id)
            if (!goal) return { ok: false, text: `找不到目标：${id}` }
            for (const key of ['title', 'status', 'priority', 'area', 'notes', 'blockedReason'] as const) {
              if ((args as any)?.[key] !== undefined) (goal as any)[key] = (args as any)[key]
            }
            if (typeof (args as any)?.detail === 'string') goal.detail = (args as any).detail
            goal.updatedAt = Date.now()
            writeGoalsRaw(wrapper, goals)
            return { ok: true, text: `已更新星露谷目标：${String(goal.title)}（状态 ${String(goal.status ?? 'open')}）` }
          }
          case 'cache_stats':
            return { ok: false, text: 'cache_stats 需要星露谷执行器进程内的 session 数据（usage/cacheTurns），桌面壳读不到；请在执行器侧查看。' }
          default:
            return { ok: false, text: `未知农场指令：${tool}` }
        }
      }
      catch (error) {
        return { ok: false, text: `农场指令执行失败：${errorMessage(error)}` }
      }
    },
  }
}

export function registerGames(api: IpcApi) {
  api.on('eventa:invoke:electron:stardew:launch', async (): Promise<StardewLaunchResult> => {
    const portOpen = await probeTcpPort(STARDEW_MCP_PORT)
    if (portOpen) return { ok: true, launched: false, alreadyRunning: true, mcpReady: true, port: STARDEW_MCP_PORT }
    const exe = join(GAME_DIR, SMAPI_EXE)
    if (!existsSync(exe)) {
      return { ok: false, launched: false, alreadyRunning: false, mcpReady: false, port: STARDEW_MCP_PORT, error: `未找到 ${exe}` }
    }
    try {
      // detached must stay false: DETACHED_PROCESS makes SMAPI die on Console.Title.
      const child = spawn(exe, [], { cwd: GAME_DIR, detached: false, stdio: 'ignore', windowsHide: false })
      child.unref()
    }
    catch (error) {
      return { ok: false, launched: false, alreadyRunning: false, mcpReady: false, port: STARDEW_MCP_PORT, error: errorMessage(error) }
    }
    const deadline = Date.now() + 25000
    while (Date.now() < deadline) {
      if (await probeTcpPort(STARDEW_MCP_PORT, '127.0.0.1', 500)) {
        return { ok: true, launched: true, alreadyRunning: false, mcpReady: true, port: STARDEW_MCP_PORT }
      }
      await sleep(1000)
    }
    return {
      ok: true,
      launched: true,
      alreadyRunning: false,
      mcpReady: false,
      port: STARDEW_MCP_PORT,
      error: 'SMAPI 已启动，但 25 秒内 18080 MCP 桥未就绪（可能仍在载入存档）',
    }
  })

  api.on('eventa:invoke:electron:stardew:close', async (): Promise<StardewCloseResult> => {
    try {
      const result = await brainPost<any>('/games/down', { game: 'stardew' }, 60000)
      return {
        ok: result?.ok !== false,
        matched: result?.ok === false ? 0 : 1,
        graceful: result?.ok !== false,
        forced: false,
        error: result?.ok === false ? String(result?.error ?? '关闭失败') : undefined,
      }
    }
    catch (error) {
      return { ok: false, matched: 0, graceful: false, forced: false, error: errorMessage(error) }
    }
  })

  api.on('eventa:invoke:electron:games:get-status', async (): Promise<GameCenterStatus> => {
    return fetchGameCenterStatus()
  })

  api.on('eventa:invoke:electron:games:set-executor-model', async (payload: any) => {
    // The brain owns executor configuration; no HTTP route exists to persist a
    // model choice, so report the live status instead of pretending it changed.
    const role = payload?.role === 'planner' ? 'planner' : 'executor'
    const model = typeof payload?.model === 'string' ? payload.model : ''
    console.warn(`[companion] set-executor-model 暂未持久化：role=${role} model=${model}（brain 无对应 HTTP 路由）`)
    return fetchGameCenterStatus()
  })
}

export { STARDEW_BOARD_DIR }
