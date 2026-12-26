/**
 * Token-lean Stardew Valley strategy guide slicer & deterministic season rules.
 *
 * Instead of dumping ~118KB of wiki guides into every turn (which wastes tokens
 * and dilutes decision quality), this module enforces key rules in code and
 * injects only a ~500-char seasonal strategy card into the daily planner plus
 * a 2-4 line scenario hint per executor turn.
 */

export const CROP_TABLE = Object.freeze({
  春: Object.freeze([
    { name: '防风草', aliases: ['Parsnip'], days: 4, regrow: false, roi: '低（起步/社区中心）' },
    { name: '青豆', aliases: ['Green Bean', 'Bean'], days: 10, regrow: true, roi: '中（棚架再生）' },
    { name: '花椰菜', aliases: ['Cauliflower'], days: 12, regrow: false, roi: '高（罐头/CC）' },
    { name: '土豆', aliases: ['Potato'], days: 6, regrow: false, roi: '高（前中期性价比）' },
    { name: '草莓', aliases: ['Strawberry'], days: 8, regrow: true, roi: '极高（春13复活节买）' },
    { name: '羽衣甘蓝', aliases: ['Kale'], days: 6, regrow: false, roi: '中高（冲耕种经验）' },
    { name: '大蒜', aliases: ['Garlic'], days: 4, regrow: false, roi: '中' },
    { name: '郁金香', aliases: ['Tulip'], days: 6, regrow: false, roi: '低（送礼/蜂房）' },
    { name: '蓝爵士', aliases: ['Blue Jazz'], days: 7, regrow: false, roi: '低（送礼/蜂房）' },
    { name: '稻苗', aliases: ['Rice Shoot', '未碾米'], days: 8, regrow: false, roi: '中（靠水6天）' },
  ]),
  夏: Object.freeze([
    { name: '蓝莓', aliases: ['Blueberry'], days: 13, regrow: true, roi: '极高（反复采摘/果酱）' },
    { name: '甜瓜', aliases: ['Melon'], days: 12, regrow: false, roi: '高（酿酒/CC）' },
    { name: '杨桃', aliases: ['Starfruit'], days: 13, regrow: false, roi: '顶级（酿酒3150g，绿洲买）' },
    { name: '啤酒花', aliases: ['Hops'], days: 11, regrow: true, roi: '极高（小桶淡啤酒420g）' },
    { name: '辣椒', aliases: ['Hot Pepper'], days: 5, regrow: true, roi: '中（季末保底/CC）' },
    { name: '番茄', aliases: ['Tomato'], days: 11, regrow: true, roi: '中高（CC/再生）' },
    { name: '小麦', aliases: ['Wheat'], days: 4, regrow: false, crossSeason: ['夏', '秋'], roi: '中（季末垫脚/酿啤酒）' },
    { name: '萝卜', aliases: ['Radish'], days: 6, regrow: false, roi: '中（季末抢种）' },
    { name: '红叶卷心菜', aliases: ['Red Cabbage'], days: 9, regrow: false, roi: '高（CC布告栏）' },
    { name: '玉米', aliases: ['Corn'], days: 14, regrow: true, crossSeason: ['夏', '秋'], roi: '中高（跨夏秋/CC）' },
    { name: '向日葵', aliases: ['Sunflower'], days: 8, regrow: false, crossSeason: ['夏', '秋'], roi: '中（送海莉/油）' },
    { name: '虞美人', aliases: ['Poppy'], days: 7, regrow: false, roi: '中（CC大厨）' },
    { name: '夏季亮片', aliases: ['Summer Spangle'], days: 8, regrow: false, roi: '低（送礼/蜂房）' },
  ]),
  秋: Object.freeze([
    { name: '蔓越莓', aliases: ['Cranberry', 'Cranberries'], days: 7, regrow: true, roi: '极高（反复收/果酱）' },
    { name: '南瓜', aliases: ['Pumpkin'], days: 13, regrow: false, roi: '极高（罐头/酿酒/CC）' },
    { name: '茄子', aliases: ['Eggplant'], days: 5, regrow: true, roi: '中（再生/CC）' },
    { name: '甘薯', aliases: ['Yam'], days: 10, regrow: false, roi: '中高（CC）' },
    { name: '小白菜', aliases: ['Bok Choy'], days: 4, regrow: false, roi: '中（季末抢种）' },
    { name: '苋菜', aliases: ['Amaranth'], days: 7, regrow: false, roi: '中（任务）' },
    { name: '葡萄', aliases: ['Grape'], days: 10, regrow: true, roi: '中（棚架再生）' },
    { name: '洋蓟', aliases: ['Artichoke'], days: 8, regrow: false, roi: '中' },
    { name: '甜菜', aliases: ['Beet'], days: 6, regrow: false, roi: '中（绿洲买）' },
    { name: '玫瑰仙子', aliases: ['Fairy Rose'], days: 12, regrow: false, roi: '高（蜂房蜂蜜极赚）' },
    { name: '玉米', aliases: ['Corn'], days: 14, regrow: true, crossSeason: ['夏', '秋'], roi: '中高（秋末会死）' },
    { name: '向日葵', aliases: ['Sunflower'], days: 8, regrow: false, crossSeason: ['夏', '秋'], roi: '中（秋末会死）' },
    { name: '小麦', aliases: ['Wheat'], days: 4, regrow: false, crossSeason: ['夏', '秋'], roi: '中（秋末会死）' },
  ]),
})

