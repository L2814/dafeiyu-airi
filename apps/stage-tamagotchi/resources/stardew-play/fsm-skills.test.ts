import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCategoryStoreBatches,
  evaluateFsmCandidates,
  findSurplusProduceSlotToShip,
  FSM_STATUS,
  FSM_TOOL_NAMES,
  FSM_TOOLS,
  isShopClosedInHoursText,
  needsNewChestInStoreText,
  parseBagSection,
  parseCropCounts,
  parseExistingChestCoords,
  parseStardewState,
  pickChestPlacementTiles,
  pickCropSeedFromBag,
  pickSlotToFreeForChest,
  runFsmSkill,
} from './fsm-skills.mjs'

function makeState({
  day = '第 1 年 夏 12 日 10:30',
  gold = 6500,
  energy = '180/270',
  location = 'Farm (70, 20)',
  weather = '晴天',
  freeSlots = 12,
  bagLines = [
    '0: 铜十字镐',
    '1: 铜斧头',
    '2: 玻璃纤维棒',
    '3: 铁锭 x2',
    '4: 铜矿石 x10',
    '5: 煤炭 x4',
    '6: 钢制轻剑',
  ],
  extraMap = '',
} = {}) {
  return [
    `时间：${day}`,
    `地点：${location}`,
    `天气：${weather}`,
    `金钱：${gold}g`,
    `体力：${energy}`,
    '生命：100/100',
    `背包空位：${freeSlots}`,
    '最深矿层：55',
    '',
    '## 背包（36 格）',
    ...bagLines,
    extraMap,
  ].filter(Boolean).join('\n')
}

