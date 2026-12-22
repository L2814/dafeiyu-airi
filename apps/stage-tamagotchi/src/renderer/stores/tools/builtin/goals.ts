import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { rawTool } from '@xsai/tool'

import { electronGoalsAdd, electronGoalsList, electronGoalsUpdate } from '../../../../shared/eventa'

export const GOALS_LIST_TOOL_NAME = 'goals_list'
export const GOAL_ADD_TOOL_NAME = 'goal_add'
export const GOAL_UPDATE_TOOL_NAME = 'goal_update'

const nullableStringSchema = { anyOf: [{ type: 'string' }, { type: 'null' }] } as const
const nullableStringArraySchema = { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] } as const

function pruneNulls(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null && value !== undefined))
}

/**
 * Gives the desktop assistant the same goal board the QQ service and the Stardew
 * executor read. Before this, each side kept its own list, so a goal agreed in chat
 * never reached the executor.
 */
export async function goalsTools(): Promise<Tool[]> {
  let invokers: ReturnType<typeof createInvokers> | undefined
  function createInvokers() {
    const { context } = createContext(window.electron.ipcRenderer)
    return {
      list: defineInvoke(context, electronGoalsList),
      add: defineInvoke(context, electronGoalsAdd),
      update: defineInvoke(context, electronGoalsUpdate),
    }
  }
  function client() {
    invokers ??= createInvokers()
    return invokers
  }

  return [
    rawTool({
      name: GOALS_LIST_TOOL_NAME,
      description: [
        '读共享目标板上的目标（所有还需要的目标 + 已完成/暂停的）。主人问「我们现在在做什么」「农场的活还剩哪些」「那个目标怎么样了」，或你要动手前确认优先级时先调它。',
        '返回 JSON：{ goals: [{ id, title, status, priority, owner, area, detail, notes, acceptance, blockedReason, updatedAt }] }。',
        'status 是 open/started/blocked/paused/done/cancelled/archived；priority 是 urgent/high/normal/low。这份板子桌面、QQ、星露谷执行器共用同一份。',
      ].join('\n'),
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const result = await client().list({ status: 'all' })
        return JSON.stringify(result)
      },
    }),
    rawTool({
      name: GOAL_ADD_TOOL_NAME,
      description: [
        '往共享目标板加一个目标。主人说「帮我记一下要做…」「接下来做…」「别忘了…」这类需要跨会话推进的事时用它，比只记在聊天里可靠。',
        'title 必填（一句话说清要达成什么）；acceptance 写 1–3 条可验收的标准（做完怎么算做完）。',
        '不要用它记一次性小事，也不要重复添加同一个目标（先 goals_list 看有没有）。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: nullableStringSchema,
          area: nullableStringSchema,
          priority: { anyOf: [{ type: 'string', enum: ['urgent', 'high', 'normal', 'low'] }, { type: 'null' }] },
          acceptance: nullableStringArraySchema,
        },
        required: ['title', 'detail', 'area', 'priority', 'acceptance'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const payload = pruneNulls(args) as { title: string, detail?: string, area?: string, priority?: 'urgent' | 'high' | 'normal' | 'low', acceptance?: string[] }
        const goal = await client().add({ ...payload, owner: 'desktop' })
        return JSON.stringify({ ok: true, goal })
      },
    }),
    rawTool({
      name: GOAL_UPDATE_TOOL_NAME,
      description: [
        '改共享目标板上的一个目标：改状态（started/blocked/paused/done/cancelled）、改优先级、补备注、或者改标题。',
        '主人说「那个先别做了」「做完了」「先做另一件」时用它。id 从 goals_list 拿。',
        '改状态要如实：真做完才 done；被卡住用 blocked 并在 notes 里写清卡在哪。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { anyOf: [{ type: 'string', enum: ['open', 'started', 'blocked', 'paused', 'done', 'cancelled', 'archived'] }, { type: 'null' }] },
          priority: { anyOf: [{ type: 'string', enum: ['urgent', 'high', 'normal', 'low'] }, { type: 'null' }] },
          title: nullableStringSchema,
          notes: nullableStringSchema,
        },
        required: ['id', 'status', 'priority', 'title', 'notes'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const { id, ...rest } = args as { id: string } & Record<string, unknown>
        const patch = pruneNulls(rest) as { status?: 'open' | 'started' | 'blocked' | 'paused' | 'done' | 'cancelled' | 'archived', priority?: 'urgent' | 'high' | 'normal' | 'low', title?: string, notes?: string }
        const goal = await client().update({ id, patch })
        return JSON.stringify({ ok: true, goal })
      },
    }),
  ]
}
