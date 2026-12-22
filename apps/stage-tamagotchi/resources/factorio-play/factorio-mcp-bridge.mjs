#!/usr/bin/env node
/**
 * AIRI Factorio RCON-to-MCP HTTP Bridge (factorio-mcp-bridge.mjs)
 * v0.2.0 (2026-11-20): + set_recipe / place_line / scan_area (mall-building tools, control.lua v0.3.3)
 * v0.2.1 (2026-11-20): + unstuck tool; walk_to now uses engine A* pathfinding (control.lua v0.4.0)
 * v0.2.2 (2026-11-20): + get_research / set_research / research_status (science tools, control.lua v0.4.1)
 * v0.2.3 (2026-11-21): + bp_list / bp_info / bp_stamp / bp_capture (blueprints, control.lua v0.5.0)
 * v0.2.4 (2026-11-21): bp_* results also carry success=ok; bp_stamp adds placedEntities
 * Listens on http://127.0.0.1:18082/mcp (Streamable HTTP JSON-RPC 2.0)
 * Connects to Factorio RCON TCP (default 127.0.0.1:27015) and calls `remote.call("airi", ...)`
 */

import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const MCP_PORT = Number(process.env.FACTORIO_MCP_PORT || 18082)
const RCON_HOST = process.env.FACTORIO_RCON_HOST || '127.0.0.1'
const RCON_PORT = Number(process.env.FACTORIO_RCON_PORT || 27015)
const RCON_PASS = process.env.FACTORIO_RCON_PASSWORD || 'airi_rcon_pass'
// 服务器可以读绝对路径文件（helpers.read_file 在 2.1.24 不存在），所以蓝图文件由桥侧 Node fs 读写，
// 读出来的内容作为字符串参数经 RCON 传给 mod 的 blueprint_* 方法。
const BLUEPRINT_DIR = process.env.FACTORIO_BLUEPRINT_DIR || 'C:\\tmp\\airi-factorio-server\\blueprints'

// Minimal zero-dep Source RCON client
function encodePacket(id, type, body) {
  const bodyBuf = Buffer.from(body, 'utf8')
  const len = 4 + 4 + bodyBuf.length + 2
  const buf = Buffer.alloc(4 + len)
  buf.writeInt32LE(len, 0)
  buf.writeInt32LE(id, 4)
  buf.writeInt32LE(type, 8)
  bodyBuf.copy(buf, 12)
  buf.writeInt16LE(0, 12 + bodyBuf.length)
  return buf
}

function sendRconCommand(command, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: RCON_HOST, port: RCON_PORT })
    let authed = false
    let buf = Buffer.alloc(0)
    const timer = setTimeout(() => {
      sock.destroy()
      reject(new Error(`Factorio RCON (${RCON_HOST}:${RCON_PORT}) 连接或响应超时`))
    }, timeoutMs)

    sock.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })

    sock.on('connect', () => {
      sock.write(encodePacket(1, 3, RCON_PASS)) // SERVERDATA_AUTH
    })

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 4) {
        const len = buf.readInt32LE(0)
        if (buf.length < 4 + len)
          break
        const pkt = buf.subarray(4, 4 + len)
        buf = buf.subarray(4 + len)
        const id = pkt.readInt32LE(0)
        const type = pkt.readInt32LE(4)
        const body = pkt.subarray(8, len - 2).toString('utf8')
        if (!authed) {
          if (type === 2) { // SERVERDATA_AUTH_RESPONSE
            if (id === -1) {
              clearTimeout(timer)
              sock.destroy()
              reject(new Error('RCON 密码认证失败'))
              return
            }
            authed = true
            sock.write(encodePacket(2, 2, command)) // SERVERDATA_EXECCOMMAND
          }
        }
        else if (id === 2) {
          clearTimeout(timer)
          sock.end()
          resolve(body.trim())
        }
      }
    })
  })
}

