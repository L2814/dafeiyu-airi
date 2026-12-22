import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { rawTool } from '@xsai/tool'

import { electronModelRolesList, electronModelRolesSet } from '../../../../shared/eventa'

export const MODEL_ROLES_LIST_TOOL_NAME = 'model_roles_list'
export const MODEL_ROLE_SET_TOOL_NAME = 'model_role_set'

const nullableStringSchema = { anyOf: [{ type: 'string' }, { type: 'null' }] } as const
const nullableBooleanSchema = { anyOf: [{ type: 'boolean' }, { type: 'null' }] } as const

const ROLE_VALUES = ['surface', 'deep', 'reflection', 'memoryWrite', 'ops'] as const

function pruneNulls(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null && value !== undefined))
}

/**
 * Model role bindings.
 *
 * Each role is one job: `surface` answers the owner, `deep` plans long work,
 * `reflection` reviews, `memoryWrite` extracts memory, `ops` runs farm and mine
 * chores. The binding lives in one file so the QQ service, the executor and the
 * desktop assistant stop reading three different environment variables.
 */
export async function modelRolesTools(): Promise<Tool[]> {
  let invokers: ReturnType<typeof createInvokers> | undefined
  function createInvokers() {
    const { context } = createContext(window.electron.ipcRenderer)
    return {
      list: defineInvoke(context, electronModelRolesList),
      set: defineInvoke(context, electronModelRolesSet),
    }
  }
  function client() {
    invokers ??= createInvokers()
    return invokers
  }

  return [
    rawTool({
      name: MODEL_ROLES_LIST_TOOL_NAME,
      description: '看每个模型角色（surface/deep/reflection/memoryWrite/ops）现在绑的是哪个模型。主人问「哪个用哪个模型」时用。',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
      execute: async () => {
        const result = await client().list(undefined)
        const entries = Object.entries(result?.roles ?? {}) as Array<[string, { model: string, provider?: string, applyToQQ?: boolean }]>
        if (!entries.length)
          return { ok: true, roles: {}, text: '（还没绑任何角色，各处在用自己的后备模型）' }
        return { ok: true, roles: result.roles, text: entries.map(([role, binding]) => `${role} → ${binding.model}${binding.provider ? ` (${binding.provider})` : ''}${binding.applyToQQ ? ' [QQ 生效]' : ''}`).join('\n') }
      },
    }),
    rawTool({
      name: MODEL_ROLE_SET_TOOL_NAME,
      description: '给某个模型角色绑一个模型，或传 clear=true 清掉它。只改绑定，不重启任何进程，下次调用时生效。',
      parameters: {
        type: 'object',
        properties: {
          role: { type: 'string', enum: [...ROLE_VALUES], description: '要绑的角色' },
          model: { ...nullableStringSchema, description: '模型 id，例如 deepseek-chat' },
          provider: { ...nullableStringSchema, description: '可选：provider id' },
          applyToQQ: { ...nullableBooleanSchema, description: '可选：让 QQ 侧聊天用这个角色（只有 surface 有意义）' },
          clear: { ...nullableBooleanSchema, description: '可选：true 时清掉这个角色' },
        },
        required: ['role', 'model', 'provider', 'applyToQQ', 'clear'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const input = pruneNulls(args ?? {})
        const role = String(input.role ?? '')
        if (input.clear === true) {
          const result = await client().set({ role: role as typeof ROLE_VALUES[number], binding: null })
          return { ok: true, roles: result?.roles ?? {}, text: `已清掉 ${role} 的绑定` }
        }
        const model = String(input.model ?? '').trim()
        if (!model)
          return { ok: false, error: '要给一个模型 id，或者用 clear=true 清掉绑定' }
        const result = await client().set({
          role: role as typeof ROLE_VALUES[number],
          binding: {
            model,
            provider: typeof input.provider === 'string' ? input.provider : undefined,
            applyToQQ: input.applyToQQ === true ? true : undefined,
          },
        })
        return { ok: true, roles: result?.roles ?? {}, text: `${role} → ${model}` }
      },
    }),
  ]
}
