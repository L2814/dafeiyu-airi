#!/usr/bin/env node
/**
 * AIRI RimWorld MCP Bridge (rimworld-mcp-bridge.mjs)
 * Listens on http://127.0.0.1:18081/mcp (Streamable HTTP JSON-RPC 2.0)
 *
 * v0.3.0 — honest link:
 *  - endpoint discovery: runtime.json first, then the live GABP port/token read from
 *    Player.log ("[RimBridge] GABP server running standalone on port N" + "Bridge token: T").
 *    runtime.json goes stale (it is only written by whoever starts the publisher and is NOT
 *    refreshed by the mod), so trusting it alone silently points the bridge at a dead port.
 *  - every failure becomes a structured BridgeError (code/message/attempts) instead of an
 *    empty body being handed to res.json() ("Unexpected end of JSON input").
 *  - get_colony_state never claims ok:true when the bridge is down, and never presents a
 *    main-menu session as an empty colony (loaded:false + note).
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const MCP_PORT = Number(process.env.RIMWORLD_MCP_PORT || 18081)
const RUNTIME_JSON = process.env.RIMUIMCP_CONFIG || 'C:\\tmp\\game-refs\\rimUIMCP\\work\\runtime.json'
const PROBE_TIMEOUT_MS = Number(process.env.RIMUIMCP_PROBE_TIMEOUT_MS || 2000)
const DISCOVERY_TTL_MS = Number(process.env.RIMUIMCP_DISCOVERY_TTL_MS || 5000)
const SAVES_DIR = process.env.RIMWORLD_SAVES_DIR
  || `${process.env.LOCALAPPDATA || 'C:\\Users\\PC\\AppData\\Local'}\\..\\LocalLow\\Ludeon Studios\\RimWorld by Ludeon Studios\\Saves`

function defaultPlayerLog() {
  const base = process.env.LOCALAPPDATA
  if (!base)
    return ''
  return `${base}\\Low\\Ludeon Studios\\RimWorld by Ludeon Studios\\Player.log`
}

const PLAYER_LOG = process.env.RIMUIMCP_PLAYER_LOG || defaultPlayerLog()

class BridgeError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    Object.assign(this, extra)
  }

  toJSON() {
    const out = { code: this.code, message: this.message }
    if (this.details)
      out.details = this.details
    if (this.attempts)
      out.attempts = this.attempts
    if (this.url)
      out.url = this.url
    if (this.source)
      out.source = this.source
    if (this.rpcError)
      out.rpcError = this.rpcError
    return out
  }
}

function readRuntimeConfig() {
  try {
    if (!existsSync(RUNTIME_JSON))
      return null
    return JSON.parse(readFileSync(RUNTIME_JSON, 'utf8'))
  }
  catch {
    return null
  }
}

/** Last GABP endpoint announced by the mod in this Player.log (port + token). */
function logEndpoint() {
  if (!PLAYER_LOG || !existsSync(PLAYER_LOG))
    return null
  try {
    const size = statSync(PLAYER_LOG).size
    const start = Math.max(0, size - 400_000)
    const raw = readFileSync(PLAYER_LOG, 'utf8')
    const text = raw.slice(start)
    const lines = text.split(/\r?\n/)
    let port = null
    let token = null
    for (const line of lines) {
      const p = /\[RimBridge\] GABP server running standalone on port (\d+)/.exec(line)
      if (p) {
        port = Number(p[1])
        token = null // token line always follows its own port line
        continue
      }
      const t = /\[RimBridge\] Bridge token:\s*(\S+)/.exec(line)
      if (t && port)
        token = t[1]
    }
    if (!port || !token)
      return null
    return { url: `http://127.0.0.1:${port}`, token, source: 'Player.log' }
  }
  catch {
    return null
  }
}

function endpointCandidates() {
  const list = []
  const rt = readRuntimeConfig()
  if (rt?.url && rt?.token)
    list.push({ url: String(rt.url).replace(/\/+$/, ''), token: String(rt.token), source: 'runtime.json' })
  const le = logEndpoint()
  if (le && !list.some(c => c.url === le.url))
    list.push(le)
  return list
}