const TREE_OR_MISC_SEED_RE = /橡子|枫树种子|松果|桃花心木|神秘树|苔藓|树苗|混合种子|混合花卉|草籽|上古|远古|纤维种子|茶苗|果树/
const SEASON_ORDER = ['春', '夏', '秋', '冬']

const SEASON_FESTIVALS = Object.freeze({
  春: '春13复活节(买草莓种) · 春24花舞节',
  夏: '夏11夏威夷宴会(带金星蛋/好菜) · 夏28月光水母起舞',
  秋: '秋16星露谷展览会 · 秋27万灵节(拿金南瓜)',
  冬: '冬8冰雪节 · 冬15-17夜市 · 冬25冬日星盛宴',
})

const SEASON_CC_FOCUS = Object.freeze({
  春: '春季采集(野山葵/黄水仙/韭葱/蒲公英)、春作物(防风草/青豆/花椰菜/土豆)',
  夏: '夏季采集(葡萄/甜豌豆/香味浆果)、夏作物(番茄/辣椒/蓝莓/甜瓜)',
  秋: '秋季采集(普通蘑菇/野梅/榛子/黑莓)、秋作物(玉米/茄子/南瓜/甘薯)',
  冬: '冬季采集(冬根/水晶果/雪山药/番红花)、挖矿冲层与升级工具',
})

function normalizeSeedLabel(item) {
  return String(item || '')
    .replace(/(?:种子|幼苗|种|Starter|Seeds|Shoot)\s*$/i, '')
    .trim()
}

function findCropEntries(item) {
  const raw = String(item || '').trim()
  const base = normalizeSeedLabel(raw)
  if (!base || TREE_OR_MISC_SEED_RE.test(raw)) return []
  const hits = []
  for (const season of Object.keys(CROP_TABLE)) {
    for (const c of CROP_TABLE[season]) {
      const matched = base === c.name
        || raw.includes(c.name)
        || c.aliases.some(a => base.toLowerCase() === a.toLowerCase() || raw.toLowerCase().includes(a.toLowerCase()))
      if (matched) hits.push({ ...c, season })
    }
  }
  return hits
}

function computeDaysLeftForCrop(crop, season, dayOfSeason) {
  const d = Math.max(1, Number(dayOfSeason) || 1)
  if (!season || !SEASON_ORDER.includes(season)) return 28 - d
  if (Array.isArray(crop.crossSeason) && season === '夏' && crop.crossSeason.includes('夏') && crop.crossSeason.includes('秋')) {
    return (28 - d) + 28
  }
  return 28 - d
}

/**
 * Deterministic check: can a crop seed mature before season end?
 * Returns { known, ok, cropName, daysNeeded, daysLeft, regrow, reason }.
 */
