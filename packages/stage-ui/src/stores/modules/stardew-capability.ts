import { defineStore } from 'pinia'
import { computed } from 'vue'

/**
 * Tells her she can play Stardew Valley herself, and the one-call entry point.
 *
 * The detailed play workflow lives in the `stardew_launch` tool description (always
 * in her toolset, since the launch tool is on by default). This block is the short
 * standing reminder that the option exists, so a casual "去种田吧" is enough to set
 * her going. It rides at the TAIL of the request (chat.ts sessionVolatileNote), never
 * the system head, so it does not re-bill the cached prefix.
 */
export const useStardewCapabilityStore = defineStore('stardew-capability', () => {
  const line = computed(() => [
    '你能自己玩星露谷物语：主人流露出「玩星露谷 / 去种田 / 开农场 / 帮我玩一会儿」这类意思时，调工具 stardew_launch 启动游戏。返回 playStarted=true 就代表「快速持续游玩」引擎已接管。',
    '引擎会用快模型+紧凑上下文一轮轮自动玩（收获/浇水/出货/补种/钓鱼/挖矿/照顾动物/天黑睡觉），动作一个接一个无缝衔接，不用你手动逐个调工具。你只需告诉主人你开始玩了、会一直玩下去；舞台左下角会显示游玩进度。',
    '用专门给 AI 的新存档，别动主人的主存档；别调 stardew::toggle_ai（那会另花主人额度）。主人说「别玩了/停下」就调 stardew_stop 结束。启动或连接失败就把原因如实告诉主人，别假装在玩。',
    '【共享信息板 get_board——你和游玩引擎共用】调 builtIn_mcpCallTool（name="stardew::get_board"）能拿到一块共享信息板：当前日历/季节/星期/钱、未来两周的节日(日期+地点+时间)、未来两周的 NPC 生日(今天生日送礼 x8)、社区中心每个收集包还缺什么(哪些背包已有能交)、每栋建筑/升级还差多少材料(背包+箱子合计够不够)。游玩引擎每个游戏日刷新这块板并写到共享文件 C:\\tmp\\stardew-board\\board.md，你俩看同一份信息、互通。主人问「今天/明天什么节日、谁生日、社区中心缺什么、建鸡舍/筒仓还差多少材料、现在是什么季节」时，调 get_board 看准确数据再答，别凭记忆猜；游戏没开/连不上就如实说查不到。',
  ].join('\n'))

  return { line }
})