import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { launchOkm, queryRuntimeState, readJsonSafe, runViaHelperPs1 } from '../okm-control/okm.mjs'

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const WATCH_SCRIPT = join(HERE, 'cwagent-watch.mjs')
const STATE_DIR = process.env.DAILY_GRIND_DIR || 'C:\\tmp\\airi-daily-grind'
export const WATCH_STATE_FILE = join(STATE_DIR, 'cwagent-watch.json')

const CRITICAL_OUTER_UI_KEYWORDS = [
  '扫码支付',
  '支付宝',
  '微信支付',
  '无名客的荣勋',
  '无名客的奖章',
  '无名勋礼',
  '朝露公馆',
]

export function resolveCwagentRoot() {
  const candidates = [
    process.env.CWAGENT_HOME,
    'E:\\hsr-currency-wars-agent',
    'D:\\hsr-currency-wars-agent',
  ].filter(Boolean)
  for (const dir of candidates) {
    if (existsSync(join(dir, 'pyproject.toml')) && existsSync(join(dir, 'src', 'cwagent'))) {
      return dir
    }
  }
  return process.env.CWAGENT_HOME || 'E:\\hsr-currency-wars-agent'
}

export function resolveCwagentBaseUrl() {
  return (process.env.CWAGENT_URL || 'http://127.0.0.1:8770').replace(/\/+$/, '')
}

async function fetchJson(url, { method = 'GET', body, timeoutMs = 4000 } = {}) {
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = text }
    return { ok: res.ok, status: res.status, data }
  }
  catch (err) {
    return { ok: false, status: 0, error: String(err?.message || err) }
  }
}

