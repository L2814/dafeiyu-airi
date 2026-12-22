import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESOURCES_DIR = resolve(HERE, '..')
const DEFAULT_GAME_CORE_FILE = join(RESOURCES_DIR, 'game-core', 'game-core.mjs')

export const DEFAULT_GAME_SPECS = [
  {
    id: 'stardew',
    name: '星露谷物语 Stardew Valley',
    bridgeType: 'http-mcp',
    port: 18080,
    mcpUrl: 'http://127.0.0.1:18080/mcp',
    milestoneGameId: 'stardew',
    orchestrated: true,
    note: 'BlindWhaleFarmer SMAPI mod MCP (default save 429795186)',
  },
  {
    id: 'factorio',
    name: '异星工厂 Factorio 2.1',
    bridgeType: 'http-mcp',
    port: 18084,
    mcpUrl: 'http://127.0.0.1:18084/mcp',
    milestoneGameId: 'factorio',
    orchestrated: true,
    note: 'Factorio 2.1 HTTP MCP singleton bridge',
  },
  {
    id: 'rimworld',
    name: '环世界 RimWorld',
    bridgeType: 'http-mcp',
    port: 18087,
    mcpUrl: 'http://127.0.0.1:18087/mcp',
    milestoneGameId: 'rimworld',
    orchestrated: true,
    note: 'AICoop v9 HTTP MCP bridge',
  },
  {
    id: 'minecraft',
    name: '我的世界 Minecraft',
    bridgeType: 'http-mcp',
    port: 18083,
    mcpUrl: 'http://127.0.0.1:18083/mcp',
    milestoneGameId: null,
    orchestrated: false,
    note: 'Mineflayer HTTP MCP bridge',
  },
]

const SKIP_DIR_NAMES = new Set(['node_modules', '.git', 'dist', 'out', '__pycache__'])

/** Default TCP port probe (127.0.0.1) with short timeout so offline bridges fail fast. */
export function defaultProbePort(port, timeoutMs = 350) {
  return new Promise((resolvePort) => {
    const sock = connect({ port: Number(port), host: '127.0.0.1' })
    const timer = setTimeout(() => {
      sock.destroy()
      resolvePort(false)
    }, timeoutMs)
    sock.once('connect', () => {
      clearTimeout(timer)
      sock.destroy()
      resolvePort(true)
    })
    sock.once('error', () => {
      clearTimeout(timer)
      sock.destroy()
      resolvePort(false)
    })
  })
}

/** Parse YAML frontmatter + heading + summary from a skill Markdown file. */
export function parseSkillMetadata(rawText, fallbackName = '') {
  const raw = String(rawText || '').replace(/^\uFEFF/, '')
  let body = raw
  const meta = {
    name: fallbackName,
    game: '',
    when: '',
    tags: [],
  }

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (fmMatch) {
    body = raw.slice(fmMatch[0].length)
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim())
      if (!kv)
        continue
      const key = kv[1].toLowerCase()
      const val = kv[2].trim()
      if (key === 'tags') {
        meta.tags = val
          .replace(/^\[|\]$/g, '')
          .split(/[,，]/)
          .map(s => s.trim())
          .filter(Boolean)
      }
      else if (key in meta) {
        meta[key] = val.replace(/^['"]|['"]$/g, '')
      }
    }
  }

  const headingMatch = /^#\s+(.+)$/m.exec(body)
  const summaryMatch = /^>\s*摘要\s*[:：]\s*(.+)$/m.exec(body)
  const firstPara = body
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l && !l.startsWith('#') && !l.startsWith('>') && !l.startsWith('---'))
  const summary = (summaryMatch?.[1] || meta.when || firstPara || '').trim().slice(0, 180)
  const title = (headingMatch?.[1] || meta.name || fallbackName || 'untitled').trim()

  return {
    title,
    game: meta.game.toLowerCase(),
    when: meta.when,
    tags: meta.tags,
    summary,
    body,
  }
}

