/**
 * Deterministic Economy & Deadline Calculator for Stardew Valley.
 *
 * Inspired by the Balatro "external calculator" lesson: do NOT ask the LLM to do
 * crop/ROI/deadline mental arithmetic. Compute exact remaining-season harvests,
 * net profit per tile, profit per gold, affordable count, and idle-cash / empty-plot
 * opportunity costs in pure code, then inject a compact scannable board into the prompt.
 *
 * Zero I/O, deterministic, safe for Vitest.
 */

export const SEASON_LENGTH_DAYS = 28

/** Curated vanilla Stardew Valley crop economics (base quality, no Tiller bonus). */
export const CROP_TABLE = Object.freeze({
  春: Object.freeze([
    { name: '防风草', seed: '防风草种子', seedCost: 20, sellPrice: 35, growDays: 4, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '土豆', seed: '土豆种子', seedCost: 50, sellPrice: 80, growDays: 6, regrowDays: 0, avgYield: 1.25, shop: 'SeedShop' },
    { name: '花椰菜', seed: '花椰菜种子', seedCost: 80, sellPrice: 175, growDays: 12, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '青豆', seed: '青豆种子', seedCost: 60, sellPrice: 40, growDays: 10, regrowDays: 3, avgYield: 1, shop: 'SeedShop' },
    { name: '草莓', seed: '草莓种子', seedCost: 100, sellPrice: 120, growDays: 8, regrowDays: 4, avgYield: 1, shop: 'Festival' },
  ]),
  夏: Object.freeze([
    { name: '小麦', seed: '小麦种子', seedCost: 10, sellPrice: 25, growDays: 4, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '萝卜', seed: '萝卜种子', seedCost: 40, sellPrice: 90, growDays: 6, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '甜瓜', seed: '甜瓜种子', seedCost: 80, sellPrice: 250, growDays: 12, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '蓝莓', seed: '蓝莓种子', seedCost: 80, sellPrice: 50, growDays: 13, regrowDays: 4, avgYield: 3, shop: 'SeedShop' },
    { name: '啤酒花', seed: '啤酒花种子', seedCost: 60, sellPrice: 25, growDays: 11, regrowDays: 1, avgYield: 1, shop: 'SeedShop' },
    { name: '杨桃', seed: '杨桃种子', seedCost: 400, sellPrice: 750, growDays: 13, regrowDays: 0, avgYield: 1, shop: 'Oasis' },
  ]),
  秋: Object.freeze([
    { name: '白菜', seed: '白菜种子', seedCost: 50, sellPrice: 80, growDays: 4, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '苋菜', seed: '苋菜种子', seedCost: 70, sellPrice: 150, growDays: 7, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '山药', seed: '山药种子', seedCost: 60, sellPrice: 160, growDays: 10, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '南瓜', seed: '南瓜种子', seedCost: 100, sellPrice: 320, growDays: 13, regrowDays: 0, avgYield: 1, shop: 'SeedShop' },
    { name: '茄子', seed: '茄子种子', seedCost: 20, sellPrice: 60, growDays: 5, regrowDays: 5, avgYield: 1, shop: 'SeedShop' },
    { name: '蔓越莓', seed: '蔓越莓种子', seedCost: 240, sellPrice: 75, growDays: 7, regrowDays: 5, avgYield: 2, shop: 'SeedShop' },
  ]),
  冬: Object.freeze([]),
})

/** Simple food energy estimates for common early/mid-game Stardew snacks. */
const FOOD_ENERGY_RE = [
  { re: /^(?:沙拉|Salad)$/i, energy: 113 },
  { re: /^(?:奶酪|Cheese)$/i, energy: 125 },
  { re: /^(?:普通蘑菇|Common Mushroom)$/i, energy: 38 },
  { re: /^(?:紫蘑菇|Purple Mushroom)$/i, energy: 125 },
  { re: /^(?:红蘑菇|Red Mushroom)$/i, energy: -50 },
  { re: /^(?:黑莓|Blackberry)$/i, energy: 25 },
  { re: /^(?:美洲大树莓|Salmonberry)$/i, energy: 25 },
  { re: /^(?:野山葵|Wild Horseradish)$/i, energy: 13 },
  { re: /^(?:韭葱|Leek)$/i, energy: 40 },
  { re: /^(?:大鸡蛋|Large Egg|蛋|鸡蛋|Egg)$/i, energy: 25 },
  { re: /^(?:面包|Bread)$/i, energy: 50 },
  { re: /^(?:生命药水|Life Elixir)$/i, energy: 0 },
  { re: /^(?:field snack|工作小食|体力零食)$/i, energy: 45 },
]