export function analyzeRunDir(runDir, nowMs = Date.now()) {
  if (!runDir || !existsSync(runDir)) return null
  const meta = readJsonSafe(join(runDir, 'meta.json')) || {}
  const stepsFile = join(runDir, 'steps.jsonl')
  const reportFile = join(runDir, 'report.md')

  let steps = []
  let stepsMtimeMs = 0
  if (existsSync(stepsFile)) {
    try {
      stepsMtimeMs = statSync(stepsFile).mtimeMs
      const lines = readFileSync(stepsFile, 'utf8').split(/\r?\n/).filter(Boolean)
      for (const ln of lines) {
        try { steps.push(JSON.parse(ln)) } catch {}
      }
    }
    catch {}
  }

  let totalInputTokens = 0
  let totalOutputTokens = 0
  const nodeCounts = {}
  const recentErrors = []
  for (const st of steps) {
    const usage = st?.decision?.usage || st?.usage || {}
    totalInputTokens += Number(usage.input_tokens || usage.prompt_tokens || 0)
    totalOutputTokens += Number(usage.output_tokens || usage.completion_tokens || 0)
    if (st?.node) {
      nodeCounts[st.node] = (nodeCounts[st.node] || 0) + 1
    }
    if (st?.error) {
      recentErrors.push({ step: st.step, ts: st.ts, error: String(st.error).slice(0, 140) })
    }
  }

  const latest = steps.length ? steps[steps.length - 1] : null
  const latestTexts = Array.isArray(latest?.texts) ? latest.texts.join(' | ') : ''
  const currentNode = latest?.node || null
  const currentScreen = latest?.screen || null
  const currentNodeSteps = currentNode ? (nodeCounts[currentNode] || 0) : 0
  const lastStepAgeSec = stepsMtimeMs ? Math.max(0, Math.round((nowMs - stepsMtimeMs) / 1000)) : null
  const isSettled = Boolean(meta.ended_at || meta.result)

  const alerts = []
  const outerHits = CRITICAL_OUTER_UI_KEYWORDS.filter(k => latestTexts.includes(k))
  if (currentScreen === 'other' && outerHits.length > 0 && !isSettled) {
    alerts.push({
      code: 'OUT_OF_MATCH_OR_PAYMENT',
      severity: 'critical',
      message: `检测到脱离对局/付费相关界面关键字 (${outerHits.join('、')})，建议立即叫停防止误触。`,
    })
  }
  if (recentErrors.some(e => e.error.includes('游戏窗口已最小化')) && !isSettled) {
    alerts.push({
      code: 'WINDOW_MINIMIZED',
      severity: 'critical',
      message: '游戏窗口被最小化，截图失败。',
    })
  }
  if (!isSettled && lastStepAgeSec !== null && lastStepAgeSec >= 180) {
    alerts.push({
      code: lastStepAgeSec >= 300 ? 'STEP_STALL' : 'STEP_SLOW',
      severity: lastStepAgeSec >= 300 ? 'critical' : 'warn',
      message: `已有 ${lastStepAgeSec} 秒未写入新步骤，可能在战斗中或卡死。`,
    })
  }
  if (!isSettled && currentNode && currentNodeSteps >= 12) {
    alerts.push({
      code: 'HIGH_NODE_LOOP',
      severity: 'warn',
      message: `节点 ${currentNode} 连续调用已达 ${currentNodeSteps} 步，注意是否陷入操作死循环。`,
    })
  }
  if (!isSettled && recentErrors.length > 0) {
    const lastErr = recentErrors[recentErrors.length - 1]
    if (latest && lastErr.step >= (latest.step - 2)) {
      alerts.push({
        code: 'RECENT_STEP_ERROR',
        severity: 'warn',
        message: `近期步骤 #${lastErr.step} 报错：${lastErr.error}`,
      })
    }
  }

  let reportSummary = []
  if (existsSync(reportFile)) {
    try {
      reportSummary = readFileSync(reportFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(0, 8)
    }
    catch {}
  }

  return {
    runId: runDir.split(/[\\/]/).pop() || '',
    runDir,
    profile: meta.profile || null,
    model: meta.model || null,
    difficulty: meta.difficulty || null,
    startedAt: meta.started_at || null,
    endedAt: meta.ended_at || null,
    result: meta.result || null,
    pid: meta.pid || null,
    stepCount: steps.length,
    latestStep: latest?.step ?? null,
    latestTs: latest?.ts ?? null,
    lastStepAgeSec,
    node: currentNode,
    nodeSteps: currentNodeSteps,
    screen: currentScreen,
    lastAction: latest?.decision?.actions?.[0]?.type || null,
    lastAnalysis: latest?.decision?.analysis ? String(latest.decision.analysis).slice(0, 140) : null,
    totalInputTokens,
    totalOutputTokens,
    recentErrors: recentErrors.slice(-3),
    alerts,
    reportExists: existsSync(reportFile),
    reportSummary,
  }
}

export function findLatestRunDir(cwagentRoot = resolveCwagentRoot()) {
  const runsDir = join(cwagentRoot, 'runs')
  if (!existsSync(runsDir)) return null
  const dirs = readdirSync(runsDir)
    .map(name => ({ name, path: join(runsDir, name), stat: statSync(join(runsDir, name)) }))
    .filter(d => d.stat.isDirectory())
    .sort((a, b) => b.name.localeCompare(a.name))
  return dirs.length ? dirs[0].path : null
}

async function queryCwagentProcesses() {
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$sr = @(Get-Process -Name "StarRail" | Select-Object ProcessName,Id,SessionId)',
    '$py = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like "python*" -and $_.CommandLine -like "*cwagent*" } | Select-Object ProcessId,Name,SessionId,CommandLine)',
    '$w = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "node.exe" -and $_.CommandLine -like "*cwagent-watch.mjs*" } | Select-Object ProcessId,CommandLine)',
    '@{ starRail = $sr; cwagent = $py; watchers = $w } | ConvertTo-Json -Depth 3 -Compress',
  ].join('; ')
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-Command', ps],
      { timeout: 10_000, windowsHide: true, encoding: 'utf8' },
    )
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}')
    const norm = v => Array.isArray(v) ? v : (v ? [v] : [])
    return {
      starRail: norm(parsed.starRail),
      cwagent: norm(parsed.cwagent),
      watchers: norm(parsed.watchers),
    }
  }
  catch {
    return { starRail: [], cwagent: [], watchers: [] }
  }
}

