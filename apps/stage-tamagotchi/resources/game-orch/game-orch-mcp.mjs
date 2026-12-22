#!/usr/bin/env node
/**
 * AIRI Game Orchestration MCP Server (game-orch-mcp.mjs)
 * 把 oc-brain 的 /games/up | /games/down | /games/status 暴露成 MCP 工具，给 AIRI（大肥鱼小姐）用。
 *
 * 安全边界：brain 只监听 127.0.0.1，且 game_up/game_down 会在主人桌面拉起/停止真实游戏进程；
 * QQ 侧 TOOL_RISK 已把这三个工具标成 danger（仅主人私聊可用）。
 *
 * 环境变量：OC_BRAIN_URL（默认 http://127.0.0.1:18800）
 */
import process from 'node:process'
import readline from 'node:readline'

const BRAIN_URL = process.env.OC_BRAIN_URL || 'http://127.0.0.1:18800'

async function callBrain(path, method = 'GET', body, timeoutMs = 15_000) {
  let res
  try {
    res = await fetch(`${BRAIN_URL}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  }
  catch (err) {
    throw new Error(`oc-brain 不可达 (${BRAIN_URL}${path})：${err?.message || err}`)
  }
  const text = await res.text()
  if (!res.ok)
    throw new Error(`oc-brain ${path} HTTP ${res.status}: ${text}`)
  try {
    return JSON.parse(text)
  }
  catch {
    return { raw: text }
  }
}

function fmtSteps(out) {
  if (!out || typeof out !== 'object')
    return String(out)
  const lines = []
  if (Array.isArray(out.log))
    lines.push(...out.log.map(String))
  const steps = out.steps && typeof out.steps === 'object' ? out.steps : {}
  const stepLines = Object.entries(steps).map(([k, v]) => `  - ${k}: ${v?.ok ? 'OK' : 'NOT READY'} ${v?.detail || v?.error || ''}`.trimEnd())
  if (stepLines.length)
    lines.push('', '步骤状态：', ...stepLines)
  lines.push('', `结论：${out.ok ? '成功' : '失败'}${out.error ? ` · ${out.error}` : ''}${out.failedStep ? ` · 卡在 ${out.failedStep}` : ''}`)
  return lines.join('\n')
}

function fmtStatus(out) {
  if (!out || !out.games)
    return JSON.stringify(out, null, 2)
  const lines = []
  for (const [id, g] of Object.entries(out.games)) {
    lines.push(`## ${g.name || id} (${id}) — ${g.running ? '运行中' : '未运行'} · ${g.implemented || '?'}`)
    for (const [k, s] of Object.entries(g.steps || {}))
      lines.push(`  - ${k}: ${s?.ok ? 'OK' : 'OFF'} ${s?.label || ''} ${s?.detail || ''}`.trimEnd())
    if (g.reason)
      lines.push(`  说明：${g.reason}`)
    if (g.missing)
      lines.push(`  缺什么：${g.missing}`)
  }
  if (out.extras && Number.isFinite(out.extras.pendingJobs))
    lines.push('', `团队待办队列：${out.extras.pendingJobs} 条 pending`)
  if (out.updatedAt)
    lines.push('', `更新于 ${out.updatedAt}`)
  return lines.join('\n')
}

const TOOLS = [
  {
    name: 'game_up',
    description: '一键把某个游戏栈拉起来：依次启动 服务端 → MCP 桥 → brain 执行器，每步轮询健康（超时 120s），返回一步一行的进度；失败会说清卡在哪一步、进程 PID、端口状态和日志尾部 20 行。目前完整支持 factorio；stardew/rimworld 只能查状态（本体需人工从 Steam 启动）。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['factorio', 'stardew', 'rimworld'], description: '游戏 ID' },
      },
      required: ['game'],
    },
  },
  {
    name: 'game_down',
    description: '停掉某个游戏栈：按进程命令行特征只停本工具拉起的那一套（服务端/桥/执行器），等端口释放并确认进程消失。绝不误杀 AIRI/OpenCode/其它游戏进程，绝不重启 Steam 客户端。目前完整支持 factorio。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['factorio', 'stardew', 'rimworld'], description: '游戏 ID' },
      },
      required: ['game'],
    },
  },
  {
    name: 'game_status',
    description: '查看三个游戏（factorio/stardew/rimworld）的实时状态：服务端端口/RCON、MCP 桥、brain 执行器、游戏本体进程是否在线，以及团队待办队列。',
    inputSchema: { type: 'object', properties: {} },
  },
]

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const reply = obj => process.stdout.write(`${JSON.stringify(obj)}\n`)

rl.on('line', async (line) => {
  const s = line.trim()
  if (!s)
    return
  let msg
  try {
    msg = JSON.parse(s)
  }
  catch {
    return
  }
  const { id, method, params } = msg
  if (id === undefined)
    return
  if (method === 'initialize') {
    return reply({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'game-orch-mcp', version: '1.0.0' },
      },
    })
  }
  if (method === 'tools/list') {
    return reply({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
  }
  if (method === 'tools/call') {
    try {
      const name = params?.name
      const args = params?.arguments || {}
      let out
      let text
      if (name === 'game_status') {
        out = await callBrain('/games/status', 'GET', undefined, 20_000)
        text = fmtStatus(out)
      }
      else if (name === 'game_up') {
        // 3 步 × 120s 上限 + 余量：给足 480s，避免 MCP 客户端先超时
        out = await callBrain('/games/up', 'POST', { game: String(args.game || '') }, 480_000)
        text = fmtSteps(out)
      }
      else if (name === 'game_down') {
        out = await callBrain('/games/down', 'POST', { game: String(args.game || '') }, 120_000)
        text = fmtSteps(out)
      }
      else {
        throw new Error(`Unknown tool: ${name}`)
      }
      return reply({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } })
    }
    catch (err) {
      return reply({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] } })
    }
  }
  return reply({ jsonrpc: '2.0', id, result: {} })
})

process.stderr.write('[game-orch-mcp] ready\n')
