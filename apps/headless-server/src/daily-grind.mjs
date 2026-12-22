import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { resolveGameResourcesDir } from './config.mjs'

const execFileAsync = promisify(execFile)

const BETTERGI_ROOT_ENVS = ['DSH_GAME_DAILY_BETTERGI_ROOT', 'DSH_GAME_DAILY_BETTERGI', 'BETTERGI_ROOT']
const PROBE_DRIVES = ['C:', 'D:', 'E:', 'F:', 'G:', 'H:']

/** Strip quotes, trailing slashes, and `.exe` filename so callers may pass either a dir or exe path. */
export function normalizeBetterGiRoot(raw) {
  let v = String(raw == null ? '' : raw).trim().replace(/^["']+|["']+$/g, '').trim().replace(/[\\/]+$/, '')
  if (!v) return ''
  if (/\.exe$/i.test(v)) v = dirname(v)
  return v
}

function safeReadJson(file) {
  try {
    if (!file || !existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  }
  catch {
    return null
  }
}

export function resolveBetterGiRoot(env = process.env) {
  for (const key of BETTERGI_ROOT_ENVS) {
    const dir = normalizeBetterGiRoot(env[key])
    if (dir && existsSync(join(dir, 'BetterGI.exe'))) {
      return { root: dir, exists: true, source: `env:${key}` }
    }
  }
  const fromExeEnv = normalizeBetterGiRoot(env.BETTERGI_EXE)
  if (fromExeEnv && existsSync(join(fromExeEnv, 'BetterGI.exe'))) {
    return { root: fromExeEnv, exists: true, source: 'env:BETTERGI_EXE' }
  }
  if (env.AIRI_NO_DESKTOP_AUTODETECT === '1' || env.NODE_ENV === 'test') {
    const explicit = normalizeBetterGiRoot(env.BETTERGI_ROOT || env.DSH_GAME_DAILY_BETTERGI_ROOT || env.BETTERGI_EXE)
    return {
      root: explicit,
      exists: Boolean(explicit && existsSync(join(explicit, 'BetterGI.exe'))),
      source: 'test-isolated',
    }
  }
  const home = homedir()
  const pointer = join(home, '.dsh', 'game-daily', 'bettergi-root.txt')
  try {
    if (existsSync(pointer)) {
      const candidate = normalizeBetterGiRoot(readFileSync(pointer, 'utf8').replace(/^\uFEFF/, ''))
      if (candidate && existsSync(join(candidate, 'BetterGI.exe'))) {
        return { root: candidate, exists: true, source: 'pointer' }
      }
    }
  }
  catch {}

  const candidates = []
  for (const drive of PROBE_DRIVES) {
    for (const sub of ['Program Files', 'software', 'Games', 'Tools']) {
      candidates.push(`${drive}\\${sub}\\BetterGI`)
    }
    candidates.push(`${drive}\\BetterGI`)
  }
  candidates.push(join(home, 'BetterGI'), join(home, 'Games', 'BetterGI'))
  if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, 'Programs', 'BetterGI'))
  for (const dir of candidates) {
    if (existsSync(join(dir, 'BetterGI.exe'))) {
      return { root: dir, exists: true, source: 'probe' }
    }
  }
  return { root: '', exists: false, source: 'not-found' }
}

export function resolveDailyGrindPaths(env = process.env, cfg = null) {
  const res = resolveGameResourcesDir(env)
  const bgi = resolveBetterGiRoot(env)
  const stateDir = env.DAILY_GRIND_DIR
    ? resolve(env.DAILY_GRIND_DIR)
    : (env.AIRI_DATA_DIR && cfg?.dataDir
        ? join(cfg.dataDir, 'daily-grind')
        : (cfg?.dataDir ? join(cfg.dataDir, 'daily-grind') : 'C:\\tmp\\airi-daily-grind'))
  return {
    ...res,
    betterGiRoot: bgi.root,
    betterGiExists: bgi.exists,
    betterGiSource: bgi.source,
    betterGiExe: bgi.root ? join(bgi.root, 'BetterGI.exe') : '',
    stateDir,
    ledgerFile: join(stateDir, 'daily-ledger.json'),
  }
}

function defaultLedger(betterGiExists = false) {
  return {
    genshin: {
      lastRunDate: '',
      status: 'idle',
      summary: betterGiExists ? 'BetterGI 引擎已就位，待巡检或启动' : '未检测到本地 BetterGI.exe',
      tasks: ['每日委托4/4', '浓缩树脂/秘境清体力', '尘歌壶洞天宝钱', '自动派遣探索'],
    },
    starrail: {
      lastRunDate: '',
      status: 'idle',
      summary: '尚未接入本机星铁执行器（可用三月七小助手 M7A）',
      tasks: ['每日实训500活跃', '拟造花萼/凝滞虚影清开拓力', '委托派遣领奖'],
    },
  }
}

export function loadDailyLedger(paths) {
  const fallback = defaultLedger(paths.betterGiExists)
  const loaded = safeReadJson(paths.ledgerFile)
  if (!loaded || typeof loaded !== 'object') return fallback
  return {
    genshin: { ...fallback.genshin, ...(loaded.genshin || {}) },
    starrail: { ...fallback.starrail, ...(loaded.starrail || {}) },
  }
}

export function saveDailyLedger(paths, ledger) {
  mkdirSync(paths.stateDir, { recursive: true })
  writeFileSync(paths.ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
}

export function markDailyLedger(paths, { game = 'genshin', status = 'done', summary = '' } = {}) {
  const ledger = loadDailyLedger(paths)
  const key = game === 'starrail' ? 'starrail' : 'genshin'
  ledger[key] = {
    ...ledger[key],
    lastRunDate: new Date().toISOString().slice(0, 10),
    status: String(status || ledger[key].status || 'done'),
    summary: String(summary || ledger[key].summary || ''),
  }
  saveDailyLedger(paths, ledger)
  return { ok: true, game: key, updated: ledger[key], ledger }
}

/**
 * Fast local probe of BetterGI files without spawning PowerShell; safe for `/daily-grind` polling.
 */
export function inspectBetterGiLocal(paths) {
  if (!paths.betterGiExists || !paths.betterGiRoot) {
    return {
      betterGiReady: false,
      betterGiRoot: paths.betterGiRoot || '',
      betterGiExe: paths.betterGiExe || '',
      betterGiSource: paths.betterGiSource,
      configPresent: false,
      gameExePath: '',
      gameExeExists: false,
      captureMode: '',
      pickKey: '',
      selectedOneDragon: '',
      oneDragonConfigs: [],
      scriptGroups: [],
      latestLog: null,
    }
  }
  const root = paths.betterGiRoot
  const cfg = safeReadJson(join(root, 'User', 'config.json'))
  const installPath = String(cfg?.genshinStartConfig?.installPath || '').trim()

  const oneDragonDir = join(root, 'User', 'OneDragon')
  const oneDragonConfigs = []
  if (existsSync(oneDragonDir)) {
    for (const name of readdirSync(oneDragonDir)) {
      if (!name.endsWith('.json')) continue
      const parsed = safeReadJson(join(oneDragonDir, name))
      oneDragonConfigs.push({
        file: name,
        name: String(parsed?.Name || name.replace(/\.json$/i, '')),
      })
    }
  }

  const groupDir = join(root, 'User', 'ScriptGroup')
  const scriptGroups = []
  if (existsSync(groupDir)) {
    for (const name of readdirSync(groupDir)) {
      if (!name.endsWith('.json')) continue
      const parsed = safeReadJson(join(groupDir, name))
      scriptGroups.push({
        file: name,
        name: String(parsed?.name || name.replace(/\.json$/i, '')),
        projects: Array.isArray(parsed?.projects) ? parsed.projects.length : 0,
      })
    }
  }

  let latestLog = null
  const logDir = join(root, 'log')
  if (existsSync(logDir)) {
    const logs = readdirSync(logDir)
      .filter(f => /^better-genshin-impact.*\.log$/i.test(f))
      .map(f => {
        const full = join(logDir, f)
        return { name: f, full, mtimeMs: statSync(full).mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    if (logs[0]) {
      latestLog = {
        file: logs[0].name,
        updatedAt: new Date(logs[0].mtimeMs).toISOString(),
      }
    }
  }

  return {
    betterGiReady: true,
    betterGiRoot: root,
    betterGiExe: paths.betterGiExe,
    betterGiSource: paths.betterGiSource,
    configPresent: Boolean(cfg),
    gameExePath: installPath,
    gameExeExists: Boolean(installPath && existsSync(installPath)),
    captureMode: String(cfg?.captureMode || ''),
    pickKey: String(cfg?.autoPickConfig?.pickKey || ''),
    selectedOneDragon: String(cfg?.selectedOneDragonFlowConfigName || ''),
    oneDragonConfigs,
    scriptGroups,
    latestLog,
  }
}

export function getDailyGrindSnapshot(cfg, env = process.env) {
  const paths = resolveDailyGrindPaths(env, cfg)
  const local = inspectBetterGiLocal(paths)
  const ledger = loadDailyLedger(paths)
  return {
    ok: true,
    betterGiReady: local.betterGiReady,
    mcpBundled: paths.hasBetterGiMcp && paths.hasBetterGiSkillScripts,
    ...local,
    ledger,
  }
}

/**
 * Invoke a single tool on the bundled `bettergi-mcp.mjs` stdio server using JSON-RPC 2.0.
 */
export async function callBetterGiMcp(toolName, args = {}, { paths, timeoutMs = 65_000, spawnImpl = spawn } = {}) {
  const resolved = paths || resolveDailyGrindPaths(process.env)
  if (!resolved.hasBetterGiMcp || !existsSync(resolved.betterGiMcp)) {
    return { ok: false, error: `bundled bettergi-mcp not found: ${resolved.betterGiMcp || '(empty)'}` }
  }
  return await new Promise((resolveCall) => {
    const childEnv = {
      ...process.env,
      ...(resolved.betterGiRoot ? { BETTERGI_ROOT: resolved.betterGiRoot, DSH_GAME_DAILY_BETTERGI_ROOT: resolved.betterGiRoot } : {}),
      ...(resolved.hasBetterGiSkillScripts ? { BETTERGI_SKILL_DIR: resolved.betterGiSkillScripts } : {}),
      BETTERGI_MCP: resolved.betterGiMcp,
      AIRI_DAILY_GRIND: '1',
    }
    const child = spawnImpl(process.execPath, [resolved.betterGiMcp], {
      cwd: dirname(resolved.betterGiMcp),
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let settled = false
    let buf = ''
    let stderrBuf = ''
    let initSent = false
    let callSent = false
    const finish = (out) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.stdin?.end() } catch {}
      try { child.kill() } catch {}
      resolveCall(out)
    }
    const timer = setTimeout(() => {
      finish({ ok: false, error: `bettergi-mcp call ${toolName} timed out after ${timeoutMs}ms`, stderr: stderrBuf.trim() })
    }, timeoutMs)

    child.stderr?.on('data', (d) => {
      if (stderrBuf.length < 256 * 1024) stderrBuf = (stderrBuf + String(d)).slice(-256 * 1024)
    })
    child.on('error', (err) => {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err), stderr: stderrBuf.trim() })
    })
    child.on('close', (code) => {
      if (!settled) {
        finish({ ok: false, error: `bettergi-mcp exited prematurely (code=${code})`, stderr: stderrBuf.trim() })
      }
    })
    child.stdout?.on('data', (chunk) => {
      if (buf.length > 512 * 1024) buf = buf.slice(-256 * 1024)
      buf += String(chunk)
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) }
        catch { continue }
        if (msg.id === 1 && !callSent) {
          callSent = true
          try {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`)
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: toolName, arguments: args || {} } })}\n`)
          }
          catch (err) {
            finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
            return
          }
        }
        else if (msg.id === 2) {
          if (msg.error) {
            finish({ ok: false, error: msg.error.message || JSON.stringify(msg.error), stderr: stderrBuf.trim() })
            return
          }
          const result = msg.result || {}
          const text = Array.isArray(result.content)
            ? result.content.map(c => c?.text || '').filter(Boolean).join('\n')
            : ''
          finish({ ok: !result.isError, isError: Boolean(result.isError), text, structured: result.structuredContent || null })
          return
        }
      }
    })

    if (!initSent) {
      initSent = true
      try {
        child.stdin.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'airi-headless-server', version: '1.0.0' } },
        })}\n`)
      }
      catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    }
  })
}

async function runResolutionFix(args = {}, paths) {
  if (!paths.hasBetterGiSkillScripts) {
    return { ok: false, error: `bettergi-control scripts missing: ${paths.betterGiSkillScripts}` }
  }
  const runner = join(dirname(paths.betterGiMcp), 'run-utf8.ps1')
  const script = join(paths.betterGiSkillScripts, 'bgi-set-resolution.ps1')
  if (!existsSync(runner) || !existsSync(script)) {
    return { ok: false, error: `resolution script missing: ${script}` }
  }
  const psArgs = ['-Json']
  if (paths.betterGiRoot) psArgs.push('-Root', paths.betterGiRoot)
  if (args.dry_run) psArgs.push('-DryRun')
  else psArgs.push('-Apply')
  if (args.start_game) psArgs.push('-StartGame')
  if (args.direct_start) psArgs.push('-DirectStart')
  if (args.verify !== false) psArgs.push('-Verify')
  if (args.width) psArgs.push('-Width', String(args.width))
  if (args.height) psArgs.push('-Height', String(args.height))

  const payload = join(paths.stateDir, `bgi-res-${process.pid}-${Date.now()}.json`)
  mkdirSync(paths.stateDir, { recursive: true })
  writeFileSync(payload, JSON.stringify({ script, args: psArgs }), 'utf8')
  const parsePsOut = (rawStdout, rawStderr, exitCode = 0) => {
    const clean = String(rawStdout || '').trim()
    const s = clean.indexOf('{')
    const e = clean.lastIndexOf('}')
    if (s >= 0 && e > s) {
      try {
        const parsed = JSON.parse(clean.slice(s, e + 1))
        return { exitCode, ...parsed }
      }
      catch {}
    }
    return { ok: exitCode === 0, exitCode, text: clean, stderr: String(rawStderr || '').trim() }
  }
  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', runner, payload],
      { timeout: 120_000, windowsHide: true, encoding: 'utf8' },
    )
    return parsePsOut(stdout, stderr, 0)
  }
  catch (err) {
    const out = parsePsOut(err?.stdout, err?.stderr, typeof err?.code === 'number' ? err.code : 1)
    if (!out.error && !out.message && err instanceof Error) out.error = err.message
    return out
  }
  finally {
    try { if (existsSync(payload)) unlinkSync(payload) } catch {}
  }
}

export const dailyToolDefs = [
  {
    name: 'daily_status',
    description: '查看《原神》和《星穹铁道》今日代肝台账，以及 BetterGI 引擎版本、原神路径、一条龙配置、配置组和最近日志概况。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bgi_doctor',
    description: 'BetterGI 开跑前全面体检（只读，不拉起进程）：检查安装与路径、原神窗口是否 16:9 且 ≥1920×1080 及在前台、DPI 缩放、截图模式、拾取键、路线版本与配置组完整性。',
    inputSchema: {
      type: 'object',
      properties: {
        material: { type: 'string', description: '可选：同时检查某材料（如 星螺 / 树莓）的采集路线是否就绪' },
      },
    },
  },
  {
    name: 'bgi_prepare',
    description: 'BetterGI/原神运行前准备与进程控制：查实时窗口状态(status)、联动启动原神(start_game)、把原神从最小化恢复并置前(focus_game)、修改注册表修正16:9/1080p窗口(fix_resolution)、或关闭原神/BetterGI(close，改配置前必关)。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start_game', 'focus_game', 'fix_resolution', 'close'], description: '要执行的准备动作' },
        target: { type: 'string', enum: ['game', 'bettergi', 'both'], description: 'close 动作的目标，默认 game' },
        no_focus: { type: 'boolean', description: 'focus_game 时仅还原不抢前台' },
        start_game: { type: 'boolean', description: 'fix_resolution 写完注册表后是否联动启动游戏' },
        direct_start: { type: 'boolean', description: 'fix_resolution 时直接启动 YuanShen.exe 不走 BetterGI' },
        confirm: { type: 'boolean', description: 'close 为真执行时必填 true' },
        dry_run: { type: 'boolean', description: '仅预览不改动（close / fix_resolution 支持）' },
      },
      required: ['action'],
    },
  },
  {
    name: 'bgi_run',
    description: '调度 BetterGI 执行原神任务：跑一条龙(one_dragon)、跑配置组(groups)、检索并一键采集材料(collect)、跑 JS 脚本(js)、或列出本机配置组/JS脚本(list_groups / list_js)。触发后会立即返回并记入台账，随后用 bgi_watch 轮询直到收尾。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['one_dragon', 'groups', 'collect', 'js', 'list_groups', 'list_js'], description: '执行/查询模式' },
        config: { type: 'string', description: 'one_dragon 配置名（需在 User\\OneDragon 存在，如 日常）' },
        groups: { type: 'array', items: { type: 'string' }, description: 'groups 模式的配置组名数组' },
        material: { type: 'string', description: 'collect 模式的材料名（如 星螺 / 薄荷）' },
        name: { type: 'string', description: 'js 模式的脚本名' },
        dry_run: { type: 'boolean', description: '仅预览不触发（collect/one_dragon/groups 支持）' },
        confirm: { type: 'boolean', description: '真实触发 collect 时需传 true' },
        force: { type: 'boolean', description: '强行绕过前置门禁（不推荐）' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'bgi_watch',
    description: '观察 BetterGI 运行进度并判定成败，或检索错误日志与战果汇总：watch（支持 wait_seconds 最多50秒轮询）、results（采集/执行战果）、logs（查 ERR/WRN 或关键字）。运行完会自动回写今日代肝台账。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['watch', 'results', 'logs'], description: '默认 watch' },
        mode: { type: 'string', enum: ['oneDragon', 'groups'], description: 'watch 模式，默认 groups' },
        wait_seconds: { type: 'number', description: 'watch 单次轮询等待秒数（0~50）' },
        since_minutes: { type: 'number', description: '日志回看分钟数，默认 180' },
        material: { type: 'string', description: 'results 按材料过滤' },
        group: { type: 'string', description: 'results 按配置组过滤' },
        pattern: { type: 'string', description: 'logs 检索正则/关键词' },
        levels: { type: 'array', items: { type: 'string' }, description: 'logs 级别过滤，如 ["ERR","WRN"]' },
      },
    },
  },
  {
    name: 'daily_mark_report',
    description: '手动更新今日《原神》或《星穹铁道》代肝台账状态与战报摘要（供桌面与 QQ 汇报使用）。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['genshin', 'starrail'] },
        status: { type: 'string', enum: ['idle', 'running', 'done', 'blocked'] },
        summary: { type: 'string', description: '战报摘要' },
      },
      required: ['game', 'status', 'summary'],
    },
  },
]

export async function handleDailyTool(name, args = {}, runtime = {}) {
  const env = runtime.env || process.env
  const cfg = runtime.cfg || null
  const paths = resolveDailyGrindPaths(env, cfg)
  const callBgi = runtime.callBetterGiMcp || ((tool, a, extra = {}) => callBetterGiMcp(tool, a, { paths, ...extra }))

  if (name === 'daily_status') {
    const snap = getDailyGrindSnapshot(cfg, env)
    return {
      today: new Date().toISOString().slice(0, 10),
      ...snap,
    }
  }

  if (name === 'daily_mark_report') {
    return markDailyLedger(paths, args)
  }

  if (name === 'bgi_doctor') {
    return await callBgi('bgi_doctor', args.material ? { material: args.material } : {})
  }

  if (name === 'bgi_prepare') {
    const action = String(args.action || 'status')
    if (action === 'status') return await callBgi('bgi_status', {})
    if (action === 'start_game') {
      const waitSeconds = Math.max(0, Math.min(50, Number(args.wait_seconds ?? 35) || 35))
      return await callBgi('bgi_start_game', {
        wait_seconds: waitSeconds,
      }, { timeoutMs: (waitSeconds + 50) * 1000 })
    }
    if (action === 'focus_game') {
      return await callBgi('bgi_focus_game', { no_focus: Boolean(args.no_focus) })
    }
    if (action === 'close') {
      return await callBgi('bgi_close', {
        target: args.target || 'game',
        force: Boolean(args.force),
        dry_run: Boolean(args.dry_run),
        confirm: Boolean(args.confirm),
      })
    }
    if (action === 'fix_resolution') {
      const verify = args.verify !== undefined ? Boolean(args.verify) : Boolean(args.start_game)
      return await runResolutionFix({ ...args, verify }, paths)
    }
    throw new Error(`Unsupported bgi_prepare action: ${action}`)
  }

  if (name === 'bgi_run') {
    const mode = String(args.mode || '')
    if (mode === 'list_groups') return await callBgi('bgi_list_groups', {})
    if (mode === 'list_js') return await callBgi('bgi_list_js_scripts', {})
    if (mode === 'one_dragon') {
      const waitSeconds = Math.max(0, Math.min(50, Number(args.wait_seconds ?? 20) || 0))
      const res = await callBgi('bgi_run_one_dragon', {
        config: args.config || '日常',
        wait_seconds: waitSeconds,
        dry_run: Boolean(args.dry_run),
        force: Boolean(args.force),
      }, { timeoutMs: (waitSeconds + 50) * 1000 })
      if (res.ok && !args.dry_run) {
        markDailyLedger(paths, { game: 'genshin', status: 'running', summary: `已触发 BetterGI 一条龙（${args.config || '日常'}）` })
      }
      return res
    }
    if (mode === 'groups') {
      const groups = Array.isArray(args.groups) ? args.groups : (args.groups ? [String(args.groups)] : [])
      const waitSeconds = Math.max(0, Math.min(50, Number(args.wait_seconds ?? 20) || 0))
      const res = await callBgi('bgi_run_groups', {
        groups,
        wait_seconds: waitSeconds,
        dry_run: Boolean(args.dry_run),
        force: Boolean(args.force),
      }, { timeoutMs: (waitSeconds + 50) * 1000 })
      if (res.ok && !args.dry_run) {
        markDailyLedger(paths, { game: 'genshin', status: 'running', summary: `已触发 BetterGI 配置组（${groups.join(', ') || '默认'}）` })
      }
      return res
    }
    if (mode === 'collect') {
      if (!args.material) throw new Error('bgi_run(mode="collect") 需要 material 参数')
      const res = await callBgi('bgi_collect_now', {
        material: args.material,
        dry_run: Boolean(args.dry_run),
        confirm: Boolean(args.confirm),
        force: Boolean(args.force),
      })
      if (res.ok && args.confirm && !args.dry_run) {
        markDailyLedger(paths, { game: 'genshin', status: 'running', summary: `正在采集原神材料「${args.material}」` })
      }
      return res
    }
    if (mode === 'js') {
      if (!args.name) throw new Error('bgi_run(mode="js") 需要 name 参数')
      const res = await callBgi('bgi_run_js', {
        name: args.name,
        run: !args.dry_run,
        force: Boolean(args.force),
      })
      if (res.ok && !args.dry_run) {
        markDailyLedger(paths, { game: 'genshin', status: 'running', summary: `已触发 BetterGI JS 脚本「${args.name}」` })
      }
      return res
    }
    throw new Error(`Unsupported bgi_run mode: ${mode}`)
  }

  if (name === 'bgi_watch') {
    const action = String(args.action || 'watch')
    if (action === 'results') {
      return await callBgi('bgi_results', {
        ...(args.material ? { material: args.material } : {}),
        ...(args.group ? { group: args.group } : {}),
        ...(args.date ? { date: args.date } : {}),
      })
    }
    if (action === 'logs') {
      return await callBgi('bgi_log_search', {
        ...(args.pattern ? { pattern: args.pattern } : {}),
        ...(Array.isArray(args.levels) ? { levels: args.levels } : {}),
        since_minutes: args.since_minutes ?? 180,
      })
    }
    const res = await callBgi('bgi_watch', {
      mode: args.mode || 'groups',
      since_minutes: args.since_minutes ?? 180,
      wait_seconds: Math.max(0, Math.min(50, Number(args.wait_seconds ?? 10) || 0)),
    })
    const txt = String(res.text || '')
    if (/verdict\s*[:：]\s*success/i.test(txt) || /判定[：:]\s*成功/.test(txt)) {
      markDailyLedger(paths, { game: 'genshin', status: 'done', summary: txt.split('\n')[0].slice(0, 140) })
    }
    else if (/verdict\s*[:：]\s*failed/i.test(txt) || /判定[：:]\s*失败/.test(txt)) {
      markDailyLedger(paths, { game: 'genshin', status: 'blocked', summary: txt.split('\n')[0].slice(0, 140) })
    }
    return res
  }

  throw new Error(`Unknown daily-grind tool: ${name}`)
}