export async function getCwagentStatus({ runId = '' } = {}) {
  const cwagentRoot = resolveCwagentRoot()
  const baseUrl = resolveCwagentBaseUrl()
  const [apiStatus, apiPlay, procs] = await Promise.all([
    fetchJson(`${baseUrl}/api/status`, { timeoutMs: 2500 }),
    fetchJson(`${baseUrl}/api/play`, { timeoutMs: 2500 }),
    queryCwagentProcesses(),
  ])

  const targetRunId = String(runId || apiPlay.data?.run_id || '').trim()
  const runDir = targetRunId
    ? join(cwagentRoot, 'runs', targetRunId)
    : findLatestRunDir(cwagentRoot)
  const latestRun = runDir && existsSync(runDir) ? analyzeRunDir(runDir) : null
  const stopFlagPath = join(cwagentRoot, 'data', 'stop.flag')
  const watchState = readJsonSafe(WATCH_STATE_FILE)

  const httpPlayRunning = Boolean(apiPlay.ok && apiPlay.data?.running)
  const procPlayRunning = procs.cwagent.some(p => /cwagent\s+(?:play|serve)/i.test(String(p.CommandLine || '')) && !String(p.CommandLine || '').includes('pytest'))
  const fileLive = Boolean(latestRun && !latestRun.endedAt && !latestRun.result && latestRun.lastStepAgeSec !== null && latestRun.lastStepAgeSec < 900)
  const sessionIds = [...procs.cwagent, ...procs.starRail].map(p => Number(p.SessionId)).filter(n => Number.isFinite(n) && n > 0)
  const inChildSession = sessionIds.some(sid => sid > 1)

  return {
    ok: true,
    cwagentRoot,
    baseUrl,
    httpOnline: Boolean(apiStatus.ok),
    running: httpPlayRunning || (procPlayRunning && fileLive),
    inChildSession,
    sessionIds: [...new Set(sessionIds)],
    httpPlay: apiPlay.ok ? apiPlay.data : null,
    stopFlagPending: existsSync(stopFlagPath),
    processes: procs,
    latestRun,
    watcher: watchState ? {
      ...watchState,
      alive: procs.watchers.some(w => Number(w.ProcessId) === Number(watchState.watcherPid)),
    } : { alive: procs.watchers.length > 0, activePids: procs.watchers.map(w => w.ProcessId) },
  }
}

function startWatchDaemon({ rounds = 1, pollSeconds = 15, autoStopOnCritical = true, watchExistingRunId = '' } = {}) {
  mkdirSync(STATE_DIR, { recursive: true })
  const child = spawn(
    process.execPath,
    [
      WATCH_SCRIPT,
      '--rounds', String(Math.max(1, Math.min(50, Number(rounds) || 1))),
      '--poll', String(Math.max(5, Math.min(120, Number(pollSeconds) || 15))),
      '--auto-stop', autoStopOnCritical ? '1' : '0',
      ...(watchExistingRunId ? ['--initial-run', watchExistingRunId] : []),
    ],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, CWAGENT_HOME: resolveCwagentRoot(), DAILY_GRIND_DIR: STATE_DIR },
    },
  )
  child.unref()
  return { ok: true, watcherPid: child.pid, rounds: Number(rounds) || 1, pollSeconds: Number(pollSeconds) || 15, autoStopOnCritical }
}

async function stopWatchDaemons() {
  const procs = await queryCwagentProcesses()
  const pids = procs.watchers.map(w => Number(w.ProcessId)).filter(Boolean)
  for (const pid of pids) {
    try { process.kill(pid) } catch {}
  }
  const cur = readJsonSafe(WATCH_STATE_FILE)
  if (cur && typeof cur === 'object') {
    cur.status = 'stopped'
    cur.stoppedAt = new Date().toISOString()
    try { writeFileSync(WATCH_STATE_FILE, `${JSON.stringify(cur, null, 2)}\n`, 'utf8') } catch {}
  }
  return { stoppedPids: pids }
}

