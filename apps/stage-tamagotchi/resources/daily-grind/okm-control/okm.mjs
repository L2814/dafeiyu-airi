import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const LAUNCHER_PS1 = join(HERE, 'run-okm-item.ps1')
const STATE_DIR = process.env.DAILY_GRIND_DIR || 'C:\\tmp\\airi-daily-grind'

const WATCHED_PROCESS_NAMES = [
  'ScriptManager.App',
  'ScriptManager.Agent',
  'BetterGI',
  'YuanShen',
  'March7th Assistant',
  'March7th Launcher',
  'StarRail',
  'MaaPetit',
  'PetitPlanet',
  'HYP',
]

const PROJECT_ALIASES = new Map([
  ['bettergi', 'bettergi'],
  ['bgi', 'bettergi'],
  ['genshin', 'bettergi'],
  ['原神', 'bettergi'],
  ['更好的原神', 'bettergi'],
  ['m7a', 'm7a'],
  ['starrail', 'm7a'],
  ['hsr', 'm7a'],
  ['星铁', 'm7a'],
  ['星铁日常', 'm7a'],
  ['三月七', 'm7a'],
  ['三月七小助手', 'm7a'],
  ['maapetit', 'maapetit'],
  ['petit', 'maapetit'],
  ['星布谷地', 'maapetit'],
  ['星布谷地小助手', 'maapetit'],
  ['钓鱼', 'maapetit'],
  ['zzz', 'zzz-od'],
  ['zzz-od', 'zzz-od'],
  ['绝区零', 'zzz-od'],
  ['绝区零一条龙', 'zzz-od'],
  ['cwagent', 'custom-d5c5b5b3'],
  ['currencywars', 'custom-d5c5b5b3'],
  ['currency-wars', 'custom-d5c5b5b3'],
  ['货币战争', 'custom-d5c5b5b3'],
  ['星铁货币战争', 'custom-d5c5b5b3'],
  ['星穹铁道货币战争', 'custom-d5c5b5b3'],
  ['custom-d5c5b5b3', 'custom-d5c5b5b3'],
])

export function resolveOkmRoot() {
  const candidates = [
    process.env.OK_MANAGER_ROOT,
    'E:\\ok-manager',
    'D:\\ok-manager',
  ].filter(Boolean)
  for (const dir of candidates) {
    if (existsSync(join(dir, 'ScriptManager.App.exe'))) return dir
  }
  return process.env.OK_MANAGER_ROOT || 'E:\\ok-manager'
}

export function readJsonSafe(file) {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  }
  catch {
    return null
  }
}

function resolveProjectRoot(okmRoot, manifest, scriptState) {
  if (scriptState?.SourceType === 'local' && scriptState?.LocalDirectory) {
    return String(scriptState.LocalDirectory)
  }
  if (manifest?.installDirectory) {
    return join(okmRoot, String(manifest.installDirectory))
  }
  return ''
}

function readMaaPetitInstances(rootDir) {
  const cfg = readJsonSafe(join(rootDir, 'config', 'mxu-MaaPetit.json'))
  if (!cfg || !Array.isArray(cfg.instances)) return []
  return cfg.instances
    .filter(inst => inst && inst.name)
    .map(inst => ({
      id: String(inst.id || ''),
      name: String(inst.name),
      tasks: Array.isArray(inst.tasks)
        ? inst.tasks.filter(t => t?.enabled).map(t => String(t.taskName || ''))
        : [],
    }))
}

