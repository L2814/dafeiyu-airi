import type { createContext } from '@moeru/eventa/adapters/electron/main'

import type { AgentTask, AgentTaskOwner, AgentTaskStatus } from '../../../../shared/eventa'

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { app } from 'electron'

import { electronTasksAdd, electronTasksList, electronTasksUpdate } from '../../../../shared/eventa'

/**
 * Shared task queue for multi-step work.
 *
 * The goal board answers "what does the owner want". This queue answers
 * "what is being worked on right now, and how far is it". Both live in the main
 * process so the desktop assistant, the QQ service and the Stardew executor read
 * one queue instead of three private lists.
 *
 * The file is plain JSON. Every write goes to a temporary file and then replaces
 * the target, so a kill during a write cannot leave a truncated board.
 */
const TASK_STATUSES: AgentTaskStatus[] = ['pending', 'running', 'blocked', 'done', 'cancelled']
const TASK_OWNERS: AgentTaskOwner[] = ['desktop', 'qq', 'executor', 'owner']
/** Statuses that still need work. */
const ACTIVE_STATUSES = new Set<AgentTaskStatus>(['pending', 'running', 'blocked'])
/** The queue is a queue, not a history log: finished tasks are trimmed oldest first. */
const MAX_TASKS = 300

interface TaskBoardFile {
  version: 1
  tasks: AgentTask[]
}

function boardPath() {
  return join(app.getPath('userData'), 'tasks-board.json')
}

function emptyBoard(): TaskBoardFile {
  return { version: 1, tasks: [] }
}

function readBoard(): TaskBoardFile {
  try {
    const raw = readFileSync(boardPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<TaskBoardFile>
    const tasks = Array.isArray(parsed.tasks) ? parsed.tasks.filter(task => !!task && typeof task.id === 'string') : []
    return { version: 1, tasks }
  }
  catch {
    // A missing or unreadable board must never break the app. The next write
    // replaces the broken file.
    return emptyBoard()
  }
}

function writeBoard(board: TaskBoardFile) {
  const path = boardPath()
  mkdirSync(app.getPath('userData'), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, `${JSON.stringify(board, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function normalizeStatus(value: unknown): AgentTaskStatus | undefined {
  return TASK_STATUSES.includes(value as AgentTaskStatus) ? value as AgentTaskStatus : undefined
}

function normalizeOwner(value: unknown): AgentTaskOwner | undefined {
  return TASK_OWNERS.includes(value as AgentTaskOwner) ? value as AgentTaskOwner : undefined
}

function newTaskId() {
  return `t-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/** Drops the oldest finished tasks when the board grows past {@link MAX_TASKS}. */
function trimTasks(tasks: AgentTask[]) {
  if (tasks.length <= MAX_TASKS)
    return tasks
  const finished = tasks.filter(task => task.status === 'done' || task.status === 'cancelled')
  const excess = tasks.length - MAX_TASKS
  if (finished.length === 0)
    return tasks.slice(tasks.length - MAX_TASKS)
  const drop = new Set(finished.slice(0, excess).map(task => task.id))
  return tasks.filter(task => !drop.has(task.id))
}

export function createTasksService(params: { context: ReturnType<typeof createContext>['context'] }) {
  defineInvokeHandler(params.context, electronTasksList, (payload) => {
    const board = readBoard()
    const filter = payload?.status
    if (!filter || filter === 'all')
      return { tasks: board.tasks }
    if (filter === 'pending' || filter === 'running' || filter === 'blocked') {
      // An "active" read returns everything that still needs work.
      return { tasks: board.tasks.filter(task => ACTIVE_STATUSES.has(task.status)) }
    }
    return { tasks: board.tasks.filter(task => task.status === filter) }
  })

  defineInvokeHandler(params.context, electronTasksAdd, (payload) => {
    const title = String(payload?.title ?? '').trim()
    if (!title)
      throw new Error('任务必须有一个标题')
    const board = readBoard()
    const now = Date.now()
    const task: AgentTask = {
      id: payload?.id?.trim() || newTaskId(),
      title,
      detail: payload?.detail?.trim() || undefined,
      status: 'pending',
      owner: normalizeOwner(payload?.owner) ?? 'owner',
      steps: Array.isArray(payload?.steps) ? payload.steps.map(step => String(step).trim()).filter(Boolean) : undefined,
      doneSteps: 0,
      createdAt: now,
      updatedAt: now,
    }
    if (board.tasks.some(existing => existing.id === task.id))
      throw new Error(`任务 id 已存在：${task.id}`)
    board.tasks.push(task)
    board.tasks = trimTasks(board.tasks)
    writeBoard(board)
    return task
  })

  defineInvokeHandler(params.context, electronTasksUpdate, (payload) => {
    const board = readBoard()
    const task = board.tasks.find(entry => entry.id === payload?.id)
    if (!task)
      throw new Error(`没有 id=${String(payload?.id)} 的任务`)
    const patch = payload.patch ?? {}
    if (typeof patch.title === 'string' && patch.title.trim())
      task.title = patch.title.trim()
    if (typeof patch.detail === 'string')
      task.detail = patch.detail.trim() || undefined
    if (typeof patch.currentStep === 'string')
      task.currentStep = patch.currentStep.trim() || undefined
    if (typeof patch.notes === 'string')
      task.notes = patch.notes.trim() || undefined
    if (Array.isArray(patch.steps))
      task.steps = patch.steps.map(step => String(step).trim()).filter(Boolean)
    if (typeof patch.doneSteps === 'number' && Number.isFinite(patch.doneSteps))
      task.doneSteps = Math.max(0, Math.trunc(patch.doneSteps))
    if (patch.owner !== undefined) {
      const owner = normalizeOwner(patch.owner)
      if (!owner)
        throw new Error(`未知归属：${String(patch.owner)}`)
      task.owner = owner
    }
    if (patch.status !== undefined) {
      const status = normalizeStatus(patch.status)
      if (!status)
        throw new Error(`未知状态：${String(patch.status)}`)
      task.status = status
      // A finished task keeps the time it finished, and a task that goes back to
      // work drops that timestamp again.
      if (status === 'done' || status === 'cancelled')
        task.finishedAt = Date.now()
      else
        task.finishedAt = undefined
    }
    task.updatedAt = Date.now()
    writeBoard(board)
    return task
  })
}
