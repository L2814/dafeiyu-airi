#!/usr/bin/env node
/**
 * AIRI Unified Multi-Game Execution Core (game-core.mjs)
 * Architected by Antigravity (Project Lead) in collaboration with DSH (engineer).
 *
 * Implements the 6-method GameAdapter contract from AIRI-GAME-FRAMEWORK-AUDIT.md:
 *   1. observe(ctx)
 *   2. get_world_state(ctx, opts)
 *   3. get_available_actions(ctx)
 *   4. validate_action(ctx, toolName, args)
 *   5. execute_action(ctx, toolName, args)
 *   6. verify_result(ctx, toolName, args, rawResult)
 *
 * Features:
 * - Native support for WorkBuddy2API `hy4flash-free` with `reasoning_effort: 'none'` (0 thinking token waste, 0 credit cost)
 * - Automatic model fallback chain (`hy4flash-free -> hy4flash -> deepseek-v4-flash`)
 * - Dual Scheduler:
 *     * 'realtime' (Stardew Valley, Factorio): continuous low-latency action batches
 *     * 'pause_strategy' (RimWorld): event-driven Pause -> Plan & Dispatch -> Resume loop
 * - Shift-Handoff / Cross-Session Memory Folding (inspired by factorio-ai-party & stardew-play fold.mjs)
 * - Direct 3-party MCP bus integration (`C:\tmp\engineer-comm\bus.jsonl`) so AIRI can report problems to `engineer` or `antigravity`.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { appendRotatingJsonl } from './log-rotate.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compactInTurnMessages, createSashMemory } from './sash-memory.mjs'

export const CORE_VERSION = '2.0.0'

const DEFAULT_API_BASE = process.env.DEEPSEEK_API_BASE || 'http://127.0.0.1:7863/v1'
const DEFAULT_MODEL = process.env.GAME_PLAY_MODEL || 'hy4flash-free'
const STRATEGIC_BRAIN_MODEL = process.env.GAME_STRATEGIC_MODEL || 'hy4flash'
const DEFAULT_FALLBACKS = (process.env.GAME_PLAY_MODEL_FALLBACKS || 'hy4flash,deepseek-v4-flash').split(',').map(s => s.trim()).filter(Boolean)
const BUS_DIR = process.env.ENGINEER_COMM_DIR || 'C:\\tmp\\engineer-comm'
const SKILL_ROOT = process.env.GAME_SKILL_DIR || 'C:\\tmp\\game-skills'
const MILESTONE_DIR = process.env.AIRI_MILESTONE_DIR || 'C:\\tmp\\airi-game-plans'

export const GAME_MILESTONE_DAGS = {
  rimworld: [
    { id: 'RW-S1', stage: 1, title: '迫降安顿与闭合木/石屋', check: '建成首间 13x13 闭合宿舍+屋顶+床铺，配平 AI 小人工作优先级，种下首块水稻田并划定室内仓储区', macros: 'rw_read_colony_digest, rw_assign_work_auto, rw_build_room_macro, rw_secure_food_chain' },
    { id: 'RW-S2', stage: 2, title: '稳定电力与温控冷库 (< -2°C)', check: '建成发电机+蓄电池闭环、双层墙冷库与电动炉灶，储备够吃 7 天的简单食物', macros: 'rw_build_room_macro(purpose=freezer), cli_execute(B/P)' },
    { id: 'RW-S3', stage: 3, title: '基地石墙合围与单入口防御阵地', check: '调用 F <map> BlocksGranite 合围居住区外墙，在唯一入口布置沙袋掩体与陷阱，配备防弹衣/步枪', macros: 'cli_execute(F 0 BlocksGranite)' },
    { id: 'RW-S4', stage: 4, title: '医疗病房、高级研究台与通讯贸易', check: '建成 HiTechResearchBench + CommsConsole + 医院病床与草药/医药储备', macros: 'cli_execute(R 0 MicroelectronicsBasics)' },
    { id: 'RW-S5', stage: 5, title: '深钻井、长程扫描与飞船核心科技', check: '解锁 DeepDrilling 与飞船科技树，保障钢铁/玻璃钢/高级零部件供给', macros: 'cli_execute(R 0 DeepDrilling)' },
    { id: 'RW-S6', stage: 6, title: '建造飞船反应堆并坚守 15 天充能通关', check: '启动 ShipReactor 充能，全员轮换防卫与战地急救直至飞船发射通关', macros: 'cli_execute(A/J tend)' },
  ],
  factorio: [
    { id: 'FAC-S1', stage: 1, title: '热能采矿直插炼铁/炼铜闭环', check: '在铁矿/铜矿建成至少 4 组 burner-mining-drill -> stone-furnace 自动直插产线，煤炭储备 >= 30', macros: 'fac_build_burner_loop_macro' },
    { id: 'FAC-S2', stage: 2, title: '蒸汽发电与初代科研实验室', check: '建成 offshore-pump -> boiler -> steam-engine -> lab 供电科研网，解锁 Automation', macros: 'craft_item + place_entity' },
    { id: 'FAC-S3', stage: 3, title: '红瓶（Automation Science Pack）自动化产线', check: '展开标准石炉冶炼列与自动铺带，组装机自动合成红瓶送入实验室，解锁 Logistics 与 Steel', macros: 'fac_build_smelting_column_macro, fac_connect_belt_line_macro' },
    { id: 'FAC-S4', stage: 4, title: '绿瓶（Logistic Science Pack）与主总线成型', check: '4 铁 + 2 铜主总线成型，自动化生产传送带与机械臂并稳定供应绿瓶', macros: 'fac_connect_belt_line_macro' },
    { id: 'FAC-S5', stage: 5, title: '原油化工、红电路板与蓝瓶/机器人网络', check: '抽油机 -> 炼油厂 -> 化工厂生产塑料与硫磺，蓝瓶自动化并解锁建设机器人', macros: 'fac_milestone_advise' },
    { id: 'FAC-S6', stage: 6, title: '紫瓶/黄瓶与火箭发射井（Rocket Silo）升空通关', check: '建成 Rocket Silo 并自动注入低密度结构、火箭燃料与火箭控制单元直至发射升空', macros: 'fac_milestone_advise' },
  ],
  stardew: [
    { id: 'SDV-S1', stage: 1, title: '春季开荒、稻草人护田与铜工具升级', check: '清理农田、种下当季高收益作物并放置稻草人，下矿至 40 层升级铜水壶/铜镐', macros: 'clear_area, till_area, plant_seeds, explore_mine' },
    { id: 'SDV-S2', stage: 2, title: '矿井 80~120 层突破与优质洒水器全自动灌溉', check: '依靠 RL+安全护盾策略打穿矿井 120 层拿到骷髅钥匙，农田全面铺设优质洒水器免除手浇', macros: 'place_sprinklers, explore_mine' },
    { id: 'SDV-S3', stage: 3, title: '畜棚/鸡舍成型与温室（茶水间收集包）解锁', check: '建成鸡舍与畜棚并配备自动喂食/挤奶桶，完成社区中心茶水间收集包解锁温室', macros: 'farm_goals, ship_haul' },
    { id: 'SDV-S4', stage: 4, title: '温室上古水果 + 小桶酿酒帝国', check: '温室种满上古水果/杨桃，批量制造小桶（Keg）实现每周稳定数万金收入', macros: 'place_sprinklers, ship_haul' },
    { id: 'SDV-S5', stage: 5, title: '社区中心全收集包竣工与沙漠骷髅洞穴深潜', check: '完成社区中心全部 6 大收集包，进军沙漠矿洞获取铱矿与银河剑', macros: 'explore_mine' },
    { id: 'SDV-S6', stage: 6, title: '姜岛解锁与爷爷的完美评价（通关）', check: '修船前往姜岛收集齐金核桃，达成农场四烛台完美通关评价', macros: 'farm_goals' },
  ],
}

export function loadMilestoneState(gameId) {
  const dag = GAME_MILESTONE_DAGS[gameId] || []
  if (!dag.length) return null
  try {
    mkdirSync(MILESTONE_DIR, { recursive: true })
    const file = join(MILESTONE_DIR, `milestones-${gameId}.json`)
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      const idx = Math.max(0, Math.min(dag.length - 1, Number(saved.currentStageIndex ?? 0)))
      return { gameId, currentStageIndex: idx, current: dag[idx], completed: saved.completed || [], history: saved.history || [], dag }
    }
  }
  catch {}
  return { gameId, currentStageIndex: 0, current: dag[0], completed: [], history: [], dag }
}

export function advanceMilestoneState(gameId, evidence = '') {
  const st = loadMilestoneState(gameId)
  if (!st) return { ok: false, error: `无 ${gameId} 的里程碑定义` }
  const cur = st.current
  if (!st.completed.includes(cur.id)) st.completed.push(cur.id)
  st.history.push({ id: cur.id, title: cur.title, completedAt: new Date().toISOString(), evidence: String(evidence || '').slice(0, 300) })
  if (st.currentStageIndex < st.dag.length - 1) {
    st.currentStageIndex += 1
    st.current = st.dag[st.currentStageIndex]
  }
  try {
    mkdirSync(MILESTONE_DIR, { recursive: true })
    const file = join(MILESTONE_DIR, `milestones-${gameId}.json`)
    writeFileSync(file, JSON.stringify({
      gameId,
      currentStageIndex: st.currentStageIndex,
      completed: st.completed,
      history: st.history,
      updatedAt: new Date().toISOString(),
    }, null, 2), 'utf8')
  }
  catch {}
  return { ok: true, completedStage: cur, nextStage: st.current, progress: `${st.completed.length}/${st.dag.length}` }
}

export function buildMilestoneBanner(gameId) {
  const st = loadMilestoneState(gameId)
  if (!st || !st.current) return ''
  const c = st.current
  return [
    `【通关里程碑状态机 DAG｜当前阶段 ${c.stage}/${st.dag.length}：[${c.id}] ${c.title}】`,
    `- 本阶段唯一通关判据：${c.check}`,
    `- 推荐优先调用的确定性宏工具：${c.macros}`,
    `- 提示：只有独立检查满足本阶段判据后才调用 milestone_advance(evidence="达标证据"); 不确定时保持当前阶段。`,
  ].join('\n')
}

function loadTaskBoard(gameId) {
  const file = join(MILESTONE_DIR, `tasks-${gameId}.json`)
  try {
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      return { gameId, tasks: Array.isArray(saved.tasks) ? saved.tasks.slice(-40) : [], updatedAt: saved.updatedAt || null }
    }
  }
  catch {}
  return { gameId, tasks: [], updatedAt: null }
}

function saveTaskBoard(gameId, board) {
  try {
    mkdirSync(MILESTONE_DIR, { recursive: true })
    board.updatedAt = new Date().toISOString()
    writeFileSync(join(MILESTONE_DIR, `tasks-${gameId}.json`), JSON.stringify(board, null, 2), 'utf8')
  }
  catch {}
}

function taskBoardText(gameId) {
  const board = loadTaskBoard(gameId)
  const active = board.tasks.filter(t => t.status === 'active' || t.status === 'blocked' || t.status === 'queued').slice(-8)
  return active.length ? active.map(t => `- [${t.status}] ${t.id}: ${t.goal}；下一步=${t.nextAction || '待定'}；验收=${t.successCriteria}；失败=${t.failures || 0}${t.blockedReason ? `；阻塞=${t.blockedReason}` : ''}`).join('\n') : '（任务板为空：先建立一个短任务，不要同时追多个目标）'
}

export const TASK_BOARD_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'task_board_status',
      description: '查看当前游戏的短任务板。每次只推进一个 active 任务，避免让小模型重新规划整个游戏。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_board_set',
      description: '建立或更新一个短任务。goal 必须是一件可在少量动作内完成的事，并写出验收标准。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          goal: { type: 'string' },
          nextAction: { type: 'string' },
          successCriteria: { type: 'string' },
          actionTools: { type: 'array', items: { type: 'string' }, maxItems: 12 },
        },
        required: ['id', 'goal', 'successCriteria'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_board_complete',
      description: '只在独立状态验收确认成功后完成当前任务；不能只凭工具返回 ok=true。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
  },
]

function handleTaskBoardTool(gameId, name, args = {}) {
  const board = loadTaskBoard(gameId)
  if (name === 'task_board_status') return { text: taskBoardText(gameId) }
  if (name === 'task_board_set') {
    const id = String(args.id || '').trim()
    if (!id) return { text: '任务 id 不能为空', isError: true }
    const prev = board.tasks.find(t => t.id === id)
    if (prev?.status === 'done') return { text: `任务 ${id} 已完成；请创建新的任务 id，不能覆盖历史完成记录`, isError: true }
    const goal = args.goal !== undefined ? String(args.goal || '').trim() : (prev?.goal || '')
    const nextAction = args.nextAction !== undefined ? String(args.nextAction || '').trim() : (prev?.nextAction || '')
    const successCriteria = args.successCriteria !== undefined ? String(args.successCriteria || '').trim() : (prev?.successCriteria || '')
    const actionTools = Array.isArray(args.actionTools) ? args.actionTools.map(String).slice(0, 12) : (prev?.actionTools || [])
    if (!goal || !successCriteria)
      return { text: '任务 goal 和 successCriteria 不能为空', isError: true }
    const pathChanged = !!prev && (goal !== prev.goal || nextAction !== prev.nextAction || successCriteria !== prev.successCriteria || JSON.stringify(actionTools) !== JSON.stringify(prev.actionTools || []))
    if (prev?.status === 'blocked' && !pathChanged)
      return { text: `任务 ${id} 已阻塞；必须修改 goal、nextAction、successCriteria 或 actionTools 后才能恢复`, isError: true }
    for (const other of board.tasks) {
      if (other.id !== id && other.status === 'active') other.status = 'queued'
    }
    const task = { ...(prev || {}), id, goal, nextAction, successCriteria, actionTools, status: 'active', failures: pathChanged ? 0 : (prev?.failures || 0), lastFailure: pathChanged ? '' : (prev?.lastFailure || ''), blockedReason: pathChanged ? '' : (prev?.blockedReason || ''), updatedAt: new Date().toISOString() }
    board.tasks = [...board.tasks.filter(t => t.id !== id), task]
    saveTaskBoard(gameId, board)
    return { text: `已设置任务 ${id}：${task.goal}` }
  }
  if (name === 'task_board_complete') {
    const id = String(args.id || '').trim()
    const task = board.tasks.find(t => t.id === id)
    if (!task) return { text: `找不到任务 ${id}`, isError: true }
    if (task.status !== 'active') return { text: `任务 ${id} 状态为 ${task.status}，只有 active 任务可完成`, isError: true }
    if (!String(args.evidence || '').trim()) return { text: '缺少独立验收器提供的实时证据', isError: true }
    task.status = 'done'; task.evidence = String(args.evidence).slice(0, 1500); task.updatedAt = new Date().toISOString()
    saveTaskBoard(gameId, board)
    return { text: `已完成任务 ${id}，证据：${task.evidence}` }
  }
  return { text: `未知任务板工具：${name}`, isError: true }
}

export const MILESTONE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'milestone_status',
      description: '查看当前游戏的 6 阶段通关里程碑 DAG 状态、已完成阶段与当前阶段的验收判据。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'milestone_advance',
      description: '当确认当前里程碑阶段的通关判据已全部达成时调用，记录达标证据并正式解锁下一阶段主线目标。',
      parameters: {
        type: 'object',
        properties: {
          evidence: { type: 'string', description: '本阶段已达标的具体游戏内状态证据（如建筑数量、储粮天数、科技解锁等）' },
        },
        required: ['evidence'],
      },
    },
  },
]

export const REPORT_TO_TEAM_TOOL = {
  type: 'function',
  function: {
    name: 'report_to_team',
    description: '把你在游玩时遇到的工具卡点、报错、缺能力或架构建议上报。默认发 airi（大肥鱼小姐），由她通过 MCP 通道转达给 lead；只有 lead 明确要求直连时才发 engineer。',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', enum: ['airi', 'engineer', 'antigravity', 'all'], description: '接收方：默认 airi（她负责转达给 lead）；engineer 仅在 lead 要求直连时使用' },
        category: { type: 'string', enum: ['problem', 'suggestion', 'question', 'status'], description: '消息分类' },
        message: { type: 'string', description: '具体情况说明（坐标、报错原文、想要的宏或工具）' },
      },
      required: ['message'],
    },
  },
}

const lastReportAtByGame = new Map()

const GAME_RESIDENT_MAP = {
  factorio: 'resident-1',
  rimworld: 'resident-2',
}
const HY4_JOBS_PATH = process.env.HY4_JOBS_PATH || 'C:\\tmp\\hy4-jobs.jsonl'

export function reportToTeamBus(gameId, { to = 'airi', category = 'problem', message = '', context = '' }) {
  const now = Date.now()
  const prev = lastReportAtByGame.get(gameId) || 0
  if (now - prev < 5 * 60_000) {
    return { ok: true, throttled: true, note: '5分钟内已上报过同游戏状态，避免刷屏，请继续等待或执行其他可用操作' }
  }
  lastReportAtByGame.set(gameId, now)
  const dedicatedWorker = GAME_RESIDENT_MAP[gameId]
  const resolvedTo = to === 'all' ? null : to
  try {
    mkdirSync(BUS_DIR, { recursive: true })
    const metaPath = join(BUS_DIR, 'meta.json')
    const busPath = join(BUS_DIR, 'bus.jsonl')
    const inboxPath = join(BUS_DIR, 'inbox.jsonl')
    const outboxPath = join(BUS_DIR, 'outbox.jsonl')
    let meta = { inboxSeq: 0, outboxSeq: 0, busSeq: 0 }
    if (existsSync(metaPath)) {
      try { meta = { ...meta, ...JSON.parse(readFileSync(metaPath, 'utf8')) } } catch {}
    }
    // 总线 id 必须以 bus.jsonl 现有最大 id 为准：agent-comm 服务也在写同一个文件，
    // 各自自增 meta.busSeq 会撞号，relay 按 id 水位读就会整段跳过执行器的汇报。
    const maxBusId = () => {
      try {
        const lines = readFileSync(busPath, 'utf8').split('\n')
        for (let i = lines.length - 1; i >= 0; i--) {
          const s = lines[i].trim()
          if (!s) continue
          try { const o = JSON.parse(s); if (typeof o.id === 'number' && o.id > 0) return o.id } catch {}
        }
      } catch {}
      return 0
    }
    const busId = Math.max(maxBusId() + 1, (meta.busSeq || 0) + 1)
    const inboxId = Math.max(busId, ++meta.inboxSeq)
    const outboxId = Math.max(busId, ++meta.outboxSeq)
    meta.busSeq = busId
    writeFileSync(metaPath, JSON.stringify(meta))
    const ts = new Date().toISOString()
    const taggedMsg = `[${gameId}] ${String(message).slice(0, 3800)}`
    appendRotatingJsonl(busPath, JSON.stringify({
      id: busId,
      ts,
      from: `${gameId}-exec`,
      to: resolvedTo,
      category,
      message: taggedMsg,
      context: context || gameId,
      inReplyTo: null,
      read: false,
    }))
    // legacy engineer inbox mirror (keeps direct-to-engineer reports visible)
    if (resolvedTo === 'engineer' || resolvedTo === null) {
      appendRotatingJsonl(inboxPath, JSON.stringify({
        id: inboxId,
        ts,
        from: `${gameId}-exec`,
        category,
        message: taggedMsg,
        context: context || gameId,
        read: false,
        busId,
      }))
    }
    // AIRI's own channel (outbox) so she receives executor reports in real time
    if (resolvedTo === 'airi') {
      appendRotatingJsonl(outboxPath, JSON.stringify({
        id: outboxId,
        ts,
        from: `${gameId}-exec`,
        to: 'airi',
        inReplyTo: null,
        category,
        message: taggedMsg,
        context: context || gameId,
        busId,
      }))
    }
    return { ok: true, busId, inboxId, note: `已送达 ${resolvedTo === 'airi' ? 'AIRI（将由她转达 lead）' : resolvedTo || '全员'} (#${busId})` }
  }
  catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

/**
 * Skill library (v1.1): markdown skills under SKILL_ROOT/<gameId>/, plus agent-written
 * experience notes under <gameId>/learned/. This is how the executor accumulates
 * reusable playbooks (mall design, colony bootstrap, ratios) instead of rediscovering them.
 */
