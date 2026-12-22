// QQ 历史记录的 kind 分类（bug4）：
// - 'chat'：主人与她的真实聊天，QQ 栏可见；
// - 'work'：DSH 总线 / team / scheduler / 工程师 / 工单（如矿井例行工单）以及她执行器
//   的中间叙述。这些内容只属于任务上下文，绝不能混进私聊历史给 UI 看。
//
// 历史文件里已经写进了一批没有 kind 的旧行，所以读取时要按文本/来源兜底分类，
// 这样不用重写文件也能立刻把老工单从 QQ 栏隐藏；新写入的行由 appendQqSync 直接带 kind。

export const QQ_WORK_TEXT_MARKERS = [
  '【矿井模型迭代',
  '【定时播报台本生成】',
  '例行工单',
  'AIRI-MINE-SOP',
  '实验队列',
  '训练任务',
  'policy_cycle',
  'train_v11',
  'run_exp',
  'Queue is empty',
  'Still empty',
  'No pending experiments',
]

// 来源字段命中这些词的记录一律算 work（DSH / team / scheduler / engineer / 任务总线）。
const QQ_WORK_SOURCE_HINTS = [
  'dsh',
  'team',
  'scheduler',
  'engineer',
  'bus',
  'hy4',
  'watchdog',
  'cron',
  'mine-tick',
  'work',
]

// 执行器思考流/任务叙述的英文开头（bug4 里 "I'll start by reading the SOP..." 那一类）。
const QQ_WORK_NARRATION_PREFIX = /^\s*(?:I'?ll|I will|Let me|First,|Now,|Next,|The queue|Queue is|Still empty|No pending|Per SOP|Reading the SOP|Re-reading the SOP|读取\s*SOP|先读\s*SOP|重新读\s*SOP)/i

export function looksLikeWorkHistoryText(text) {
  const t = String(text || '')
  if (!t.trim())
    return false
  for (const marker of QQ_WORK_TEXT_MARKERS) {
    if (t.includes(marker))
      return true
  }
  if (QQ_WORK_NARRATION_PREFIX.test(t))
    return true
  // "I'll start by reading the SOP.The queue is empty — no pending experiments."
  if (/SOP/i.test(t) && /(?:read|re-read|queue|pending|experiment|round|§|report)/i.test(t))
    return true
  return false
}

export function looksLikeWorkSource(source) {
  const s = String(source || '').toLowerCase()
  return QQ_WORK_SOURCE_HINTS.some(hint => s.includes(hint))
}

export function normalizeQqKind(kind) {
  const k = String(kind || '').trim().toLowerCase()
  return k === 'work' || k === 'chat' ? k : ''
}

export function classifyQqKind(record) {
  const explicit = normalizeQqKind(record?.kind)
  if (explicit)
    return explicit
  if (looksLikeWorkSource(record?.source))
    return 'work'
  if (looksLikeWorkHistoryText(record?.text))
    return 'work'
  return 'chat'
}
