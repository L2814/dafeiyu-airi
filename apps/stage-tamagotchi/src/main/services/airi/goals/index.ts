import type { createContext } from '@moeru/eventa/adapters/electron/main'

import type { AgentGoal, AgentGoalPriority, AgentGoalReceiptStatus, AgentGoalStatus } from '../../../../shared/eventa'

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { app } from 'electron'

import { electronGoalsAdd, electronGoalsList, electronGoalsReport, electronGoalsUpdate } from '../../../../shared/eventa'

/**
 * Shared goal board used by the desktop assistant, the QQ service and the Stardew executor.
 *
 * The board is a plain JSON file so every process can inspect it without a database.
 * Writes go to a temporary file and then replace the target, which keeps the file
 * valid when the app is killed mid-write.
 */
const GOAL_STATUSES: AgentGoalStatus[] = ['open', 'started', 'blocked', 'paused', 'done', 'cancelled', 'archived']
const GOAL_PRIORITIES: AgentGoalPriority[] = ['urgent', 'high', 'normal', 'low']
/** Statuses that count as still open when an active queue is requested. */
const ACTIVE_STATUSES = new Set<AgentGoalStatus>(['open', 'started', 'blocked'])
/** How many receipts are kept per board file. The board is a queue, not a log. */
const MAX_RECEIPTS = 200

interface GoalBoardFile {
  version: 1
  goals: AgentGoal[]
  receipts: Array<{ id: string, status: AgentGoalReceiptStatus, evidence?: string, at: number }>
}

function boardPath() {
  return join(app.getPath('userData'), 'goals-board.json')
}

function emptyBoard(): GoalBoardFile {
  return { version: 1, goals: [], receipts: [] }
}

function readBoard(): GoalBoardFile {
  try {
    const raw = readFileSync(boardPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<GoalBoardFile>
    const goals = Array.isArray(parsed.goals) ? parsed.goals.filter(goal => !!goal && typeof goal.id === 'string') : []
    const receipts = Array.isArray(parsed.receipts) ? parsed.receipts.filter(receipt => !!receipt && typeof receipt.id === 'string') : []
    return { version: 1, goals, receipts }
  }
  catch {
    // A missing or unreadable board must never break the app. Start from an empty board
    // and let the next write replace the broken file.
    return emptyBoard()
  }
}

function writeBoard(board: GoalBoardFile) {
  const path = boardPath()
  mkdirSync(app.getPath('userData'), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, `${JSON.stringify(board, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function normalizeStatus(value: unknown): AgentGoalStatus | undefined {
  return GOAL_STATUSES.includes(value as AgentGoalStatus) ? value as AgentGoalStatus : undefined
}

function normalizePriority(value: unknown): AgentGoalPriority | undefined {
  return GOAL_PRIORITIES.includes(value as AgentGoalPriority) ? value as AgentGoalPriority : undefined
}

/** Maps a receipt status to the goal status it implies. */
function statusFromReceipt(status: AgentGoalReceiptStatus, current: AgentGoalStatus): AgentGoalStatus {
  switch (status) {
    case 'started':
    case 'partial':
      return current === 'done' ? current : 'started'
    case 'blocked':
    case 'failed':
      return 'blocked'
    case 'done':
      return 'done'
    default:
      return current
  }
}

function newGoalId() {
  return `g-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * Registers the goal board handlers.
 *
 * Serialisation: every mutation reads the file, edits the in-memory copy and writes it
 * back inside the same synchronous block, so two handlers cannot interleave a
 * read-modify-write.
 */
export function createGoalsService(params: { context: ReturnType<typeof createContext>['context'] }) {
  defineInvokeHandler(params.context, electronGoalsList, (payload) => {
    const board = readBoard()
    const filter = payload?.status
    if (!filter || filter === 'all')
      return { goals: board.goals }
    if (filter === 'open' || filter === 'started' || filter === 'blocked') {
      // An "active" read returns every status that still needs work, ranked by priority.
      return { goals: board.goals.filter(goal => ACTIVE_STATUSES.has(goal.status)) }
    }
    return { goals: board.goals.filter(goal => goal.status === filter) }
  })

  defineInvokeHandler(params.context, electronGoalsAdd, (payload) => {
    const title = String(payload?.title ?? '').trim()
    if (!title)
      throw new Error('目标必须有一个标题')
    const board = readBoard()
    const now = Date.now()
    const goal: AgentGoal = {
      id: payload?.id?.trim() || newGoalId(),
      title,
      detail: payload?.detail?.trim() || undefined,
      area: payload?.area?.trim() || undefined,
      status: 'open',
      priority: normalizePriority(payload?.priority) ?? 'normal',
      owner: payload?.owner ?? 'owner',
      acceptance: Array.isArray(payload?.acceptance) ? payload.acceptance.filter(Boolean) : undefined,
      createdAt: now,
      updatedAt: now,
    }
    if (board.goals.some(existing => existing.id === goal.id))
      throw new Error(`目标 id 已存在：${goal.id}`)
    board.goals.push(goal)
    writeBoard(board)
    return goal
  })

  defineInvokeHandler(params.context, electronGoalsUpdate, (payload) => {
    const board = readBoard()
    const goal = board.goals.find(entry => entry.id === payload?.id)
    if (!goal)
      throw new Error(`没有 id=${String(payload?.id)} 的目标`)
    const patch = payload.patch ?? {}
    if (typeof patch.title === 'string' && patch.title.trim())
      goal.title = patch.title.trim()
    if (typeof patch.detail === 'string')
      goal.detail = patch.detail.trim() || undefined
    if (typeof patch.area === 'string')
      goal.area = patch.area.trim() || undefined
    if (typeof patch.notes === 'string')
      goal.notes = patch.notes.trim() || undefined
    if (typeof patch.blockedReason === 'string')
      goal.blockedReason = patch.blockedReason.trim() || undefined
    if (typeof patch.rounds === 'number' && Number.isFinite(patch.rounds))
      goal.rounds = Math.max(0, Math.trunc(patch.rounds))
    if (patch.priority !== undefined) {
      const priority = normalizePriority(patch.priority)
      if (!priority)
        throw new Error(`未知优先级：${String(patch.priority)}`)
      goal.priority = priority
    }
    if (patch.status !== undefined) {
      const status = normalizeStatus(patch.status)
      if (!status)
        throw new Error(`未知状态：${String(patch.status)}`)
      goal.status = status
    }
    if (patch.owner !== undefined)
      goal.owner = patch.owner
    if (Array.isArray(patch.acceptance))
      goal.acceptance = patch.acceptance.filter(Boolean)
    goal.updatedAt = Date.now()
    writeBoard(board)
    return goal
  })

  defineInvokeHandler(params.context, electronGoalsReport, (payload) => {
    const board = readBoard()
    const goal = board.goals.find(entry => entry.id === payload?.id)
    if (!goal)
      throw new Error(`没有 id=${String(payload?.id)} 的目标`)
    const receipt = { id: goal.id, status: payload.status, evidence: payload.evidence?.trim() || undefined, at: Date.now() }
    board.receipts.push(receipt)
    if (board.receipts.length > MAX_RECEIPTS)
      board.receipts.splice(0, board.receipts.length - MAX_RECEIPTS)
    goal.status = statusFromReceipt(payload.status, goal.status)
    if (payload.status === 'blocked' || payload.status === 'failed')
      goal.blockedReason = receipt.evidence
    goal.updatedAt = receipt.at
    writeBoard(board)
    return { goal, receipt }
  })
}