export async function startCwagent({
  rounds = 1,
  mode = 'auto',
  model = '',
  effort = '',
  guide = '',
  difficulty = '',
  maxSteps = 700,
  keepServe = false,
  watch = true,
  autoStopOnCritical = true,
  pollSeconds = 15,
  dryRun = false,
} = {}) {
  const cwagentRoot = resolveCwagentRoot()
  const baseUrl = resolveCwagentBaseUrl()
  const cleanRounds = Math.max(1, Math.min(50, Number(rounds) || 1))
  const status = await getCwagentStatus()
  if (status.running) {
    return {
      ok: false,
      error: `货币战争已在运行中 (${status.httpPlay?.run_id || status.latestRun?.runId || 'active'})，请先 cwagent_stop 再开新测试。`,
      status,
    }
  }

  const stopFlagPath = join(cwagentRoot, 'data', 'stop.flag')
  if (!dryRun && existsSync(stopFlagPath)) {
    try { unlinkSync(stopFlagPath) } catch {}
  }

  const m = String(mode || 'auto').toLowerCase()
  const playPayload = { rounds: cleanRounds, max_steps: Number(maxSteps) || 700 }
  if (model) playPayload.model = String(model).trim()
  if (effort) playPayload.effort = String(effort).trim()
  if (guide) playPayload.guide = String(guide).trim()
  if (difficulty) playPayload.difficulty = String(difficulty).trim()

  // Prefer live HTTP control server when online (handles Child Session seamlessly with 0 UAC).
  if ((m === 'auto' || m === 'serve_api' || m === 'child_session') && status.httpOnline) {
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        launchMode: 'serve_api',
        inChildSession: status.inChildSession,
        endpoint: `${baseUrl}/api/play/start`,
        payload: playPayload,
        watch,
        autoStopOnCritical,
      }
    }
    const resp = await fetchJson(`${baseUrl}/api/play/start`, { method: 'POST', body: playPayload, timeoutMs: 12000 })
    if (!resp.ok) {
      return { ok: false, launchMode: 'serve_api', status: resp.status, error: resp.data?.detail || resp.error || 'HTTP 启动失败' }
    }
    if (watch) await stopWatchDaemons()
    const watcher = watch ? startWatchDaemon({ rounds: cleanRounds, pollSeconds, autoStopOnCritical }) : null
    return {
      ok: true,
      launchMode: 'serve_api',
      inChildSession: status.inChildSession,
      zeroUac: true,
      rounds: cleanRounds,
      play: resp.data,
      watcher,
      note: `已免 UAC 直接通过 HTTP ${baseUrl}${status.inChildSession ? '（子会话隔离内）' : ''}发起连续 ${cleanRounds} 轮货币战争测试${watcher ? '，并挂起后台持续巡检' : ''}。`,
    }
  }

  if (m === 'serve_api' || m === 'auto' || m === 'child_session') {
    const okm = await queryRuntimeState()
    const okmUp = okm.processes.some(p => String(p.ProcessName || '').toLowerCase() === 'scriptmanager.app')
    return {
      ok: false,
      needsChildSessionBoot: true,
      okmRunning: okmUp,
      launchMode: m,
      error: `当前子会话控制面 (${baseUrl}) 尚未拉起。为避免主桌面抢鼠标及弹出 UAC 确认框，默认不会在主桌面强行提权启动。`,
      nextStep: okmUp
        ? '请在电脑托盘打开已在运行的 OK-Manager，点击一次「Run-星穹铁道货币战争」卡片完成子会话常驻拉起；之后所有远程指令都会 0 UAC 直接在子会话里执行。若你确定要直接在当前主桌面运行（会弹 UAC），可显式指定 mode="main_desktop"。'
        : '请先以管理员运行一次 OK-Manager 并点击「Run-星穹铁道货币战争」进入子会话常驻待命；或显式指定 mode="main_desktop" 在当前主桌面拉起。',
    }
  }

  const launchArgsPath = join(cwagentRoot, 'data', 'launch_args.json')
  const batPath = join(cwagentRoot, 'run-cwagent-child.bat')
  if (!existsSync(batPath)) {
    return { ok: false, error: `找不到启动脚本: ${batPath}` }
  }

  const launchArgs = {
    rounds: cleanRounds,
    model: playPayload.model || '',
    effort: playPayload.effort || '',
    guide: playPayload.guide || '',
    difficulty: playPayload.difficulty || '',
    maxSteps: playPayload.max_steps,
    keepServe: Boolean(keepServe),
  }

  if (m === 'okm_queue') {
    if (dryRun) {
      return { ok: true, dryRun: true, launchMode: 'okm_queue', launchArgs, watch, autoStopOnCritical }
    }
    mkdirSync(dirname(launchArgsPath), { recursive: true })
    writeFileSync(launchArgsPath, JSON.stringify(launchArgs, null, 2), 'utf8')
    const okmRes = await launchOkm({ action: 'run_queue', dryRun: false })
    if (!okmRes.ok) return { ...okmRes, launchMode: 'okm_queue' }
    if (watch) await stopWatchDaemons()
    const watcher = watch ? startWatchDaemon({ rounds: cleanRounds, pollSeconds, autoStopOnCritical }) : null
    return {
      ok: true,
      launchMode: 'okm_queue',
      rounds: cleanRounds,
      watcher,
      okm: okmRes,
      note: `已写入 launch_args.json (rounds=${cleanRounds}) 并触发 OK-Manager 队列执行（子会话隔离）；后台持续监测已就绪。`,
    }
  }

  // Default desktop elevated launcher (run-cwagent-child.bat starts StarRail if needed + HTTP 8770 serve + rounds).
  if (status.processes.starRail.length > 0) {
    const sess = status.processes.starRail[0].SessionId
    if (sess !== undefined && sess !== null && sess > 1) {
      return {
        ok: false,
        error: `StarRail.exe 正在子会话 (Session ${sess}) 运行，但 HTTP 8770 未开启。请在 OK-Manager 点击“停止”或从子会话重跑一次（带上 KeepServe 后即可直接远程控制）。`,
      }
    }
  }

  if (dryRun) {
    return { ok: true, dryRun: true, launchMode: 'main_desktop', script: batPath, launchArgs, watch, autoStopOnCritical }
  }
  mkdirSync(dirname(launchArgsPath), { recursive: true })
  writeFileSync(launchArgsPath, JSON.stringify(launchArgs, null, 2), 'utf8')
  const psRes = await runViaHelperPs1({
    filePath: batPath,
    arguments: [],
    workingDirectory: cwagentRoot,
    runAs: true,
  })
  if (!psRes.ok) {
    return { ...psRes, launchMode: 'main_desktop' }
  }
  if (watch) await stopWatchDaemons()
  const watcher = watch ? startWatchDaemon({ rounds: cleanRounds, pollSeconds, autoStopOnCritical }) : null
  return {
    ok: true,
    launchMode: 'main_desktop',
    rounds: cleanRounds,
    watcher,
    note: `已发起主桌面货币战争（${cleanRounds} 轮，带 HTTP 8770 与 stop.flag 控制），${watcher ? '后台持续巡检已启动' : ''}。如弹出 UAC 请点确认。`,
  }
}

