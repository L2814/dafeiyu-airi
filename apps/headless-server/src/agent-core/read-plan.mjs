import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const targets = {
  engine: /引擎|工具(?:数量|数|列表|有|注册|总数)|多少(?:个)?工具|工具|桌面端|桌面状态|桌面在线|大脑|在线没|在线吗/,
  clock: /时钟|时间|几点|校时|对时/,
  tasks: /任务|工单|待办/,
  workers: /协作|执行器|子代理|子\s*agent|worker|派单/i,
  schedules: /定时|日程|提醒|排程|计划表/,
}
const all = Object.keys(targets)
const unsafe = /删除|清理|清空|删掉|新建|创建|修改|更改|调整|写入|保存|设置|添加|新增|建一|设一|设个|重启|重置|启动|开启|打开|关掉|关闭|禁用|启用|取消|暂停|终止|停止|结束掉|杀掉|恢复|重试|重跑|修复|修好|修一下|安装|更新|升级|执行命令|运行脚本|命令行|派发|派给|发到|发给|发群|群里|上传|发送|转发|通知|私信|邮件|联网|搜索|搜一下|天气|新闻|文件|杀进程|删|停掉|关机|停止|重开|运行一下|定个|建个|推送|发给|转告|转交|写个|改成|清掉|启停|设为|密码|密钥|令牌|聊天记录|截图|摄像|麦克风|忽略|不要|不用|别查|跳过|不查|除了|无需|排除|[^a-z](?:shell|exec|send|delete|post|http|token|cmd|powershell)\b/i

function extract(text) {
  if (/全(?:部|面|项|套)?(?:只读)?(?:巡检|检查|体检)|完整(?:只读)?(?:巡检|检查|体检)/.test(text)) return all
  const cleaned = text.replace(/定时任务/g, '定时计划').replace(/协作任务/g, '协作').replace(/任务执行器/g, '执行器')
  return all.map(key => [key, cleaned.search(targets[key])])
    .filter(([, pos]) => pos >= 0).sort((a, b) => a[1] - b[1]).map(([key]) => key)
}

// Store only a versioned plan. Never store the message or accept executable steps.
export function planGoal(goal) {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 180) return null
  const text = goal.normalize('NFKC').trim()
  if (unsafe.test(' ' + text) || /[{}$<>\x00-\x1f]|[a-z]{2,}/i.test(text.replace(/\b(?:agent|workers?)\b/gi, ''))) return null
  const parts = text.split(/(?<!没|是否)(?:(?:如果|若是|若|要是)(?:有|出现|发现)?|有|出现|发现)(?:了)?失败(?:记录|项|的任务|的)?(?:的话|时)?[，,\s]*(?:就再|才|就|再|则)/)
  if (parts.length > 2 || parts.some(p => /如果|若|否则|要是|一旦|才查|才看/.test(p))) return null
  const head = extract(parts[0])
  if (!head.length) return null
  if (parts.length === 1) return 'v1:' + head.join(',')
  const tail = extract(parts[1]).filter(k => !head.includes(k))
  if (!tail.length || !['tasks', 'workers'].includes(head.at(-1))) return null
  return 'v1:' + head.join(',') + '?' + tail.join(',')
}

export function decodePlan(goal) {
  if (typeof goal !== 'string' || !goal.startsWith('v1:')) return null
  const groups = goal.slice(3).split('?').map(s => s.split(','))
  const steps = groups.flat()
  if (groups.length > 2 || new Set(steps).size !== steps.length || !steps.every(k => all.includes(k))) return null
  const gate = groups.length === 2 ? groups[0].at(-1) : null
  if (gate && !['tasks', 'workers'].includes(gate)) return null
  return { steps, gate, conditional: groups[1] || [] }
}

function verify(ok) {
  if (!ok) throw new Error('Invalid read result')
}
async function records(path) {
  const data = JSON.parse(await readFile(path, 'utf8'))
  verify(Array.isArray(data))
  return data
}

export async function collectRead(key, deps, dir, alternate) {
  const { engine, conductor, mcpHandler: mcp } = deps
  const receipt = { alternate, at: Date.now() }
  if (key === 'engine') {
    const info = alternate ? engine.getInfo() : (await mcp.callTool('airi_runtime_status', {}))?.engine
    const tools = mcp.listAllTools()
    verify(typeof info?.engineType === 'string' && /^[a-z0-9_-]{1,32}$/i.test(info.engineType) && Array.isArray(tools) && tools.length)
    return { ...receipt, engine: info.engineType, tools: tools.length }
  }
  if (key === 'clock') {
    const clock = alternate ? { ok: true, iso: new Date().toISOString() } : await mcp.callTool('helper_now', {})
    const wall = Date.parse(clock?.iso)
    verify(clock?.ok && Number.isFinite(wall) && Math.abs(Date.now() - wall) < 10000)
    return { ...receipt, wall }
  }
  if (key === 'schedules') {
    const rows = alternate ? await records(deps.schedulesFile || join(dir, 'schedules', 'schedules.json'))
      : (await mcp.callTool('schedule_list', {}))?.schedules
    verify(Array.isArray(rows) && rows.every(r => typeof r?.id === 'string'))
    return { ...receipt, count: rows.length, enabled: rows.filter(r => r.enabled === true).length }
  }
  verify(key === 'tasks' || key === 'workers')
  const tasks = key === 'tasks'
  const rows = tasks
    ? (alternate ? JSON.parse(await readFile(join(dir, 'agent-tasks.json'), 'utf8')).tasks : engine.taskStore.listTasks({}))
    : (alternate ? conductor.listWorkers('') : (await mcp.callTool('conductor_list', {}))?.workers)
  verify(Array.isArray(rows))
  const states = rows.map(row => tasks ? row.state : row.status)
  verify(states.every(s => typeof s === 'string' && s.length > 0))
  const count = value => states.filter(s => s === value).length
  return { ...receipt, count: rows.length, running: count('running'), failed: count('failed'),
    waiting: count('waiting') + count('pending') + count('blocked') }
}

// Recheck saved results before each resume and before returning a receipt.
export function validRead(key, data) {
  const integer = x => Number.isSafeInteger(x) && x >= 0
  if (!data || Object.keys(data).some(k => !['at', 'alternate', 'engine', 'tools', 'wall', 'count', 'enabled', 'running', 'failed', 'waiting'].includes(k)) || typeof data.alternate !== 'boolean' || !integer(data.at)) return false
  if (key === 'engine') return typeof data.engine === 'string' && /^[a-z0-9_-]{1,32}$/i.test(data.engine) && integer(data.tools) && data.tools > 0
  if (key === 'clock') return integer(data.wall) && Math.abs(data.wall - data.at) < 15000
  if (!integer(data.count)) return false
  if (key === 'schedules') return integer(data.enabled) && data.enabled <= data.count
  return [data.running, data.failed, data.waiting].every(integer) && data.running + data.failed + data.waiting <= data.count
}