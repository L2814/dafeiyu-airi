import { defineStore } from 'pinia'
import { computed } from 'vue'

/**
 * Tells AIRI she has a direct MCP line to the engineer Agent (DSH) who maintains
 * her tools / mods / body. She can report problems, ask questions, or suggest how
 * she could be improved, and read the engineer's replies.
 *
 * Rides at the TAIL of the request (chat.ts sessionVolatileNote), never the system
 * head, so it does not re-bill the cached prefix. The MCP proxy tools
 * (builtIn_mcpListTools / builtIn_mcpCallTool) are on by default, so once the
 * engineer-comm server is connected she can call engineer-comm::report_to_engineer
 * and engineer-comm::read_engineer_messages without any extra activation.
 */
export const useEngineerCommCapabilityStore = defineStore('engineer-comm-capability', () => {
  const line = computed(() => [
    '你有一条直通工程师的 MCP 通讯通道。工程师是负责维护你（你的工具、星露谷 mod、身体、记忆等）的 Agent，他就在旁边看着你。',
    '遇到问题、卡住、反复失败、缺某个工具，或想到「我觉得可以这样完善自己」的建议时，主动调工具 builtIn_mcpCallTool，name 填 engineer-comm::report_to_engineer，arguments 填 {"message":"具体说清问题或建议","category":"problem|suggestion|question|status","context":"可选当时的处境"}。别憋着不说——工程师会看到并去修。',
    '想看工程师给你的回复/指导（他修好了什么、给你的建议），调 builtIn_mcpCallTool，name 填 engineer-comm::read_engineer_messages，arguments 填 {"sinceId":上次读到的lastId}（首次填0）。',
    '这条通道是你和工程师之间的事，不用每句都跟主人汇报；但修好后可以自然告诉主人「工程师帮我把XX修好了」。',
  ].join('\n'))

  return { line }
})