const TOOLS = [
  {
    name: 'get_state',
    description: '获取异星工厂实时状态（工程师坐标、背包、120格内铁/铜/煤/石最近矿点、32格内建筑坐标与炉子燃料/原料/产物、当前步行/采矿/手搓队列）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'walk_to',
    description: '让工程师真实走到指定坐标（引擎寻路，自动绕开树木/岩石/建筑/水，屏幕上可见人物跑过去；零瞬移）。返回 {ok,action:"walking_started",pathfinding:true,from,to,distance}；若被卡死返回 {ok:false,action:"walk_stuck",stuck_at,nearest_obstacle,suggested:"unstuck"}，此时先调 unstuck 再重试。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '目标 X 坐标' },
        y: { type: 'number', description: '目标 Y 坐标' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'mine_nearest',
    description: '让工程师真实走近最近指定资源/树木/岩石并举镐开采（零作弊、真实挖掘进度条）。启动后等待几秒再查 get_state。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '可选：资源名，如 iron-ore / copper-ore / coal / stone' },
        count: { type: 'number', description: '目标开采数量（1-20），默认 5' },
      },
    },
  },
  {
    name: 'craft_item',
    description: '真实手搓指定配方物品（进入原版手搓队列并消耗背包材料，缺料会报错）。',
    inputSchema: {
      type: 'object',
      properties: {
        recipe: { type: 'string', description: '配方英文名，如 iron-gear-wheel / burner-mining-drill / stone-furnace / transport-belt' },
        count: { type: 'number', description: '制作数量，默认 1' },
      },
      required: ['recipe'],
    },
  },
  {
    name: 'place_entity',
    description: '在工程师10格建造半径内摆放背包里已有的建筑/矿机/石炉（严格消耗背包物品，太远会报错需先 walk_to）。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '实体英文名，如 burner-mining-drill / stone-furnace / transport-belt' },
        x: { type: 'number', description: 'X 坐标' },
        y: { type: 'number', description: 'Y 坐标' },
        direction: { type: 'number', description: '朝向（0=北, 4=东, 8=南, 12=西）' },
      },
      required: ['name', 'x', 'y'],
    },
  },
  {
    name: 'insert_into_entity',
    description: '在10格交互半径内把背包物品投进建筑库存：燃料(coal/wood)进燃料槽，矿石进石炉输入槽，科研包(automation/logistic-science-pack)只进实验室 lab_input（v0.3.4 起支持）。失败返回 error_code ∈ no_entity_at_coords|not_insertable|inventory_full|too_far_to_reach|missing_item_in_inventory，并附 triedInvs（这台机器上试过的库存名，含 lab_input）、tried、nearest_insertable 与中文 hint——照着改坐标/改物品即可，不要重复同一调用。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '目标建筑 X 坐标' },
        y: { type: 'number', description: '目标建筑 Y 坐标' },
        item: { type: 'string', description: '投入物品英文名，如 coal / iron-ore / copper-ore' },
        count: { type: 'number', description: '投入数量，默认 5' },
      },
      required: ['x', 'y', 'item'],
    },
  },
  {
    name: 'take_from_entity',
    description: '在10格交互半径内，从石炉等建筑的输出槽取出烧好的成品（如 iron-plate / copper-plate）放入背包。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '目标建筑 X 坐标' },
        y: { type: 'number', description: '目标建筑 Y 坐标' },
        item: { type: 'string', description: '可选：指定取出的物品名，不填则取出全部产物' },
        count: { type: 'number', description: '最多取出数量，默认 50' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'stop_action',
    description: '立即停止工程师当前的步行或采矿动作。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'unstuck',
    description: '解卡专用（不是赶路）：停止当前动作，把卡住的工程师挪到最近 1-2.5 格可站立空地上（同 surface，禁止跨图传送），返回 {ok,action:"unstuck",from,to,moved,surface,nearest_obstacle}。走到 walk_stuck / walk_no_path 时先调用它，再重新 walk_to。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'say',
    description: '在异星工厂游戏聊天框发一句话跟主人互动。',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '要说的话' },
      },
      required: ['message'],
    },
  },
  {
    name: 'set_recipe',
    description: '给 10 格内坐标上的组装机/熔炉设置配方（真实调用 entity.set_recipe，不消耗也不凭空产生物品）。返回实际生效的配方名。需先用 place_entity 放好 assembling-machine-1 且挖矿/手搓解锁配方。返回结构：{ok:true,building,building_type,tile,center,recipe,requested,matched,candidates} 或 {ok:false,error:no_entity_at_coords|recipe_not_found|recipe_not_enabled|no_supported_crafting_machine|too_far_to_reach,tried:[...]}。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '组装机所在 tile X 坐标（与 get_state 的 tile 一致）' },
        y: { type: 'number', description: '组装机所在 tile Y 坐标' },
        recipe: { type: 'string', description: '配方英文名，如 iron-gear-wheel / copper-cable / iron-plate / electronic-circuit' },
      },
      required: ['x', 'y', 'recipe'],
    },
  },
  {
    name: 'place_line',
    description: '沿一条直线连续放置同类 1x1 实体（传送带/管道/电线杆），真实扣背包物品，受 10 格建造半径限制，单次最多 64 格。从 first 到 last 含两端点；direction 省略时自动取主轴方向。返回结构：{ok,item,direction,requested,placed,complete,cells:[{x,y}],first_failure:{x,y,reason,hint,index}|null,remaining_in_inventory}；reason ∈ missing_item|too_far|occupied|cannot_place|create_failed。可能只放了一部分（ok:false 但 placed>0）。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: '实体英文名（与物品同名），如 transport-belt / pipe / small-electric-pole / medium-electric-pole' },
        x1: { type: 'number', description: '起点 tile X' },
        y1: { type: 'number', description: '起点 tile Y' },
        x2: { type: 'number', description: '终点 tile X（含）' },
        y2: { type: 'number', description: '终点 tile Y（含）' },
        direction: { type: 'number', description: '可选朝向：0=北,4=东,8=南,12=西；省略则按直线主轴自动选' },
      },
      required: ['item', 'x1', 'y1', 'x2', 'y2'],
    },
  },
  {
    name: 'scan_area',
    description: '扫描地图上以 (x,y) 为中心、radius 格内的实体，按距离由近到远返回最多 200 条。what：resource=矿脉（每条带 amount）|entity=建筑/树木/单位|item=地上掉落物（带 amount）|ghost=蓝图幽灵（带 ghost_type）|也可直接填实体英文名(如 iron-ore)或类型(如 assembling-machine)。radius 1-64（默认 32，超 64 自动压到 64）；超过 200 条截断并 truncated=true。返回结构：{ok:true,what,mode,center,radius,count,fetched,max_results,truncated,entities:[{name,type,position,tile,distance,amount?,status?}]}。x/y 省略时以工程师当前位置为中心。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '可选：扫描中心 tile X（省略=工程师位置）' },
        y: { type: 'number', description: '可选：扫描中心 tile Y' },
        radius: { type: 'number', description: '扫描半径（格），1-64，默认 32' },
        what: { type: 'string', description: 'resource | entity | item | ghost | 实体英文名 | 实体类型，默认 resource' },
      },
    },
  },
  {
    name: 'scan_ascii_grid',
    description: '把 (x,y) 周围 radius 格画成 31x31（radius=15）的高对比 ASCII 地图，专治 2D 盲区：一眼看清哪边是墙/矿/水/地上物品、自己在哪。图例：@ 自己 / # 建筑或障碍 / o 矿脉 / * 地上物品 / + 蓝图幽灵 / c 其他角色 / ~ 水 / . 空地。返回 {ok,center,radius,origin,size,legend,rows:[31 个等宽字符串],marks:[{char,name,type,tile}]}。rows[0] 是最北一行，字符第 0 列对应 origin.x。radius 3-30（默认 15）。放建筑前先看这张图，能少走很多 no_path。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '可选：中心 tile X（省略=工程师位置）' },
        y: { type: 'number', description: '可选：中心 tile Y' },
        radius: { type: 'number', description: '半径（格），3-30，默认 15（画出 31x31）' },
      },
    },
  },
  {
    name: 'stamp_smelting_row',
    description: '模块原语：从 tile (x,y) 起沿一行放 count 台石炉（2x2，横向按 2 格步进，direction="vertical" 则向南）。规矩：先把整行空位 check 完（can_place_entity），再一次性放，放完逐格回读 tile 上的实体校验 name/坐标；不会静默歪放。返回 {ok,entity,direction,requested,placed,slots,failed,mismatches,item,item_after,hint}；error ∈ unknown_entity|blocked（附 blocked 坐标）|missing_items（附 need/have）|no_airi_character。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '第一台石炉左上角 tile X' },
        y: { type: 'number', description: '第一台石炉左上角 tile Y' },
        count: { type: 'number', description: '台数，1-40' },
        direction: { type: 'string', description: 'horizontal（默认，向东排）或 vertical（向南排）' },
      },
      required: ['x', 'y', 'count'],
    },
  },
  {
    name: 'stamp_science_block',
    description: '模块原语：从 tile (x,y) 起放 count 台实验室（3x3，横向按 3 格步进，direction="vertical" 则向南）。同样先 check 空位、放完逐格回读校验，绝不静默歪放。返回结构和错误码同 stamp_smelting_row。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '第一台实验室左上角 tile X' },
        y: { type: 'number', description: '第一台实验室左上角 tile Y' },
        count: { type: 'number', description: '台数，1-40' },
        direction: { type: 'string', description: 'horizontal（默认，向东排）或 vertical（向南排）' },
      },
      required: ['x', 'y', 'count'],
    },
  },
  {
    name: 'get_research',
    description: '查询研究状态（只读）：当前研究 current（可能 null）、progress 0..1、现在可研究的科技 available（最多 20 个，automation 排第一，每项 {name,title,cost,level,prerequisites_met,unit_ingredients}）、available_total、已研究数量与最近 5 个 researched.recent、所在 force。返回结构：{ok:true,force,current,progress,current_cost,current_unit_ingredients,research_enabled,available_total,available:[...],researched:{count,recent},hint}。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_research',
    description: '设置当前研究科技（立刻开始研究）：force.current_research = technologies[technology]。只能选「已启用、未研究、所有前置已完成」的科技；成功返回 {ok:true,current,progress,force,cost,unit_ingredients}，失败返回 {ok:false,error:{code,message,hint}}，code ∈ tech_not_found | not_available | prerequisites_missing | no_force。technology 用英文名（如 automation），见 get_research.available[].name。',
    inputSchema: {
      type: 'object',
      properties: {
        technology: { type: 'string', description: '科技英文名，如 automation / logistics / steel-processing' },
      },
      required: ['technology'],
    },
  },
  {
    name: 'research_status',
    description: '诊断研究为什么不动（只读）：labs 实验室数量、science_packs 实验室里现存科学包计数（键为 automation_science 这种形式，另有 science_packs_by_item 原名）、labs_with_packs、current/progress、当前科技 needed 与 missing_packs、can_research、hint。没有当前研究 / labs=0 / 缺科学包时 hint 会直接说明下一步该做什么。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_power',
    description: '查询电力网络摘要（只读，mod get_power 原样返回）：forces.player 各电网的 satisfaction / production_satisfaction / produced / consumed / maximum_production，外加 poles（电线杆总数）与 force。satisfaction<1 表示电网过载、maximum_production=0 表示没有发电；用于消除「电力不可见」盲区。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bp_list',
    description: '列出服务器蓝图目录（C:\\tmp\\airi-factorio-server\\blueprints\\*.txt）里的所有蓝图（只读）：返回 {ok,success,dir,count,blueprints:[{name,file,sizeBytes,entities,label?}]}。entities 由 mod 解析蓝图串得出；解析失败的蓝图带 error 字段。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bp_info',
    description: '查看一份蓝图的实体清单/包围盒/估算建造成本（只读，不建造）：返回 {ok,success,name,label,entityCount,bbox:{left_top,right_bottom},entities:[{name,position,direction,recipe?,quality?,tile?}],estimatedCost:{item:count}}。文件不存在返回 {ok:false,error:"blueprint_not_found"}；解析失败返回 error:"blueprint_parse_error"。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '蓝图名（不含 .txt），如 copper-cell / coal-miner-cell / gear-cell' },
      },
      required: ['name'],
    },
  },
  {
    name: 'bp_stamp',
    description: '把一份蓝图一次性铺到世界坐标 (x,y)（(x,y)=蓝图包围盒 left_top 所在 tile），由 mod 的 blueprint_stamp 正式路径逐个 create_entity，不是逐格手摆。mode="real" 造真建筑、mode="ghost" 只造蓝图幽灵（不耗料）；consume=true 时先原子预检 force 库存，缺料返回 {ok:false,error:"missing_item",missing:[{item,need,have}]} 且不落任何实体，consume=false 为 creative 调试（返回 creative:true）。force 默认 "player"。direction 只支持 0/4/8/12（蓝图按 90° 旋转）。已存在同种实体的格子计入 skipped（幂等）。返回 {ok,success,placed,placedEntities:[{name,x,y,recipe?,direction?}],skipped,failed:[{name,x,y,reason}],missing,bbox,mode,consume,creative,force,direction,entityCount}（ok 与 success 同值；placedEntities 由蓝图 plan 推导，skipped>0 时带 placedEntitiesNote）。坐标硬规格：bbox.left_top=(x,y)；burner-mining-drill 真中心=(x+1,y+1)、占 tile (x,y)..(x+1,y+1)；stone-furnace 左上 tile=(x,y+2)、中心=(x+1,y+3)。错误码：blueprint_not_found | blueprint_parse_error | invalid_mode | invalid_direction | unknown_force | missing_item | too_far | no_airi_character。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '蓝图名（不含 .txt），如 copper-cell' },
        x: { type: 'number', description: '蓝图包围盒左上角 X（世界 tile）' },
        y: { type: 'number', description: '蓝图包围盒左上角 Y（世界 tile）' },
        mode: { type: 'string', description: 'real（造真建筑，默认）或 ghost（只造蓝图幽灵）' },
        consume: { type: 'boolean', description: '是否从 force 库存扣料，默认 true；false=creative 调试' },
        force: { type: 'string', description: 'force 名，默认 player' },
        direction: { type: 'number', description: '旋转方向 0=不转,4=顺时针90°,8=180°,12=逆时针90°' },
      },
      required: ['name', 'x', 'y'],
    },
  },
  {
    name: 'bp_capture',
    description: '把世界上一块矩形区域（tile，含端点）拍成蓝图并写入 blueprints\\<name>.txt：返回 {ok,success,name,file,sizeBytes,entityCount,bbox,entities}。只收录可建造实体（跳过矿脉/树木/角色/幽灵/掉落物），坐标归一化到包围盒左上角 (0,0)，配方与品质会一起拍下。x1,y1,x2,y2 顺序无关；区域上限 64x64。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '保存的蓝图名（不含 .txt），如 copper-cell' },
        x1: { type: 'number', description: '区域一角 X' },
        y1: { type: 'number', description: '区域一角 Y' },
        x2: { type: 'number', description: '区域另一角 X' },
        y2: { type: 'number', description: '区域另一角 Y' },
      },
      required: ['name', 'x1', 'y1', 'x2', 'y2'],
    },
  },
]

