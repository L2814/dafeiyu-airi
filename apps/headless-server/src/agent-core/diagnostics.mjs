// Only return counters. Keep paths, task goals and messages on the desktop.
export async function inspectDesktop(kind, { engine, mcpHandler, conductor }) {
  if (!['check', 'report'].includes(kind)) throw new Error('Unsupported diagnostic')
  const info = engine.getInfo()
  const tools = mcpHandler.listAllTools()
  const clock = await mcpHandler.callTool('helper_now', {})
  if (!info.engineType || !Array.isArray(tools) || !tools.length || clock?.ok !== true || !clock.iso)
    throw new Error('Invalid runtime response')
  const summary = { ok: true, kind, engine: info.engineType, tools: tools.length, checkedAt: Date.now() }
  if (kind === 'report') {
    const tasks = engine.taskStore.listTasks({})
    const workers = conductor.listWorkers('')
    const { schedules } = await mcpHandler.callTool('schedule_list', {})
    if (![tasks, workers, schedules].every(Array.isArray)) throw new Error('Invalid report response')
    summary.tasks = tasks.length
    summary.workers = workers.length
    summary.running = workers.filter(w => w.status === 'running').length
    summary.failed = workers.filter(w => w.status === 'failed').length
    summary.schedules = schedules.length
  }
  return summary
}