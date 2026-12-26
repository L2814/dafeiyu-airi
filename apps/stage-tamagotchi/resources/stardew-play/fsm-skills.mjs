/**
 * Deterministic Micro-FSM Skill Library + Dispatcher Cockpit for Stardew Valley.
 *
 * Replaces unconstrained low-level tool sprawl (~95 tools + 25 prose nudges) with
 * 12 closed-loop finite-state skills. Each skill follows:
 *   precheck(ctx) -> execute(ctx) -> postcheck(ctx)
 * returning structured outcome codes (DONE / PRECHECK_FAIL / BLOCKED / PARTIAL),
 * exact missing-resource diagnostics, and a suggested next FSM for the LLM dispatcher.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { appendRotatingJsonl } from '../game-core/log-rotate.mjs'
import { checkSeedSeasonFit } from './strategy-guide.mjs'
import { parseAnchorsJson } from './unlock-tree.mjs'

export const FSM_STATUS = Object.freeze({
  DONE: 'DONE',
  PRECHECK_FAIL: 'PRECHECK_FAIL',
  BLOCKED: 'BLOCKED',
  PARTIAL: 'PARTIAL',
})

const SHOP_SCHEDULE = Object.freeze({
  SeedShop: { label: '皮埃尔杂货店', open: 9, close: 17, closedDayOfWeek: 3, closedDayLabel: '周三' },
  Blacksmith: { label: '铁匠铺(Clint)', open: 9, close: 16 },
  ScienceHouse: { label: '木匠铺(Robin)', open: 9, close: 17, closedDayOfWeek: 2, closedDayLabel: '周二' },
  AnimalShop: { label: '玛妮牧场(Marnie)', open: 9, close: 16, closedDaysNote: '周一/周二休' },
  AdventureGuild: { label: '冒险者公会', open: 14, close: 26 },
  FishShop: { label: '威利渔具店', open: 9, close: 17 },
  Saloon: { label: '星之果实餐吧', open: 12, close: 24 },
  Oasis: { label: '绿洲商店', open: 9, close: 24 },
})

const TOOL_UPGRADE_TIERS = Object.freeze([
  { next: '铜', needIngot: '铜锭', gold: 2000, match: /^铜/ },
  { next: '钢', needIngot: '铁锭', gold: 5000, match: /^钢/ },
  { next: '金', needIngot: '金锭', gold: 10000, match: /^金/ },
  { next: '铱', needIngot: '铱锭', gold: 25000, match: /^铱/ },
])

const WALKABLE_TILES = new Set(['.', 'D', '_', '=', ':', 'c', 'v', '!', 'N', 'a', 'B', '$', '?', '*', 'f'])
const STRONG_WEAPON_RE = /弯刀|双刃大剑|圣堂之刃|骨剑|钢刀|黑曜石之刃|熔岩武士刀|海王星大剑|圣剑|银河剑|铅制棒|铁头棒/
const WEAK_WEAPON_RE = /生锈的剑|木剑|钢制轻剑|铁制短剑|水晶匕首/
const TRASH_RE = /湿透的报纸|破损的\s*CD|破损的眼镜|垃圾|浮标|Joja\s*可乐|咀嚼洁齿棒/g
const FISH_RE = /鲈鱼|鲢鱼|鲤鱼|鲶鱼|鳗鱼|沙丁鱼|金枪鱼|大比目鱼|鳀鱼|鲱鱼|西鲱|大头鱼|小嘴|河鲈|太阳鱼|鲑鱼|虹鳟|狗鱼|虎纹鳟|凌晨鱼|冰柱鱼|岩浆鳗|蛇齿单线鱼|海参|章鱼|鱿鱼|墨鱼|螃蟹|龙虾|虾|牡蛎|蚌|蛤|鸟蛤|海胆/g
const DEFAULT_MINE_KEEP = '武器,圣堂之刃,黑曜石之刃,银河剑,骨剑,熔岩武士刀,十字镐,金十字镐,铱十字镐,钢十字镐,石头,面包,普通蘑菇,枫糖浆,黑莓,奶酪,沙拉,花椰菜,大鸡蛋,生命药水,楼梯'

const TOOL_CN = Object.freeze({
  pickaxe: '十字镐',
  axe: '斧头',
  watering_can: '喷壶',
  hoe: '锄头',
  trash_can: '垃圾桶',
})

const MINE_MIN_ENERGY = 25
const FISH_MIN_ENERGY = 20

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ---------------------------------------------------------------------------
// Deterministic state & layout parsing
// ---------------------------------------------------------------------------

export function summarizeLayoutText(txt) {
  const lines = String(txt || '')
    .split('\n')
    .filter(l => l.trim() && !/^[.#~DNaBM$o w/*?X&RTtSfb"_=:v!cdfL]/.test(l))
  return lines.slice(0, 6).join(' | ').slice(0, 320) || '（无布局摘要）'
}

export function parseBagSection(stateText) {
  const txt = String(stateText || '').replace(/\r\n?/g, '\n')
  const after = txt.split(/##\s*背包[^\n]*/)[1]
  if (!after) return []
  const body = after.split(/\n##\s+|\n穿戴/)[0] || ''
  const items = []
  for (const line of body.split('\n')) {
    const m = line.match(/^\s*(\d+)\s*[:：]\s*(.+)$/)
    if (!m) continue
    const raw = m[2].trim()
    if (!raw || /^(?:空|—|-)$/.test(raw)) continue
    const rawNoTags = raw
      .replace(/\[[^\]]*\]/g, '')
      .replace(/【[^】]*】/g, '')
      .replace(/\s*(?:（手持）|\(手持\))\s*/g, '')
      .trim()
    const cntM = rawNoTags.match(/(?:x|×)\s*(\d+)\s*$/i)
    const count = cntM ? Number(cntM[1]) : 1
    const cleanName = rawNoTags
      .replace(/(?:x|×)\s*\d+\s*$/i, '')
      .replace(/\s*(铜星|银星|金星|铱星)\s*/g, ' ')
      .trim()
    items.push({ slot: Number(m[1]), name: cleanName, count, raw })
  }
  return items
}

const SHOP_HOURS_LINE_RE = {
  Blacksmith: /铁匠/,
  AnimalShop: /Marnie|玛妮/i,
  ScienceHouse: /木匠/,
  SeedShop: /皮埃尔/,
  FishShop: /鱼店/,
  Hospital: /诊所/,
  AdventureGuild: /冒险者/,
}

/** Check only the target shop's line in `shop_hours({})` output so another shop's closed day never blocks it. */
export function isShopClosedInHoursText(shText, shop) {
  const txt = String(shText || '').trim()
  if (!txt) return false
  const lineRe = SHOP_HOURS_LINE_RE[shop]
  const lines = txt.split('\n').map(l => l.trim()).filter(Boolean)
  const matchedLine = lineRe ? lines.find(l => lineRe.test(l)) : ''
  const target = matchedLine || txt
  if (/营业中/.test(target) && !/已打烊|不在营业|关门/.test(target)) return false
  return /关门|今天休息|休息|打烊|不在营业/.test(target)
}

const SURPLUS_PRODUCE_RE = /^(?:蛋|鸡蛋|大鸡蛋|白蛋|棕蛋|鸭蛋|虚空蛋|金蛋|牛奶|大瓶牛奶|羊奶|大瓶羊奶)$/

/**
 * When `ship_haul` + `auto_store` leave the bag at 0 free slots because edible animal produce
 * stacks (like 2 stacks of `蛋 x22`) are protected as food, pick one surplus slot to ship.
 * Never touches CC-reserved items (`【留着`), tools, or the last small food stack (< 10).
 */
export function findSurplusProduceSlotToShip(parsed) {
  const items = Array.isArray(parsed?.bagItems) ? parsed.bagItems : []
  const byName = new Map()
  for (const it of items) {
    if (/【留着/.test(it.raw)) continue
    if (!SURPLUS_PRODUCE_RE.test(it.name)) continue
    if (!byName.has(it.name)) byName.set(it.name, [])
    byName.get(it.name).push(it)
  }
  for (const [, stacks] of byName.entries()) {
    if (stacks.length >= 2) {
      stacks.sort((a, b) => (b.count || 0) - (a.count || 0))
      return stacks[0]
    }
    if (stacks.length === 1 && (stacks[0].count || 0) >= 10) {
      return stacks[0]
    }
  }
  return null
}

const TOOL_OR_WEAPON_RE = /斧头|锄头|十字镐|喷壶|镰刀|鱼竿|玻璃纤维棒|训练用|挤奶桶|剪刀|淘盘|剑|刀|棒|匕首/
const PATH_TILE_RE = /^(?:木头小径|Wood Path|石子小径|石头地板|木地板|鹅卵石小径|稻草地板|砾石小径)$/i
const BUILDING_MAT_RE = /木材|硬木|石头|粘土|纤维|煤炭|树液|松焦油|橡树树脂|枫糖浆|苔藓|混合种子|电池组|野草/
const ORE_GEM_RE = /矿石|锭|石英|晶球|宝石|钻石|祖母绿|红宝石|海蓝宝石|紫水晶|黄水晶|玉石|五彩碎片|土之结晶|泪晶|火石英|珊瑚|海胆|大理石/
const SEED_CROP_RE = /种子|树苗|橡子|枫树种子|松果|桃花心木|肥料/
const TREE_SEED_RE = /^(?:橡子|枫树种子|松果|桃花心木种子|苔藓种子|神秘树种子|树苗)$/
export const SEASON_DEFAULT_SEED = Object.freeze({ 春: '防风草种子', 夏: '蓝莓种子', 秋: '蔓越莓种子' })

export function parseCropCounts(stateText) {
  const txt = liveStateSection(stateText)
  const hasCropSection = /##\s*作物|空耕地\s*\d+\s*格|生长中[：:]/.test(txt)
  let totalCrops = 0
  for (const m of txt.matchAll(/生长中[：:][^\n]*?(?:x|×)\s*(\d+)/gi)) {
    totalCrops += Number(m[1]) || 0
  }
  const emptyM = txt.match(/空耕地\s*(\d+)\s*格/)
  const emptyTilled = emptyM ? Number(emptyM[1]) : null
  return { hasCropSection, totalCrops, emptyTilled }
}

