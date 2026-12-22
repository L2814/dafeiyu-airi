// build-blueprint.mjs — 「按蓝图施工」最小原型（只做结构层：主路 / 建筑格位 / 可放置物）
//
// 设计原则
//   1. 只做加法：本原型只会调用 pave_rect 铺路（以及 travel_to / move_to 走路）。绝不 clear / till / harvest / 拆建筑。
//   2. 默认 dry-run：不带 --apply 时只读游戏状态、打印计划与材料，不产生任何改动。
//   3. 逐格复核：执行前用 get_state 的现场地图 + farm_master_plan 的障碍/建筑/田地信息重查每一格，
//      作物、耕地、建筑、已有物件、视野外格子一律跳过并记录。
//   4. 小步可验：--limit N 限制本次最多改多少格；执行后自动用 get_state 字符地图和
//      farm_master_plan 的「铺路 N 格」做前后对比验证。
//
// 用法
//   node build-blueprint.mjs                                   # dry-run：打印计划 + 材料需求
//   node build-blueprint.mjs --apply --limit 5                 # 真执行：最多铺 5 格
//   node build-blueprint.mjs --json                            # 机器可读输出
//   node build-blueprint.mjs --blueprint <path> --mcp-url <url>
//
// 蓝图坐标：农场地图左上角 (0,0)，x 向右、y 向下（与 get_state / farm_master_plan 一致）。
// 依赖：活工作树 mod 桥 http://127.0.0.1:18080/mcp（114 个工具），或 env STARDEW_MCP_URL。

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export const DEFAULT_BLUEPRINT_PATH = 'C:\\tmp\\airi-game-plans\\farm-blueprint.json'
export const DEFAULT_MCP_URL = process.env.STARDEW_MCP_URL || 'http://127.0.0.1:18080/mcp'
export const DEFAULT_PATH_ITEM = 'Wood Path' // mod 内部用英文 Name 匹配背包里的「木头小径」

// get_state 文字地图图例（mod 内 Observer/MapText 的约定）
export const MAP_LEGEND = {
  '.': '可走空地',
  '#': '不可走',
  '~': '水/墙',
  D: '门/出口',
  B: '建筑',
  $: '出货箱',
  X: '物品/机器/箱子',
  '&': '可收机器',
  R: '大树桩/大石头',
  T: '树',
  t: '小树苗',
  S: '树桩',
  F: '果树',
  b: '灌木',
  '"': '草',
  _: '地板/已铺小路',
  '=': '空耕地(干)',
  ':': '空耕地(已浇水)',
  v: '作物(需浇水)',
  c: '作物(已浇水)',
  '!': '可收获作物',
  d: '枯死作物',
  f: '家具',
  o: '石头',
  w: '草',
  '/': '树枝',
  '?': '远古斑点',
  L: '矿洞入口',
  H: '矿洞',
}

// ───────────────────────────── CLI 参数 ─────────────────────────────

export function parseArgs(argv) {
  const out = {
    apply: false,
    json: false,
    placeables: false,
    limit: 5, // 保护性默认：即使显式 --apply，不带 --limit 也最多改 5 格
    blueprint: DEFAULT_BLUEPRINT_PATH,
    pathItem: DEFAULT_PATH_ITEM,
    mcpUrl: DEFAULT_MCP_URL,
    // 铺路调用模式：
    //   pixel = 逐格调 pave_rect 并传像素坐标（64*x+32）——绕过当前 dll 里
    //           PaveRect 把格坐标直接喂给 Utility.tryToPlaceItem 的单位 bug，
    //           返回消息里的「铺了 N 格」不可信，以 get_state 读回为准（默认）。
    //   normal = 原样按格坐标传矩形（当前 dll 实测铺不进去，仅保留作对照/未来修复后使用）。
    paveMode: 'pixel',
    verify: null,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (a === '--json') out.json = true
    else if (a === '--placeables') out.placeables = true
    else if (a === '--help' || a === '-h') out.help = true
    else if (a === '--limit' || a.startsWith('--limit=')) {
      const v = a.includes('=') ? a.split('=')[1] : argv[++i]
      const n = Number.parseInt(v, 10)
      out.limit = Number.isFinite(n) && n >= 0 ? n : 5
    } else if (a === '--blueprint' || a.startsWith('--blueprint=')) {
      out.blueprint = a.includes('=') ? a.slice('--blueprint='.length) : argv[++i]
    } else if (a === '--path-item' || a.startsWith('--path-item=')) {
      out.pathItem = a.includes('=') ? a.slice('--path-item='.length) : argv[++i]
    } else if (a === '--mcp-url' || a.startsWith('--mcp-url=')) {
      out.mcpUrl = a.includes('=') ? a.slice('--mcp-url='.length) : argv[++i]
    } else if (a === '--pave-mode' || a.startsWith('--pave-mode=')) {
      const v = a.includes('=') ? a.slice('--pave-mode='.length) : argv[++i]
      out.paveMode = v === 'normal' ? 'normal' : 'pixel'
    } else if (a === '--verify' || a.startsWith('--verify=')) {
      out.verify = a.includes('=') ? a.slice('--verify='.length) : argv[++i]
    }
  }
  return out
}

// ───────────────────────────── MCP 客户端 ─────────────────────────────

/** 极简 MCP streamable-HTTP 客户端：initialize → tools/call。只用于本原型。 */
export class McpClient {
  constructor(url = DEFAULT_MCP_URL) {
    this.url = url
    this.sessionId = null
    this.nextId = 0
    this.headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
  }

  static parseBody(text) {
    let obj = null
    for (const line of String(text).split(/\r?\n/)) {
      if (!line.startsWith('data: ')) continue
      try {
        obj = JSON.parse(line.slice(6))
      } catch {
        /* 多行 data 片段，忽略 */
      }
    }
    if (!obj) {
      try {
        obj = JSON.parse(text)
      } catch {
        /* 非 JSON 响应 */
      }
    }
    return obj
  }

