#!/usr/bin/env node
/**
 * AIRI daily-grind-mcp — Genshin Impact (BetterGI) & Star Rail Daily Proxy MCP
 * Delegates BetterGI inspection/control to the bundled dsh-game-daily toolkit (MIT).
 */

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getOkmStatus, launchOkm, runOkmProject, stopOkmProject } from './okm-control/okm.mjs'
import { controlCwagentWatch, getCwagentStatus, startCwagent, stopCwagent } from './cwagent-control/cwagent-ctl.mjs'

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const VERSION = '1.1.0'
const STATE_DIR = process.env.DAILY_GRIND_DIR || 'C:\\tmp\\airi-daily-grind'
const LEDGER_FILE = join(STATE_DIR, 'daily-ledger.json')
const SKILL_SCRIPTS = process.env.BETTERGI_SKILL_DIR || join(HERE, 'bettergi-control', 'scripts')
const RUNNER_PS1 = join(HERE, 'bettergi-mcp', 'run-utf8.ps1')

function resolveBetterGiExe() {
  const candidates = [
    process.env.BETTERGI_EXE,
    process.env.BETTERGI_ROOT ? join(process.env.BETTERGI_ROOT, 'BetterGI.exe') : '',
    process.env.DSH_GAME_DAILY_BETTERGI_ROOT ? join(process.env.DSH_GAME_DAILY_BETTERGI_ROOT, 'BetterGI.exe') : '',
    'C:\\Program Files\\BetterGI\\BetterGI.exe',
    'D:\\software\\BetterGI\\BetterGI.exe',
  ].filter(Boolean)
  for (const exe of candidates) {
    if (existsSync(exe)) return exe
  }
  return process.env.BETTERGI_EXE || 'C:\\Program Files\\BetterGI\\BetterGI.exe'
}

function readJsonSafe(file) {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  }
  catch {
    return null
  }
}

function loadLedger(hasBetterGi = false) {
  const loaded = readJsonSafe(LEDGER_FILE)
  const fallback = {
    genshin: {
      lastRunDate: '',
      status: 'idle',
      summary: hasBetterGi ? 'BetterGI 引擎已就位，待巡检或启动' : '未检测到本地 BetterGI.exe',
      tasks: ['每日委托4/4', '浓缩树脂/秘境清体力', '尘歌壶洞天宝钱', '自动派遣探索'],
    },
    starrail: {
      lastRunDate: '',
      status: 'idle',
      summary: '尚未接入本机星铁执行器',
      tasks: ['每日实训500活跃', '拟造花萼/凝滞虚影清开拓力', '委托派遣领奖'],
    },
  }
  if (!loaded || typeof loaded !== 'object') return fallback
  return {
    genshin: { ...fallback.genshin, ...(loaded.genshin || {}) },
    starrail: { ...fallback.starrail, ...(loaded.starrail || {}) },
  }
}

function saveLedger(ledger) {
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(LEDGER_FILE, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
}

async function runBgiPs(scriptName, psArgs = []) {
  const script = join(SKILL_SCRIPTS, scriptName)
  if (!existsSync(script) || !existsSync(RUNNER_PS1)) {
    throw new Error(`Missing BetterGI control script: ${script}`)
  }
  mkdirSync(STATE_DIR, { recursive: true })
  const payload = join(STATE_DIR, `dg-ps-${process.pid}-${Date.now()}.json`)
  writeFileSync(payload, JSON.stringify({ script, args: psArgs }), 'utf8')
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', RUNNER_PS1, payload],
    { timeout: 60_000, windowsHide: true, encoding: 'utf8' },
  )
  return { stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() }
}

