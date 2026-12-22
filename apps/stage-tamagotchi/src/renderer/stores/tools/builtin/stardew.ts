import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { rawTool } from '@xsai/tool'

import { electronStardewLaunch } from '../../../../shared/eventa'
import { useStardewPlayStore } from '../../stardew-play'
import { useTamagotchiMcpToolsStore } from '../mcp'

export const STARDEW_LAUNCH_TOOL_NAME = 'stardew_launch'
export const STARDEW_STOP_TOOL_NAME = 'stardew_stop'

/**
 * Lets her start Stardew Valley herself when the owner asks to play. The main process
 * spawns SMAPI, waits for the local MCP port, and reconnects the bridge; then the fast
 * `stardew-play` worker takes over and plays continuously (compact context + fast model,
 * actions chained back-to-back) instead of one slow chat turn at a time.
 */
export async function stardewTools(): Promise<Tool[]> {
  let invokers: ReturnType<typeof createInvokers> | undefined
  function createInvokers() {
    const { context } = createContext(window.electron.ipcRenderer)
    return { launch: defineInvoke(context, electronStardewLaunch) }
  }
  function client() {
    invokers ??= createInvokers()
    return invokers
  }

  return [
    rawTool({
      name: STARDEW_LAUNCH_TOOL_NAME,
      description: [
        '启动星露谷物语（Stardew Valley）并开始持续游玩。当主人说「玩星露谷」「去种田」「开农场」「帮我玩星露谷」这类意思时调这个工具。',
        '它会：启动游戏（若已开着则复用）→ 等本机 MCP 端口就绪 → 重连 MCP 桥 → 启动「快速持续游玩」引擎。返回 JSON：ok/launched/alreadyRunning/mcpReady/port/playStarted。',
        'playStarted=true 后，一个专门的游玩引擎会接管：它用快模型+紧凑上下文一轮轮自动玩（收获/浇水/出货/补种/钓鱼/挖矿/照顾动物/天黑睡觉），动作一个接一个，不用你手动逐个调工具。你只需告诉主人你开始玩了、会一直玩下去。',
        '安全边界：游玩引擎只用当前载入的存档；建议先让主人用专门给 AI 的新存档，别动主存档。不要调 stardew::toggle_ai（游戏内置 AI 会另花主人额度）。',
        '若 mcpReady=false 或 playStarted=false，把 error 如实告诉主人，别假装在玩。主人说「别玩了/停下」时调 stardew_stop 结束。',
      ].join('\n'),
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        console.info('[stardew-tool] execute start')
        const result = await client().launch()
        console.info('[stardew-tool] launch returned', JSON.stringify(result))
        let playStarted = false
        let playError = ''
        if (result.ok && result.mcpReady) {
          try {
            await useTamagotchiMcpToolsStore().refresh()
            console.info('[stardew-tool] catalog refreshed')
          }
          catch {
            // Catalog refresh is best-effort; the tools are still callable via builtIn_mcpCallTool.
          }
          // Hand off to the fast continuous play worker (compact context + fast model).
          const play = await useStardewPlayStore().start()
          playStarted = Boolean(play?.ok)
          playError = play?.error ? String(play.error) : ''
          console.info('[stardew-tool] fast play started', playStarted, playError)
        }
        return JSON.stringify({ ...result, playStarted, playError })
      },
    }),
    rawTool({
      name: STARDEW_STOP_TOOL_NAME,
      description: '结束当前的星露谷持续游玩。当主人说「别玩了」「停下」「不玩了」，或你想停止种田时调这个工具。它只停止游玩引擎，不会关闭游戏。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        await useStardewPlayStore().stop('她主动停下')
        return JSON.stringify({ ok: true, stopped: true })
      },
    }),
  ]
}