export function checkSeedSeasonFit({ item, season, day }) {
  const raw = String(item || '').trim()
  if (!raw || !/种子|seed|starter|shoot|豆|苗/i.test(raw) || TREE_OR_MISC_SEED_RE.test(raw)) {
    return { known: false, ok: true, cropName: raw, daysNeeded: 0, daysLeft: 0, regrow: false, reason: '' }
  }
  const hits = findCropEntries(raw)
  if (hits.length === 0) {
    return { known: false, ok: true, cropName: raw, daysNeeded: 0, daysLeft: 0, regrow: false, reason: '' }
  }
  if (!season || season === '冬') {
    return {
      known: true,
      ok: false,
      cropName: hits[0].name,
      daysNeeded: hits[0].days,
      daysLeft: 0,
      regrow: hits[0].regrow,
      reason: `当前是冬季，露天种不了「${hits[0].name}」（除非已有温室/姜岛）。`,
    }
  }
  const inSeason = hits.find(h => h.season === season)
  if (!inSeason) {
    const validSeasons = [...new Set(hits.map(h => h.season))].join('/')
    return {
      known: true,
      ok: false,
      cropName: hits[0].name,
      daysNeeded: hits[0].days,
      daysLeft: 28 - (Number(day) || 1),
      regrow: hits[0].regrow,
      reason: `「${hits[0].name}」是 ${validSeasons} 季作物，${season}季露天种下会枯死。`,
    }
  }
  const d = Math.max(1, Number(day) || 1)
  const daysLeft = computeDaysLeftForCrop(inSeason, season, d)
  if (inSeason.days > daysLeft) {
    return {
      known: true,
      ok: false,
      cropName: inSeason.name,
      daysNeeded: inSeason.days,
      daysLeft,
      regrow: inSeason.regrow,
      reason: `${season}${d}日买「${inSeason.name}」来不及成熟：需 ${inSeason.days} 天，剩余只有 ${daysLeft} 天（换季必枯死）。`,
    }
  }
  return {
    known: true,
    ok: true,
    cropName: inSeason.name,
    daysNeeded: inSeason.days,
    daysLeft,
    regrow: inSeason.regrow,
    reason: daysLeft <= inSeason.days + 3 && inSeason.regrow
      ? `注意：${season}${d}日种「${inSeason.name}」仅够收 1 茬（剩 ${daysLeft} 天），不如种短周期作物。`
      : '',
  }
}

/**
 * Compact (~450-650 char) seasonal strategy card injected into the daily planner.
 */
