import type { Tool } from '@xsai/shared-chat'

import type { ActionBudgetPort, ActionBudgetStopReason, ExecutableTool, ToolDefinition } from './tools'

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useLlmToolsStore } from './tools'

function createExecutableTool(id: string, name = id): ExecutableTool {
  return {
    id,
    type: 'function',
    function: {
      name,
      description: `Execute ${name}.`,
      parameters: {
        type: 'object',
        properties: {},
      },
    },
    execute: vi.fn(async () => ({ ok: true })),
  }
}

interface BudgetSpentEntry {
  kind: 'consume' | 'success' | 'failure'
  tool: string
}

/**
 * Stands in for the core-agent budget. The counter semantics themselves are covered by
 * `packages/core-agent/src/runtime/action-budget.test.ts`; this spy only proves the store wires the port correctly.
 */
function createBudgetSpy(options: { maxActions?: number, reason?: ActionBudgetStopReason } = {}) {
  const maxActions = options.maxActions ?? Number.POSITIVE_INFINITY
  const reason = options.reason ?? 'budget-exhausted'
  const spent: BudgetSpentEntry[] = []
  let used = 0

  const budget: ActionBudgetPort = {
    tryConsume: (toolName) => {
      spent.push({ kind: 'consume', tool: toolName })
      if (used >= maxActions)
        return { allowed: false, reason }

      used += 1
      return { allowed: true }
    },
    recordSuccess: (toolName) => {
      spent.push({ kind: 'success', tool: toolName })
    },
    recordFailure: (toolName) => {
      spent.push({ kind: 'failure', tool: toolName })
    },
  }

  return { budget, spent }
}

