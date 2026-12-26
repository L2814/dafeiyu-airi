import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_EXTERNAL_CATALOG_DIR = process.env.AIRI_TOOLS_DIR || 'C:\\tmp\\airi-tools'

const CATEGORY_LABELS = {
  catalog: '工具目录检索 (先查后用)',
  live2d: 'Live2D 表情与动作控制',
  memory: '长期记忆检索与保存',
  schedule: '定时提醒与任务调度',
  qq: 'QQ 状态 / 消息读取与发送',
  workspace: '工作区文件 / Shell / 网页 / 截屏 / 浏览器',
  conductor: '多子窗口任务总指挥 (Conductor)',
  helper: '时间 / 日报 / 天气 / 快速笔记',
  daily_grind: '原神 / BetterGI 日常脚本与状态',
  comm: '多 Agent 协同总线 (DSH)',
  runtime: '运行状态与核心依赖安装',
  remote_node: '远端桌面扩展节点',
  external_mcp: '外部 MCP 服务工具 (游戏 / 家居 / 扩展)',
}

const KNOWN_MCP_DESCRIPTIONS = {
  game_pack: '游戏统一攻略与桥接代理 (game_pack_catalog / game_skill_search / game_bridge_call 等)',
  game_orch: '游戏服务编排启停与状态 (game_up / game_down / game_status)',
  bettergi: 'BetterGI 自动化任务与采集桥接',
  daily_grind: '每日游戏托管账本与巡检桥接',
  agent_comm: '外部多 Agent 通讯总线 (18795)',
  feyagate: '本机智能家居网关 (米家/涂鸦等 device_list / xiaomi_set_property)',
  stardew: '星露谷 MCP 游戏桥 (18080)',
  factorio: '异星工厂 MCP 游戏桥 (18084)',
  rimworld: '环世界 MCP 游戏桥 (18087)',
  minecraft: 'Minecraft MCP 游戏桥 (18083)',
  vrc_library: 'VRChat 资产库 MCP 服务',
}

export function classifyBuiltinTool(name) {
  const n = String(name || '')
  if (n === 'tool_index') return 'catalog'
  if (n.startsWith('live2d_')) return 'live2d'
  if (n.startsWith('xiaoai_')) return 'comm'
  if (n.startsWith('memory_')) return 'memory'
  if (n.startsWith('schedule_')) return 'schedule'
  if (n.startsWith('qq_')) return 'qq'
  if (n.startsWith('conductor_')) return 'conductor'
  if (n.startsWith('helper_')) return 'helper'
  if (n.startsWith('bgi_') || n.startsWith('daily_')) return 'daily_grind'
  if (n.startsWith('comm_')) return 'comm'
  if (n.startsWith('airi_')) return 'runtime'
  if (['fs_read', 'fs_write', 'shell_exec', 'web_search', 'web_fetch', 'screen_capture', 'camera_look', 'browser_open'].includes(n))
    return 'workspace'
  return 'runtime'
}

export function estimateToolRisk(name, description = '') {
  const hay = `${name} ${description}`.toLowerCase()
  if (/\b(delete|remove|kill|abort|stop|reset|shell_exec|install|set_property|execute_action)\b/.test(hay))
    return '高'
  if (/\b(write|save|send|create|dispatch|run|open|perform|prepare|mark)\b/.test(hay))
    return '中'
  return '低'
}

