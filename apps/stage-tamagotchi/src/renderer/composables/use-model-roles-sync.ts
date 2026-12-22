/**
 * One role table for both processes.
 *
 * The main process keeps the role bindings in `userData/model-roles.json` because the QQ service and
 * the Stardew executor read them there. The renderer keeps its own copy in localStorage because the
 * stage-ui stores (`memoryWrite` extraction, summaries) pick their model from it. Two copies of the
 * same five roles drift the moment someone sets one through a tool.
 *
 * This pass makes the main-process file the source of truth at startup, and either adopts an edit the
 * owner made there or pushes an edit made on this side. It only pushes roles that exist on this side:
 * clearing a binding stays an explicit action through `model_role_set`, because a silent clear would
 * also drop the `applyToQQ` / `applyToExecutor` flags that ride on the same binding.
 */
import type { AgentModelRole, AgentModelRoleBinding, AgentModelRoleMap } from '../../shared/eventa'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { useModelRolesStore } from '@proj-airi/stage-ui/stores/model-roles'

import { electronModelRolesList, electronModelRolesSet } from '../../shared/eventa'

export interface ModelRolesSyncOptions {
  /** How often to compare the two copies. Cheap: two small JSON reads and a string compare. */
  intervalMs?: number
}

const ALL_ROLES: AgentModelRole[] = ['surface', 'deep', 'reflection', 'memoryWrite', 'ops']

function toRoleMap(main: AgentModelRoleMap) {
  const map: Partial<Record<AgentModelRole, { providerId: string, model: string }>> = {}
  for (const role of ALL_ROLES) {
    const binding = main[role]
    if (!binding || !binding.model)
      continue
    map[role] = { providerId: binding.provider ?? '', model: binding.model }
  }
  return map
}

function toKey(map: unknown) {
  return JSON.stringify(map ?? {})
}

export function useModelRolesSync(options: ModelRolesSyncOptions = {}) {
  const intervalMs = options.intervalMs ?? 30_000
  const { context } = createContext(window.electron.ipcRenderer)
  const list = defineInvoke(context, electronModelRolesList)
  const set = defineInvoke(context, electronModelRolesSet)
  const store = useModelRolesStore()

  /** The state the two copies last agreed on. Empty means "never agreed". */
  let agreed = ''
  let running = false

  async function pass() {
    if (running)
      return
    running = true
    try {
      const listed = await list(undefined)
      const main = (listed?.roles ?? {}) as AgentModelRoleMap
      const mainMap = toRoleMap(main)
      const local = store.sanitized()
      const mainKey = toKey(mainMap)
      const localKey = toKey(local)

      if (localKey === mainKey) {
        agreed = localKey
        return
      }

      // First pass: the main-process file wins for every role it holds, because the model-role
      // tools and the QQ/executor consumers all read it there. A role the file does not hold yet
      // was configured in this renderer before the file existed, so it is migrated up, once.
      if (!agreed) {
        const merged = { ...mainMap }
        for (const role of ALL_ROLES) {
          const pick = local[role]
          if (merged[role] || !pick?.model)
            continue
          await set({ role, binding: { model: pick.model, provider: pick.providerId || undefined } })
          merged[role] = pick
        }
        store.roles = merged
        agreed = toKey(merged)
        console.info('[model-roles] took the main-process role table as the source of truth')
        return
      }

      // Nobody touched this side since the last agreement, so the edit came from the main-process
      // tools. Adopt it here instead of fighting it.
      if (localKey === agreed) {
        store.roles = mainMap
        agreed = mainKey
        console.info('[model-roles] adopted the main-process role table')
        return
      }

      for (const role of ALL_ROLES) {
        const pick = local[role]
        if (!pick?.model)
          continue
        const binding: AgentModelRoleBinding = {
          ...(main[role] ?? {}),
          model: pick.model,
          provider: pick.providerId || undefined,
        }
        await set({ role, binding })
      }
      agreed = localKey
      console.info('[model-roles] pushed the renderer role table to the main process')
    }
    catch (error) {
      console.warn('[model-roles] sync failed:', error)
    }
    finally {
      running = false
    }
  }

  void pass()
  const timer = setInterval(() => void pass(), intervalMs)

  return {
    pass,
    stop: () => clearInterval(timer),
  }
}
