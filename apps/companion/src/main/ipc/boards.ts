import { join } from 'node:path'
import { airiProfileDir, readJsonFile, writeJsonAtomic } from './storage'
import { errorMessage, type IpcApi } from './types'

/**
 * Goals / tasks / model-roles boards. These were plain JSON files under the
 * AIRI userData directory in the old shell; the renderer reads and edits them
 * through the same eventa channels, so the companion host owns the file logic.
 */

type GoalStatus = 'open' | 'started' | 'blocked' | 'paused' | 'done' | 'cancelled' | 'archived'
type GoalPriority = 'urgent' | 'high' | 'normal' | 'low'
type GoalOwner = 'desktop' | 'qq' | 'executor' | 'owner'
type ReceiptStatus = 'started' | 'partial' | 'blocked' | 'done' | 'failed'

interface AgentGoal {
  id: string
  title: string
  detail?: string
  area?: string
  status: GoalStatus
  priority: GoalPriority
  owner: GoalOwner
  acceptance?: string[]
  notes?: string
  createdAt: number
  updatedAt: number
  rounds?: number
  blockedReason?: string
}

interface AgentGoalReceipt {
  id: string
  status: ReceiptStatus
  evidence?: string
  at: number
}

interface GoalsBoard {
  version: number
  goals: AgentGoal[]
  receipts: AgentGoalReceipt[]
}

type TaskStatus = 'pending' | 'running' | 'blocked' | 'done' | 'cancelled'
type TaskOwner = 'desktop' | 'qq' | 'executor' | 'owner'

interface AgentTask {
  id: string
  title: string
  detail?: string
  status: TaskStatus
  owner: TaskOwner
  currentStep?: string
  steps?: string[]
  doneSteps?: number
  notes?: string
  createdAt: number
  updatedAt: number
  finishedAt?: number
}

type ModelRole = 'surface' | 'deep' | 'reflection' | 'memoryWrite' | 'ops'

interface ModelBinding {
  provider?: string
  model: string
  applyToQQ?: boolean
  applyToExecutor?: boolean
}

type ModelRoles = Partial<Record<ModelRole, ModelBinding>>

const GOAL_STATUSES: GoalStatus[] = ['open', 'started', 'blocked', 'paused', 'done', 'cancelled', 'archived']
const GOAL_PRIORITIES: GoalPriority[] = ['urgent', 'high', 'normal', 'low']
const GOAL_OWNERS: GoalOwner[] = ['desktop', 'qq', 'executor', 'owner']
const RECEIPT_STATUSES: ReceiptStatus[] = ['started', 'partial', 'blocked', 'done', 'failed']
const MAX_RECEIPTS = 200

const TASK_STATUSES: TaskStatus[] = ['pending', 'running', 'blocked', 'done', 'cancelled']
const TASK_OWNERS: TaskOwner[] = ['desktop', 'qq', 'executor', 'owner']
const MAX_TASKS = 300

const MODEL_ROLES: ModelRole[] = ['surface', 'deep', 'reflection', 'memoryWrite', 'ops']
const ROLES_VERSION = 1

function goalsFile(): string {
  return join(airiProfileDir(), 'goals-board.json')
}

function tasksFile(): string {
  return join(airiProfileDir(), 'tasks-board.json')
}

function rolesFile(): string {
  return join(airiProfileDir(), 'model-roles.json')
}

function readGoals(): GoalsBoard {
  const board = readJsonFile<Partial<GoalsBoard>>(goalsFile(), {})
  return {
    version: Number(board?.version) || 1,
    goals: Array.isArray(board?.goals) ? board!.goals! : [],
    receipts: Array.isArray(board?.receipts) ? board!.receipts! : [],
  }
}

function readTasks(): { version: number, tasks: AgentTask[] } {
  const board = readJsonFile<{ version?: number, tasks?: AgentTask[] }>(tasksFile(), {})
  return {
    version: Number(board?.version) || 1,
    tasks: Array.isArray(board?.tasks) ? board.tasks! : [],
  }
}

