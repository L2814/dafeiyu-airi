import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveGameResourcesDir } from './config.mjs'

function sendJson(res, code, body) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, Accept',
  })
  res.end(JSON.stringify(body))
}

async function parseBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const c of req) {
    total += c.length
    if (total > maxBytes) {
      const err = new Error('request body exceeds limit')
      err.statusCode = 413
      throw err
    }
    chunks.push(c)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

/**
 * Provides live game-pack, milestone DAG, and game-orch endpoints for headless-server
 * so integrated AIRI sessions and game MCP helpers work identically to oc-brain.
 */
function createHeadlessFleet(paths, env = process.env, opts = {}) {
  const resourcesDir = paths.gameOrchLib ? dirname(dirname(paths.gameOrchLib)) : ''
  const remoteBrainUrl = String(env.OC_BRAIN_FALLBACK_URL || '').trim().replace(/\/+$/, '')
  const selfPort = Number(opts.listenPort || env.HEADLESS_PORT || env.PORT || 18810)
  const isSelfRemote = (() => {
    if (!remoteBrainUrl) return true
    try {
      const u = new URL(remoteBrainUrl)
      const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]'
      const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
      return isLoopback && port === selfPort
    } catch {
      return true
    }
  })()
  const specs = {
    stardew: {
      name: '星露谷物语',
      script: resourcesDir ? join(resourcesDir, 'stardew-play', 'stardew-play.mjs') : '',
      defaultGoal: '继续自主经营农场、照顾作物动物并高效下矿采集。',
      envKey: 'stardew-play',
    },
    rimworld: {
      name: '环世界 1.6',
      script: resourcesDir ? join(resourcesDir, 'rimworld-play', 'rimworld-play.mjs') : '',
      defaultGoal: '持续经营殖民地，安排小人种植/建造/储存与防卫，保持 1 倍速推进。',
      envKey: 'rimworld-play',
    },
    factorio: {
      name: '异星工厂 2.1',
      script: resourcesDir ? join(resourcesDir, 'factorio-play', 'factorio-play.mjs') : '',
      defaultGoal: '100% 零作弊开荒建厂：挖煤 -> 铁矿贴脸热能矿机直插石炉全自动炼铁 -> 收铁板扩建产线。',
      envKey: 'factorio-play',
    },
  }
  const local = new Map()
  const remoteCache = new Map()
  let remoteReachable = false
  let lastRemoteRefreshAt = 0
  let refreshing = null

  function loadSpecEnv(envKey) {
    const appData = env.APPDATA || ''
    const candidates = appData
      ? [join(appData, '@proj-airi', 'stage-tamagotchi', 'mcp.json'), join(appData, '@proj-airi', 'companion', 'mcp.json')]
      : []
    const merged = {}
    for (const file of candidates) {
      try {
        if (!existsSync(file)) continue
        const j = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
        const entry = j?.mcpServers?.[envKey]?.env
        if (entry && typeof entry === 'object') {
          for (const [k, v] of Object.entries(entry)) {
            if (v != null && merged[k] === undefined) merged[k] = String(v)
          }
        }
      } catch {}
    }
    return merged
  }

  async function refreshRemoteFleet() {
    if (isSelfRemote) {
      remoteReachable = false
      lastRemoteRefreshAt = Date.now()
      return
    }
    if (refreshing) return await refreshing
    refreshing = (async () => {
      try {
        const res = await fetch(`${remoteBrainUrl}/fleet/status`, { signal: AbortSignal.timeout(700) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json()
        remoteReachable = true
        lastRemoteRefreshAt = Date.now()
        for (const g of Array.isArray(data?.games) ? data.games : []) {
          remoteCache.set(g.id, {
            running: Boolean(g.executorRunning),
            pid: Number(g.executorPid || 0),
            recentLogs: Array.isArray(g.recentLogs) ? g.recentLogs.slice(-8) : [],
          })
        }
      }
      catch {
        remoteReachable = false
        lastRemoteRefreshAt = Date.now()
      }
      finally {
        refreshing = null
      }
    })()
    return await refreshing
  }

  function getExecutor(id) {
    const entry = local.get(id)
    if (entry?.proc && !entry.proc.killed) {
      return { running: true, pid: entry.pid, recentLogs: entry.recentLogs.slice(-8) }
    }
    if (Date.now() - lastRemoteRefreshAt > 1200 && !refreshing) {
      void refreshRemoteFleet()
    }
    return remoteCache.get(id) || { running: false, pid: 0, recentLogs: [] }
  }

  function startExecutor(id, goal) {
    const spec = specs[id]
    if (!spec) return { ok: false, message: `未知游戏执行器: ${id}` }
    const existingLocal = local.get(id)
    if (existingLocal?.proc && !existingLocal.proc.killed) {
      return { ok: true, message: `${spec.name} 执行器已在运行 (PID=${existingLocal.pid})`, pid: existingLocal.pid }
    }
    if (remoteReachable) {
      const action = remoteCache.get(id)?.running ? 'restart' : 'start'
      remoteCache.delete(id)
      void fetch(`${remoteBrainUrl}/fleet/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, gameId: id, goal: goal || spec.defaultGoal }),
        signal: AbortSignal.timeout(4000),
      }).then(() => refreshRemoteFleet()).catch(() => {})
      return { ok: true, message: `已通知 fleet 拉起 ${spec.name} 执行器` }
    }
    if (!spec.script || !existsSync(spec.script)) {
      return { ok: false, message: `执行器脚本不存在: ${spec.script || id}` }
    }
    const specEnv = loadSpecEnv(spec.envKey)
    const child = spawn(process.execPath, [spec.script], {
      cwd: dirname(spec.script),
      env: {
        ...env,
        ...specEnv,
        STARDEW_MCP_URL: specEnv.STARDEW_MCP_URL || env.STARDEW_MCP_URL || 'http://127.0.0.1:18080/mcp',
        RIMWORLD_MCP_URL: specEnv.RIMWORLD_MCP_URL || env.RIMWORLD_MCP_URL || 'http://127.0.0.1:18087/mcp',
        FACTORIO_MCP_URL: specEnv.FACTORIO_MCP_URL || env.FACTORIO_MCP_URL || 'http://127.0.0.1:18084/mcp',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const rec = { proc: child, pid: child.pid, recentLogs: [], rpcSeq: 0 }
    const pushLog = (line) => {
      const clean = String(line || '').replace(/\r/g, '').trim()
      if (!clean) return
      rec.recentLogs.push(`[${new Date().toTimeString().slice(0, 8)}] ${clean.slice(0, 180)}`)
      if (rec.recentLogs.length > 14) rec.recentLogs.splice(0, rec.recentLogs.length - 14)
    }
    const sendRpc = (method, params = {}) => {
      if (!child.stdin || child.killed) return
      try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++rec.rpcSeq, method, params })}\n`) } catch {}
    }
    child.stdout?.on('data', c => String(c).split('\n').forEach(pushLog))
    child.stderr?.on('data', c => String(c).split('\n').forEach(pushLog))
    child.on('exit', (code) => {
      pushLog(`执行器退出 (code=${code ?? 'null'})`)
      if (local.get(id) === rec) local.delete(id)
    })
    local.set(id, rec)
    setTimeout(() => sendRpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'airi-headless-server', version: '1.0.0' } }), 400)
    setTimeout(() => sendRpc('tools/call', { name: 'play', arguments: { goal: goal || spec.defaultGoal } }), 1200)
    return { ok: true, message: `已启动 ${spec.name} 执行器 (PID=${child.pid})`, pid: child.pid }
  }

  function stopExecutor(id) {
    const entry = local.get(id)
    if (entry?.proc && !entry.proc.killed) {
      try { entry.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++entry.rpcSeq, method: 'tools/call', params: { name: 'stop', arguments: {} } })}\n`) } catch {}
      try { entry.proc.kill() } catch {}
      local.delete(id)
      return { ok: true, message: `已停止本地 ${id} 执行器` }
    }
    if (remoteReachable) {
      void fetch(`${remoteBrainUrl}/fleet/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'stop', gameId: id }),
        signal: AbortSignal.timeout(4000),
      }).then(() => refreshRemoteFleet()).catch(() => {})
      return { ok: true, message: `已通知 fleet 停止 ${id} 执行器` }
    }
    return { ok: true, message: `${id} 执行器当前未运行` }
  }

  function dispose() {
    for (const id of [...local.keys()]) {
      stopExecutor(id)
    }
  }

  return { appRoot: resourcesDir ? dirname(resourcesDir) : '', refreshRemoteFleet, getExecutor, startExecutor, stopExecutor, dispose }
}