function latestLogTail(logsDir, prefix, lines = 4) {
  try {
    if (!existsSync(logsDir)) return null
    const matches = readdirSync(logsDir)
      .filter(f => f.startsWith(`${prefix}-`) && f.endsWith('.log'))
      .map(f => ({ name: f, path: join(logsDir, f), mtimeMs: statSync(join(logsDir, f)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    if (!matches.length) return null
    const content = readFileSync(matches[0].path, 'utf8').split(/\r?\n/).filter(Boolean)
    return {
      file: matches[0].path,
      updatedAt: new Date(matches[0].mtimeMs).toISOString(),
      tail: content.slice(-lines),
    }
  }
  catch {
    return null
  }
}

function latestCwagentSummary(scriptPath) {
  try {
    if (!scriptPath) return null
    const runsDir = join(dirname(scriptPath), 'runs')
    if (!existsSync(runsDir)) return null
    const dirs = readdirSync(runsDir)
      .map(name => ({ name, path: join(runsDir, name), stat: statSync(join(runsDir, name)) }))
      .filter(d => d.stat.isDirectory())
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    if (!dirs.length) return null
    const reportPath = join(dirs[0].path, 'report.md')
    return {
      runDir: dirs[0].path,
      reportExists: existsSync(reportPath),
      reportHead: existsSync(reportPath)
        ? readFileSync(reportPath, 'utf8').split(/\r?\n/).filter(Boolean).slice(0, 6)
        : [],
    }
  }
  catch {
    return null
  }
}

export function buildOkmCatalog(okmRoot = resolveOkmRoot()) {
  const state = readJsonSafe(join(okmRoot, 'state.json')) || {}
  const scriptsState = state.Scripts || {}
  const addedIds = Array.isArray(state.AddedProjectIds) ? state.AddedProjectIds.map(String) : []
  const customProjects = Array.isArray(state.CustomProjects) ? state.CustomProjects : []
  const customById = new Map(customProjects.map(cp => [String(cp.Id), cp]))
  const manifestsDir = join(okmRoot, 'scripts')

  const projects = []
  const seenIds = new Set()

  for (const id of [...addedIds, ...Object.keys(scriptsState)]) {
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    const st = scriptsState[id] || {}
    const custom = customById.get(id)
    if (custom) {
      const scriptPath = String(custom.ScriptPath || '')
      projects.push({
        id,
        kind: 'custom',
        name: String(custom.Name || id),
        inQueue: addedIds.includes(id),
        preferredSessionMode: st.PreferredSessionMode ?? null,
        executablePath: scriptPath,
        executableExists: Boolean(scriptPath && existsSync(scriptPath)),
        workingDirectory: custom.WorkingDirectory ? String(custom.WorkingDirectory) : (scriptPath ? dirname(scriptPath) : ''),
        arguments: String(custom.Arguments || ''),
        gameProcess: custom.GameProcess ? String(custom.GameProcess) : '',
        latestReport: latestCwagentSummary(scriptPath),
      })
      continue
    }

    const manifest = readJsonSafe(join(manifestsDir, `${id}.json`))
    const rootDir = resolveProjectRoot(okmRoot, manifest, st)
    const exeName = String(manifest?.queueExecutable || manifest?.executable || '')
    const guiExeName = String(manifest?.executable || exeName)
    const executablePath = rootDir && exeName ? join(rootDir, exeName) : ''
    const guiExecutablePath = rootDir && guiExeName ? join(rootDir, guiExeName) : ''
    const gameProcess = String(manifest?.gameWindow?.process || '')
    const entry = {
      id,
      kind: 'builtin',
      name: String(manifest?.name || id),
      inQueue: addedIds.includes(id),
      preferredSessionMode: st.PreferredSessionMode ?? manifest?.defaultSessionMode ?? null,
      rootDir,
      executablePath,
      executableExists: Boolean(executablePath && existsSync(executablePath)),
      guiExecutablePath,
      queueArguments: String(manifest?.queueArguments || ''),
      gameProcess,
    }
    if (id === 'maapetit' && rootDir) {
      entry.instances = readMaaPetitInstances(rootDir)
    }
    projects.push(entry)
  }

  return {
    okmRoot,
    appExe: join(okmRoot, 'ScriptManager.App.exe'),
    appExeExists: existsSync(join(okmRoot, 'ScriptManager.App.exe')),
    projects,
  }
}

export async function queryRuntimeState() {
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$names = @(${WATCHED_PROCESS_NAMES.map(n => `'${n}'`).join(',')})`,
    '$procs = @(Get-Process -Name $names | Select-Object ProcessName,Id,SessionId)',
    '$sessions = @(qwinsta 2>$null)',
    '@{ processes = $procs; sessions = $sessions } | ConvertTo-Json -Depth 3 -Compress',
  ].join('; ')
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-Command', ps],
      { timeout: 10_000, windowsHide: true, encoding: 'utf8' },
    )
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}')
    const procs = Array.isArray(parsed.processes)
      ? parsed.processes
      : parsed.processes ? [parsed.processes] : []
    const sessions = Array.isArray(parsed.sessions) ? parsed.sessions : []
    return { ok: true, processes: procs, sessions }
  }
  catch (err) {
    return { ok: false, processes: [], sessions: [], error: String(err?.message || err) }
  }
}

export async function runViaHelperPs1(payload) {
  if (!existsSync(LAUNCHER_PS1)) {
    throw new Error(`Missing helper script: ${LAUNCHER_PS1}`)
  }
  mkdirSync(STATE_DIR, { recursive: true })
  const payloadFile = join(STATE_DIR, `okm-payload-${process.pid}-${Date.now()}.json`)
  writeFileSync(payloadFile, JSON.stringify(payload), 'utf8')
  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LAUNCHER_PS1, '-PayloadPath', payloadFile],
      { timeout: 25_000, windowsHide: true, encoding: 'utf8' },
    )
    const raw = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '{}'
    const parsed = JSON.parse(raw)
    if (stderr && !parsed.stderr) parsed.stderr = String(stderr).trim()
    return parsed
  }
  catch (err) {
    const out = String(err?.stdout || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0]
    if (out) {
      try { return JSON.parse(out) }
      catch {}
    }
    return { ok: false, error: String(err?.message || err) }
  }
  finally {
    try { unlinkSync(payloadFile) }
    catch {}
  }
}

export async function getOkmStatus() {
  const catalog = buildOkmCatalog()
  const runtime = await queryRuntimeState()
  const byName = new Map()
  for (const p of runtime.processes) {
    const k = String(p.ProcessName || '').toLowerCase()
    const list = byName.get(k) || []
    list.push({ id: p.Id, sessionId: p.SessionId })
    byName.set(k, list)
  }
  const logsDir = join(catalog.okmRoot, 'logs')
  const projectsWithState = catalog.projects.map(proj => ({
    ...proj,
    log: latestLogTail(logsDir, proj.id, 3),
    gameRunning: proj.gameProcess
      ? (byName.get(proj.gameProcess.replace(/\.exe$/i, '').toLowerCase()) || [])
      : [],
  }))
  return {
    ok: true,
    okmRoot: catalog.okmRoot,
    okmInstalled: catalog.appExeExists,
    okmRunning: byName.get('scriptmanager.app') || [],
    childAgentRunning: byName.get('scriptmanager.agent') || [],
    hypRunning: byName.get('hyp') || [],
    sessions: runtime.sessions,
    projects: projectsWithState,
  }
}

export async function launchOkm({ action = 'open', dryRun = false } = {}) {
  const catalog = buildOkmCatalog()
  if (!catalog.appExeExists) {
    return { ok: false, error: `找不到 OK-Manager: ${catalog.appExe}` }
  }
  const runtime = await queryRuntimeState()
  const running = runtime.processes.filter(p => String(p.ProcessName).toLowerCase() === 'scriptmanager.app')
  const act = action === 'run_queue' ? 'run_queue' : 'open'
  if (act === 'open' && running.length > 0) {
    return {
      ok: true,
      alreadyRunning: true,
      action: act,
      processes: running,
      note: 'OK脚本管家已经在运行中；受系统权限与单实例设计限制，如需单跑某个子会话项目请在界面内点击对应卡片，或改用 okm_run_project 直接通过预设脚本启动。',
    }
  }
  const args = act === 'run_queue' ? ['--run-queue'] : []
  const payload = { filePath: catalog.appExe, arguments: args, workingDirectory: catalog.okmRoot }
  if (dryRun) {
    return { ok: true, dryRun: true, action: act, payload, running }
  }
  const res = await runViaHelperPs1(payload)
  if (!res.ok && res.uacCancelled) {
    return { ...res, error: 'OK-Manager 需要管理员权限，系统弹出 UAC 确认时被取消或超时未点确认。' }
  }
  return {
    ...res,
    action: act,
    command: `${catalog.appExe}${args.length ? ` ${args.join(' ')}` : ''}`,
    note: act === 'run_queue'
      ? '已向 OK-Manager 发起全队列启动指令（--run-queue）。'
      : '已发起拉起 OK-Manager（若当前非管理员启动可能会弹一次 UAC 确认框）。',
  }
}

export function resolveProjectEntry(catalog, projectQuery) {
  const q = String(projectQuery || '').trim()
  if (!q) return null
  const low = q.toLowerCase()
  const aliasedId = PROJECT_ALIASES.get(low) || PROJECT_ALIASES.get(q)
  if (aliasedId) {
    const hit = catalog.projects.find(p => p.id.toLowerCase() === aliasedId)
    if (hit) return hit
  }
  return catalog.projects.find(p =>
    p.id.toLowerCase() === low
    || p.name.toLowerCase() === low
    || p.name.toLowerCase().includes(low),
  ) || null
}

function buildLaunchSpec(proj, { mode = 'auto', name = '', instance = '' } = {}) {
  const m = String(mode || 'auto').trim().toLowerCase()
  if (proj.id === 'bettergi') {
    if (m === 'gui') {
      return { filePath: proj.guiExecutablePath || proj.executablePath, arguments: [], workingDirectory: proj.rootDir }
    }
    if (m === 'groups') {
      const grp = String(name || instance || '').trim()
      if (!grp) throw new Error('BetterGI groups 模式需要传入配置组名（name）')
      return {
        filePath: proj.executablePath,
        arguments: ['--startGroups', ...grp.split(',').map(s => s.trim()).filter(Boolean)],
        workingDirectory: proj.rootDir,
      }
    }
    const odName = String(name || instance || '').trim()
    return {
      filePath: proj.executablePath,
      arguments: odName ? ['startOneDragon', odName] : ['startOneDragon'],
      workingDirectory: proj.rootDir,
    }
  }

  if (proj.id === 'm7a') {
    if (m === 'gui') {
      return { filePath: proj.guiExecutablePath || proj.executablePath, arguments: [], workingDirectory: proj.rootDir }
    }
    return {
      filePath: proj.executablePath,
      arguments: ['main', '--non-interactive', '--after-finish', 'Exit'],
      workingDirectory: proj.rootDir,
    }
  }

  if (proj.id === 'maapetit') {
    if (m === 'gui') {
      return { filePath: proj.guiExecutablePath || proj.executablePath, arguments: [], workingDirectory: proj.rootDir }
    }
    const wantInst = String(instance || name || '').trim()
    const available = proj.instances || []
    let picked = ''
    if (wantInst) {
      const exact = available.find(i => i.name === wantInst || i.id === wantInst)
      const fuzzy = available.find(i => i.name.includes(wantInst))
      if (!exact && !fuzzy && available.length) {
        throw new Error(`找不到 MaaPetit 实例「${wantInst}」，可用实例：${available.map(i => i.name).join('、')}`)
      }
      picked = (exact || fuzzy)?.name || wantInst
    }
    else if (available.length) {
      picked = (available.find(i => i.name === '海岸巡逻自动钓鱼') || available[0]).name
    }
    return {
      filePath: proj.executablePath,
      arguments: ['--autostart', '--quit-after-run', ...(picked ? ['-i', picked] : [])],
      workingDirectory: proj.rootDir,
      pickedInstance: picked,
    }
  }

  if (proj.kind === 'custom') {
    const rawArgs = proj.arguments ? proj.arguments.split(/\s+/).filter(Boolean) : []
    return {
      filePath: proj.executablePath,
      arguments: rawArgs,
      workingDirectory: proj.workingDirectory || dirname(proj.executablePath),
    }
  }

  const qArgs = proj.queueArguments ? proj.queueArguments.split(/\s+/).filter(Boolean) : []
  return {
    filePath: proj.executablePath,
    arguments: m === 'gui' ? [] : qArgs,
    workingDirectory: proj.rootDir,
  }
}

const PROJECT_STOP_PROCESSES = {
  bettergi: ['BetterGI'],
  m7a: ['March7th Assistant', 'March7th Launcher'],
  maapetit: ['MaaPetit'],
  'zzz-od': [],
  'custom-d5c5b5b3': [],
}

function collectProjectProcessNames(proj, { closeGame = true } = {}) {
  const names = new Set(PROJECT_STOP_PROCESSES[proj.id] || [])
  for (const exe of [proj.executablePath, proj.guiExecutablePath]) {
    const base = exe ? basename(exe) : ''
    if (/\.exe$/i.test(base)) names.add(base.replace(/\.exe$/i, ''))
  }
  if (closeGame && proj.gameProcess) {
    names.add(String(proj.gameProcess).replace(/\.exe$/i, ''))
  }
  if (closeGame && proj.id === 'custom-d5c5b5b3') {
    names.add('StarRail')
  }
  return [...names].filter(Boolean)
}

async function stopProcessesByNames(names, { elevate = false } = {}) {
  if (!names.length) return { stopped: [], accessDenied: [], remaining: [] }
  const psQuoted = names.map(n => `'${n.replace(/'/g, "''")}'`).join(',')
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$procs = @(Get-Process -Name @(${psQuoted}))`,
    '$stopped = @(); $denied = @()',
    'foreach ($p in $procs) {',
    '  try {',
    '    Stop-Process -Id $p.Id -Force -ErrorAction Stop',
    '    $stopped += @{ name = $p.ProcessName; pid = $p.Id; sessionId = $p.SessionId }',
    '  } catch {',
    '    $denied += @{ name = $p.ProcessName; pid = $p.Id; sessionId = $p.SessionId; error = $_.Exception.Message }',
    '  }',
    '}',
    '@{ stopped = $stopped; accessDenied = $denied } | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ')
  let stopped = []
  let accessDenied = []
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], {
      timeout: 10_000,
      windowsHide: true,
      encoding: 'utf8',
    })
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}')
    stopped = Array.isArray(parsed.stopped) ? parsed.stopped : parsed.stopped ? [parsed.stopped] : []
    accessDenied = Array.isArray(parsed.accessDenied) ? parsed.accessDenied : parsed.accessDenied ? [parsed.accessDenied] : []
  }
  catch (err) {
    accessDenied = [{ name: names.join(','), error: String(err?.message || err) }]
  }

  if (accessDenied.length > 0 && elevate) {
    const pids = accessDenied.map(d => d.pid).filter(Boolean)
    const args = pids.length > 0
      ? ['/F', ...pids.flatMap(id => ['/PID', String(id)])]
      : ['/F', ...names.flatMap(n => ['/IM', `${n}.exe`])]
    const res = await runViaHelperPs1({
      filePath: 'taskkill.exe',
      arguments: args,
      windowStyle: 'Hidden',
      runAs: true,
    })
    if (res.ok) {
      stopped = [...stopped, ...accessDenied.map(d => ({ ...d, elevated: true }))]
      accessDenied = []
    }
  }

  // Wait briefly and verify no matching process remains.
  let remaining = []
  for (let i = 0; i < 6; i++) {
    await new Promise(r => setTimeout(r, 350))
    const check = await queryRuntimeState()
    remaining = check.processes.filter(p => names.some(n => n.toLowerCase() === String(p.ProcessName || '').toLowerCase()))
    if (!remaining.length) break
  }
  return { stopped, accessDenied, remaining }
}

/**
 * Stop an OK-Manager managed script/helper (and optionally its game process or child-session agent).
 * Uses cwagent HTTP shutdown for StarRail when available, then Stop-Process for normal desktop helpers.
 */
export async function stopOkmProject({ project, closeGame = true, shutdownServe = false, elevate = false, dryRun = false } = {}) {
  const q = String(project || '').trim().toLowerCase()
  const isChildTarget = q === 'child_session' || q === '子会话' || q === 'okm_child'
  if (isChildTarget) {
    const targetNames = ['ScriptManager.Agent', ...(closeGame ? ['StarRail', 'YuanShen', 'PetitPlanet', 'MaaPetit'] : [])]
    if (dryRun) return { ok: true, dryRun: true, project: 'child_session', targetNames }
    const res = await stopProcessesByNames(targetNames, { elevate })
    return {
      ok: res.remaining.length === 0 && res.accessDenied.length === 0,
      project: 'child_session',
      name: 'OK-Manager 子会话进程',
      ...res,
      error: res.accessDenied.length > 0
        ? '部分进程拥有管理员权限被系统拒绝关闭；如需要可传 elevate=true 弹出 UAC 提权关闭。'
        : (res.remaining.length > 0 ? `仍有残留进程未退出：${res.remaining.map(r => `${r.ProcessName}(${r.Id})`).join('、')}` : null),
    }
  }

  const catalog = buildOkmCatalog()
  const proj = resolveProjectEntry(catalog, project)
  if (!proj) {
    return {
      ok: false,
      error: `未找到匹配项目「${project}」，当前已配置项目：${catalog.projects.map(p => `${p.name}(${p.id})`).join('、')}`,
    }
  }

  const targetNames = collectProjectProcessNames(proj, { closeGame })
  if (dryRun) {
    return { ok: true, dryRun: true, project: proj.id, name: proj.name, targetNames }
  }

  let cwagentRes = null
  if (proj.id === 'custom-d5c5b5b3') {
    try {
      const { stopCwagent } = await import(new URL('../cwagent-control/cwagent-ctl.mjs', import.meta.url).href)
      cwagentRes = await stopCwagent({
        reason: 'okm_stop 停止货币战争项目',
        by: 'okm-control',
        closeGame: Boolean(closeGame),
        shutdownServe: Boolean(shutdownServe),
        stopWatcher: true,
      })
    }
    catch {}
  }

  const res = await stopProcessesByNames(targetNames, { elevate })
  const ok = res.remaining.length === 0 && res.accessDenied.length === 0
  return {
    ok,
    project: proj.id,
    name: proj.name,
    targetNames,
    cwagentStopped: cwagentRes,
    ...res,
    error: res.accessDenied.length > 0
      ? `部分进程(${res.accessDenied.map(d => d.name).join('、')})受管理员权限保护无法直接结束；可传 elevate=true 触发一次标准 UAC 提权关闭，或通过 cwagent HTTP 服务内关闭。`
      : (res.remaining.length > 0 ? `仍有残留进程未退出：${res.remaining.map(r => `${r.ProcessName}(${r.Id})`).join('、')}` : null),
    note: ok
      ? `已停止「${proj.name}」相关进程${targetNames.length ? `（${targetNames.join('、')}）` : ''}。`
      : undefined,
  }
}

export async function runOkmProject({ project, mode = 'auto', name = '', instance = '', restart = false, closeGame = false, dryRun = false } = {}) {
  const catalog = buildOkmCatalog()
  const proj = resolveProjectEntry(catalog, project)
  if (!proj) {
    return {
      ok: false,
      error: `未找到匹配项目「${project}」，当前已配置项目：${catalog.projects.map(p => `${p.name}(${p.id})`).join('、')}`,
    }
  }

  let spec
  try {
    spec = buildLaunchSpec(proj, { mode, name, instance })
  }
  catch (err) {
    return { ok: false, project: proj.id, error: String(err?.message || err) }
  }

  if (!spec.filePath || !existsSync(spec.filePath)) {
    return { ok: false, project: proj.id, error: `启动脚本或可执行文件不存在: ${spec.filePath}` }
  }

  let stoppedBeforeRestart = null
  if (restart && !dryRun) {
    stoppedBeforeRestart = await stopOkmProject({ project: proj.id, closeGame: Boolean(closeGame), dryRun: false })
    if (!stoppedBeforeRestart.ok) {
      return {
        ok: false,
        project: proj.id,
        name: proj.name,
        stoppedBeforeRestart,
        error: `重启前关闭旧进程失败：${stoppedBeforeRestart.error || '旧进程仍在运行'}`,
      }
    }
  }

  const runtime = await queryRuntimeState()
  const isProcUp = procName => runtime.processes.some(p => String(p.ProcessName).toLowerCase() === procName.toLowerCase())

  const conflicts = []
  if (proj.id === 'bettergi' && isProcUp('BetterGI')) {
    conflicts.push('BetterGI 已在运行，直接重复启动会无效或冲突')
  }
  if ((proj.id === 'm7a' || proj.id === 'custom-d5c5b5b3') && isProcUp('StarRail')) {
    const s = runtime.processes.filter(p => String(p.ProcessName).toLowerCase() === 'starrail').map(p => `Session ${p.SessionId}`).join(',')
    conflicts.push(`StarRail.exe 已经在运行中 (${s})，先结束当前星铁任务再启动更稳妥`)
  }
  if (proj.id === 'maapetit' && isProcUp('MaaPetit')) {
    conflicts.push('MaaPetit.exe 已在运行中')
  }
  if (conflicts.length > 0) {
    return {
      ok: false,
      project: proj.id,
      name: proj.name,
      conflicts,
      error: conflicts.join('；'),
    }
  }

  const warnings = []
  if (proj.id === 'maapetit' && isProcUp('HYP')) {
    warnings.push('检测到米哈游启动器 HYP.exe 正在运行，如触发启动游戏前置任务且双开冲突，可能卡在「等待中」')
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      project: proj.id,
      name: proj.name,
      executionScope: 'main-desktop-preset',
      command: `${spec.filePath} ${spec.arguments.join(' ')}`.trim(),
      workingDirectory: spec.workingDirectory,
      pickedInstance: spec.pickedInstance || null,
      warnings,
    }
  }

  const res = await runViaHelperPs1({
    filePath: spec.filePath,
    arguments: spec.arguments,
    workingDirectory: spec.workingDirectory,
    runAs: proj.kind === 'custom' && /\.bat$|\.cmd$|\.ps1$/i.test(spec.filePath),
  })
  if (!res.ok && res.uacCancelled) {
    return {
      ...res,
      project: proj.id,
      name: proj.name,
      error: `${proj.name} 需要管理员权限，系统 UAC 确认被取消或无人点击。`,
    }
  }
  return {
    ...res,
    project: proj.id,
    name: proj.name,
    executionScope: 'main-desktop-preset',
    command: `${spec.filePath} ${spec.arguments.join(' ')}`.trim(),
    pickedInstance: spec.pickedInstance || null,
    ...(stoppedBeforeRestart ? { stoppedBeforeRestart } : {}),
    warnings,
    note: `已通过预设脚本在当前桌面拉起「${proj.name}」（注：独立预设脚本直起不经过 OK-Manager 子会话隔离；如需在后台子会话隔离执行，请用 okm_launch 跑队列或在 OK-Manager 内点击该卡片）。`,
  }
}