describe('useLlmToolsStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('stores serializable definitions and keeps executors outside Pinia state', async () => {
    const store = useLlmToolsStore()
    const executableTool = createExecutableTool('plugin:chess:play', 'play_chess')
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    store.addTools(executableTool)

    expect(store.tools).toEqual([{
      id: 'plugin:chess:play',
      type: 'function',
      function: {
        name: 'play_chess',
        description: 'Execute play_chess.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    }])
    expect(JSON.stringify(store.$state)).not.toContain('execute')
    await expect(store.activeTools[0]?.execute({}, toolOptions)).resolves.toEqual({ ok: true })
  })

  it('replaces a tool with the same id and keeps its list position', () => {
    const store = useLlmToolsStore()
    const first = createExecutableTool('plugin:chess:play', 'play_chess')
    const second = createExecutableTool('plugin:chess:play', 'play_chess_v2')
    const other = createExecutableTool('mcp:list', 'builtIn_mcpListTools')

    store.addTools(first, other)
    store.addTools(second)

    expect(store.tools.map(tool => tool.id)).toEqual([
      'plugin:chess:play',
      'mcp:list',
    ])
    expect(store.tools[0]?.function.name).toBe('play_chess_v2')
    expect(store.activeTools[0]?.execute).toBe(second.execute)
  })

  it('removes one or many tools by id', () => {
    const store = useLlmToolsStore()
    store.addTools(
      createExecutableTool('plugin:chess:play'),
      createExecutableTool('plugin:chess:reset'),
      createExecutableTool('mcp:list'),
    )

    store.removeToolById('plugin:chess:play')
    expect(store.tools.map(tool => tool.id)).toEqual([
      'plugin:chess:reset',
      'mcp:list',
    ])

    store.removeToolsByIds('plugin:chess:reset', 'mcp:list')
    expect(store.tools).toEqual([])
    expect(store.activeTools).toEqual([])
  })

  it('returns an unavailable executor when synchronized state has no local executor', () => {
    const store = useLlmToolsStore()
    const definition: ToolDefinition = {
      id: 'plugin:chess:play',
      type: 'function',
      function: {
        name: 'play_chess',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    }
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    store.$patch((state) => {
      state.tools = [definition]
    })

    expect(store.activeTools[0]?.execute({}, toolOptions)).toEqual({
      ok: false,
      error: 'unavailable',
      message: 'Tool "play_chess" is not available now. Do not call it again this turn.',
    })
  })

  it('keeps explicit tools out of the default list and resolves them by name', () => {
    const store = useLlmToolsStore()
    const defaultTool = createExecutableTool('plugin:chess:play', 'play_chess')
    const explicitTool = {
      ...createExecutableTool('tamagotchi:journal', 'image_journal'),
      defaultActive: false,
    }

    store.addTools(defaultTool, explicitTool)

    expect(store.activeTools.map(tool => tool.function.name)).toEqual(['play_chess'])
    expect(store.getToolsByNames('image_journal').map(tool => tool.function.name)).toEqual(['image_journal'])
  })
  it('keeps request-only tools out of defaults after definition replication', () => {
    const store = useLlmToolsStore()
    store.addTools({ ...createExecutableTool('computer'), requiresExplicitSelection: true })
    const snapshot = structuredClone(JSON.parse(JSON.stringify(store.$state)))
    expect(store.activeTools).toEqual([])
    setActivePinia(createPinia())
    const follower = useLlmToolsStore()
    follower.$patch(snapshot)
    expect(follower.tools[0].requiresExplicitSelection).toBe(true)
    expect(follower.activeTools).toEqual([])
  })

  it('hands out the registered executor untouched while no budget is installed', async () => {
    const store = useLlmToolsStore()
    const executableTool = createExecutableTool('plugin:chess:play', 'play_chess')
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    store.addTools(executableTool)

    expect(store.activeTools[0]?.execute).toBe(executableTool.execute)
    await expect(store.activeTools[0]?.execute({}, toolOptions)).resolves.toEqual({ ok: true })
    expect(executableTool.execute).toHaveBeenCalledTimes(1)
  })

  it('refuses with a structured result instead of throwing once the budget is spent', async () => {
    const store = useLlmToolsStore()
    const executableTool = createExecutableTool('plugin:chess:play', 'play_chess')
    const { budget, spent } = createBudgetSpy({ maxActions: 1 })
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    store.addTools(executableTool)
    store.setActionBudget(budget)

    await expect(store.activeTools[0]?.execute({}, toolOptions)).resolves.toEqual({ ok: true })
    await expect(store.activeTools[0]?.execute({}, toolOptions)).resolves.toEqual({
      ok: false,
      reason: 'budget-exhausted',
      message: '本轮动作预算已用完，请停止调用工具，先向主人总结现状再继续',
      tool: 'play_chess',
    })
    // The refused call never reached the executor: the budget is a gate, not an after-the-fact counter.
    expect(executableTool.execute).toHaveBeenCalledTimes(1)
    expect(spent.map(entry => entry.kind)).toEqual(['consume', 'success', 'consume'])
  })

  it('passes a circuit-open refusal through with its own message', async () => {
    const store = useLlmToolsStore()
    const { budget } = createBudgetSpy({ maxActions: 0, reason: 'circuit-open' })
    store.addTools(createExecutableTool('plugin:chess:play', 'play_chess'))
    store.setActionBudget(budget)

    await expect(store.activeTools[0]!.execute({}, {} as Parameters<Tool['execute']>[1])).resolves.toMatchObject({
      ok: false,
      reason: 'circuit-open',
      message: '本轮连续失败次数过多，已停止继续调用工具。请不要再次尝试调用任何工具，直接用一两句话向主人说明遇到了什么问题、卡在哪里',
    })
  })

  it('records thrown tool errors and still rethrows them', async () => {
    const store = useLlmToolsStore()
    const failure = new Error('gateway down')
    const executableTool = createExecutableTool('plugin:chess:play', 'play_chess')
    executableTool.execute = vi.fn(async () => {
      throw failure
    })
    const { budget, spent } = createBudgetSpy()

    store.addTools(executableTool)
    store.setActionBudget(budget)

    await expect(store.activeTools[0]!.execute({}, {} as Parameters<Tool['execute']>[1])).rejects.toBe(failure)
    expect(spent.map(entry => entry.kind)).toEqual(['consume', 'failure'])
  })

  it('counts an { ok: false } result as a failure and other results as successes', async () => {
    const store = useLlmToolsStore()
    const executableTool = createExecutableTool('plugin:chess:play', 'play_chess')
    const results: unknown[] = [{ ok: false, reason: 'no_moves' }, 'moved']
    executableTool.execute = vi.fn(async () => results.shift())
    const { budget, spent } = createBudgetSpy()
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    store.addTools(executableTool)
    store.setActionBudget(budget)

    await store.activeTools[0]?.execute({}, toolOptions)
    await store.activeTools[0]?.execute({}, toolOptions)

    expect(spent.map(entry => entry.kind)).toEqual(['consume', 'failure', 'consume', 'success'])
  })

  it('counts an MCP { isError: true } result as a failure and { isError: false } as a success', async () => {
    const store = useLlmToolsStore()
    const executableTool = createExecutableTool('mcp:call', 'builtIn_mcpCallTool')
    // MCP proxy tools report failure with isError, not ok:false. A closed Stardew game returns isError:true.
    const results: unknown[] = [
      { isError: true, content: [{ type: 'text', text: 'fetch failed' }] },
      { isError: false, content: [{ type: 'text', text: 'Year 1 Spring 7' }] },
    ]
    executableTool.execute = vi.fn(async () => results.shift())
    const { budget, spent } = createBudgetSpy()
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    store.addTools(executableTool)
    store.setActionBudget(budget)

    await store.activeTools[0]?.execute({}, toolOptions)
    await store.activeTools[0]?.execute({}, toolOptions)

    expect(spent.map(entry => entry.kind)).toEqual(['consume', 'failure', 'consume', 'success'])
  })

  it('counts an unavailable tool call as a failure so the circuit can open', async () => {
    const store = useLlmToolsStore()
    const definition: ToolDefinition = {
      id: 'plugin:chess:play',
      type: 'function',
      function: { name: 'play_chess', parameters: { type: 'object', properties: {} } },
    }
    const { budget, spent } = createBudgetSpy()
    const toolOptions = {} as Parameters<Tool['execute']>[1]

    // Synchronized definition with no local executor: the unavailable result must be a failure, not a success.
    store.$patch((state) => {
      state.tools = [definition]
    })
    store.setActionBudget(budget)

    await expect(store.activeTools[0]?.execute({}, toolOptions)).resolves.toMatchObject({ ok: false, error: 'unavailable' })
    expect(spent.map(entry => entry.kind)).toEqual(['consume', 'failure'])
  })

  it('budgets tools resolved by name as well', async () => {
    const store = useLlmToolsStore()
    const { budget } = createBudgetSpy({ maxActions: 0 })
    store.addTools({ ...createExecutableTool('tamagotchi:journal', 'image_journal'), defaultActive: false })
    store.setActionBudget(budget)

    const [tool] = store.getToolsByNames('image_journal')

    await expect(tool!.execute({}, {} as Parameters<Tool['execute']>[1])).resolves.toMatchObject({
      ok: false,
      reason: 'budget-exhausted',
    })
  })

  it('restores the unbudgeted executor when the budget is cleared', async () => {
    const store = useLlmToolsStore()
    const executableTool = createExecutableTool('plugin:chess:play', 'play_chess')
    const { budget } = createBudgetSpy({ maxActions: 1 })

    store.addTools(executableTool)
    store.setActionBudget(budget)
    store.setActionBudget(null)

    expect(store.activeTools[0]?.execute).toBe(executableTool.execute)
  })
})