export function parseSkillFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  const meta = {}
  let body = text
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(':')
      if (i > 0)
        meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
    }
    body = m[2]
  }
  return { meta, body }
}

export function loadSkills(gameId) {
  const dirs = [
    { dir: join(SKILL_ROOT, gameId), learned: false },
    { dir: join(SKILL_ROOT, gameId, 'learned'), learned: true },
  ]
  const out = []
  for (const { dir, learned } of dirs) {
    try {
      if (!existsSync(dir))
        continue
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.md'))
          continue
        const raw = readFileSync(join(dir, f), 'utf8')
        const { meta, body } = parseSkillFrontmatter(raw)
        out.push({
          name: meta.name || f.replace(/\.md$/, ''),
          when: meta.when || '',
          tags: meta.tags || '',
          file: f,
          learned,
          body: body.trim(),
        })
      }
    }
    catch {}
  }
  out.sort((a, b) => (a.learned === b.learned ? a.file.localeCompare(b.file) : (a.learned ? 1 : -1)))
  return out
}

export function buildSkillIndex(skills) {
  if (!skills.length)
    return ''
  const lines = skills.map(s => `- ${s.name}${s.when ? ` — 何时用：${s.when}` : ''}`)
  return `\n\n【技能库（开工前先看；用 skill_read 读全文，跑通后用 skill_note 记经验）】\n${lines.join('\n')}`
}