export function pickCropSeedFromBag(parsed) {
  const items = Array.isArray(parsed?.bagItems) ? parsed.bagItems : []
  for (const it of items) {
    if (TREE_SEED_RE.test(it.name)) continue
    if (/种子/.test(it.name) || /\[种子/.test(it.raw)) return it.name
  }
  return ''
}

export function bagHasScythe(parsed) {
  const items = Array.isArray(parsed?.bagItems) ? parsed.bagItems : []
  return items.some(it => /镰刀|scythe/i.test(String(it?.name || '')))
}

export function needsNewChestInStoreText(text) {
  return /箱子满了|没有.*箱子|还没.*箱子|没地方存|先\s*craft\s*Chest/i.test(String(text || ''))
}

export function classifyBagItem(item) {
  const name = String(item?.name || '')
  const raw = String(item?.raw || '')
  if (TOOL_OR_WEAPON_RE.test(name)) return 'tool'
  if (ORE_GEM_RE.test(name)) return 'ore_gem'
  if (BUILDING_MAT_RE.test(name)) return 'building'
  if (SEED_CROP_RE.test(name) || /\[种子/.test(raw)) return 'seed_crop'
  if (/\[可食用/.test(raw)) return 'food'
  return 'misc'
}

export function parseExistingChestCoords(text) {
  const s = String(text || '')
  if (!s || /还没有放过箱子|^失败[：:]/m.test(s)) return []
  const coords = []
  const seen = new Set()
  const re = /\((\d+)\s*,\s*(\d+)\)/g
  let m
  while ((m = re.exec(s)) !== null) {
    const x = Number(m[1])
    const y = Number(m[2])
    const key = `${x},${y}`
    if (seen.has(key)) continue
    seen.add(key)
    coords.push({ x, y })
  }
  return coords
}

const RESERVED_FARM_TILES = new Set([
  '80,18', '81,18', '82,18', '80,19', '81,19', '82,19', '80,20', '81,20', '82,20',
  '84,19', '85,19', '86,19', '84,20', '85,20', '86,20',
  '87,19', '88,19', '89,19',
])

const PREFERRED_CHEST_TILES = [
  [86, 21], [87, 21], [88, 21], [89, 21],
  [76, 21], [77, 21], [78, 21], [79, 21],
  [86, 22], [87, 22], [88, 22], [89, 22],
  [85, 21], [75, 21], [74, 21],
]

export function pickChestPlacementTiles(layoutText, existingCoords = [], count = 1) {
  const txt = String(layoutText || '')
  const headerM = txt.match(/\((\d+)\s*,\s*(\d+)\)\s*-\s*\((\d+)\s*,\s*(\d+)\)/)
  if (!headerM) return []
  const x1 = Number(headerM[1])
  const emptyTiles = new Set()
  for (const line of txt.split(/\r?\n/)) {
    const rm = line.match(/^\s*(\d+)\s+([.,Cud#BfWTsSIo~=@]+)\s*$/)
    if (!rm) continue
    const y = Number(rm[1])
    const row = rm[2]
    for (let i = 0; i < row.length; i++) {
      if (row[i] === '.') emptyTiles.add(`${x1 + i},${y}`)
    }
  }
  const taken = new Set(existingCoords.map(c => `${c.x},${c.y}`))
  const picked = []
  for (const [x, y] of PREFERRED_CHEST_TILES) {
    const key = `${x},${y}`
    if (!emptyTiles.has(key) || taken.has(key) || RESERVED_FARM_TILES.has(key)) continue
    picked.push({ x, y })
    taken.add(key)
    if (picked.length >= count) return picked
  }
  for (const key of emptyTiles) {
    if (taken.has(key) || RESERVED_FARM_TILES.has(key)) continue
    const [x, y] = key.split(',').map(Number)
    picked.push({ x, y })
    taken.add(key)
    if (picked.length >= count) break
  }
  return picked
}

export function pickSlotToFreeForChest(parsed) {
  const items = Array.isArray(parsed?.bagItems) ? parsed.bagItems : []
  const candidates = []
  const pathSlot = items.find(it => !/【留着/.test(it.raw) && PATH_TILE_RE.test(it.name) && (it.count || 1) <= 20)
  if (pathSlot) {
    candidates.push({ strategy: 'pave_path', slot: pathSlot.slot, name: pathSlot.name, count: pathSlot.count || 1 })
  }
  const surplus = findSurplusProduceSlotToShip(parsed)
  if (surplus) {
    candidates.push({ strategy: 'ship_surplus', slot: surplus.slot, name: surplus.name, count: surplus.count || 1 })
  }
  const foodStacks = items.filter(it => !/【留着/.test(it.raw) && /\[可食用/.test(it.raw))
  if (foodStacks.length >= 2) {
    const smallFood = foodStacks
      .filter(it => (it.count || 1) <= 2)
      .sort((a, b) => (a.count || 1) - (b.count || 1))[0]
    if (smallFood) {
      candidates.push({ strategy: 'eat_small_food', slot: smallFood.slot, name: smallFood.name, count: smallFood.count || 1 })
    }
  }
  return candidates
}

/**
 * Splits non-tool bag clutter into human-like chest batches.
 * Keeps tools/weapons, explicit `keepItems`, and the single largest edible stack on hand.
 */
export function buildCategoryStoreBatches(parsed, chestCoords = [], keepItems = '') {
  if (!Array.isArray(chestCoords) || chestCoords.length === 0) return []
  const items = Array.isArray(parsed?.bagItems) ? parsed.bagItems : []
  const keepSet = new Set(
    String(keepItems || '')
      .split(/[,，]/)
      .map(s => s.trim())
      .filter(Boolean),
  )
  const foodStacks = items.filter(it => !/【留着/.test(it.raw) && /\[可食用/.test(it.raw))
  const keptFoodSlot = foodStacks.length > 0
    ? [...foodStacks].sort((a, b) => (b.count || 1) - (a.count || 1))[0].slot
    : -1

  const matNames = []
  const miscNames = []
  for (const it of items) {
    const cat = classifyBagItem(it)
    if (cat === 'tool') continue
    if (it.slot === keptFoodSlot) continue
    if (keepSet.has(it.name) || [...keepSet].some(k => k && it.raw.includes(k))) continue
    if (cat === 'building' || cat === 'ore_gem') matNames.push(it.name)
    else miscNames.push(it.name)
  }

  const uniq = arr => [...new Set(arr)]
  if (chestCoords.length >= 2) {
    const out = []
    if (matNames.length) out.push({ label: '建材与矿产箱', chest: chestCoords[0], items: uniq(matNames) })
    if (miscNames.length) out.push({ label: '种子与杂物箱', chest: chestCoords[1], items: uniq(miscNames) })
    return out
  }
  const allNames = uniq([...matNames, ...miscNames])
  return allNames.length ? [{ label: '综合收纳箱', chest: chestCoords[0], items: allNames }] : []
}

export function countItemInBag(parsed, pattern) {
  if (!parsed || !Array.isArray(parsed.bagItems)) return 0
  let total = 0
  for (const it of parsed.bagItems) {
    if (pattern.test(it.name) || pattern.test(it.raw)) total += it.count || 1
  }
  return total
}

/** 与 mod 侧 McpServer.LiveStateMark 必须逐字一致 */
export const LIVE_STATE_MARK = '── 实时状态（以此为准）──'

/**
 * 只取实时正文，丢掉 get_state 头部的持久化缓存（长期笔记/额外要求/闸门状态）。
 * 头部里的数字是旧快照，混进解析会让旧值覆盖实时值（双源并存）。
 */
export function liveStateSection(stateText) {
  const text = String(stateText || '').replace(/\r\n?/g, '\n')
  const at = text.indexOf(LIVE_STATE_MARK)
  if (at >= 0) return text.slice(at + LIVE_STATE_MARK.length).replace(/^\s*\n/, '')
  // 纯正文（没有头部）直接返回，别把第一个 "## 背包" 之前的时间/金钱/体力字段切掉
  if (/^(?:##\s|时间[：:])/.test(text.trimStart())) return text
  // 旧版 mod 还没打标记：头部只放【…】缓存行，正文从第一个 "## " 或 "时间：" 开始
  const m = text.match(/\n(?:##\s|时间[：:])/)
  if (m && m.index > 0) return text.slice(m.index + 1)
  return text
}

export function parseStardewState(stateText) {
  const t = liveStateSection(stateText)
  const dayM = t.match(/(?:时间[：:]\s*)?第\s*(\d+)\s*年\s*(春|夏|秋|冬)\s*(\d+)\s*日/)
  const timeM = t.match(/第\s*\d+\s*年\s*(?:春|夏|秋|冬)\s*\d+\s*日\s+(\d{1,2}):(\d{2})/)
  const goldM = t.match(/金钱[：:]\s*(\d+)\s*g/i)
  const energyM = t.match(/体力[：:]\s*(\d+)\s*\/\s*(\d+)/)
  const hpM = t.match(/(?:生命|HP)[：:]\s*(\d+)\s*\/\s*(\d+)/i)
  const locM = t.match(/地点[：:]\s*([^\s（(]+)/)
  const freeM = t.match(/背包空位[：:]\s*(\d+)/)
  const bagSizeM = t.match(/背包空位[：:]\s*\d+[^\n]*?共\s*(\d+)\s*格/)
  const mailM = t.match(/邮箱里有\s*(\d+)\s*封未读信件/)
  const deepestM = t.match(/最深(?:矿层|层数)[：:]\s*(\d+)/)

  const bagItems = parseBagSection(t)
  const bagBlob = bagItems.map(i => i.raw).join(' ')
  const gearBlob = `${bagBlob} ${t.slice(0, 1200)}`

  const year = dayM ? Number(dayM[1]) : 0
  const season = dayM ? dayM[2] : ''
  const dayOfSeason = dayM ? Number(dayM[3]) : 0
  const day = dayM ? `${year}-${season}-${dayOfSeason}` : ''
  const hour = timeM ? Number(timeM[1]) : 0
  const minute = timeM ? Number(timeM[2]) : 0
  const energy = energyM ? Number(energyM[1]) : 0
  const energyMax = energyM ? Math.max(1, Number(energyM[2])) : 270
  const freeSlots = freeM ? Number(freeM[1]) : 99
  const location = locM ? locM[1] : ''
  const inMine = /UndergroundMine|MineShaft|SkullCave|矿洞|骷髅洞穴/.test(location) || /矿洞第\s*\d+\s*层/.test(t)

  const weakWeaponMatch = gearBlob.match(WEAK_WEAPON_RE)
  const strongWeaponMatch = gearBlob.match(STRONG_WEAPON_RE)

  return {
    day,
    year,
    season,
    dayOfSeason,
    hour,
    minute,
    timeStr: timeM ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : '',
    gold: goldM ? Number(goldM[1]) : 0,
    energy,
    energyMax,
    energyPct: energyM ? energy / energyMax : 1,
    hp: hpM ? Number(hpM[1]) : 100,
    hpMax: hpM ? Number(hpM[2]) : 100,
    location,
    raining: /天气[：:]\s*(下雨|雷雨)/.test(t),
    freeSlots,
    bagSize: bagSizeM ? Number(bagSizeM[1]) : 12,
    unreadMail: mailM ? Number(mailM[1]) : 0,
    mailboxCoords: parseMailboxCoords(t),
    inMine,
    deepestMineFloor: deepestM ? Number(deepestM[1]) : 0,
    bagItems,
    trashCount: (bagBlob.match(TRASH_RE) || []).length,
    fishCount: (bagBlob.match(FISH_RE) || []).length,
    hasPickaxe: /十字镐/.test(bagBlob),
    hasAxe: /斧头/.test(bagBlob),
    hasFishingRod: /鱼竿|玻璃纤维棒|训练用/.test(bagBlob),
    hasMilkPail: /挤奶桶/.test(bagBlob),
    hasStrongWeapon: Boolean(strongWeaponMatch),
    weakWeapon: weakWeaponMatch ? weakWeaponMatch[0] : '',
    ingots: {
      copper: countItemInBag({ bagItems }, /^铜锭$/),
      iron: countItemInBag({ bagItems }, /^铁锭$/),
      gold: countItemInBag({ bagItems }, /^金锭$/),
      iridium: countItemInBag({ bagItems }, /^铱锭$/),
      refinedQuartz: countItemInBag({ bagItems }, /^精炼石英$/),
    },
    ores: {
      copper: countItemInBag({ bagItems }, /^铜矿石$/),
      iron: countItemInBag({ bagItems }, /^铁矿石$/),
      gold: countItemInBag({ bagItems }, /^金矿石$/),
      coal: countItemInBag({ bagItems }, /^煤炭$/),
    },
    rawText: t,
  }
}

export function parseMailboxCoords(stateText) {
  const m = String(stateText || '').match(/邮箱在\s*Farm\s*的\s*\((\d+)\s*,\s*(\d+)\)/)
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null
}

/**
 * Checks whether the shared board reports a festival or birthday occurring TODAY
 * (ignores upcoming headers like "近期节日" / "近期生日" / "3 天后").
 */
export function hasTodayFestivalOrBirthday(boardText) {
  const lines = String(boardText || '').split('\n')
  return lines.some(l => /今天是[^\n]*节|今天就?有[^\n]*(?:节日|生日)|(?:^|[\s·:：])今天[^\n]*(?:节日|生日|过生日)|节日(?:开始|进行中)|Festival\s+today|Birthday\s+today/i.test(l))
}

export function parseCharMap(text) {
  const lines = String(text || '').split('\n')
  const head = lines.findIndex(l => l.includes('文字地图') && l.includes('左上角坐标'))
  if (head < 0) return null
  const m = /左上角坐标=\((\d+)\s*,\s*(\d+)\)/.exec(lines[head])
  if (!m) return null
  const ox = Number(m[1])
  const rows = []
  for (let i = head + 1; i < lines.length; i++) {
    const mm = /^\s{0,4}(\d+)\s(\S.*)$/.exec(lines[i])
    if (!mm) { if (rows.length) break; continue }
    rows.push({ y: Number(mm[1]), row: mm[2].replace(/\s+$/, '') })
  }
  return rows.length ? { ox, rows } : null
}

export function findWaterSpot(stateText) {
  const map = parseCharMap(stateText)
  if (!map) return null
  const at = (x, y) => {
    const r = map.rows.find(v => v.y === y)
    const i = x - map.ox
    return r && i >= 0 && i < r.row.length ? r.row[i] : ''
  }
  let player = null
  for (const r of map.rows) {
    const i = r.row.indexOf('@')
    if (i >= 0) player = { x: map.ox + i, y: r.y }
  }
  let best = null
  for (const r of map.rows) {
    for (let i = 0; i < r.row.length; i++) {
      if (r.row[i] !== '~') continue
      const wx = map.ox + i
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const nx = wx + dx
        const ny = r.y + dy
        if (!WALKABLE_TILES.has(at(nx, ny))) continue
        const d = player ? Math.abs(nx - player.x) + Math.abs(ny - player.y) : 0
        if (!best || d < best.d) best = { x: nx, y: ny, d }
      }
    }
  }
  return best ? { x: best.x, y: best.y } : null
}

function parseItemIndexCounts(indexText, wantedNames) {
  const counts = {}
  const lines = String(indexText || '').split('\n')
  for (const name of wantedNames) {
    const boundaryRe = new RegExp(`(^|[\\s\\-•：:，,（(])${escapeRegExp(name)}(?=$|[\\s：:，,）)x×])`)
    let bag = 0
    let chest = 0
    let explicitTotal = 0
    let firstChest = null
    for (const line of lines) {
      if (!boundaryRe.test(line)) continue
      const bM = line.match(/背包[^0-9]*(\d+)/)
      if (bM) bag = Math.max(bag, Number(bM[1]))
      // Prefer real chest stack counts after coordinates: "箱子：Farm(75,21) 2个；Farm(76,21) 3个"
      const chestSection = line.split(/箱子[：:]/)[1]
      if (chestSection) {
        const chestMatches = [...chestSection.matchAll(/([A-Za-z_]+)\s*\(\s*\d+\s*,\s*\d+\s*\)\s*(\d+)\s*个/g)]
        if (chestMatches.length > 0) {
          let sum = 0
          for (const cm of chestMatches) {
            sum += Number(cm[2])
            if (!firstChest) firstChest = cm[1]
          }
          chest = Math.max(chest, sum)
        } else {
          // Strip Location(x,y) before fallback number match so coordinates never masquerade as counts.
          const stripped = chestSection.replace(/[A-Za-z_]+\s*\(\s*\d+\s*,\s*\d+\s*\)/g, '')
          const cM = stripped.match(/(\d+)\s*个|(\d+)/)
          if (cM) chest = Math.max(chest, Number(cM[1] || cM[2]))
        }
      } else {
        const cM = line.match(/箱子[^0-9(]*(\d+)/)
        if (cM) chest = Math.max(chest, Number(cM[1]))
      }
      const totM = line.match(/(?:总计|合计|一共|共有|共)\s*[:：]?\s*(\d+)/)
      if (totM) explicitTotal = Math.max(explicitTotal, Number(totM[1]))
      if (!bM && !chestSection && !totM) {
        const gen = line.match(/(?:x|×)\s*(\d+)/i)
        if (gen) chest += Number(gen[1])
      }
      const locM = line.match(/\(([A-Za-z_]+)\s*[:：]?\s*\(?\d+,\s*\d+\)?/)
      if (locM && !firstChest) firstChest = locM[1]
    }
    const inferredChest = explicitTotal > 0 ? Math.max(chest, explicitTotal - bag) : chest
    const total = Math.max(explicitTotal, bag + inferredChest)
    counts[name] = { bag, chest: inferredChest, total, firstChest }
  }
  return counts
}

async function drainCutsceneDialogue(callTool, maxSteps = 10) {
  for (let i = 0; i < maxSteps; i++) {
    const d = await callTool('dialogue', {})
    const dt = String(d?.text || '')
    if (d?.isError || /没有(?:对话|剧情|可点)|失败[：:]/.test(dt)) break
  }
  await callTool('close_menu', {})
}

function inferMineStartLevel(targetItem = '') {
  const target = String(targetItem || '')
  if (/火石英|黄金|金矿|金锭/.test(target)) return 80
  if (/铁矿|铁锭/.test(target)) return 40
  if (/煤|煤炭/.test(target)) return 45
  return null
}

function inferShopForAction({ location, item, building, animal, action }) {
  if (location && SHOP_SCHEDULE[location]) return location
  if (action === 'build' || action === 'upgrade_house' || building) return 'ScienceHouse'
  if (action === 'buy_animal' || animal || /挤奶桶|剪刀|干草|加热器/.test(String(item || ''))) return 'AnimalShop'
  if (/剑|刀|棒|匕首|鞋|靴|戒指/.test(String(item || ''))) return 'AdventureGuild'
  if (/鱼竿|诱饵|浮标/.test(String(item || ''))) return 'FishShop'
  if (/矿石|煤/.test(String(item || ''))) return 'Blacksmith'
  return 'SeedShop'
}

// ---------------------------------------------------------------------------
// Zero-cost Synchronous Cockpit Candidate Evaluator
// ---------------------------------------------------------------------------

/**
 * Generates an authoritative precheck readiness table from live state + board
 * so the LLM dispatcher picks the best feasible FSM instead of guessing.
 */
export function evaluateFsmCandidates(parsed, opts = {}) {
  const {
    morningDoneToday = false,
    milkPailNeeded = false,
    hayNeeded = false,
    scarecrowPlaced = false,
    scarecrowRecipeLocked = false,
    boardText = '',
    reorgDoneToday = false,
  } = opts
  const rows = []
  const h = parsed.hour || 6
  const dayOfWeek = parsed.dayOfSeason ? ((parsed.dayOfSeason - 1) % 7) + 1 : 0 // 1=Mon..7=Sun

  // 1. Ship & tidy
  if (parsed.freeSlots <= 3) {
    rows.push(`- fsm_ship_and_tidy: [URGENT_READY] 背包仅剩 ${parsed.freeSlots} 格（必须先出货/存箱）`)
  } else if (parsed.trashCount > 0 || parsed.fishCount >= 4 || parsed.freeSlots <= 6) {
    rows.push(`- fsm_ship_and_tidy: [READY] 垃圾=${parsed.trashCount}/鱼=${parsed.fishCount}/空位=${parsed.freeSlots}`)
  } else {
    rows.push(`- fsm_ship_and_tidy: [OPTIONAL] 背包宽裕(${parsed.freeSlots}空位)`)
  }

  // 2. Morning chores
  if (morningDoneToday) {
    rows.push(`- fsm_morning_chores: [DONE_TODAY] 今日自动晨间已跑完（收获/浇水/照料动物）`)
  } else {
    rows.push(`- fsm_morning_chores: [READY] 收获+浇水+照料动物`)
  }

  // 3. Farm plot / construction / scarecrow
  if (h >= 22) {
    rows.push(`- fsm_farm_plot: [LATE] 时间已晚(${parsed.timeStr})，不宜大施工`)
  } else if (!scarecrowPlaced && !scarecrowRecipeLocked && parsed.season && parsed.season !== '冬') {
    rows.push(`- fsm_farm_plot: [PRIORITY_READY] 尚无稻草人标记，可用 mode="craft_scarecrow" 或推进分区清地/建田/铺路${reorgDoneToday ? '' : '（今日尚未施工）'}`)
  } else {
    const scLockNote = scarecrowRecipeLocked ? '（稻草人配方待耕种1级解锁，暂缓 craft_scarecrow）' : ''
    rows.push(`- fsm_farm_plot: [READY] 体力=${parsed.energy}/${parsed.energyMax}${reorgDoneToday ? '' : ' · 今日尚未做布局施工'}${scLockNote}`)
  }

  // 4. Sprinkler upgrade
  const hasSprinklerMats = (parsed.ingots?.iron >= 1 && parsed.ingots?.gold >= 1 && parsed.ingots?.refinedQuartz >= 1)
    || (parsed.ores?.iron >= 5 && parsed.ores?.gold >= 5)
    || /洒水器|Sprinkler/i.test(parsed.rawText || '')
  if (h >= 22) {
    rows.push(`- fsm_sprinkler_upgrade: [LATE] 时间过晚`)
  } else if (!hasSprinklerMats) {
    rows.push(`- fsm_sprinkler_upgrade: [LOW_MATS] 背包未检测到洒水器或铁/金锭，先下矿炼锭再升级`)
  } else {
    rows.push(`- fsm_sprinkler_upgrade: [READY] 可体检网格/回收旧款/按网格铺优质(3x3)或铱(5x5)洒水器`)
  }

  // 5. Smelt & machines
  const hasOre = parsed.ores.copper >= 5 || parsed.ores.iron >= 5 || parsed.ores.gold >= 5
  rows.push(`- fsm_smelt_and_machines: [${hasOre ? 'PRIORITY_READY' : 'READY'}] 收机器成品/装熔炉(背包矿:${parsed.ores.copper}铜/${parsed.ores.iron}铁/${parsed.ores.gold}金/${parsed.ores.coal}煤)/整理成排`)

  // 6. Tool upgrade
  const clintOpen = h >= 9 && h < 16
  if (!clintOpen) {
    rows.push(`- fsm_upgrade_tool: [SHOP_CLOSED] 铁匠铺仅 09:00-16:00 营业（当前 ${parsed.timeStr || `${h}:00`}）`)
  } else if (parsed.gold < 2000) {
    rows.push(`- fsm_upgrade_tool: [LOW_GOLD] 至少需 2000g（当前 ${parsed.gold}g），先 ship/钓鱼/下矿赚钱`)
  } else {
    rows.push(`- fsm_upgrade_tool: [CHECKABLE] 铁匠铺营业中 · 金币=${parsed.gold}g · 背包锭(铜${parsed.ingots.copper}/铁${parsed.ingots.iron}/金${parsed.ingots.gold})（自动校验箱内锭+5锭要求）`)
  }

  // 7. Mine expedition
  if (!parsed.hasPickaxe) {
    rows.push(`- fsm_mine_expedition: [BLOCKED] 背包未检测到十字镐`)
  } else if (parsed.freeSlots < 8 && !parsed.inMine) {
    rows.push(`- fsm_mine_expedition: [WAIT_BAG_SPACE] 下矿前需>=8空位（当前${parsed.freeSlots}，会先自动清包，不够则停）`)
  } else if (parsed.energy < MINE_MIN_ENERGY) {
    rows.push(`- fsm_mine_expedition: [LOW_ENERGY] 体力仅 ${parsed.energy}，先吃补给或钓鱼/睡觉`)
  } else {
    const wNote = parsed.hasStrongWeapon
      ? '武器良好'
      : (parsed.weakWeapon && parsed.gold >= 1500 ? `警告:${parsed.weakWeapon}偏弱，建议买新剑` : '基础武器')
    rows.push(`- fsm_mine_expedition: [READY] 空位=${parsed.freeSlots} 体力=${parsed.energy} ${wNote}`)
  }

  // 8. Shop & build
  const buyPailHint = milkPailNeeded ? ' · ★缺挤奶桶(Marnie 1000g, 09:00-16:00)' : ''
  const buyHayHint = hayNeeded ? ' · ★缺干草(Marnie 50g/份, 09:00-16:00)' : ''
  const dayShopClosedNote = dayOfWeek === 3 ? '（提示：周三皮埃尔杂货店休）' : dayOfWeek === 2 ? '（提示：周二木匠铺休）' : ''
  rows.push(`- fsm_shop_and_build: [CONDITIONAL] 买种子/动物/挤奶桶/雇Robin建建筑${buyPailHint}${buyHayHint}${dayShopClosedNote}`)

  // 9. Forage & CC
  rows.push(`- fsm_forage_and_cc: [${h < 22 ? 'READY' : 'LATE'}] 顺手野外采集+捐社区中心收集包+捐博物馆+砸晶球`)

  // 10. Fishing
  if (!parsed.hasFishingRod && parsed.unreadMail > 0) {
    const mc = parsed.mailboxCoords ? `(${parsed.mailboxCoords.x},${parsed.mailboxCoords.y})` : '邮箱'
    rows.push(`- fsm_fishing: [READY_READ_MAIL] 背包无鱼竿，但邮箱有 ${parsed.unreadMail} 封未读信，调用后自动前往 Farm ${mc} 读信领竿`)
  } else if (!parsed.hasFishingRod) {
    rows.push(`- fsm_fishing: [BLOCKED] 背包无鱼竿`)
  } else if (parsed.energy < FISH_MIN_ENERGY) {
    rows.push(`- fsm_fishing: [LOW_ENERGY] 体力=${parsed.energy}`)
  } else {
    rows.push(`- fsm_fishing: [READY] 寻岸边连钓（建议空位>=4，当前${parsed.freeSlots}）`)
  }

  // 11. Social & festival
  const hasFestOrBday = hasTodayFestivalOrBirthday(boardText)
  rows.push(`- fsm_social_and_festival: [${hasFestOrBday ? 'PRIORITY_READY' : 'OPTIONAL'}] ${hasFestOrBday ? '共享板提示今日有节日/生日！' : '送礼（每日每人限1次）/参节'}`)

  // 12. End day sleep
  if (h >= 22 || (h >= 19 && parsed.energyPct <= 0.18)) {
    rows.push(`- fsm_end_day_sleep: [SUGGESTED] 时辰(${parsed.timeStr})或体力(${parsed.energy}/${parsed.energyMax})适合出货存箱结算睡觉`)
  } else if (h < 18 && parsed.energyPct > 0.35) {
    rows.push(`- fsm_end_day_sleep: [DEFERRED] 才 ${parsed.timeStr || `${h}:00`} 且体力充足(${parsed.energy}/${parsed.energyMax})，别浪费白天`)
  } else {
    rows.push(`- fsm_end_day_sleep: [READY] 今日收尾睡觉`)
  }

  return rows.join('\n')
}

// ---------------------------------------------------------------------------
// OpenAI Tool Schemas exposed in FSM Dispatcher Mode
// ---------------------------------------------------------------------------

export const FSM_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'fsm_morning_chores',
      description: '【FSM】早晨例行闭环：清包→回农场→收成熟作物→晴天浇水→照料动物。若缺挤奶桶或干草返回精准缺口代码。',
      parameters: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: '即使当日已自动跑过晨间也强制再检查执行一次' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_ship_and_tidy',
      description: '【FSM】变现清包与建箱整理闭环：先 ship_haul 出货并扔钓鱼垃圾→再 auto_store/分类存箱。无箱子或箱满且木材>=50 时，会自动先腾 1 格（优先铺木头小径，其次出货富余农产品，最后吃小堆食物）、craft 宝箱、挑选农舍旁非阻挡空位摆放并分类收纳。',
      parameters: {
        type: 'object',
        properties: {
          dry_run: { type: 'boolean', description: '仅预览将出货什么而不真丢进箱' },
          keep_items: { type: 'string', description: '逗号分隔保留在背包的物品名' },
          craft_chest_if_full: { type: 'boolean', description: '无箱子或箱子全满时是否用50木材做宝箱摆放并重存，默认 true' },
          deep_tidy: { type: 'boolean', description: '有箱子时是否保留工具+最大一份口粮、将其余建材/种子/杂物全部按类别存箱，默认 true' },
          organize: { type: 'boolean', description: 'true 时若只有 1 个箱子且木材>=50，再建第 2 个箱子做「建材矿产 / 种子杂物」双箱分类；默认 false' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_farm_plot',
      description: '【FSM】农场施工与种植闭环：按 LIVE 布局清障(master_clear)、开垦铺洒水器播种(build_plot)、修整铺路(pave_path)、单独播种(plant_only)或补稻草人(craft_scarecrow)，带前后验收 diff。',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['master_clear', 'build_plot', 'pave_path', 'plant_only', 'craft_scarecrow'],
            description: '施工子模式',
          },
          x1: { type: 'number' },
          y1: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' },
          x: { type: 'number', description: 'craft_scarecrow 放置目标 x（必填才能自动摆放）' },
          y: { type: 'number', description: 'craft_scarecrow 放置目标 y（必填才能自动摆放）' },
          crop: { type: 'string', description: '作物中文名或 mixed' },
          seed: { type: 'string', description: '明确种子名，如 土豆种子' },
          include_trees: { type: 'boolean', description: 'master_clear 时是否砍树（默认 true，开垦/清田请保持 true；底层会保护带采集器的树）' },
          sprinklers: { type: 'boolean', description: 'build_plot 时是否自动摆洒水器，默认 true' },
          max_seed: { type: 'number' },
        },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_sprinkler_upgrade',
      description: '【FSM】洒水器网格升级闭环：体检农田→按 plan_sprinkler_grid 算最优网格→可选回收重叠普通款→校验/取锭合成优质或铱洒水器→一键铺放并验收手浇减少量。',
      parameters: {
        type: 'object',
        properties: {
          tier: { type: 'string', enum: ['quality', 'iridium'], description: '目标洒水器档位，默认 quality' },
          recycle_overlap: { type: 'boolean', description: '是否先回收重叠/低效的普通洒水器，默认 false' },
          auto_craft: { type: 'boolean', description: '材料够时是否自动合成对应洒水器，默认 true' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_smelt_and_machines',
      description: '【FSM】机器与冶炼闭环：cycle(收产物→取矿熔炼→装加工机)、smelt(仅检验5矿+1煤后熔炼)、rearrange(把被围死/零散机器重摆成排)、tappers(做并装树液采集器)。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['cycle', 'smelt', 'rearrange', 'tappers'], description: '默认 cycle' },
          x1: { type: 'number' },
          y1: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' },
          x: { type: 'number', description: 'craft_scarecrow 放置目标 x（必填才能自动摆放）' },
          y: { type: 'number', description: 'craft_scarecrow 放置目标 y（必填才能自动摆放）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_upgrade_tool',
      description: '【FSM】铁匠铺工具升级闭环：严格预检 Clint 营业时间(9-16)、当前工具等级、5个对应锭(箱里有会自动先取)与金币；缺任何一项立刻停并报精确差额。',
      parameters: {
        type: 'object',
        properties: {
          tool: {
            type: 'string',
            enum: ['pickaxe', 'axe', 'watering_can', 'hoe', 'trash_can'],
            description: '要升级的工具',
          },
        },
        required: ['tool'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_mine_expedition',
      description: '【FSM】下矿采集与战斗闭环：严格预检空位(不足先自动清包，仍<8拦截)、mine_prep(武器+镐)、按目标矿产选电梯起始层(铁40/煤45/金80)，安全推矿并返回收益摘要。',
      parameters: {
        type: 'object',
        properties: {
          target_item: { type: 'string', description: '目标物如 铁矿石/金矿石/火石英/煤炭/石头' },
          start_level: { type: 'number', description: '指定起始电梯层(可省，由 target_item 自动推)' },
          levels: { type: 'number', description: '本趟推进层数 1~5，默认 5' },
          buy_weapon_if_needed: { type: 'boolean', description: '持弱剑且钱>=1500且公会开门时先顺路买剑' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_shop_and_build',
      description: '【FSM】商店采购与建房闭环：严格预检营业时间、包内材料(build自动先取箱)、金币与空位，绝不闭门撞墙；支持买种子/挤奶桶/动物/找Robin建建筑。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['buy', 'build', 'buy_animal', 'upgrade_house'] },
          location: { type: 'string', description: '商店地图名如 SeedShop/AnimalShop/ScienceHouse/Blacksmith/AdventureGuild/FishShop' },
          item: { type: 'string', description: '购买物品名如 防风草种子/挤奶桶' },
          count: { type: 'number', description: '购买数量，默认 1' },
          building: { type: 'string', description: 'build 建筑名如 Silo/Coop/Barn' },
          animal: { type: 'string', description: 'buy_animal 动物名如 Chicken/Cow' },
          materials: { type: 'string', description: 'build 需预取的逗号分隔材料如 木材,石头,粘土,铜锭' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_forage_and_cc',
      description: '【FSM】采集与收集包闭环：野外拾荒(forage_and_donate)、自动把包/箱已有收集物捐社区中心(donate_bundles)、捐博物馆(donate_museum)或铁匠砸晶球(crack_geodes)。',
      parameters: {
        type: 'object',
        properties: {
          focus: { type: 'string', enum: ['all', 'forage', 'bundles', 'museum', 'geodes'], description: '默认 all' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_fishing',
      description: '【FSM】钓鱼闭环：预检鱼竿/体力/空位→去目标水边自动寻岸位抛竿连钓→可选顺手 ship_haul 变现清垃圾。',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string', enum: ['Beach', 'Mountain', 'Forest', 'Town'] },
          casts: { type: 'number', description: '抛竿次数 1~10，默认 5' },
          ship_after: { type: 'boolean', description: '钓完若包快满是否自动出货清包，默认 true' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_social_and_festival',
      description: '【FSM】社交与节日闭环：查礼物与日历→参加当日节日或按「每人每天限1次」规则送礼，杜绝重复送同一人刷失败。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['auto', 'festival', 'gift'], description: '默认 auto' },
          npc: { type: 'string', description: 'gift 时指定村民名' },
          item: { type: 'string', description: 'gift 时指定礼物物品名' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fsm_end_day_sleep',
      description: '【FSM】每日收尾就寝闭环：白天活力足时拦截防浪费→夜里或低体力时自动出货+存箱/daily_settle+回屋睡觉推进新一天。',
      parameters: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: '强制结算就寝（忽略白天时间防呆）' },
        },
      },
    },
  },
]

export const FSM_TOOL_NAMES = new Set(FSM_TOOLS.map(t => t.function.name))

// ---------------------------------------------------------------------------
// Telemetry & formatting helper
// ---------------------------------------------------------------------------

function makeFsmResult({ fsm, status, code, summary, details = [], missing = null, nextSuggestedFsm = null, beforeAfter = null, stepsCount = 0 }) {
  return {
    fsm,
    status,
    code,
    summary,
    details,
    missing,
    nextSuggestedFsm,
    beforeAfter,
    stepsCount,
    isError: status === FSM_STATUS.PRECHECK_FAIL || status === FSM_STATUS.BLOCKED,
    toText() {
      const lines = [`[FSM:${fsm}] status=${status} code=${code}`, `摘要：${summary}`]
      if (missing) lines.push(`缺口/条件：${typeof missing === 'string' ? missing : JSON.stringify(missing)}`)
      if (beforeAfter) lines.push(`前后对照：${beforeAfter}`)
      if (nextSuggestedFsm) lines.push(`建议下一步：调用 ${nextSuggestedFsm}`)
      if (details.length) lines.push(`轨迹(${details.length}步)：\n- ${details.slice(-8).join('\n- ')}`)
      return lines.join('\n')
    },
  }
}

export function appendFsmTrace(boardDir, entry) {
  if (!boardDir) return
  try {
    appendRotatingJsonl(join(boardDir, 'fsm-trace.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...entry }))
  } catch { /* best effort telemetry */ }
}

// ---------------------------------------------------------------------------
// Execution runtime
// ---------------------------------------------------------------------------

/** 只读状态类工具：正文里的「失败：」是数据，不是本次调用失败。 */
const STATE_ONLY_TOOLS = new Set([
  'get_state', 'get_guide', 'get_board', 'get_farm_layout', 'get_monsters',
  'item_index', 'list_chests', 'queue_status', 'goals_list', 'plan_sprinkler_grid',
])

/**
 * Executes a single closed-loop FSM skill using `ctx.callTool(name, args)`.
 * Guaranteed pattern: precheck -> execute -> postcheck.
 */
export async function runFsmSkill(name, args = {}, ctx = {}) {
  const startedAt = Date.now()
  const steps = []
  let stepsCount = 0
  const callTool = async (toolName, toolArgs = {}) => {
    stepsCount++
    const out = await ctx.callTool(toolName, toolArgs)
    const text = String(out?.text || '')
    // 只读状态类工具不按正文判错：笔记里写过「失败：…」不该让每次读状态都变成失败（曾导致 72% BLOCKED）
    const isError = Boolean(out?.isError
      || (!STATE_ONLY_TOOLS.has(toolName) && /^⛔|^❌|^失败[：:]/.test(text.slice(0, 80).trimStart())))
    const argPreview = Object.keys(toolArgs).length ? `(${JSON.stringify(toolArgs).slice(0, 70)})` : ''
    steps.push(`${toolName}${argPreview} => ${isError ? '[ERR] ' : ''}${text.replace(/\s+/g, ' ').slice(0, 120)}`)
    return { text, isError, raw: out }
  }

  const finish = (payload) => {
    const res = makeFsmResult({ fsm: name, stepsCount, ...payload })
    appendFsmTrace(ctx.boardDir, {
      turn: ctx.turn ?? null,
      day: ctx.day || '',
      hour: ctx.hour ?? null,
      fsm: name,
      args,
      status: res.status,
      code: res.code,
      stepsCount,
      durationMs: Date.now() - startedAt,
      nextSuggestedFsm: res.nextSuggestedFsm,
    })
    return {
      text: res.toText(),
      isError: res.isError,
      fsmResult: res,
    }
  }

  try {
    const st0 = await callTool('get_state', {})
    if (st0.isError) {
      return finish({
        status: FSM_STATUS.BLOCKED,
        code: 'STATE_UNAVAILABLE',
        summary: `无法读取当前游戏状态：${st0.text.slice(0, 140)}`,
        details: steps,
      })
    }
    const s0 = parseStardewState(st0.text)

    // 1. fsm_morning_chores
    if (name === 'fsm_morning_chores') {
      if (ctx.morningDoneToday && !args.force) {
        return finish({
          status: FSM_STATUS.DONE,
          code: 'ALREADY_DONE_TODAY',
          summary: '今日早晨例行已由本地流程跑完（收获/浇水/照料动物），无需重复，可直接推进建设/下矿/收集包。',
          details: steps,
        })
      }
      if (s0.freeSlots <= 2) {
        await callTool('ship_haul', { dry_run: false })
        const re = await callTool('get_state', {})
        if (parseStardewState(re.text).freeSlots <= 2) await callTool('auto_store', {})
      }
      if (s0.location && s0.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
      // Auto-read unread mailbox letters (up to 3/morning) so Willy's rod, recipes, and quests aren't missed.
      let mailReadCount = 0
      if (s0.unreadMail > 0 && !args.skip_mail) {
        const mb = s0.mailboxCoords || { x: 68, y: 16 }
        const toRead = Math.min(3, s0.unreadMail)
        for (let i = 0; i < toRead; i++) {
          const mr = await callTool('interact', { x: mb.x, y: mb.y })
          if (mr.isError) break
          if (/对话框|LetterViewer|菜单|当前界面/.test(mr.text)) {
            await callTool('dialogue', {})
            await callTool('close_menu', {})
          }
          mailReadCount++
        }
      }
      await callTool('harvest_crops', {})
      if (!s0.raining) await callTool('water_crops', {})
      const care = await callTool('care_animals', { door: s0.raining ? 'close' : 'open' })
      if (/需要挤奶桶/.test(care.text)) {
        ctx.onMilkPailNeeded?.()
        return finish({
          status: FSM_STATUS.DONE,
          code: 'MISSING_MILK_PAIL',
          summary: '收获/浇水完成；动物线因缺少挤奶桶暂跳过（已标记持久缺口，无需重跑晨间，稍后用 fsm_shop_and_build 去 Marnie 买 1000g）。',
          missing: { item: '挤奶桶', shop: 'AnimalShop', price: 1000 },
          nextSuggestedFsm: 'fsm_shop_and_build',
          details: steps,
        })
      }
      if (/干草都不够|食槽没喂满/.test(care.text)) {
        const idx = await callTool('item_index', { items: '干草' })
        const hayInfo = parseItemIndexCounts(idx.text, ['干草'])['干草']
        if (hayInfo.chest > 0) {
          await callTool('take_items', { items: '干草' })
          await callTool('care_animals', { door: s0.raining ? 'close' : 'open' })
          ctx.onHayObtained?.()
        } else {
          ctx.onHayNeeded?.()
          return finish({
            status: FSM_STATUS.DONE,
            code: 'NEED_HAY',
            summary: '收获/浇水完成；动物因筒仓与箱子干草均不足暂跳过（已标记持久缺口，无需重跑晨间，可先割草或用 fsm_shop_and_build 去 Marnie 买干草）。',
            missing: { item: '干草', shop: 'AnimalShop' },
            nextSuggestedFsm: 'fsm_shop_and_build',
            details: steps,
          })
        }
      } else {
        ctx.onHayObtained?.()
      }
      const st1 = await callTool('get_state', {})
      const s1 = parseStardewState(st1.text)
      if (s1.freeSlots <= 4) await callTool('ship_haul', { dry_run: false })
      return finish({
        status: FSM_STATUS.DONE,
        code: 'MORNING_COMPLETE',
        summary: `早晨例行完成（${s0.raining ? '雨天免浇水' : '已浇水'}，作物+动物处理完毕${mailReadCount > 0 ? `，已读信 ${mailReadCount} 封` : ''}）。`,
        beforeAfter: `空位 ${s0.freeSlots} -> ${s1.freeSlots}，体力 ${s0.energy} -> ${s1.energy}`,
        details: steps,
      })
    }

    // 2. fsm_ship_and_tidy
    if (name === 'fsm_ship_and_tidy') {
      const ship = await callTool('ship_haul', { dry_run: Boolean(args.dry_run) })
      let chestPlacedNow = 0
      const placeChestFromBag = async (reasonLabel, curStateRef) => {
        if (curStateRef.location && curStateRef.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
        const existingList = await callTool('list_chests', {})
        const existingCoords = parseExistingChestCoords(existingList.text)
        const existingSet = new Set(existingCoords.map(c => `${c.x},${c.y}`))
        let targets = []
        // Prefer dynamic map-agnostic chestTiles from farm_anchors (works on Riverland/Forest/Beach/Meadowlands).
        try {
          const anc = await callTool('farm_anchors', {})
          const parsedAnc = parseAnchorsJson(anc.text)
          if (parsedAnc?.chestTiles?.length) {
            targets = parsedAnc.chestTiles.filter(pt => !existingSet.has(`${pt.x},${pt.y}`))
          }
        } catch { /* fallback below */ }
        if (targets.length === 0) {
          const layout = await callTool('get_farm_layout', { x1: 72, y1: 17, x2: 89, y2: 23 })
          targets = pickChestPlacementTiles(layout.text, existingCoords, 6)
        }
        let placed = false
        for (const pt of targets) {
          const pl = await callTool('place_item', { item: '宝箱', x: pt.x, y: pt.y })
          if (!pl.isError) {
            placed = true
            chestPlacedNow++
            steps.push(`[chest_placed] ${reasonLabel} => (${pt.x},${pt.y})`)
            break
          }
        }
        if (!placed && targets.length === 0) {
          const fallbackPl = await callTool('place_item', { item: '宝箱', x: 86, y: 21 })
          if (!fallbackPl.isError) {
            placed = true
            chestPlacedNow++
            steps.push(`[chest_placed] ${reasonLabel} => (86,21)`)
          }
        }
        return placed
      }
      const craftAndPlaceChest = async (reasonLabel) => {
        let curState = parseStardewState((await callTool('get_state', {})).text)
        // If already carrying a Chest in bag, place it directly instead of crafting another one!
        if (countItemInBag(curState, /^(?:宝箱|Chest)$/) > 0) {
          const placedExisting = await placeChestFromBag(`${reasonLabel}_from_bag`, curState)
          return { ok: placedExisting, code: placedExisting ? 'CHEST_PLACED' : 'PLACE_FAILED', woodTotal: 0 }
        }
        const idx = await callTool('item_index', { items: '木材' })
        const wood = parseItemIndexCounts(idx.text, ['木材'])['木材']
        if (wood.total < 50) {
          return { ok: false, code: 'NO_WOOD', woodTotal: wood.total }
        }
        if (wood.bag < 50 && wood.chest > 0) await callTool('take_items', { items: '木材' })
        curState = parseStardewState((await callTool('get_state', {})).text)
        if (curState.freeSlots < 1) {
          const candidates = pickSlotToFreeForChest(curState)
          for (const cand of candidates) {
            if (cand.strategy === 'pave_path') {
              if (curState.location && curState.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
              await callTool('pave_rect', { x1: 76, y1: 21, x2: 84, y2: 21, width: 1, path_item: cand.name })
            } else if (cand.strategy === 'ship_surplus') {
              await callTool('ship_items', { item: String(cand.slot), count: cand.count })
            } else if (cand.strategy === 'eat_small_food') {
              for (let i = 0; i < cand.count; i++) {
                const er = await callTool('eat', { item: String(cand.slot) })
                if (er.isError) break
              }
            }
            curState = parseStardewState((await callTool('get_state', {})).text)
            if (curState.freeSlots >= 1) break
          }
          if (curState.freeSlots < 1) {
            return { ok: false, code: 'BAG_FULL_FOR_CRAFT', woodTotal: wood.total }
          }
        }
        const made = await callTool('craft', { recipe: 'Chest', count: 1 })
        if (made.isError) {
          return { ok: false, code: 'CRAFT_FAILED', woodTotal: wood.total, text: made.text }
        }
        const placed = await placeChestFromBag(reasonLabel, curState)
        return { ok: placed, code: placed ? 'CHEST_PLACED' : 'PLACE_FAILED', woodTotal: wood.total }
      }

      if (!args.dry_run) {
        const mid = parseStardewState((await callTool('get_state', {})).text)
        if (mid.freeSlots <= 6 || args.keep_items || args.organize) {
          // Proactively place a Chest already sitting in the bag when no chest exists on the farm yet!
          if (countItemInBag(mid, /^(?:宝箱|Chest)$/) > 0) {
            const existingBefore = await callTool('list_chests', {})
            if (parseExistingChestCoords(existingBefore.text).length === 0) {
              await placeChestFromBag('bag_chest_first', mid)
            }
          }
          const storeArgs = args.keep_items ? { keep: String(args.keep_items) } : {}
          const stored = await callTool('auto_store', storeArgs)
          if (needsNewChestInStoreText(stored.text) && args.craft_chest_if_full !== false) {
            const chestRes = await craftAndPlaceChest('auto_new_chest')
            if (!chestRes.ok && chestRes.code === 'NO_WOOD') {
              return finish({
                status: FSM_STATUS.PARTIAL,
                code: 'CHEST_FULL_NO_WOOD',
                summary: `已出货，但无可用箱子/箱子全满且缺木材做新箱子（木材=${chestRes.woodTotal}/50）。`,
                missing: { item: '木材', need: 50, have: chestRes.woodTotal },
                nextSuggestedFsm: 'fsm_farm_plot',
                details: steps,
              })
            }
            if (chestRes.ok) {
              await callTool('auto_store', storeArgs)
            }
          }
          if (args.organize && args.craft_chest_if_full !== false) {
            const chestsNow = parseExistingChestCoords((await callTool('list_chests', {})).text)
            if (chestsNow.length === 1) {
              await craftAndPlaceChest('category_chest_2')
            }
          }
          if (args.deep_tidy !== false) {
            const chestsAfter = parseExistingChestCoords((await callTool('list_chests', {})).text)
            if (chestsAfter.length > 0) {
              const curForTidy = parseStardewState((await callTool('get_state', {})).text)
              const batches = buildCategoryStoreBatches(curForTidy, chestsAfter, args.keep_items)
              for (const batch of batches) {
                const sr = await callTool('store_items', { items: batch.items.join(','), x: batch.chest.x, y: batch.chest.y })
                if (!sr.isError) steps.push(`[categorized] ${batch.label}(${batch.chest.x},${batch.chest.y}): ${batch.items.join('、')}`)
              }
            }
          }
        }
      }
      let st1 = await callTool('get_state', {})
      let s1 = parseStardewState(st1.text)
      if (!args.dry_run && s1.freeSlots <= 3) {
        const surplus = findSurplusProduceSlotToShip(s1)
        if (surplus) {
          await callTool('ship_items', { item: String(surplus.slot), count: surplus.count })
          st1 = await callTool('get_state', {})
          s1 = parseStardewState(st1.text)
        }
      }
      if (!args.dry_run && s1.freeSlots <= 0 && s1.freeSlots <= s0.freeSlots) {
        return finish({
          status: FSM_STATUS.PARTIAL,
          code: 'NO_SPACE_FREED',
          summary: `已尝试出货与存箱，但背包仍 0 空位（金币 ${s0.gold}g -> ${s1.gold}g）。检查是否无箱子/缺木材做箱，或手动用 ship_items 出售多余农产品。`,
          beforeAfter: `金币 ${s0.gold}g -> ${s1.gold}g，空位 ${s0.freeSlots} -> ${s1.freeSlots}`,
          details: steps,
        })
      }
      const chestNote = chestPlacedNow > 0 ? `，新建并摆放宝箱 ${chestPlacedNow} 个` : ''
      return finish({
        status: FSM_STATUS.DONE,
        code: args.dry_run ? 'SHIP_PREVIEW' : 'SHIP_AND_TIDY_OK',
        summary: args.dry_run
          ? `出货预览完成：${ship.text.slice(0, 120)}`
          : `变现与分类存箱完成${chestNote}，当前空位 ${s1.freeSlots} 格（释放 ${Math.max(0, s1.freeSlots - s0.freeSlots)} 格）。`,
        beforeAfter: `金币 ${s0.gold}g -> ${s1.gold}g，空位 ${s0.freeSlots} -> ${s1.freeSlots}`,
        details: steps,
      })
    }

    // 3. fsm_farm_plot
    if (name === 'fsm_farm_plot') {
      const mode = String(args.mode || 'master_clear')
      if (s0.energy < 10) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'LOW_ENERGY',
          summary: `体力仅 ${s0.energy}/${s0.energyMax}，无法推进农田施工，先补给或休息。`,
          nextSuggestedFsm: s0.hour >= 19 ? 'fsm_end_day_sleep' : 'fsm_ship_and_tidy',
          details: steps,
        })
      }
      if (s0.location && s0.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
      const beforeLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)

      if (mode === 'craft_scarecrow') {
        const idx = await callTool('item_index', { items: '稻草人,木材,煤炭,纤维' })
        const c = parseItemIndexCounts(idx.text, ['稻草人', '木材', '煤炭', '纤维'])
        if (c['稻草人'].total <= 0) {
          if (c['木材'].total < 50 || c['煤炭'].total < 1 || c['纤维'].total < 20) {
            return finish({
              status: FSM_STATUS.PRECHECK_FAIL,
              code: 'SHORT_SCARECROW_MATS',
              summary: '材料不足以做稻草人（需 木材50+煤炭1+纤维20）。',
              missing: { wood: c['木材'].total, coal: c['煤炭'].total, fiber: c['纤维'].total },
              nextSuggestedFsm: c['煤炭'].total < 1 ? 'fsm_mine_expedition' : 'fsm_farm_plot',
              details: steps,
            })
          }
          await callTool('take_items', { items: '木材,煤炭,纤维' })
          const cr = await callTool('craft', { recipe: 'Scarecrow', count: 1 })
          if (cr.isError) {
            if (/不会制作|未学会|配方/.test(cr.text || '')) {
              ctx.onScarecrowRecipeLocked?.()
              return finish({
                status: FSM_STATUS.PRECHECK_FAIL,
                code: 'UNLOCK_FARMING_LVL1',
                summary: `尚未解锁 Scarecrow 配方（耕种等级达 1 级后自动学会，当前先浇水/收获升级后再做稻草人）。`,
                nextSuggestedFsm: 'fsm_fishing',
                details: steps,
              })
            }
            return finish({ status: FSM_STATUS.BLOCKED, code: 'CRAFT_SCARECROW_FAIL', summary: cr.text, details: steps })
          }
        } else if (c['稻草人'].bag <= 0) {
          const chestList = await callTool('list_chests', { item: '稻草人' })
          const scChests = parseExistingChestCoords(chestList.text)
          if (scChests.length > 0) {
            await callTool('take_items', { items: '稻草人', x: scChests[0].x, y: scChests[0].y })
          } else {
            return finish({
              status: FSM_STATUS.PRECHECK_FAIL,
              code: 'SCARECROW_CHEST_NOT_FOUND',
              summary: `未找到存放稻草人的箱子坐标：${chestList.text}`,
              details: steps,
            })
          }
        }
        const placeX = Number.isFinite(Number(args.x)) ? Math.round(Number(args.x)) : null
        const placeY = Number.isFinite(Number(args.y)) ? Math.round(Number(args.y)) : null
        if (placeX == null || placeY == null) {
          return finish({
            status: FSM_STATUS.PARTIAL,
            code: 'SCARECROW_NEED_COORDS',
            summary: '稻草人已在背包/箱中备好，但缺少放置坐标 x/y，请从农田布局选好空格后传 x, y 调用或直接 place_item。',
            details: steps,
          })
        }
        const pl = await callTool('place_item', { item: '稻草人', x: placeX, y: placeY })
        const afterLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
        if (!pl.isError) ctx.onScarecrowPlaced?.()
        return finish({
          status: pl.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE,
          code: pl.isError ? 'SCARECROW_PLACE_RETRY' : 'SCARECROW_PLACED',
          summary: pl.isError ? `做出但未自动摆成：${pl.text}` : '稻草人已摆进农田！',
          beforeAfter: `${beforeLayout} -> ${afterLayout}`,
          details: steps,
        })
      }

      if (mode === 'master_clear') {
        const includeTrees = args.include_trees !== false
        let missingScytheNote = ''
        if (!bagHasScythe(s0)) {
          const scIdx = await callTool('item_index', { items: '镰刀' })
          const scCnt = parseItemIndexCounts(scIdx.text, ['镰刀'])['镰刀']
          if (scCnt.chest > 0) {
            await callTool('take_items', { items: '镰刀' })
          } else if (scCnt.bag <= 0) {
            if (!includeTrees) {
              return finish({
                status: FSM_STATUS.PRECHECK_FAIL,
                code: 'MISSING_SCYTHE',
                summary: '背包和箱子都没有「镰刀」！除草/割杂草必须用镰刀（0体力），禁止用锄头或斧头替代。请先去镇长家 ManorHouse 失物招领箱取回，或请工程师补发镰刀。',
                nextSuggestedFsm: 'fsm_ship_and_tidy',
                details: steps,
              })
            }
            missingScytheNote = '（注意：背包与箱子均无「镰刀」，除草需先去 ManorHouse 失物招领箱取回，严禁用锄头/斧头除草）'
          }
        }
        const hasRect = [args.x1, args.y1, args.x2, args.y2].every(v => Number.isFinite(Number(v)))
        const clr = hasRect
          ? await callTool('clear_zone', { x1: Number(args.x1), y1: Number(args.y1), x2: Number(args.x2), y2: Number(args.y2), include_trees: includeTrees })
          : await callTool('clear_farm', {})
        const afterLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
        const noOp = /没有可以清理的东西/.test(clr.text)
        ctx.onReorgDone?.()
        return finish({
          status: clr.isError ? FSM_STATUS.BLOCKED : (noOp ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE),
          code: noOp ? 'ZONE_ALREADY_CLEAN' : (clr.isError ? 'CLEAR_FAIL' : 'ZONE_CLEARED'),
          summary: (noOp ? '该区本就干净（无需重复清理），请改做开田/铺路/下矿。' : clr.text.slice(0, 180)) + missingScytheNote,
          beforeAfter: `${beforeLayout} -> ${afterLayout}`,
          details: steps,
        })
      }

      if (mode === 'pave_path') {
        if (![args.x1, args.y1, args.x2, args.y2].every(v => Number.isFinite(Number(v)))) {
          return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'MISSING_COORDS', summary: 'pave_path 需要 x1,y1,x2,y2（先 farm_master_plan 读主干道坐标）。', details: steps })
        }
        const idx = await callTool('item_index', { items: '木头小径,木材' })
        const c = parseItemIndexCounts(idx.text, ['木头小径', '木材'])
        if (c['木头小径'].total <= 0) {
          if (c['木材'].total >= 10) {
            await callTool('take_items', { items: '木材' })
            await callTool('craft', { recipe: 'Wood Path', count: 10 })
          } else {
            return finish({
              status: FSM_STATUS.PRECHECK_FAIL,
              code: 'NO_PATH_MATERIALS',
              summary: `既没有木头小径，木材也只有 ${c['木材'].total}（建议先 master_clear include_trees=true 砍树）。`,
              nextSuggestedFsm: 'fsm_farm_plot',
              details: steps,
            })
          }
        } else if (c['木头小径'].bag <= 0) {
          await callTool('take_items', { items: '木头小径' })
        }
        const pv = await callTool('pave_path', {
          x1: Number(args.x1), y1: Number(args.y1), x2: Number(args.x2), y2: Number(args.y2),
          width: 1, path_item: '木头小径',
        })
        const afterLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
        const zeroPaved = /铺了\s*0\s*格/.test(pv.text)
        if (!pv.isError && !zeroPaved) ctx.onReorgDone?.()
        return finish({
          status: zeroPaved || pv.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
          code: zeroPaved ? 'PAVE_ZERO_TILES' : (pv.isError ? 'PAVE_FAILED' : 'PAVED_OK'),
          summary: pv.text.slice(0, 180),
          beforeAfter: `${beforeLayout} -> ${afterLayout}`,
          details: steps,
        })
      }

      // build_plot or plant_only
      if (![args.x1, args.y1, args.x2, args.y2].every(v => Number.isFinite(Number(v)))) {
        return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'MISSING_COORDS', summary: `${mode} 需要 x1,y1,x2,y2 矩形坐标（先 farm_master_plan 读取）。`, details: steps })
      }
      const rect = {
        x1: Math.min(Number(args.x1), Number(args.x2)),
        y1: Math.min(Number(args.y1), Number(args.y2)),
        x2: Math.max(Number(args.x1), Number(args.x2)),
        y2: Math.max(Number(args.y1), Number(args.y2)),
      }
      let seedName = String(args.seed || (args.crop && args.crop !== 'mixed' ? `${args.crop}种子` : '')).trim()
      if (seedName && TREE_SEED_RE.test(seedName)) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'TREE_SEED_ON_CROP_PLOT',
          summary: `「${seedName}」是树种，不能种在耕地里（树种只能直接用 plant_seeds 种在未开垦空地上）。`,
          nextSuggestedFsm: 'fsm_shop_and_build',
          details: steps,
        })
      }
      if (!seedName && (args.crop === 'mixed' || mode === 'plant_only')) {
        seedName = pickCropSeedFromBag(s0) || SEASON_DEFAULT_SEED[s0.season] || ''
        if (!seedName) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'MISSING_SEEDS',
            summary: '未指定具体种子，且背包无可用作物种子；请先指定种子或去杂货店购买当季种子。',
            nextSuggestedFsm: 'fsm_shop_and_build',
            details: steps,
          })
        }
      }
      const beforeCrops = parseCropCounts(st0.text)
      if (seedName) {
        const sIdx = await callTool('item_index', { items: seedName })
        const sCnt = parseItemIndexCounts(sIdx.text, [seedName])[seedName]
        if (sCnt.total <= 0) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'MISSING_SEEDS',
            summary: `背包与箱子均没有「${seedName}」，请先去杂货店购买种子。`,
            missing: { item: seedName, total: 0 },
            nextSuggestedFsm: 'fsm_shop_and_build',
            details: steps,
          })
        }
        if (sCnt.bag <= 0) await callTool('take_items', { items: seedName })
      }
      if (mode === 'build_plot') {
        await callTool('clear_area', rect)
      }
      await callTool('till_area', rect)
      if (mode === 'build_plot' && args.sprinklers !== false) {
        await callTool('place_sprinklers', { max: 40 })
      }
      if (seedName) {
        await callTool('plant_seeds', { seed: seedName, ...rect, max: Math.max(1, Math.min(200, Number(args.max_seed) || 120)) })
      }
      if (!s0.raining) await callTool('water_crops', {})
      const stAfterPlot = await callTool('get_state', {})
      const afterCrops = parseCropCounts(stAfterPlot.text)
      const afterLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
      const changed = afterLayout !== beforeLayout
      const cropCheckAvailable = beforeCrops.hasCropSection && afterCrops.hasCropSection
      const plantedDelta = afterCrops.totalCrops - beforeCrops.totalCrops
      if (seedName && cropCheckAvailable && plantedDelta <= 0) {
        if (mode === 'build_plot' && changed) {
          ctx.onReorgDone?.()
          return finish({
            status: FSM_STATUS.PARTIAL,
            code: 'PLOT_TILLED_NO_SEEDS',
            summary: `地块有变动 (${rect.x1},${rect.y1})-(${rect.x2},${rect.y2})，但「${seedName}」实际新播 0 株（检查空耕地/季节/是否已被占用）。`,
            beforeAfter: `作物 ${beforeCrops.totalCrops} -> ${afterCrops.totalCrops} | ${beforeLayout} -> ${afterLayout}`,
            details: steps,
          })
        }
        return finish({
          status: FSM_STATUS.BLOCKED,
          code: 'NO_SEEDS_PLANTED',
          summary: `执行了播种「${seedName}」，但实际作物数未增加（${beforeCrops.totalCrops} -> ${afterCrops.totalCrops}），请检查坐标是否有空耕地或种子是否应季。`,
          beforeAfter: `作物 ${beforeCrops.totalCrops} -> ${afterCrops.totalCrops}`,
          details: steps,
        })
      }
      if (changed || plantedDelta > 0) ctx.onReorgDone?.()
      return finish({
        status: (changed || plantedDelta > 0) ? FSM_STATUS.DONE : FSM_STATUS.BLOCKED,
        code: (changed || plantedDelta > 0) ? 'FARM_PLOT_VERIFIED' : 'NO_LIVE_DIFF',
        summary: (changed || plantedDelta > 0)
          ? `农田施工完成并验收通过 (${rect.x1},${rect.y1})-(${rect.x2},${rect.y2})${cropCheckAvailable ? `，新播 ${Math.max(0, plantedDelta)} 株「${seedName}」` : ''}。`
          : '执行完毕但布局前后未见变化，请更换空地坐标。',
        beforeAfter: `${cropCheckAvailable ? `作物 ${beforeCrops.totalCrops}->${afterCrops.totalCrops} | ` : ''}${beforeLayout} -> ${afterLayout}`,
        details: steps,
      })
    }

    // 4. fsm_sprinkler_upgrade
    if (name === 'fsm_sprinkler_upgrade') {
      const tier = args.tier === 'iridium' ? 'iridium' : 'quality'
      if (s0.location && s0.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
      const beforeLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
      await callTool('plan_sprinkler_grid', { tier })

      if (args.recycle_overlap) {
        await callTool('recycle_sprinklers', {})
      }

      const sprinklerName = tier === 'iridium' ? '铱洒水器' : '优质洒水器'
      const matList = tier === 'iridium' ? `${sprinklerName},铱锭,金锭,电池组` : `${sprinklerName},铁锭,金锭,精炼石英`
      const idx = await callTool('item_index', { items: matList })
      const counts = parseItemIndexCounts(idx.text, matList.split(','))
      let haveReady = counts[sprinklerName].total

      if (haveReady > 0 && counts[sprinklerName].bag <= 0) {
        await callTool('take_items', { items: sprinklerName })
      }

      let canCraftCount = 0
      if (tier === 'quality') {
        canCraftCount = Math.min(counts['铁锭'].total, counts['金锭'].total, counts['精炼石英'].total)
      } else {
        canCraftCount = Math.min(counts['铱锭'].total, counts['金锭'].total, counts['电池组'].total)
      }

      if (haveReady === 0 && canCraftCount === 0) {
        const missing = tier === 'quality'
          ? { 铁锭: counts['铁锭'].total, 金锭: counts['金锭'].total, 精炼石英: counts['精炼石英'].total }
          : { 铱锭: counts['铱锭'].total, 金锭: counts['金锭'].total, 电池组: counts['电池组'].total }
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'SHORT_SPRINKLER_MATS',
          summary: `背包和箱子既没有现成${sprinklerName}，也不够材料合成（需 铁/金/精炼石英）。`,
          missing,
          nextSuggestedFsm: 'fsm_smelt_and_machines',
          details: steps,
        })
      }

      if (args.auto_craft !== false && canCraftCount > 0) {
        if (tier === 'quality') await callTool('take_items', { items: '铁锭,金锭,精炼石英' })
        else await callTool('take_items', { items: '铱锭,金锭,电池组' })
        await callTool('craft_sprinklers', { tier, count: Math.min(12, canCraftCount) })
      }

      const placed = await callTool('place_sprinklers', { max: 40 })
      const afterLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
      const changed = afterLayout !== beforeLayout || !/铺了\s*0|放了\s*0/.test(placed.text)
      if (changed) ctx.onReorgDone?.()
      return finish({
        status: changed && !placed.isError ? FSM_STATUS.DONE : FSM_STATUS.PARTIAL,
        code: changed ? 'SPRINKLERS_DEPLOYED' : 'SPRINKLER_NO_NEW_TILE',
        summary: placed.text.slice(0, 180),
        beforeAfter: `${beforeLayout} -> ${afterLayout}`,
        details: steps,
      })
    }

    // 5. fsm_smelt_and_machines
    if (name === 'fsm_smelt_and_machines') {
      const mode = String(args.mode || 'cycle')
      if (s0.location && s0.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
      const beforeLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)

      if (mode === 'rearrange') {
        const res = await callTool('rearrange_machines', {
          x1: Number.isFinite(Number(args.x1)) ? Number(args.x1) : 45,
          y1: Number.isFinite(Number(args.y1)) ? Number(args.y1) : 22,
          x2: Number.isFinite(Number(args.x2)) ? Number(args.x2) : 54,
          y2: Number.isFinite(Number(args.y2)) ? Number(args.y2) : 29,
          max_move: 12,
        })
        const afterLayout = summarizeLayoutText((await callTool('get_farm_layout', {})).text)
        const changed = afterLayout !== beforeLayout && !res.isError
        if (changed) ctx.onReorgDone?.()
        return finish({
          status: changed ? FSM_STATUS.DONE : FSM_STATUS.PARTIAL,
          code: changed ? 'MACHINES_REARRANGED' : 'NO_MACHINES_MOVED',
          summary: res.text.slice(0, 180),
          beforeAfter: `${beforeLayout} -> ${afterLayout}`,
          details: steps,
        })
      }

      if (mode === 'tappers') {
        const idx = await callTool('item_index', { items: '树液采集器,木材,铜锭' })
        const c = parseItemIndexCounts(idx.text, ['树液采集器', '木材', '铜锭'])
        if (c['树液采集器'].total <= 0) {
          if (c['木材'].total < 40 || c['铜锭'].total < 2) {
            return finish({
              status: FSM_STATUS.PRECHECK_FAIL,
              code: 'SHORT_TAPPER_MATS',
              summary: '没有树液采集器且材料不足（需 木材40+铜锭2）。',
              missing: { 木材: c['木材'].total, 铜锭: c['铜锭'].total },
              nextSuggestedFsm: c['铜锭'].total < 2 ? 'fsm_smelt_and_machines' : 'fsm_farm_plot',
              details: steps,
            })
          }
          await callTool('take_items', { items: '木材,铜锭' })
          await callTool('craft', { recipe: 'Tapper', count: 1 })
        } else if (c['树液采集器'].bag <= 0) {
          await callTool('take_items', { items: '树液采集器' })
        }
        const tap = await callTool('apply_tappers', {})
        return finish({
          status: /一个也没装上|连着 8 棵/.test(tap.text) || tap.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
          code: tap.isError || /一个也没装上/.test(tap.text) ? 'TAPPER_BLOCKED' : 'TAPPER_APPLIED',
          summary: tap.text.slice(0, 180),
          details: steps,
        })
      }

      // cycle or smelt
      await callTool('collect_machine_products', {})
      const oreNames = ['铜矿石', '铁矿石', '金矿石', '铱矿石', '煤炭', '石英']
      const idx = await callTool('item_index', { items: oreNames.join(',') })
      const c = parseItemIndexCounts(idx.text, oreNames)
      const smeltable = ['铜矿石', '铁矿石', '金矿石', '铱矿石'].filter(o => c[o].total >= 5)
      if (smeltable.length === 0 || c['煤炭'].total < 1) {
        if (mode === 'smelt') {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'NO_SMELT_ORE_OR_COAL',
            summary: `矿石或煤炭不足，无法炼锭（每锭需 5矿+1煤；煤炭=${c['煤炭'].total}）。`,
            missing: { 铜矿: c['铜矿石'].total, 铁矿: c['铁矿石'].total, 金矿: c['金矿石'].total, 煤炭: c['煤炭'].total },
            nextSuggestedFsm: 'fsm_mine_expedition',
            details: steps,
          })
        }
      } else {
        const needChestItems = ['煤炭', ...smeltable].filter(i => c[i].bag < 5 && c[i].chest > 0)
        if (needChestItems.length) await callTool('take_items', { items: needChestItems.join(',') })
        await callTool('smelt_all', {})
      }
      if (mode === 'cycle') {
        await callTool('auto_load_machines', {})
      }
      const st1 = parseStardewState((await callTool('get_state', {})).text)
      return finish({
        status: FSM_STATUS.DONE,
        code: 'MACHINES_CYCLED',
        summary: `机器收放与熔炼处理完成（可炼矿种：${smeltable.join('、') || '无'}）。`,
        beforeAfter: `空位 ${s0.freeSlots} -> ${st1.freeSlots}`,
        details: steps,
      })
    }

    // 6. fsm_upgrade_tool
    if (name === 'fsm_upgrade_tool') {
      const toolKey = String(args.tool || '').trim()
      if (!TOOL_CN[toolKey]) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'INVALID_TOOL_NAME',
          summary: `无效工具名 "${toolKey}"，仅支持 pickaxe/axe/watering_can/hoe/trash_can。`,
          details: steps,
        })
      }
      const sh = await callTool('shop_hours', {})
      if ((!sh.isError && isShopClosedInHoursText(sh.text, 'Blacksmith')) || (s0.hour > 0 && (s0.hour < 9 || s0.hour >= 16))) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'SHOP_CLOSED',
          summary: `铁匠铺当前未营业（营业时间 09:00-16:00，当前 ${s0.timeStr || `${s0.hour}:00`}）。`,
          nextSuggestedFsm: 'fsm_mine_expedition',
          details: steps,
        })
      }
      const ts = await callTool('tool_status', {})
      const cnName = TOOL_CN[toolKey]
      const lineMatch = ts.text.split('\n').find(l => l.includes(cnName) || l.toLowerCase().includes(toolKey)) || ts.text
      if (/不在你身上|丢失|铁匠正在升级/.test(lineMatch)) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'TOOL_UNAVAILABLE',
          summary: `${cnName} 当前不可升级：${lineMatch.slice(0, 120)}`,
          details: steps,
        })
      }
      // Infer tier requirement cleanly
      let req = TOOL_UPGRADE_TIERS[0]
      if (/铜/.test(lineMatch)) req = TOOL_UPGRADE_TIERS[1]
      else if (/钢|铁/.test(lineMatch)) req = TOOL_UPGRADE_TIERS[2]
      else if (/金/.test(lineMatch)) req = TOOL_UPGRADE_TIERS[3]
      const reqGold = toolKey === 'trash_can' ? req.gold / 2 : req.gold

      if (s0.gold < reqGold) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'LOW_GOLD',
          summary: `升级 ${cnName}（需${req.needIngot}x5 + ${reqGold}g）金币不足，当前 ${s0.gold}g（缺 ${reqGold - s0.gold}g）。`,
          missing: { gold: reqGold - s0.gold, haveGold: s0.gold, ingot: req.needIngot },
          nextSuggestedFsm: 'fsm_ship_and_tidy',
          details: steps,
        })
      }

      const idx = await callTool('item_index', { items: req.needIngot })
      const ingotStock = parseItemIndexCounts(idx.text, [req.needIngot])[req.needIngot]
      if (ingotStock.total < 5) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'NO_INGOTS',
          summary: `升级 ${cnName} 需要 ${req.needIngot}×5，背包+箱子共只有 ${ingotStock.total}（缺 ${5 - ingotStock.total} 个）。`,
          missing: { item: req.needIngot, need: 5, haveTotal: ingotStock.total, haveBag: ingotStock.bag, haveChest: ingotStock.chest },
          nextSuggestedFsm: 'fsm_smelt_and_machines',
          details: steps,
        })
      }
      if (ingotStock.bag < 5 && ingotStock.chest > 0) {
        await callTool('take_items', { items: req.needIngot })
      }
      await callTool('travel_to', { location: 'Blacksmith' })
      const up = await callTool('upgrade_tool', { tool: toolKey })
      const st1 = parseStardewState((await callTool('get_state', {})).text)
      if (up.isError) {
        return finish({
          status: FSM_STATUS.BLOCKED,
          code: 'UPGRADE_REJECTED',
          summary: up.text.slice(0, 180),
          details: steps,
        })
      }
      return finish({
        status: FSM_STATUS.DONE,
        code: 'TOOL_UPGRADED',
        summary: `已委托 Clint 升级 ${cnName}！${up.text.slice(0, 120)}`,
        beforeAfter: `金币 ${s0.gold}g -> ${st1.gold}g`,
        details: steps,
      })
    }

    // 7. fsm_mine_expedition
    if (name === 'fsm_mine_expedition') {
      if (s0.energy < MINE_MIN_ENERGY) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'LOW_ENERGY',
          summary: `体力过低（${s0.energy}/${s0.energyMax}），不适合进矿洞。`,
          nextSuggestedFsm: s0.hour >= 18 ? 'fsm_end_day_sleep' : 'fsm_ship_and_tidy',
          details: steps,
        })
      }
      if (!s0.inMine && s0.freeSlots < 8) {
        await callTool('auto_store', { keep: DEFAULT_MINE_KEEP })
        const re = parseStardewState((await callTool('get_state', {})).text)
        if (re.freeSlots < 6) {
          await callTool('ship_haul', { dry_run: false })
          const re2 = parseStardewState((await callTool('get_state', {})).text)
          if (re2.freeSlots < 6) {
            return finish({
              status: FSM_STATUS.PRECHECK_FAIL,
              code: 'BAG_FULL',
              summary: `清包后仍只有 ${re2.freeSlots} 空位（下矿至少需 6 格），先扩展宝箱或扔垃圾后再下矿。`,
              missing: { freeSlotsNeeded: 6, freeSlotsNow: re2.freeSlots },
              nextSuggestedFsm: 'fsm_ship_and_tidy',
              details: steps,
            })
          }
        }
      }

      let prep = await callTool('mine_prep', {})
      let missingWeapon = /武器[^✅\n]*(?:❌缺|缺)/.test(prep.text) || (prep.text.includes('还缺武器') && !/武器\s*✅/.test(prep.text))
      const missingPickaxe = /镐子[^✅\n]*(?:❌缺|缺)/.test(prep.text) || (prep.text.includes('还缺') && prep.text.includes('镐子') && !/镐子\s*✅/.test(prep.text))
      // Auto-unlock Marlon's free Rusty Sword by visiting Mine once on Day 5+.
      const totalDayApprox = (s0.year > 0 ? (s0.year - 1) * 112 : 0) + (s0.dayOfSeason || 0)
      if (missingWeapon && !missingPickaxe && totalDayApprox >= 5 && !s0.inMine) {
        const goMine = await callTool('travel_to', { location: 'Mine' })
        if (!goMine.isError) {
          await drainCutsceneDialogue(callTool, 10)
          prep = await callTool('mine_prep', {})
          missingWeapon = /武器[^✅\n]*(?:❌缺|缺)/.test(prep.text) || (prep.text.includes('还缺武器') && !/武器\s*✅/.test(prep.text))
        }
      }
      if (prep.isError || missingWeapon || missingPickaxe) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: missingPickaxe ? 'MISSING_PICKAXE' : (missingWeapon ? 'MISSING_WEAPON' : 'MINE_PREP_FAIL'),
          summary: `下矿装备检查未通过：${prep.text.slice(0, 160)}`,
          nextSuggestedFsm: 'fsm_shop_and_build',
          details: steps,
        })
      }

      if (args.buy_weapon_if_needed && s0.weakWeapon && !s0.hasStrongWeapon && s0.gold >= 1500 && s0.hour >= 14) {
        await callTool('travel_to', { location: 'AdventureGuild' })
        await callTool('open_shop', {})
        const targetSword = s0.gold >= 6000 && s0.deepestMineFloor >= 75
          ? '骨剑'
          : s0.gold >= 4000 && s0.deepestMineFloor >= 55
            ? '圣堂之刃'
            : s0.gold >= 2000 && s0.deepestMineFloor >= 45
              ? '双刃大剑'
              : '弯刀'
        await callTool('buy', { item: targetSword, count: 1 })
        await callTool('close_menu', {})
      }

      const startLevel = args.start_level != null ? Number(args.start_level) : inferMineStartLevel(args.target_item)
      const levels = Math.max(1, Math.min(5, Number(args.levels) || 5))
      const mineArgs = { levels }
      if (args.target_item) mineArgs.target_item = String(args.target_item)
      if (!s0.inMine && startLevel != null) mineArgs.start_level = startLevel

      let exp = await callTool('explore_mine', mineArgs)
      if (mineArgs.start_level != null && /电梯到不了/.test(exp.text)) {
        const fb = { ...mineArgs }
        delete fb.start_level
        exp = await callTool('explore_mine', fb)
      }
      const st1 = parseStardewState((await callTool('get_state', {})).text)
      return finish({
        status: exp.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE,
        code: exp.isError ? 'MINE_STOPPED_EARLY' : 'MINE_RUN_COMPLETE',
        summary: exp.text.slice(0, 220),
        beforeAfter: `体力 ${s0.energy}->${st1.energy}，空位 ${s0.freeSlots}->${st1.freeSlots}`,
        details: steps,
      })
    }

    // 8. fsm_shop_and_build
    if (name === 'fsm_shop_and_build') {
      const action = String(args.action || 'buy')
      const shop = inferShopForAction(args)
      const sh = await callTool('shop_hours', {})
      const sched = SHOP_SCHEDULE[shop]
      if ((!sh.isError && isShopClosedInHoursText(sh.text, shop)) || (sched && s0.hour > 0 && (s0.hour < sched.open || s0.hour >= sched.close))) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'SHOP_CLOSED',
          summary: `${sched ? sched.label : shop} 当前不在营业或今日公休（${sh.text.slice(0, 120)}）。`,
          nextSuggestedFsm: 'fsm_mine_expedition',
          details: steps,
        })
      }

      if (action === 'build' || action === 'upgrade_house') {
        const bCheck = await callTool('build_check', args.building ? { building: String(args.building) } : {})
        if (args.materials) {
          await callTool('take_items', { items: String(args.materials) })
        }
        await callTool('travel_to', { location: 'ScienceHouse' })
        const bRes = action === 'upgrade_house'
          ? await callTool('upgrade_house', {})
          : await callTool('build', { building: String(args.building || '') })
        if (bRes.isError && /材料或钱不够/.test(bRes.text)) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'SHORT_BUILD_MATS',
            summary: `建造条件不足：${bRes.text.slice(0, 180)}（先凑齐包内材料再找 Robin）`,
            missing: bCheck.text.slice(0, 140),
            nextSuggestedFsm: /矿|锭|煤/.test(bRes.text) ? 'fsm_smelt_and_machines' : 'fsm_farm_plot',
            details: steps,
          })
        }
        const st1 = parseStardewState((await callTool('get_state', {})).text)
        return finish({
          status: bRes.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
          code: bRes.isError ? 'BUILD_FAILED' : 'BUILD_ORDERED',
          summary: bRes.text.slice(0, 180),
          beforeAfter: `金币 ${s0.gold}g -> ${st1.gold}g`,
          details: steps,
        })
      }

      if (action === 'buy_animal') {
        if (!args.animal) return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'MISSING_ANIMAL_NAME', summary: 'buy_animal 需要传 animal 参数', details: steps })
        await callTool('travel_to', { location: 'AnimalShop' })
        const ba = await callTool('buy_animal', { animal: String(args.animal) })
        const st1 = parseStardewState((await callTool('get_state', {})).text)
        return finish({
          status: ba.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
          code: ba.isError ? 'BUY_ANIMAL_FAIL' : 'ANIMAL_BOUGHT',
          summary: ba.text.slice(0, 180),
          beforeAfter: `金币 ${s0.gold}g -> ${st1.gold}g`,
          details: steps,
        })
      }

      // buy
      if (!args.item) return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'MISSING_ITEM_NAME', summary: 'buy 需要传 item 物品名', details: steps })
      const isBackpackUpgrade = /背包|backpack/i.test(String(args.item))
      if (isBackpackUpgrade) {
        const curSize = Number(s0.bagSize) || 12
        if (curSize >= 36) {
          return finish({ status: FSM_STATUS.DONE, code: 'BACKPACK_MAXED', summary: '背包已是最大 36 格，无需再扩容。', details: steps })
        }
        const needGold = curSize <= 12 ? 2000 : 10000
        const targetSize = curSize <= 12 ? 24 : 36
        if (s0.gold < needGold) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'LOW_GOLD',
            summary: `升级 ${targetSize} 格背包需要 ${needGold}g，当前只有 ${s0.gold}g（缺 ${needGold - s0.gold}g）。`,
            missing: { gold: needGold - s0.gold, haveGold: s0.gold, needGold },
            nextSuggestedFsm: 'fsm_ship_and_tidy',
            details: steps,
          })
        }
        await callTool('travel_to', { location: 'SeedShop' })
        const bpInt = await callTool('interact', { x: 7, y: 18 })
        if (/选项|choice|购买|24|36/i.test(bpInt.text)) {
          await callTool('dialogue', { choice: 0 })
        }
        await callTool('close_menu', {})
        const stAfterBp = parseStardewState((await callTool('get_state', {})).text)
        const upgraded = stAfterBp.bagSize > curSize || stAfterBp.gold < s0.gold
        return finish({
          status: upgraded ? FSM_STATUS.DONE : FSM_STATUS.PRECHECK_FAIL,
          code: upgraded ? 'BACKPACK_UPGRADED' : 'BACKPACK_NOT_SHOP_ITEM',
          summary: upgraded
            ? `已通过 SeedShop(7,18) 蓝背包完成扩容：${curSize}格 -> ${stAfterBp.bagSize}格。`
            : `已尝试交互 SeedShop(7,18) 蓝背包但未完成扩容（${bpInt.text.slice(0, 120)}）。注意不能用 buy("背包扩容") 购买。`,
          beforeAfter: `背包 ${curSize}格 -> ${stAfterBp.bagSize}格，金币 ${s0.gold}g -> ${stAfterBp.gold}g`,
          details: steps,
        })
      }
      if (!args.force) {
        const seedFit = checkSeedSeasonFit({ item: args.item, season: s0.season, day: s0.dayOfSeason })
        if (seedFit.known && !seedFit.ok) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'SEED_SEASON_MISMATCH',
            summary: `${seedFit.reason}（已拦截购买，避免换季枯死亏钱）`,
            missing: { crop: seedFit.cropName, daysNeeded: seedFit.daysNeeded, daysLeft: seedFit.daysLeft },
            nextSuggestedFsm: 'fsm_farm_plot',
            details: steps,
          })
        }
      }
      if (s0.freeSlots < 1) {
        return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'BAG_FULL', summary: '背包满（0 空位），买前先清包（但扩容背包除外）。', nextSuggestedFsm: 'fsm_ship_and_tidy', details: steps })
      }
      await callTool('travel_to', { location: shop })
      await callTool('open_shop', {})
      let bRes = await callTool('buy', { item: String(args.item), count: Math.max(1, Number(args.count) || 1) })
      if (bRes.isError && /没有打开商店|先用\s*open_shop/.test(bRes.text)) {
        await callTool('open_shop', {})
        bRes = await callTool('buy', { item: String(args.item), count: Math.max(1, Number(args.count) || 1) })
      }
      await callTool('close_menu', {})
      if (!bRes.isError && /挤奶桶|Milk Pail/i.test(String(args.item))) ctx.onMilkPailObtained?.()
      if (!bRes.isError && /干草|Hay/i.test(String(args.item))) ctx.onHayObtained?.()
      if (isBackpackUpgrade && bRes.isError && /商店里没有/.test(bRes.text)) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'BACKPACK_NOT_SHOP_ITEM',
          summary: '背包扩容不在皮埃尔商店商品菜单里（不能用 buy("背包扩容") 购买）；请直接到 SeedShop 柜台交互蓝色背包道具，不要重复撞 BUY_FAILED。',
          nextSuggestedFsm: 'fsm_ship_and_tidy',
          details: steps,
        })
      }
      const st1 = parseStardewState((await callTool('get_state', {})).text)
      return finish({
        status: bRes.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
        code: bRes.isError ? 'BUY_FAILED' : 'BOUGHT_OK',
        summary: bRes.text.slice(0, 180),
        beforeAfter: `金币 ${s0.gold}g -> ${st1.gold}g`,
        details: steps,
      })
    }

    // 9. fsm_forage_and_cc
    if (name === 'fsm_forage_and_cc') {
      const focus = String(args.focus || 'all')
      if (focus === 'geodes') {
        if (s0.hour < 9 || s0.hour >= 16) {
          return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'SHOP_CLOSED', summary: '铁匠铺未开门（09:00-16:00），无法砸晶球。', details: steps })
        }
        await callTool('travel_to', { location: 'Blacksmith' })
        const cr = await callTool('crack_geodes', {})
        await callTool('donate_museum', {})
        return finish({ status: cr.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE, code: 'GEODES_PROCESSED', summary: cr.text.slice(0, 180), details: steps })
      }
      if (focus === 'bundles') {
        const dn = await callTool('donate_bundles', {})
        return finish({ status: dn.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE, code: 'BUNDLES_CHECKED', summary: dn.text.slice(0, 180), details: steps })
      }
      if (focus === 'museum') {
        const dm = await callTool('donate_museum', {})
        return finish({ status: dm.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE, code: 'MUSEUM_CHECKED', summary: dm.text.slice(0, 180), details: steps })
      }
      // all / forage — if Community Center isn't unlocked yet on sunny Day 5+ 08:00-13:00, walk BusStop -> Town first to trigger Lewis's cutscene.
      const totalDayCc = (s0.year > 0 ? (s0.year - 1) * 112 : 0) + (s0.dayOfSeason || 0)
      if (focus === 'all' && !s0.raining && totalDayCc >= 5 && s0.hour >= 8 && s0.hour < 13 && ctx.ccUnlocked === false) {
        await callTool('travel_to', { location: 'BusStop' })
        const goTown = await callTool('travel_to', { location: 'Town' })
        if (!goTown.isError) {
          await drainCutsceneDialogue(callTool, 10)
        }
      }
      const fd = await callTool('forage_and_donate', {})
      await callTool('donate_museum', {})
      const st1 = parseStardewState((await callTool('get_state', {})).text)
      return finish({
        status: fd.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE,
        code: 'FORAGE_AND_DONATE_DONE',
        summary: fd.text.slice(0, 200),
        beforeAfter: `空位 ${s0.freeSlots} -> ${st1.freeSlots}`,
        details: steps,
      })
    }

    // 10. fsm_fishing
    if (name === 'fsm_fishing') {
      let curState = s0
      if (!curState.hasFishingRod && curState.unreadMail > 0) {
        // Self-heal: read unread mailbox letters using live Farm mailbox coordinates (works on Riverland, Standard, etc.)
        if (curState.location && curState.location !== 'Farm') await callTool('travel_to', { location: 'Farm' })
        const mb = curState.mailboxCoords || { x: 68, y: 16 }
        const toRead = Math.min(4, curState.unreadMail)
        for (let i = 0; i < toRead; i++) {
          const mr = await callTool('interact', { x: mb.x, y: mb.y })
          if (mr.isError || /^失败[：:]/.test(String(mr.text || '').trimStart())) break
          if (/对话框|LetterViewer|菜单|当前界面/.test(mr.text)) {
            await callTool('dialogue', {})
            await callTool('close_menu', {})
          }
          const check = parseStardewState((await callTool('get_state', {})).text)
          curState = check
          if (curState.hasFishingRod || curState.unreadMail === 0) break
        }
      }
      // Willy's Bamboo Pole is given during his Beach cutscene (Day 2+ 06:00-17:00), NOT attached to his letter.
      const totalDayFish = (curState.year > 0 ? (curState.year - 1) * 112 : 0) + (curState.dayOfSeason || 0)
      if (!curState.hasFishingRod && totalDayFish >= 2 && curState.hour >= 6 && curState.hour < 17) {
        const goBeach = await callTool('travel_to', { location: 'Beach' })
        if (!goBeach.isError) {
          await drainCutsceneDialogue(callTool, 10)
          curState = parseStardewState((await callTool('get_state', {})).text)
        }
      }
      if (!curState.hasFishingRod) {
        const unreadHint = curState.unreadMail > 0
          ? `（邮箱仍有 ${curState.unreadMail} 封未读信件，坐标 ${curState.mailboxCoords ? `(${curState.mailboxCoords.x},${curState.mailboxCoords.y})` : '未知'}）`
          : ''
        return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'NO_FISHING_ROD', summary: `背包没有鱼竿，无法钓鱼。${unreadHint}`, nextSuggestedFsm: 'fsm_shop_and_build', details: steps })
      }
      if (curState.energy < 20) {
        return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'LOW_ENERGY', summary: `体力不足 (${s0.energy})，无法连钓。`, nextSuggestedFsm: 'fsm_end_day_sleep', details: steps })
      }
      if (s0.freeSlots < 4) {
        await callTool('ship_haul', { dry_run: false })
        const re = parseStardewState((await callTool('get_state', {})).text)
        if (re.freeSlots < 4) {
          return finish({ status: FSM_STATUS.PRECHECK_FAIL, code: 'BAG_FULL', summary: `钓鱼空位不足(${re.freeSlots}<4)，请先清包。`, nextSuggestedFsm: 'fsm_ship_and_tidy', details: steps })
        }
      }
      const casts = Math.max(1, Math.min(10, Number(args.casts) || 5))
      if (args.location) await callTool('travel_to', { location: String(args.location) })
      let fRes = await callTool('fish', { casts })
      for (let a = 0; a < 3 && fRes.isError; a++) {
        const cur = await callTool('get_state', {})
        const spot = findWaterSpot(cur.text)
        if (!spot) break
        const mv = await callTool('move_to', spot)
        if (mv.isError) break
        fRes = await callTool('fish', { casts })
      }
      let st1 = parseStardewState((await callTool('get_state', {})).text)
      if (args.ship_after !== false && st1.freeSlots <= 4) {
        await callTool('ship_haul', { dry_run: false })
        st1 = parseStardewState((await callTool('get_state', {})).text)
      }
      return finish({
        status: fRes.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
        code: fRes.isError ? 'FISH_NO_WATER' : 'FISHED_OK',
        summary: fRes.text.slice(0, 180),
        beforeAfter: `体力 ${s0.energy}->${st1.energy}，金币 ${s0.gold}g->${st1.gold}g，空位 ${s0.freeSlots}->${st1.freeSlots}`,
        details: steps,
      })
    }

    // 11. fsm_social_and_festival
    if (name === 'fsm_social_and_festival') {
      const mode = String(args.mode || 'auto')
      if (mode === 'festival') {
        const fe = await callTool('festival', { action: 'enter' })
        if (!fe.isError) await callTool('leave_festival', {})
        return finish({
          status: fe.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
          code: fe.isError ? 'NO_FESTIVAL_NOW' : 'FESTIVAL_COMPLETED',
          summary: fe.text.slice(0, 180),
          details: steps,
        })
      }
      if (mode === 'gift' && args.npc && args.item) {
        const gi = await callTool('gift_info', { npc: String(args.npc) })
        if (/今天已送|已送过/.test(gi.text)) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'ALREADY_GIFTED_TODAY',
            summary: `今天已经给 ${args.npc} 送过礼了（每日每人限1次）。`,
            details: steps,
          })
        }
        const idx = await callTool('item_index', { items: String(args.item) })
        const c = parseItemIndexCounts(idx.text, [String(args.item)])[String(args.item)]
        if (c.total <= 0) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'MISSING_GIFT_ITEM',
            summary: `背包和箱子里都没有「${args.item}」。`,
            details: steps,
          })
        }
        if (c.bag <= 0) await callTool('take_items', { items: String(args.item) })
        if (/还没认识|先.*聊一次/.test(gi.text)) {
          await callTool('interact', { npc: String(args.npc) })
        }
        let gg = await callTool('give_gift', { npc: String(args.npc), item: String(args.item) })
        if (gg.isError && /还没认识|先.*聊一次/.test(gg.text)) {
          await callTool('interact', { npc: String(args.npc) })
          gg = await callTool('give_gift', { npc: String(args.npc), item: String(args.item) })
        }
        if (gg.isError && /已经给.{0,12}送过礼|每人每天只能送一次|今天已送|已送过/.test(gg.text)) {
          return finish({
            status: FSM_STATUS.PRECHECK_FAIL,
            code: 'ALREADY_GIFTED_TODAY',
            summary: gg.text.slice(0, 180),
            details: steps,
          })
        }
        return finish({
          status: gg.isError ? FSM_STATUS.BLOCKED : FSM_STATUS.DONE,
          code: gg.isError ? 'GIFT_FAILED' : 'GIFT_DELIVERED',
          summary: gg.text.slice(0, 180),
          details: steps,
        })
      }
      if (mode === 'gift' && args.npc && !args.item) {
        const gi = await callTool('gift_info', { npc: String(args.npc) })
        return finish({ status: gi.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE, code: 'SOCIAL_BRIEF', summary: gi.text.slice(0, 200), details: steps })
      }
      // auto mode
      const bd = await callTool('get_board', {})
      if (/今天是[^\n]*节|就是今天[^\n]*节|节日(?:开始|进行中)/.test(bd.text)) {
        const fe = await callTool('festival', { action: 'enter' })
        if (!fe.isError) await callTool('leave_festival', {})
        return finish({ status: fe.isError ? FSM_STATUS.PARTIAL : FSM_STATUS.DONE, code: 'AUTO_FESTIVAL', summary: fe.text.slice(0, 180), details: steps })
      }
      // Avoid calling gift_info({}) without required npc parameter; return upcoming board brief instead.
      const socialLines = bd.text.split('\n').filter(l => /节日|生日/.test(l)).slice(0, 6).join('；')
      return finish({ status: FSM_STATUS.DONE, code: 'SOCIAL_BRIEF', summary: socialLines || '今日暂无节日或急需送礼的生日。', details: steps })
    }

    // 12. fsm_end_day_sleep
    if (name === 'fsm_end_day_sleep') {
      if (!args.force && s0.hour > 0 && s0.hour < 18 && s0.energyPct > 0.35) {
        return finish({
          status: FSM_STATUS.PRECHECK_FAIL,
          code: 'TOO_EARLY_TO_SLEEP',
          summary: `现在才 ${s0.timeStr || `${s0.hour}:00`} 且体力还有 ${s0.energy}/${s0.energyMax}，别提前浪费一天，去做矿洞/清地/钓鱼/收集包。`,
          nextSuggestedFsm: 'fsm_farm_plot',
          details: steps,
        })
      }
      await callTool('ship_haul', { dry_run: false })
      const settled = await callTool('daily_settle', {})
      if (settled.isError) await callTool('auto_store', {})
      const beforeSleep = parseStardewState((await callTool('get_state', {})).text)
      if (beforeSleep.location !== 'FarmHouse') await callTool('travel_to', { location: 'FarmHouse' })
      const slept = await callTool('sleep', {})
      if (slept.isError) {
        return finish({
          status: FSM_STATUS.BLOCKED,
          code: 'SLEEP_FAILED',
          summary: `收尾已处理，但就寝失败：${slept.text.slice(0, 180)}`,
          nextSuggestedFsm: 'fsm_end_day_sleep',
          details: steps,
        })
      }
      const after = await callTool('get_state', {})
      if (after.isError) {
        return finish({
          status: FSM_STATUS.PARTIAL,
          code: 'SLEEP_STATE_UNVERIFIED',
          summary: 'sleep 已返回成功，但无法读取醒来后的状态，未确认日期推进。',
          details: steps,
        })
      }
      const st1 = parseStardewState(after.text)
      if (!st1.day || st1.day === s0.day) {
        return finish({
          status: FSM_STATUS.BLOCKED,
          code: 'DAY_NOT_ADVANCED',
          summary: `sleep 已返回，但日期未推进 (${s0.day} ${s0.timeStr} -> ${st1.day || '未知'})。`,
          nextSuggestedFsm: 'fsm_end_day_sleep',
          details: steps,
        })
      }
      return finish({
        status: FSM_STATUS.DONE,
        code: 'DAY_SETTLED',
        summary: `今日收尾就寝已验证 (${s0.day} ${s0.timeStr} -> ${st1.day})。`,
        beforeAfter: `金币 ${s0.gold}g -> ${st1.gold}g`,
        details: steps,
      })
    }

    return finish({
      status: FSM_STATUS.PRECHECK_FAIL,
      code: 'UNKNOWN_FSM',
      summary: `未知 FSM 工具：${name}`,
      details: steps,
    })
  } catch (err) {
    return finish({
      status: FSM_STATUS.BLOCKED,
      code: 'FSM_EXCEPTION',
      summary: `FSM 执行异常：${String(err?.message || err)}`,
      details: steps,
    })
  }
}