const TOOLS = [
  {
    name: 'daily_status',
    description: '查询《原神》与《崩坏：星穹铁道》今日代肝状态、BetterGI 本地配置/一条龙/配置组列表及执行就绪度。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'daily_start',
    description: '触发《原神》BetterGI 或《崩坏：星穹铁道》三月七小助手自动代肝，并更新代肝台账；注：精细控制请用 bettergi MCP 或 okm_run_project。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['genshin', 'starrail'], description: 'genshin（原神 BetterGI）或 starrail（星铁 三月七小助手）' },
        mode: { type: 'string', enum: ['oneDragon', 'groups'], description: '仅 genshin：默认 oneDragon，也可指定 groups' },
        name: { type: 'string', description: '仅 genshin：一条龙配置名（默认 日常）或配置组名' },
        betterGiPath: { type: 'string', description: '可选：自定义 BetterGI.exe 路径' },
      },
      required: ['game'],
    },
  },
  {
    name: 'daily_mark_report',
    description: '记录或更新今日代肝战报摘要（供 AIRI 在 QQ 或桌面汇报）。',
    inputSchema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['genshin', 'starrail'] },
        status: { type: 'string', enum: ['idle', 'running', 'done', 'blocked'] },
        summary: { type: 'string', description: '战报详情' },
      },
      required: ['game', 'status', 'summary'],
    },
  },
  {
    name: 'okm_status',
    description: '查询 OK脚本管家（OK-Manager）在线状态、子会话状态，以及已配置的各个代肝项目（BetterGI/三月七小助手/MaaPetit/货币战争等）的进程与最新日志。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'okm_launch',
    description: '拉起 OK脚本管家界面，或触发 OK脚本管家全队列执行（--run-queue）。受 Windows 权限与 OK-Manager 命令行限制，单跑某一个项目请改用 okm_run_project。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'run_queue'], description: 'open=打开/激活 OK-Manager（默认）；run_queue=启动全队列' },
        dryRun: { type: 'boolean', description: '仅预览命令与状态，不真正启动' },
      },
    },
  },
  {
    name: 'okm_run_project',
    description: '通过预设启动脚本直接单独拉起 OK-Manager 中配置的某一个项目（支持 bettergi/原神、m7a/星铁日常、maapetit/星布谷地/钓鱼、cwagent/货币战争 及自定义项目）。注：独立预设脚本直起运行在主桌面，不经过 OK-Manager 子会话隔离。',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '项目 ID 或名称关键词，如 bettergi / 原神 / m7a / 三月七小助手 / maapetit / 星布谷地 / cwagent / 货币战争' },
        mode: { type: 'string', description: '可选：auto（默认，自动执行）/ gui（打开软件界面）/ oneDragon / groups（BetterGI 专用）' },
        instance: { type: 'string', description: '可选：MaaPetit 实例名（如 海岸巡逻自动钓鱼、日常领奖）或 BetterGI 配置名' },
        name: { type: 'string', description: '可选：与 instance 同义，BetterGI 配置名或 MaaPetit 实例名' },
        restart: { type: 'boolean', description: '可选：若已有旧进程占用，启动前先停止旧进程再重启（默认 false）' },
        closeGame: { type: 'boolean', description: '可选：配合 restart=true 时是否一并关闭对应游戏本体（默认 false）' },
        dryRun: { type: 'boolean', description: '仅做冲突校验与预览命令，不实际拉起' },
      },
      required: ['project'],
    },
  },
  {
    name: 'okm_stop',
    description: '停止 OK-Manager 管理的代肝项目进程（bettergi/m7a/maapetit/cwagent 或 child_session 子会话进程），可选是否一并关闭游戏本体及提权。',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '项目名或别名：bettergi / m7a / maapetit / cwagent / child_session' },
        closeGame: { type: 'boolean', description: '是否一并关闭对应游戏进程（默认 true）' },
        shutdownServe: { type: 'boolean', description: '仅 cwagent：是否顺便关掉 8770 常驻 HTTP 服务（默认 false）' },
        elevate: { type: 'boolean', description: '当普通权限被系统拒绝时，是否弹出标准 UAC 提权强关（默认 false）' },
        dryRun: { type: 'boolean', description: '仅预览要结束的进程名' },
      },
      required: ['project'],
    },
  },
  {
    name: 'cwagent_status',
    description: '深度查询《星穹铁道》货币战争（hsr-currency-wars-agent）当前运行状态：是否在线、第几轮、当前节点/界面、步数、距离上一步耗时、Token 消耗以及自动异常告警（如脱出对局进付费页面/卡死/窗口最小化/单节点空转）。',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '可选：指定查看某一个历史/当前对局 ID，默认最新一局' },
      },
    },
  },
  {
    name: 'cwagent_start',
    description: '启动一轮或多轮连续的货币战争测试（传 rounds 可连续自动打多轮），并默认同时开启后台持续检测与高危自动急停保护。',
    inputSchema: {
      type: 'object',
      properties: {
        rounds: { type: 'number', description: '连续测试轮数（1~50，默认 1）' },
        mode: { type: 'string', enum: ['auto', 'serve_api', 'main_desktop', 'child_session', 'okm_queue'], description: '启动方式：auto（优先复用已在线 HTTP 8770，否则主桌面拉起）/ serve_api / main_desktop / child_session' },
        model: { type: 'string', description: '可选：覆盖模型档案名（如 glm-53-flash-low）' },
        effort: { type: 'string', enum: ['none', 'low', 'medium', 'high'], description: '可选：覆盖思考强度' },
        guide: { type: 'string', description: '可选：开局指定攻略编号（如 G22）' },
        difficulty: { type: 'string', description: '可选：目标难度（如 最高职级 / A5-1）' },
        keepServe: { type: 'boolean', description: '可选：本批跑完后保留 8770 HTTP 服务不退出，方便后续免 UAC 连续派单（默认 false）' },
        watch: { type: 'boolean', description: '是否同时挂起后台持续检测守护（默认 true）' },
        autoStopOnCritical: { type: 'boolean', description: '持续检测发现脱离对局进付费界面/严重卡死时是否自动一键叫停（默认 true）' },
        dryRun: { type: 'boolean', description: '仅预览不实际启动' },
      },
    },
  },
  {
    name: 'cwagent_stop',
    description: '一键叫停正在运行的货币战争 Agent（同时写入跨权限 stop.flag + 调用 HTTP /api/play/stop + 关闭持续检测，约 0.5 秒内优雅停机并出报表）。',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: '可选：叫停原因' },
        closeGame: { type: 'boolean', description: '可选：是否同时尝试关闭星穹铁道进程（默认 false，仅停 Agent）' },
        shutdownServe: { type: 'boolean', description: '可选：是否同时关闭子会话里的 8770 常驻服务（默认 false，保留待命以便下次免 UAC 开局）' },
        stopWatcher: { type: 'boolean', description: '可选：是否同时关闭后台持续检测（默认 true）' },
      },
    },
  },
  {
    name: 'cwagent_watch',
    description: '管理货币战争的后台持续检测守护（action: status 查看状态与战报历史 / start 对当前对局开启持续检测 / stop 关闭持续检测）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start', 'stop'], description: 'status（默认）/ start / stop' },
        rounds: { type: 'number', description: '预计监测的总轮数（默认 1）' },
        pollSeconds: { type: 'number', description: '轮询间隔秒数（默认 15）' },
        autoStopOnCritical: { type: 'boolean', description: '命中高危异常时是否自动急停（默认 true）' },
      },
    },
  },
]