const tempDirs: string[] = []
function makeTempBoardDir() {
  const dir = mkdtempSync(join(tmpdir(), 'stardew-fsm-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

describe('FSM Skills & Dispatcher Cockpit', () => {
  it('exposes all 12 closed-loop FSM tools', () => {
    expect(FSM_TOOLS).toHaveLength(12)
    expect(FSM_TOOL_NAMES.has('fsm_upgrade_tool')).toBe(true)
    expect(FSM_TOOL_NAMES.has('fsm_mine_expedition')).toBe(true)
    expect(FSM_TOOL_NAMES.has('fsm_sprinkler_upgrade')).toBe(true)
    for (const t of FSM_TOOLS) {
      expect(t.type).toBe('function')
      expect(t.function.name.startsWith('fsm_')).toBe(true)
      expect(typeof t.function.description).toBe('string')
    }
  })

  it('parses BlindWhaleFarmer state text and computes candidate readiness accurately', () => {
    const raw = makeState({
      day: '第 1 年 夏 12 日 17:30',
      gold: 1500,
      energy: '220/270',
      freeSlots: 2,
      bagLines: ['0: 十字镐', '1: 湿透的报纸', '2: 鲈鱼 x3', '3: 鲤鱼 x2'],
    })
    const parsed = parseStardewState(raw)
    expect(parsed.day).toBe('1-夏-12')
    expect(parsed.hour).toBe(17)
    expect(parsed.gold).toBe(1500)
    expect(parsed.freeSlots).toBe(2)
    expect(parsed.hasPickaxe).toBe(true)
    expect(parsed.hasFishingRod).toBe(false)
    expect(parsed.trashCount).toBe(1)
    expect(parsed.fishCount).toBe(2)

    const cockpit = evaluateFsmCandidates(parsed, {
      morningDoneToday: true,
      boardText: '今天是夏威夷宴会节日！',
    })
    expect(cockpit).toContain('fsm_ship_and_tidy: [URGENT_READY]')
    expect(cockpit).toContain('fsm_morning_chores: [DONE_TODAY]')
    expect(cockpit).toContain('fsm_upgrade_tool: [SHOP_CLOSED]')
    expect(cockpit).toContain('fsm_mine_expedition: [WAIT_BAG_SPACE]')
    expect(cockpit).toContain('fsm_fishing: [BLOCKED]')
    expect(cockpit).toContain('fsm_social_and_festival: [PRIORITY_READY]')
    expect(cockpit).toContain('fsm_end_day_sleep: [DEFERRED]')
  })

  it('fsm_upgrade_tool enforces shop hours, ingot shortfall precheck, and chest auto-withdraw', async () => {
    // Case A: Closed shop never travels to Blacksmith
    const callsA: string[] = []
    const resClosed = await runFsmSkill('fsm_upgrade_tool', { tool: 'pickaxe' }, {
      callTool: async (name) => {
        callsA.push(name)
        if (name === 'get_state') return { text: makeState({ day: '第 1 年 夏 12 日 16:30' }), isError: false }
        if (name === 'shop_hours') return { text: '铁匠铺 09:00-16:00，已打烊关门', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(resClosed.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(resClosed.fsmResult.code).toBe('SHOP_CLOSED')
    expect(callsA).not.toContain('travel_to')
    expect(callsA).not.toContain('upgrade_tool')

    // Case B: Short ingots fails precheck with nextSuggestedFsm=fsm_smelt_and_machines
    const resShort = await runFsmSkill('fsm_upgrade_tool', { tool: 'pickaxe' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'shop_hours') return { text: '铁匠铺 09:00-16:00 营业中', isError: false }
        if (name === 'tool_status') return { text: '铜十字镐 (当前铜级，下次升钢级需铁锭x5+5000g)', isError: false }
        if (name === 'item_index') return { text: '铁锭：背包 2 个，箱子 1 个，共 3 个', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(resShort.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(resShort.fsmResult.code).toBe('NO_INGOTS')
    expect(resShort.fsmResult.nextSuggestedFsm).toBe('fsm_smelt_and_machines')

    // Case C: Bag 2 + Chest 3 => auto take_items -> travel Blacksmith -> upgrade_tool -> DONE
    const seq: string[] = []
    let upgradedGold = 6500
    const resOk = await runFsmSkill('fsm_upgrade_tool', { tool: 'pickaxe' }, {
      boardDir: makeTempBoardDir(),
      turn: 4,
      day: '1-夏-12',
      hour: 10,
      callTool: async (name) => {
        seq.push(name)
        if (name === 'get_state') return { text: makeState({ gold: upgradedGold }), isError: false }
        if (name === 'shop_hours') return { text: '铁匠铺 09:00-16:00 营业中', isError: false }
        if (name === 'tool_status') return { text: '铜十字镐 (当前铜级)', isError: false }
        if (name === 'item_index') return { text: '铁锭：背包 2 个，箱子 3 个，共 5 个', isError: false }
        if (name === 'upgrade_tool') { upgradedGold -= 5000; return { text: '成功委托升级钢十字镐', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(resOk.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(resOk.fsmResult.code).toBe('TOOL_UPGRADED')
    expect(seq.indexOf('take_items')).toBeGreaterThan(-1)
    expect(seq.indexOf('take_items')).toBeLessThan(seq.indexOf('travel_to'))
    expect(seq.indexOf('travel_to')).toBeLessThan(seq.indexOf('upgrade_tool'))
  })

  it('fsm_mine_expedition blocks full bag and infers target elevator with fallback', async () => {
    // Full bag cannot be cleared -> BAG_FULL
    const mineCallsFull: string[] = []
    const blocked = await runFsmSkill('fsm_mine_expedition', { target_item: '铁矿石' }, {
      callTool: async (name) => {
        mineCallsFull.push(name)
        if (name === 'get_state') return { text: makeState({ freeSlots: 4 }), isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(blocked.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(blocked.fsmResult.code).toBe('BAG_FULL')
    expect(mineCallsFull).not.toContain('explore_mine')

    // Target 金矿石 -> infers 80, falls back when elevator missing
    const expArgs: Record<string, unknown>[] = []
    let attempt = 0
    const mineOk = await runFsmSkill('fsm_mine_expedition', { target_item: '金矿石', levels: 5 }, {
      callTool: async (name, args) => {
        if (name === 'get_state') return { text: makeState({ freeSlots: 12 }), isError: false }
        if (name === 'mine_prep') return { text: '武器✅ 十字镐✅', isError: false }
        if (name === 'explore_mine') {
          attempt++
          expArgs.push(args)
          if (attempt === 1) return { text: '电梯到不了 80 层', isError: true }
          return { text: '下到第 58 层，采得金矿与煤', isError: false }
        }
        return { text: 'ok', isError: false }
      },
    })
    expect(mineOk.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(expArgs[0]).toMatchObject({ start_level: 80, levels: 5, target_item: '金矿石' })
    expect(expArgs[1]).not.toHaveProperty('start_level')
  })

  it('fsm_farm_plot verifies live layout diff and catches missing seeds', async () => {
    const noSeed = await runFsmSkill('fsm_farm_plot', { mode: 'build_plot', x1: 60, y1: 20, x2: 65, y2: 25, seed: '蓝莓种子' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'get_farm_layout') return { text: '手浇格数：40', isError: false }
        if (name === 'item_index') return { text: '蓝莓种子：背包 0，箱子 0，共 0', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(noSeed.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(noSeed.fsmResult.code).toBe('MISSING_SEEDS')

    let layoutStep = 0
    let reorgFlag = false
    const plotOk = await runFsmSkill('fsm_farm_plot', { mode: 'build_plot', x1: 60, y1: 20, x2: 65, y2: 25, seed: '蓝莓种子' }, {
      onReorgDone: () => { reorgFlag = true },
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'get_farm_layout') return { text: (++layoutStep === 1 ? '杂草20 耕地0' : '杂草0 耕地36 已种36'), isError: false }
        if (name === 'item_index') return { text: '蓝莓种子：背包 12，箱子 0，共 12', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(plotOk.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(plotOk.fsmResult.code).toBe('FARM_PLOT_VERIFIED')
    expect(reorgFlag).toBe(true)
  })

  it('fsm_fishing finds shoreline from char map and fsm_end_day_sleep prevents early sleep + logs telemetry', async () => {
    const charMapState = makeState({
      location: 'Beach',
      extraMap: [
        '## 文字地图 左上角坐标=(10, 10)',
        '10 .@..~',
        '11 .....',
      ].join('\n'),
    })
    const movedCoords: unknown[] = []
    let fishTry = 0
    const fishOk = await runFsmSkill('fsm_fishing', { location: 'Beach', casts: 3 }, {
      callTool: async (name, args) => {
        if (name === 'get_state') return { text: charMapState, isError: false }
        if (name === 'move_to') { movedCoords.push(args); return { text: 'arrived', isError: false } }
        if (name === 'fish') {
          fishTry++
          return fishTry === 1
            ? { text: '面前没有水，失败', isError: true }
            : { text: '钓到 3 条大海参', isError: false }
        }
        return { text: 'ok', isError: false }
      },
    })
    expect(fishOk.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(movedCoords[0]).toEqual({ x: 13, y: 10 })

    // Early daytime sleep guard
    const early = await runFsmSkill('fsm_end_day_sleep', {}, {
      callTool: async () => ({ text: makeState({ day: '第 1 年 夏 12 日 11:00', energy: '200/270' }), isError: false }),
    })
    expect(early.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(early.fsmResult.code).toBe('TOO_EARLY_TO_SLEEP')

    // Late sleep succeeds when day advances after sleep, and writes fsm-trace.jsonl telemetry
    const boardDir = makeTempBoardDir()
    let slept = false
    const late = await runFsmSkill('fsm_end_day_sleep', {}, {
      boardDir,
      turn: 19,
      day: '1-夏-12',
      hour: 22,
      callTool: async (name) => {
        if (name === 'sleep') { slept = true; return { text: '睡到第二天早上', isError: false } }
        if (name === 'get_state') {
          return {
            text: makeState({
              day: slept ? '第 1 年 夏 13 日 06:00' : '第 1 年 夏 12 日 22:40',
              energy: slept ? '270/270' : '15/270',
              location: 'FarmHouse (3, 5)',
            }),
            isError: false,
          }
        }
        return { text: '已出货并睡觉结算', isError: false }
      },
    })
    expect(late.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(late.fsmResult.code).toBe('DAY_SETTLED')
    const traceRaw = readFileSync(join(boardDir, 'fsm-trace.jsonl'), 'utf8').trim()
    const trace = JSON.parse(traceRaw)
    expect(trace.fsm).toBe('fsm_end_day_sleep')
    expect(trace.status).toBe('DONE')
    expect(trace.turn).toBe(19)
  })

  it('covers sprinkler upgrade, smelt precheck, shop/build gates, and morning milk-pail detection', async () => {
    // Sprinkler short mats
    const sprShort = await runFsmSkill('fsm_sprinkler_upgrade', { tier: 'quality' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'get_farm_layout') return { text: '手浇30格', isError: false }
        if (name === 'item_index') return { text: '优质洒水器：共 0\n铁锭：共 0\n金锭：共 0\n精炼石英：共 0', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(sprShort.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(sprShort.fsmResult.code).toBe('SHORT_SPRINKLER_MATS')

    // Smelt strict precheck fails cleanly without coal/ore
    const smeltFail = await runFsmSkill('fsm_smelt_and_machines', { mode: 'smelt' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'item_index') return { text: '铜矿石：共 2\n铁矿石：共 1\n煤炭：共 0', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(smeltFail.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(smeltFail.fsmResult.code).toBe('NO_SMELT_ORE_OR_COAL')

    // Shop closed on Robin build never calls build
    const buildCalls: string[] = []
    const shopClosed = await runFsmSkill('fsm_shop_and_build', { action: 'build', building: 'Silo' }, {
      callTool: async (name) => {
        buildCalls.push(name)
        if (name === 'get_state') return { text: makeState({ day: '第 1 年 夏 9 日 10:00' }), isError: false }
        if (name === 'shop_hours') return { text: '木匠铺周二今天休息关门', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(shopClosed.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(shopClosed.fsmResult.code).toBe('SHOP_CLOSED')
    expect(buildCalls).not.toContain('build')

    // Morning chores detects MISSING_MILK_PAIL cleanly as DONE + persistent flag (no PARTIAL repeat loop)
    let pailFlagged = false
    const morning = await runFsmSkill('fsm_morning_chores', { force: true }, {
      onMilkPailNeeded: () => { pailFlagged = true },
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'care_animals') return { text: '牛有奶可以收奶，需要挤奶桶（Marnie买）', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(morning.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(morning.fsmResult.code).toBe('MISSING_MILK_PAIL')
    expect(pailFlagged).toBe(true)

    // Morning chores NEED_HAY also sets persistent flag + returns DONE, and cockpit surfaces it only on shop row
    let hayFlagged = false
    const morningHay = await runFsmSkill('fsm_morning_chores', { force: true }, {
      onHayNeeded: () => { hayFlagged = true },
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'care_animals') return { text: '筒仓和背包里的干草都不够，食槽没喂满', isError: false }
        if (name === 'item_index') return { text: '干草：共 0', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(morningHay.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(morningHay.fsmResult.code).toBe('NEED_HAY')
    expect(hayFlagged).toBe(true)
    const cockpitHay = evaluateFsmCandidates(parseStardewState(makeState()), { morningDoneToday: true, hayNeeded: true })
    expect(cockpitHay).toContain('fsm_morning_chores: [DONE_TODAY]')
    expect(cockpitHay).toContain('fsm_shop_and_build: [CONDITIONAL]')
    expect(cockpitHay).toContain('★缺干草')

    // Substring collision guard: 硬木材 must NOT satisfy 木材 >= 50 when crafting Chest
    const woodCollision = await runFsmSkill('fsm_ship_and_tidy', { craft_chest_if_full: true }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ freeSlots: 2 }), isError: false }
        if (name === 'auto_store') return { text: '箱子满了', isError: true }
        if (name === 'item_index') return { text: '硬木材：共 80\n木材：共 10', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(woodCollision.fsmResult.status).toBe(FSM_STATUS.PARTIAL)
    expect(woodCollision.fsmResult.code).toBe('CHEST_FULL_NO_WOOD')
  })

  it('fixes shop_hours args/parsing, bag deadlock egg-escape, NO_SPACE_FREED, festival action, gift auto-interact, and PAVE_FAILED', async () => {
    // 1) shop_hours receives {} (no illegal `shop` arg) and only checks the target shop line
    const shopArgs: any[] = []
    const multiShopHours = [
      '· 铁匠铺（升级工具）｜09:00-16:00｜✅ 营业中',
      '· Marnie 牧场（干草）｜09:00-16:00｜✅ 营业中',
      '· 木匠铺（建造）｜09:00-17:00，周二休息｜今天休息关门',
    ].join('\n')
    expect(isShopClosedInHoursText(multiShopHours, 'AnimalShop')).toBe(false)
    expect(isShopClosedInHoursText(multiShopHours, 'ScienceHouse')).toBe(true)

    const marnieRes = await runFsmSkill('fsm_shop_and_build', { action: 'buy', location: 'AnimalShop', item: '干草', count: 2 }, {
      callTool: async (name, a) => {
        if (name === 'get_state') return { text: makeState({ gold: 433, freeSlots: 2 }), isError: false }
        if (name === 'shop_hours') { shopArgs.push(a); return { text: multiShopHours, isError: false } }
        if (name === 'buy') return { text: '购买干草 x2 成功', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(shopArgs[0]).toEqual({})
    expect(marnieRes.fsmResult.status).toBe(FSM_STATUS.DONE)

    // 2) parseBagSection parses stack counts even with trailing `[可食用 +25体力]` tags and Windows CRLF line endings
    const bagText = '## 背包（序号: 物品）\r\n0: 斧头（手持）\r\n6: 蛋 x22 [可食用 +25体力]\r\n9: 蛋 x22 [可食用 +25体力]\r\n7: 石头 x5【留着：社区中心】\r\n背包空位：0 个'
    const items = parseBagSection(bagText)
    expect(items.find(i => i.slot === 6)).toMatchObject({ name: '蛋', count: 22 })
    expect(findSurplusProduceSlotToShip({ bagItems: items })?.slot).toBe(6)

    // 3) fsm_ship_and_tidy ships one surplus egg slot when stuck at 0 freeSlots
    const shippedCalls: any[] = []
    let slotsNow = 0
    const escaped = await runFsmSkill('fsm_ship_and_tidy', { dry_run: false }, {
      callTool: async (name, a) => {
        if (name === 'get_state') return { text: makeState({ freeSlots: slotsNow, bagLines: ['0: 斧头（手持）', '6: 蛋 x22 [可食用 +25体力]', '9: 蛋 x22 [可食用 +25体力]'] }), isError: false }
        if (name === 'ship_items') { shippedCalls.push(a); slotsNow = 1; return { text: '已出货蛋 x22', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(shippedCalls).toEqual([{ item: '6', count: 22 }])
    expect(escaped.fsmResult.status).toBe(FSM_STATUS.DONE)

    // 4) fsm_ship_and_tidy honestly returns PARTIAL / NO_SPACE_FREED if still 0 slots
    const stuck = await runFsmSkill('fsm_ship_and_tidy', { dry_run: false }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ freeSlots: 0, bagLines: ['0: 斧头', '1: 锄头'] }), isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(stuck.fsmResult.status).toBe(FSM_STATUS.PARTIAL)
    expect(stuck.fsmResult.code).toBe('NO_SPACE_FREED')

    // 5) fsm_social_and_festival(auto) ignores board hint "festival enter→greet→start"
    const festCalls: any[] = []
    const autoSoc = await runFsmSkill('fsm_social_and_festival', { mode: 'auto' }, {
      callTool: async (name, a) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'get_board') return { text: '【近期节日】\n  · 6 天后 夏11日：夏威夷宴会（festival enter→greet→start）', isError: false }
        if (name === 'festival') { festCalls.push(a); return { text: '无节日', isError: true } }
        if (name === 'gift_info') return { text: '今日无已认识寿星', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(festCalls).toHaveLength(0)
    expect(autoSoc.fsmResult.code).toBe('SOCIAL_BRIEF')

    // 6) fsm_social_and_festival(festival) always passes action='enter'
    const festExplicit = await runFsmSkill('fsm_social_and_festival', { mode: 'festival' }, {
      callTool: async (name, a) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'festival') { festCalls.push(a); return { text: '今天没有节日', isError: true } }
        return { text: 'ok', isError: false }
      },
    })
    expect(festCalls).toEqual([{ action: 'enter' }])
    expect(festExplicit.fsmResult.code).toBe('NO_FESTIVAL_NOW')

    // 7) fsm_social_and_festival(gift) auto-interacts before gifting an unmet NPC
    const giftSeq: string[] = []
    const giftRes = await runFsmSkill('fsm_social_and_festival', { mode: 'gift', npc: '贾斯', item: '蛋' }, {
      callTool: async (name) => {
        giftSeq.push(name)
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'gift_info') return { text: '贾斯 还没认识（先和他聊一次天）', isError: false }
        if (name === 'item_index') return { text: '蛋：背包 22 个，箱子 0 个，共 22 个', isError: false }
        if (name === 'interact') return { text: '和 贾斯 打了招呼', isError: false }
        if (name === 'give_gift') return { text: '成功送给 贾斯 蛋', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(giftSeq.indexOf('interact')).toBeGreaterThan(-1)
    expect(giftSeq.indexOf('interact')).toBeLessThan(giftSeq.indexOf('give_gift'))
    expect(giftRes.fsmResult.status).toBe(FSM_STATUS.DONE)

    // 8) pave_path error never lies with code=PAVED_OK
    const paveFail = await runFsmSkill('fsm_farm_plot', { mode: 'pave_path', x1: 78, y1: 28, x2: 84, y2: 28 }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'item_index') return { text: '木头小径：背包 8 个，箱子 0 个，共 8 个\n木材：背包 4 个，箱子 0 个，共 4 个', isError: false }
        if (name === 'pave_path') return { text: '失败：没有干净的整行', isError: true }
        return { text: 'ok', isError: false }
      },
    })
    expect(paveFail.fsmResult.status).toBe(FSM_STATUS.BLOCKED)
    expect(paveFail.fsmResult.code).toBe('PAVE_FAILED')

    // 9) egg-escape triggers at <= 3 freeSlots too (picks larger duplicate stack)
    const shippedLow: any[] = []
    let lowSlots = 2
    const escapedLow = await runFsmSkill('fsm_ship_and_tidy', { dry_run: false }, {
      callTool: async (name, a) => {
        if (name === 'get_state') return { text: makeState({ freeSlots: lowSlots, bagLines: ['0: 斧头', '6: 蛋 x20 [可食用 +25体力]', '9: 蛋 x22 [可食用 +25体力]'] }), isError: false }
        if (name === 'ship_items') { shippedLow.push(a); lowSlots = 3; return { text: '已出货蛋 x22', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(shippedLow).toEqual([{ item: '9', count: 22 }])
    expect(escapedLow.fsmResult.status).toBe(FSM_STATUS.DONE)

    // 10) give_gift returning "今天已经给 ... 送过礼了" maps to PRECHECK_FAIL / ALREADY_GIFTED_TODAY
    const alreadyGifted = await runFsmSkill('fsm_social_and_festival', { mode: 'gift', npc: '贾斯', item: '蛋' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'gift_info') return { text: '贾斯 还没认识', isError: false }
        if (name === 'item_index') return { text: '蛋：背包 20 个，箱子 0 个，共 20 个', isError: false }
        if (name === 'give_gift') return { text: '失败：今天已经给 贾斯 送过礼了，每人每天只能送一次', isError: true }
        return { text: 'ok', isError: false }
      },
    })
    expect(alreadyGifted.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(alreadyGifted.fsmResult.code).toBe('ALREADY_GIFTED_TODAY')

    // 11) buy hitting "没有打开商店" re-opens shop once and retries buy
    let openCount = 0
    let buyCount = 0
    const buyRetry = await runFsmSkill('fsm_shop_and_build', { action: 'buy', location: 'SeedShop', item: '甜瓜种子', count: 2 }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ gold: 390, freeSlots: 2 }), isError: false }
        if (name === 'shop_hours') return { text: '· 皮埃尔杂货店｜09:00-17:00｜✅ 营业中', isError: false }
        if (name === 'open_shop') { openCount++; return { text: 'ok', isError: false } }
        if (name === 'buy') {
          buyCount++
          return buyCount === 1
            ? { text: '失败：没有打开商店，先用 open_shop', isError: true }
            : { text: '购买成功', isError: false }
        }
        return { text: 'ok', isError: false }
      },
    })
    expect(openCount).toBe(2)
    expect(buyCount).toBe(2)
    expect(buyRetry.fsmResult.status).toBe(FSM_STATUS.DONE)

    // 12) master_clear with omitted include_trees defaults to include_trees=true
    let clearZoneArgs: any = null
    await runFsmSkill('fsm_farm_plot', { mode: 'master_clear', x1: 72, y1: 22, x2: 84, y2: 28 }, {
      callTool: async (name, a) => {
        if (name === 'get_state') return { text: makeState({ energy: '240/270' }), isError: false }
        if (name === 'clear_zone') { clearZoneArgs = a; return { text: '已清理成树 3 棵', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(clearZoneArgs).toEqual({ x1: 72, y1: 22, x2: 84, y2: 28, include_trees: true })

    // 13) Zero-chest + 0 freeSlots deadlock: frees path slot -> crafts Chest -> places at non-blocking tile -> categorizes items
    expect(needsNewChestInStoreText('失败：这里和农场都没有你的箱子，没地方存。先 craft Chest（50 木材）+ place_item 放一个。')).toBe(true)
    expect(needsNewChestInStoreText('箱子满了')).toBe(true)
    const sampleLayout = [
      '【农场区块细查】(72,17)-(89,23)  第1年夏7日 13:30',
      '    234567890123456789',
      ' 17 ....~~~~~~~~~.....',
      ' 18 oT..~~~~~~~~~TT.~~',
      ' 19 ....~.......~.T...',
      ' 20 .oT.~~~~...~~~....',
      ' 21 ..................',
      ' 22 ,,,,,,,,,,,,,.....',
      ' 23 ,,.,,,,,,,,,,.....',
    ].join('\n')
    expect(pickChestPlacementTiles(sampleLayout, [], 2)).toEqual([{ x: 86, y: 21 }, { x: 87, y: 21 }])
    expect(pickChestPlacementTiles(sampleLayout, [{ x: 86, y: 21 }], 1)).toEqual([{ x: 87, y: 21 }])
    expect(parseExistingChestCoords('失败：还没有放过箱子。')).toEqual([])
    expect(parseExistingChestCoords('Farm (86,21)：木材 x33\nFarm (87, 21)：橡子 x1')).toEqual([{ x: 86, y: 21 }, { x: 87, y: 21 }])

    const fullClutteredBag = [
      '0: 斧头（手持）',
      '1: 锄头',
      '2: 香味浆果 x2 [可食用 +25体力]',
      '3: 十字镐',
      '4: 粘土 x3',
      '5: 喷壶（水 34/40）',
      '6: 蛋 x21 [可食用 +25体力]',
      '7: 石头 x16【留着：社区中心“建筑”要交】',
      '8: 木材 x83【留着：社区中心“建筑”要交】',
      '9: 橡子 [种子]',
      '10: 木头小径 x6',
      '11: 纤维 x15',
    ]
    const parsedFull = parseStardewState(makeState({ freeSlots: 0, bagLines: fullClutteredBag }))
    expect(pickSlotToFreeForChest(parsedFull).map(c => c.strategy)).toEqual(['pave_path', 'ship_surplus', 'eat_small_food'])
    const splitBatches = buildCategoryStoreBatches(parsedFull, [{ x: 86, y: 21 }, { x: 87, y: 21 }])
    expect(splitBatches).toEqual([
      { label: '建材与矿产箱', chest: { x: 86, y: 21 }, items: ['粘土', '石头', '木材', '纤维'] },
      { label: '种子与杂物箱', chest: { x: 87, y: 21 }, items: ['香味浆果', '橡子', '木头小径'] },
    ])

    let liveBag = [...fullClutteredBag]
    let liveFree = 0
    let chestCoordsLive: Array<{ x: number, y: number }> = []
    const seq: string[] = []
    let placedAt: any = null
    const storedCalls: any[] = []
    const tidyRes = await runFsmSkill('fsm_ship_and_tidy', { dry_run: false }, {
      callTool: async (name, a) => {
        seq.push(name)
        if (name === 'get_state') return { text: makeState({ freeSlots: liveFree, bagLines: liveBag }), isError: false }
        if (name === 'ship_haul') return { text: '没有可出货物品', isError: false }
        if (name === 'auto_store') {
          if (chestCoordsLive.length === 0) {
            return { text: '失败：这里和农场都没有你的箱子，没地方存。先 craft Chest（50 木材）+ place_item 放一个。', isError: true }
          }
          liveBag = liveBag.filter(l => !/粘土|纤维/.test(l))
          liveFree = 12 - liveBag.length
          return { text: '已存 粘土、纤维', isError: false }
        }
        if (name === 'item_index') return { text: '• 木材：背包 83 个；箱子：无', isError: false }
        if (name === 'pave_rect') {
          liveBag = liveBag.filter(l => !/木头小径/.test(l))
          liveFree = 12 - liveBag.length
          return { text: '成功铺了 6 格', isError: false }
        }
        if (name === 'craft') {
          expect(a).toEqual({ recipe: 'Chest', count: 1 })
          expect(liveFree).toBeGreaterThanOrEqual(1)
          liveBag = liveBag.map(l => l.startsWith('8:') ? '8: 木材 x33【留着：社区中心“建筑”要交】' : l)
          liveBag.push('10: 宝箱')
          liveFree = 12 - liveBag.length
          return { text: '制作 宝箱 x1 成功', isError: false }
        }
        if (name === 'list_chests') {
          return chestCoordsLive.length
            ? { text: chestCoordsLive.map(c => `Farm (${c.x},${c.y})：...`).join('\n'), isError: false }
            : { text: '失败：还没有放过箱子。', isError: true }
        }
        if (name === 'get_farm_layout') return { text: sampleLayout, isError: false }
        if (name === 'place_item') {
          placedAt = a
          chestCoordsLive.push({ x: a.x, y: a.y })
          liveBag = liveBag.filter(l => !/宝箱/.test(l))
          liveFree = 12 - liveBag.length
          return { text: `放置 宝箱 于 (${a.x},${a.y})`, isError: false }
        }
        if (name === 'store_items') {
          storedCalls.push(a)
          const wanted = String(a.items || '').split(',').filter(Boolean)
          liveBag = liveBag.filter(l => !wanted.some(w => l.includes(w)))
          liveFree = 12 - liveBag.length
          return { text: `已存入 ${a.items}`, isError: false }
        }
        return { text: 'ok', isError: false }
      },
    })
    expect(placedAt).toEqual({ item: '宝箱', x: 86, y: 21 })
    expect(seq.indexOf('pave_rect')).toBeLessThan(seq.indexOf('craft'))
    expect(storedCalls).toEqual([{ items: '石头,木材,香味浆果,橡子', x: 86, y: 21 }])
    expect(tidyRes.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(tidyRes.fsmResult.summary).toContain('新建并摆放宝箱 1 个')
    expect(liveFree).toBe(7)

    // 14) Planting guards: rejects tree seeds on crop plots, resolves crop='mixed' to bag/season seed, and verifies real crop count delta
    expect(parseCropCounts('## 作物\n生长中：萝卜 x2\n生长中：辣椒 x1\n空耕地 77 格')).toEqual({
      hasCropSection: true,
      totalCrops: 3,
      emptyTilled: 77,
    })
    expect(pickCropSeedFromBag(parseStardewState(makeState({ bagLines: ['0: 橡子 [种子]', '1: 甜瓜种子 x5 [种子]'] })))).toBe('甜瓜种子')
    expect(pickCropSeedFromBag(parseStardewState(makeState({ bagLines: ['0: 橡子 [种子]'] })))).toBe('')

    const acornRes = await runFsmSkill('fsm_farm_plot', { mode: 'plant_only', x1: 72, y1: 22, x2: 84, y2: 32, seed: '橡子' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState(), isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(acornRes.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(acornRes.fsmResult.code).toBe('TREE_SEED_ON_CROP_PLOT')

    const mixedNoSeed = await runFsmSkill('fsm_farm_plot', { mode: 'plant_only', x1: 72, y1: 22, x2: 84, y2: 32, crop: 'mixed' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ day: '第 1 年 夏 8 日 09:30', bagLines: ['0: 锄头'] }), isError: false }
        if (name === 'item_index') return { text: '蓝莓种子：背包 0，箱子 0，共 0', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(mixedNoSeed.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(mixedNoSeed.fsmResult.code).toBe('MISSING_SEEDS')
    expect(mixedNoSeed.fsmResult.missing).toEqual({ item: '蓝莓种子', total: 0 })

    let plantedNow = false
    const fakeNoPlant = await runFsmSkill('fsm_farm_plot', { mode: 'plant_only', x1: 72, y1: 22, x2: 84, y2: 32, crop: 'mixed' }, {
      callTool: async (name) => {
        if (name === 'get_state') {
          return {
            text: makeState({
              bagLines: ['0: 甜瓜种子 x5 [种子]'],
              extraMap: '## 作物\n生长中：萝卜 x3\n空耕地 77 格',
            }),
            isError: false,
          }
        }
        if (name === 'item_index') return { text: '甜瓜种子：背包 5，箱子 0，共 5', isError: false }
        if (name === 'get_farm_layout') return { text: plantedNow ? 'after' : 'before', isError: false }
        if (name === 'water_crops') { plantedNow = true; return { text: 'ok', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(fakeNoPlant.fsmResult.status).toBe(FSM_STATUS.BLOCKED)
    expect(fakeNoPlant.fsmResult.code).toBe('NO_SEEDS_PLANTED')
  })

  it('places a Chest already in bag before crafting, allows backpack purchase when full, and avoids empty gift_info', async () => {
    // 1. Bag full (0 free slots) with a Chest already inside -> places it directly without calling craft!
    const calls1: string[] = []
    let placedChest = false
    const shipRes = await runFsmSkill('fsm_ship_and_tidy', { craft_chest_if_full: true, deep_tidy: true }, {
      callTool: async (name) => {
        calls1.push(name)
        if (name === 'get_state') {
          return {
            text: makeState({
              freeSlots: placedChest ? 5 : 0,
              bagLines: placedChest
                ? ['0: 斧头', '1: 锄头', '2: 十字镐', '3: 喷壶']
                : ['0: 斧头', '1: 锄头', '2: 十字镐', '3: 喷壶', '4: 宝箱', '5: 木材 x78', '6: 纤维 x29'],
            }),
            isError: false,
          }
        }
        if (name === 'list_chests') return { text: placedChest ? '(82,21) 宝箱' : '失败：还没有放过箱子', isError: !placedChest }
        if (name === 'get_farm_layout') return { text: '空地 (82,21) (83,21)', isError: false }
        if (name === 'place_item') { placedChest = true; return { text: '摆放成功', isError: false } }
        if (name === 'auto_store') return { text: '已存入木材等', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(calls1).toContain('place_item')
    expect(calls1).not.toContain('craft')
    expect(shipRes.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(shipRes.fsmResult.code).toBe('SHIP_AND_TIDY_OK')

    // 2. Backpack upgrade uses SeedShop (7,18) interact even when freeSlots === 0
    const calls2: Array<[string, Record<string, unknown>]> = []
    let upgradedBag = false
    const buyRes = await runFsmSkill('fsm_shop_and_build', { action: 'buy', shop: 'SeedShop', item: '背包' }, {
      callTool: async (name, args) => {
        calls2.push([name, args])
        if (name === 'get_state') return { text: makeState({ day: '第 1 年 夏 14 日 10:00', gold: upgradedBag ? 1773 : 3773, freeSlots: upgradedBag ? 12 : 0 }), isError: false }
        if (name === 'shop_hours') return { text: '皮埃尔杂货店 09:00-17:00 营业中', isError: false }
        if (name === 'interact') { upgradedBag = true; return { text: '对话框：是否花 2000g 升级 24 格背包？选项：0:购买', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(calls2.some(([n, a]) => n === 'interact' && a.x === 7 && a.y === 18)).toBe(true)
    expect(calls2.some(([n]) => n === 'buy')).toBe(false)
    expect(buyRes.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(buyRes.fsmResult.code).toBe('BACKPACK_UPGRADED')

    // 3. Social auto mode never invokes gift_info({}) without npc
    const calls3: Array<[string, Record<string, unknown>]> = []
    const socRes = await runFsmSkill('fsm_social_and_festival', { mode: 'auto' }, {
      callTool: async (name, args) => {
        calls3.push([name, args])
        if (name === 'get_state') return { text: makeState(), isError: false }
        if (name === 'get_board') return { text: '【近期生日】\n  · 3 天后 夏17日：山姆生日', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(calls3.some(([n]) => n === 'gift_info')).toBe(false)
    expect(socRes.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(socRes.fsmResult.summary).toContain('山姆生日')
  })

  it('guards weeding without a scythe and explains SeedShop backpack upgrade failure', async () => {
    // 1. Missing scythe everywhere during weed-only master_clear -> PRECHECK_FAIL/MISSING_SCYTHE
    const noScytheCalls: string[] = []
    const noScytheRes = await runFsmSkill('fsm_farm_plot', { mode: 'master_clear', include_trees: false, x1: 86, y1: 13, x2: 91, y2: 26 }, {
      callTool: async (name) => {
        noScytheCalls.push(name)
        if (name === 'get_state') return { text: makeState({ bagLines: ['0: 斧头', '1: 锄头', '2: 十字镐', '3: 喷壶'] }), isError: false }
        if (name === 'item_index') return { text: '镰刀：背包 0，箱子 0，共 0', isError: false }
        if (name === 'get_farm_layout') return { text: '杂草10', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(noScytheRes.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(noScytheRes.fsmResult.code).toBe('MISSING_SCYTHE')
    expect(noScytheCalls).not.toContain('clear_zone')

    // 2. Scythe in chest -> auto take_items before clear_zone
    const chestScytheCalls: string[] = []
    const chestScytheRes = await runFsmSkill('fsm_farm_plot', { mode: 'master_clear', include_trees: false, x1: 86, y1: 13, x2: 91, y2: 26 }, {
      callTool: async (name) => {
        chestScytheCalls.push(name)
        if (name === 'get_state') return { text: makeState({ bagLines: ['0: 斧头', '1: 锄头', '2: 十字镐', '3: 喷壶'] }), isError: false }
        if (name === 'item_index') return { text: '镰刀：背包 0，箱子 1，共 1', isError: false }
        if (name === 'get_farm_layout') return { text: '杂草10', isError: false }
        if (name === 'clear_zone') return { text: '清理了 8/8 处', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(chestScytheCalls).toContain('take_items')
    expect(chestScytheCalls).toContain('clear_zone')
    expect(chestScytheRes.fsmResult.status).toBe(FSM_STATUS.DONE)

    // 3. SeedShop (7,18) backpack upgrade fails cleanly with LOW_GOLD if < 2000g
    const bpLowRes = await runFsmSkill('fsm_shop_and_build', { action: 'buy', location: 'SeedShop', item: '背包扩容' }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ gold: 1251, freeSlots: 4 }), isError: false }
        if (name === 'shop_hours') return { text: '皮埃尔杂货店 09:00-17:00 营业中', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(bpLowRes.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(bpLowRes.fsmResult.code).toBe('LOW_GOLD')

    // 4. Blocks buying seeds that cannot mature before season end
    const lateSeedRes = await runFsmSkill('fsm_shop_and_build', { action: 'buy', location: 'SeedShop', item: '甜瓜种子', count: 10 }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ day: '第 1 年 夏 20 日 10:00', gold: 3000, freeSlots: 6 }), isError: false }
        if (name === 'shop_hours') return { text: '皮埃尔杂货店 09:00-17:00 营业中', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(lateSeedRes.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(lateSeedRes.fsmResult.code).toBe('SEED_SEASON_MISMATCH')

    // 5. Morning chores auto-reads up to 3 unread letters at Farm (85,20)
    let mailReads = 0
    const mornRes = await runFsmSkill('fsm_morning_chores', { force: true }, {
      callTool: async (name, args) => {
        if (name === 'get_state') return { text: `${makeState({ location: 'Farm', freeSlots: 6 })}\n邮箱里有 5 封未读信件：邮箱在 Farm 的 (85,20)`, isError: false }
        if (name === 'interact' && args.x === 85 && args.y === 20) { mailReads++; return { text: '对话框：威利送你一把竹鱼竿', isError: false } }
        return { text: 'ok', isError: false }
      },
    })
    expect(mailReads).toBe(3)
    expect(mornRes.fsmResult.status).toBe(FSM_STATUS.DONE)
    expect(mornRes.fsmResult.summary).toContain('已读信 3 封')

    // 6. mine_prep showing "武器❌缺 镐子✅ ... 还缺武器/镐子" must report MISSING_WEAPON, not MISSING_PICKAXE
    const mpRes = await runFsmSkill('fsm_mine_expedition', { levels: 5 }, {
      callTool: async (name) => {
        if (name === 'get_state') return { text: makeState({ freeSlots: 8 }), isError: false }
        if (name === 'mine_prep') return { text: '成功：现在 武器❌缺 镐子✅ 石头13个。还缺武器/镐子，先解决再下矿（武器去冒险者公会买）。', isError: false }
        return { text: 'ok', isError: false }
      },
    })
    expect(mpRes.fsmResult.status).toBe(FSM_STATUS.PRECHECK_FAIL)
    expect(mpRes.fsmResult.code).toBe('MISSING_WEAPON')
  })
})