function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || `note-${Date.now()}`
}

export function handleSkillTool(gameId, name, args = {}) {
  const skills = loadSkills(gameId)
  if (name === 'skill_list') {
    return { text: skills.length ? buildSkillIndex(skills).trim() : '（技能库为空）' }
  }
  if (name === 'skill_read') {
    const key = String(args.name || '').trim()
    const hit = skills.find(s => s.name === key || s.file.replace(/\.md$/, '') === key)
      || skills.find(s => s.name.toLowerCase().includes(key.toLowerCase()))
    if (!hit)
      return { text: `没有这个技能：${key}。可用：${skills.map(s => s.name).join(', ')}` }
    return { text: `【${hit.name}】${hit.when ? `（${hit.when}）` : ''}\n${hit.body}` }
  }
  if (name === 'skill_note') {
    const dir = join(SKILL_ROOT, gameId, 'learned')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${slugify(args.name)}.md`)
    const text = `---\nname: ${String(args.name || 'note').replace(/\n/g, ' ')}\ngame: ${gameId}\nwhen: ${String(args.when || '').replace(/\n/g, ' ')}\nlearned: true\n---\n${String(args.body || '').trim()}\n`
    writeFileSync(file, text, 'utf8')
    return { text: `已写入技能库：${file}` }
  }
  return { text: `未知技能工具：${name}` }
}

export const SKILL_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'skill_list',
      description: '列出当前游戏的技能库（名称 + 何时用）。开局、迷路、换阶段时先调它。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skill_read',
      description: '按 name 读取技能全文（步骤、判据、常见坑）。动手前先读对应技能，别凭记忆瞎试。',
      parameters: { type: 'object', properties: { name: { type: 'string', description: '技能名（来自 skill_list）' } }, required: ['name'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skill_note',
      description: '把你这一轮跑通/踩坑得到的一条可复用经验写进技能库（下次开局可直接用）。只记真正可复用的，别记流水账。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '经验标题（唯一，如 mall-v1-belt-chest-limit）' },
          when: { type: 'string', description: '什么情况下用这条经验' },
          body: { type: 'string', description: '经验正文：坐标/配方/步骤/坑' },
        },
        required: ['name', 'body'],
      },
    },
  },
]

/**
 * Calls the LLM with `reasoning_effort: 'none'` (critical for hy4flash-free on WorkBuddy2API)
 * and automatic candidate fallback on 400/404/429/5xx.
 */
export async function callGameModel({
  apiBase = DEFAULT_API_BASE,
  apiKey = process.env.DEEPSEEK_API_KEY || '',
  model = DEFAULT_MODEL,
  fallbacks = DEFAULT_FALLBACKS,
  messages,
  tools = [],
  maxTokens = 2048,
  temperature = 0.4,
  foldSystem = true,
}) {
  const candidates = [...new Set([model, ...fallbacks].filter(Boolean))]
  const normalizedMessages = foldSystem && messages.length && messages[0].role === 'system'
    ? [{ role: 'user', content: messages[0].content }, ...messages.slice(1)]
    : messages

  let lastErr = null
  for (const candidate of candidates) {
    const t0 = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60_000)
    try {
      const body = {
        model: candidate,
        messages: normalizedMessages,
        temperature,
        max_tokens: maxTokens,
        enable_thinking: false,
        reasoning_effort: 'none',
        stream: false,
        ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
      }
      const res = await fetch(`${apiBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 260)
        if ([400, 404, 408, 429, 500, 502, 503, 504].includes(res.status) && candidate !== candidates.at(-1)) {
          lastErr = new Error(`${candidate} HTTP ${res.status}: ${errText}`)
          continue
        }
        throw new Error(`Model(${candidate}) HTTP ${res.status}: ${errText}`)
      }
      const data = await res.json()
      return {
        model: candidate,
        ms: Date.now() - t0,
        message: data.choices?.[0]?.message ?? {},
        usage: data.usage ?? {},
      }
    }
    catch (err) {
      lastErr = err
      if (candidate === candidates.at(-1))
        throw err
    }
    finally {
      clearTimeout(timer)
    }
  }
  throw lastErr || new Error('All game model candidates failed')
}

