/**
 * GOAL Menu + HTN Decomposition for the Stardew Day Director (P1).
 *
 * Each goal encodes:
 *  - precondition(parsed, ctx): deterministic check whether the goal is actionable now
 *  - plan(parsed, ctx): ordered list of { fsm, args, reason } steps
 *  - done(parsed, ctx): completion check (code-verifiable)
 *  - prereqGoals: fallback goals boosted when this goal stalls across days
 */

const SEASON_SEED = Object.freeze({
  春: '防风草种子',
  夏: '蓝莓种子',
  秋: '蔓越莓种子',
})

function dayOfWeekOf(parsed) {
  return parsed?.dayOfSeason ? ((parsed.dayOfSeason - 1) % 7) + 1 : 0 // 1=Mon..7=Sun
}

export const GOALS = Object.freeze({
  MORNING_CHORES: {
    id: 'MORNING_CHORES',
    title: '晨间农活与动物照料',
    category: 'routine',
    prereqGoals: [],
    precondition: (_p, ctx) => !ctx.morningDoneToday,
    done: (_p, ctx) => Boolean(ctx.morningDoneToday),
    plan: () => [{ fsm: 'fsm_morning_chores', args: {}, reason: '完成今日收获、浇水与动物照料' }],
  },

  SHIP_AND_TIDY: {
    id: 'SHIP_AND_TIDY',
    title: '出货变现与清理背包',
    category: 'housekeeping',
    prereqGoals: [],
    precondition: (p) => p.freeSlots <= 6 || p.trashCount > 0 || p.fishCount >= 4,
    done: (p) => p.freeSlots >= 8 && p.trashCount === 0 && p.fishCount < 4,
    plan: () => [{ fsm: 'fsm_ship_and_tidy', args: { craft_chest_if_full: true }, reason: '腾出背包空位并出货变现' }],
  },

  BUY_MILK_PAIL: {
    id: 'BUY_MILK_PAIL',
    title: '购买挤奶桶打通奶酪线',
    category: 'shop',
    prereqGoals: ['SHIP_AND_TIDY', 'FISH_FOR_GOLD'],
    precondition: (p, ctx) => Boolean(ctx.milkPailNeeded) && !p.hasMilkPail && p.gold >= 1000 && p.hour >= 9 && p.hour < 16 && p.freeSlots >= 1,
    done: (p, ctx) => Boolean(p.hasMilkPail) || !ctx.milkPailNeeded,
    plan: () => [{ fsm: 'fsm_shop_and_build', args: { action: 'buy', location: 'AnimalShop', item: '挤奶桶', count: 1 }, reason: 'Marnie 牧场购买挤奶桶(1000g)' }],
  },

  BUY_HAY: {
    id: 'BUY_HAY',
    title: '补买干草喂饱动物',
    category: 'shop',
    prereqGoals: ['SHIP_AND_TIDY', 'FISH_FOR_GOLD'],
    precondition: (p, ctx) => Boolean(ctx.hayNeeded) && p.gold >= 200 && p.hour >= 9 && p.hour < 16 && p.freeSlots >= 1,
    done: (_p, ctx) => !ctx.hayNeeded,
    plan: (p) => [{ fsm: 'fsm_shop_and_build', args: { action: 'buy', location: 'AnimalShop', item: '干草', count: Math.min(20, Math.floor(p.gold / 50)) }, reason: 'Marnie 牧场买干草喂动物' }],
  },

  CRAFT_SCARECROW: {
    id: 'CRAFT_SCARECROW',
    title: '制作并放置稻草人护苗',
    category: 'farm_build',
    prereqGoals: ['CLEAR_FARM_ZONE', 'MINE_IRON_40'],
    precondition: (p, ctx) => !ctx.scarecrowPlaced && p.season !== '冬' && p.energy >= 15 && p.hour < 22,
    done: (_p, ctx) => Boolean(ctx.scarecrowPlaced),
    plan: () => [{ fsm: 'fsm_farm_plot', args: { mode: 'craft_scarecrow' }, reason: '保护农田作物不被乌鸦吃掉' }],
  },

  BUY_SEASON_SEEDS: {
    id: 'BUY_SEASON_SEEDS',
    title: '采购当季高收益种子',
    category: 'shop',
    prereqGoals: ['SHIP_AND_TIDY', 'FISH_FOR_GOLD'],
    precondition: (p) => Boolean(SEASON_SEED[p.season]) && dayOfWeekOf(p) !== 3 && p.hour >= 9 && p.hour < 17 && p.gold >= 400 && p.freeSlots >= 2 && (p.dayOfSeason || 1) <= 22,
    done: (_p, ctx) => Boolean(ctx.seedsBoughtToday),
    plan: (p) => {
      const seed = SEASON_SEED[p.season] || '防风草种子'
      const budget = Math.max(200, Math.min(1600, p.gold - 300))
      const count = Math.max(4, Math.min(24, Math.floor(budget / 80)))
      return [{ fsm: 'fsm_shop_and_build', args: { action: 'buy', location: 'SeedShop', item: seed, count }, reason: `皮埃尔杂货店采购当季 ${seed}` }]
    },
  },

  CLEAR_FARM_ZONE: {
    id: 'CLEAR_FARM_ZONE',
    title: '清理农场障碍物扩展耕地',
    category: 'farm_build',
    prereqGoals: [],
    precondition: (p, ctx) => p.energy >= 25 && p.hour < 21 && !ctx.farmCleanDoneToday,
    done: (_p, ctx) => Boolean(ctx.farmCleanDoneToday),
    plan: (_p, ctx) => [{
      fsm: 'fsm_farm_plot',
      args: ctx.clearRect ? { mode: 'master_clear', ...ctx.clearRect } : { mode: 'master_clear' },
      reason: '清理农场障碍物与杂树，腾出施工空间',
    }],
  },

  BUILD_PLOT_CROP: {
    id: 'BUILD_PLOT_CROP',
    title: '开垦标准菜田并播种',
    category: 'farm_build',
    prereqGoals: ['BUY_SEASON_SEEDS', 'CLEAR_FARM_ZONE'],
    precondition: (p, ctx) => Boolean(ctx.cropRect) && p.season !== '冬' && p.energy >= 30 && p.hour < 21,
    done: (_p, ctx) => Boolean(ctx.plotBuiltToday),
    plan: (p, ctx) => [{
      fsm: 'fsm_farm_plot',
      args: { mode: 'build_plot', ...ctx.cropRect, seed: SEASON_SEED[p.season] || '防风草种子', sprinklers: true },
      reason: '按规划矩形清障开垦铺洒水器播种',
    }],
  },

  PAVE_MAIN_PATH: {
    id: 'PAVE_MAIN_PATH',
    title: '铺设农场主干道',
    category: 'farm_build',
    prereqGoals: ['CLEAR_FARM_ZONE'],
    precondition: (p, ctx) => Boolean(ctx.pathRect) && p.energy >= 20 && p.hour < 21 && !ctx.pathPavedToday,
    done: (_p, ctx) => Boolean(ctx.pathPavedToday),
    plan: (_p, ctx) => [{ fsm: 'fsm_farm_plot', args: { mode: 'pave_path', ...ctx.pathRect }, reason: '沿主干道铺木头小径' }],
  },

  QUALITY_SPRINKLER_GRID: {
    id: 'QUALITY_SPRINKLER_GRID',
    title: '网格升级优质洒水器',
    category: 'farm_build',
    prereqGoals: ['SMELT_CYCLE', 'MINE_GOLD_80', 'MINE_IRON_40'],
    precondition: (p) => p.hour < 21 && (p.ingots.iron >= 1 && p.ingots.gold >= 1 && p.ingots.refinedQuartz >= 1),
    done: (_p, ctx) => Boolean(ctx.sprinklerUpgradedToday),
    plan: () => [{ fsm: 'fsm_sprinkler_upgrade', args: { tier: 'quality', auto_craft: true, recycle_overlap: false }, reason: '合成并按最优网格部署优质洒水器' }],
  },

  SMELT_CYCLE: {
    id: 'SMELT_CYCLE',
    title: '收取机器成品并装炉炼锭',
    category: 'machines',
    prereqGoals: ['MINE_IRON_40'],
    precondition: (p) => p.hour < 22 && (p.ores.copper >= 5 || p.ores.iron >= 5 || p.ores.gold >= 5 || p.location === 'Farm'),
    done: (_p, ctx) => Boolean(ctx.machinesCycledToday),
    plan: () => [{ fsm: 'fsm_smelt_and_machines', args: { mode: 'cycle' }, reason: '收取机器成品并把背包/箱中矿石装炉' }],
  },

  REARRANGE_MACHINES: {
    id: 'REARRANGE_MACHINES',
    title: '整理机器区成排留缝',
    category: 'farm_build',
    prereqGoals: [],
    precondition: (p, ctx) => p.hour < 21 && !ctx.machinesRearrangedToday && Boolean(ctx.needsMachineReorg),
    done: (_p, ctx) => !ctx.needsMachineReorg || Boolean(ctx.machinesRearrangedToday),
    plan: () => [{ fsm: 'fsm_smelt_and_machines', args: { mode: 'rearrange' }, reason: '把被围死或零散机器重排进工匠区' }],
  },

  UPGRADE_PICKAXE: {
    id: 'UPGRADE_PICKAXE',
    title: '铁匠铺升级十字镐',
    category: 'upgrade',
    prereqGoals: ['SMELT_CYCLE', 'MINE_IRON_40', 'SHIP_AND_TIDY'],
    precondition: (p) => p.hasPickaxe && p.gold >= 2000 && p.hour >= 9 && p.hour < 16,
    done: (_p, ctx) => Boolean(ctx.toolUpgradedToday),
    plan: (p) => {
      const chain = []
      if (p.ores.iron >= 5 || p.ores.copper >= 5) {
        chain.push({ fsm: 'fsm_smelt_and_machines', args: { mode: 'smelt' }, reason: '先将矿石熔炼成足够金属锭' })
      }
      chain.push({ fsm: 'fsm_upgrade_tool', args: { tool: 'pickaxe' }, reason: '前往铁匠铺升级十字镐' })
      return chain
    },
  },

  UPGRADE_WATERING_CAN: {
    id: 'UPGRADE_WATERING_CAN',
    title: '雨天或冬季升级喷壶',
    category: 'upgrade',
    prereqGoals: ['SMELT_CYCLE', 'SHIP_AND_TIDY'],
    precondition: (p) => (p.raining || p.season === '冬') && p.gold >= 2000 && p.hour >= 9 && p.hour < 16,
    done: (_p, ctx) => Boolean(ctx.toolUpgradedToday),
    plan: () => [{ fsm: 'fsm_upgrade_tool', args: { tool: 'watering_can' }, reason: '趁雨天/冬季不耽误浇水升级喷壶' }],
  },

  BUILD_SILO: {
    id: 'BUILD_SILO',
    title: '找 Robin 建造筒仓攒干草',
    category: 'farm_build',
    prereqGoals: ['CLEAR_FARM_ZONE', 'SMELT_CYCLE', 'SHIP_AND_TIDY'],
    precondition: (p, ctx) => !ctx.hasSilo && dayOfWeekOf(p) !== 2 && p.gold >= 100 && p.hour >= 9 && p.hour < 17,
    done: (_p, ctx) => Boolean(ctx.hasSilo),
    plan: () => [{ fsm: 'fsm_shop_and_build', args: { action: 'build', location: 'ScienceHouse', building: 'Silo', materials: '木材,石头,粘土,铜锭' }, reason: '建造筒仓彻底解决干草短缺' }],
  },

  MINE_IRON_40: {
    id: 'MINE_IRON_40',
    title: '下矿 40 层采集铁矿与煤',
    category: 'mining',
    prereqGoals: ['SHIP_AND_TIDY'],
    precondition: (p) => p.hasPickaxe && p.energy >= 40 && p.freeSlots >= 8 && p.hour < 21,
    done: (p) => p.ores.iron >= 15 || p.energy < 35,
    plan: () => [{ fsm: 'fsm_mine_expedition', args: { target_item: '铁矿石', start_level: 40, levels: 5, buy_weapon_if_needed: true }, reason: '采集铁矿与煤炭推进工具/洒水器' }],
  },

  MINE_GOLD_80: {
    id: 'MINE_GOLD_80',
    title: '下矿 80 层采集金矿与火石英',
    category: 'mining',
    prereqGoals: ['MINE_IRON_40', 'UPGRADE_PICKAXE'],
    precondition: (p) => p.hasPickaxe && (p.deepestMineFloor >= 75 || p.deepestMineFloor === 0) && p.energy >= 45 && p.freeSlots >= 8 && p.hour < 21,
    done: (p) => p.ores.gold >= 10 || p.energy < 35,
    plan: () => [{ fsm: 'fsm_mine_expedition', args: { target_item: '金矿石', start_level: 80, levels: 5, buy_weapon_if_needed: true }, reason: '采集金矿与火石英做优质洒水器' }],
  },

  FORAGE_AND_CC: {
    id: 'FORAGE_AND_CC',
    title: '野外拾荒与社区中心/博物馆捐赠',
    category: 'progression',
    prereqGoals: [],
    precondition: (p, ctx) => p.freeSlots >= 3 && p.hour < 21 && !ctx.foragedToday,
    done: (_p, ctx) => Boolean(ctx.foragedToday),
    plan: () => [{ fsm: 'fsm_forage_and_cc', args: { focus: 'all' }, reason: '顺路采集当季野果并自动提交收集包/博物馆' }],
  },

  CRACK_GEODES: {
    id: 'CRACK_GEODES',
    title: '找 Clint 砸晶球并捐博物馆',
    category: 'progression',
    prereqGoals: ['SHIP_AND_TIDY'],
    precondition: (p) => p.hour >= 9 && p.hour < 16 && p.gold >= 100 && p.freeSlots >= 4 && p.bagItems.some(i => /晶球|Geode/i.test(i.name)),
    done: (p) => !p.bagItems.some(i => /晶球|Geode/i.test(i.name)),
    plan: () => [{ fsm: 'fsm_forage_and_cc', args: { focus: 'geodes' }, reason: '砸开背包里的晶球并捐给博物馆' }],
  },

  FISH_FOR_GOLD: {
    id: 'FISH_FOR_GOLD',
    title: '海边钓鱼赚取启动资金',
    category: 'income',
    prereqGoals: ['SHIP_AND_TIDY'],
    precondition: (p) => p.hasFishingRod && p.energy >= 35 && p.freeSlots >= 4 && p.hour < 21,
    done: (p) => p.energy < 30 || p.freeSlots < 4,
    plan: () => [{ fsm: 'fsm_fishing', args: { location: 'Beach', casts: 5, ship_after: true }, reason: '连钓变现攒钱' }],
  },

  SOCIAL_FESTIVAL_GIFT: {
    id: 'SOCIAL_FESTIVAL_GIFT',
    title: '参加节日或社交检查',
    category: 'social',
    prereqGoals: [],
    precondition: (p, ctx) => Boolean(ctx.festivalToday) || (p.hour >= 10 && p.hour < 20 && !ctx.socialCheckedToday),
    done: (_p, ctx) => Boolean(ctx.socialCheckedToday),
    plan: (_p, ctx) => [{ fsm: 'fsm_social_and_festival', args: { mode: ctx.festivalToday ? 'festival' : 'auto' }, reason: ctx.festivalToday ? '参加今日节日' : '检查生日与可送礼对象' }],
  },

  END_DAY_SLEEP: {
    id: 'END_DAY_SLEEP',
    title: '每日出货存箱并回屋就寝',
    category: 'routine',
    prereqGoals: [],
    precondition: (p) => p.hour >= 21 || (p.hour >= 18 && p.energyPct <= 0.18),
    done: () => false,
    plan: () => [{ fsm: 'fsm_end_day_sleep', args: {}, reason: '结束今天，结算收益并推进到下一天' }],
  },
})

export const GOAL_IDS = Object.freeze(Object.keys(GOALS))

export function getGoal(id) {
  return GOALS[id] || null
}
