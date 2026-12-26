/**
 * Deterministic Farm Blueprint Diff Engine (Style B: Symmetric Checkerboard).
 *
 * Parses live `get_farm_layout` ASCII block grids against a target JSON blueprint
 * (`farm-blueprint-whale-b.json`) and emits exact completion percentages plus the
 * next 1-3 zero-guesswork construction tasks so the LLM never guesses coordinates.
 */

import { existsSync, readFileSync } from 'node:fs'

export const DEFAULT_BLUEPRINT_PATH = 'C:\\tmp\\stardew-board\\farm-blueprint-whale-b.json'

/**
 * Parse a `get_farm_layout(x1,y1,x2,y2)` detail block into a `Map<"x,y", char>`.
 */
export function parseLayoutBlockGrid(text) {
  const txt = String(text || '').replace(/\r\n?/g, '\n')
  const headerM = txt.match(/\((\d+)\s*,\s*(\d+)\)\s*-\s*\((\d+)\s*,\s*(\d+)\)/)
  const grid = new Map()
  if (!headerM) return { rect: null, grid }
  const x1 = Number(headerM[1])
  const y1 = Number(headerM[2])
  const x2 = Number(headerM[3])
  const y2 = Number(headerM[4])
  for (const line of txt.split('\n')) {
    const rm = line.match(/^\s*(\d+)\s+([.,Cu d#BfWTsSIo~=@]+)\s*$/)
    if (!rm) continue
    const y = Number(rm[1])
    if (y < y1 || y > y2) continue
    const row = rm[2]
    for (let i = 0; i < row.length; i++) {
      const ch = row[i]
      if (ch === ' ') continue
      grid.set(`${x1 + i},${y}`, ch)
    }
  }
  return { rect: { x1, y1, x2, y2 }, grid }
}

export function loadBlueprint(path = DEFAULT_BLUEPRINT_PATH) {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function iterRoadTiles(road) {
  const tiles = []
  const xMin = Math.min(road.x1, road.x2)
  const xMax = Math.max(road.x1, road.x2)
  const yMin = Math.min(road.y1, road.y2)
  const yMax = Math.max(road.y1, road.y2)
  for (let x = xMin; x <= xMax; x++) {
    for (let y = yMin; y <= yMax; y++) {
      tiles.push([x, y])
    }
  }
  return tiles
}

function isPaved(ch) {
  return ch === '='
}

function isQualityOrBetterSprinkler(ch) {
  return ch === 'S' || ch === 'I'
}

function isObstacle(ch) {
  return ch === 'o' || ch === 'T'
}

/**
 * Diff live tile maps against the blueprint and produce concrete next tasks.
 * `grid` may be merged from multiple `get_farm_layout(x1,y1,x2,y2)` calls.
 */
export function computeBlueprintDiff(blueprint, grid = new Map(), currentSaveId = '') {
  if (!blueprint) return null
  if (blueprint.saveId && currentSaveId && blueprint.saveId !== currentSaveId) {
    return null
  }
  const cropZone = blueprint.zones?.cropGrid || {}
  const artisanZone = blueprint.zones?.artisanBlock || {}
  const roads = Array.isArray(blueprint.roads) ? blueprint.roads : []

  // 1. Roads
  let roadTotal = 0
  let roadDone = 0
  let roadBlocked = 0
  const roadPending = []
  for (const r of roads) {
    const tiles = iterRoadTiles(r)
    let doneHere = 0
    let blockedHere = 0
    const missingHere = []
    for (const [x, y] of tiles) {
      const ch = grid.get(`${x},${y}`)
      if (ch === undefined) continue
      roadTotal++
      if (isPaved(ch)) { roadDone++; doneHere++ }
      else {
        if (isObstacle(ch)) { roadBlocked++; blockedHere++ }
        missingHere.push([x, y, ch])
      }
    }
    if (missingHere.length > 0) {
      roadPending.push({ id: r.id, label: r.label, x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, missing: missingHere.length, blocked: blockedHere, done: doneHere })
    }
  }

  // 2. Scarecrows (zero-loss perimeter)
  const scCoords = Array.isArray(cropZone.scarecrows) ? cropZone.scarecrows : []
  let scSeen = 0
  let scDone = 0
  const scMissing = []
  for (const [x, y] of scCoords) {
    const ch = grid.get(`${x},${y}`)
    if (ch === undefined) continue
    scSeen++
    if (ch === 'W') scDone++
    else scMissing.push([x, y, ch])
  }

  // 3. Quality Sprinklers (3x3 zero-overlap checkerboard)
  const qCoords = Array.isArray(cropZone.qualitySprinklers) ? cropZone.qualitySprinklers : []
  let qSeen = 0
  let qDone = 0
  const qOpen = []
  const qOnCrop = []
  for (const [x, y] of qCoords) {
    const ch = grid.get(`${x},${y}`)
    if (ch === undefined) continue
    qSeen++
    if (isQualityOrBetterSprinkler(ch)) qDone++
    else if (ch === '.' || ch === ',' || ch === '=') qOpen.push([x, y])
    else if (ch === 'u' || ch === 'C' || ch === 'd') qOnCrop.push([x, y])
  }

  // 4. Artisan Block (clear + furnace slots)
  const aRect = artisanZone.rect || null
  let aObstacles = 0
  let aClearSeen = 0
  let furnacesDone = 0
  const furnaceOpen = []
  if (aRect) {
    for (let x = aRect.x1; x <= aRect.x2; x++) {
      for (let y = aRect.y1; y <= aRect.y2; y++) {
        const ch = grid.get(`${x},${y}`)
        if (ch === undefined) continue
        aClearSeen++
        if (isObstacle(ch)) aObstacles++
      }
    }
  }
  for (const [x, y] of artisanZone.furnaces || []) {
    const ch = grid.get(`${x},${y}`)
    if (ch === undefined) continue
    if (ch === '#') furnacesDone++
    else if (ch === '.' || ch === '=') furnaceOpen.push([x, y])
  }

  // 5. Crop grid stray chests/blockers inside cropGrid
  const strayChestsInCrop = []
  if (cropZone.rect) {
    for (let x = cropZone.rect.x1; x <= cropZone.rect.x2; x++) {
      for (let y = cropZone.rect.y1; y <= cropZone.rect.y2; y++) {
        const ch = grid.get(`${x},${y}`)
        if (ch === 'B') strayChestsInCrop.push([x, y])
      }
    }
  }

  // 6. Prioritized zero-guesswork next tasks
  const tasks = []
  if (scSeen > 0 && scDone < 2 && scMissing.length > 0) {
    const [sx, sy] = scMissing[0]
    tasks.push(`P0 防乌鸦：craft Scarecrow(50木+1煤+20纤维) -> place_item 稻草人 @(${sx},${sy})`)
  }
  if (furnaceOpen.length > 0 && furnacesDone < 1) {
    const [fx, fy] = furnaceOpen[0]
    tasks.push(`P0 起步熔炉：craft Furnace(20铜矿+25石) -> place_item 熔炉 @(${fx},${fy})`)
  }
  if (qOpen.length > 0 || qOnCrop.length > 0) {
    const target = qOpen[0] || qOnCrop[0]
    tasks.push(`P0 优质洒水器网格(${qDone}/${qSeen || qCoords.length})：下一个空位 @(${target[0]},${target[1]})（凑 铁锭+金锭+精炼石英 后 place_sprinklers 或直摆）`)
  }
  if (aClearSeen > 0 && aObstacles > 0 && aRect) {
    tasks.push(`P1 清工匠区障碍：clear_zone(${aRect.x1},${aRect.y1},${aRect.x2},${aRect.y2})（还剩 ${aObstacles} 处树/杂物）`)
  }
  if (roadPending.length > 0) {
    const rp = roadPending[0]
    const action = rp.blocked > 0
      ? `先 clear_zone(${rp.x1},${rp.y1},${rp.x2},${rp.y2}) 清 ${rp.blocked} 处障，再 pave_path`
      : `pave_path(${rp.x1},${rp.y1},${rp.x2},${rp.y2}) 铺 ${rp.missing} 格`
    tasks.push(`P1 主路「${rp.label}」：${action}`)
  }
  if (strayChestsInCrop.length > 0) {
    const [cx, cy] = strayChestsInCrop[0]
    tasks.push(`P2 迁出压田箱子：@(${cx},${cy}) -> 移至箱子排 (89..92,21)`)
  }

  const pct = (done, total) => total > 0 ? Math.round((done / total) * 100) : 0
  return {
    style: blueprint.styleLabel || blueprint.style,
    saveId: blueprint.saveId,
    progress: {
      roads: { done: roadDone, total: roadTotal, pct: pct(roadDone, roadTotal) },
      scarecrows: { done: scDone, total: scSeen || scCoords.length, pct: pct(scDone, scSeen || scCoords.length) },
      qualitySprinklers: { done: qDone, total: qSeen || qCoords.length, pct: pct(qDone, qSeen || qCoords.length) },
      furnaces: { done: furnacesDone, total: (artisanZone.furnaces || []).length },
      artisanObstaclesLeft: aObstacles,
      strayChestsInCrop,
    },
    tasks: tasks.slice(0, 5),
  }
}

export function formatBlueprintDiffBlock(diff) {
  if (!diff) return ''
  const p = diff.progress
  const lines = [
    `【目标蓝图施工单 · ${diff.style} · ${diff.saveId}】`,
    `进度：主路 ${p.roads.done}/${p.roads.total}(${p.roads.pct}%) | 稻草人 ${p.scarecrows.done}/${p.scarecrows.total} | 优质洒水器 ${p.qualitySprinklers.done}/${p.qualitySprinklers.total}(${p.qualitySprinklers.pct}%) | 熔炉 ${p.furnaces.done}/${p.furnaces.total} | 工匠区障碍剩 ${p.artisanObstaclesLeft}`,
  ]
  if (diff.tasks.length > 0) {
    lines.push('精准下一步（照坐标执行，勿猜坐标）：')
    diff.tasks.forEach((t, i) => lines.push(`  ${i + 1}. ${t}`))
  } else {
    lines.push('当前可见蓝图格位全部对齐完工！')
  }
  return lines.join('\n')
}
