/**
 * On-demand QQ tool catalog & progressive disclosure helper.
 *
 * Sending all 52+ OpenAI function schemas on every casual QQ reply burns ~4,500+
 * prompt tokens before the model reads a single chat line. Instead, we expose a
 * tiny core subset (~8 tools) by default plus `qq_tool_index`, and dynamically
 * unlock additional tool schemas in subsequent rounds only when queried.
 */

export const QQ_CORE_TOOL_NAMES = new Set<string>([
  'qq_send_message',
  'qq_send_voice',
  'qq_send_sticker',
  'qq_react_emoji',
  'qq_stay_silent',
  'qq_recall_memory',
  'qq_recent_history',
  'qq_note_event',
  'qq_tool_index',
])

export const QQ_TOOL_INDEX_DEF = {
  type: 'function',
  function: {
    name: 'qq_tool_index',
    description: '检索并解锁 QQ 扩展工具目录（发图/收表情/查记忆/记事/搜网页/历史检索/画图/提醒/事件待办/智能家居/OK脚本管家/星露谷/货币战争等）。遇到非常规能力需求时先按关键词查询，命中工具会在下一轮自动可用。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '关键词，如 记忆 / 历史 / 搜索 / 画图 / 表情 / 家居 / 脚本 / 货币战争 / 星露谷 / 提醒 / 工程师；留空返回分组总览',
        },
        limit: {
          type: 'number',
          description: '最多返回条目数（默认 12，上限 30）',
        },
      },
    },
  },
}

const KEYWORD_ALIASES: Record<string, string[]> = {
  家居: ['smarthome', 'xiaomi', 'device', 'xiaoai'],
  智能家居: ['smarthome', 'xiaomi', 'device', 'xiaoai'],
  小米: ['smarthome'],
  小爱: ['smarthome'],
  脚本: ['okm', 'farm', 'cwagent'],
  管家: ['okm'],
  原神: ['okm', 'bettergi'],
  星铁: ['okm', 'cwagent'],
  钓鱼: ['okm', 'maapetit'],
  货币战争: ['cwagent', 'okm'],
  星露谷: ['farm'],
  农场: ['farm'],
  记忆: ['remember', 'recall_memory'],
  记住: ['remember'],
  历史: ['search_history', 'recent_history', 'get_group_history'],
  翻记录: ['search_history', 'recent_history', 'get_group_history'],
  搜索: ['web_search', 'web_fetch'],
  联网: ['web_search', 'web_fetch'],
  网页: ['web_fetch', 'web_search'],
  攻略: ['web_search', 'web_fetch'],
  查: ['web_search', 'web_fetch'],
  资料: ['web_search', 'web_fetch'],
  剧情: ['web_search', 'web_fetch'],
  画图: ['draw_image'],
  发图: ['send_image', 'draw_image'],
  表情: ['send_sticker', 'collect_sticker', 'sticker_note', 'react_emoji'],
  收藏: ['collect_sticker', 'sticker_note'],
  看图: ['recall_image'],
  刚才那张图: ['recall_image'],
  提醒: ['reminder_add', 'reminder_list', 'reminder_cancel'],
  闹钟: ['reminder_add'],
  事件: ['note_event', 'list_events', 'cancel_event'],
  到时候: ['note_event', 'list_events'],
  记一下: ['note_event'],
  记下: ['note_event'],
  将来: ['note_event', 'list_events'],
  群: ['list_groups', 'peek_group', 'allow_group', 'get_group_history'],
  黑名单: ['manage_blacklist'],
  屏蔽: ['manage_blacklist'],
  无视: ['manage_blacklist'],
  机器人: ['manage_blacklist'],
  未读: ['get_unread', 'mark_read'],
  工程师: ['report_to_engineer', 'read_engineer', 'engineer_pending'],
  桌面: ['desktop_notify', 'tasks_list'],
  喊主人: ['desktop_notify'],
}