/**
 * Days left in the current 28-day season if you plant TODAY (day 28 => 0 full days to grow).
 * Example: Spring 24 => 4 days left (24->25, 25->26, 26->27, 27->28).
 */
export function daysLeftInSeason(dayOfSeason) {
  const d = Number(dayOfSeason)
  if (!Number.isFinite(d) || d <= 0) return 0
  return Math.max(0, SEASON_LENGTH_DAYS - Math.min(SEASON_LENGTH_DAYS, Math.floor(d)))
}

/** Exact harvests achievable within `daysLeft` for one seed planted today. */
export function harvestsWithinDays(crop, daysLeft) {
  const left = Math.max(0, Math.floor(Number(daysLeft) || 0))
  if (!crop || crop.growDays > left) return 0
  if (crop.regrowDays > 0) {
    return 1 + Math.floor((left - crop.growDays) / crop.regrowDays)
  }
  return 1
}

/** Compute deterministic ROI metrics for every crop in the given season. */
export function evaluateSeasonCrops({ season, dayOfSeason, gold = 0, includeSpecialShops = false } = {}) {
  const daysLeft = daysLeftInSeason(dayOfSeason)
  const list = CROP_TABLE[season] || []
  const cash = Math.max(0, Math.floor(Number(gold) || 0))
  const results = []

  for (const crop of list) {
    if (!includeSpecialShops && crop.shop !== 'SeedShop') continue
    const harvests = harvestsWithinDays(crop, daysLeft)
    if (harvests <= 0) continue

    const grossPerTile = Math.round(crop.sellPrice * (crop.avgYield || 1) * harvests)
    const netPerTile = grossPerTile - crop.seedCost
    if (netPerTile <= 0) continue

    const cycleDays = crop.regrowDays > 0 ? daysLeft : crop.growDays
    const profitPerDay = Math.round((netPerTile / Math.max(1, cycleDays)) * 10) / 10
    const profitPerGold = Math.round((netPerTile / Math.max(1, crop.seedCost)) * 100) / 100
    const affordable = Math.floor(cash / crop.seedCost)

    // For single-harvest crops, count how many full sequential cycles fit in daysLeft.
    const cycles = crop.regrowDays > 0 ? 1 : Math.floor(daysLeft / crop.growDays)
    const seasonTileNet = crop.regrowDays > 0 ? netPerTile : netPerTile * cycles

    results.push({
      name: crop.name,
      seed: crop.seed,
      seedCost: crop.seedCost,
      growDays: crop.growDays,
      regrowDays: crop.regrowDays,
      harvests,
      grossPerTile,
      netPerTile,
      profitPerDay,
      profitPerGold,
      seasonTileNet,
      affordable,
      shop: crop.shop,
      // Re-investable cash baseline capped by 40 tiles for realistic single-day planting.
      cappedBatchNet: Math.min(affordable, 40) * netPerTile,
    })
  }

  results.sort((a, b) => (b.profitPerDay - a.profitPerDay) || (b.netPerTile - a.netPerTile))
  return { season, dayOfSeason, daysLeft, gold: cash, crops: results }
}

/** Estimate total positive edible energy currently carried in bag. */
export function estimateBagFoodEnergy(bagItems) {
  let total = 0
  let items = 0
  for (const it of Array.isArray(bagItems) ? bagItems : []) {
    const name = String(it?.name || '').trim()
    const count = Math.max(0, Number(it?.count) || 0)
    if (!name || count <= 0) continue
    for (const rule of FOOD_ENERGY_RE) {
      if (rule.re.test(name)) {
        if (rule.energy > 0) {
          total += rule.energy * count
          items += count
        }
        break
      }
    }
  }
  return { totalEnergy: total, foodCount: items }
}

/** Parse crop counts directly from raw state text without coupling to fsm-skills internals. */
export function extractPlotStats(rawText) {
  const txt = String(rawText || '')
  let totalCrops = 0
  for (const m of txt.matchAll(/生长中[：:][^\n]*?(?:x|×)\s*(\d+)/gi)) {
    totalCrops += Number(m[1]) || 0
  }
  const emptyM = txt.match(/空耕地\s*(\d+)\s*格/)
  const emptyTilled = emptyM ? Number(emptyM[1]) : null
  const seedInBagM = txt.match(/(?:^|\n)\s*\d+\s*[:：][^\n]*种子[^\n]*(?:x|×)\s*(\d+)/gi)
  const hasSeedBagMatch = Boolean(seedInBagM && seedInBagM.length > 0)
  return { totalCrops, emptyTilled, hasSeedBagMatch }
}