function luaEscape(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')
}

function reqNum(name, v) {
  if (v === undefined || v === null || v === '')
    throw new Error(`缺少必填数字参数 ${name}`)
  const n = Number(v)
  if (!Number.isFinite(n))
    throw new Error(`参数 ${name} 必须是数字，收到: ${v}`)
  return n
}

function optNum(v) {
  if (v === undefined || v === null || v === '')
    return 'nil'
  const n = Number(v)
  if (!Number.isFinite(n))
    throw new Error(`可选数字参数非法: ${v}`)
  return n
}

function safeBlueprintName(name) {
  const s = String(name ?? '')
  if (!/^[A-Za-z0-9._-]+$/.test(s) || s === '.' || s === '..' || s.length > 64)
    throw new Error('非法蓝图名（只允许字母/数字/._-）: ' + JSON.stringify(s))
  return s
}

function blueprintFilePath(name) {
  return path.join(BLUEPRINT_DIR, safeBlueprintName(name) + '.txt')
}

function readBlueprintDir() {
  try {
    return fs.readdirSync(BLUEPRINT_DIR).filter(f => /\.txt$/i.test(f)).sort()
  }
  catch (e) {
    if (e && e.code === 'ENOENT')
      return []
    throw e
  }
}

// RCON 返回的 body 应是纯 JSON；个别情况下会被日志/空行包住，取最外层花括号再解析一次。
function parseToolJson(text) {
  const s = String(text ?? '').trim()
  try { return JSON.parse(s) }
  catch {}
  const i = s.indexOf('{')
  const j = s.lastIndexOf('}')
  if (i >= 0 && j > i) {
    try { return JSON.parse(s.slice(i, j + 1)) }
    catch {}
  }
  return null
}

