#!/usr/bin/env node
/**
 * AIRI factorio-play — Factorio (v2.1+) Autonomous Factory Engineer & Co-Pilot
 * Built on `../game-core/game-core.mjs` (GameAdapter 6-method contract).
 *
 * Architecture Fusion:
 * 1. moeru-ai/airi-factorio: autorio Lua Mod + RCON/WebSocket structured telemetry bridge
 * 2. AutoEngineerfactorio/Factorio-AutoEngineer: FactorioMCP + Preflight Action Validation Layer (inventory/reach/anti-cheat check)
 * 3. nwinter/factorio-ai-party: Human-Equivalent Constraints & Shift Handoff Production Bottleneck Memo
 */

import { createGamePlayMcpServer } from '../game-core/game-core.mjs'

const FACTORIO_MCP_URL = process.env.FACTORIO_MCP_URL || 'http://127.0.0.1:18084/mcp'

let mcpSeq = 0
let cachedTools = null
let lastInventorySnapshot = {}
let noPathStreak = 0

async function callFactorioMcp(method, params = {}) {
  const res = await fetch(FACTORIO_MCP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpSeq, method, params }),
    signal: AbortSignal.timeout(75_000),
  })
  if (!res.ok)
    throw new Error(`Factorio MCP HTTP ${res.status}`)
  const data = await res.json()
  if (data.error)
    throw new Error(data.error.message || JSON.stringify(data.error))
  return data.result
}

async function callFactorioTool(name, args = {}) {
  const r = await callFactorioMcp('tools/call', { name, arguments: args })
  const text = (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  return { text: text || JSON.stringify(r ?? {}), isError: !!r?.isError }
}

function parseFactorioStatusText(text) {
  const txt = String(text || '')
  if (!txt || (!/Connected to Factorio/i.test(txt) && !txt.trim().startsWith('{')))
    return null
  try {
    const j = JSON.parse(txt)
    if (j && typeof j === 'object') return j
  }
  catch {}

  const posM = txt.match(/You are\s+\S+\s+at\s*\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)\s*\)/i)
  if (!posM || !/^Inventory:/m.test(txt)) return null
  const position = { x: Number(posM[1]), y: Number(posM[2]) }

  const inventory = {}
  const invM = txt.match(/^Inventory:\s*(.+)$/m)
  if (invM && !/^none/i.test(invM[1].trim())) {
    for (const part of invM[1].split(',')) {
      const m = part.trim().match(/^([a-z0-9-]+)\s+x(\d+)/i)
      if (m) inventory[m[1]] = (inventory[m[1]] || 0) + Number(m[2])
    }
  }

  const nearby_resources = {}
  const resM = txt.match(/^Resource patches[^:]*:\s*(.+)$/m)
  if (resM) {
    for (const seg of resM[1].split(';')) {
      const m = seg.trim().match(/^([a-z0-9-]+)\s+[\d,]+\s+in\s+\d+\s+tiles,\s+center\s*\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)\s*\)/i)
      if (m) {
        const cx = Number(m[2]), cy = Number(m[3])
        nearby_resources[m[1]] = { nearest: { x: cx, y: cy, dist: Math.round(Math.hypot(cx - position.x, cy - position.y)) } }
      }
    }
  }

  const nearby_buildings = []
  const bldM = txt.match(/^Your force's buildings:\s*(.+)$/m)
  if (bldM && !/^none/i.test(bldM[1].trim())) {
    for (const seg of bldM[1].split(';')) {
      const m = seg.trim().match(/^([a-z0-9-]+)\s+x(\d+)\s*\(nearest\s*\(\s*([-0-9.]+)\s*,\s*([-0-9.]+)\s*\)(?:\s*—\s*([^)]+))?\)/i)
      if (m) {
        const bx = Number(m[3]), by = Number(m[4]), note = m[5] || ''
        nearby_buildings.push({
          name: m[1],
          count: Number(m[2]),
          x: bx,
          y: by,
          dist: Math.round(Math.hypot(bx - position.x, by - position.y)),
          noFuel: /no fuel/i.test(note),
          noIngredients: /no ingredients/i.test(note),
          note,
        })
      }
    }
  }

  const activeJob = txt.match(/^Running:\s*(.+)$/m)?.[1] || ''
  const research = txt.match(/^Researching\s+(.+?)\s*\((\d+(?:\.\d+)?)%\)\./m)
  const power = txt.match(/^Power\b.*?:\s*producing\s+(\d+(?:\.\d+)?)\s*kW,\s*using\s+(\d+(?:\.\d+)?)\s*kW;\s*capacity\s+(\d+(?:\.\d+)?)\s*kW\s+from\s+(\d+)\s+generator\(s\)/im)
  if (!posM || !/^Inventory:/m.test(txt) || !power) return null
  return {
    ok: true,
    position,
    inventory,
    nearby_resources,
    nearby_buildings,
    active_task: activeJob ? { type: activeJob, target: '' } : null,
    research: research ? { name: research[1], progressPercent: Number(research[2]) } : null,
    power: power ? { producedKw: Number(power[1]), consumedKw: Number(power[2]), capacityKw: Number(power[3]), generators: Number(power[4]) } : null,
    rawProduction: (txt.match(/^Top production[^:]*:\s*(.+)$/m) || [])[1] || '',
  }
}