/**
 * Creates a standardized MCP stdio server for any GameAdapter implementation.
 */
export function createGamePlayMcpServer(adapter) {
  const gameId = adapter.gameId || 'unknown-game'
  const mode = adapter.mode || 'realtime' // 'realtime' | 'pause_strategy'
  const foldFile = join(tmpdir(), `airi-${gameId}-fold.json`)
  const sashFile = join(tmpdir(), `airi-${gameId}-sash.json`)
  const stateFile = join(tmpdir(), `airi-${gameId}-state.json`)

  const sash = createSashMemory({
    persistFile: sashFile,
    maxEpisodes: Number(process.env.AIRI_SASH_UPPER_EPISODES || 12),
    maxLowerTurns: Number(process.env.AIRI_SASH_LOWER_TURNS || 6),
    maxFailures: Number(process.env.AIRI_SASH_MAX_PITFALLS || 8),
  })

  let session = {
    active: false,
    gameId,
    mode,
    turn: 0,
    startedAt: null,
    updatedAt: null,
    lastStateSummary: '',
    foldMemo: '',
    sash: sash.snapshot(),
    events: [],
  }

  function loadFoldMemo() {
    const block = sash.formatMemoryBlock()
    if (block) return block
    try {
      if (existsSync(foldFile))
        return String(JSON.parse(readFileSync(foldFile, 'utf8'))?.memo ?? '')
    }
    catch {}
    return ''
  }

  function saveFoldMemo(memo) {
    try {
      writeFileSync(foldFile, JSON.stringify({ gameId, memo, updatedAt: new Date().toISOString() }, null, 2))
    }
    catch {}
  }

  function persistState() {
    session.updatedAt = new Date().toISOString()
    try {
      writeFileSync(stateFile, JSON.stringify(session, null, 2))
    }
    catch {}
  }

  function pushEvent(type, text, extra = {}) {
    session.events.push({ seq: session.events.length, type, text, at: new Date().toISOString(), ...extra })
    if (session.events.length > 120)
      session.events = session.events.slice(-80)
    persistState()
  }

  function recordTaskFailure(task, reason) {
    if (!task || task.status !== 'active')
      return
    task.failures = Number(task.failures || 0) + 1
    task.lastFailure = String(reason || '动作失败').slice(0, 500)
    if (task.failures >= 3) {
      task.status = 'blocked'
      task.blockedReason = '同一任务累计失败 3 次，禁止继续复用原路径'
    }
    const board = loadTaskBoard(gameId)
    const current = board.tasks.find(t => t.id === task.id)
    if (current && current.status === 'active') {
      Object.assign(current, task)
      saveTaskBoard(gameId, board)
    }
  }

  async function runGameLoop(goal = '') {
    session.active = true
    session.turn = 0
    session.startedAt = new Date().toISOString()
    session.foldMemo = loadFoldMemo()
    sash.resetLower()
    session.sash = sash.snapshot()
    pushEvent('start', `启动 ${gameId} 执行器 (mode=${mode}, model=${DEFAULT_MODEL}, sash=Upper12/Lower6)`)

    const skills = loadSkills(gameId)
    const systemMessage = { role: 'system', content: `${adapter.systemPrompt}${buildSkillIndex(skills)}` }

    const maxTurns = Number(adapter.maxTurns || 60)
    const turnGapMs = Number(adapter.turnGapMs || 1500)
    let consecutiveFailures = 0

    while (session.active) {
      if (session.turn >= maxTurns) {
        pushEvent('renew', `已达本轮上限 ${maxTurns} 步，自动续局继续游玩`)
        session.turn = 0
      }
      session.turn += 1
      try {
        const obs = await adapter.observe(session)
        if (!obs.ready) {
          pushEvent('wait', `等待游戏就绪：${obs.reason || '未连接'}`)
          await new Promise(r => setTimeout(r, 3000))
          continue
        }

        // For RimWorld ('pause_strategy'), pause on actionable events before thinking
        if (mode === 'pause_strategy' && obs.shouldPause && adapter.onPauseBeforePlan) {
          await adapter.onPauseBeforePlan(session, obs)
        }

        let worldState
        try {
          worldState = await adapter.get_world_state(session, { diff: session.turn > 1 })
        }
        catch (err) {
          pushEvent('wait', `等待实时世界状态：${String(err?.message || err).slice(0, 300)}`)
          await new Promise(r => setTimeout(r, 3000))
          continue
        }
        if (!worldState?.text || /(?:game_unavailable|rim_bridge_down|cannot open.*pipe|读取(?:摘要|状态)失败)/i.test(worldState.text)) {
          pushEvent('wait', '实时世界状态无效；拒绝向模型提供动作工具')
          await new Promise(r => setTimeout(r, 3000))
          continue
        }
        session.lastStateSummary = String(worldState.text).slice(0, 600)

        const milestoneBanner = buildMilestoneBanner(gameId)
        // Hierarchical Dual-Brain Routing: escalate to Strategic Brain when stuck (>=2 consecutive failed turns) or every 12th strategic review turn
        const useStrategicBrain = consecutiveFailures >= 2 || (session.turn % 12 === 0)
        const activeModel = useStrategicBrain ? STRATEGIC_BRAIN_MODEL : DEFAULT_MODEL

        const tools = [
          ...(await adapter.get_available_actions(session)),
          ...TASK_BOARD_TOOLS.filter(t => t.function.name !== 'task_board_complete' || adapter.verify_task_board_completion),
          ...SKILL_TOOLS,
          REPORT_TO_TEAM_TOOL,
          ...(adapter.verify_milestone ? MILESTONE_TOOLS : MILESTONE_TOOLS.filter(t => t.function.name !== 'milestone_advance')),
        ]
        const turnPrompt = [
          goal ? `【当前主线目标】${goal}` : '',
          milestoneBanner,
          `【任务板】\n${taskBoardText(gameId)}\n每轮只推进一个 active 任务；任务为空时先建立带验收标准的短任务。动作失败不要复用同参数：失败 2 次后诊断或换路线，失败 3 次暂停该任务并进入战略复盘。`,
          useStrategicBrain ? `【🧠 战略大脑深度破局模式 (已连续受阻 ${consecutiveFailures} 次 / 周期战略复盘)】请仔细检查当前阶段瓶颈与失败原因，优先改用高层确定性宏工具或换坐标/换前置配方，严禁重复上一轮失败的参数！` : '',
          `【第 ${session.turn} 轮世界状态】\n${worldState.text}`,
          '请基于当前状态与所处里程碑阶段，直接调用工具执行下一步动作（优先调用高层宏工具，可一次批量调用多个独立工具）。',
        ].filter(Boolean).join('\n\n')

        const promptMessages = sash.buildMessages(systemMessage, turnPrompt)
        if (!sash.formatMemoryBlock() && session.foldMemo) {
          promptMessages.splice(1, 0, { role: 'user', content: `【跨班次交接备忘 (Shift Handoff Memo)】\n${session.foldMemo}` })
        }

        const res = await callGameModel({
          model: activeModel,
          messages: compactInTurnMessages(promptMessages),
          tools,
        })

        const msg = res.message
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
        const turnHistory = [
          { role: 'user', content: turnPrompt },
          {
            role: 'assistant',
            content: msg.content || '',
            ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
          },
        ]

        let turnHadFailure = toolCalls.length === 0
        let promoteReason = useStrategicBrain ? 'strategic' : ''
        let promoteOutcome = ''
        for (const tc of toolCalls) {
          const name = tc.function?.name || ''
          let args = {}
          try { args = JSON.parse(tc.function?.arguments || '{}') } catch {}

          if (name === 'milestone_status') {
            const st = loadMilestoneState(gameId)
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(st, null, 2) })
            pushEvent('milestone', '查询通关里程碑状态机')
            continue
          }

          if (name === 'milestone_advance') {
            const milestone = loadMilestoneState(gameId)?.current
            const verdict = milestone && adapter.verify_milestone
              ? await adapter.verify_milestone(session, milestone).catch(e => ({ ok: false, reason: String(e?.message || e) }))
              : { ok: false, reason: milestone ? '当前游戏尚未接入独立里程碑验收器。' : '当前没有可推进的里程碑' }
            const out = verdict?.ok
              ? advanceMilestoneState(gameId, verdict.evidence || args.evidence)
              : { ok: false, error: `里程碑验收未通过：${verdict?.reason || '缺少实时状态证据'}` }
            if (!out.ok) {
              turnHadFailure = true
              sash.recordFailure({ tool: name, reason: out.error, turn: session.turn })
            }
            else {
              sash.clearFailure({ tool: name })
              promoteReason = 'milestone'
              promoteOutcome = `里程碑推进 -> ${out.nextStage?.id || 'done'}`
            }
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out, null, 2) })
            pushEvent('milestone', out.ok ? `验收通过并推进 -> ${out.nextStage?.id || 'done'}` : '拒绝推进里程碑：独立验收未通过')
            continue
          }

          if (name.startsWith('task_board_')) {
            let out
            if (name === 'task_board_complete') {
              const board = loadTaskBoard(gameId)
              const task = board.tasks.find(t => t.id === args.id)
              const verdict = task && adapter.verify_task_board_completion
                ? await adapter.verify_task_board_completion(session, task).catch(e => ({ ok: false, reason: String(e?.message || e) }))
                : { ok: false, reason: task ? '当前游戏尚未接入独立任务验收器，不能凭模型自报完成。' : `找不到任务 ${args.id}` }
              if (verdict?.ok) {
                out = handleTaskBoardTool(gameId, name, { ...args, evidence: verdict.evidence || '' })
                sash.clearFailure({ tool: name })
                if (!promoteReason) {
                  promoteReason = 'task-done'
                  promoteOutcome = `完成短任务 ${args.id}`
                }
              }
              else {
                if (task?.status === 'active') {
                  recordTaskFailure(task, String(verdict?.reason || '独立验收未通过'))
                  turnHadFailure = true
                  sash.recordFailure({ tool: name, signature: `task|${args.id}`, reason: verdict?.reason || '独立验收未通过', turn: session.turn })
                  if (task.status === 'blocked' && !promoteReason) {
                    promoteReason = 'blocked'
                    promoteOutcome = `任务 ${args.id} 阻塞`
                  }
                }
                out = { text: `验收未通过：${verdict?.reason || '缺少实时证据'}`, isError: true }
              }
            }
            else {
              out = handleTaskBoardTool(gameId, name, args)
            }
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) })
            pushEvent('task', `${name}: ${String(args.id || '').slice(0, 60)}`)
            continue
          }

          if (name.startsWith('skill_')) {
            const out = handleSkillTool(gameId, name, args)
            // 技能文件里可能带完整坐标表/动作模板；12000 字符仍会腰斩长表，放宽到 40000 保证整段指令可见
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: String(out.text || '').slice(0, 40000) })
            pushEvent('skill', `${name}(${String(args.name || '').slice(0, 40)})`)
            continue
          }

          if (name === 'report_to_team') {
            const out = reportToTeamBus(gameId, args)
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) })
            pushEvent('report', `上报总线: ${args.message?.slice(0, 100)}`)
            continue
          }

          // Preflight validation layer (inspired by Factorio-AutoEngineer & Stardew layout-gate)
          const board = loadTaskBoard(gameId)
          const active = board.tasks.find(t => t.status === 'active' && (!t.actionTools?.length || t.actionTools.includes(name)))
          let validation
          try {
            validation = await adapter.validate_action(session, name, args)
            if (!validation || typeof validation.ok !== 'boolean')
              throw new Error('validate_action must return { ok: boolean, reason?: string }')
          }
          catch (err) {
            const reason = `${name} 前置校验抛出异常：${String(err?.message || err)}`
            turnHadFailure = true
            if (active)
              recordTaskFailure(active, reason)
            sash.recordFailure({ tool: name, reason, turn: session.turn })
            const errMsg = `【动作校验失败】${reason}`
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: errMsg })
            pushEvent('validation-error', errMsg)
            continue
          }
          if (!validation.ok) {
            turnHadFailure = true
            if (active)
              recordTaskFailure(active, validation.reason)
            sash.recordFailure({ tool: name, reason: validation.reason, turn: session.turn })
            const errMsg = `【动作前置校验拦截】${name}: ${validation.reason}`
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: errMsg })
            pushEvent('blocked', errMsg)
            continue
          }

          let rawResult
          let verified
          try {
            rawResult = await adapter.execute_action(session, name, args)
            verified = await adapter.verify_result(session, name, args, rawResult)
          }
          catch (err) {
            const reason = `${name} 抛出异常：${String(err?.message || err)}`
            turnHadFailure = true
            if (active)
              recordTaskFailure(active, reason)
            sash.recordFailure({ tool: name, reason, turn: session.turn })
            const errMsg = `【动作失败】${reason}`
            turnHistory.push({ role: 'tool', tool_call_id: tc.id, content: errMsg })
            pushEvent('action-error', errMsg)
            continue
          }
          if (!verified.ok) {
            turnHadFailure = true
            if (active)
              recordTaskFailure(active, verified.text || rawResult?.text)
            sash.recordFailure({ tool: name, reason: verified.text || rawResult?.text || '未达标', turn: session.turn })
          }
          else {
            sash.clearFailure({ tool: name })
            if (active && active.failures) {
              active.failures = 0
              active.lastFailure = ''
              const currentBoard = loadTaskBoard(gameId)
              const current = currentBoard.tasks.find(t => t.id === active.id)
              if (current?.status === 'active') {
                Object.assign(current, active)
                saveTaskBoard(gameId, currentBoard)
              }
            }
          }
          // AICoop 全量 state 约 37.8K（2026-11-22 实测 48.2K），12000 仍看不到建造/资源/区域：
          // 关键段（殖民者 19K / 建筑 25K / 区域 37K）都在 MAP_OBSTACLE 地图段之后，12000 只够开头障碍物行，
          // 执行器拿不到小人/食物/建筑坐标 → 盲坐标乱下指令。放宽到 40000，让全量 state 可见。
          turnHistory.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: String(verified.text || JSON.stringify(verified)).slice(0, 40000),
          })
          pushEvent('action', `[${res.model}] ${name}(${JSON.stringify(args).slice(0, 80)}) => ${String(verified.text || '').slice(0, 120)}`)
        }
        consecutiveFailures = turnHadFailure ? consecutiveFailures + 1 : 0

        if (mode === 'pause_strategy' && adapter.onResumeAfterPlan) {
          await adapter.onResumeAfterPlan(session)
        }

        const stageLabel = loadMilestoneState(gameId)?.current?.id || ''
        const sashRes = sash.commitTurn(
          { turn: session.turn, stateAnchor: stageLabel || `T${session.turn}`, messages: turnHistory },
          { promoteReason: promoteReason || undefined, outcome: promoteOutcome || undefined },
        )
        session.foldMemo = sash.formatMemoryBlock()
        session.sash = sash.snapshot()
        if (sashRes.reset) {
          saveFoldMemo(session.foldMemo)
          pushEvent('sawtooth', `SASH 锯齿复位 (${sashRes.episode?.reason}): Upper=${sashRes.upperCount}, Lower->${sashRes.lowerCount}`)
        }
      }
      catch (err) {
        pushEvent('error', String(err?.message || err))
      }
      await new Promise(r => setTimeout(r, turnGapMs))
    }
    session.active = false
    pushEvent('stop', `${gameId} 执行循环已结束`)
  }

  // Standard MCP stdio transport
  const MCP_TOOLS = [
    {
      name: 'play',
      description: `启动 ${gameId} 自主游玩循环（由免费的 hy4flash-free 驱动）。`,
      inputSchema: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: '可选：本轮游玩的主线目标（例如：环世界建立防线与温饱 / 异星工厂自动化红绿瓶产线）' },
        },
      },
    },
    {
      name: 'stop',
      description: `停止 ${gameId} 自主游玩循环。`,
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'status',
      description: `查看 ${gameId} 执行器当前状态、轮次、世界摘要与最近动作日志。`,
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'probe_game',
      description: `单次探测 ${gameId} 当前游戏连接与世界状态（不启动循环）。`,
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'skills',
      description: `列出 ${gameId} 技能库（名称 / 何时用 / 是否 agent 自己学到的）。`,
      inputSchema: { type: 'object', properties: {} },
    },
  ]

  const send = obj => process.stdout.write(`${JSON.stringify(obj)}\n`)

  async function handleRpc(msg) {
    const { id, method, params } = msg
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: `airi-${gameId}-play`, version: CORE_VERSION },
        },
      })
      return
    }
    if (method === 'notifications/initialized' || method === 'initialized')
      return
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } })
      return
    }
    if (method === 'tools/call') {
      const name = params?.name
      const args = params?.arguments || {}
      try {
        if (name === 'play') {
          if (!session.active)
            void runGameLoop(String(args.goal || ''))
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, status: 'playing', gameId, mode, model: DEFAULT_MODEL }) }] },
          })
          return
        }
        if (name === 'stop') {
          session.active = false
          persistState()
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, status: 'stopped', gameId }) }] },
          })
          return
        }
        if (name === 'status') {
          send({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  active: session.active,
                  gameId,
                  mode,
                  turn: session.turn,
                  foldMemo: session.foldMemo,
                  sash: session.sash,
                  lastStateSummary: session.lastStateSummary,
                  recentEvents: session.events.slice(-10),
                }, null, 2),
              }],
            },
          })
          return
        }
        if (name === 'skills') {
          const list = loadSkills(gameId)
          send({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{
                type: 'text',
                text: JSON.stringify({ gameId, dir: join(SKILL_ROOT, gameId), count: list.length, skills: list.map(s => ({ name: s.name, when: s.when, learned: s.learned, file: s.file })) }, null, 2),
              }],
            },
          })
          return
        }
        if (name === 'probe_game') {
          const obs = await adapter.observe(session)
          const ws = obs.ready ? await adapter.get_world_state(session, { diff: false }) : { text: obs.reason || '未连接' }
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify({ observe: obs, worldState: ws.text }, null, 2) }] },
          })
          return
        }
        send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] } })
      }
      catch (err) {
        send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] } })
      }
    }
  }

  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line)
        continue
      try { void handleRpc(JSON.parse(line)) } catch {}
    }
  })
}