function newGoalId(): string {
  return `g-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function newReceiptId(): string {
  return `r-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function newTaskId(): string {
  return `t-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.map(item => String(item ?? '').trim()).filter(Boolean)
  return items.length > 0 ? items : undefined
}

function normalizeGoal(raw: any, fallback: Partial<AgentGoal> = {}): AgentGoal {
  const now = Date.now()
  const status = GOAL_STATUSES.includes(raw?.status) ? raw.status as GoalStatus : fallback.status ?? 'open'
  const priority = GOAL_PRIORITIES.includes(raw?.priority) ? raw.priority as GoalPriority : fallback.priority ?? 'normal'
  const owner = GOAL_OWNERS.includes(raw?.owner) ? raw.owner as GoalOwner : fallback.owner ?? 'desktop'
  return {
    id: String(raw?.id || fallback.id || newGoalId()),
    title: String(raw?.title ?? fallback.title ?? '未命名目标'),
    detail: raw?.detail ?? fallback.detail,
    area: raw?.area ?? fallback.area,
    status,
    priority,
    owner,
    acceptance: stringList(raw?.acceptance) ?? fallback.acceptance,
    notes: raw?.notes ?? fallback.notes,
    createdAt: Number(raw?.createdAt) || fallback.createdAt || now,
    updatedAt: Number(raw?.updatedAt) || now,
    rounds: Number.isFinite(Number(raw?.rounds)) ? Number(raw.rounds) : fallback.rounds,
    blockedReason: raw?.blockedReason ?? fallback.blockedReason,
  }
}

function statusFromReceipt(status: ReceiptStatus): GoalStatus {
  if (status === 'started' || status === 'partial') return 'started'
  if (status === 'blocked' || status === 'failed') return 'blocked'
  if (status === 'done') return 'done'
  return 'started'
}

export function registerBoards(api: IpcApi) {
  // --- goals --------------------------------------------------------------
  api.on('eventa:invoke:electron:goals:list', async (payload: any) => {
    const goals = readGoals().goals.map(goal => normalizeGoal(goal))
    const status = typeof payload?.status === 'string' ? payload.status : undefined
    if (!status || status === 'all') return { goals }
    return { goals: goals.filter(goal => goal.status === status) }
  })

  api.on('eventa:invoke:electron:goals:add', async (payload: any) => {
    const title = String(payload?.title ?? '').trim()
    if (!title) throw new Error('目标标题不能为空')
    const board = readGoals()
    const now = Date.now()
    const goal = normalizeGoal(
      {
        ...payload,
        title,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      },
      { title, status: 'open', createdAt: now, updatedAt: now },
    )
    board.goals.push(goal)
    writeJsonAtomic(goalsFile(), board)
    return goal
  })

  api.on('eventa:invoke:electron:goals:update', async (payload: any) => {
    const id = String(payload?.id ?? '')
    if (!id) throw new Error('缺少目标 id')
    const board = readGoals()
    const index = board.goals.findIndex(goal => String(goal?.id) === id)
    if (index < 0) throw new Error(`目标不存在：${id}`)
    const current = normalizeGoal(board.goals[index])
    const patch = payload?.patch && typeof payload.patch === 'object' ? payload.patch : {}
    const next: AgentGoal = { ...current, updatedAt: Date.now() }
    if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim()
    if (typeof patch.detail === 'string') next.detail = patch.detail
    if (typeof patch.area === 'string') next.area = patch.area
    if (typeof patch.notes === 'string') next.notes = patch.notes
    if (typeof patch.blockedReason === 'string') next.blockedReason = patch.blockedReason
    if (Number.isFinite(Number(patch.rounds))) next.rounds = Number(patch.rounds)
    if (patch.status !== undefined) {
      if (!GOAL_STATUSES.includes(patch.status)) throw new Error(`无效目标状态：${String(patch.status)}`)
      next.status = patch.status as GoalStatus
    }
    if (patch.priority !== undefined) {
      if (!GOAL_PRIORITIES.includes(patch.priority)) throw new Error(`无效优先级：${String(patch.priority)}`)
      next.priority = patch.priority as GoalPriority
    }
    if (patch.owner !== undefined) {
      if (!GOAL_OWNERS.includes(patch.owner)) throw new Error(`无效 owner：${String(patch.owner)}`)
      next.owner = patch.owner as GoalOwner
    }
    if (patch.acceptance !== undefined) next.acceptance = stringList(patch.acceptance) ?? []
    board.goals[index] = next
    writeJsonAtomic(goalsFile(), board)
    return next
  })

  api.on('eventa:invoke:electron:goals:report', async (payload: any) => {
    const id = String(payload?.id ?? '')
    if (!id) throw new Error('缺少目标 id')
    if (!RECEIPT_STATUSES.includes(payload?.status)) throw new Error(`无效回执状态：${String(payload?.status)}`)
    const board = readGoals()
    const index = board.goals.findIndex(goal => String(goal?.id) === id)
    if (index < 0) throw new Error(`目标不存在：${id}`)
    const receipt: AgentGoalReceipt = {
      id: newReceiptId(),
      status: payload.status as ReceiptStatus,
      evidence: typeof payload.evidence === 'string' ? payload.evidence : undefined,
      at: Date.now(),
    }
    board.receipts.push(receipt)
    if (board.receipts.length > MAX_RECEIPTS) board.receipts = board.receipts.slice(-MAX_RECEIPTS)
    const goal = normalizeGoal(board.goals[index])
    goal.status = statusFromReceipt(receipt.status)
    goal.updatedAt = receipt.at
    board.goals[index] = goal
    writeJsonAtomic(goalsFile(), board)
    return { goal, receipt }
  })

  // --- tasks --------------------------------------------------------------
  api.on('eventa:invoke:electron:tasks:list', async (payload: any) => {
    const tasks = readTasks().tasks.filter(task => task && typeof task === 'object')
    const status = typeof payload?.status === 'string' ? payload.status : undefined
    if (!status || status === 'all') return { tasks }
    return { tasks: tasks.filter(task => task.status === status) }
  })

  api.on('eventa:invoke:electron:tasks:add', async (payload: any) => {
    const title = String(payload?.title ?? '').trim()
    if (!title) throw new Error('任务标题不能为空')
    const board = readTasks()
    if (board.tasks.length >= MAX_TASKS) throw new Error(`任务板已满（最多 ${MAX_TASKS} 条）`)
    const now = Date.now()
    const owner = TASK_OWNERS.includes(payload?.owner) ? payload.owner as TaskOwner : 'desktop'
    const task: AgentTask = {
      id: String(payload?.id ?? newTaskId()),
      title,
      detail: typeof payload?.detail === 'string' ? payload.detail : undefined,
      status: 'pending',
      owner,
      steps: stringList(payload?.steps),
      doneSteps: 0,
      createdAt: now,
      updatedAt: now,
    }
    board.tasks.push(task)
    writeJsonAtomic(tasksFile(), board)
    return task
  })

  api.on('eventa:invoke:electron:tasks:update', async (payload: any) => {
    const id = String(payload?.id ?? '')
    if (!id) throw new Error('缺少任务 id')
    const board = readTasks()
    const index = board.tasks.findIndex(task => String(task?.id) === id)
    if (index < 0) throw new Error(`任务不存在：${id}`)
    const patch = payload?.patch && typeof payload.patch === 'object' ? payload.patch : {}
    const task: AgentTask = { ...board.tasks[index] }
    if (typeof patch.title === 'string' && patch.title.trim()) task.title = patch.title.trim()
    if (typeof patch.detail === 'string') task.detail = patch.detail
    if (typeof patch.currentStep === 'string') task.currentStep = patch.currentStep
    if (typeof patch.notes === 'string') task.notes = patch.notes
    if (patch.steps !== undefined) task.steps = stringList(patch.steps) ?? []
    if (Number.isFinite(Number(patch.doneSteps))) task.doneSteps = Number(patch.doneSteps)
    if (patch.owner !== undefined) {
      if (!TASK_OWNERS.includes(patch.owner)) throw new Error(`无效 owner：${String(patch.owner)}`)
      task.owner = patch.owner as TaskOwner
    }
    if (patch.status !== undefined) {
      if (!TASK_STATUSES.includes(patch.status)) throw new Error(`无效任务状态：${String(patch.status)}`)
      task.status = patch.status as TaskStatus
      task.finishedAt = task.status === 'done' || task.status === 'cancelled' ? Date.now() : undefined
    }
    task.updatedAt = Date.now()
    board.tasks[index] = task
    writeJsonAtomic(tasksFile(), board)
    return task
  })

  // --- model roles --------------------------------------------------------
  const readRoles = (): ModelRoles => {
    const file = readJsonFile<{ version?: number, roles?: ModelRoles }>(rolesFile(), {})
    const roles: ModelRoles = {}
    for (const role of MODEL_ROLES) {
      const binding = file?.roles?.[role]
      if (binding && typeof binding.model === 'string' && binding.model.trim()) {
        roles[role] = {
          provider: typeof binding.provider === 'string' ? binding.provider : undefined,
          model: binding.model.trim(),
          applyToQQ: binding.applyToQQ === true,
          applyToExecutor: binding.applyToExecutor === true,
        }
      }
    }
    return roles
  }

  api.on('eventa:invoke:electron:model-roles:list', async () => {
    return { roles: readRoles() }
  })

  api.on('eventa:invoke:electron:model-roles:set', async (payload: any) => {
    const role = payload?.role
    if (!MODEL_ROLES.includes(role)) throw new Error(`无效角色：${String(role)}`)
    const roles = readRoles()
    if (payload?.binding === null || payload?.binding === undefined) {
      delete roles[role as ModelRole]
    }
    else {
      const binding = payload.binding
      const model = typeof binding?.model === 'string' ? binding.model.trim() : ''
      if (!model) throw new Error('模型名不能为空')
      roles[role as ModelRole] = {
        provider: typeof binding?.provider === 'string' && binding.provider ? binding.provider : undefined,
        model,
        applyToQQ: binding?.applyToQQ === true,
        applyToExecutor: binding?.applyToExecutor === true,
      }
    }
    writeJsonAtomic(rolesFile(), { version: ROLES_VERSION, roles })
    return { roles }
  })
}