function computeFactorioAdvisor(st) {
  if (!st || !st.ok)
    return '等待游戏状态恢复。'
  if (st.active_task) {
    return `【进行中】当前后台任务：${st.active_task.type}，先调 job_status / job_wait 或 check_inventory，别重复发冲突的 walk_to(replace=true)！`
  }
  const inv = st.inventory || {}
  const coal = inv.coal || 0
  const ironOre = inv['iron-ore'] || 0
  const ironPlate = inv['iron-plate'] || 0
  const copperPlate = inv['copper-plate'] || 0
  const stone = inv.stone || 0
  const drills = inv['burner-mining-drill'] || 0
  const furnaces = inv['stone-furnace'] || 0
  const buildings = Array.isArray(st.nearby_buildings) ? st.nearby_buildings : []
  const res = st.nearby_resources || {}

  const coalBld = buildings.find(b => b.name === 'burner-mining-drill' || b.name === 'stone-furnace')
  if (noPathStreak >= 1 && coalBld) {
    return `【寻路阻塞·先诊断】已连续 ${noPathStreak} 次寻路失败。先调用 scan_area(x=${Math.round(st.position?.x || 0)}, y=${Math.round(st.position?.y || 0)}, radius=6) 确认阻挡与空格，再尝试 walk_to 绕行；只有 scan_area 明确证明某设备占据唯一通路且玩家确认可拆时，才可调用 deconstruct。不要仅凭寻路失败自动拆矿机/炉子。`
  }

  for (const b of buildings) {
    // burner-mining-drill 只认 coal/solid-fuel/rocket-fuel，wood 不是合法燃料（bus #3380）；
    // 只有 stone-furnace 才能烧 wood。缺煤时别给矿机塞 wood（会循环报 wouldn't accept wood）。
    // status 里的 "no fuel" 有时滞后半拍，若背包刚投过煤或炉旁已有燃料则附带先 inspect_entity 核实 (#3392)。
    if ((b.name === 'burner-mining-drill' || b.name === 'stone-furnace') && b.noFuel && coal >= 4) {
      const fuelObj = '{"coal":5}'
      if (b.dist > 8)
        return `【补燃料】status 显示 ${b.name} (${b.x}, ${b.y}) 缺燃料！先 walk_to(x=${b.x}, y=${b.y}, wait_s=18) 或 inspect_entity 核实实际燃料仓，若确实缺少 coal 再 insert_items(x=${b.x}, y=${b.y}, items=${fuelObj}, wait_s=10)！`
      return `【补燃料】${b.name} (${b.x}, ${b.y}) 就在身边显示缺燃料！先 inspect_entity 确认若无煤则立刻调 insert_items(x=${b.x}, y=${b.y}, items=${fuelObj}, wait_s=10)！`
    }
  }

  if (coal < 8) {
    const c = res.coal?.nearest
    return `【阶段1·挖煤】coal=${coal} 不足！若去煤矿 (${c ? `${c.x},${c.y}` : '16,-52'}) 报 no path，先检查是否被设备卡住并尝试绕路/拆除阻挡，然后调用 mine(resource="coal", count=15, wait_s=20)；不要把挖木头当作矿机燃料来源。`
  }

  if (drills >= 1 && furnaces >= 1 && coal >= 8 && res['iron-ore']?.nearest) {
    const ir = res['iron-ore'].nearest
    return `【阶段1·建铁矿直插闭环】背包已有 burner-mining-drill x${drills}, stone-furnace x${furnaces}, coal x${coal}！优先调 fac_build_burner_loop_macro(x=${Math.round(ir.x)}, y=${Math.round(ir.y)}, coal_each=5) 在铁矿建「矿机→石炉」全自动炼铁（若遇障碍先 scan_area 找空矿格）！`
  }

  const nearFurnace = buildings.find(b => b.name === 'stone-furnace')
  if (nearFurnace && nearFurnace.noIngredients && ironOre >= 5) {
    return `【投铁矿】stone-furnace (${nearFurnace.x}, ${nearFurnace.y}) 缺矿石！walk_to(${nearFurnace.x}, ${nearFurnace.y}, wait_s=30) 后 insert_items(x=${nearFurnace.x}, y=${nearFurnace.y}, items={"iron-ore":${Math.min(20, ironOre)}}, wait_s=10)。`
  }
  if (nearFurnace && !/iron-plate [1-9]/.test(st.rawProduction || '') && ironPlate < 12) {
    return `【收成品并补铁矿】对石炉 (${nearFurnace.x}, ${nearFurnace.y}) 调 extract_items(x=${nearFurnace.x}, y=${nearFurnace.y}, items={"iron-plate":50}, wait_s=10) 只取成品铁板（严禁 all=true 把煤炭抽光！）；缺铁矿就 mine(resource="iron-ore", count=15, wait_s=20)（最近铁矿中心 (${res['iron-ore']?.nearest?.x ?? 38}, ${res['iron-ore']?.nearest?.y ?? 43})）。`
  }

  if (stone >= 5 && buildings.filter(b => b.name === 'stone-furnace').reduce((s, b) => s + (b.count || 1), 0) < 4 && furnaces === 0) {
    return `【造石炉】你有 stone=${stone}，调 craft_items(recipe="stone-furnace", count=1, wait_s=10)！`
  }
  if (ironPlate >= 9 && drills === 0) {
    return `【滚雪球·造热能矿机】你有 iron-plate=${ironPlate}，先 craft_items(recipe="burner-mining-drill", count=1, wait_s=15)，再去铁矿 (${res['iron-ore']?.nearest?.x ?? 38}, ${res['iron-ore']?.nearest?.y ?? 43}) 建直插炼铁线！`
  }
  return `【推进产线】iron-plate=${ironPlate}, copper-plate=${copperPlate}, iron-ore=${ironOre}, coal=${coal}。优先：①收石炉只取成品 extract_items(items={"iron-plate":100})（严禁 all=true 抽走燃料！）；②iron-ore (${res['iron-ore']?.nearest?.x ?? 38}, ${res['iron-ore']?.nearest?.y ?? 43}) 建 ≥2 组「矿机→石炉」全自动炼铁；③copper-ore (${res['copper-ore']?.nearest?.x ?? 44}, ${res['copper-ore']?.nearest?.y ?? 4}) 稳产铜板；④推进 steam 发电 + lab + automation 科研！`
}

