import type { Tool } from '@xsai/shared-chat'
import type {} from 'pinia-plugin-synced'

import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'

/** A serializable tool definition shared between application contexts. */
export interface ToolDefinition extends Omit<Tool, 'execute'> {
  /** A stable application id. This id does not need to match the model-facing name. */
  id: string
  /** Includes this tool when a request does not select it explicitly. */
  defaultActive?: boolean
  /** Requires selection on each request; history and default activation cannot grant access. */
  requiresExplicitSelection?: boolean
  /**
   * The icon that the chat shows on each call of this tool. The tool's owner declares it where it registers the tool.
   * Use a value of `TOOL_ICONS` from `tools/icons`, where UnoCSS can find the class. Without it, the chat picks a default.
   */
  icon?: string
}

/** A tool definition with the executor that is available in the current runtime. */
export interface ExecutableTool extends Tool {
  /** A stable application id. This id does not need to match the model-facing name. */
  id: string
  /** Includes this tool when a request does not select it explicitly. */
  defaultActive?: boolean
  /** Requires selection on each request; history and default activation cannot grant access. */
  requiresExplicitSelection?: boolean
  /**
   * The icon that the chat shows on each call of this tool. The tool's owner declares it where it registers the tool.
   * Use a value of `TOOL_ICONS` from `tools/icons`, where UnoCSS can find the class. Without it, the chat picks a default.
   */
  icon?: string
}

function unavailableToolResult(name: string) {
  // A structured failure, not a bare string: the budget must count an unavailable tool as a failed call so the
  // circuit opens instead of letting the model grind on a tool that can never run this turn.
  return {
    ok: false,
    error: 'unavailable',
    message: `Tool "${name}" is not available now. Do not call it again this turn.`,
  }
}

/**
 * Why the action budget refused a call.
 *
 * Mirrors `ActionStopReason` from `@proj-airi/core-agent`'s runtime module. The duplication is deliberate: see
 * {@link ActionBudgetPort}.
 */
export type ActionBudgetStopReason = 'budget-exhausted' | 'circuit-open' | 'deadline'

/**
 * The slice of the core-agent action budget that tool execution needs.
 *
 * Declared structurally instead of imported: `@proj-airi/core-agent` publishes only its package root and the spark
 * agents, so a type import from its `runtime/` folder would either fail to resolve or pull the built `dist` into a
 * renderer test. Anything with these three methods — in practice the object `createActionBudget` returns — fits.
 */
export interface ActionBudgetPort {
  tryConsume: (toolName: string) => { allowed: boolean, reason?: ActionBudgetStopReason }
  recordSuccess: (toolName: string) => void
  recordFailure: (toolName: string, error?: unknown) => void
}

/** What a refused call returns to the model. A plain object so `xsai` serializes it like any other tool result. */
export interface ActionBudgetRefusal {
  ok: false
  reason: ActionBudgetStopReason
  message: string
  tool: string
}

const BUDGET_REFUSAL_MESSAGES: Record<ActionBudgetStopReason, string> = {
  'budget-exhausted': '本轮动作预算已用完，请停止调用工具，先向主人总结现状再继续',
  'circuit-open': '本轮连续失败次数过多，已停止继续调用工具。请不要再次尝试调用任何工具，直接用一两句话向主人说明遇到了什么问题、卡在哪里',
  'deadline': '本轮已超过时间上限，请停止调用工具，先向主人总结现状再继续',
}

/**
 * True when a tool result reports a failed call without throwing.
 *
 * Two conventions reach this gate: AIRI tools return `{ ok: false }`, while MCP proxy tools
 * (`builtIn_mcpCallTool` / `builtIn_mcpListTools`) return `{ isError: true, content: [...] }`. Both must count as
 * failures, otherwise a failing MCP call (e.g. a Stardew tool whose game is closed) is recorded as a success, the
 * circuit never opens, and the model grinds on the same broken command until the step cap.
 */
function reportsFailure(result: unknown): boolean {
  if (typeof result !== 'object' || result === null || Array.isArray(result))
    return false
  const record = result as { ok?: unknown, isError?: unknown }
  return record.ok === false || record.isError === true
}

function refusalFor(toolName: string, reason: ActionBudgetStopReason): ActionBudgetRefusal {
  return {
    ok: false,
    reason,
    message: BUDGET_REFUSAL_MESSAGES[reason],
    tool: toolName,
  }
}

