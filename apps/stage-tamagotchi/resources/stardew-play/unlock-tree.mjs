/**
 * Pure early-game & progression unlock dependency evaluator.
 *
 * Uses live engine facts from `farm_unlocks` (or parsed `get_state` fallback)
 * to tell the FSM layer and dispatcher which prerequisite cutscene / action
 * unlocks fishing, combat, farming protection, and the Community Center.
 */

export function parseAnchorsJson(text) {
  const m = String(text || '').match(/ANCHORS_JSON=(\{[^\n]+\})/)
  if (!m) return null
  try {
    return JSON.parse(m[1])
  } catch {
    return null
  }
}

export function parseUnlocksJson(text) {
  const m = String(text || '').match(/UNLOCKS_JSON=(\{[^\n]+\})/)
  if (!m) return null
  try {
    return JSON.parse(m[1])
  } catch {
    return null
  }
}

/**
 * Returns ordered actionable unlock nodes that are currently available & unmet.
 */
export function computeNextUnlocks(u) {
  if (!u || typeof u !== 'object') return []
  const totalDays = Number(u.totalDays || 0)
  const timeOfDay = Number(u.timeOfDay || 600)
  const hour = Math.floor(timeOfDay / 100)
  const raining = Boolean(u.raining)
  const actions = []

  if (Number(u.unreadMail || 0) > 0 && u.mailbox) {
    actions.push({
      id: 'read_mail',
      priority: 100,
      location: 'Farm',
      target: u.mailbox,
      fsm: 'fsm_morning_chores',
      reason: `邮箱有 ${u.unreadMail} 封未读信件（坐标 ${u.mailbox.x},${u.mailbox.y}）`,
    })
  }

  // Willy's Bamboo Pole is triggered by visiting Beach (06:00-17:00 on Day 2+), NOT attached in mail.
  if (!u.hasFishingRod && totalDays >= 2 && hour >= 6 && hour < 17) {
    actions.push({
      id: 'willy_rod',
      priority: 95,
      location: 'Beach',
      fsm: 'fsm_fishing',
      reason: '尚未拿到威利竹鱼竿：晴/雨白天前往 Beach 触发威利过场即可免费领取',
    })
  }

  // Community Center unlocks on sunny Day 5+ 08:00-13:00 entering Town from BusStop.
  if (!u.ccUnlocked && totalDays >= 5 && !raining && hour >= 8 && hour < 13) {
    actions.push({
      id: 'cc_unlock',
      priority: 90,
      location: 'Town',
      via: 'BusStop',
      fsm: 'fsm_forage_and_cc',
      reason: '社区中心未开放：晴天 08:00-13:00 从 BusStop 走入 Town 触发镇长过场解锁',
    })
  }

  // Marlon's free Rusty Sword triggers when entering Mine on Day 5+.
  if (!u.hasWeapon && totalDays >= 5 && hour >= 6 && hour < 24) {
    actions.push({
      id: 'mine_sword',
      priority: 85,
      location: 'Mine',
      fsm: 'fsm_mine_expedition',
      reason: '尚无武器：Day 5+ 前往 Mine 触发马龙过场可免费获得生锈的剑',
    })
  }

  if (u.scarecrowRecipeKnown === false) {
    actions.push({
      id: 'scarecrow_recipe',
      priority: 30,
      blockedBy: 'farming_level_1',
      fsm: 'fsm_farm_plot',
      reason: `稻草人配方尚未解锁（当前耕种等级 ${Number(u.farmingLevel || 0)}，需升至 1 级）`,
    })
  }

  return actions.sort((a, b) => b.priority - a.priority)
}

export function formatUnlockBanner(unlocks) {
  const next = computeNextUnlocks(unlocks)
  if (next.length === 0) return ''
  return next.map(a => `- [${a.id}] ${a.reason}`).join('\n')
}