  async request(payload, timeoutMs) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) {
      this.sessionId = sid
      this.headers['mcp-session-id'] = sid
    }
    return { status: res.status, json: McpClient.parseBody(await res.text()) }
  }

  async init() {
    const { status, json } = await this.request(
      {
        jsonrpc: '2.0',
        id: ++this.nextId,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'build-blueprint', version: '0.1.0' },
        },
      },
      15000,
    )
    if (status >= 400 || json?.error) {
      throw new Error(`initialize 失败 status=${status} ${JSON.stringify(json?.error ?? json)}`)
    }
    await this.request({ jsonrpc: '2.0', method: 'notifications/initialized' }, 5000).catch(() => {})
    return true
  }

  /** 调工具，返回 {ok, text, error}。ok=false 表示 isError 或 RPC 错误。 */
  async call(tool, args = {}, timeoutMs = 180000) {
    const { json } = await this.request(
      {
        jsonrpc: '2.0',
        id: ++this.nextId,
        method: 'tools/call',
        params: { name: tool, arguments: args },
      },
      timeoutMs,
    )
    if (json?.error) return { ok: false, text: `RPC 错误: ${JSON.stringify(json.error)}`, error: json.error }
    const result = json?.result ?? {}
    const text = (result.content ?? [])
      .filter((c) => c?.type === 'text')
      .map((c) => c.text)
      .join('\n')
    return { ok: !result.isError, text, isError: !!result.isError }
  }
}

// ───────────────────────────── 蓝图加载 ─────────────────────────────

/**
 * 读取并做最小校验。缺文件/坏 JSON 不抛异常，返回 {ok:false,error} 让 CLI 友好打印。
 */
export function loadBlueprint(filePath = DEFAULT_BLUEPRINT_PATH) {
  try {
    if (!filePath) return { ok: false, error: '没有指定蓝图路径' }
    if (!fs.existsSync(filePath)) {
      return { ok: false, error: `蓝图文件不存在：${filePath}（先放好 farm-blueprint.json 再重试）` }
    }
    const raw = fs.readFileSync(filePath, 'utf8')
    let bp
    try {
      bp = JSON.parse(raw)
    } catch (e) {
      return { ok: false, error: `蓝图不是合法 JSON：${e.message}` }
    }
    const problems = []
    if (!bp.origin || typeof bp.origin !== 'object') problems.push('缺少 origin')
    if (!Array.isArray(bp.paths)) problems.push('缺少 paths 数组')
    if (!Array.isArray(bp.buildings)) problems.push('缺少 buildings 数组')
    if (problems.length) return { ok: false, error: `蓝图字段不完整：${problems.join('；')}` }
    for (const seg of bp.paths) {
      if (!seg.tiles || ['x1', 'y1', 'x2', 'y2'].some((k) => !Number.isInteger(seg.tiles[k]))) {
        return { ok: false, error: `路径 ${seg.id ?? '?'} 的 tiles 不是 {x1,y1,x2,y2} 整数` }
      }
    }
    if (!Array.isArray(bp.placeables)) bp.placeables = []
    if (!Array.isArray(bp.unsupported)) bp.unsupported = []
    return { ok: true, blueprint: bp, path: filePath }
  } catch (e) {
    return { ok: false, error: `读蓝图失败：${e.message}` }
  }
}

// ───────────────────────────── 文本解析 ─────────────────────────────

/** 解析 get_state 文本：位置、玩家坐标、文字地图、背包。 */
export function parseState(text) {
  const out = { location: null, player: null, dayText: null, map: new Map(), mapMeta: null, backpack: {}, freeSlots: null }

  const loc = /地点：([^\n（(]+)/.exec(text)
  if (loc) out.location = loc[1].trim()
  const pos = /你站在 \((\d+),\s*(\d+)\)/.exec(text)
  if (pos) out.player = { x: Number(pos[1]), y: Number(pos[2]) }
  const day = /时间：([^\n]+)/.exec(text)
  if (day) out.dayText = day[1].trim()

  // 文字地图
  const mm = /## 文字地图[^\n]*左上角坐标=\((\d+),(\d+)\)[^\n]*\n+([\s\S]*?)(?=\n## |$)/.exec(text)
  if (mm) {
    const ox = Number(mm[1])
    const oy = Number(mm[2])
    out.mapMeta = { ox, oy }
    for (const line of mm[3].split(/\r?\n/)) {
      const row = /^\s*(\d+)\s+(\S.*)$/.exec(line)
      if (!row) continue
      const y = Number(row[1])
      const chars = row[2].replace(/\s+$/, '')
      for (let i = 0; i < chars.length; i++) out.map.set(`${ox + i},${y}`, chars[i])
    }
  }

  // 背包（形如 "10: 木头小径 x83" / "2: 铜锄头（等级1）"）
  const inv = text.split('## 背包')[1]?.split('\n## ')[0] ?? ''
  for (const line of inv.split(/\r?\n/)) {
    const m = /^\s*(\d+):\s*(.+)$/.exec(line)
    if (!m) continue
    let name = m[2].trim()
    let count = 1
    const c = /^(.+?)\s+x(\d+)(?:\s+.*)?$/.exec(name)
    if (c) {
      name = c[1].trim()
      count = Number(c[2])
    }
    name = name.replace(/\s+(金星|银星|铱星)\b.*$/, '').trim()
    out.backpack[name] = count
  }
  const free = /背包空位：(\d+) 个/.exec(text)
  if (free) out.freeSlots = Number(free[1])
  return out
}

/** 解析 farm_master_plan 文本：农场尺寸、田地外接框、计数、建筑矩形、已占用坐标。 */
export function parseFarmMasterPlan(text) {
  const out = {
    ok: false,
    farmSize: null,
    fieldBox: null,
    counts: {},
    buildings: [],
    blocked: new Map(), // "x,y" -> 类别名（只含 farm_master_plan 列出的、非截断类别）
  }
  if (!text || !text.includes('农场')) return out
  const size = /农场\s*(\d+)x(\d+)\s*格/.exec(text)
  if (size) {
    out.ok = true
    out.farmSize = { w: Number(size[1]), h: Number(size[2]) }
  }
  const field = /田\s*(\d+)\s*格（外接框\s*(\d+),(\d+)\.\.(\d+),(\d+)）/.exec(text)
  if (field) {
    out.counts.field = Number(field[1])
    out.fieldBox = { x1: Number(field[2]), y1: Number(field[3]), x2: Number(field[4]), y2: Number(field[5]) }
  }
  const stat = /洒水器\s*(\d+)\s*个；稻草人\s*(\d+)\s*个；机器\s*(\d+)\s*台；箱子\s*(\d+)\s*个；铺路\s*(\d+)\s*格；栅栏\s*(\d+)\s*个；建筑\s*(\d+)\s*栋/.exec(text)
  if (stat) {
    out.counts.sprinkler = Number(stat[1])
    out.counts.scarecrow = Number(stat[2])
    out.counts.machine = Number(stat[3])
    out.counts.chest = Number(stat[4])
    out.counts.paths = Number(stat[5])
    out.counts.fences = Number(stat[6])
    out.counts.buildings = Number(stat[7])
  }

  // 建筑列表格式：Farmhouse@(76,16) 9x5
  const bRe = /([A-Za-z][A-Za-z ]*?)@\((\d+),(\d+)\)\s+(\d+)x(\d+)/g
  let bm
  while ((bm = bRe.exec(text))) {
    out.buildings.push({
      type: bm[1].trim(),
      x: Number(bm[2]),
      y: Number(bm[3]),
      w: Number(bm[4]),
      h: Number(bm[5]),
    })
  }

  // 障碍物分组行：  · 洒水器 x19：(88,28) (74,31) ...   （截断行以「…等共N处」结尾）
  const gRe = /^\s*·\s*(.+?)\s*x(\d+)：\s*(.+)$/gm
  let gm
  while ((gm = gRe.exec(text))) {
    const name = gm[1].trim()
    const truncated = /…|\.\.\./.test(gm[3])
    const coordRe = /\((\d+),\s*(\d+)\)/g
    let cm
    while ((cm = coordRe.exec(gm[3]))) {
      const key = `${Number(cm[1])},${Number(cm[2])}`
      if (!out.blocked.has(key)) out.blocked.set(key, name)
    }
    out.groupMeta = out.groupMeta ?? []
    out.groupMeta.push({ name, count: Number(gm[2]), truncated })
  }
  return out
}

// ───────────────────────────── 蓝图 → 计划 ─────────────────────────────

export function rectArea(t) {
  return (Math.abs(t.x2 - t.x1) + 1) * (Math.abs(t.y2 - t.y1) + 1)
}

/** 把矩形按行展开（先 y 后 x，行主序）。 */
export function expandRect(t) {
  const x1 = Math.min(t.x1, t.x2)
  const x2 = Math.max(t.x1, t.x2)
  const y1 = Math.min(t.y1, t.y2)
  const y2 = Math.max(t.y1, t.y2)
  const tiles = []
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) tiles.push({ x, y })
  return tiles
}

