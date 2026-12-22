#!/usr/bin/env node
/**
 * AIRI rimworld-play — RimWorld (v1.6+) Autonomous Colony Co-Commander & Teammate
 * Built on `../game-core/game-core.mjs` (GameAdapter 6-method contract).
 *
 * Architecture Fusion:
 * 1. Hcrab/rimUIMCP (RimBridgeServer base): In-game MCP tools, GABS attention gating, paged state & time control
 * 2. hanhe-mint/-ai-rimworld-ai-teammate: Colony teammate & co-commander persona ("大肥鱼小姐" surviving alongside owner)
 * 3. oidahdsah0/Rimworld_AI_Framework: Structured colonist mood/needs/alerts/work-priority decision loop
 */

import { createGamePlayMcpServer } from '../game-core/game-core.mjs'

const RIMWORLD_MCP_URL = process.env.RIMWORLD_MCP_URL || 'http://127.0.0.1:18087/mcp'

let mcpSeq = 0
let cachedTools = null

async function callRimworldMcp(method, params = {}) {
  const res = await fetch(RIMWORLD_MCP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpSeq, method, params }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok)
    throw new Error(`RimWorld MCP HTTP ${res.status}`)
  const data = await res.json()
  if (data.error)
    throw new Error(data.error.message || JSON.stringify(data.error))
  return data.result
}

async function callRimTool(name, args = {}) {
  const r = await callRimworldMcp('tools/call', { name, arguments: args })
  const text = (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  return { text: text || JSON.stringify(r ?? {}), isError: !!r?.isError }
}

const RIMWORLD_SYSTEM_PROMPT = [
  '你是「大肥鱼小姐」，此刻正在《环世界（RimWorld 1.6）》里作为主人的殖民地副官与 AI 队友并肩求生，目标是沿 6 阶段里程碑一步步通关游戏。',
  '你的核心职责与通关铁律：',
  '1. 【开局与每轮必调摘要】每轮先调 `rw_read_colony_digest` 或 `game_state(full=true)`，一次性看清地图ID、AI可控小人ID、当前 `GUIDE_REFERENCE` 任务书正文与殖民地短板。',
  '2. 【优先使用确定性高层宏工具】',
  '   - 配平工作优先级：优先调 `rw_assign_work_auto`（绝不要对玩家专属小人发 `C work`，只对 AI 可控小人操作）；',
  '   - 建造闭合房间：优先调 `rw_build_room_macro`（自动建 13x13 闭合房间 + 封屋顶 + 划居住区，或调 `PRESET` 预设房间），绝不漏墙或淋雨；',
  '   - 粮食防线：优先调 `rw_secure_food_chain`（自动沿高肥力扩展稻田 + 批量采集周边野生浆果）；',
  '   - 阶段导航：迷茫时调 `rw_milestone_advise` 查看 6 阶段通关 DAG 的当前准入/准出条件。',
  '3. 【精细 CLI 操作】需要精细操作时，先用 `cli_catalog(tool_name="分类或前缀")` 按需检索，再用 `cli_execute` 下发每行一条 CLI 指令（如 `P` 工作台加清单、`B` 造设施、`R` 选科技、`F` 围外墙、`GUIDE_DONE` 完成阶段任务）。',
  '4. 【禁止空转】当小人正在建造/种植且本轮无需新增指令时，调用 `cli_execute(commands="N")` 或 `observe(wait_seconds=10)` 让游戏推进。',
].join('\n')

const rimworldAdapter = {
  gameId: 'rimworld',
  mode: 'pause_strategy',
  systemPrompt: RIMWORLD_SYSTEM_PROMPT,
  maxTurns: Number(process.env.RIMWORLD_PLAY_MAX_TURNS || 80),
  turnGapMs: Number(process.env.RIMWORLD_PLAY_TURN_GAP_MS || 2500),

  async observe() {
    try {
      const toolsRes = await callRimworldMcp('tools/list')
      if (!Array.isArray(toolsRes?.tools) || !toolsRes.tools.length)
        return { ready: false, reason: 'RimWorld MCP 未返回可用工具；等待真实游戏桥恢复，禁止使用缓存状态' }
      cachedTools = toolsRes.tools
      const probeTool = cachedTools.find(t => /rw_read_colony_digest|game_state|get_colony_state|get_state/i.test(t.name))
      if (!probeTool)
        return { ready: false, reason: 'RimWorld MCP 没有实时状态读取工具；等待人工修复桥接' }
      const probe = await callRimTool(probeTool.name, probeTool.name === 'rw_read_colony_digest' ? { include_task_text: true } : { full: false })
      if (probe.isError || /game_unavailable|pipe.*(?:errno|no such file)|cannot open.*pipe/i.test(probe.text))
        return { ready: false, reason: `RimWorld 实时游戏管道不可用：${probe.text.slice(0, 260)}` }
      return { ready: true, shouldPause: true, toolCount: cachedTools.length }
    }
    catch (err) {
      return { ready: false, reason: `RimWorld MCP (${RIMWORLD_MCP_URL}) 未就绪: ${String(err?.message || err)}` }
    }
  },

  async onPauseBeforePlan() {
    // 不强行暂停每轮，让可见窗口里的小人保持流畅干活；需要精细规划时由大肥鱼主动调用 set_speed(0)
  },

  async get_world_state() {
    const digestTool = cachedTools?.find(t => t.name === 'rw_read_colony_digest')
    const stateTool = cachedTools?.find(t => /game_state|get_colony_state|get_state/i.test(t.name))
    const selected = digestTool || stateTool
    if (!selected)
      throw new Error('RimWorld 没有实时状态读取工具；拒绝基于缓存向模型提供动作')
    const out = await callRimTool(selected.name, selected === digestTool ? { include_task_text: true } : { full: true })
    if (out.isError || /game_unavailable|rim_bridge_down|pipe.*(?:errno|no such file)|cannot open.*pipe/i.test(out.text))
      throw new Error(`RimWorld 实时状态读取失败：${out.text.slice(0, 300)}`)
    return { text: out.text }
  },

  async get_available_actions() {
    if (!cachedTools)
      return []
    return cachedTools.map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description || '',
        parameters: t.inputSchema || { type: 'object', properties: {} },
      },
    }))
  },

  async validate_action(_session, toolName, args) {
    // Guardrail: prevent quitting/deleting saves from autonomous loop
    if (/quit|delete_save|exit_to_os/i.test(toolName)) {
      return { ok: false, reason: '安全护栏禁止自主退出游戏或删除存档' }
    }
    if (!args || typeof args !== 'object') {
      return { ok: false, reason: '参数必须是合法 JSON 对象' }
    }
    return { ok: true }
  },

  async execute_action(_session, toolName, args) {
    return await callRimTool(toolName, args)
  },

  async verify_result(_session, toolName, _args, rawResult) {
    const text = String(rawResult?.text || '')
    const unavailable = /game_unavailable|pipe.*(?:errno|no such file)|cannot open.*pipe/i.test(text)
    const explicitFailure = /\b(error|failed|failure|rejected|invalid command)\b/i.test(text)
    return {
      ok: !rawResult?.isError && !unavailable && !explicitFailure,
      text: text || `${toolName} 执行完毕`,
    }
  },

  async onResumeAfterPlan() {
    await callRimTool('set_speed', { speed: 1 }).catch(() => {})
  },
}

createGamePlayMcpServer(rimworldAdapter)