export function buildSeasonalGuideCard(state = {}) {
  const season = state.season || ''
  const day = Number(state.dayOfSeason) || 0
  const gold = Number(state.gold) || 0
  const bagSize = Number(state.bagSize) || 12
  const unreadMail = Number(state.unreadMail) || 0
  const daysLeft = day > 0 ? Math.max(0, 28 - day) : 0

  const lines = []
  lines.push(`【当季精炼攻略卡 · ${state.year ? `第${state.year}年` : ''}${season || '未知'}${day ? `${day}日` : ''}${day ? `（本季剩${daysLeft}天）` : ''}】`)

  if (season && CROP_TABLE[season]) {
    const feasible = CROP_TABLE[season]
      .filter(c => computeDaysLeftForCrop(c, season, day || 1) >= c.days)
      .slice(0, 5)
      .map(c => `${c.name}(${c.days}天/最晚${season}${Math.max(1, 28 - c.days)}日${c.crossSeason ? '/跨季' : ''})`)
    if (feasible.length > 0) {
      lines.push(`- 仍来得及的作物：${feasible.join('、')}`)
    } else {
      lines.push(`- 本季剩余天数(${daysLeft})已来不及种露天作物，把钱留给下季种子/建筑/工具升级。`)
    }
    lines.push(`- 本季CC重点：${SEASON_CC_FOCUS[season] || '查 bundle_info'}`)
    lines.push(`- 本季节日：${SEASON_FESTIVALS[season] || '无'}`)
  } else if (season === '冬') {
    lines.push(`- 冬季重心：露天无普通作物，全力下矿冲层、升级喷壶/镐/斧、建鸡舍畜棚、补 ${SEASON_CC_FOCUS.冬}。`)
    lines.push(`- 冬季节日：${SEASON_FESTIVALS.冬}`)
  }

  // Stage-specific high-leverage actions
  const stageTips = []
  if (Number(state.year) === 1 && season === '春' && day > 0 && day <= 13) {
    if (day === 1) stageTips.push('春1开局：买满防风草/留青豆+花椰菜+土豆各1(交CC)种下浇水，顺手砍50木造宝箱放农舍旁')
    else if (day <= 4) stageTips.push('春2-4冲金：务必读威利信拿竹鱼竿钓鱼赚钱，目标2000g升24格背包(SeedShop 7,18)，电视看天气与运势')
    else if (day <= 9) stageTips.push('春5+矿洞已开：先去矿洞触发马龙剧情免费领生锈的剑，挖铜矿/煤/铁造熔炉+稻草人，同步攒钱备春13草莓')
    else if (day <= 12) stageTips.push('春10-12冲刺：留足现金(至少1000g+)等春13复活节买草莓种子(100g/颗)，少买长周期杂种')
    else stageTips.push('春13复活节：今天参加节日买草莓种子(商店关门)，回来立刻种下浇水可收两茬！')
  }
  if (unreadMail > 0) stageTips.push(`读未读信${unreadMail}封(Farm 85,20，威利鱼竿/配方在信里)`)
  if (bagSize <= 12 && gold >= 2000) stageTips.push('优先升24格背包：SeedShop柜台蓝背包(7,18) interact，勿buy("背包扩容")')
  else if (bagSize === 24 && gold >= 10000) stageTips.push('可升36格背包：SeedShop(7,18) interact')
  if (gold >= 100 && !state.hasSilo) stageTips.push('起步链：熔炉(20铜矿+25石)→筒仓(100g+100石+10粘土+5铜锭)→罐头瓶/采集器→优质洒水器')
  if (stageTips.length > 0) lines.push(`- 阶段关键：${stageTips.join('；')}`)

  lines.push('- 铁律：除草/割草/枯作物只用镰刀(0体力)；挖远古斑点/耕地才用锄头；升级水壶挑雨天前。')
  return lines.join('\n')
}

/**
 * Ultra-lean 2-4 line scenario hint for each executor turn (zero bloat).
 */
export function buildTurnGuideHint(parsedState = {}) {
  const tips = []
  const season = parsedState.season || ''
  const day = Number(parsedState.dayOfSeason) || 0
  const gold = Number(parsedState.gold) || 0
  const bagSize = Number(parsedState.bagSize) || 12
  const unreadMail = Number(parsedState.unreadMail) || 0

  if (unreadMail > 0) {
    tips.push(`邮箱还有 ${unreadMail} 封未读信：Farm(85,20) interact 阅读（领鱼竿/任务/配方）。`)
  }
  if (bagSize <= 12 && gold >= 2000) {
    tips.push(`资金够升 24 格背包：调 fsm_shop_and_build(item="背包扩容")，代码会自动去 SeedShop(7,18) interact 蓝背包。`)
  }
  if (season && season !== '冬' && day >= 16) {
    const daysLeft = 28 - day
    const shortCrops = (CROP_TABLE[season] || [])
      .filter(c => computeDaysLeftForCrop(c, season, day) >= c.days)
      .slice(0, 4)
      .map(c => `${c.name}(${c.days}天)`)
    if (shortCrops.length) {
      tips.push(`${season}${day}日(剩${daysLeft}天)仅适合买：${shortCrops.join('、')}，长周期作物会来不及熟。`)
    } else {
      tips.push(`${season}${day}日(剩${daysLeft}天)别再买露天种子，留钱给下季/基建/工具。`)
    }
  }
  if (parsedState.inMine) {
    tips.push('矿洞策略：优先凑 5 的倍数层解锁电梯，血量<45% 先吃食物，铁矿40层+/金矿火水晶80层+。')
  }
  if (Number(parsedState.year) === 1 && season === '春' && day >= 5 && day <= 13 && !parsedState.hasStrongWeapon && !parsedState.weakWeapon) {
    tips.push('第1年春5+矿洞已开：先去 Mountain 矿洞触发剧情免费领剑，才能下矿挖煤/铜/铁！')
  }
  if (!tips.length) return ''
  return `\n\n📘【场景攻略提示】\n${tips.map(t => `- ${t}`).join('\n')}`
}