export function bbox(tiles) {
  const xs = tiles.map((t) => t.x)
  const ys = tiles.map((t) => t.y)
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) }
}

export function fmtRect(r) {
  return `(${r.x1},${r.y1})-(${r.x2},${r.y2})`
}

/** 把行主序的 ok 格切成连续段：同一行 x 连续，或同一列 y 连续。 */
export function groupRuns(tiles) {
  const runs = []
  let cur = null
  for (const t of tiles) {
    const prev = cur?.[cur.length - 1]
    const contiguous = prev && ((prev.y === t.y && prev.x + 1 === t.x) || (prev.x === t.x && prev.y + 1 === t.y))
    if (contiguous) cur.push(t)
    else {
      cur = [t]
      runs.push(cur)
    }
  }
  return runs
}

function inRect(x, y, r) {
  return !!r && x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2
}

export function legendOf(ch) {
  return MAP_LEGEND[ch] ?? `未知地物(${ch})`
}

/**
 * 单格占用判定。优先级：田地/建筑/已知障碍 > 现场地图。
 * 返回 {status: 'ok'|'already'|'blocked'|'unverified', reason, kind}
 */
export function classifyTile(x, y, ctx = {}) {
  const { state, fp } = ctx

  // 1) 现有田外接框：整块保护（不拆作物，也不压空耕地）
  if (fp?.fieldBox && inRect(x, y, fp.fieldBox)) {
    return { status: 'blocked', kind: 'crop', reason: `现有田外接框内 ${fmtRect(fp.fieldBox)}（不拆作物/耕地）` }
  }
  // 2) 已列出建筑矩形
  const b = fp?.buildings?.find((r) => inRect(x, y, { x1: r.x, y1: r.y, x2: r.x + r.w - 1, y2: r.y + r.h - 1 }))
  if (b) return { status: 'blocked', kind: 'building', reason: `建筑 ${b.type}@(${b.x},${b.y}) ${b.w}x${b.h}` }
  // 3) farm_master_plan 障碍坐标（洒水器/机器/箱子/栅栏/稻草人/石头/树…）
  const blocked = fp?.blocked?.get(`${x},${y}`)
  if (blocked) return { status: 'blocked', kind: 'object', reason: `已占用：${blocked}` }

  // 4) 现场地图（最权威）
  const ch = state?.map?.get(`${x},${y}`)
  if (!ch) return { status: 'unverified', kind: 'unknown', reason: '不在当前 get_state 视野内（需到现场复核）' }
  if (ch === '_') return { status: 'already', kind: 'path', reason: '已经是路/地板' }
  if (ch === '.') return { status: 'ok', kind: 'free', reason: '空地' }
  return { status: 'blocked', kind: 'terrain', reason: `现场地物：${ch}（${legendOf(ch)}）` }
}

function findInventoryItem(backpack, re) {
  if (!backpack) return null
  for (const [name, count] of Object.entries(backpack)) if (re.test(name)) return { name, count }
  return null
}

/**
 * planBuild：把蓝图转成有序施工步骤，输出材料需求汇总 + 每步「可行/不可行（原因）」。
 * @param {object} blueprint
 * @param {{stateText?:string|null, farmPlanText?:string|null, error?:string|null}} live
 * @param {{allowPlaceables?:boolean}} [options]
 */