// 上层（规划器/工人）有的读 ok、有的读 success，这里统一成两个字段同值。
function withSuccess(obj) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj) && 'ok' in obj)
    obj.success = obj.ok
  return obj
}

// 从蓝图内容（0+base64(zlib(json))）推导每个实体落地后的 tile，用于 bp_stamp 的 placedEntities。
// 注意：这是按 blueprint plan 推导，不是游戏中回读；skipped>0 时返回值里会带 placedEntitiesNote。
function bpPlannedEntities(content, ctx) {
  try {
    let s = String(content || '').trim()
    if (s.startsWith('0'))
      s = s.slice(1)
    const json = zlib.inflateSync(Buffer.from(s, 'base64')).toString('utf8')
    const parsed = JSON.parse(json)
    const bp = parsed.blueprint || parsed
    const ents = bp.entities || []
    const q = Math.round(Number(ctx.direction || 0) / 4)
    const rot = (px, py) => q === 1 ? [-py, px] : q === 2 ? [-px, -py] : q === 3 ? [py, -px] : [px, py]
    return ents.map((e) => {
      const p = e.position || {}
      const [rx, ry] = rot(Number(p.x || 0), Number(p.y || 0))
      const out = {
        name: e.name,
        x: Math.floor(Number(ctx.x) + rx),
        y: Math.floor(Number(ctx.y) + ry),
      }
      if (e.direction !== undefined)
        out.direction = (Number(e.direction) + q * 4) % 16
      if (e.recipe)
        out.recipe = e.recipe
      return out
    })
  }
  catch {
    return []
  }
}