export async function stopCwagent({ reason = 'Agent 一键叫停', by = 'agent', closeGame = false, stopWatcher = true, shutdownServe = false } = {}) {
  const cwagentRoot = resolveCwagentRoot()
  const baseUrl = resolveCwagentBaseUrl()
  const dataDir = join(cwagentRoot, 'data')
  mkdirSync(dataDir, { recursive: true })
  const stopFlagPath = join(dataDir, 'stop.flag')
  writeFileSync(
    stopFlagPath,
    JSON.stringify({ by, reason, ts: new Date().toISOString() }, null, 2),
    'utf8',
  )
  let shutdownFlagWritten = null
  if (shutdownServe) {
    shutdownFlagWritten = join(dataDir, 'shutdown_serve.flag')
    writeFileSync(
      shutdownFlagWritten,
      JSON.stringify({ by, reason, ts: new Date().toISOString() }, null, 2),
      'utf8',
    )
  }

  const stopEndpoint = closeGame ? `${baseUrl}/api/play/stop?close_game=true` : `${baseUrl}/api/play/stop`
  const apiStop = await fetchJson(stopEndpoint, { method: 'POST', timeoutMs: 7000 })
  const watcherResult = stopWatcher ? await stopWatchDaemons() : null

  let gameStopError = apiStop.data?.game_stop_error || null
  let gameClosed = Boolean(apiStop.data?.game_closed)
  if (closeGame && !gameClosed) {
    try {
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', 'Stop-Process -Name StarRail -Force -ErrorAction Stop'],
        { timeout: 6000, windowsHide: true, encoding: 'utf8' },
      )
      gameClosed = true
      gameStopError = null
    }
    catch (err) {
      const msg = String(err?.message || err).slice(0, 180)
      if (!/Cannot find a process/i.test(msg)) {
        gameStopError = msg
      }
      else {
        gameClosed = true
        gameStopError = null
      }
    }
  }

  const latest = findLatestRunDir(cwagentRoot)
  return {
    ok: true,
    stopFlagWritten: stopFlagPath,
    shutdownFlagWritten,
    httpStopped: Boolean(apiStop.ok),
    watcherStopped: watcherResult,
    gameClosed,
    gameStopError,
    latestRunId: latest ? latest.split(/[\\/]/).pop() : null,
    note: shutdownServe
      ? '已下发停机与退出子会话服务信号，本局停下后将退出子会话 8770 服务。'
      : '已下发 stop.flag 与 HTTP 急停指令，cwagent 将在约 0.5 秒内停下本批对局并保留子会话 8770 服务待命（下次可直接免 UAC 开局）。',
  }
}