function budgetedExecute(toolName: string, execute: Tool['execute'], budget: ActionBudgetPort): Tool['execute'] {
  return async (input, options) => {
    const decision = budget.tryConsume(toolName)
    if (!decision.allowed) {
      // Refusing with a result instead of an exception keeps the turn alive: the model reads the reason and can wrap
      // up, instead of the whole generation failing on an error it cannot act on.
      return refusalFor(toolName, decision.reason ?? 'budget-exhausted')
    }

    try {
      const result = await execute(input, options)
      if (reportsFailure(result))
        budget.recordFailure(toolName, result)
      else
        budget.recordSuccess(toolName)

      return result
    }
    catch (error) {
      // Tool errors already reach the caller today; the budget only observes them, so throwing behaviour is unchanged.
      budget.recordFailure(toolName, error)
      throw error
    }
  }
}

/**
 * Wraps tools so each call spends one action and feeds its outcome back into `budget`.
 *
 * Opt-in by construction: a caller that never wraps its tools gets exactly the executors it registered.
 */
export function withActionBudget(tools: readonly Tool[], budget: ActionBudgetPort): Tool[] {
  return tools.map(tool => ({ ...tool, execute: budgetedExecute(tool.function.name, tool.execute, budget) }))
}

/**
 * Stores serializable tool definitions and leader-local executors.
 *
 * The Pinia state contains definitions only. Call {@link addTools} from an
 * action that already runs in the elected leader. The executor map never
 * enters synchronized state.
 */
export const useLlmToolsStore = defineStore('llm-tools', () => {
  const tools = ref<ToolDefinition[]>([])
  const executors = new Map<string, Tool['execute']>()
  /**
   * The per-turn budget, when the caller installed one. Kept out of the returned object on purpose: it holds
   * closures and must never be synchronized to follower windows.
   */
  const actionBudget = shallowRef<ActionBudgetPort | null>(null)

  function executableToolFrom(definition: ToolDefinition): Tool {
    const execute = executors.get(definition.id)
      ?? (() => unavailableToolResult(definition.function.name))
    const budget = actionBudget.value

    return {
      type: definition.type,
      function: definition.function,
      // Without an installed budget the registered executor is handed out untouched, so identity and behaviour are
      // exactly what they were before this gate existed.
      execute: budget == null ? execute : budgetedExecute(definition.function.name, execute, budget),
    }
  }

  const activeTools = computed<Tool[]>(() => tools.value
    .filter(tool => tool.defaultActive !== false && !tool.requiresExplicitSelection)
    .map(executableToolFrom))

  /** Resolves registered tools in the requested model-facing name order. */
  function getToolsByNames(...names: string[]): Tool[] {
    return names.flatMap((name) => {
      const definition = tools.value.findLast(tool => tool.function.name === name)
      return definition ? [executableToolFrom(definition)] : []
    })
  }

  /** Adds tools or replaces existing tools that have the same application id. */
  function addTools(...nextTools: ExecutableTool[]) {
    const definitions = [...tools.value]

    for (const tool of nextTools) {
      const definition = structuredClone<ToolDefinition>({
        id: tool.id,
        type: tool.type,
        function: tool.function,
        ...(tool.defaultActive === undefined ? {} : { defaultActive: tool.defaultActive }),
        ...(tool.requiresExplicitSelection === undefined ? {} : { requiresExplicitSelection: tool.requiresExplicitSelection }),
        ...(tool.icon === undefined ? {} : { icon: tool.icon }),
      })
      const existingIndex = definitions.findIndex(item => item.id === tool.id)

      executors.set(tool.id, tool.execute)
      if (existingIndex >= 0) {
        definitions[existingIndex] = definition
        continue
      }

      definitions.push(definition)
    }

    tools.value = definitions
  }

  /** Removes one tool definition and its local executor. */
  function removeToolById(id: string) {
    removeToolsByIds(id)
  }

  /** Removes tool definitions and their local executors. */
  function removeToolsByIds(...ids: string[]) {
    if (ids.length === 0)
      return

    const idSet = new Set(ids)
    for (const id of idSet)
      executors.delete(id)

    tools.value = tools.value.filter(tool => !idSet.has(tool.id))
  }

  /**
   * Installs the budget every tool handed out by this store must spend from, or `null` to restore the unbudgeted
   * behaviour. Callers set one per turn (`createActionBudget()` from core-agent) and clear it afterwards.
   */
  function setActionBudget(budget: ActionBudgetPort | null) {
    actionBudget.value = budget
  }

  return {
    activeTools,
    addTools,
    getToolsByNames,
    removeToolById,
    removeToolsByIds,
    setActionBudget,
    tools,
  }
}, {
  synced: {
    state: true,
  },
})