const DOMAIN_NOTES: Array<{ prefix: string, note: string }> = [
  {
    prefix: 'smarthome_',
    note: '【智能家居安全边界】先 smarthome_list_devices + smarthome_inspect_device 查设备与规格，绝不凭记忆猜；未点名的电视/热水器/电脑/空调插座绝不乱动。让小爱音箱用大肥鱼自己的声音说话请用 action="xiaoai_speak_custom"（若未授权先调用 action="xiaoai_auth_qr" 取二维码）。',
  },
  {
    prefix: 'okm_',
    note: '【OK脚本管家】支持 bettergi / m7a / maapetit / cwagent / child_session；切换任务遇冲突先 okm_stop 或传 restart=true，遇权限拒绝如实说明需要 elevate=true。',
  },
  {
    prefix: 'cwagent_',
    note: '【货币战争调度】优先用 cwagent_start / cwagent_status / cwagent_stop / cwagent_watch，勿虚报未调用的操作结果。',
  },
]

export function selectActiveQqTools(allAllowedTools: any[], unlockedToolNames?: Iterable<string>, forceAll = false): any[] {
  if (forceAll) return allAllowedTools
  const unlocked = new Set(unlockedToolNames || [])
  return allAllowedTools.filter((t) => {
    const name = String(t?.function?.name || '')
    return QQ_CORE_TOOL_NAMES.has(name) || unlocked.has(name)
  })
}

export function queryQqToolCatalog(
  allAllowedTools: any[],
  args: Record<string, unknown> = {},
  extras: { stickerSummary?: string } = {},
): Record<string, unknown> {
  const query = String(args.query || '').trim()
  const limit = Math.max(1, Math.min(30, Number(args.limit || 12) || 12))
  const list = allAllowedTools.map((t) => {
    const fn = t?.function || {}
    return {
      name: String(fn.name || ''),
      description: String(fn.description || ''),
      params: Object.keys(fn.parameters?.properties || {}),
    }
  }).filter(t => t.name)

  if (!query) {
    return {
      ok: true,
      total: list.length,
      coreTools: list.filter(t => QQ_CORE_TOOL_NAMES.has(t.name)).map(t => t.name),
      extendedTools: list.filter(t => !QQ_CORE_TOOL_NAMES.has(t.name)).map(t => ({
        name: t.name,
        summary: t.description.slice(0, 64),
      })),
      ...(extras.stickerSummary ? { stickerSummary: extras.stickerSummary } : {}),
      hint: '请带 query 参数调用 qq_tool_index（如 "家居" / "脚本" / "搜索" / "记忆" / "提醒"），命中工具将在下一轮自动解锁。',
    }
  }

  const rawTokens = query.toLowerCase().split(/[\s,，。？！、;/]+/).filter(Boolean)
  const expanded = new Set<string>(rawTokens)
  for (const tok of rawTokens) {
    for (const [k, aliases] of Object.entries(KEYWORD_ALIASES)) {
      if (tok.includes(k) || k.includes(tok)) {
        for (const a of aliases) expanded.add(a.toLowerCase())
      }
    }
  }

  const qLower = query.toLowerCase()
  const scored = list
    .map((item) => {
      const nameLower = item.name.toLowerCase()
      const hay = `${item.name} ${item.description} ${item.params.join(' ')}`.toLowerCase()
      let score = 0
      if (nameLower === qLower) score += 20
      else if (nameLower.includes(qLower)) score += 10
      if (hay.includes(qLower)) score += 5
      for (const tok of expanded) {
        if (nameLower.includes(tok)) score += 4
        else if (hay.includes(tok)) score += 2
      }
      return { item, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)

  const hits = scored.slice(0, limit).map(x => x.item)
  const matchedNames = hits.map(h => h.name)
  const domainNotes = DOMAIN_NOTES
    .filter(d => matchedNames.some(n => n.startsWith(d.prefix)))
    .map(d => d.note)

  return {
    ok: true,
    total: list.length,
    matched: scored.length,
    returned: hits.length,
    query,
    matchedNames,
    tools: hits,
    ...(domainNotes.length ? { usageNotes: domainNotes } : {}),
    ...(extras.stickerSummary && /表情|sticker|emoji/i.test(query) ? { stickerSummary: extras.stickerSummary } : {}),
    hint: hits.length ? '上述工具已为你当前回合解锁，下一轮即可直接按名调用。' : '未命中扩展工具，请换个关键词检索或核对权限。',
  }
}