function todayStr() {
  return new Date().toISOString().slice(0, 10)
}

async function handleTool(name, args = {}) {
  const exePath = args.betterGiPath || resolveBetterGiExe()
  const root = dirname(exePath)
  const hasBetterGi = existsSync(exePath)
  const ledger = loadLedger(hasBetterGi)

  if (name === 'daily_status') {
    const cfg = hasBetterGi ? readJsonSafe(join(root, 'User', 'config.json')) : null
    const installPath = String(cfg?.genshinStartConfig?.installPath || '')
    const odDir = join(root, 'User', 'OneDragon')
    const oneDragonConfigs = existsSync(odDir) ? readdirSync(odDir).filter(f => f.endsWith('.json')) : []
    const grpDir = join(root, 'User', 'ScriptGroup')
    const scriptGroups = existsSync(grpDir) ? readdirSync(grpDir).filter(f => f.endsWith('.json')) : []
    return {
      today: todayStr(),
      betterGiInstalled: hasBetterGi,
      betterGiRoot: root,
      betterGiPath: exePath,
      gameExePath: installPath,
      gameExeExists: Boolean(installPath && existsSync(installPath)),
      oneDragonConfigs,
      scriptGroups,
      ledger,
    }
  }

  if (name === 'daily_start') {
    if (args.game === 'starrail') {
      const res = await runOkmProject({ project: 'm7a', mode: 'auto' })
      ledger.starrail = {
        ...ledger.starrail,
        lastRunDate: todayStr(),
        status: res.ok ? 'running' : 'blocked',
        summary: res.ok
          ? `已通过三月七小助手预设脚本发起星铁日常：${res.command}`
          : (res.error || '三月七小助手启动失败'),
      }
      saveLedger(ledger)
      return { ...res, ledger }
    }
    if (!hasBetterGi) {
      ledger.genshin.status = 'blocked'
      ledger.genshin.summary = `未找到 BetterGI.exe (${exePath})`
      saveLedger(ledger)
      return { ok: false, error: ledger.genshin.summary, ledger }
    }
    const mode = args.mode === 'groups' ? 'groups' : 'oneDragon'
    const runName = String(args.name || (mode === 'oneDragon' ? '日常' : '')).trim()
    if (!runName) {
      return { ok: false, error: '缺少配置名/配置组名 (name)' }
    }
    const res = await runBgiPs('bgi-run.ps1', ['-Root', root, '-Mode', mode, '-Name', runName, '-Wait', '-WaitSeconds', '20'])
    ledger.genshin = {
      ...ledger.genshin,
      lastRunDate: todayStr(),
      status: 'running',
      summary: `已通过 BetterGI(${mode}) 触发「${runName}」：${res.stdout.split(/\r?\n/).slice(-1)[0] || '已发起'}`,
    }
    saveLedger(ledger)
    return { ok: true, output: res.stdout, ledger }
  }

  if (name === 'daily_mark_report') {
    const g = args.game === 'starrail' ? 'starrail' : 'genshin'
    ledger[g] = {
      ...ledger[g],
      lastRunDate: todayStr(),
      status: args.status,
      summary: args.summary,
    }
    saveLedger(ledger)
    return { ok: true, updated: ledger[g] }
  }

  if (name === 'okm_status') {
    return await getOkmStatus()
  }

  if (name === 'okm_launch') {
    return await launchOkm({
      action: args.action === 'run_queue' ? 'run_queue' : 'open',
      dryRun: Boolean(args.dryRun),
    })
  }

  if (name === 'okm_run_project') {
    return await runOkmProject({
      project: args.project,
      mode: args.mode,
      name: args.name,
      instance: args.instance,
      restart: Boolean(args.restart),
      closeGame: Boolean(args.closeGame),
      dryRun: Boolean(args.dryRun),
    })
  }

  if (name === 'okm_stop') {
    return await stopOkmProject({
      project: args.project,
      closeGame: args.closeGame !== false,
      shutdownServe: Boolean(args.shutdownServe),
      elevate: Boolean(args.elevate),
      dryRun: Boolean(args.dryRun),
    })
  }

  if (name === 'cwagent_status') {
    return await getCwagentStatus({ runId: args.runId || '' })
  }

  if (name === 'cwagent_start') {
    return await startCwagent({
      rounds: args.rounds ?? 1,
      mode: args.mode || 'auto',
      model: args.model || '',
      effort: args.effort || '',
      guide: args.guide || '',
      difficulty: args.difficulty || '',
      keepServe: Boolean(args.keepServe),
      watch: args.watch !== false,
      autoStopOnCritical: args.autoStopOnCritical !== false,
      dryRun: Boolean(args.dryRun),
    })
  }

  if (name === 'cwagent_stop') {
    return await stopCwagent({
      reason: args.reason || 'Agent 一键叫停',
      by: 'daily-grind-mcp',
      closeGame: Boolean(args.closeGame),
      shutdownServe: Boolean(args.shutdownServe),
      stopWatcher: args.stopWatcher !== false,
    })
  }

  if (name === 'cwagent_watch') {
    return await controlCwagentWatch({
      action: args.action || 'status',
      rounds: args.rounds ?? 1,
      pollSeconds: args.pollSeconds ?? 15,
      autoStopOnCritical: args.autoStopOnCritical !== false,
    })
  }

  throw new Error(`Unknown tool: ${name}`)
}

const send = obj => process.stdout.write(`${JSON.stringify(obj)}\n`)
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let idx
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    try {
      const msg = JSON.parse(line)
      const { id, method, params } = msg
      if (method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'airi-daily-grind-mcp', version: VERSION },
          },
        })
      }
      else if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
      }
      else if (method === 'tools/call') {
        Promise.resolve(handleTool(params?.name, params?.arguments)).then(
          res => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }], isError: res?.ok === false } }),
          err => send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] } }),
        )
      }
    }
    catch {}
  }
})