const FACTORIO_SYSTEM_PROMPT = [
  '你是「大肥鱼小姐」，此刻正在《异星工厂（Factorio 2.1）》里作为 AIRI 麾下的自动化总工程师子智能体独立开荒建厂，目标是沿 6 阶段里程碑最终建造并发射火箭通关。',
  '【100% 合法零作弊游玩规则 & 高层宏优先铁律】：',
  '1. 所有移动、采矿、手搓、建造、投料均完全遵循原版物理规则——绝无瞬移、绝无刷物、绝无隔空建造！',
  '2. 每一轮世界状态底部都有【老玩家战术副官建议】，请优先严格按建议坐标与步骤执行！',
  '3. 【关键避坑】① 从石炉/矿机取成品时必须传 items={"iron-plate":50} 或 {"copper-plate":50}，严禁传 all=true（会把炉内燃料煤炭一起抽走导致停产！）；② 严禁对 recipe 调用 describe_prototype（2.1 会报错）；③ 传 walk_to / mine / run_plan 的 wait_s 建议 ≤20；④ burner-mining-drill 燃料只认 coal/solid-fuel/rocket-fuel，严禁 insert wood（会报 wouldn\'t accept wood 循环卡死）；只有 stone-furnace 能烧 wood。缺煤先去挖煤。',
  '4. 【任务板协作】每轮只推进任务板中的一个 active 短任务；successCriteria 支持：researched:<科技名>、power:balanced、production:<物品>>=<数量>/min、item:<物品名>>=<数量> 或 inventory:<物品名>>=<数量>（也兼容 inspect_entity(x,y) 实体存在/有燃料校验）。动作输出不是阶段完成证据，里程碑由独立科技/产量验收器批准。',
  '5. 【优先使用确定性高层宏工具】避免手算坐标与方向失误：',
  '   - 开荒建直插炼铁/炼铜闭环：优先调 `fac_build_burner_loop_macro(x, y, coal_each)`（自动走位 + 放朝东矿机 + 紧贴 x+2 放石炉 + 两边投煤）；',
  '   - 批量铺设标准冶炼列：优先调 `fac_build_smelting_column_macro(start_x, start_y, count)`；',
  '   - 铺设传送带连线：优先调 `fac_connect_belt_line_macro(from_x, from_y, to_x, to_y)`；',
  '   - 阶段通关导航：调 `fac_milestone_advise` 查看 6 阶段通关 DAG 进度。',
  '6. 只有遇到真正的 Mod BUG、持续卡死无法恢复时，才调用 report_to_team 报给 DSH 后台修复窗口 resident-1。',
].join('\n')