export function createHeadlessGamesController(env = process.env, opts = {}) {
  const paths = resolveGameResourcesDir(env)
  const fleet = createHeadlessFleet(paths, env, opts)
  let packPromise = null
  let orchPromise = null
  let cachedOrchStatus = null
  let cachedOrchStatusAt = 0

  async function readOrchStatusCached(orch, force = false) {
    if (!orch) return null
    if (!force && cachedOrchStatus && Date.now() - cachedOrchStatusAt < 4000) {
      return cachedOrchStatus
    }
    const next = await orch.status('all').catch(() => null)
    if (next) {
      cachedOrchStatus = next
      cachedOrchStatusAt = Date.now()
    }
    return next || cachedOrchStatus
  }

  async function getGamePack() {
    if (!paths.hasGamePackLib || !existsSync(paths.gamePackLib))
      return null
    if (!packPromise) {
      packPromise = import(pathToFileURL(paths.gamePackLib).href)
        .then(mod => (typeof mod.createGamePackService === 'function' ? mod.createGamePackService() : null))
        .catch(() => null)
    }
    return await packPromise
  }

  async function getGameOrch() {
    if (!paths.hasGameOrchLib || !existsSync(paths.gameOrchLib))
      return null
    if (!orchPromise) {
      orchPromise = import(pathToFileURL(paths.gameOrchLib).href)
        .then((mod) => {
          if (typeof mod.createGameOrchestrator !== 'function') return null
          const raw = mod.createGameOrchestrator({
            appRoot: fleet.appRoot,
            startExecutor: fleet.startExecutor,
            stopExecutor: fleet.stopExecutor,
            getExecutor: fleet.getExecutor,
          })
          return {
            ...raw,
            status: async (g) => { await fleet.refreshRemoteFleet(); return await raw.status(g) },
            up: async (g, o) => {
              await fleet.refreshRemoteFleet()
              const out = await raw.up(g, o)
              if (out?.ok || out?.steps?.bridge?.ok) await opts.onGameBridgeReady?.(g)
              return out
            },
            down: async (g) => { await fleet.refreshRemoteFleet(); return await raw.down(g) },
          }
        })
        .catch(() => null)
    }
    return await orchPromise
  }

  async function handleRequest(req, res, pathname, url) {
    if (pathname === '/fleet/status' && req.method === 'GET') {
      const pack = await getGamePack()
      const orch = await getGameOrch()
      const [catalog, orchStatus, extras] = await Promise.all([
        pack ? pack.listBridgeStatuses().catch(() => null) : null,
        readOrchStatusCached(orch, false),
        typeof opts.getFleetExtras === 'function' ? Promise.resolve(opts.getFleetExtras()).catch(() => ({})) : Promise.resolve({}),
      ])
      const enrichedGames = (catalog?.games || []).map((g) => {
        const execState = fleet.getExecutor(g.id)
        const orchGame = orchStatus?.games?.[g.id]
        const executorRunning = Boolean(execState?.running || orchGame?.steps?.executor?.ok)
        const executorPid = execState?.pid || orchGame?.steps?.executor?.pid || undefined
        const recentLogs = Array.isArray(execState?.recentLogs) && execState.recentLogs.length
          ? execState.recentLogs
          : (orchGame?.steps?.executor?.recentLogs || [])
        return {
          ...g,
          summary: `${g.online ? 'MCP 在线' : '桥接未连接'}${g.note ? ` · ${g.note}` : ''}`,
          executorRunning,
          ...(executorPid ? { executorPid } : {}),
          healthNote: g.online ? (executorRunning ? 'MCP 与执行器在线' : 'MCP 桥在线') : '未启动',
          recentLogs,
        }
      })
      sendJson(res, 200, {
        ok: true,
        available: Boolean(pack || orch),
        updatedAt: new Date().toISOString(),
        teamMessages: [],
        pendingJobs: 0,
        memoryCount: 0,
        watchdog: { enabled: false, lastAt: '', summary: '内置一体化引擎运行中' },
        ...extras,
        games: enrichedGames,
        totalSkills: catalog?.totalSkills || 0,
        orchestrator: orchStatus?.games || {},
      })
      return true
    }

    if (pathname === '/fleet/control' && req.method === 'POST') {
      const body = await parseBody(req)
      const action = String(body.action || 'status').trim().toLowerCase()
      const game = String(body.gameId || body.game || 'all').trim().toLowerCase()
      const goal = body.goal ? String(body.goal) : undefined
      const orch = await getGameOrch()
      if (!orch) {
        sendJson(res, 503, { ok: false, message: 'game orchestrator unavailable in headless mode', error: 'game orchestrator unavailable in headless mode' })
        return true
      }
      cachedOrchStatusAt = 0
      if (action === 'up') {
        const out = await orch.up(game, goal ? { goal } : {})
        sendJson(res, out.ok ? 200 : 500, out)
        return true
      }
      if (action === 'down') {
        const out = await orch.down(game)
        sendJson(res, out.ok ? 200 : 500, out)
        return true
      }
      if (action === 'start') {
        await fleet.refreshRemoteFleet()
        const out = fleet.startExecutor(game, goal)
        sendJson(res, out?.ok ? 200 : 400, out)
        return true
      }
      if (action === 'stop') {
        await fleet.refreshRemoteFleet()
        const out = fleet.stopExecutor(game)
        sendJson(res, out?.ok ? 200 : 400, out)
        return true
      }
      if (action === 'restart') {
        await fleet.refreshRemoteFleet()
        fleet.stopExecutor(game)
        await new Promise(r => setTimeout(r, 300))
        const out = fleet.startExecutor(game, goal)
        sendJson(res, out?.ok ? 200 : 400, out)
        return true
      }
      const out = await orch.status(game)
      sendJson(res, 200, out)
      return true
    }

    if (pathname === '/games/milestones' && req.method === 'GET') {
      const pack = await getGamePack()
      const game = url.searchParams.get('game') || 'all'
      if (!pack) {
        sendJson(res, 200, { ok: true, available: false, milestones: {} })
        return true
      }
      const out = await pack.getMilestoneStatus(game)
      sendJson(res, 200, { ...out, available: true })
      return true
    }

    if (pathname === '/games/milestones/advance' && req.method === 'POST') {
      const pack = await getGamePack()
      if (!pack) {
        sendJson(res, 503, { ok: false, error: 'game-pack unavailable' })
        return true
      }
      const body = await parseBody(req)
      const out = await pack.advanceMilestone(body.game, body.evidence)
      sendJson(res, out.ok ? 200 : 400, out)
      return true
    }

    if (pathname === '/games/skills/search' && req.method === 'GET') {
      const pack = await getGamePack()
      if (!pack) {
        sendJson(res, 200, { ok: true, available: false, total: 0, matches: [] })
        return true
      }
      const out = pack.searchSkills({
        game: url.searchParams.get('game') || '',
        query: url.searchParams.get('query') || '',
        limit: Number(url.searchParams.get('limit') || 12),
      })
      sendJson(res, 200, out)
      return true
    }

    if (pathname === '/games/skills/read' && req.method === 'GET') {
      const pack = await getGamePack()
      if (!pack) {
        sendJson(res, 503, { ok: false, error: 'game-pack unavailable' })
        return true
      }
      const out = pack.readSkill({
        id: url.searchParams.get('id') || '',
        section: url.searchParams.get('section') || '',
        maxChars: Number(url.searchParams.get('maxChars') || 4500),
      })
      sendJson(res, out.ok ? 200 : 404, out)
      return true
    }

    if (pathname === '/games/status' || /^\/games\/(factorio|stardew|rimworld)\/status$/.test(pathname)) {
      const m = /^\/games\/([^/]+)\/status$/.exec(pathname)
      const game = m ? m[1] : (url.searchParams.get('game') || 'all')
      const orch = await getGameOrch()
      if (!orch) {
        const pack = await getGamePack()
        const catalog = pack ? await pack.listBridgeStatuses().catch(() => null) : null
        sendJson(res, 200, { ok: true, games: {}, bridgeCatalog: catalog?.games || [], updatedAt: new Date().toISOString() })
        return true
      }
      sendJson(res, 200, await orch.status(game))
      return true
    }

    if ((pathname === '/games/up' || /^\/games\/(factorio|stardew|rimworld)\/up$/.test(pathname)) && req.method === 'POST') {
      const m = /^\/games\/([^/]+)\/up$/.exec(pathname)
      const body = await parseBody(req).catch(() => ({}))
      const game = m ? m[1] : String(body.game || '')
      const orch = await getGameOrch()
      if (!orch) {
        sendJson(res, 503, { ok: false, game, error: 'game orchestrator unavailable' })
        return true
      }
      const out = await orch.up(game)
      sendJson(res, out.ok ? 200 : 500, out)
      return true
    }

    if ((pathname === '/games/down' || /^\/games\/(factorio|stardew|rimworld)\/down$/.test(pathname)) && req.method === 'POST') {
      const m = /^\/games\/([^/]+)\/down$/.exec(pathname)
      const body = await parseBody(req).catch(() => ({}))
      const game = m ? m[1] : String(body.game || '')
      const orch = await getGameOrch()
      if (!orch) {
        sendJson(res, 503, { ok: false, game, error: 'game orchestrator unavailable' })
        return true
      }
      const out = await orch.down(game)
      sendJson(res, out.ok ? 200 : 500, out)
      return true
    }

    return false
  }

  function dispose() {
    fleet.dispose()
  }

  return { handleRequest, getGamePack, getGameOrch, dispose }
}