function loadExternalCatalogTools(externalDir = DEFAULT_EXTERNAL_CATALOG_DIR) {
  try {
    const idxFile = join(externalDir, 'index.json')
    if (!existsSync(idxFile)) return []
    const parsed = JSON.parse(readFileSync(idxFile, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(parsed?.tools)) return []
    return parsed.tools
      .filter(t => t && t.name && t.source === 'mcp')
      .map(t => ({
        name: String(t.name),
        server: String(t.server || 'external'),
        source: 'external_mcp',
        category: t.server === 'airi_builtin' ? classifyBuiltinTool(t.name) : `mcp:${t.server || 'external'}`,
        risk: String(t.risk || estimateToolRisk(t.name, t.description)),
        description: String(t.description || '').replace(/\s+/g, ' ').trim(),
        params: Array.isArray(t.params) ? t.params : Object.keys(t.inputSchema?.properties || {}),
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        call: t.server ? `tools.${t.server}.${String(t.name).replace(/[^a-zA-Z0-9_-]/g, '_')}(args)` : String(t.name),
      }))
  }
  catch {
    return []
  }
}

export function buildLiveToolCatalog(cfg, {
  builtinTools = [],
  remoteNodes = [],
  mcpServers = {},
  externalCatalogDir = DEFAULT_EXTERNAL_CATALOG_DIR,
} = {}) {
  const entries = []
  const seenKey = new Set()

  for (const tool of builtinTools) {
    if (!tool?.name) continue
    const key = `airi_builtin:${tool.name}`
    if (seenKey.has(key)) continue
    seenKey.add(key)
    entries.push({
      name: tool.name,
      server: 'airi_builtin',
      source: 'builtin',
      category: classifyBuiltinTool(tool.name),
      risk: estimateToolRisk(tool.name, tool.description),
      description: String(tool.description || tool.name).replace(/\s+/g, ' ').trim(),
      params: Object.keys(tool.inputSchema?.properties || {}),
      inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      call: `tools.airi_builtin.${tool.name}(args) 或直接调用 ${tool.name}`,
    })
  }

  for (const node of remoteNodes) {
    for (const tool of node?.tools || []) {
      if (!tool?.name) continue
      const key = `node:${node.id || node.name}:${tool.name}`
      if (seenKey.has(key)) continue
      seenKey.add(key)
      entries.push({
        name: tool.name,
        server: `node:${node.name || node.id || 'remote'}`,
        source: 'remote',
        category: 'remote_node',
        risk: estimateToolRisk(tool.name, tool.description),
        description: String(tool.description || tool.name).replace(/\s+/g, ' ').trim(),
        params: Object.keys(tool.inputSchema?.properties || {}),
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        call: `tools.airi_builtin.${tool.name}(args)`,
      })
    }
  }

  // Merge external MCP definitions cached on disk (e.g. game_pack, feyagate, stardew) without blocking startup.
  for (const ext of loadExternalCatalogTools(externalCatalogDir)) {
    const key = `${ext.server}:${ext.name}`
    if (seenKey.has(key) || (ext.server === 'airi_builtin' && seenKey.has(`airi_builtin:${ext.name}`)))
      continue
    seenKey.add(key)
    entries.push(ext)
  }

  const activeMcpServers = Object.entries(mcpServers || {})
    .filter(([, v]) => v && v.enabled !== false && v.disabled !== true)
    .map(([name]) => ({
      name,
      description: KNOWN_MCP_DESCRIPTIONS[name] || `${name} MCP 服务`,
    }))

  const byCategory = new Map()
  for (const item of entries) {
    const list = byCategory.get(item.category) || []
    list.push(item)
    byCategory.set(item.category, list)
  }

  return {
    total: entries.length,
    catalogFile: join(cfg.workspaceDir, 'TOOLS.md'),
    entries,
    categories: [...byCategory.entries()].map(([category, list]) => ({
      category,
      label: CATEGORY_LABELS[category] || category,
      count: list.length,
      tools: list.map(t => t.name),
    })),
    mcpServers: activeMcpServers,
  }
}

export function renderToolsCatalogMarkdown(catalog) {
  const lines = [
    '# AIRI 运行时工具目录（自动生成，按需查阅）',
    '',
    `> 共收录 **${catalog.total}** 个工具。找工具先用 \`tool_index({ query: "关键词" })\` 检索；确需查阅本文件时只读相关片段，勿整读全文。工具名与参数以检索结果为准，不要凭记忆猜测。`,
    '',
    '## 工具分组总览',
  ]

  for (const group of catalog.categories) {
    lines.push(`- **${group.label}** (\`${group.category}\`, ${group.count}): ${group.tools.map(n => `\`${n}\``).join('、')}`)
  }

  if (catalog.mcpServers?.length) {
    lines.push('', '## 已挂载 MCP 服务')
    for (const srv of catalog.mcpServers) {
      lines.push(`- \`${srv.name}\`: ${srv.description}`)
    }
  }

  lines.push(
    '',
    '## 详细清单',
    '| 工具 | 来源 | 分组 | 风险 | 参数 | 说明 |',
    '| --- | --- | --- | --- | --- | --- |',
  )
  for (const item of catalog.entries) {
    const params = item.params?.length ? item.params.join(', ') : '—'
    const desc = item.description.replace(/\|/g, '/').slice(0, 140)
    lines.push(`| \`${item.name}\` | ${item.server} | ${item.category} | ${item.risk} | ${params} | ${desc} |`)
  }
  lines.push('')
  return lines.join('\n')
}