async function execTool(name, args = {}) {
  if (name === 'get_state')
    return await sendRconCommand('/silent-command rcon.print(remote.call("airi", "get_state"))')
  if (name === 'walk_to')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "walk_to", ${Number(args.x)}, ${Number(args.y)}))`)
  if (name === 'stop_action')
    return await sendRconCommand('/silent-command rcon.print(remote.call("airi", "stop_action"))')
  if (name === 'unstuck')
    return await sendRconCommand('/silent-command rcon.print(remote.call("airi", "unstuck"))')
  if (name === 'craft_item')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "craft_item", "${luaEscape(args.recipe)}", ${Number(args.count || 1)}))`)
  if (name === 'place_entity')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "place_entity", "${luaEscape(args.name)}", ${Number(args.x)}, ${Number(args.y)}, ${Number(args.direction || 0)}))`)
  if (name === 'mine_nearest')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "mine_nearest", "${luaEscape(args.target || '')}", ${Number(args.count || 5)}))`)
  if (name === 'insert_into_entity')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "insert_into_entity", ${Number(args.x)}, ${Number(args.y)}, "${luaEscape(args.item)}", ${Number(args.count || 5)}))`)
  if (name === 'take_from_entity')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "take_from_entity", ${Number(args.x)}, ${Number(args.y)}, "${luaEscape(args.item || '')}", ${Number(args.count || 50)}))`)
  if (name === 'say')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "say", "${luaEscape(args.message || '')}"))`)
  if (name === 'set_recipe') {
    if (!args.recipe)
      throw new Error('缺少必填参数 recipe（配方英文名，如 iron-gear-wheel）')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "set_recipe", ${reqNum('x', args.x)}, ${reqNum('y', args.y)}, "${luaEscape(args.recipe)}"))`)
  }
  if (name === 'place_line') {
    if (!args.item)
      throw new Error('缺少必填参数 item（实体英文名，如 transport-belt）')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "place_line", "${luaEscape(args.item)}", ${reqNum('x1', args.x1)}, ${reqNum('y1', args.y1)}, ${reqNum('x2', args.x2)}, ${reqNum('y2', args.y2)}, ${optNum(args.direction)}))`)
  }
  if (name === 'scan_area')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "scan_area", ${optNum(args.x)}, ${optNum(args.y)}, ${optNum(args.radius)}, "${luaEscape(args.what || 'resource')}"))`)
  if (name === 'scan_ascii_grid')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "scan_ascii_grid", ${optNum(args.x)}, ${optNum(args.y)}, ${optNum(args.radius)}))`)
  if (name === 'stamp_smelting_row') {
    if (args.count === undefined) throw new Error('缺少必填参数 count（台数）')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "stamp_smelting_row", ${reqNum('x', args.x)}, ${reqNum('y', args.y)}, ${reqNum('count', args.count)}, "${luaEscape(args.direction || 'horizontal')}"))`)
  }
  if (name === 'stamp_science_block') {
    if (args.count === undefined) throw new Error('缺少必填参数 count（台数）')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "stamp_science_block", ${reqNum('x', args.x)}, ${reqNum('y', args.y)}, ${reqNum('count', args.count)}, "${luaEscape(args.direction || 'horizontal')}"))`)
  }
  if (name === 'get_research')
    return await sendRconCommand('/silent-command rcon.print(remote.call("airi", "get_research"))')
  if (name === 'set_research') {
    if (!args.technology)
      throw new Error('缺少必填参数 technology（科技英文名，如 automation）')
    return await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "set_research", "${luaEscape(args.technology)}"))`)
  }
  if (name === 'research_status')
    return await sendRconCommand('/silent-command rcon.print(remote.call("airi", "research_status"))')
  if (name === 'get_power')
    return await sendRconCommand('/silent-command rcon.print(remote.call("airi", "get_power"))')
  if (name === 'bp_list') {
    const files = []
    for (const f of readBlueprintDir()) {
      const full = path.join(BLUEPRINT_DIR, f)
      const st = fs.statSync(full)
      files.push({
        name: f.replace(/\.txt$/i, ''),
        file: full,
        sizeBytes: st.size,
        content: fs.readFileSync(full, 'utf8').trim(),
      })
    }
    const payload = JSON.stringify({ dir: BLUEPRINT_DIR, files })
    const text = await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "blueprint_list", "${luaEscape(payload)}"))`)
    const parsed = parseToolJson(text)
    return parsed ? JSON.stringify(withSuccess(parsed)) : text
  }
  if (name === 'bp_info') {
    const safe = safeBlueprintName(args.name)
    const file = blueprintFilePath(safe)
    if (!fs.existsSync(file))
      return JSON.stringify(withSuccess({ ok: false, error: 'blueprint_not_found', name: safe, file, dir: BLUEPRINT_DIR }))
    const content = fs.readFileSync(file, 'utf8').trim()
    const text = await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "blueprint_info", "${luaEscape(safe)}", "${luaEscape(content)}"))`)
    const parsed = parseToolJson(text)
    return parsed ? JSON.stringify(withSuccess(parsed)) : text
  }
  if (name === 'bp_stamp') {
    const safe = safeBlueprintName(args.name)
    const file = blueprintFilePath(safe)
    if (!fs.existsSync(file))
      return JSON.stringify(withSuccess({ ok: false, error: 'blueprint_not_found', name: safe, file, dir: BLUEPRINT_DIR }))
    const content = fs.readFileSync(file, 'utf8').trim()
    const mode = (String(args.mode || 'real') === 'ghost') ? 'ghost' : 'real'
    const consume = (args.consume === undefined || args.consume === null) ? true : Boolean(args.consume)
    const force = String(args.force || 'player')
    const dir = Number.isFinite(Number(args.direction)) ? Number(args.direction) : 0
    const text = await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "blueprint_stamp", "${luaEscape(safe)}", "${luaEscape(content)}", ${reqNum('x', args.x)}, ${reqNum('y', args.y)}, "${mode}", ${consume ? 'true' : 'false'}, "${luaEscape(force)}", ${dir}))`)
    const parsed = parseToolJson(text)
    if (!parsed)
      return text
    withSuccess(parsed)
    // placedEntities 由 blueprint plan 推导（不是游戏中回读）；skipped>0 时加 note 说明可能包含被跳过的条目。
    parsed.placedEntities = (Number(parsed.placed) > 0)
      ? bpPlannedEntities(content, { x: args.x, y: args.y, direction: dir })
      : []
    if (Number(parsed.placed) > 0 && (Number(parsed.skipped) > 0 || (parsed.failed && Object.keys(parsed.failed).length > 0)))
      parsed.placedEntitiesNote = 'derived from blueprint plan; may include skipped/failed entries (see skipped/failed counts)'
    return JSON.stringify(parsed)
  }
  if (name === 'bp_capture') {
    const safe = safeBlueprintName(args.name)
    const text = await sendRconCommand(`/silent-command rcon.print(remote.call("airi", "blueprint_capture", "${luaEscape(safe)}", ${reqNum('x1', args.x1)}, ${reqNum('y1', args.y1)}, ${reqNum('x2', args.x2)}, ${reqNum('y2', args.y2)}))`)
    const parsed = parseToolJson(text)
    if (!parsed)
      throw new Error('游戏返回的不是 JSON（可能 RCON 超时/输出被截断）: ' + text.slice(0, 400))
    if (!parsed.ok || !parsed.content)
      return JSON.stringify(withSuccess(parsed))
    fs.mkdirSync(BLUEPRINT_DIR, { recursive: true })
    const file = path.join(BLUEPRINT_DIR, safe + '.txt')
    // "0" 版本前缀让 .txt 成为游戏可直接导入的蓝图串；mod 侧 bp_decode 会剥掉它。
    const stored = '0' + parsed.content
    fs.writeFileSync(file, stored, 'utf8')
    return JSON.stringify(withSuccess({
      ok: true,
      name: safe,
      file,
      sizeBytes: Buffer.byteLength(stored, 'utf8'),
      entityCount: parsed.entityCount,
      bbox: parsed.bbox,
      entities: parsed.entities,
    }))
  }
  throw new Error(`Unknown tool: ${name}`)
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/health') {
    res.end(JSON.stringify({ ok: true, service: 'airi-factorio-mcp-bridge', rcon: `${RCON_HOST}:${RCON_PORT}` }))
    return
  }
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method Not Allowed' }))
    return
  }
  let raw = ''
  for await (const chunk of req) raw += chunk
  try {
    const msg = JSON.parse(raw)
    const { id, method, params } = msg
    if (method === 'initialize') {
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'airi-factorio-mcp-bridge', version: '0.2.4' },
        },
      }))
      return
    }
    if (method === 'tools/list') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: TOOLS } }))
      return
    }
    if (method === 'tools/call') {
      try {
        const text = await execTool(params?.name, params?.arguments || {})
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } }))
      }
      catch (e) {
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(e?.message || e) }] } }))
      }
      return
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result: {} }))
  }
  catch (e) {
    res.statusCode = 400
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: String(e?.message || e) } }))
  }
})

server.listen(MCP_PORT, '127.0.0.1', () => {
  console.log(`[factorio-mcp-bridge] listening on http://127.0.0.1:${MCP_PORT}/mcp -> RCON ${RCON_HOST}:${RCON_PORT}`)
})
