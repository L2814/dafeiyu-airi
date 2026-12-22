#!/usr/bin/env node
import process from 'node:process'
import readline from 'node:readline'
import { createGamePackService } from './game-pack-lib.mjs'

const service = createGamePackService()

export const GAME_PACK_TOOLS = [
  {
    name: 'game_pack_catalog',
    description: '查看 AIRI 游戏工具与经验包总览：检查星露谷(:18080)/异星工厂(:18084)/环世界(:18087)/Minecraft(:18083) 哪些 MCP 桥当前在线、可用经验条数与 6 阶段通关进度。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'game_skill_search',
    description: '按游戏和关键词检索游戏攻略、工具契约、批评标准与历史踩坑经验，返回排序后的条目与片段（用 game_skill_read 读全文）。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', description: '可选：stardew / factorio / rimworld / minecraft / common / all' },
        query: { type: 'string', description: '搜索关键词，如 sprinkler、矿洞、furnace、CLI、crumble' },
        limit: { type: 'number', description: '返回条数上限（默认 12）' },
      },
    },
  },
  {
    name: 'game_skill_read',
    description: '读取指定游戏攻略/契约全文或章节；星露谷支持读取 id="stardew-board"（当前 shared board 与 goals）和 id="stardew-season-plan"。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'skill ID（从 game_skill_search 返回，如 stardew-guide:farming、factorio:00-tool-contract、stardew-board）' },
        section: { type: 'string', description: '可选：只读取包含该关键词的二级标题章节' },
        maxChars: { type: 'number', description: '最大返回字符数（默认 4500）' },
      },
      required: ['id'],
    },
  },
  {
    name: 'game_skill_save',
    description: '把局内验证成功的新技巧、工具参数避坑或配比经验永久保存到 game-pack 经验库，供后续对话与游戏会话复用。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', description: 'stardew / factorio / rimworld / minecraft / common' },
        title: { type: 'string', description: '简短经验标题' },
        content: { type: 'string', description: '具体、可验证的做法与注意事项（Markdown）' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选标签列表' },
      },
      required: ['game', 'title', 'content'],
    },
  },
  {
    name: 'game_milestone_status',
    description: '查看指定游戏当前 6 阶段通关里程碑 DAG 与唯一验收判据。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', description: 'factorio / stardew / rimworld / all（默认 all）' },
      },
    },
  },
  {
    name: 'game_milestone_advance',
    description: '只有在游戏状态查询核实达标后，记录达标证据并推进当前游戏的里程碑阶段。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['factorio', 'stardew', 'rimworld'] },
        evidence: { type: 'string', description: '已通过游戏工具核实的具体数值/事实证据' },
      },
      required: ['game', 'evidence'],
    },
  },
  {
    name: 'game_bridge_tools',
    description: '动态探测某款正在运行的游戏 MCP 桥（18080/18084/18087/18083）当前暴露的真实工具与参数 Schema；支持游戏在 AIRI 启动之后才打开。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['stardew', 'factorio', 'rimworld', 'minecraft'] },
        filter: { type: 'string', description: '可选：按工具名或描述过滤' },
      },
      required: ['game'],
    },
  },
  {
    name: 'game_bridge_call',
    description: '通过统一代理直接调用某款在线游戏 MCP 桥的工具（例如 stardew 的 get_state / daily_settle，factorio 的 status / walk_to，rimworld 的 rw_read_colony_digest）。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['stardew', 'factorio', 'rimworld', 'minecraft'] },
        tool: { type: 'string', description: '目标游戏 MCP 的精确工具名（可先用 game_bridge_tools 确认）' },
        arguments: { type: 'object', description: '传给目标工具的参数对象' },
      },
      required: ['game', 'tool'],
    },
  },
]

function asTextContent(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
  return { content: [{ type: 'text', text }] }
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'game_pack_catalog': {
      const cat = await service.listBridgeStatuses()
      return asTextContent(cat)
    }
    case 'game_skill_search':
      return asTextContent(service.searchSkills(args))
    case 'game_skill_read':
      return asTextContent(service.readSkill(args))
    case 'game_skill_save':
      return asTextContent(service.saveSkill(args))
    case 'game_milestone_status':
      return asTextContent(await service.getMilestoneStatus(args.game || 'all'))
    case 'game_milestone_advance':
      return asTextContent(await service.advanceMilestone(args.game, args.evidence))
    case 'game_bridge_tools':
      return asTextContent(await service.listBridgeTools(args.game, args.filter))
    case 'game_bridge_call': {
      const out = await service.callBridgeTool(args.game, args.tool, args.arguments || {})
      return {
        ...asTextContent(out),
        ...(out.isError ? { isError: true } : {}),
      }
    }
    default:
      return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] }
  }
}

export async function dispatchJsonRpc(req) {
  const { id, method, params } = req || {}
  if (id === undefined)
    return null
  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'airi-game-pack', version: '1.0.0' },
        },
      }
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: GAME_PACK_TOOLS } }
    }
    if (method === 'tools/call') {
      const res = await handleToolCall(params?.name, params?.arguments || {})
      return { jsonrpc: '2.0', id, result: res }
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  }
  catch (err) {
    return { jsonrpc: '2.0', id, error: { code: -32603, message: err?.message || String(err) } }
  }
}

const isEntrypoint = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').replace(/^([a-z]):/i, m => m))
if (process.argv[1]?.endsWith('game-pack-mcp.mjs')) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', async (line) => {
    const s = line.trim()
    if (!s)
      return
    let req
    try {
      req = JSON.parse(s)
    }
    catch {
      return
    }
    const resp = await dispatchJsonRpc(req)
    if (resp)
      process.stdout.write(`${JSON.stringify(resp)}\n`)
  })
}
