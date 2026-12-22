import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { rawTool } from '@xsai/tool'

import { electronTasksAdd, electronTasksList, electronTasksUpdate } from '../../../../shared/eventa'

export const TASKS_LIST_TOOL_NAME = 'tasks_list'
export const TASK_ADD_TOOL_NAME = 'task_add'
export const TASK_UPDATE_TOOL_NAME = 'task_update'

const nullableStringSchema = { anyOf: [{ type: 'string' }, { type: 'null' }] } as const
const nullableStringArraySchema = { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] } as const
const nullableNumberSchema = { anyOf: [{ type: 'number' }, { type: 'null' }] } as const

function pruneNulls(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null && value !== undefined))
}

/**
 * Shared task queue for multi-step work.
 *
 * The goal board says what the owner wants. This queue says what is in flight,
 * which step it is on, and whether it is stuck. Both live in the main process so
 * the desktop assistant, the QQ service and the executor read one queue instead of
 * keeping three private lists.
 */
export async function tasksTools(): Promise<Tool[]> {
  let invokers: ReturnType<typeof createInvokers> | undefined
  function createInvokers() {
    const { context } = createContext(window.electron.ipcRenderer)
    return {
      list: defineInvoke(context, electronTasksList),
      add: defineInvoke(context, electronTasksAdd),
      update: defineInvoke(context, electronTasksUpdate),
    }
  }
  function client() {
    invokers ??= createInvokers()
    return invokers
  }

  return [
    rawTool({
      name: TASKS_LIST_TOOL_NAME,
      description: [
        '读共享任务队列：正在做、卡住、待办、已完成的多步任务。主人问「那件事做到哪了」「还有哪些没做完」，或你要接着上次没做完的活时先调它。',
        '返回 JSON：{ tasks: [{ id, title, status, owner, currentStep, steps, doneSteps, detail, notes, updatedAt }] }。',
        'status 是 pending/running/blocked/done/cancelled。这份队列桌面、QQ、星露谷执行器共用。',
      ].join('\n'),
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const result = await client().list({ status: 'all' })
        return JSON.stringify(result)
      },
    }),
    rawTool({
      name: TASK_ADD_TOOL_NAME,
      description: [
        '往共享任务队列加一条多步任务。主人给的是需要几步才能做完、并且要跨回合推进的事（例如「把这个功能做完并验证」）时用它。',
        'title 必填；steps 写 2–6 条具体步骤，用来给自己和主人交代进度。只要一件事一步就能做完，就不要建任务。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: nullableStringSchema,
          steps: nullableStringArraySchema,
        },
        required: ['title', 'detail', 'steps'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const payload = pruneNulls(args) as { title: string, detail?: string, steps?: string[] }
        const task = await client().add({ ...payload, owner: 'desktop' })
        return JSON.stringify({ ok: true, task })
      },
    }),
    rawTool({
      name: TASK_UPDATE_TOOL_NAME,
      description: [
        '更新任务进度：改状态（running/blocked/done/cancelled）、写当前在做哪步（currentStep）、推进步骤计数（doneSteps）、补备注。',
        '每完成一步就更新一次，不要攒到最后。卡住用 blocked 并在 notes 里写清卡在哪、需要主人做什么。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { anyOf: [{ type: 'string', enum: ['pending', 'running', 'blocked', 'done', 'cancelled'] }, { type: 'null' }] },
          currentStep: nullableStringSchema,
          doneSteps: nullableNumberSchema,
          notes: nullableStringSchema,
        },
        required: ['id', 'status', 'currentStep', 'doneSteps', 'notes'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const { id, ...rest } = args as { id: string } & Record<string, unknown>
        const patch = pruneNulls(rest) as { status?: 'pending' | 'running' | 'blocked' | 'done' | 'cancelled', currentStep?: string, doneSteps?: number, notes?: string }
        const task = await client().update({ id, patch })
        return JSON.stringify({ ok: true, task })
      },
    }),
  ]
}