export async function controlCwagentWatch({ action = 'status', rounds = 1, pollSeconds = 15, autoStopOnCritical = true } = {}) {
  const act = String(action || 'status').toLowerCase()
  if (act === 'stop') {
    const res = await stopWatchDaemons()
    return { ok: true, action: 'stop', ...res }
  }
  if (act === 'start') {
    await stopWatchDaemons()
    const st = await getCwagentStatus()
    const watchInfo = startWatchDaemon({
      rounds,
      pollSeconds,
      autoStopOnCritical,
      watchExistingRunId: st.running ? (st.latestRun?.runId || '') : '',
    })
    return { ok: true, action: 'start', ...watchInfo }
  }
  const cur = readJsonSafe(WATCH_STATE_FILE)
  const procs = await queryCwagentProcesses()
  return {
    ok: true,
    action: 'status',
    alive: procs.watchers.length > 0,
    activePids: procs.watchers.map(w => w.ProcessId),
    state: cur,
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()
if (isMain) {
  const [cmd = 'status', ...rest] = process.argv.slice(2)
  const flags = {}
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const nxt = rest[i + 1]
      if (nxt && !nxt.startsWith('--')) {
        flags[k] = nxt
        i++
      }
      else {
        flags[k] = true
      }
    }
  }
  let out
  if (cmd === 'status') out = await getCwagentStatus({ runId: flags.run })
  else if (cmd === 'start') {
    out = await startCwagent({
      rounds: flags.rounds ? Number(flags.rounds) : 1,
      mode: flags.mode || 'auto',
      model: flags.model || '',
      effort: flags.effort || '',
      guide: flags.guide || '',
      difficulty: flags.difficulty || '',
      keepServe: flags.keepServe === true || flags.keepServe === '1',
      watch: flags.watch !== '0' && flags.watch !== 'false',
      autoStopOnCritical: flags.autoStop !== '0' && flags.autoStop !== 'false',
      dryRun: Boolean(flags.dryRun),
    })
  }
  else if (cmd === 'stop') {
    out = await stopCwagent({
      reason: flags.reason || 'CLI 一键叫停',
      by: flags.by || 'cli',
      closeGame: Boolean(flags.closeGame),
      shutdownServe: Boolean(flags.shutdownServe),
    })
  }
  else if (cmd === 'watch') {
    out = await controlCwagentWatch({
      action: flags.action || 'status',
      rounds: flags.rounds ? Number(flags.rounds) : 1,
      pollSeconds: flags.poll ? Number(flags.poll) : 15,
      autoStopOnCritical: flags.autoStop !== '0',
    })
  }
  else {
    out = { ok: false, error: `Unknown command: ${cmd}. Use status|start|stop|watch.` }
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
}