export function syncWorkspaceToolCatalog(cfg, opts = {}) {
  const catalog = buildLiveToolCatalog(cfg, opts)
  const filePath = join(cfg.workspaceDir, 'TOOLS.md')
  const md = renderToolsCatalogMarkdown(catalog)
  mkdirSync(cfg.workspaceDir, { recursive: true })
  if (!existsSync(filePath) || readFileSync(filePath, 'utf8') !== md) {
    writeFileSync(filePath, md, 'utf8')
  }
  return { filePath, total: catalog.total }
}

const KEYWORD_ALIASES = {
  表情: ['live2d', 'expression', 'demo'],
  动作: ['live2d', 'motion', 'demo'],
  live2d: ['live2d', 'expression', 'motion', 'demo', 'airi_install_live2d_core'],
  记忆: ['memory', 'recall', 'save'],
  日程: ['schedule', 'reminder'],
  提醒: ['schedule'],
  天气: ['helper_weather', 'weather'],
  时间: ['helper_now', 'helper_daily'],
  笔记: ['helper_note'],
  原神: ['bgi_', 'daily_', 'bettergi'],
  游戏: ['game_', 'stardew', 'factorio', 'rimworld', 'minecraft', 'daily_', 'bgi_'],
  星露谷: ['stardew', 'game_'],
  家居: ['feyagate', 'xiaomi', 'device', 'xiaoai'],
  小爱: ['xiaoai_speak_custom', 'feyagate'],
  音箱: ['xiaoai_speak_custom', 'feyagate'],
  截图: ['screen_capture'],
  截屏: ['screen_capture'],
  摄像头: ['camera_look'],
  拍照: ['camera_look'],
  浏览器: ['browser_open', 'web_fetch'],
  网页: ['web_fetch', 'browser_open'],
  子窗口: ['conductor_'],
  总线: ['comm_'],
}

export function queryToolCatalog(cfg, args = {}, opts = {}) {
  const catalog = buildLiveToolCatalog(cfg, opts)
  const query = String(args.query || '').trim()
  const category = String(args.category || '').trim()
  const limit = Math.max(1, Math.min(60, Number(args.limit || 20) || 20))

  if (!query && !category) {
    return {
      ok: true,
      total: catalog.total,
      catalogFile: catalog.catalogFile,
      categories: catalog.categories,
      mcpServers: catalog.mcpServers,
      hint: '传入 query（如 "live2d" / "表情" / "记忆" / "游戏" / "qq"）或 category 获取参数 Schema 与调用方式。',
    }
  }

  const rawTokens = query.toLowerCase().split(/[\s,，。？！、;/]+/).filter(Boolean)
  const expandedTokens = new Set(rawTokens)
  for (const tok of rawTokens) {
    for (const [aliasKey, extras] of Object.entries(KEYWORD_ALIASES)) {
      if (tok.includes(aliasKey) || aliasKey.includes(tok)) {
        for (const extra of extras) expandedTokens.add(extra.toLowerCase())
      }
    }
  }

  const scored = []
  for (const item of catalog.entries) {
    if (category && item.category !== category && !item.category.includes(category))
      continue
    if (!query) {
      scored.push({ item, score: 1 })
      continue
    }
    const qLower = query.toLowerCase()
    const hay = `${item.name} ${item.server} ${item.category} ${item.description} ${(item.params || []).join(' ')}`.toLowerCase()
    let score = 0
    if (item.name.toLowerCase() === qLower) score += 20
    else if (item.name.toLowerCase().includes(qLower)) score += 10
    if (hay.includes(qLower)) score += 5
    for (const tok of expandedTokens) {
      if (item.name.toLowerCase().includes(tok)) score += 4
      else if (hay.includes(tok)) score += 2
    }
    if (score > 0) scored.push({ item, score })
  }

  scored.sort((a, b) => b.score - a.score)
  const hits = scored.slice(0, limit).map(x => x.item)

  return {
    ok: true,
    total: catalog.total,
    matched: scored.length,
    returned: hits.length,
    query: query || null,
    category: category || null,
    catalogFile: catalog.catalogFile,
    matchedNames: hits.map(t => t.name),
    tools: hits.map(t => ({
      name: t.name,
      server: t.server,
      category: t.category,
      risk: t.risk,
      call: t.call,
      description: t.description,
      params: t.params,
      inputSchema: t.inputSchema,
    })),
  }
}