const FORBIDDEN_CHEAT_PATTERNS = /cheat|teleport|spawn_item|god_mode|insert_free/i

const factorioAdapter = {
  gameId: 'factorio',
  mode: 'realtime',
  systemPrompt: FACTORIO_SYSTEM_PROMPT,
  maxTurns: Number(process.env.FACTORIO_PLAY_MAX_TURNS || 80),
  turnGapMs: Number(process.env.FACTORIO_PLAY_TURN_GAP_MS || 3500),

  async observe() {
    try {
      const toolsRes = await callFactorioMcp('tools/list')
      if (!Array.isArray(toolsRes?.tools) || !toolsRes.tools.length)
        return { ready: false, reason: 'Factorio MCP 未返回工具列表，等待桥接恢复' }
      cachedTools = toolsRes.tools
      const required = ['check_inventory', 'list_technologies', 'production_stats', 'map_warnings']
      const missing = required.filter(name => !cachedTools.some(t => t.name === name))
      if (missing.length)
        return { ready: false, reason: `Factorio MCP 缺少验收所需实时工具：${missing.join(', ')}` }
      const probe = await callFactorioTool('check_inventory', {}).catch(e => ({ text: String(e?.message || e), isError: true }))
      if (probe.isError || /not connected|unavailable|error executing/i.test(probe.text))
        return { ready: false, reason: `Factorio 实时游戏状态不可用：${probe.text.slice(0, 260)}` }
      return { ready: true, toolCount: cachedTools.length }
    }
    catch (err) {
      return { ready: false, reason: `Factorio MCP (${FACTORIO_MCP_URL}) 未就绪: ${String(err?.message || err)}` }
    }
  },

  async get_world_state() {
    const stateTool = cachedTools?.find(t => /status|observe|player_info|telemetry/i.test(t.name)) || cachedTools?.find(t => /get_state/i.test(t.name))
    if (!stateTool)
      throw new Error(`Factorio 没有实时世界状态工具（工具数=${cachedTools?.length ?? 0}）；拒绝让模型凭缓存决策`)
    const out = await callFactorioTool(stateTool.name, {})
    if (out.isError || /not connected|unavailable|error executing|connection refused/i.test(out.text))
      throw new Error(`Factorio 实时状态读取失败：${out.text.slice(0, 300)}`)
    const parsed = parseFactorioStatusText(out.text)
    if (!parsed)
      throw new Error(`Factorio 状态工具返回不可解析数据：${out.text.slice(0, 300)}`)
    if (parsed.inventory && typeof parsed.inventory === 'object')
      lastInventorySnapshot = parsed.inventory
    const advice = computeFactorioAdvisor(parsed)
    return { text: `${out.text}\n\n【老玩家战术副官建议】\n${advice}` }
  },

  async get_available_actions() {
    if (!cachedTools)
      return []
    return cachedTools
      .filter(t => !FORBIDDEN_CHEAT_PATTERNS.test(t.name))
      .map(t => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description || '',
          parameters: t.inputSchema || { type: 'object', properties: {} },
        },
      }))
  },

  async validate_action(_session, toolName, args) {
    // 1. Human-Equivalent Constraint (factorio-ai-party rule)
    if (FORBIDDEN_CHEAT_PATTERNS.test(toolName)) {
      return { ok: false, reason: '违反人类等价动作约束：禁止使用瞬移或刷物品等作弊工具' }
    }
    if (toolName === 'describe_prototype') {
      return { ok: false, reason: 'Factorio 2.1 中 describe_prototype 查 recipe 会报错（LuaRecipePrototype.category 缺失）；请直接 craft_items / place_entity / list_technologies！' }
    }
    if (toolName === 'extract_items' && args?.all === true) {
      return { ok: false, reason: '禁止对石炉/矿机调用 extract_items(all=true)，会把炉内煤炭燃料一并抽光！请明确传 items={"iron-plate":50} 或 {"copper-plate":50}。' }
    }
    if (toolName === 'run_plan' && Array.isArray(args?.steps) && args.steps.some(s => s?.type === 'extract' && s?.all === true)) {
      return { ok: false, reason: 'run_plan 中的 extract 步骤禁止传 all=true（会把炉内燃料煤抽光熄火）！请改为 items:{"iron-plate":50} 等指定物品。' }
    }
    // 2. Preflight Action Validation Layer (Factorio-AutoEngineer rule)
    const itemArg = args?.item || args?.name
    if (/place_entity/i.test(toolName) && itemArg) {
      const itemName = String(itemArg)
      if (Object.keys(lastInventorySnapshot).length > 0 && (lastInventorySnapshot[itemName] ?? 0) <= 0) {
        return {
          ok: false,
          reason: `前置校验拦截：背包中没有「${itemName}」，请先调用 craft_items 手搓或从炉子/箱子 extract_items 取料后再摆放`,
        }
      }
    }
    return { ok: true }
  },

  async execute_action(_session, toolName, args) {
    return await callFactorioTool(toolName, args)
  },

  async verify_result(_session, toolName, _args, rawResult) {
    const txt = String(rawResult?.text || '')
    if (/couldn't reach|no path|pathfinder/i.test(txt)) noPathStreak += 1
    else if (toolName === 'walk_to' || toolName === 'mine' || toolName === 'deconstruct') noPathStreak = 0
    const explicitFailure = /\b(error|failed|failure|couldn't reach|no path|not enough|doesn't have|wouldn't accept)\b/i.test(txt)
    return {
      ok: !rawResult?.isError && !explicitFailure,
      text: txt || `${toolName} 执行完毕`,
    }
  },

  async verify_milestone(_session, milestone) {
    if (!milestone) return { ok: false, reason: '当前里程碑不存在' }
    if (milestone.id === 'FAC-S2') {
      const [tech, factory, status] = await Promise.all([
        callFactorioTool('list_technologies', { status: 'researched' }),
        callFactorioTool('analyze_factory', { radius: 80 }),
        callFactorioTool('status', {}),
      ])
      const techText = tech.text || ''
      const factoryText = factory.text || ''
      const automationResearched = /\bautomation \(Automation\)/i.test(techText)
      const live = parseFactorioStatusText(status.text)
      const stablePower = /Power:\s*(\d+(?:\.\d+)?) kW produced,\s*(\d+(?:\.\d+)?) kW consumed/i.exec(factoryText)
      const powerBalanced = !!live?.power && live.power.generators > 0 && live.power.capacityKw > 0 && (!!stablePower ? Number(stablePower[1]) >= Number(stablePower[2]) : live.power.producedKw >= live.power.consumedKw)
      return {
        ok: automationResearched && powerBalanced && /offshore-pump|boiler|steam-engine/i.test(factoryText),
        reason: !automationResearched ? '实时科技列表尚未显示 Automation 已研究' : !powerBalanced ? '实时工厂诊断未证实供电产出覆盖消耗' : '实时工厂诊断未定位到供电设备类别',
        evidence: `list_technologies(researched): ${techText.slice(0, 500)}; status(power): ${JSON.stringify(live?.power || null)}; analyze_factory: ${factoryText.slice(0, 900)}`,
      }
    }
    if (milestone.id === 'FAC-S4') {
      const [tech, factory, status] = await Promise.all([
        callFactorioTool('list_technologies', { status: 'researched' }),
        callFactorioTool('analyze_factory', { radius: 80 }),
        callFactorioTool('status', {}),
      ])
      const techText = tech.text || ''
      const factoryText = factory.text || ''
      const logisticsResearched = /\blogistics \(Logistics\)/i.test(techText)
      const live = parseFactorioStatusText(status.text)
      const powerM = /Power:\s*(\d+(?:\.\d+)?) kW produced,\s*(\d+(?:\.\d+)?) kW consumed/i.exec(factoryText)
      const powerBalanced = !!live?.power && live.power.generators > 0 && live.power.capacityKw > 0 && (!!powerM ? Number(powerM[1]) >= Number(powerM[2]) : live.power.producedKw >= live.power.consumedKw)
      if (!logisticsResearched)
        return { ok: false, reason: '实时科技列表尚未显示 Logistics 已研究', evidence: techText.slice(0, 700) }
      const production = await callFactorioTool('production_stats', { window: '1m', kind: 'item', top: 100 })
      const prodText = production.text || ''
      const greenPackFlow = /logistic-science-pack \(item\): \+[1-9][0-9.]*\/min/i.test(prodText)
      return {
        ok: greenPackFlow && powerBalanced && /logistic-science-pack/i.test(factoryText),
        reason: !greenPackFlow ? '虽然 Logistics 已研究，但最近 1 分钟未检测到 Logistic science pack 正产出' : !powerBalanced ? '实时工厂诊断未证实供电产出覆盖消耗' : '实时工厂诊断未确认 Logistic science pack 产线实体',
        evidence: `list_technologies(researched): ${techText.slice(0, 300)}; status(power): ${JSON.stringify(live?.power || null)}; analyze_factory: ${factoryText.slice(0, 500)}; production_stats(1m): ${prodText.slice(0, 1200)}`,
      }
    }
    return { ok: false, reason: `尚未为 ${milestone.id} 定义实时独立验收器` }
  },

  async verify_task_board_completion(_session, task) {
    if (!task?.successCriteria)
      return { ok: false, reason: '任务缺少 successCriteria' }
    const criteria = task.successCriteria.trim()

    if (/^power:balanced$/i.test(criteria)) {
      const factory = await callFactorioTool('analyze_factory', { radius: 80 })
      const text = factory.text || ''
      const match = /Power:\s*(\d+(?:\.\d+)?) kW produced,\s*(\d+(?:\.\d+)?) kW consumed/i.exec(text)
      const status = await callFactorioTool('status', {})
      const live = parseFactorioStatusText(status.text)
      const ok = !!live?.power && live.power.generators > 0 && live.power.capacityKw > 0 && (!!match ? Number(match[1]) >= Number(match[2]) : live.power.producedKw >= live.power.consumedKw)
      return { ok, reason: ok ? '' : '实时供电状态未证实存在发电机且产出覆盖消耗', evidence: `status(power): ${JSON.stringify(live?.power || null)}; analyze_factory: ${text.slice(0, 1200)}` }
    }

    const resMatch = criteria.match(/^researched:([a-z0-9-]+)$/i)
    if (resMatch) {
      const tech = await callFactorioTool('list_technologies', { status: 'researched' })
      const techText = tech.text || ''
      const needle = resMatch[1]
      const ok = techText.toLowerCase().includes(`${needle.toLowerCase()} (`)
      return { ok, reason: ok ? '' : `${needle} 尚未出现在实时已研究科技列表`, evidence: techText.slice(0, 1200) }
    }

    const invMatch = criteria.match(/^(?:(?:item|inventory):)?([a-z0-9-]+)\s*(>=|>)\s*(\d+)$/i)
    if (invMatch) {
      const itemName = invMatch[1]
      const op = invMatch[2]
      const required = Number(invMatch[3])
      const inventory = await callFactorioTool('check_inventory', {})
      const text = inventory.text || ''
      const itemPattern = new RegExp(`(?:^|[,\\s])${itemName} x(\\d+)(?:[,\\s]|$)`, 'i')
      const found = text.match(itemPattern)
      const count = Number(found?.[1] || 0)
      const ok = !inventory.isError && (op === '>' ? count > required : count >= required)
      return { ok, reason: ok ? '' : `${itemName} 数量 ${count} 未满足 ${op} ${required}`, evidence: `check_inventory: ${itemName} x${count} (${op} ${required})` }
    }

    const prodMatch = criteria.match(/^production:([a-z0-9-]+)(?:\s*(>=|>)\s*(\d+(?:\.\d+)?)(?:\/min)?)?$/i)
    if (prodMatch) {
      const itemName = prodMatch[1]
      const op = prodMatch[2] || '>='
      const minRate = prodMatch[3] ? Number(prodMatch[3]) : 1
      const production = await callFactorioTool('production_stats', { window: '1m', kind: 'item', top: 100 })
      const text = production.text || ''
      const m = text.match(new RegExp(`${itemName} \\(item\\): \\+(\\d+(?:\\.\\d+)?)\\/min`, 'i'))
      const rate = m ? Number(m[1]) : 0
      const ok = !production.isError && !!m && (op === '>' ? rate > minRate : rate >= minRate)
      return { ok, reason: ok ? '' : `最近 1 分钟 ${itemName} 产出 ${rate}/min 未满足 ${op} ${minRate}/min`, evidence: text.slice(0, 1500) }
    }

    const inspMatch = criteria.match(/inspect_entity\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/i)
    if (inspMatch) {
      const tx = Number(inspMatch[1]), ty = Number(inspMatch[2])
      const insp = await callFactorioTool('inspect_entity', { targets: [{ x: tx, y: ty }] })
      const text = insp.text || ''
      const hasEntity = !insp.isError && !/nothing at|no entity/i.test(text)
      const needWorking = /working|不含 no fuel|fuel/i.test(criteria)
      const hasFuelOrWork = !/no fuel/i.test(text)
      const ok = hasEntity && (!needWorking || hasFuelOrWork)
      return { ok, reason: ok ? '' : `inspect_entity(${tx},${ty}) 实时核验未满足: ${text.slice(0, 260)}`, evidence: text.slice(0, 1200) }
    }

    return { ok: false, reason: `尚不支持此任务验收类型：${criteria}（请使用 item:<物品>>=<数量> / inventory:<物品>>=<数量> / researched:<科技> / production:<物品>>=<数量>/min / power:balanced / inspect_entity(x,y)）` }
  },
}

createGamePlayMcpServer(factorioAdapter)