async function probeCall(url, token, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const res = await fetch(`${url}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ requestId: `probe-${Date.now().toString(36)}`, method: 'session.status', args: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    if (!res.ok)
      return { ok: false, reason: `HTTP ${res.status}${text.trim() ? `: ${text.trim().slice(0, 120)}` : ''}` }
    if (!text.trim())
      return { ok: false, reason: 'empty response body' }
    let data
    try {
      data = JSON.parse(text)
    }
    catch {
      return { ok: false, reason: `non-JSON response body: ${text.trim().slice(0, 120)}` }
    }
    if (data && data.success === false)
      return { ok: false, reason: `session.status failed: ${data?.error?.message || data?.error?.code || 'success=false'}` }
    return { ok: true, data }
  }
  catch (e) {
    const reason = e?.name === 'TimeoutError'
      ? `timeout after ${timeoutMs}ms`
      : (e?.cause?.code || e?.code || e?.message || String(e))
    return { ok: false, reason: String(reason) }
  }
}

let resolved = null // { url, token, source, at }
let lastFailure = null // { at, error }

function invalidateEndpoint() {
  resolved = null
}

async function resolveRuntime({ force = false } = {}) {
  if (!force && resolved && Date.now() - resolved.at < DISCOVERY_TTL_MS)
    return resolved
  if (!force && lastFailure && Date.now() - lastFailure.at < DISCOVERY_TTL_MS)
    throw lastFailure.error

  const list = endpointCandidates()
  if (!list.length) {
    const err = new BridgeError(
      'RIM_BRIDGE_ENDPOINT_MISSING',
      `找不到 rimUIMCP 端点：runtime.json(${RUNTIME_JSON}) 无 url/token，Player.log(${PLAYER_LOG || '未设置'}) 中也没有 GABP 端口/令牌`,
    )
    lastFailure = { at: Date.now(), error: err }
    throw err
  }

  const attempts = []
  for (const c of list) {
    const r = await probeCall(c.url, c.token)
    attempts.push({ source: c.source, url: c.url, ok: r.ok, reason: r.reason })
    if (r.ok) {
      if (resolved?.url !== c.url)
        console.log(`[rimworld-mcp-bridge] rimUIMCP endpoint -> ${c.url} (via ${c.source})`)
      resolved = { url: c.url, token: c.token, source: c.source, at: Date.now() }
      lastFailure = null
      return resolved
    }
  }
  const err = new BridgeError(
    'RIM_BRIDGE_DOWN',
    `rimUIMCP 不可达（探测 ${attempts.length} 个端点全部失败）`,
    { attempts },
  )
  lastFailure = { at: Date.now(), error: err }
  throw err
}

function describeFetchError(e, timeoutMs) {
  if (e?.name === 'TimeoutError')
    return { code: 'RIM_BRIDGE_TIMEOUT', reason: `超时 ${timeoutMs}ms` }
  const code = e?.cause?.code || e?.code
  if (code)
    return { code: 'RIM_BRIDGE_UNREACHABLE', reason: String(code) }
  return { code: 'RIM_BRIDGE_UNREACHABLE', reason: String(e?.message || e) }
}

async function callRimUIMCP(method, args = {}, timeoutMs = 15_000, retried = false) {
  const rt = await resolveRuntime()
  let res
  let text
  try {
    res = await fetch(`${rt.url}/call`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rt.token}`,
      },
      body: JSON.stringify({
        requestId: `ag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        method,
        args,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    text = await res.text()
  }
  catch (e) {
    invalidateEndpoint()
    if (!retried)
      return callRimUIMCP(method, args, timeoutMs, true)
    const { code, reason } = describeFetchError(e, timeoutMs)
    throw new BridgeError(code, `rimUIMCP ${method} 请求失败：${reason} (${rt.url} via ${rt.source})`, { url: rt.url, source: rt.source })
  }

  if (!res.ok) {
    invalidateEndpoint()
    const detail = text.trim() ? text.trim().slice(0, 200) : '(empty body)'
    throw new BridgeError('RIM_BRIDGE_HTTP', `rimUIMCP ${method} 返回 HTTP ${res.status}：${detail} (${rt.url} via ${rt.source})`, { url: rt.url, source: rt.source })
  }
  if (!text.trim()) {
    invalidateEndpoint()
    throw new BridgeError('RIM_BRIDGE_EMPTY_RESPONSE', `rimUIMCP ${method} 返回空响应体（HTTP ${res.status}），无法解析 (${rt.url} via ${rt.source})`, { url: rt.url, source: rt.source })
  }
  let data
  try {
    data = JSON.parse(text)
  }
  catch {
    invalidateEndpoint()
    throw new BridgeError('RIM_BRIDGE_BAD_JSON', `rimUIMCP ${method} 返回非 JSON：${text.trim().slice(0, 200)} (${rt.url} via ${rt.source})`, { url: rt.url, source: rt.source })
  }
  if (data && data.success === false) {
    // 透传上游错误码：否则 UNKNOWN_DEF / CANNOT_PLACE 等全被压成 RIM_RPC_ERROR，AIRI 看不出该改什么。
    const upstream = data?.error || data
    const msg = upstream?.message || upstream?.code || 'success=false'
    const code = typeof upstream?.code === 'string' && upstream.code ? upstream.code : 'RIM_RPC_ERROR'
    throw new BridgeError(code, `rimUIMCP ${method} 调用失败：${msg}`, { rpcError: upstream, details: upstream?.details, url: rt.url, source: rt.source })
  }
  return data
}

const TOOLS = [
  {
    name: 'get_colony_state',
    description: '获取《环世界（RimWorld 1.6）》精炼殖民地状态：游戏时间/暂停/速度、全部殖民者(id/姓名/坐标/当前任务/饥饿/心情/技能)、当前可点击界面按钮列表。桥断开时返回 isError + ok:false 结构化错误；游戏未载入殖民地时返回 loaded:false。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_speed',
    description: '控制环世界时间流速：0=暂停, 1=正常1倍速, 2=2倍速, 3=3倍速。下达完规划后务必切回 1 或 2 让小人干活！',
    inputSchema: {
      type: 'object',
      properties: { speed: { type: 'number', description: '0=暂停, 1=1x, 2=2x, 3=3x' } },
      required: ['speed'],
    },
  },
  {
    name: 'select_pawn',
    description: '选中指定殖民者并把镜头聚焦到他身上（屏幕可见！）。',
    inputSchema: {
      type: 'object',
      properties: { pawnId: { type: 'string', description: '殖民者 id，如 Human718' } },
      required: ['pawnId'],
    },
  },
  {
    name: 'open_panel',
    description: '打开环世界底部主面板（如 Architect 规划建筑 / Work 工作优先级 / Research 研究 / Schedule 日程 / Wildlife 野生动物）。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '面板英文名：Architect / Work / Research / Schedule / Assign / Animals / Wildlife / Quests' } },
      required: ['name'],
    },
  },
  {
    name: 'click_button',
    description: '点击当前屏幕上可见的任意按钮（通过 get_colony_state 的 buttons 列表查看按钮名，如 Zone / Growing zone / Stockpile zone / Orders / Chop wood / Mine / Structure / Production）。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '按钮精确文本名' } },
      required: ['name'],
    },
  },
  {
    name: 'map_drag',
    description: '在地图格子坐标 (x,z) 到 (endX,endZ) 之间左键拖拽（用于划定种植区、储存区、砍树区、挖矿区或铺墙）。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        z: { type: 'number' },
        endX: { type: 'number' },
        endZ: { type: 'number' },
      },
      required: ['x', 'z', 'endX', 'endZ'],
    },
  },
  {
    name: 'map_click',
    description: '点击地图指定格子坐标 (x, z)（用于放置建筑或取消选择）。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        z: { type: 'number' },
        button: { type: 'string', description: 'left 或 right，默认 left' },
      },
      required: ['x', 'z'],
    },
  },
  {
    name: 'build_blueprint',
    description: '在殖民地地图上直接放置一个建造蓝图（服务端 API，不点图标不开弹窗）：不消耗材料、不会立刻建成；殖民者需要搬运材料并施工，材料够且有人干活时会自动建造。常用 defName：Wall(木墙,5木头)、Door、Bed、Table2x2、Table1x2、Campfire(营火)、TorchLamp、WoodFloor/StoneTile(地板)、PlantPot、Sandbags、Barricade、Autodoor。参数：defName(ThingDef)；x,z(目标格子)；rot 可选 north/east/south/west（默认按建筑默认朝向）；stuff 可选材料 ThingDef（如 WoodLog/Steel/BlocksSandstone）；forbidden 可选 true=禁止互动。返回 {blueprintId,defName,x,z,rot,stuff,cost:[{defName,count}],workTotal}。失败返回错误码 UNKNOWN_DEF(无此def)/NOT_BUILDABLE/CANNOT_PLACE(格子被占或地形不允许，含 reason)/CELL_OUT_OF_BOUNDS。',
    inputSchema: {
      type: 'object',
      properties: {
        defName: { type: 'string', description: 'ThingDef 名，如 Wall / Door / Bed / Campfire / WoodFloor' },
        x: { type: 'number' },
        z: { type: 'number' },
        rot: { type: 'string', description: 'north|east|south|west，可选' },
        stuff: { type: 'string', description: '材料 ThingDef，可选（如 WoodLog / Steel）' },
        forbidden: { type: 'boolean', description: '可选，true=禁止互动' },
      },
      required: ['defName', 'x', 'z'],
    },
  },
  {
    name: 'zone_create',
    description: '直接创建区域（服务端 API）：kind=stockpile 储存区 / growing 种植区 / dumping 倾倒区 / prison 监狱活动区 / animal 动物活动区。矩形(x1,z1)-(x2,z2) 含两端格，地图边界自动校验，已被其他区域占用的格子跳过。growing 可传 plantDefName 指定作物：Plant_Rice(水稻) / Plant_Potato(土豆) / Plant_Corn(玉米) / Plant_Healroot(药草) / Plant_Cotton(棉花) / Plant_Pumpkin(南瓜)，否则用默认作物。划完种植区后殖民者会自动去播种（需要有种植技能的殖民者且 Growing 工作未关闭）。返回 {zoneId,cells,cellCount,rect,plantDefName,storagePriority}；cellCount=区域内真实格数（水面等不可用格子会被自动跳过，故可能 < cells）；prison/animal 返回的是 allowed area（areaId/label）。失败码 ZONE_EMPTY/CANNOT_CREATE_AREA/UNKNOWN_DEF/CELL_OUT_OF_BOUNDS。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'stockpile | growing | dumping | prison | animal' },
        x1: { type: 'number' },
        z1: { type: 'number' },
        x2: { type: 'number' },
        z2: { type: 'number' },
        plantDefName: { type: 'string', description: 'growing 专用，作物 ThingDef，如 Plant_Rice' },
      },
      required: ['kind', 'x1', 'z1', 'x2', 'z2'],
    },
  },
  {
    name: 'zone_delete',
    description: '删除区域或活动区：{ok,id,kind:"zone"|"area",type,label,cells,deleted,remainingZones,remainingAreas}。id 用 get_blueprints_zones 返回的 zoneId / areaId（如 Zone_14），也接受纯数字。RimWorld 本身允许删除非空区域（里面的东西不会消失，只是不再被该区域管理），所以不用先清空。失败码 ZONE_NOT_FOUND / UNSUPPORTED（该版本没有 Area 删除接口）/ INVALID_ARGUMENT。主要用途：清掉 cells=0 的空壳区域和越建越乱的重复储存区，避免不同区域重叠。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '区域 id，如 Zone_14（来自 get_blueprints_zones 的 zoneId / areaId）' },
      },
      required: ['id'],
    },
  },
  {
    name: 'designate_area',
    description: '直接对矩形区域下命令（服务端 DesignationManager，不点按钮）：designator=mine 挖矿(岩石) / chop 砍树 / harvest 收获成熟植物 / hunt 狩猎动物 / haul 搬运物品 / deconstruct 拆除玩家建筑 / claim 认领非玩家建筑（直接改归玩家，无设计命令）。矩形(x1,z1)-(x2,z2) 含两端。返回 {added,existing,ineligible,visited,total,errors}：added=新增数，ineligible=范围内没有合适目标的格数。注意：挖矿/砍树只对有对应 Thing 的格子生效（空沙地 added=0）。',
    inputSchema: {
      type: 'object',
      properties: {
        designator: { type: 'string', description: 'mine | chop | harvest | hunt | haul | deconstruct | claim' },
        x1: { type: 'number' },
        z1: { type: 'number' },
        x2: { type: 'number' },
        z2: { type: 'number' },
      },
      required: ['designator', 'x1', 'z1', 'x2', 'z2'],
    },
  },
  {
    name: 'bill_add',
    description: '给工作台加一条生产工作单（服务端 BillStack，不点 Production 面板）：buildingId 用 state.bills / state.map 里工作台的 thing id（如 TableMachining1234 / Thing_xxx 也可）；recipeDefName 是 RecipeDef，如 CookMealSimple(简单餐)、CookMealFine(精致餐)、Make_StoneBlocks(切石块)、Make_ComponentIndustrial、SculptSmall、Make_Bow_ShortBow；count 可选=目标数量（默认1，RepeatCount 模式）。工作台必须是已建成且属于玩家的。返回 {billId,recipe,count,repeatMode,billCount,owner,ownerDef}。失败码 TARGET_GONE/NOT_BILL_GIVER/UNKNOWN_RECIPE/RECIPE_UNAVAILABLE(研究未解锁或该台不能用)。',
    inputSchema: {
      type: 'object',
      properties: {
        buildingId: { type: 'string', description: '工作台 thing id（ThingID 或 GetUniqueLoadID）' },
        recipeDefName: { type: 'string', description: 'RecipeDef 名，如 CookMealSimple' },
        count: { type: 'number', description: '目标数量，默认 1' },
      },
      required: ['buildingId', 'recipeDefName'],
    },
  },
  {
    name: 'work_set_priority',
    description: '设置单个殖民者某项工作的优先级（服务端 workSettings，不点 Work 面板）：workType 用 WorkTypeDef 的 defName（推荐，大小写不敏感）或游戏内中文标签：Firefighter(灭火)/Patient(就医)/Doctor(医生)/PatientBedRest(休养)/BasicWorker(基本)/Warden(监管)/Handling(驯兽)/Cooking(烹饪)/Hunting(狩猎)/Construction(建造)/Growing(种植)/Mining(采矿，不是 Mine)/PlantCutting(割除)/Smithing(锻造)/Tailoring(缝制)/Art(艺术)/Crafting(制作)/Hauling(搬运)/Cleaning(清洁)/Research(研究)。priority：0=关闭，1=最高，2、3、4=最低；默认所有人都是 3。返回 {pawnId,pawnName,workType,before,after,enabled}。pawnId 用 state.pawns 里的 pawnId（如 Thing_Human150）或 id（Human150）。',
    inputSchema: {
      type: 'object',
      properties: {
        pawnId: { type: 'string', description: '如 Thing_Human150 或 Human150' },
        workType: { type: 'string', description: 'WorkTypeDef 名或标签，如 Mine / Grow / Construct' },
        priority: { type: 'number', description: '0=关闭 1=最高 2 3 4=最低' },
      },
      required: ['pawnId', 'workType', 'priority'],
    },
  },
  {
    name: 'combat_status',
    description: '只读：当前战斗态势（服务端快路径，不占 UI 租约，兽袭时随时可调）。返回 {ok,mapId,gameTick,colonistCount,hostiles:[{thingId,uniqueId,def,label,faction,position:{x,z},hp,downed,animal,distanceToColonist}],drafted:[pawnId]}。hostiles 只含敌对且未死亡的小人（倒地的是 downed:true），按离最近殖民者的距离排序；drafted 是已征召殖民者。判断“要不要打”先看这个：没敌人就别动，敌人太近就 combat_flee_to 或 combat_attack_nearest_hostile。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'combat_draft',
    description: '征召/解除征召一个殖民者（直接改服务端 drafter，不点 UI）：draft 默认 true。返回 {ok,pawnId,thingId,thingIdNumber,label,drafted}；失败码 GAME_NOT_READY / TARGET_GONE / NOT_COLONIST / PAWN_DOWNED / PAWN_DEAD / CANNOT_DRAFT（动物、囚犯等不能征召）。征召后小人不再自动干活、会拿武器待命；解散前记得再调一次 draft:false。',
    inputSchema: {
      type: 'object',
      properties: {
        pawnId: { type: 'string', description: '如 Thing_Human150 或 Human150' },
        draft: { type: 'boolean', description: '默认 true（征召）；false=解除征召' },
      },
      required: ['pawnId'],
    },
  },
  {
    name: 'combat_attack',
    description: '命令己方殖民者攻击指定的 Thing（先自动征召，再下 AttackMelee；拿远程武器时用 AttackStatic）。targetThingId 用 state.get_pawns / combat_status 里的 thingId（Thing_Human150 / Thing_143 都可，也接受 uniqueLoadId）。返回 {ok,code,hint,pawnId,targetThingId,targetDef,targetLabel,job,ranged,accepted,drafted}。ok=false 且 code=JOB_REJECTED 表示游戏拒绝了这条指令（无路可走/目标不可达），不是调用失败；失败码另有 GAME_NOT_READY / TARGET_GONE / NOT_COLONIST / PAWN_DOWNED / CANNOT_DRAFT。',
    inputSchema: {
      type: 'object',
      properties: {
        pawnId: { type: 'string', description: '攻击者，如 Thing_Human150' },
        targetThingId: { type: 'string', description: '目标 Thing 的 id，如 Thing_Human150/Thing_143' },
      },
      required: ['pawnId', 'targetThingId'],
    },
  },
  {
    name: 'combat_attack_nearest_hostile',
    description: '自动找最近的敌对小人并攻击（先自动征召，再下近战/远程攻击指令）：radius 默认 40 格（1..200）。返回 {ok,pawnId,targetThingId,targetDef,targetLabel,distance,job,ranged,accepted,drafted}；附近没有敌人时返回 {ok:false,code:"NO_HOSTILE",hint:"附近没有敌人"} 且不做任何改动。这是兽袭时最省事的“打最近那个”，要先看 combat_status 判断值不值得打。',
    inputSchema: {
      type: 'object',
      properties: {
        pawnId: { type: 'string', description: '攻击者，如 Thing_Human150' },
        radius: { type: 'number', description: '搜索半径（格），默认 40，范围 1..200' },
      },
      required: ['pawnId'],
    },
  },
  {
    name: 'combat_flee_to',
    description: '征召殖民者后走到指定安全格（JobDefOf.Goto），用来在兽袭/枪战时把小人撤到后方：x/z 是地图格子坐标（不是屏幕像素），可用 state.map / map_inspect 查。返回 {ok,pawnId,thingId,drafted,cell:{x,z},job,accepted}；坐标不可通行返回 CELL_NOT_WALKABLE，越界返回 CELL_OUT_OF_BOUNDS，小人倒地返回 PAWN_DOWNED。',
    inputSchema: {
      type: 'object',
      properties: {
        pawnId: { type: 'string', description: '要撤退的殖民者，如 Thing_Human150' },
        x: { type: 'number', description: '目标格 X' },
        z: { type: 'number', description: '目标格 Z' },
      },
      required: ['pawnId', 'x', 'z'],
    },
  },
  {
    name: 'zones_forbid',
    description: '批量禁用矩形内可禁用（Forbiddable）的物品/建筑，让小人别去搬、别去修（兽袭时最常用：把外围物资禁掉，免得小人冲出去送死）：x1,z1,x2,z2 任意对角，forbidden 默认 true（false=解除禁用）。返回 {ok,count,changed,candidates,scanned,forbidden,rect:{minX,minZ,maxX,maxZ}}，count=实际改变的数量；范围 >20000 格返回 INVALID_ARGUMENT，越界返回 CELL_OUT_OF_BOUNDS。注意它逐物设置 Forbid，不是限制区域；Zone 本身不可 Forbid。',
    inputSchema: {
      type: 'object',
      properties: {
        x1: { type: 'number', description: '矩形一角 X' },
        z1: { type: 'number', description: '矩形一角 Z' },
        x2: { type: 'number', description: '对角 X' },
        z2: { type: 'number', description: '对角 Z' },
        forbidden: { type: 'boolean', description: '默认 true（禁用）；false=解除禁用' },
      },
      required: ['x1', 'z1', 'x2', 'z2'],
    },
  },
  {
    name: 'get_blueprints_zones',
    description: '只读验收：列出当前地图所有建造蓝图（id/defName/x/z/workLeft/forbidden）和所有区域（储存区/种植区/动物区等 Zone：zoneId/label/cells/plantDefName/storagePriority/bounds）以及活动区（allowed areas：areaId/label/cells/bounds）。可选 defName 过滤蓝图（如 Wall）。用于确认 build_blueprint / zone_create 是否真的生效。',
    inputSchema: {
      type: 'object',
      properties: {
        defName: { type: 'string', description: '可选，只返回该 defName 的蓝图' },
      },
    },
  },
  {
    name: 'get_designations',
    description: '只读验收：列出地图上所有已划标记（Designation），返回 {ok,count,total,defNameFilter,rect,items:[{defName,cell:{x,z},indexedBy:"cell"|"thing",thingId,thingDef}]}。defName 常见 Mine / CutPlant / HarvestPlant / Hunt / Haul / Deconstruct。用来确认 designate_area 是否真的落地，不必再靠 Player.log 噪声推断。先用不带过滤的调用拿 total，再 designate_area 一次，再调一次看新增。',
    inputSchema: {
      type: 'object',
      properties: {
        defName: { type: 'string', description: '可选，只返回该 DesignationDef，如 Mine' },
        x1: { type: 'number', description: '可选矩形过滤：左上/左下 X（四个都要给）' },
        z1: { type: 'number' },
        x2: { type: 'number' },
        z2: { type: 'number' },
      },
    },
  },
  {
    name: 'get_pawns',
    description: '只读：紧凑的小人名单（含倒地与已死亡），用来回答“某个殖民者去哪了”。分页返回 {ok,items:[{id,name,kindDef,factionDef,colonist,playerFaction,downed,dead,spawned,job,x,z,food,rest,mood,healthSummary}],limit,offset,total,truncated,nextCursor,counts,offmapColonists}，不含技能与伤势明细。默认 includeDead/includeDowned 均为 true。默认 limit=20、最大 500；total 是全部 pawn 数（不是返回条数），truncated=true 时用 offset 或 nextCursor 继续取下一页。playerFaction=true 表示玩家派系（不一定是地图内可控）；offmapColonists 是地图外（mothballed/远征）的存活殖民者，get_colony_state.colonists 看不到他们，只数 colonist:true 会得到 0。原 state.pawns 的返回体 >100KB 会把 MCP content 撑到截断，这个工具就是它的紧凑替代。',
    inputSchema: {
      type: 'object',
      properties: {
        includeDead: { type: 'boolean', description: '默认 true，是否包含已死亡的小人' },
        includeDowned: { type: 'boolean', description: '默认 true，是否包含倒地的小人' },
        limit: { type: 'number', description: '每页条数，默认 20，最大 500（越大越容易撞到 8KB MCP 文本上限）' },
        offset: { type: 'number', description: '跳过前 N 条，用于翻页（也接受 cursor/nextCursor）' },
      },
    },
  },
  {
    name: 'map_inspect',
    description: '只读查看单个地图格子（x,z）：terrain 地形与 affordances、zone（zoneId/label/type/plantDefName/storagePriority）、areas、things（id/def/kind/rot/stackCount，最多 10 条）、standable（可站立）、buildable（可建造）、mineable（可挖）、occupant（占位物：def/thingId/kind/rot，kind=blueprint|building|item|pawn|zone|terrain）。用于诊断 build_blueprint 返回的 CANNOT_PLACE：CANNOT_PLACE 的 details 里也带 occupant/zone/terrain/affordances。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '地图格 X' },
        z: { type: 'number', description: '地图格 Z' },
      },
      required: ['x', 'z'],
    },
  },
  {
    name: 'rimuimcp_call',
    description: '高级通道：直接调用任意 rimUIMCP 原生方法（如 state.research / state.bills / state.notifications / runtime.advance）。注意 fixture.spawn 的 def/stuff 必须传真实 ThingDef defName（RawRice / Steel / MealSimple），不要传口语名或中文名；传错会返回 ok:false code=UNKNOWN_DEF + did_you_mean 建议列表（合法别名 Rice→RawRice、Wood→WoodLog 会自动修正）。',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string' },
        args: { type: 'object' },
      },
      required: ['method'],
    },
  },
  {
    name: 'get_letters',
    description: '只读列出屏幕上卡着的通知/信件（RimWorld LetterStack），返回 {ok:true,count,items:[{id,defName,label,text,letterType,canDismiss,ageTicks}]}。id 用于 close_letter / open_letter。letterType 常见 DeathLetter / StandardLetter；text 是信件正文（截断 300 字）；canDismiss=false 表示不能右键关，close_letter 仍会强制移出。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '最多返回几条，默认 100' },
      },
    },
  },
  {
    name: 'open_letter',
    description: '点开一封通知/信件（等价于点屏幕上的信件图标，会弹出正文对话框）。参数 id 来自 get_letters。返回 {ok:true,id,windows:[{id,type}]}。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'get_letters 返回的 id' } },
      required: ['id'],
    },
  },
  {
    name: 'close_letter',
    description: '关掉/移除一封卡在屏幕上的通知（服务端 Find.LetterStack.RemoveLetter，不点图标）。参数 id 来自 get_letters。默认强制移除（force=false 可拒绝不能右键关的信件）。返回 {ok:true,id,removed:true,remainingCount}。失败返回 {ok:false,error:{code,message}}，code=LETTER_NOT_FOUND/LETTER_STILL_PRESENT/LETTER_LOCKED。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'get_letters 返回的 id' },
        force: { type: 'boolean', description: '默认 true；false 时遇到不能右键关的信件会报 LETTER_LOCKED' },
        closeWindows: { type: 'boolean', description: '默认 false；true 时顺带关闭对话框类窗口' },
      },
      required: ['id'],
    },
  },
  {
    name: 'close_all_letters',
    description: '救急：一次清空屏幕上所有通知/信件（执行器被信件卡住界面时用）。逐条 RemoveLetter，并默认关闭信件对话框窗口。返回 {ok:true,allRemoved,removedCount,remainingCount,closedWindows,removed:[{id,label}],failures:[...]}；allRemoved=false 表示还有残留，看 remainingLetters。',
    inputSchema: {
      type: 'object',
      properties: {
        closeWindows: { type: 'boolean', description: '默认 true，关闭信件对话框窗口' },
      },
    },
  },
  {
    name: 'list_saves',
    description: '只读列出存档目录里的存档名（不带 .rws），按修改时间从新到旧。配合 load_game 用：先 list_saves 拿到名字，再 load_game {name}。返回 {ok:true,dir,count,saves:[{name,sizeBytes,mtime}]}。',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: '最多几条，默认 15' } } },
  },
  {
    name: 'save_game',
    description: '把当前殖民地存成存档（原生 runtime.save）。name 是存档名，不带路径、不带 .rws。重启游戏或做大改动前先存一次。返回 {ok:true,saved,result}。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '存档名，例如 AIRI-BeforeWalls' } },
      required: ['name'],
    },
  },
  {
    name: 'load_game',
    description: '直接载入存档（原生 runtime.load）。name 是存档名，不带路径、不带 .rws（例如 AIRI-Post-Notify）。游戏停在主菜单/Entry 时用它进殖民地，比点 UI 快且稳。会等载入完成再返回 {ok:true,loaded,programState,mapId,gameTick,colonists}。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '存档名，不带路径与扩展名' },
        waitSeconds: { type: 'number', description: '等载入完成的秒数，默认 45' },
      },
      required: ['name'],
    },
  },
  {
    name: 'colony_overview',
    description: '一站式只读经营体检（一次调用替代 get_colony_state + get_blueprints_zones + state.bills）：返回 counts（殖民者/区域/蓝图/工作单）、colonists（id/姓名/任务/饥饿/休息/心情）、zones（种植区与储存区的面积与作物）、blueprints（按建筑统计+最老一件）、issues[]（已判定问题：饥饿<30、极度疲劳<25、心情<35、全员 LayDown/空闲、有蓝图没人建造、没有种植区、没有储存区）与 next_actions[]（可直接照做的下一步，含要调用的工具名）。只读，不改游戏状态。用于开工前判断「小人为什么不动」。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'work_priority_preset',
    description: '一键按分工设工作优先级（服务端 workSettings，不点 Work 面板）：preset=build(建造/搬运/采矿/割除) / farm(种植/割除/搬运) / mine(采矿/搬运) / cook(烹饪/搬运) / clean(清洁/搬运) / haul(搬运优先)。默认对全部殖民者生效，可用 pawnIds 限定（用 get_colony_state 的 id，如 Human150）。**apply 默认 false=只预览计划不落盘**；确认后传 apply:true 才真正写。返回 {ok,mode,preset,plan:[{pawnId,workType,from,to}],failures[]}。注意：priority 1=最高，0=关闭；会把该组工作从关闭状态重新打开。',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', description: 'build | farm | mine | cook | clean | haul' },
        pawnIds: { type: 'array', items: { type: 'string' }, description: '可选，限定殖民者 id 列表' },
        apply: { type: 'boolean', description: '默认 false=只预览；true=真正写入' },
      },
      required: ['preset'],
    },
  },
]

function bridgeDownPayload(e) {
  return {
    ok: false,
    rimBridgeConnected: false,
    error: e instanceof BridgeError ? e.toJSON() : { code: 'BRIDGE_ERROR', message: String(e?.message || e) },
    hint: 'rimUIMCP 桥未连通：游戏可能没开 / 没载入存档 / mod 未加载。不要据此判断"殖民地是空的"。',
  }
}

// --- speed / paused support (ticket j-mwpakld1-b) ---------------------------
// The mod exposes NO read-only time-speed RPC: runtime.pause / runtime.speed are writers that
// always mutate TickManager.CurTimeSpeed. So instead of lying about a "read", we
//   * infer whether time is running from two gameTick samples (paused => delta 0), and
//   * remember what we last actually set (the write response carries actualSpeed).
// That is enough for the AI to stop misreading "next round someone sped the game up again" as
// "set_speed(0) did not work".
let lastSpeed = { requested: null, actual: null, at: 0, tickDelta: null }

async function readGameTick() {
  const st = await callRimUIMCP('session.status', {}).catch(() => null)
  const t = st?.data?.gameTick ?? st?.meta?.gameTick ?? st?.data?.observation?.gameTick ?? null
  return typeof t === 'number' ? t : null
}

// state.pawns 原始回包 >100KB，会撞 3500 截断；优先用 C# 的紧凑投影 state.pawns_compact。
async function pawnsPayload(payload = {}) {
  const compact = await callRimUIMCP('state.pawns_compact', payload).catch(() => null)
  if (compact?.data?.items) return compact
  return await callRimUIMCP('state.pawns', payload).catch(() => null)
}

function healthPct(p) {
  const v = p?.healthSummary ?? p?.health?.summary ?? p?.health ?? null
  if (v == null || typeof v === 'object') return null
  // state.pawns_compact 给的是 "100%" 这种字符串，直接 Number() 会得 NaN → health 恒为 null。
  const n = Number(String(v).replace('%', '').trim())
  if (!Number.isFinite(n)) return null
  return n <= 1 ? Math.round(n * 1000) / 10 : Math.round(n * 10) / 10
}

// 两种上游格式都要吃：
//   state.pawns_compact -> flat { food: 0.35, rest: 0.60, mood: 0.61, x, z }
//   state.pawns         -> nested { needs: { food: 0.35, ... }, position: {x,z} }
// 只认后者会让 get_colony_state/colony_overview 把全员报成 0% + pos=undefined（2026-11-21 实测）。
function needPct(p, key) {
  const raw = p?.needs?.[key] ?? p?.[key]
  if (raw == null || typeof raw === 'object') return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  return n <= 1 ? Math.round(n * 100) : Math.round(n)
}

function pawnPos(p) {
  if (p?.position && typeof p.position === 'object')
    return p.position
  if (typeof p?.x === 'number' && typeof p?.z === 'number')
    return { x: p.x, z: p.z }
  return null
}

// 让 AIRI 看得见倒地/濒死：downed/dead/healthSummary/bleeding 一并投影出去。
function projectColonist(p) {
  return {
    id: p.id,
    name: p.name,
    pos: pawnPos(p),
    job: p.job,
    drafted: p.drafted,
    food: needPct(p, 'food'),
    rest: needPct(p, 'rest'),
    mood: needPct(p, 'mood'),
    downed: !!p.downed,
    dead: !!p.dead,
    health: healthPct(p),
    bleeding: p.bleeding ?? p.bleedRate ?? null,
  }
}

async function colonyState() {
  let status
  try {
    status = await callRimUIMCP('session.status', {})
  }
  catch (e) {
    if (e instanceof BridgeError)
      return { isError: true, text: JSON.stringify(bridgeDownPayload(e), null, 2) }
    throw e
  }

  const pawns = await pawnsPayload({})
  const ui = await callRimUIMCP('ui.snapshot', {}).catch(() => null)
  const colonists = (pawns?.data?.items || [])
    .filter(p => p.colonist)
    .map(projectColonist)
  const buttons = (ui?.data?.nodes || [])
    .filter(n => n.visible && n.actionable && (n.name || n.label))
    .map(n => n.name || n.label)
    .filter((v, i, a) => a.indexOf(v) === i)
    .slice(0, 40)

  const programState = status?.data?.programState ?? null
  const mapId = status?.data?.mapId ?? status?.meta?.mapId ?? null
  const gameTick = status?.data?.gameTick ?? status?.meta?.gameTick ?? null
  const loaded = (mapId !== null && mapId !== undefined) || /playing/i.test(String(programState || ''))

  let tickDelta = null
  let pausedInferred = null
  if (loaded && typeof gameTick === 'number') {
    await new Promise(resolve => setTimeout(resolve, 350))
    const tick2 = await readGameTick()
    if (typeof tick2 === 'number') {
      tickDelta = tick2 - gameTick
      pausedInferred = tickDelta === 0
    }
  }

  const payload = {
    ok: true,
    rimBridgeConnected: true,
    loaded,
    endpoint: resolved ? `${resolved.url} (via ${resolved.source})` : undefined,
    programState,
    mapId,
    gameTick,
    paused: pausedInferred ?? status?.data?.paused,
    pausedInferred,
    tickDelta,
    speed: lastSpeed.actual,
    speedRequested: lastSpeed.requested,
    speedCacheAgeMs: lastSpeed.at ? Date.now() - lastSpeed.at : null,
    timeSpeed: lastSpeed.actual ?? status?.data?.timeSpeed,
    colonists: loaded ? colonists : [],
    visibleButtons: loaded ? buttons : [],
  }
  if (!loaded) {
    payload.note = `桥已连通，但当前没有载入地图（programState=${programState}）：游戏可能停在主菜单或读档中。不要把 colonists=[] 当成殖民地空虚。`
    if (colonists.length)
      payload.note += ` 上游仍返回 ${colonists.length} 个 pawn，因未载入地图已隐藏。`
  }
  return { isError: false, text: JSON.stringify(payload, null, 2) }
}

const WORK_PRESETS = {
  build: [['Construction', 1], ['Hauling', 2], ['Mining', 2], ['PlantCutting', 3]],
  farm: [['Growing', 1], ['PlantCutting', 1], ['Hauling', 2]],
  mine: [['Mining', 1], ['Hauling', 2]],
  cook: [['Cooking', 1], ['Hauling', 2]],
  clean: [['Cleaning', 1], ['Hauling', 2]],
  haul: [['Hauling', 1]],
}

function colonyIssues({ loaded, colonists, zones, blueprints, bills }) {
  const issues = []
  const actions = []
  if (!loaded) {
    issues.push({ code: 'NOT_LOADED', severity: 'error', text: '桥通了但没载入地图（主菜单/读档中），不要据此认为殖民地空了。' })
    actions.push('load_game {name} 进存档，或 get_colony_state 再看 programState')
    return { issues, actions }
  }
  for (const p of colonists) {
    if (p.food < 30)
      issues.push({ code: 'HUNGRY', severity: p.food < 15 ? 'error' : 'warn', text: `${p.name}(${p.id}) 饥饿 ${p.food}%`, pawn: p.id })
    if (p.rest < 25)
      issues.push({ code: 'EXHAUSTED', severity: 'warn', text: `${p.name}(${p.id}) 精力 ${p.rest}%`, pawn: p.id })
    if (p.mood < 35)
      issues.push({ code: 'LOW_MOOD', severity: p.mood < 20 ? 'error' : 'warn', text: `${p.name}(${p.id}) 心情 ${p.mood}%`, pawn: p.id })
  }
  // 注意：LayDown = 在床上睡觉，不是倒地；倒地只看 downed 标志与 Wait_Downed/LayDowned
  const downed = colonists.filter(p => p.downed || /Wait_Downed|LayDowned|Downed/i.test(String(p.job || '')))
  if (downed.length) {
    issues.push({
      code: 'DOWNED',
      severity: 'error',
      text: `${downed.map(p => `${p.name}(${p.id})`).join('、')} 倒地待救援（P0：先救人，不要当成空闲/没活干）`,
      pawns: downed.map(p => p.id),
      jobs: downed.map(p => `${p.name}:${p.job || '?'}`),
    })
    actions.push('倒地处理：select_pawn 选中倒地者 → 让有医疗/看护的人在 Nearby 区域 Rescue（或 open_panel 派救）；救起前不要给他派新活')
  }
  if (colonists.length && colonists.every(p => /LayDown|LayDowned|InBed/i.test(String(p.job || ''))))
    issues.push({ code: 'ALL_LAYING_DOWN', severity: 'warn', text: '全部殖民者都在 LayDown（睡觉/倒地）：先看是夜里还是受伤，别急着派活。' })
  const idle = colonists.filter(p => !downed.includes(p) && /^(Idle|Wait|Wander|Goto)/i.test(String(p.job || '')))
  if (idle.length)
    issues.push({ code: 'IDLE', severity: 'info', text: `${idle.map(p => p.name).join('、')} 空闲`, pawns: idle.map(p => p.id) })
  if (blueprints.total > 0) {
    const building = colonists.some(p => /Construct|Build/i.test(String(p.job || '')))
    issues.push({
      code: 'UNBUILT_BLUEPRINTS',
      severity: building ? 'info' : 'warn',
      text: `有 ${blueprints.total} 个蓝图没建（${Object.entries(blueprints.byDef).map(([k, v]) => `${k}×${v}`).join(', ')}）${building ? '，已有人在建' : '，但没人在建造'}`,
    })
    if (!building)
      actions.push('work_priority_preset {preset:"build"} 预览 → apply:true 让有建造技能的人先建；材料不够先 designate_area {designator:"chop"} 或挖矿')
  }
  const grow = zones.filter(z => /Growing/i.test(String(z.type)))
  if (!grow.length) {
    issues.push({ code: 'NO_GROW_ZONE', severity: 'warn', text: '没有任何种植区，粮食只能靠采集/贸易。' })
    actions.push('zone_create {kind:"growing", plantDefName:"Plant_Rice", ...} 在肥沃土/水边划一块；再 work_priority_preset {preset:"farm"}')
  }
  const stock = zones.filter(z => /Stockpile/i.test(String(z.type)))
  const stockCells = stock.reduce((a, z) => a + (Number(z.cells) || 0), 0)
  if (!stockCells) {
    issues.push({ code: 'NO_STOCKPILE', severity: 'warn', text: '没有储存区，物品会散落衰减。' })
    actions.push('zone_create {kind:"stockpile", ...} 在生活区旁边划一块；室内优先放食物')
  }
  if (!bills.count)
    issues.push({ code: 'NO_BILLS', severity: 'info', text: '工作台上没有任何生产工作单（做饭/切石都要先加 bill）。' })
  if (!colonists.length)
    issues.push({ code: 'NO_COLONISTS', severity: 'error', text: '地图上 0 个殖民者：确认载入的是殖民地存档，不是新开地图。' })
  return { issues, actions }
}

async function colonyOverview() {
  let status
  try {
    status = await callRimUIMCP('session.status', {})
  }
  catch (e) {
    if (e instanceof BridgeError)
      return { isError: true, text: JSON.stringify(bridgeDownPayload(e), null, 2) }
    throw e
  }
  const soft = p => p.catch(e => ({ success: false, error: { code: e?.code || 'RPC_ERROR', message: String(e?.message || e) } }))
  const [pawnsRaw, zonesRaw, bpsRaw, billsRaw] = await Promise.all([
    soft(pawnsPayload({})),
    soft(callRimUIMCP('state.zones', {})),
    soft(callRimUIMCP('state.blueprints', {})),
    soft(callRimUIMCP('state.bills', {})),
  ])
  const programState = status?.data?.programState ?? null
  const mapId = status?.data?.mapId ?? status?.meta?.mapId ?? null
  const loaded = (mapId !== null && mapId !== undefined) || /playing/i.test(String(programState || ''))
  const colonists = (pawnsRaw?.data?.items || [])
    .filter(p => p.colonist)
    .map(projectColonist)
  const zones = (zonesRaw?.data?.items || zonesRaw?.data?.zones || [])
    .map(z => ({ id: z.id ?? z.zoneId, type: z.type, label: z.label, cells: z.cells, plant: z.plantDefName ?? null, priority: z.storagePriority ?? null, bounds: z.bounds }))
  const bpItems = bpsRaw?.data?.items || []
  const byDef = {}
  for (const b of bpItems) {
    const k = b.buildDef || b.defName
    byDef[k] = (byDef[k] || 0) + 1
  }
  const oldest = bpItems.slice().sort((a, b) => (Number(b.workLeft) || 0) - (Number(a.workLeft) || 0))[0]
  const blueprints = {
    total: Number(bpsRaw?.data?.count ?? bpItems.length) || 0,
    byDef,
    oldest: oldest ? { id: oldest.id, def: oldest.buildDef || oldest.defName, x: oldest.x, z: oldest.z, workLeft: oldest.workLeft } : null,
  }
  const billItems = billsRaw?.data?.items || billsRaw?.data?.bills || []
  const bills = { count: Number(billsRaw?.data?.count ?? billItems.length) || 0 }
  const { issues, actions } = colonyIssues({ loaded, colonists, zones, blueprints, bills })
  const payload = {
    ok: true,
    loaded,
    programState,
    mapId,
    gameTick: status?.data?.gameTick ?? status?.meta?.gameTick ?? null,
    paused: status?.data?.paused,
    timeSpeed: status?.data?.timeSpeed,
    counts: { colonists: colonists.length, zones: zones.length, growZones: zones.filter(z => /Growing/i.test(String(z.type))).length, blueprints: blueprints.total, bills: bills.count },
    colonists,
    zones,
    blueprints,
    bills,
    issues,
    next_actions: actions,
  }
  if (!loaded)
    payload.note = `桥已连通但当前没有载入地图（programState=${programState}）：不要据此判断殖民地是空的。`
  return { isError: false, text: JSON.stringify(payload) }
}

async function workPriorityPreset(args = {}) {
  const preset = String(args.preset ?? '').toLowerCase()
  const pairs = WORK_PRESETS[preset]
  if (!pairs)
    return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'UNKNOWN_PRESET', message: `preset=${preset} 不在 ${Object.keys(WORK_PRESETS).join('/')} 里`, validPresets: Object.keys(WORK_PRESETS) } }) }
  const apply = !!args.apply
  let targets = Array.isArray(args.pawnIds) ? args.pawnIds.map(String).filter(Boolean) : []
  const plan = []
  const failures = []
  if (!targets.length) {
    const st = await colonyState()
    if (st.isError) return st
    const parsed = JSON.parse(st.text)
    if (!parsed.loaded || !parsed.colonists?.length)
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'NO_COLONISTS', message: '没载入地图或 0 个殖民者，无法设定工作优先级' }, programState: parsed.programState }) }
    targets = parsed.colonists.map(p => p.id)
  }
  for (const pawnId of targets) {
    for (const [workType, priority] of pairs) {
      const row = { pawnId, workType, to: priority }
      if (!apply) {
        plan.push(row)
        continue
      }
      try {
        const out = await callRimUIMCP('work.setPriority', { pawnId: String(pawnId), workType, priority: Number(priority) })
        const d = out?.data ?? out ?? {}
        plan.push({ ...row, from: d.before ?? null, after: d.after ?? null, ok: out?.success !== false })
      }
      catch (e) {
        failures.push({ pawnId, workType, code: e?.rpcError?.code || e?.code || 'RPC_ERROR', message: String(e?.message || e).slice(0, 200) })
      }
    }
  }
  return {
    isError: false,
    text: JSON.stringify({
      ok: failures.length === 0,
      mode: apply ? 'applied' : 'preview',
      preset,
      pawns: targets,
      plan,
      failures,
      hint: apply ? '已在游戏内生效；用 get_colony_state 看 job 是否变化。' : '这是预览，没有改游戏；确认后带 apply:true 再调一次。',
    }),
  }
}

const COMBAT_HINTS = {
  UNKNOWN_METHOD: 'rimUIMCP.dll 里还没有这个战斗方法：需要先编译并部署新 DLL（重启 RimWorld），再重启 18081 桥。',
  GAME_NOT_READY: '还没载入殖民地：先读档进游戏，再调战斗工具。',
  TARGET_GONE: '目标已经不在当前地图（死了/被搬走/消失）：先用 combat_status 或 get_pawns 重新拿 id。',
  NOT_COLONIST: 'pawnId 不是玩家控制的殖民者：战斗指令只对己方小人有效。',
  PAWN_DOWNED: '这个小人物已倒地，没法行动：先救人。',
  PAWN_DEAD: '这个小人已经死了：换一个活着的殖民者。',
  CANNOT_DRAFT: '这个小人不能征召（动物/囚犯等）：换己方战斗人员。',
  NO_HOSTILE: '附近没有敌人：放宽 radius 或先用 combat_status 看敌人在哪。',
  JOB_REJECTED: '游戏拒绝了这条指令（无路可走/目标不可达）：换个目标，或先 combat_flee_to。',
  CELL_NOT_WALKABLE: '目标格不可通行：换一个空地。',
  CELL_OUT_OF_BOUNDS: '坐标超出地图范围：检查 x/z。',
  INVALID_ARGUMENT: '参数不合法：检查必填项与取值范围。',
  RPC_ERROR: '调用 rimUIMCP 失败：确认游戏在跑、18081 桥已连上。',
}

/** 统一战斗工具失败信封：{ok:false, ...request, error:{code,message,hint}}，绝不返回裸字符串。 */
function combatFailure(e, request = {}, extraHint = '') {
  const rpc = e?.rpcError || {}
  const code = rpc.code || e?.code || 'RPC_ERROR'
  const message = String(rpc.message || e?.message || e).slice(0, 300)
  let hint = COMBAT_HINTS[code] || '看 error.code：GAME_NOT_READY / TARGET_GONE / NO_HOSTILE 最常见。'
  if (extraHint) hint = `${hint} ${extraHint}`
  return { isError: true, text: JSON.stringify({ ok: false, ...request, error: { code, message, hint } }) }
}

/** Returns { isError, text } — never a bare string. */
async function execTool(name, args = {}) {
  if (name === 'colony_overview')
    return colonyOverview()
  if (name === 'work_priority_preset')
    return workPriorityPreset(args)
  if (name === 'get_colony_state')
    return colonyState()
  if (name === 'set_speed') {
    const sp = Number(args.speed ?? 1)
    const names = ['Paused', 'Normal', 'Fast', 'Superfast', 'Ultrafast']
    if (!Number.isFinite(sp) || sp < 0 || sp > 4)
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'INVALID_SPEED', message: 'speed must be 0..4 (0=Paused,1=Normal,3=Superfast,4=Ultrafast)' } }) }
    const tick0 = await readGameTick()
    const raw = sp <= 0
      ? await callRimUIMCP('runtime.pause', { paused: true })
      : await callRimUIMCP('runtime.speed', { speed: sp })
    // Re-read ~1s later: paused must NOT advance, a running speed MUST advance. This is what
    // kills the "set_speed(0) looked ineffective" false alarm — the caller gets proof.
    await new Promise(resolve => setTimeout(resolve, 1000))
    const tick1 = await readGameTick()
    const tickDelta = (typeof tick0 === 'number' && typeof tick1 === 'number') ? tick1 - tick0 : null
    const actual = raw?.data?.actualSpeed ?? raw?.actualSpeed ?? null
    const verified = tickDelta === null ? false : (sp <= 0 ? tickDelta === 0 : tickDelta > 0)
    lastSpeed = { requested: names[sp] ?? String(sp), actual, at: Date.now(), tickDelta }
    return {
      isError: !verified,
      text: JSON.stringify({
        ok: verified,
        requested: sp,
        requestedSpeed: names[sp] ?? String(sp),
        actual,
        verified,
        tickDelta,
        gameTick: tick1,
        note: verified ? '已确认生效' : (tickDelta === null ? '读不到 gameTick，无法确认' : '1 秒后 tick 变化与请求不符：可能有别的东西又改了速度（例如自动暂停开关/其他 agent）'),
        raw,
      }),
    }
  }
  if (name === 'select_pawn') {
    await callRimUIMCP('ui.select', { pawnId: String(args.pawnId) })
    const rev = await callRimUIMCP('ui.reveal', { pawnId: String(args.pawnId) })
    return { isError: false, text: JSON.stringify({ ok: true, selected: args.pawnId, revealed: !!rev?.success }) }
  }
  if (name === 'open_panel')
    return { isError: false, text: JSON.stringify(await callRimUIMCP('ui.panel', { name: String(args.name) })) }
  if (name === 'click_button')
    return { isError: false, text: JSON.stringify(await callRimUIMCP('ui.input', { selector: { name: String(args.name) }, action: 'click' })) }
  if (name === 'map_drag')
    return { isError: false, text: JSON.stringify(await callRimUIMCP('map.drag', { x: Number(args.x), z: Number(args.z), endX: Number(args.endX), endZ: Number(args.endZ) })) }
  if (name === 'map_click')
    return { isError: false, text: JSON.stringify(await callRimUIMCP('map.click', { x: Number(args.x), z: Number(args.z), button: args.button || 'left' })) }
  if (name === 'build_blueprint') {
    const payload = { defName: String(args.defName ?? ''), x: Number(args.x), z: Number(args.z) }
    if (args.rot != null && String(args.rot) !== '') payload.rot = String(args.rot)
    if (args.stuff != null && String(args.stuff) !== '') payload.stuff = String(args.stuff)
    if (args.forbidden != null) payload.forbidden = !!args.forbidden
    try {
      const out = await callRimUIMCP('build.blueprint', payload)
      return { isError: false, text: JSON.stringify(out?.data ?? out) }
    }
    catch (e) {
      const code = e?.rpcError?.code || e?.code || 'RPC_ERROR'
      const occ = e?.rpcError?.details?.occupant || null
      // 同一个东西已经在目标格上了：当成「已经建好/已规划」，让执行器别再原地重试
      if (code === 'CANNOT_PLACE' && occ && String(occ.def) === payload.defName) {
        return {
          isError: false,
          text: JSON.stringify({
            ok: true,
            already_exists: true,
            defName: payload.defName,
            x: payload.x,
            z: payload.z,
            existing: occ,
            hint: `(${payload.x},${payload.z}) 已经有 ${payload.defName}（${occ.thingId}），不用再建；要扩建就换一格，或者直接用它。`,
          }),
        }
      }
      const basis = { ok: false, error: { code, message: String(e?.message || e).slice(0, 300) }, request: payload }
      if (occ) basis.occupant = occ
      if (code === 'CANNOT_PLACE' && occ) basis.hint = `目标格被 ${occ.def}（${occ.thingId}）占了，换相邻的空格；不确定哪格空就先 map_inspect 查一下。`
      return { isError: true, text: JSON.stringify(basis) }
    }
  }
  if (name === 'zone_create') {
    const payload = { kind: String(args.kind ?? ''), x1: Number(args.x1), z1: Number(args.z1), x2: Number(args.x2), z2: Number(args.z2) }
    if (args.plantDefName != null && String(args.plantDefName) !== '') payload.plantDefName = String(args.plantDefName)
    try {
      const out = await callRimUIMCP('zone.create', payload)
      return { isError: false, text: JSON.stringify(out?.data ?? out) }
    }
    catch (e) {
      const code = e?.rpcError?.code || e?.code || 'RPC_ERROR'
      const basis = {
        ok: false,
        error: { code, message: String(e?.message || e).slice(0, 300) },
        request: payload,
      }
      if (code === 'ZONE_EMPTY') {
        basis.hint = '这块矩形里的每一格都已经属于别的区域（种植区/储存区/动物区），或者不可用于该区域。先 get_blueprints_zones 看现有 zone 的 bounds，挑一块空白地再建。'
        basis.suggestion = 'get_blueprints_zones 然后换一块不与现有 zone 重叠的矩形'
      }
      return { isError: true, text: JSON.stringify(basis) }
    }
  }
  if (name === 'zone_delete') {
    const id = String(args.id ?? '').trim()
    if (!id) {
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'INVALID_ARGUMENT', message: 'id 必填，例如 Zone_14（先 get_blueprints_zones 拿 zoneId）' } }) }
    }
    try {
      const out = await callRimUIMCP('zone.delete', { id })
      return { isError: false, text: JSON.stringify(out?.data ?? out) }
    }
    catch (e) {
      const code = e?.rpcError?.code || e?.code || 'RPC_ERROR'
      const basis = {
        ok: false,
        id,
        error: { code, message: String(e?.message || e).slice(0, 300) },
      }
      if (code === 'ZONE_NOT_FOUND') {
        basis.hint = '这个 id 在当前地图上不存在：先 get_blueprints_zones 看 zones[].zoneId，区域 id 是按地图编号的，切换地图后同 id 不通用。'
      }
      else if (code === 'UNKNOWN_METHOD') {
        basis.hint = 'rimUIMCP.dll 里还没有 zone.delete：需载入新编译的 DLL（重启 RimWorld），再重启 18081 桥。'
      }
      return { isError: true, text: JSON.stringify(basis) }
    }
  }
  if (name === 'designate_area') {
    const designator = String(args.designator ?? '')
    const ax = Math.min(Number(args.x1), Number(args.x2))
    const bx = Math.max(Number(args.x1), Number(args.x2))
    const az = Math.min(Number(args.z1), Number(args.z2))
    const bz = Math.max(Number(args.z1), Number(args.z2))
    const MAX_CELLS = 20000
    const width = bx - ax + 1
    const height = bz - az + 1
    if (width < 1 || height < 1) return { isError: true, text: JSON.stringify({ ok: false, error: 'EMPTY_RECT', x1: ax, z1: az, x2: bx, z2: bz }) }
    if (width * height <= MAX_CELLS) {
      const out = await callRimUIMCP('designate.area', { designator, x1: ax, z1: az, x2: bx, z2: bz })
      return { isError: false, text: JSON.stringify(out?.data ?? out) }
    }
    // 超过引擎 20000 格上限：按行带自动切片，逐片下命令后合并统计
    const rowsPerChunk = Math.max(1, Math.floor(MAX_CELLS / width))
    const parts = []
    const failures = []
    let added = 0
    let existing = 0
    let visited = 0
    for (let z = az; z <= bz; z += rowsPerChunk) {
      const ze = Math.min(bz, z + rowsPerChunk - 1)
      try {
        const out = await callRimUIMCP('designate.area', { designator, x1: ax, z1: z, x2: bx, z2: ze })
        const d = out?.data ?? out ?? {}
        added += Number(d.added) || 0
        existing += Number(d.existing) || 0
        visited += Number(d.visited) || 0
        parts.push({ x1: ax, z1: z, x2: bx, z2: ze })
      }
      catch (e) {
        failures.push({ x1: ax, z1: z, x2: bx, z2: ze, code: e?.code || 'RPC_ERROR', message: String(e?.message || e).slice(0, 160) })
      }
    }
    return {
      isError: false,
      text: JSON.stringify({
        success: failures.length === 0,
        designator,
        auto_split: true,
        max_cells: MAX_CELLS,
        chunks: parts.length,
        added,
        existing,
        visited,
        chunks_done: parts,
        failures: failures.slice(0, 5),
      }),
    }
  }
  if (name === 'bill_add') {
    const payload = { buildingId: String(args.buildingId ?? ''), recipeDefName: String(args.recipeDefName ?? '') }
    if (args.count != null) payload.count = Number(args.count)
    const out = await callRimUIMCP('bill.add', payload)
    return { isError: false, text: JSON.stringify(out?.data ?? out) }
  }
  if (name === 'work_set_priority') {
    const out = await callRimUIMCP('work.setPriority', { pawnId: String(args.pawnId ?? ''), workType: String(args.workType ?? ''), priority: Number(args.priority) })
    return { isError: false, text: JSON.stringify(out?.data ?? out) }
  }
  if (name === 'combat_status') {
    try {
      const out = await callRimUIMCP('combat.status')
      const d = out?.data ?? out ?? {}
      const noHostiles = Array.isArray(d.hostiles) && d.hostiles.length === 0
      return {
        isError: false,
        text: JSON.stringify({ ok: true, ...d, hint: noHostiles ? '地图上没有敌对目标：不用打，继续干活。' : '先看 distanceToColonist 与 hp：最近的敌人小于 ~15 格就该 draft / flee_to 了。' }),
      }
    }
    catch (e) {
      return combatFailure(e)
    }
  }
  if (name === 'combat_draft') {
    const request = { pawnId: String(args.pawnId ?? ''), draft: args.draft == null ? true : !!args.draft }
    try {
      const out = await callRimUIMCP('combat.draft', request)
      const d = out?.data ?? out ?? {}
      return { isError: false, text: JSON.stringify({ ...d, hint: d?.drafted ? '已征召：可以接着 combat_attack / combat_attack_nearest_hostile / combat_flee_to。' : '已解除征召：小人会回到自动工作。' }) }
    }
    catch (e) {
      return combatFailure(e, request)
    }
  }
  if (name === 'combat_attack') {
    const request = { pawnId: String(args.pawnId ?? ''), targetThingId: String(args.targetThingId ?? '') }
    try {
      const out = await callRimUIMCP('combat.attack', request)
      const d = out?.data ?? out ?? {}
      return { isError: false, text: JSON.stringify({ ...d, hint: d?.accepted === false ? '游戏没接受这条攻击指令：目标可能不可达，先 combat_flee_to 换个位置再试。' : '攻击指令已下达：等 1-2 秒用 combat_status 看敌人 hp 有没有掉。' }) }
    }
    catch (e) {
      return combatFailure(e, request)
    }
  }
  if (name === 'combat_attack_nearest_hostile') {
    const request = { pawnId: String(args.pawnId ?? '') }
    if (args.radius != null) request.radius = Number(args.radius)
    try {
      const out = await callRimUIMCP('combat.attackNearestHostile', request)
      const d = out?.data ?? out ?? {}
      return { isError: false, text: JSON.stringify({ ...d, hint: d?.code === 'NO_HOSTILE' ? '附近没有敌人：放宽 radius，或先用 combat_status 看敌人在哪。' : d?.accepted === false ? '游戏没接受这条攻击指令：先 combat_flee_to 换个位置再试。' : d?.hint || '已对最近敌人下达攻击指令。' }) }
    }
    catch (e) {
      return combatFailure(e, request)
    }
  }
  if (name === 'combat_flee_to') {
    const request = { pawnId: String(args.pawnId ?? ''), x: Number(args.x), z: Number(args.z) }
    if (!Number.isFinite(request.x) || !Number.isFinite(request.z))
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'INVALID_ARGUMENT', message: 'x/z 必须是数字', hint: COMBAT_HINTS.INVALID_ARGUMENT } }) }
    try {
      const out = await callRimUIMCP('combat.fleeTo', request)
      const d = out?.data ?? out ?? {}
      return { isError: false, text: JSON.stringify({ ...d, hint: d?.accepted === false ? '游戏没接受这条移动指令：目标格可能被挡，换一个安全点。' : '已征召并撤退到目标格：用 combat_status 确认位置。' }) }
    }
    catch (e) {
      return combatFailure(e, request)
    }
  }
  if (name === 'zones_forbid') {
    const request = { x1: Number(args.x1), z1: Number(args.z1), x2: Number(args.x2), z2: Number(args.z2), forbidden: args.forbidden == null ? true : !!args.forbidden }
    if (![request.x1, request.z1, request.x2, request.z2].every(Number.isFinite))
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'INVALID_ARGUMENT', message: 'x1/z1/x2/z2 必须是数字', hint: COMBAT_HINTS.INVALID_ARGUMENT } }) }
    try {
      const out = await callRimUIMCP('zones.forbid', request)
      const d = out?.data ?? out ?? {}
      return { isError: false, text: JSON.stringify({ ...d, hint: d?.count > 0 ? `已切换 ${d.count} 个物品/建筑的 Forbid 状态。` : '该矩形内没有可切换 Forbid 的物品/建筑（或已是目标状态）。' }) }
    }
    catch (e) {
      return combatFailure(e, request)
    }
  }
  if (name === 'get_blueprints_zones') {
    const filter = args.defName != null && String(args.defName) !== '' ? { defName: String(args.defName) } : {}
    const [bp, zn] = await Promise.all([
      callRimUIMCP('state.blueprints', filter).catch(e => ({ success: false, error: { code: e?.code || 'RPC_ERROR', message: String(e?.message || e) } })),
      callRimUIMCP('state.zones', {}).catch(e => ({ success: false, error: { code: e?.code || 'RPC_ERROR', message: String(e?.message || e) } })),
    ])
    return { isError: false, text: JSON.stringify({ blueprints: bp?.data ?? bp, zones: zn?.data ?? zn }) }
  }
  if (name === 'get_pawns') {
    const payload = {}
    if (args.includeDead != null) payload.includeDead = !!args.includeDead
    if (args.includeDowned != null) payload.includeDowned = !!args.includeDowned
    // mod 侧 state.pawns_compact 支持 limit/offset 分页；默认 20 条，避免整包超过 8KB 的 MCP 文本上限被客户端截成非法 JSON。
    const limit = Math.max(1, Math.min(500, Number.isFinite(Number(args.limit)) ? Number(args.limit) : 20))
    const offset = Math.max(0, Number.isFinite(Number(args.offset ?? args.cursor)) ? Number(args.offset ?? args.cursor) : 0)
    payload.limit = limit
    payload.offset = offset
    try {
      const out = await callRimUIMCP('state.pawns_compact', payload)
      const d = out?.data ?? out ?? {}
      const raw = Array.isArray(d?.items) ? d.items : []
      const isPlayer = p => /^Player/i.test(String(p?.factionDef || ''))
      const items = raw.map(p => ({ ...p, playerFaction: isPlayer(p) }))
      const alive = items.filter(p => p.dead !== true)
      const offmap = alive.filter(p => p.playerFaction && p.spawned !== true)
      const totalFromMod = Number(d?.total)
      const total = Number.isFinite(totalFromMod) ? totalFromMod : null
      const truncated = typeof d?.truncated === 'boolean'
        ? d.truncated
        : (total != null ? offset + items.length < total : items.length >= limit)
      const nextCursor = d?.nextCursor != null
        ? d.nextCursor
        : (truncated ? offset + items.length : null)
      return {
        isError: false,
        text: JSON.stringify({
          ok: true,
          items,
          limit,
          offset,
          total,
          totalKnown: total != null,
          truncated,
          nextCursor,
          counts: {
            returned: items.length,
            total,
            playerFaction: items.filter(p => p.playerFaction).length,
            playerAlive: alive.filter(p => p.playerFaction).length,
            offmapPlayer: offmap.length,
            onMapPlayer: alive.filter(p => p.playerFaction && p.spawned === true).length,
            dead: items.filter(p => p.dead === true).length,
          },
          offmapColonists: offmap.map(p => ({
            id: p.id, name: p.name, kindDef: p.kindDef, factionDef: p.factionDef,
            food: p.food, rest: p.rest, mood: p.mood, healthSummary: p.healthSummary,
          })),
          note: 'items 已分页（默认 20/页，最大 500）；total 是全部 pawn 数、不是返回条数；truncated=true 表示还有下一页，用 offset 或 nextCursor 继续。playerFaction=true 表示玩家派系（可能 off-map），offmapColonists 列出地图外的存活殖民者。',
        }),
      }
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      const code = rpc.code || e?.code || 'RPC_ERROR'
      return {
        isError: true,
        text: JSON.stringify({
          ok: false,
          error: {
            code,
            message: String(rpc.message || e?.message || e),
            hint: code === 'UNKNOWN_METHOD'
              ? 'rimUIMCP.dll 里还没有 state.pawns_compact：需要先载入新编译的 DLL（重启 RimWorld），再重启 18081 桥。'
              : undefined,
          },
        }),
      }
    }
  }
  if (name === 'get_designations') {
    const payload = {}
    if (args.defName != null && String(args.defName) !== '') payload.defName = String(args.defName)
    for (const key of ['x1', 'z1', 'x2', 'z2']) if (args[key] != null) payload[key] = Number(args[key])
    try {
      const out = await callRimUIMCP('state.designations', payload)
      const d = out?.data ?? out
      return { isError: false, text: JSON.stringify({ ok: true, ...d }) }
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      const code = rpc.code || e?.code || 'RPC_ERROR'
      return {
        isError: true,
        text: JSON.stringify({
          ok: false,
          error: {
            code,
            message: String(rpc.message || e?.message || e).slice(0, 300),
            hint: code === 'UNKNOWN_METHOD' ? 'mod 侧还没加载 state.designations：需要重编 rimUIMCP.dll 并重载 mod（游戏退出窗口）' : undefined,
          },
          request: payload,
        }),
      }
    }
  }
  if (name === 'map_inspect') {
    const out = await callRimUIMCP('state.cell', { x: Number(args.x), z: Number(args.z) })
    return { isError: false, text: JSON.stringify(out?.data ?? out) }
  }
  if (name === 'get_letters') {
    const payload = {}
    if (args.limit != null) payload.limit = Number(args.limit)
    const out = await callRimUIMCP('ui.letters', payload)
    const d = out?.data ?? out
    return { isError: false, text: JSON.stringify({ ok: true, ...d }) }
  }
  if (name === 'open_letter') {
    try {
      const out = await callRimUIMCP('ui.letterOpen', { id: String(args.id ?? '') })
      const d = out?.data ?? out
      return { isError: false, text: JSON.stringify({ ok: true, ...d }) }
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: rpc.code || e?.code || 'RPC_ERROR', message: String(rpc.message || e?.message || e).slice(0, 300) }, attempts: e?.attempts }) }
    }
  }
  if (name === 'close_letter') {
    const payload = { id: String(args.id ?? '') }
    if (args.force != null) payload.force = !!args.force
    if (args.closeWindows != null) payload.closeWindows = !!args.closeWindows
    try {
      const out = await callRimUIMCP('ui.letterClose', payload)
      const d = out?.data ?? out
      return { isError: false, text: JSON.stringify({ ok: true, ...d }) }
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: rpc.code || e?.code || 'RPC_ERROR', message: String(rpc.message || e?.message || e).slice(0, 300) }, request: payload }) }
    }
  }
  if (name === 'close_all_letters') {
    const payload = {}
    if (args.closeWindows != null) payload.closeWindows = !!args.closeWindows
    try {
      const out = await callRimUIMCP('ui.letterCloseAll', payload, 30_000)
      const d = out?.data ?? out
      return { isError: !d?.allRemoved, text: JSON.stringify({ ok: d?.allRemoved !== false, ...d }) }
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: rpc.code || e?.code || 'RPC_ERROR', message: String(rpc.message || e?.message || e).slice(0, 300) } }) }
    }
  }
  if (name === 'list_saves') {
    const limit = Number(args.limit ?? 15)
    const dir = SAVES_DIR
    try {
      const files = readdirSync(dir).filter(f => f.toLowerCase().endsWith('.rws'))
      const saves = files.map((f) => {
        const st = statSync(path.join(dir, f))
        return { name: f.replace(/\.rws$/i, ''), sizeBytes: st.size, mtime: st.mtime.toISOString() }
      }).sort((a, b) => String(b.mtime).localeCompare(String(a.mtime))).slice(0, Number.isFinite(limit) ? limit : 15)
      return { isError: false, text: JSON.stringify({ ok: true, dir, count: saves.length, saves }, null, 2) }
    }
    catch (e) {
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'SAVES_UNREADABLE', message: String(e?.message || e) }, dir }) }
    }
  }
  if (name === 'save_game') {
    const nm = String(args.name ?? '').trim().replace(/\.rws$/i, '')
    if (!nm)
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'BAD_ARGUMENT', message: '需要 name（存档名，不带路径与扩展名）' } }) }
    try {
      const out = await callRimUIMCP('runtime.save', { name: nm }, 60_000)
      return { isError: false, text: JSON.stringify({ ok: true, saved: nm, result: out?.data ?? out }) }
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      return { isError: true, text: JSON.stringify({ ok: false, saved: null, error: { code: rpc.code || e?.code || 'RPC_ERROR', message: String(rpc.message || e?.message || e).slice(0, 300) } }) }
    }
  }
  if (name === 'load_game') {
    const nm = String(args.name ?? '').trim().replace(/\.rws$/i, '')
    if (!nm)
      return { isError: true, text: JSON.stringify({ ok: false, error: { code: 'BAD_ARGUMENT', message: '需要 name（存档名，不带路径与扩展名）' } }) }
    const waitMs = Math.max(5, Math.min(180, Number(args.waitSeconds ?? 45))) * 1000
    try {
      await callRimUIMCP('runtime.load', { name: nm }, 120_000)
    }
    catch (e) {
      const rpc = e?.rpcError || {}
      return { isError: true, text: JSON.stringify({ ok: false, loaded: false, name: nm, error: { code: rpc.code || e?.code || 'RPC_ERROR', message: String(rpc.message || e?.message || e).slice(0, 300) }, hint: '载入调用失败：先 list_saves 确认存档名；游戏若停在主菜单也可点「载入」按钮。' }) }
    }
    const started = Date.now()
    let last = null
    while (Date.now() - started < waitMs) {
      try {
        const st = await callRimUIMCP('session.status', {}, 10_000)
        last = st?.data ?? st
        if (last?.loaded && last?.programState === 'Playing')
          return { isError: false, text: JSON.stringify({ ok: true, loaded: true, name: nm, programState: last.programState, mapId: last.mapId, gameTick: last.gameTick, waitedMs: Date.now() - started }, null, 2) }
      }
      catch {}
      await new Promise(r => setTimeout(r, 1500))
    }
    return { isError: false, text: JSON.stringify({ ok: true, loaded: !!last?.loaded, name: nm, programState: last?.programState ?? null, mapId: last?.mapId ?? null, waitedMs: Date.now() - started, hint: last?.loaded ? null : '还没载入完，稍后再 get_colony_state 看一下。' }, null, 2) }
  }
  if (name === 'rimuimcp_call') {
    const method = String(args.method || 'session.status')
    const out = await callRimUIMCP(method, args.args || {})
    const pretty = JSON.stringify(out, null, 2)
    const LIMIT = 8000
    if (pretty.length <= LIMIT) return { isError: false, text: pretty }
    // 超长时禁止把 JSON 硬切成非法 JSON：返回合法 JSON 信封，preview 是字符串片段。
    const hint = method === 'state.pawns'
      ? 'state.pawns 原始回包通常 >100KB。要看小人请改用 get_pawns（紧凑投影，含 downed/dead/healthSummary）或 colony_overview。'
      : '回包超长已截断，但仍是合法 JSON。改用更窄的查询（colony_overview / get_pawns / 带过滤 args 的单项方法）再读。'
    return {
      isError: false,
      text: JSON.stringify({
        ok: true,
        truncated: true,
        method,
        totalChars: pretty.length,
        limit: LIMIT,
        preview: pretty.slice(0, 1200),
        hint,
      }),
    }
  }
  throw new BridgeError('UNKNOWN_TOOL', `Unknown tool: ${name}`)
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (req.url === '/health') {
    let body
    try {
      await resolveRuntime({ force: true })
      body = { ok: true, service: 'airi-rimworld-mcp-bridge', rimBridgeConnected: true, endpoint: resolved.url, source: resolved.source }
    }
    catch (e) {
      body = {
        ok: true,
        service: 'airi-rimworld-mcp-bridge',
        rimBridgeConnected: false,
        reason: e instanceof BridgeError ? e.toJSON() : { code: 'BRIDGE_ERROR', message: String(e?.message || e) },
        runtimeJson: RUNTIME_JSON,
        playerLog: PLAYER_LOG,
      }
    }
    res.end(JSON.stringify(body))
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
          serverInfo: { name: 'airi-rimworld-mcp-bridge', version: '0.3.0' },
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
        const out = await execTool(params?.name, params?.arguments || {})
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { isError: out.isError, content: [{ type: 'text', text: out.text }] } }))
      }
      catch (e) {
        const text = e instanceof BridgeError
          ? JSON.stringify({ ok: false, error: e.toJSON() }, null, 2)
          : String(e?.message || e)
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text }] } }))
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
  console.log(`[rimworld-mcp-bridge] listening on http://127.0.0.1:${MCP_PORT}/mcp -> rimUIMCP runtime (runtime.json=${RUNTIME_JSON}, Player.log=${PLAYER_LOG || 'n/a'})`)
})
