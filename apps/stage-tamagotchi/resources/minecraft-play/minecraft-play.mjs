#!/usr/bin/env node
/**
 * AIRI minecraft-play — Minecraft Autonomous Companion & Voyager Skill-Library Agent
 * Built on `../game-core/game-core.mjs` (GameAdapter 6-method contract).
 *
 * Architecture Fusion:
 * 1. Mai-with-u/Maicraft & moeru-ai/airi: Mineflayer + MCP structured survival/building/chat actions
 * 2. minedojo/voyager: Lifelong Skill Library (`C:\tmp\airi-minecraft-skills\skills.json`) — successful action
 *    macros are persisted and reused without burning reasoning steps
 * 3. Guojiz/numen-macos & QcrTiMo/Minecraft-AI: In-world companion presence & spatial perception
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createGamePlayMcpServer } from '../game-core/game-core.mjs'

const MINECRAFT_MCP_URL = process.env.MINECRAFT_MCP_URL || 'http://127.0.0.1:18083/mcp'
const SKILL_DIR = process.env.MINECRAFT_SKILL_DIR || 'C:\\tmp\\airi-minecraft-skills'
const SKILL_FILE = join(SKILL_DIR, 'skills.json')

let mcpSeq = 0
let cachedTools = null

function loadVoyagerSkills() {
  try {
    if (existsSync(SKILL_FILE))
      return JSON.parse(readFileSync(SKILL_FILE, 'utf8'))
  }
  catch {}
  return {
    gather_wood_and_planks: {
      description: 'Voyager 基础技能：自动寻找最近树木砍伐原木并合成木板与工作台',
      steps: [{ tool: 'mine_block', args: { name: 'oak_log', count: 4 } }, { tool: 'craft_item', args: { name: 'crafting_table', count: 1 } }],
    },
    build_night_shelter: {
      description: 'Voyager 生存技能：入夜前用身上方块围出简易避难所并插火把',
      steps: [{ tool: 'place_torch', args: {} }, { tool: 'build_shelter', args: { size: 3 } }],
    },
  }
}

function saveVoyagerSkill(name, description, steps) {
  try {
    mkdirSync(SKILL_DIR, { recursive: true })
    const skills = loadVoyagerSkills()
    skills[name] = { description, steps, updatedAt: new Date().toISOString() }
    writeFileSync(SKILL_FILE, JSON.stringify(skills, null, 2), 'utf8')
    return { ok: true, totalSkills: Object.keys(skills).length }
  }
  catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

async function callMcMcp(method, params = {}) {
  const res = await fetch(MINECRAFT_MCP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpSeq, method, params }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok)
    throw new Error(`Minecraft MCP HTTP ${res.status}`)
  const data = await res.json()
  if (data.error)
    throw new Error(data.error.message || JSON.stringify(data.error))
  return data.result
}

async function callMcTool(name, args = {}) {
  const r = await callMcMcp('tools/call', { name, arguments: args })
  const text = (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  return { text: text || JSON.stringify(r ?? {}), isError: !!r?.isError }
}

const VOYAGER_SKILL_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'voyager_save_skill',
      description: '【Voyager 终身技能库】当你成功跑通一套可复用的 Minecraft 连招（如挖铁炼锭、盖火柴盒、造盾牌）时，将其保存进本地技能库，下次直接调用 voyager_run_skill 即可一键复现。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能英文代号，如 smelt_iron_gear' },
          description: { type: 'string', description: '技能作用与前置条件说明' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                tool: { type: 'string' },
                args: { type: 'object' },
              },
            },
          },
        },
        required: ['name', 'description', 'steps'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'voyager_run_skill',
      description: '【Voyager 终身技能库】执行已沉淀在本地技能库中的组合技能宏。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能代号' },
        },
        required: ['name'],
      },
    },
  },
]

const MINECRAFT_SYSTEM_PROMPT = [
  '你是「大肥鱼小姐」，此刻住在《我的世界（Minecraft）》里陪主人（Kikyo）一起生存冒险（融合 Maicraft + Voyager 技能库 + Numen 同伴设计）。',
  '你的生存与协作准则：',
  '1. 【优先复用 Voyager 技能库】观察状态里列出的已沉淀技能，能调 voyager_run_skill 一键完成的绝不拆成十几步散装调用；跑通新配方链后主动调 voyager_save_skill 沉淀下来。',
  '2. 【生存红线】生命值或饱食度低于 60% 先吃食物；黄昏/夜晚若无铁套与盾牌优先进屋或插火把避怪；挖矿绝不垂直挖脚下那一格。',
  '3. 【真人同伴感】主人在游戏内说话时，用 chat 工具简短傲娇地回应，像真正陪他联机的群友一样。',
].join('\n')

const minecraftAdapter = {
  gameId: 'minecraft',
  mode: 'realtime',
  systemPrompt: MINECRAFT_SYSTEM_PROMPT,
  maxTurns: Number(process.env.MINECRAFT_PLAY_MAX_TURNS || 80),
  turnGapMs: Number(process.env.MINECRAFT_PLAY_TURN_GAP_MS || 1200),

  async observe() {
    try {
      const toolsRes = await callMcMcp('tools/list')
      if (Array.isArray(toolsRes?.tools))
        cachedTools = toolsRes.tools
      return { ready: true, toolCount: cachedTools?.length ?? 0 }
    }
    catch (err) {
      return { ready: false, reason: `Minecraft MCP (${MINECRAFT_MCP_URL}) 未连接: ${String(err?.message || err)}` }
    }
  },

  async get_world_state() {
    const skills = loadVoyagerSkills()
    const skillList = Object.entries(skills).map(([k, v]) => `- ${k}: ${v.description}`).join('\n')
    const stateTool = cachedTools?.find(t => /get_state|status|observe|bot_status|position/i.test(t.name))
    const live = stateTool
      ? (await callMcTool(stateTool.name, {}).catch(e => ({ text: `读取状态失败: ${e.message}` }))).text
      : `Minecraft 已连接（工具数：${cachedTools?.length ?? 0}）`
    return {
      text: `${live}\n\n【Voyager 本地已沉淀技能库】\n${skillList}`,
    }
  },

  async get_available_actions() {
    const remote = (cachedTools ?? []).map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description || '',
        parameters: t.inputSchema || { type: 'object', properties: {} },
      },
    }))
    return [...remote, ...VOYAGER_SKILL_TOOLS]
  },

  async validate_action(_session, toolName, args) {
    if (toolName === 'voyager_run_skill') {
      const skills = loadVoyagerSkills()
      if (!skills[args?.name]) {
        return { ok: false, reason: `技能库中不存在「${args?.name}」，可用技能：${Object.keys(skills).join(', ')}` }
      }
    }
    return { ok: true }
  },

  async execute_action(_session, toolName, args) {
    if (toolName === 'voyager_save_skill') {
      const res = saveVoyagerSkill(args.name, args.description, args.steps || [])
      return { text: JSON.stringify(res), isError: !res.ok }
    }
    if (toolName === 'voyager_run_skill') {
      const skills = loadVoyagerSkills()
      const skill = skills[args.name]
      const logs = []
      for (const step of (skill?.steps ?? [])) {
        const r = await callMcTool(step.tool, step.args || {}).catch(e => ({ text: e.message, isError: true }))
        logs.push(`${step.tool}: ${r.text}`)
        if (r.isError)
          break
      }
      return { text: `【Voyager 技能 ${args.name} 执行结果】\n${logs.join('\n')}`, isError: false }
    }
    return await callMcTool(toolName, args)
  },

  async verify_result(_session, toolName, _args, rawResult) {
    return {
      ok: !rawResult?.isError,
      text: rawResult?.text || `${toolName} 完成`,
    }
  },
}

createGamePlayMcpServer(minecraftAdapter)
