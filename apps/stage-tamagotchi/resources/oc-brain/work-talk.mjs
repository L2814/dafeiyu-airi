#!/usr/bin/env node
/**
 * work-talk.mjs —— 工作词拦截的单一来源（shared）
 *
 * 这段逻辑原来内联在 QQ 主进程 `src/main/services/airi/qq-onebot/index.ts`
 * (WORK_MARKERS / looksLikeWorkTalk)。brain 侧调度器要在「往群里投递定时播报」
 * 时复用同一套判定，所以把它抽成独立模块：
 *   - resources/oc-brain/scheduler.mjs 直接 import 本文件；
 *   - QQ 主进程侧可以改成 import 本文件（见 C:\tmp\airi-scheduler.md 的合并补丁），
 *     也可以继续保留内联副本 —— 两边算法与标记必须保持一致。
 *
 * 保守判定：正常聊天不会同时命中两个标记，命中 >= 2 才拦。
 */

export const WORK_MARKERS = [
  '工程师',
  '回执',
  '巡检',
  '哨兵',
  '总线',
  '实验队列',
  '训练任务',
  'policy_',
  'j-ocwatch',
  'bus#',
  '18800',
  '上报',
  'mcp',
]

export function looksLikeWorkTalk(text) {
  const low = String(text ?? '').toLowerCase()
  let hits = 0
  for (const marker of WORK_MARKERS) {
    if (low.includes(marker.toLowerCase()))
      hits += 1
  }
  return hits >= 2
}

export default { WORK_MARKERS, looksLikeWorkTalk }