export function planBuild(blueprint, live = {}, options = {}) {
  const state = live.stateText ? parseState(live.stateText) : null
  const fp = live.farmPlanText ? parseFarmMasterPlan(live.farmPlanText) : null
  const ctx = { state, fp }
  const steps = []
  const skipped = []
  const segments = []

  // ── 1) 路径 ────────────────────────────────────────────────
  for (const seg of blueprint.paths ?? []) {
    const tiles = expandRect(seg.tiles)
    const classified = tiles.map((t) => ({ ...t, ...classifyTile(t.x, t.y, ctx) }))
    const segInfo = { id: seg.id, label: seg.label, width: seg.width ?? 1, total: tiles.length, already: 0, ok: 0, blocked: 0, unverified: 0, runs: 0 }
    for (const c of classified) {
      if (c.status === 'already') segInfo.already++
      else if (c.status === 'blocked') segInfo.blocked++
      else if (c.status === 'unverified') segInfo.unverified++
    }
    const okRuns = groupRuns(classified.filter((c) => c.status === 'ok'))
    okRuns.forEach((run, i) => {
      const rect = bbox(run)
      segInfo.runs++
      segInfo.ok += run.length
      steps.push({
        kind: 'pave-run',
        id: `${seg.id}#r${i + 1}`,
        segmentId: seg.id,
        label: seg.label ?? seg.id,
        width: seg.width ?? 1,
        tiles: run,
        rect,
        tool: 'pave_rect',
        args: { x1: rect.x1, y1: rect.y1, x2: rect.x2, y2: rect.y2, path_item: DEFAULT_PATH_ITEM },
        feasible: true,
        reason: '',
      })
    })
    const details = classified.filter((c) => c.status !== 'ok')
    for (const c of details.slice(0, 10)) {
      skipped.push({ scope: seg.id, x: c.x, y: c.y, status: c.status, reason: c.reason })
    }
    if (details.length > 10) skipped.push({ scope: seg.id, note: `另 ${details.length - 10} 格同类跳过（明细略）` })
    segments.push(segInfo)
  }

  // ── 2) 建筑（只登记格位，不能自动施工）──────────────────────
  for (const b of blueprint.buildings ?? []) {
    steps.push({
      kind: 'building',
      id: `building:${b.role}`,
      role: b.role,
      kindName: b.kind,
      label: b.label ?? b.role,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      status: b.status ?? 'existing',
      tool: b.buildTool ?? null,
      feasible: false,
      reason:
        b.status === 'existing'
          ? '建筑已存在：本原型只登记格位，不拆不建（改/升级走罗宾菜单）'
          : '建筑本体无法自动放置：build 只走罗宾菜单（购买+材料+隔夜施工），温室不可建',
    })
  }

  // ── 3) 可放置物（默认不执行）────────────────────────────────
  const placeableMats = {}
  for (const p of blueprint.placeables ?? []) {
    const tiles = p.tiles ? expandRect(p.tiles) : []
    const classified = tiles.map((t) => ({ ...t, ...classifyTile(t.x, t.y, ctx) }))
    const conflicts = classified.filter((c) => c.status !== 'ok' && c.status !== 'already')
    const freeCount = classified.filter((c) => c.status === 'ok').length
    if (p.item && freeCount) placeableMats[p.item] = (placeableMats[p.item] ?? 0) + freeCount
    const inv = findInventoryItem(state?.backpack, new RegExp(String(p.item ?? '___none___').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
    let reason
    if (conflicts.length) reason = `占用冲突：${conflicts[0].reason}`
    else if (!options.allowPlaceables) reason = `默认不执行（只铺路；需 --placeables 显式开启，当前背包${inv ? `有 ${inv.name}x${inv.count}` : `没有 ${p.item}`}）`
    else if (!inv) reason = `背包没有 ${p.item}（先去箱子取或用 craft 做）`
    else reason = '可尝试（本轮原型仍不自动放置，留给人工/下一版）'
    steps.push({
      kind: 'place',
      id: `place:${p.id}`,
      label: p.label ?? p.id,
      item: p.item ?? null,
      tiles,
      rect: tiles.length ? bbox(tiles) : null,
      tool: 'place_item',
      feasible: false,
      reason,
    })
  }

  // ── 4) 材料需求 ─────────────────────────────────────────────
  const pathTiles = steps.filter((s) => s.kind === 'pave-run').reduce((a, s) => a + s.tiles.length, 0)
  const totalPathTiles = segments.reduce((a, s) => a + s.total, 0)
  const woodPath = findInventoryItem(state?.backpack, /小径|Path/i)
  const materials = {
    path: {
      item: DEFAULT_PATH_ITEM,
      itemInGame: woodPath?.name ?? '木头小径',
      needThisRunMax: pathTiles,
      needBlueprintTotal: totalPathTiles,
      inBackpack: woodPath?.count ?? 0,
    },
    placeables: placeableMats,
  }

  const summary = {
    pathsSegments: segments,
    pathTotalTiles: totalPathTiles,
    pathAlready: segments.reduce((a, s) => a + s.already, 0),
    pathFeasible: pathTiles,
    pathBlocked: segments.reduce((a, s) => a + s.blocked, 0),
    pathUnverified: segments.reduce((a, s) => a + s.unverified, 0),
    buildingSteps: steps.filter((s) => s.kind === 'building').length,
    placeableSteps: steps.filter((s) => s.kind === 'place').length,
  }

  return {
    ok: true,
    name: blueprint.name ?? null,
    generatedAt: blueprint.generatedAt ?? null,
    origin: blueprint.origin ?? null,
    save: blueprint.save ?? null,
    seasonNote: blueprint.seasonNote ?? null,
    steps,
    skipped,
    summary,
    materials,
    unsupported: blueprint.unsupported ?? [],
    baseline: {
      farmOk: !!fp,
      stateOk: !!state,
      location: state?.location ?? null,
      player: state?.player ?? null,
      dayText: state?.dayText ?? null,
      pavedCount: fp?.counts?.paths ?? null,
      fieldCount: fp?.counts?.field ?? null,
      buildings: fp?.counts?.buildings ?? null,
    },
    liveError: live.error ?? null,
  }
}

// ───────────────────────────── 施工执行 ─────────────────────────────

function viewCovers(view, rect) {
  if (!view?.size) return false
  for (let y = rect.y1; y <= rect.y2; y++)
    for (let x = rect.x1; x <= rect.x2; x++) if (!view.has(`${x},${y}`)) return false
  return true
}

function chebyshev(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
}

/**
 * 走到目标格的相邻格（优先南/北，其次东西，再对角）。
 * 当前 dll 的 tryToPlaceItem 实测只接受玩家身边 1 格内的目标格，离远了必定「跳过」。
 * 成功返回走到的实际坐标（解析 move_to 的「已到达 (x,y)」），失败返回 null。
 */
async function moveNextTo(mcp, t, from) {
  if (from && chebyshev(from, t) <= 1 && !(from.x === t.x && from.y === t.y)) return from
  const cands = [
    { x: t.x, y: t.y + 1 },
    { x: t.x, y: t.y - 1 },
    { x: t.x + 1, y: t.y },
    { x: t.x - 1, y: t.y },
    { x: t.x + 1, y: t.y + 1 },
    { x: t.x - 1, y: t.y + 1 },
    { x: t.x + 1, y: t.y - 1 },
    { x: t.x - 1, y: t.y - 1 },
  ]
  for (const c of cands) {
    if (c.x < 0 || c.y < 0 || c.x > 99 || c.y > 74) continue
    if (c.x === t.x && c.y === t.y) continue
    const mv = await mcp.call('move_to', { x: c.x, y: c.y })
    if (!mv.ok) continue
    const m = /已到达 \((\d+),\s*(\d+)\)/.exec(mv.text)
    const pos = m ? { x: Number(m[1]), y: Number(m[2]) } : c
    if (chebyshev(pos, t) <= 1) return pos
  }
  return null
}

/**
 * applySafe：只执行低风险项（铺路），逐格复核后小批量执行。
 * @param {object} blueprint
 * @param {object} plan planBuild() 结果
 * @param {{apply?:boolean, limit?:number, mcp?:McpClient, pathItem?:string}} opts
 */
export async function applySafe(blueprint, plan, opts = {}) {
  const { apply = false, limit = 5, mcp = null, pathItem = DEFAULT_PATH_ITEM, paveMode = 'pixel' } = opts
  const result = {
    apply: !!apply,
    limit,
    paveMode,
    batches: [],
    skipped: [],
    appliedTiles: 0,
    attemptedTiles: 0,
    appliedCoords: [],
    verification: null,
    error: null,
    hint: null,
  }
  if (!apply) {
    result.dryRun = true
    return result
  }
  if (!mcp) {
    result.error = '没有可用 MCP 客户端（栈没起？）'
    return result
  }
  try {
    await mcp.init()
  } catch (e) {
    result.error = `MCP 连不上（栈没起？）：${e.message}`
    return result
  }

  // 1) 读状态；不在 Farm 就先走过去（只走不拆）
  let resp = await mcp.call('get_state', {})
  if (!resp.ok) {
    result.error = `读不到游戏状态：${resp.text}`
    return result
  }
  let st = parseState(resp.text)
  if (st.location !== 'Farm') {
    const tr = await mcp.call('travel_to', { location: 'Farm' })
    if (!tr.ok) {
      result.error = `当前不在 Farm 且无法前往：${tr.text}`
      return result
    }
    resp = await mcp.call('get_state', {})
    st = parseState(resp.text)
  }

  // 2) 材料检查（硬门槛：没材料绝不调 pave_rect 空跑）
  const wood = findInventoryItem(st.backpack, /小径|Path/i)
  if (!wood) {
    result.error = '背包里没有铺路材料（木头小径 / Wood Path）'
    result.hint = '先用 take_items 从 Farm 箱子(74,26) 取木头小径（实测 x83），再 --apply'
    return result
  }
  if (wood.count < 1) {
    result.error = '背包木头小径数量为 0'
    return result
  }

  // 3) 按计划顺序执行（每段执行前用现场地图逐格复核）
  const runs = (plan?.steps ?? []).filter((s) => s.kind === 'pave-run')
  if (!runs.length) {
    result.error = '计划里没有可铺路段（可能蓝图路径全被跳过，或读不到现场状态）'
    return result
  }
  let remaining = Math.max(0, limit)
  let view = st.map
  let playerPos = st.player ? { x: st.player.x, y: st.player.y } : null
  let viewPos = playerPos ? { ...playerPos } : null
  for (const run of runs) {
    if (remaining <= 0) break
    // 上一段逐格挪动会让 get_state 视野过期：换段前按当前站位重读一次
    if (playerPos && viewPos && (viewPos.x !== playerPos.x || viewPos.y !== playerPos.y)) {
      resp = await mcp.call('get_state', {})
      const sr = parseState(resp.text)
      if (sr.map?.size) {
        view = sr.map
        viewPos = sr.player ? { ...sr.player } : viewPos
      }
    }
    // 视野不够就先站到路段中间；移动是唯一的非铺路动作，可逆
    if (!viewCovers(view, run.rect)) {
      const mid = run.tiles[Math.floor(run.tiles.length / 2)]
      const mv = await mcp.call('move_to', { x: mid.x, y: mid.y })
      if (!mv.ok) {
        result.skipped.push({ run: run.id, scope: fmtRect(run.rect), reason: `无法移动到路段旁：${mv.text}` })
        continue
      }
      resp = await mcp.call('get_state', {})
      const st2 = parseState(resp.text)
      view = st2.map
      if (st2.player) {
        playerPos = { x: st2.player.x, y: st2.player.y }
        viewPos = { ...playerPos }
      }
    }
    // 逐格现场复核
    const feasible = []
    for (const t of run.tiles) {
      const ch = view.get(`${t.x},${t.y}`)
      if (ch === '.') feasible.push(t)
      else if (ch === '_') result.skipped.push({ x: t.x, y: t.y, run: run.id, reason: '已是路，跳过' })
      else if (!ch) result.skipped.push({ x: t.x, y: t.y, run: run.id, reason: '不在 get_state 视野内，跳过' })
      else result.skipped.push({ x: t.x, y: t.y, run: run.id, reason: `现场被占用：${ch}（${legendOf(ch)}），跳过` })
    }
    if (!feasible.length) continue
    const take = feasible.slice(0, remaining)

    if (paveMode === 'normal') {
      // 原样按格坐标传矩形：当前 dll 实测铺 0 格（PaveRect 把格坐标当像素坐标喂给
      // Utility.tryToPlaceItem），保留此分支作为对照 / 未来 dll 修复后使用。
      const rect = bbox(take)
      const pr = await mcp.call('pave_rect', {
        x1: rect.x1,
        y1: rect.y1,
        x2: rect.x2,
        y2: rect.y2,
        path_item: pathItem,
      })
      const placed = Number((/铺了\s*(\d+)\s*格/.exec(pr.text) ?? [])[1] ?? 0)
      result.batches.push({ run: run.id, rect, tiles: take, requested: take.length, placed, response: pr.text.trim(), mode: 'normal' })
      if (placed > 0) {
        result.appliedTiles += placed
        result.appliedCoords.push(...take.slice(0, placed))
        remaining -= placed
      } else {
        result.skipped.push({ run: run.id, scope: fmtRect(rect), reason: pr.text.trim() })
        // 0 格落地就不要拿同一批数据继续空转
        result.error = pr.text.trim()
        break
      }
      if (!pr.ok) {
        result.error = pr.text.trim()
        break
      }
      if (/没有|不足|材料/.test(pr.text)) {
        result.error = pr.text.trim()
        break
      }
    } else {
      // pixel 模式（默认）：逐格调用 pave_rect，传像素坐标 64*x+32 绕过单位 bug。
      // 实测该 bug 版实现还要求目标格在玩家身边 1 格内（否则 tryToPlaceItem 必失败、静默跳过），
      // 所以每格先挪到目标格旁边再铺。返回消息里的「铺了 N 格」恒为 0（计数用错误 key），
      // 不可信；最终以 verifyApplied 的 get_state 读回 '_' 为准。
      for (const t of take) {
        // 站到目标格旁边（已在旁边就不动；正站在目标格上则必须挪开）
        if (!playerPos || (playerPos.x === t.x && playerPos.y === t.y) || chebyshev(playerPos, t) > 1) {
          const spot = await moveNextTo(mcp, t, playerPos)
          if (!spot) {
            result.skipped.push({ x: t.x, y: t.y, run: run.id, reason: '无法走到目标格旁边（1 格内），跳过' })
            result.attemptedTiles++
            remaining -= 1
            continue
          }
          playerPos = spot
        }
        const px = { x1: t.x * 64 + 32, y1: t.y * 64 + 32, x2: t.x * 64 + 32, y2: t.y * 64 + 32 }
        const pr = await mcp.call('pave_rect', { ...px, path_item: pathItem })
        const placed = Number((/铺了\s*(\d+)\s*格/.exec(pr.text) ?? [])[1] ?? 0)
        result.batches.push({
          run: run.id,
          tile: { x: t.x, y: t.y },
          rect: { x1: t.x, y1: t.y, x2: t.x, y2: t.y },
          standAt: playerPos ? { x: playerPos.x, y: playerPos.y } : null,
          requested: 1,
          placed,
          response: pr.text.trim(),
          mode: 'pixel',
        })
        result.attemptedTiles++
        result.appliedCoords.push(t)
        remaining -= 1
        if (!pr.ok) {
          result.error = pr.text.trim()
          break
        }
        // 背包没材料一类硬失败：立刻停，别空跑
        if (/背包里没有|材料不足/.test(pr.text)) {
          result.error = pr.text.trim()
          break
        }
        if (remaining <= 0) break
      }
      if (result.error) break
    }
  }

  // 4) 读回验证：get_state 字符地图 + farm_master_plan 铺路计数前后对比
  result.verification = await verifyApplied(mcp, result, plan)
  // pixel 模式下以读回结果修正 appliedTiles（返回消息不可信）
  if (result.verification?.tiles?.length) {
    const verified = result.verification.tiles.filter((t) => t.isPath).length
    result.appliedTiles = verified
    result.verification.verifiedTiles = verified
  }
  return result
}

async function verifyApplied(mcp, result, plan) {
  const out = {
    beforePaved: plan?.baseline?.pavedCount ?? null,
    afterPaved: null,
    pavedDelta: null,
    tiles: [],
    mapOk: null,
    note: '',
  }
  const fp = await mcp.call('farm_master_plan', {})
  if (fp.ok) {
    const p = parseFarmMasterPlan(fp.text)
    out.afterPaved = p.counts?.paths ?? null
    if (typeof out.beforePaved === 'number' && typeof out.afterPaved === 'number') {
      out.pavedDelta = out.afterPaved - out.beforePaved
    }
  }
  const first = result.appliedCoords[0]
  if (first) {
    // 站到待验格「旁边」再读图：站在待验格上会显示 @，把 '_' 挡住
    const applied = new Set(result.appliedCoords.map((c) => `${c.x},${c.y}`))
    const cands = [
      { x: first.x, y: first.y + 1 },
      { x: first.x - 1, y: first.y },
      { x: first.x + 1, y: first.y },
      { x: first.x, y: first.y - 1 },
      { x: first.x, y: first.y + 2 },
      { x: first.x, y: first.y - 2 },
    ].filter((c) => c.x >= 0 && c.y >= 0 && c.x < 100 && c.y < 75 && !applied.has(`${c.x},${c.y}`))
    let st = null
    for (const c of cands) {
      const mv = await mcp.call('move_to', { x: c.x, y: c.y })
      if (!mv.ok) continue
      const r = await mcp.call('get_state', {})
      if (r.ok) {
        st = parseState(r.text)
        break
      }
    }
    if (!st) {
      const r = await mcp.call('get_state', {})
      if (r.ok) st = parseState(r.text)
    }
    if (st) {
      for (const c of result.appliedCoords) {
        const ch = st.map?.get(`${c.x},${c.y}`) ?? null
        out.tiles.push({ x: c.x, y: c.y, char: ch, isPath: ch === '_' })
      }
      out.mapOk = out.tiles.every((t) => t.isPath)
    }
  }
  if (!out.tiles.length) out.note = '没有实际改动，跳过地图复核'
  return out
}

/**
 * 只读读回验证：走到待验格旁边再 get_state，确认这些格是不是 '_'（路）。
 * 不产生任何游戏改动（只走路），用于 --verify 以及人工复核。
 * @param {McpClient} mcp
 * @param {{x:number,y:number}[]} coords
 */
export async function verifyTiles(mcp, coords) {
  const out = { tiles: [], pavedCount: null, error: null }
  if (!coords?.length) {
    out.error = '没有要验证的坐标'
    return out
  }
  try {
    await mcp.init()
  } catch (e) {
    out.error = `MCP 连不上（栈没起？）：${e.message}`
    return out
  }
  const applied = new Set(coords.map((c) => `${c.x},${c.y}`))
  const first = coords[0]
  const cands = [
    { x: first.x, y: first.y + 1 },
    { x: first.x - 1, y: first.y },
    { x: first.x + 1, y: first.y },
    { x: first.x, y: first.y - 1 },
    { x: first.x, y: first.y + 2 },
    { x: first.x, y: first.y - 2 },
  ].filter((c) => c.x >= 0 && c.y >= 0 && c.x < 100 && c.y < 75 && !applied.has(`${c.x},${c.y}`))
  let st = null
  for (const c of cands) {
    const mv = await mcp.call('move_to', { x: c.x, y: c.y })
    if (!mv.ok) continue
    const r = await mcp.call('get_state', {})
    if (r.ok) {
      st = parseState(r.text)
      break
    }
  }
  if (!st) {
    const r = await mcp.call('get_state', {})
    if (r.ok) st = parseState(r.text)
  }
  if (!st) {
    out.error = '读不到游戏状态'
    return out
  }
  for (const c of coords) {
    const ch = st.map?.get(`${c.x},${c.y}`) ?? null
    out.tiles.push({ x: c.x, y: c.y, char: ch, isPath: ch === '_' })
  }
  const fp = await mcp.call('farm_master_plan', {})
  if (fp.ok) out.pavedCount = parseFarmMasterPlan(fp.text).counts?.paths ?? null
  return out
}

/** 打印 verifyTiles 结果。 */
export function printVerify(res) {
  const lines = []
  lines.push('')
  lines.push('=== 读回验证（只读，不改游戏）===')
  if (res.error) lines.push(`⛔ ${res.error}`)
  if (res.pavedCount != null) lines.push(`farm_master_plan 当前铺路格数: ${res.pavedCount}`)
  const ok = res.tiles.filter((t) => t.isPath).length
  lines.push(`get_state 地图复核: ${ok}/${res.tiles.length} 格显示为 '_'（路）`)
  lines.push(`逐格: ${res.tiles.map((t) => `(${t.x},${t.y})=${t.char ?? '视野外'}`).join('  ')}`)
  return lines.join('\n')
}

// ───────────────────────────── 打印 ─────────────────────────────

function fmtOrigin(origin) {
  if (!origin) return '未声明'
  return `(${origin.x ?? '?'},${origin.y ?? '?'}) tileSize=${origin.tileSize ?? '?'} 农场 ${origin.farmWidth ?? '?'}x${origin.farmHeight ?? '?'}`
}

export function printPlan(plan, { blueprintPath } = {}) {
  const lines = []
  lines.push('=== 按蓝图施工 · 计划（dry-run，不改游戏） ===')
  lines.push(`蓝图: ${blueprintPath ?? DEFAULT_BLUEPRINT_PATH}${plan.name ? `（${plan.name}）` : ''}`)
  lines.push(`基准: ${fmtOrigin(plan.origin)}${plan.save ? `  存档: ${plan.save}` : ''}`)
  if (plan.baseline?.dayText) lines.push(`游戏内: ${plan.baseline.dayText}  位置=${plan.baseline.location ?? '?'} 玩家=${plan.baseline.player ? `(${plan.baseline.player.x},${plan.baseline.player.y})` : '?'}`)
  if (plan.baseline?.pavedCount != null) lines.push(`现状: 铺路 ${plan.baseline.pavedCount} 格，田 ${plan.baseline.fieldCount ?? '?'} 格，建筑 ${plan.baseline.buildings ?? '?'} 栋（farm_master_plan 读回）`)
  if (plan.seasonNote) lines.push(`季节注记: ${plan.seasonNote}`)
  if (plan.liveError) lines.push(`⚠ 现场读取提示: ${plan.liveError}`)

  const m = plan.materials.path
  lines.push('')
  lines.push(`── 材料需求 ──`)
  lines.push(`  ${m.item}（游戏内「${m.itemInGame}」）: 本轮最多 ${m.needThisRunMax} 格 → 需要 ${m.needThisRunMax} 个；蓝图全部路径 ${m.needBlueprintTotal} 格；背包现有 ${m.inBackpack} 个`)
  for (const [item, n] of Object.entries(plan.materials.placeables ?? {})) lines.push(`  ${item}: 计划 ${n} 个（默认不执行）`)

  lines.push('')
  lines.push('── 有序施工步骤（逐格复核后小批量执行）──')
  for (const s of plan.steps) {
    if (s.kind === 'pave-run') {
      lines.push(`  [铺路] ${s.id}  ${fmtRect(s.rect)}  ${s.tiles.length} 格  width=${s.width}  → ✅ 可行`)
    } else if (s.kind === 'building') {
      lines.push(`  [建筑] ${s.role}(${s.kindName}) @(${s.x},${s.y}) ${s.w}x${s.h}  → ⛔ 不可行：${s.reason}`)
    } else if (s.kind === 'place') {
      lines.push(`  [放置] ${s.id}${s.item ? `（${s.item}）` : ''}  → ⛔ 不可行：${s.reason}`)
    }
  }

  lines.push('')
  lines.push('── 跳过明细（前若干条）──')
  if (!plan.skipped.length) lines.push('  （无）')
  for (const s of plan.skipped.slice(0, 24)) {
    if (s.note) lines.push(`  · ${s.scope}: ${s.note}`)
    else lines.push(`  · ${s.scope ?? ''} (${s.x},${s.y}): ${s.reason}`)
  }
  if (plan.skipped.length > 24) lines.push(`  … 另 ${plan.skipped.length - 24} 条略`)

  const sm = plan.summary
  lines.push('')
  lines.push('── 汇总 ──')
  lines.push(`  路径蓝图 ${sm.pathTotalTiles} 格 = 已铺 ${sm.pathAlready} + 可铺 ${sm.pathFeasible} + 受阻 ${sm.pathBlocked} + 未核验 ${sm.pathUnverified}`)
  for (const seg of sm.pathsSegments) {
    lines.push(`    · ${seg.id}（${seg.width} 格宽）: 共 ${seg.total}，已铺 ${seg.already}，可铺 ${seg.ok}，受阻 ${seg.blocked}，未核验 ${seg.unverified}，可执行段 ${seg.runs}`)
  }
  lines.push(`  建筑步骤 ${sm.buildingSteps} 个（全部不可自动施工，见下方待建清单）；可放置物步骤 ${sm.placeableSteps} 个（默认不执行）`)

  lines.push('')
  lines.push('── 待建清单（工具做不到的项，需人工/后续）──')
  for (const u of plan.unsupported ?? []) {
    lines.push(`  · ${u.what ?? u.item}：${u.why ?? ''}${u.fallback ? ` → ${u.fallback}` : ''}`)
  }
  return lines.join('\n')
}

export function printApplyResult(res) {
  const lines = []
  lines.push('')
  lines.push('=== 按蓝图施工 · 执行结果（--apply）===')
  if (res.error) {
    lines.push(`⛔ 失败：${res.error}`)
    if (res.hint) lines.push(`   建议：${res.hint}`)
  }
  lines.push(`本次上限: ${res.limit} 格；pave 模式: ${res.paveMode ?? '?'}； attempted: ${res.attemptedTiles ?? 0} 格；读回确认落地: ${res.appliedTiles} 格`)
  for (const b of res.batches) {
    if (b.mode === 'pixel' && b.tile) {
      const stand = b.standAt ? `，站在 (${b.standAt.x},${b.standAt.y})` : ''
      lines.push(`  ✔ pave_rect tile (${b.tile.x},${b.tile.y}) [pixel-workaround${stand}] → ${b.response}`)
    } else {
      lines.push(`  ✔ pave_rect ${fmtRect(b.rect)} 请求 ${b.requested} 格 → ${b.response}`)
    }
  }
  if (res.skipped.length) {
    lines.push(`跳过 ${res.skipped.length} 条：`)
    for (const s of res.skipped.slice(0, 20)) {
      const where = s.x != null && s.y != null ? `(${s.x},${s.y})` : (s.scope ?? s.run ?? '')
      lines.push(`  · ${s.run ?? ''} ${where}: ${s.reason}`)
    }
  }
  const v = res.verification
  if (v) {
    lines.push('')
    lines.push('── 读回验证 ──')
    if (v.beforePaved != null || v.afterPaved != null) {
      lines.push(`  farm_master_plan 铺路格数: ${v.beforePaved ?? '?'} → ${v.afterPaved ?? '?'}（Δ=${v.pavedDelta ?? '?'}）`)
    }
    if (v.tiles.length) {
      const ok = v.tiles.filter((t) => t.isPath).length
      lines.push(`  get_state 地图复核: ${ok}/${v.tiles.length} 格显示为 '_'（路）→ ${v.mapOk ? '✅ 全部落地' : '⚠ 有未确认格'}`)
      lines.push(`  逐格: ${v.tiles.map((t) => `(${t.x},${t.y})=${t.char ?? '视野外'}`).join('  ')}`)
    }
    if (v.note) lines.push(`  ${v.note}`)
  }
  return lines.join('\n')
}

// ───────────────────────────── 主流程 ─────────────────────────────

async function collectLive(mcp) {
  const live = { stateText: null, farmPlanText: null, error: null }
  try {
    await mcp.init()
  } catch (e) {
    live.error = `MCP 连不上（栈没起？）：${e.message}`
    return live
  }
  const st = await mcp.call('get_state', {})
  if (st.ok) live.stateText = st.text
  else live.error = st.text
  const fp = await mcp.call('farm_master_plan', {})
  if (fp.ok) live.farmPlanText = fp.text
  else if (!live.error) live.error = fp.text
  return live
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    console.log('用法: node build-blueprint.mjs [--apply] [--limit N] [--pave-mode pixel|normal] [--verify "x,y;x,y"] [--json] [--placeables] [--blueprint <json>] [--path-item <name>] [--mcp-url <url>]')
    return 0
  }
  const loaded = loadBlueprint(args.blueprint)
  if (!loaded.ok) {
    console.error(`✗ 蓝图加载失败：${loaded.error}`)
    return 2
  }
  const blueprint = loaded.blueprint

  const mcp = new McpClient(args.mcpUrl)

  // 只读验证模式：node build-blueprint.mjs --verify "72,21;73,21;..."
  if (args.verify) {
    const coords = String(args.verify)
      .split(/[;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const [x, y] = s.split(/[,:x]/).map((v) => Number.parseInt(v, 10))
        return { x, y }
      })
      .filter((c) => Number.isFinite(c.x) && Number.isFinite(c.y))
    if (!coords.length) {
      console.error('✗ --verify 格式应为 "x,y;x,y;..."')
      return 2
    }
    const res = await verifyTiles(mcp, coords)
    console.log(printVerify(res))
    return res.error ? 1 : res.tiles.every((t) => t.isPath) ? 0 : 1
  }

  const live = await collectLive(mcp)
  const plan = planBuild(blueprint, live, { allowPlaceables: args.placeables })

  if (args.json) {
    const payload = { mode: args.apply ? 'apply' : 'dry-run', blueprint: args.blueprint, plan }
    if (!args.apply) {
      console.log(JSON.stringify(payload, null, 2))
      return 0
    }
    const res = await applySafe(blueprint, plan, { apply: true, limit: args.limit, mcp, pathItem: args.pathItem, paveMode: args.paveMode })
    console.log(JSON.stringify({ ...payload, result: res }, null, 2))
    return res.error ? 1 : 0
  }

  console.log(printPlan(plan, { blueprintPath: loaded.path }))
  if (!args.apply) {
    console.log('')
    console.log(`（dry-run：没有改动游戏。确认无误后执行： node build-blueprint.mjs --apply --limit ${args.limit}）`)
    return 0
  }
  const res = await applySafe(blueprint, plan, { apply: true, limit: args.limit, mcp, pathItem: args.pathItem, paveMode: args.paveMode })
  console.log(printApplyResult(res))
  return res.error ? 1 : 0
}

// 直接运行（node build-blueprint.mjs）时进入主流程；被 import 时只导出函数
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(`✗ 未捕获错误：${err?.stack ?? err}`)
      process.exitCode = 1
    })
}
