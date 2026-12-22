#!/usr/bin/env node
/**
 * AIRI Fleet MCP Server (airi-fleet-mcp.mjs)
 * Gives OpenCode Brain direct code-mode control over AIRI's subordinate game executors & auto-watchdog
 * via oc-brain's local Fleet HTTP API (default http://127.0.0.1:18800/fleet/*).
 */
import process from 'node:process'
import readline from 'node:readline'

const BRAIN_URL = process.env.OC_BRAIN_URL || 'http://127.0.0.1:18800'

async function callBrain(path, method = 'GET', body) {
  const res = await fetch(`${BRAIN_URL}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12_000),
  })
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

const TOOLS = [
  {
    name: 'fleet_status',
    description: '获取所有游戏桥接与 AIRI 麾下执行器（stardew/rimworld/factorio/minecraft）的实时在线状态、tick、摘要与最近日志。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'start_executor',
    description: '由 AIRI 亲自启动指定游戏的专属执行器子智能体（stardew / rimworld / factorio / minecraft），开始自主游玩与盯梢。',
    inputSchema: {
      type: 'object',
      properties: {
        gameId: { type: 'string', enum: ['stardew', 'rimworld', 'factorio', 'minecraft'], description: '游戏 ID' },
        goal: { type: 'string', description: '可选：下达给该游戏执行器的当前主线目标' },
      },
      required: ['gameId'],
    },
  },
  {
    name: 'stop_executor',
    description: '停止指定的游戏执行器子智能体。',
    inputSchema: {
      type: 'object',
      properties: {
        gameId: { type: 'string', enum: ['stardew', 'rimworld', 'factorio', 'minecraft'] },
      },
      required: ['gameId'],
    },
  },
  {
    name: 'watchdog_sweep',
    description: '立即执行一次全局多游戏巡检，并在发现离线或游戏卡死时自动向 antigravity 与 DSH 总线上报 BUG。',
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
        serverInfo: { name: 'airi-fleet-mcp', version: '1.0.0' },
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
      if (name === 'fleet_status')
        out = await callBrain('/fleet/status')
      else if (name === 'start_executor')
        out = await callBrain('/fleet/control', 'POST', { gameId: args.gameId, action: 'start', goal: args.goal })
      else if (name === 'stop_executor')
        out = await callBrain('/fleet/control', 'POST', { gameId: args.gameId, action: 'stop' })
      else if (name === 'watchdog_sweep')
        out = await callBrain('/watchdog', 'POST', { runNow: true })
      else
        throw new Error(`Unknown tool: ${name}`)
      return reply({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } })
    }
    catch (err) {
      return reply({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] } })
    }
  }
  return reply({ jsonrpc: '2.0', id, result: {} })
})

process.stderr.write('[airi-fleet-mcp] ready\n')