/**
 * Render a compact, high-signal deterministic calculator board for the turn prompt.
 * Highlights deadlines, best ROI crops, and quantifiable opportunity cost of idle cash/plots.
 */
export function formatEconomyBoard(parsed, options = {}) {
  if (!parsed || !parsed.season) return ''
  const daysLeft = daysLeftInSeason(parsed.dayOfSeason)
  const hour = Number.isFinite(parsed.hour) ? parsed.hour : 6
  const minute = Number.isFinite(parsed.minute) ? parsed.minute : 0
  const hoursUntilMidnight = Math.max(0, Math.round(((24 - (hour + minute / 60)) * 10)) / 10)
  const energy = Number.isFinite(parsed.energy) ? parsed.energy : 0
  const energyMax = Number.isFinite(parsed.energyMax) && parsed.energyMax > 0 ? parsed.energyMax : 270
  const food = estimateBagFoodEnergy(parsed.bagItems)
  const plots = options.plots || extractPlotStats(parsed.rawText)
  const effectiveEnergy = energy + food.totalEnergy

  const lines = []
  lines.push(`📊【代码算账面板 · 别心算】`)
  lines.push(
    `- 死线：距${parsed.season}末剩 **${daysLeft} 天** | 距 24:00 剩 **${hoursUntilMidnight}h** | 现金 **${parsed.gold}g** | 有效体力 **${energy}**/${energyMax}（背包食补≈+${food.totalEnergy}，合计≈${effectiveEnergy}）`,
  )

  if (parsed.season === '冬') {
    lines.push('- 种植：冬季室外无法种普通作物，优先**下矿/攒锭/升级工具/畜牧/备春播资金**。')
  }
  else {
    const evalRes = evaluateSeasonCrops({
      season: parsed.season,
      dayOfSeason: parsed.dayOfSeason,
      gold: parsed.gold,
    })
    if (evalRes.crops.length === 0) {
      lines.push(`- 种植：距季末仅 ${daysLeft} 天，**无任何普通作物能成熟**——禁止再买/种当季种子，现金留到下季初（避免亏本）。`)
    }
    else {
      const top = evalRes.crops.slice(0, 3)
      const best = top[0]
      const rows = top.map(c =>
        `${c.name}(${c.seedCost}g/${c.growDays}天${c.regrowDays ? `+续${c.regrowDays}天` : ''}→收${c.harvests}次, 净+${c.netPerTile}g/格, 日均+${c.profitPerDay}g, 现金可买${c.affordable}粒)`,
      )
      lines.push(`- 种子ROI(按日均净利排序)：${rows.join('；')}`)

      const emptyTilled = plots.emptyTilled
      if (emptyTilled !== null && emptyTilled > 0 && best.affordable > 0) {
        const plantable = Math.min(emptyTilled, best.affordable)
        const missedProfit = plantable * best.netPerTile
        lines.push(`- 机会成本：当前空耕地 **${emptyTilled} 格**、在种 ${plots.totalCrops} 株；按最优 ${best.name} 算，今天闲置这 ${plantable} 格≈少赚 **${missedProfit}g**。`)
      }
      else if (best.affordable >= 10 && plots.totalCrops < 15 && daysLeft >= best.growDays) {
        const batch = Math.min(best.affordable, 20)
        lines.push(`- 现金闲置提醒：在种仅 ${plots.totalCrops} 株而现金 ${parsed.gold}g 可买 ${best.affordable} 粒 ${best.name}；每闲置 ${batch} 粒种植位≈错过 **${batch * best.netPerTile}g** 净利。`)
      }
    }
  }

  // Quantitative stamina warning for mining / heavy clearing
  if (parsed.inMine && effectiveEnergy < 60) {
    lines.push(`- 下矿预警：总有效体力仅≈${effectiveEnergy}（低于 60），继续硬扛易体力耗尽晕倒，先回血或撤离。`)
  }
  else if (!parsed.inMine && hour >= 16 && hour < 17 && parsed.season !== '冬') {
    lines.push('- 商店死线：皮埃尔/木匠/渔具店 **17:00 打烊**（铁匠/玛妮 16:00），要买种或交升级立刻去。')
  }

  return `\n\n${lines.join('\n')}`
}
