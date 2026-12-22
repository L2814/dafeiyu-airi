import { readJsonSafe, readQqConfig, sendQqMessage, writeJsonAtomic } from './memory-store.mjs'

export function listSchedules(cfg) {
  const list = readJsonSafe(cfg.schedulesFile, [])
  return Array.isArray(list) ? list : []
}

export function createSchedule(cfg, input) {
  const list = listSchedules(cfg)
  const item = {
    id: `sch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: String(input.title || input.prompt || '定时提醒').slice(0, 80),
    prompt: String(input.prompt || input.message || '').trim(),
    cron: input.cron ? String(input.cron).trim() : '',
    runAt: input.runAt ? String(input.runAt).trim() : '',
    target: input.target || 'desktop',
    enabled: input.enabled !== false,
    createdAt: new Date().toISOString(),
    lastRunAt: '',
  }
  if (!item.prompt) throw new Error('schedule requires prompt/message')
  list.push(item)
  writeJsonAtomic(cfg.schedulesFile, list)
  return item
}

export function deleteSchedule(cfg, id) {
  const list = listSchedules(cfg)
  const next = list.filter(s => s.id !== id)
  if (next.length === list.length) return false
  writeJsonAtomic(cfg.schedulesFile, next)
  return true
}

function isDueNow(item, nowMs) {
  if (!item.enabled) return false
  if (item.runAt) {
    const dueMs = Date.parse(item.runAt)
    if (Number.isNaN(dueMs)) return false
    if (item.lastRunAt && Date.parse(item.lastRunAt) >= dueMs) return false
    return nowMs >= dueMs
  }
  return false
}

export function startHeadlessScheduler(cfg, { onBroadcast }) {
  const timer = setInterval(async () => {
    try {
      const list = listSchedules(cfg)
      const nowMs = Date.now()
      let dirty = false
      for (const item of list) {
        if (!isDueNow(item, nowMs)) continue
        item.lastRunAt = new Date().toISOString()
        dirty = true
        if (item.target === 'qq.private') {
          const qq = readQqConfig(cfg)
          if (qq.ownerId) {
            await sendQqMessage(cfg, `private:${qq.ownerId}`, item.prompt).catch(() => {})
          }
        }
        else {
          onBroadcast?.(null, { type: 'text', text: `\n[定时提醒] ${item.prompt}\n` })
        }
      }
      if (dirty) writeJsonAtomic(cfg.schedulesFile, list)
    }
    catch (err) {
      console.warn('[scheduler] tick error:', err instanceof Error ? err.message : String(err))
    }
  }, 15_000)
  timer.unref()
  return () => clearInterval(timer)
}