/** Parse plain JSON or SSE (`data: {...}`) MCP HTTP response payload. */
export function parseRpcPayload(text) {
  const raw = String(text || '').trim()
  if (!raw)
    return null
  try {
    return JSON.parse(raw)
  }
  catch {}
  const dataLines = raw.split(/\r?\n/).filter(l => l.startsWith('data:'))
  for (let i = dataLines.length - 1; i >= 0; i--) {
    const payload = dataLines[i].replace(/^data:\s*/, '').trim()
    if (!payload || payload === '[DONE]')
      continue
    try {
      return JSON.parse(payload)
    }
    catch {}
  }
  return null
}

function tokenizeQuery(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q)
    return []
  const parts = q.split(/[\s,，。？！!?、;；:：/|\\]+/).filter(Boolean)
  const uniq = new Set([q, ...parts])
  return [...uniq].filter(Boolean)
}

function safeSlug(input) {
  const cleaned = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned.slice(0, 64) || `note-${Date.now()}`
}

function collectMarkdownFiles(rootDir, maxDepth = 4) {
  const out = []
  if (!rootDir || !existsSync(rootDir))
    return out
  const walk = (dir, depth) => {
    if (depth > maxDepth)
      return
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIR_NAMES.has(ent.name))
          walk(join(dir, ent.name), depth + 1)
      }
      else if (ent.isFile() && extname(ent.name).toLowerCase() === '.md') {
        out.push(join(dir, ent.name))
      }
    }
  }
  walk(rootDir, 0)
  return out
}

function extractSection(body, sectionQuery) {
  const target = String(sectionQuery || '').trim().toLowerCase()
  if (!target)
    return body
  const lines = String(body || '').split(/\r?\n/)
  let capturing = false
  let headingLevel = 0
  const collected = []
  for (const line of lines) {
    const hm = /^(#{1,6})\s+(.+)$/.exec(line)
    if (hm) {
      const level = hm[1].length
      const title = hm[2].trim().toLowerCase()
      if (capturing && level <= headingLevel)
        break
      if (!capturing && title.includes(target)) {
        capturing = true
        headingLevel = level
        collected.push(line)
        continue
      }
    }
    if (capturing)
      collected.push(line)
  }
  return collected.length ? collected.join('\n') : ''
}

function snippetAround(body, tokens) {
  const raw = String(body || '').trim()
  if (!raw)
    return ''
  const low = raw.toLowerCase()
  let bestIdx = -1
  for (const tok of tokens) {
    const idx = low.indexOf(tok)
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx))
      bestIdx = idx
  }
  if (bestIdx < 0)
    return raw.slice(0, 220).replace(/\s+/g, ' ')
  const start = Math.max(0, bestIdx - 60)
  const end = Math.min(raw.length, start + 240)
  return `${start > 0 ? '…' : ''}${raw.slice(start, end).replace(/\s+/g, ' ')}${end < raw.length ? '…' : ''}`
}

async function loadGameCoreModule(gameCoreFile = DEFAULT_GAME_CORE_FILE) {
  if (!existsSync(gameCoreFile))
    return null
  try {
    return await import(pathToFileURL(gameCoreFile).href)
  }
  catch {
    return null
  }
}

/**
 * Create the unified AIRI Game Pack service (skills/guides index + learned notes +
 * milestone DAGs + live HTTP MCP bridge proxy for Stardew/Factorio/RimWorld/Minecraft).
 */
export function createGamePackService(options = {}) {
  const bundledSkillsDir = resolve(options.bundledSkillsDir || join(HERE, 'skills'))
  const stardewGuidesDir = options.stardewGuidesDir === null
    ? ''
    : resolve(options.stardewGuidesDir || join(RESOURCES_DIR, 'stardew-play', 'guides'))
  const externalSkillsDir = options.externalSkillsDir === null
    ? ''
    : String(options.externalSkillsDir || process.env.AIRI_GAME_SKILLS_DIR || 'C:\\tmp\\game-skills')
  const learnedSkillsDir = resolve(
    options.learnedSkillsDir
    || process.env.AIRI_GAME_PACK_LEARNED_DIR
    || (externalSkillsDir && existsSync(externalSkillsDir) ? join(externalSkillsDir, 'learned') : join(HERE, 'learned')),
  )
  const boardFile = options.boardFile === null ? '' : String(options.boardFile || 'C:\\tmp\\stardew-board\\board.md')
  const goalsFile = options.goalsFile === null ? '' : String(options.goalsFile || 'C:\\tmp\\stardew-board\\goals.json')
  const seasonPlanFile = options.seasonPlanFile === null ? '' : String(options.seasonPlanFile || 'C:\\tmp\\airi-game-plans\\stardew-season-plan.json')
  const gameCoreFile = resolve(options.gameCoreFile || DEFAULT_GAME_CORE_FILE)
  const customMilestoneDir = options.milestoneDir ? resolve(options.milestoneDir) : ''
  const fetchFn = options.fetchImpl || globalThis.fetch
  const probePortFn = options.probePortImpl || defaultProbePort

  const specs = (Array.isArray(options.gameSpecs) ? options.gameSpecs : DEFAULT_GAME_SPECS).map((spec) => {
    const port = Number(spec.port || 0)
    const mcpUrl = String(spec.mcpUrl || (port ? `http://127.0.0.1:${port}/mcp` : ''))
    return { ...spec, id: String(spec.id).toLowerCase(), port, mcpUrl }
  })
  const specMap = new Map(specs.map(s => [s.id, s]))

  // Cache Streamable HTTP `mcp-session-id` per bridge URL.
  const sessionIds = new Map()
  // Track in-process custom milestones cleanly when unit tests override `milestoneDir`.
  let gameCorePromise = null
  function getGameCore() {
    if (!gameCorePromise)
      gameCorePromise = loadGameCoreModule(gameCoreFile)
    return gameCorePromise
  }

  function inferGameFromPath(filePath, sourceKind, explicitGame = '') {
    if (explicitGame)
      return explicitGame
    if (sourceKind === 'stardew-guide')
      return 'stardew'
    const normalized = filePath.replace(/\\/g, '/').toLowerCase()
    for (const s of specs) {
      if (normalized.includes(`/${s.id}/`) || basename(normalized).startsWith(`${s.id}-`))
        return s.id
    }
    return 'common'
  }

  function indexSkills(gameFilter = '') {
    const wantGame = String(gameFilter || '').trim().toLowerCase()
    const entries = []
    const seenPaths = new Set()

    const addSource = (rootDir, sourceKind) => {
      if (!rootDir || !existsSync(rootDir))
        return
      for (const filePath of collectMarkdownFiles(rootDir)) {
        const real = resolve(filePath)
        if (seenPaths.has(real))
          continue
        seenPaths.add(real)
        let raw = ''
        let size = 0
        try {
          raw = readFileSync(real, 'utf8')
          size = statSync(real).size
        }
        catch {
          continue
        }
        const rel = relative(rootDir, real).replace(/\\/g, '/').replace(/\.md$/i, '')
        // Skip learned files inside `externalSkillsDir` so `learnedSkillsDir` owns them with `learned:` prefix.
        if (sourceKind === 'external' && real.startsWith(learnedSkillsDir + sep))
          continue
        const meta = parseSkillMetadata(raw, basename(rel))
        const game = inferGameFromPath(real, sourceKind, meta.game)
        if (wantGame && wantGame !== 'all' && game !== wantGame && !(wantGame !== 'common' && game === 'common'))
          continue
        const prefix = sourceKind === 'stardew-guide' ? 'stardew-guide' : sourceKind
        entries.push({
          id: `${prefix}:${rel}`,
          game,
          source: sourceKind,
          title: meta.title,
          tags: meta.tags,
          summary: meta.summary,
          bytes: size,
          path: real,
        })
      }
    }

    addSource(bundledSkillsDir, 'bundled')
    addSource(stardewGuidesDir, 'stardew-guide')
    addSource(externalSkillsDir, 'external')
    addSource(learnedSkillsDir, 'learned')

    if (boardFile && existsSync(boardFile) && (!wantGame || wantGame === 'all' || wantGame === 'stardew')) {
      entries.push({
        id: 'stardew-board',
        game: 'stardew',
        source: 'live-board',
        title: '星露谷共享信息板与活跃目标 (board.md + goals.json)',
        tags: ['stardew', 'live', 'board', 'goals'],
        summary: '当前日历、金钱、社区中心缺口、建筑物料缺口与活跃短期目标',
        bytes: statSync(boardFile).size,
        path: boardFile,
      })
    }
    if (seasonPlanFile && existsSync(seasonPlanFile) && (!wantGame || wantGame === 'all' || wantGame === 'stardew')) {
      entries.push({
        id: 'stardew-season-plan',
        game: 'stardew',
        source: 'live-plan',
        title: '星露谷季节阶段目标配置 (stardew-season-plan.json)',
        tags: ['stardew', 'season', 'plan'],
        summary: '春夏秋冬四阶段目标清单与验收条件',
        bytes: statSync(seasonPlanFile).size,
        path: seasonPlanFile,
      })
    }

    return entries
  }

  function searchSkills({ game = '', query = '', limit = 12 } = {}) {
    const cap = Math.min(30, Math.max(1, Number(limit) || 12))
    const all = indexSkills(game)
    const tokens = tokenizeQuery(query)
    if (!tokens.length) {
      return {
        ok: true,
        total: all.length,
        matches: all.slice(0, cap).map(({ path: _p, ...rest }) => rest),
      }
    }

    const fullQuery = String(query || '').trim().toLowerCase()
    const scored = []
    for (const item of all) {
      let body = ''
      try {
        body = readFileSync(item.path, 'utf8')
      }
      catch {
        continue
      }
      const hayTitle = `${item.id} ${item.title} ${item.tags.join(' ')} ${item.summary}`.toLowerCase()
      const hayBody = body.toLowerCase()
      let score = 0
      if (hayTitle.includes(fullQuery))
        score += 20
      else if (hayBody.includes(fullQuery))
        score += 10
      for (const tok of tokens) {
        if (hayTitle.includes(tok))
          score += 6
        else if (hayBody.includes(tok))
          score += 2
      }
      if (game && item.game === String(game).toLowerCase())
        score += 4
      if (score > 0) {
        const { path: _p, ...meta } = item
        scored.push({
          ...meta,
          score,
          snippet: snippetAround(body, tokens),
        })
      }
    }

    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    return {
      ok: true,
      total: scored.length,
      matches: scored.slice(0, cap),
    }
  }

  function readSkill({ id, section = '', maxChars = 4500 } = {}) {
    const key = String(id || '').trim()
    if (!key)
      return { ok: false, error: 'skill id is required' }

    const cap = Math.min(20000, Math.max(400, Number(maxChars) || 4500))
    const all = indexSkills('')
    const exact = all.find(s => s.id === key)
    const fallback = exact
      || all.find(s => s.id.endsWith(`/${key}`) || s.id.endsWith(`:${key}`))
      || all.find(s => s.id.toLowerCase().includes(key.toLowerCase()))

    if (!fallback)
      return { ok: false, error: `skill not found: ${key}` }

    if (fallback.id === 'stardew-board') {
      const boardText = existsSync(boardFile) ? readFileSync(boardFile, 'utf8') : ''
      let goalsText = ''
      if (goalsFile && existsSync(goalsFile)) {
        try {
          goalsText = `\n\n## 当前目标清单 (goals.json)\n${readFileSync(goalsFile, 'utf8')}`
        }
        catch {}
      }
      const combined = `${boardText}${goalsText}`.trim()
      const finalBody = section ? extractSection(combined, section) : combined
      if (section && !finalBody)
        return { ok: false, error: `section not found in ${fallback.id}: ${section}` }
      const truncated = finalBody.length > cap
      return {
        ok: true,
        id: fallback.id,
        game: fallback.game,
        title: fallback.title,
        truncated,
        totalChars: finalBody.length,
        content: truncated ? `${finalBody.slice(0, cap)}\n\n...(truncated, pass section or higher maxChars)` : finalBody,
      }
    }

    const raw = readFileSync(fallback.path, 'utf8')
    const meta = parseSkillMetadata(raw, fallback.title)
    const targetText = section ? extractSection(meta.body, section) : meta.body.trim()
    if (section && !targetText)
      return { ok: false, error: `section not found in ${fallback.id}: ${section}` }

    const truncated = targetText.length > cap
    return {
      ok: true,
      id: fallback.id,
      game: fallback.game,
      source: fallback.source,
      title: meta.title,
      tags: meta.tags,
      truncated,
      totalChars: targetText.length,
      content: truncated ? `${targetText.slice(0, cap)}\n\n...(truncated, pass section or higher maxChars)` : targetText,
    }
  }

  function saveSkill({ game = 'common', title, content, tags = [] } = {}) {
    const cleanGame = safeSlug(game || 'common')
    const cleanTitle = String(title || '').trim()
    const cleanContent = String(content || '').trim()
    if (!cleanTitle || !cleanContent)
      return { ok: false, error: 'title and content are required' }

    const slug = safeSlug(cleanTitle)
    const dir = join(learnedSkillsDir, cleanGame)
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, `${slug}.md`)
    const tagList = (Array.isArray(tags) ? tags : String(tags || '').split(/[,，]/))
      .map(s => String(s).trim())
      .filter(Boolean)
    const uniqTags = [...new Set(['learned', cleanGame, ...tagList])]
    const md = [
      '---',
      `name: ${slug}`,
      `game: ${cleanGame}`,
      `tags: [${uniqTags.join(', ')}]`,
      `updatedAt: ${new Date().toISOString()}`,
      '---',
      `# ${cleanTitle}`,
      '',
      cleanContent,
      '',
    ].join('\n')
    writeFileSync(filePath, md, 'utf8')
    return {
      ok: true,
      id: `learned:${cleanGame}/${slug}`,
      game: cleanGame,
      title: cleanTitle,
      path: filePath,
    }
  }

  async function postMcpRpc(mcpUrl, method, params = {}, { timeoutMs = 15000, useSession = true } = {}) {
    const sid = useSession ? sessionIds.get(mcpUrl) : ''
    const headers = {
      'content-type': 'application/json',
      'accept': 'application/json, text/event-stream',
      ...(sid ? { 'mcp-session-id': sid } : {}),
    }
    const res = await fetchFn(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const respSid = res.headers?.get?.('mcp-session-id') || ''
    if (respSid)
      sessionIds.set(mcpUrl, respSid)
    const text = await res.text()
    const parsed = parseRpcPayload(text)
    return { ok: res.ok, status: res.status, text, parsed }
  }

  async function ensureBridgeSession(spec, forceFresh = false) {
    if (!forceFresh && sessionIds.get(spec.mcpUrl))
      return { ok: true }
    const init = await postMcpRpc(spec.mcpUrl, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'airi-game-pack', version: '1.0.0' },
    }, { timeoutMs: 10000, useSession: false })
    if (!init.ok || init.parsed?.error || !init.parsed?.result) {
      sessionIds.delete(spec.mcpUrl)
      return {
        ok: false,
        error: init.parsed?.error?.message || `MCP initialize failed (HTTP ${init.status})`,
      }
    }
    // Some HTTP MCP bridges require initialized notification before tools/list or tools/call.
    await fetchFn(spec.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept': 'application/json, text/event-stream',
        ...(sessionIds.get(spec.mcpUrl) ? { 'mcp-session-id': sessionIds.get(spec.mcpUrl) } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => null)
    return { ok: true, serverInfo: init.parsed.result.serverInfo || null }
  }

  async function callBridgeMethod(gameId, method, params = {}, timeoutMs = 25000) {
    const spec = specMap.get(String(gameId || '').toLowerCase())
    if (!spec)
      return { ok: false, error: `Unknown game "${gameId}". Supported: ${specs.map(s => s.id).join(', ')}` }

    try {
      const init = await ensureBridgeSession(spec)
      if (!init.ok)
        return { ok: false, game: spec.id, error: `${spec.name} (${spec.mcpUrl}) offline or unreachable: ${init.error}` }

      let resp = await postMcpRpc(spec.mcpUrl, method, params, { timeoutMs })
      // Retry once with a fresh session if the bridge restarted and invalidated our cached session id.
      if (!resp.ok && (resp.status === 400 || resp.status === 404)) {
        sessionIds.delete(spec.mcpUrl)
        const reinit = await ensureBridgeSession(spec, true)
        if (reinit.ok)
          resp = await postMcpRpc(spec.mcpUrl, method, params, { timeoutMs })
      }
      if (!resp.parsed)
        return { ok: false, game: spec.id, error: `Unparseable response from ${spec.id} (HTTP ${resp.status})` }
      if (resp.parsed.error)
        return { ok: false, game: spec.id, error: resp.parsed.error.message || JSON.stringify(resp.parsed.error) }
      return { ok: true, game: spec.id, result: resp.parsed.result }
    }
    catch (err) {
      return { ok: false, game: spec.id, error: `${spec.name} bridge error: ${err?.message || err}` }
    }
  }

  async function listBridgeTools(gameId, filter = '') {
    const res = await callBridgeMethod(gameId, 'tools/list', {}, 12000)
    if (!res.ok)
      return res
    const rawTools = Array.isArray(res.result?.tools) ? res.result.tools : []
    const q = String(filter || '').trim().toLowerCase()
    const filtered = q
      ? rawTools.filter(t => `${t.name} ${t.description || ''}`.toLowerCase().includes(q))
      : rawTools
    return {
      ok: true,
      game: res.game,
      total: rawTools.length,
      count: filtered.length,
      tools: filtered.map(t => ({
        name: t.name,
        description: String(t.description || '').slice(0, 220),
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
      })),
    }
  }

  async function callBridgeTool(gameId, toolName, args = {}, timeoutMs = 45000) {
    const name = String(toolName || '').trim()
    if (!name)
      return { ok: false, error: 'tool name is required' }
    const res = await callBridgeMethod(gameId, 'tools/call', { name, arguments: args || {} }, timeoutMs)
    if (!res.ok)
      return res
    const result = res.result || {}
    const text = (Array.isArray(result.content) ? result.content : [])
      .map(c => (typeof c === 'string' ? c : c?.text ?? JSON.stringify(c)))
      .join('\n')
    return {
      ok: !result.isError,
      game: res.game,
      tool: name,
      isError: Boolean(result.isError),
      text,
      structuredContent: result.structuredContent,
    }
  }

  async function getMilestoneStatus(gameId) {
    const core = await getGameCore()
    const clean = String(gameId || '').trim().toLowerCase()
    if (!core?.GAME_MILESTONE_DAGS)
      return { ok: false, error: 'game-core milestone definitions unavailable' }

    const targetIds = clean && clean !== 'all' ? [clean] : Object.keys(core.GAME_MILESTONE_DAGS)
    const states = {}
    for (const gid of targetIds) {
      if (!core.GAME_MILESTONE_DAGS[gid])
        continue
      if (customMilestoneDir) {
        const dag = core.GAME_MILESTONE_DAGS[gid]
        const file = join(customMilestoneDir, `milestones-${gid}.json`)
        let saved = { currentStageIndex: 0, completed: [], history: [] }
        if (existsSync(file)) {
          try { saved = JSON.parse(readFileSync(file, 'utf8')) } catch {}
        }
        const idx = Math.max(0, Math.min(dag.length - 1, Number(saved.currentStageIndex) || 0))
        states[gid] = {
          gameId: gid,
          currentStageIndex: idx,
          completed: Array.isArray(saved.completed) ? saved.completed : [],
          history: Array.isArray(saved.history) ? saved.history : [],
          current: dag[idx] || null,
          totalStages: dag.length,
          dag,
        }
      }
      else {
        const st = core.loadMilestoneState(gid)
        states[gid] = st ? { ...st, totalStages: Array.isArray(st.dag) ? st.dag.length : 0 } : null
      }
    }
    return { ok: true, milestones: states }
  }

  async function advanceMilestone(gameId, evidence = '') {
    const core = await getGameCore()
    const clean = String(gameId || '').trim().toLowerCase()
    if (!core?.GAME_MILESTONE_DAGS?.[clean])
      return { ok: false, error: `No milestone DAG for game: ${gameId}` }
    const cleanEvidence = String(evidence || '').trim()
    if (!cleanEvidence)
      return { ok: false, error: 'evidence is required before advancing milestone' }

    if (customMilestoneDir) {
      mkdirSync(customMilestoneDir, { recursive: true })
      const dag = core.GAME_MILESTONE_DAGS[clean]
      const file = join(customMilestoneDir, `milestones-${clean}.json`)
      let saved = { currentStageIndex: 0, completed: [], history: [] }
      if (existsSync(file)) {
        try { saved = JSON.parse(readFileSync(file, 'utf8')) } catch {}
      }
      const idx = Math.max(0, Math.min(dag.length - 1, Number(saved.currentStageIndex) || 0))
      const cur = dag[idx]
      const completed = Array.isArray(saved.completed) ? [...saved.completed] : []
      if (!completed.includes(cur.id))
        completed.push(cur.id)
      const nextIdx = Math.min(dag.length - 1, idx + 1)
      const history = [...(Array.isArray(saved.history) ? saved.history : []), { stageId: cur.id, title: cur.title, evidence: cleanEvidence.slice(0, 240), ts: new Date().toISOString() }]
      writeFileSync(file, JSON.stringify({ gameId: clean, currentStageIndex: nextIdx, completed, history, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
      return { ok: true, completedStage: cur, nextStage: dag[nextIdx] || cur, progress: `${completed.length}/${dag.length}` }
    }
    return core.advanceMilestoneState(clean, cleanEvidence)
  }

  async function listBridgeStatuses() {
    const [portResults, milestoneData] = await Promise.all([
      Promise.all(specs.map(async spec => ({
        ...spec,
        online: await probePortFn(spec.port, 350).catch(() => false),
      }))),
      getMilestoneStatus('all'),
    ])
    const skills = indexSkills('')
    const skillCountByGame = {}
    for (const s of skills)
      skillCountByGame[s.game] = (skillCountByGame[s.game] || 0) + 1

    const milestones = milestoneData.ok ? milestoneData.milestones : {}
    return {
      ok: true,
      games: portResults.map(g => ({
        id: g.id,
        name: g.name,
        port: g.port,
        mcpUrl: g.mcpUrl,
        online: g.online,
        orchestrated: g.orchestrated,
        note: g.note,
        skillCount: (skillCountByGame[g.id] || 0) + (skillCountByGame.common || 0),
        milestone: g.milestoneGameId ? milestones[g.milestoneGameId] || null : null,
      })),
      totalSkills: skills.length,
      learnedSkillsDir,
    }
  }

  return {
    specs,
    indexSkills,
    searchSkills,
    readSkill,
    saveSkill,
    listBridgeStatuses,
    listBridgeTools,
    callBridgeTool,
    getMilestoneStatus,
    advanceMilestone,
  }
}
