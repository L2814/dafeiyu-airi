#!/usr/bin/env node
/**
 * game-orch-games.mjs — 星露谷 / 环世界 的无人值守 up/down/status 实现
 *
 * 被 game-orch.mjs（以及经 oc-brain 的 /games/* 路由）调用。
 * 设计：
 *  - stardew: SMAPI 直启 → 等 18080 MCP 桥 → get_state 判标题画面 → load_save 自动读档 → 拉执行器
 *  - rimworld: RimWorldWin64 直启（-logFile 固定路径）→ 解析 Player.log 的 GABP 端口/token
 *              → 写 rimUIMCP work/connection.json → 起 runtime host 18741 → runtime.load 读档
 *              → 起 aicoop-http 18087 → game_state 验证 → 拉执行器
 *  - down 只停本栈进程（SMAPI/Stardew、RimWorldWin64、aicoop-http/host.ts、本游戏执行器）
 *
 * 所有路径可用环境变量覆盖：STARDEW_GAME_DIR / STARDEW_SAVE / AIRI_STARDEW_PLAN / RIMWORLD_GAME_DIR / RIMWORLD_SAVE / RIMUIMCP_ROOT
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const NODE_EXE = 'C:\\Program Files\\nodejs\\node.exe'
export const EXEC_RUN_DIR = 'C:\\tmp\\exec-run'

function envOr(name, fallback) {
  const v = process.env[name]
  return v && String(v).trim() ? String(v).trim() : fallback
}

export const STARDEW = {
  id: 'stardew',
  name: '星露谷物语 Stardew Valley 1.6.15',
  gameDir: envOr('STARDEW_GAME_DIR', 'E:\\Steam\\steamapps\\common\\Stardew Valley'),
  exeName: 'StardewModdingAPI.exe',
  processRes: [/^StardewModdingAPI\.exe$/i, /^Stardew Valley\.exe$/i],
  bridgePort: 18080,
  mcpUrl: 'http://127.0.0.1:18080/mcp',
  saveName: envOr('STARDEW_SAVE', '陆地毁灭的_374045069'),
  scriptName: 'start-game-stardew.cmd',
  stdLog: path.join(EXEC_RUN_DIR, 'game-stardew-start.log'),
  // 按季节切换的阶段目标配置（JSON，见下方 readSeasonPlan）
  seasonPlanPath: envOr('AIRI_STARDEW_PLAN', 'C:\\tmp\\airi-game-plans\\stardew-season-plan.json'),
}

export const RIMWORLD = {
  id: 'rimworld',
  name: '环世界 RimWorld 1.6.4871',
  gameDir: envOr('RIMWORLD_GAME_DIR', 'E:\\Steam\\steamapps\\common\\RimWorld'),
  exeName: 'RimWorldWin64.exe',
  processRes: [/^RimWorldWin64\.exe$/i, /^RimWorld\.exe$/i],
  playerLog: path.join(EXEC_RUN_DIR, 'game-rimworld-player.log'),
  rimUimcpRoot: envOr('RIMUIMCP_ROOT', 'C:\\tmp\\game-refs\\rimUIMCP'),
  scriptName: 'start-game-rimworld.cmd',
  stdLog: path.join(EXEC_RUN_DIR, 'game-rimworld-start.log'),
  runtimePort: 18741,
  aicoopPort: 18087,
  aicoopScript: path.join(EXEC_RUN_DIR, 'aicoop-http.mjs'),
  aicoopCmd: 'start-game-aicoop.cmd',
  aicoopStdLog: path.join(EXEC_RUN_DIR, 'game-aicoop.std.log'),
  hostCmd: 'start-game-rimhost.cmd',
  hostStdLog: path.join(EXEC_RUN_DIR, 'game-rimhost.std.log'),
  saveName: envOr('RIMWORLD_SAVE', '东洛奥巴特埃拉联邦'),
}

/* ------------------------------------------------------------- primitives */

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

function run(cmd, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? String(err.message || err) : '',
      })
    })
  })
}

function ps(script, timeoutMs = 30000) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], timeoutMs)
}

function tailFile(file, lines = 20) {
  try {
    if (!fs.existsSync(file)) return [`(日志不存在: ${file})`]
    const txt = fs.readFileSync(file, 'utf8').replace(/\r/g, '').trimEnd()
    if (!txt) return [`(日志为空: ${file})`]
    return txt.split('\n').slice(-lines).map(l => l.slice(0, 400))
  }
  catch (e) {
    return [`(读日志失败: ${String(e?.message || e)})`]
  }
}

function tcpOpen(port, timeoutMs = 900) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port })
    const done = (v) => { try { s.destroy() } catch {} ; resolve(v) }
    const timer = setTimeout(() => done(false), timeoutMs)
    s.on('connect', () => { clearTimeout(timer); done(true) })
    s.on('error', () => { clearTimeout(timer); done(false) })
  })
}

function httpGet(url, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    fetch(url, { signal: ctrl.signal }).then(async (res) => {
      clearTimeout(timer)
      const text = await res.text()
      let json = null
      try { json = JSON.parse(text) } catch {}
      resolve({ ok: res.ok, status: res.status, text, json, error: '' })
    }, (err) => {
      clearTimeout(timer)
      resolve({ ok: false, status: 0, text: '', json: null, error: String(err?.name === 'AbortError' ? 'timeout' : (err?.code || err?.message || err)) })
    })
  })
}

function httpPost(url, body, { timeoutMs = 15000, headers = {} } = {}) {
  return new Promise((resolve) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    }).then(async (res) => {
      clearTimeout(timer)
      const text = await res.text()
      resolve({ ok: res.ok, status: res.status, text, sessionId: res.headers.get('mcp-session-id') || '', error: '' })
    }, (err) => {
      clearTimeout(timer)
      resolve({ ok: false, status: 0, text: '', sessionId: '', error: String(err?.name === 'AbortError' ? 'timeout' : (err?.code || err?.message || err)) })
    })
  })
}

/** 解析 JSON-RPC 响应：纯 JSON 或 SSE（data: {...}）。 */
function parseRpcText(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  try { return JSON.parse(raw) } catch {}
  const lines = raw.split(/\r?\n/).filter(l => l.startsWith('data:'))
  for (let i = lines.length - 1; i >= 0; i--) {
    const payload = lines[i].replace(/^data:\s*/, '')
    try { return JSON.parse(payload) } catch {}
  }
  return null
}

async function listProcesses() {
  const r = await ps('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress -Depth 3', 40000)
  if (!r.stdout.trim()) return []
  let arr
  try { arr = JSON.parse(r.stdout) } catch { return [] }
  if (!Array.isArray(arr)) arr = [arr]
  return arr.map(p => ({
    pid: Number(p.ProcessId) || 0,
    ppid: Number(p.ParentProcessId) || 0,
    name: String(p.Name || ''),
    cmd: String(p.CommandLine || ''),
  })).filter(p => p.pid > 0)
}

async function killPid(pid) {
  if (!pid || pid === process.pid) return false
  try { process.kill(pid, 'SIGKILL') } catch {
    const r = await run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], 10000)
    if (r.code !== 0) return false
  }
  const t0 = Date.now()
  while (Date.now() - t0 < 4000) {
    try { process.kill(pid, 0) } catch { return true }
    await sleep(250)
  }
  return true
}

async function waitFor(fn, timeoutMs = 120000, intervalMs = 2000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    try { last = await fn() } catch (e) { last = { ok: false, detail: String(e?.message || e) } }
    if (last && last.ok) return { ok: true, value: last, waitedMs: Date.now() - t0 }
    await sleep(intervalMs)
  }
  return { ok: false, value: last, waitedMs: Date.now() - t0, lastDetail: last?.detail || '无响应' }
}

/** 追加写日志（启动器 stdout/stderr）。 */
function appendLog(logFile, text) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${text}\n`, 'utf8')
  } catch {}
}

function psArgList(args) {
  return '@(' + (args || []).map(a => `'${String(a).replace(/'/g, "''")}'`).join(',') + ')'
}

/**
 * 用 PowerShell Start-Process 拉起游戏/长驻桥。
 * 任务书铁律：长驻进程不要用 Invoke-CimMethod Win32_Process Create（本机实测 WMI Create 拉 GUI 游戏
 * 会 "拒绝访问"/静默不执行，进程根本不出现在 tasklist 里）；Start-Process 本机实测可稳定拉起游戏/桥，
 * powershell 退出后游戏本身继续运行。
 * - 游戏：Start-Process exe + ArgumentList + WorkingDirectory + -WindowStyle Hidden。
 * - 桥：先在 powershell 里 set env，再 Start-Process node，子进程继承 env。
 * 注意：args 为空时不能传 `-ArgumentList @()`（PS5.1 会报「无法绑定到 ArgumentList」），必须整段省略。
 * 返回 {ok,pid,method,logFile}；stdout/stderr 落到 logFile。
 */
async function startProcessDetached({ exe, args = [], cwd, env = {}, logFile, note = '', hidden = false }) {
  const lines = ['$ErrorActionPreference = "Continue"']
  for (const [k, v] of Object.entries(env))
    lines.push(`$env:${k} = '${String(v).replace(/'/g, "''")}'`)
  const argPart = args && args.length ? ` -ArgumentList ${psArgList(args)}` : ''
  const stylePart = hidden ? ' -WindowStyle Hidden' : ' -WindowStyle Normal'
  lines.push(`$p = Start-Process -FilePath '${String(exe).replace(/'/g, "''")}'${argPart}${cwd ? ` -WorkingDirectory '${String(cwd).replace(/'/g, "''")}'` : ''}${stylePart} -PassThru`)
  lines.push('Write-Output ("STARTED_PID " + $p.Id)')
  const r = await ps(lines.join('; '), 30000)
  const out = String(r.stdout || '').trim()
  const err = String(r.stderr || '').trim()
  appendLog(logFile, `${note || exe} :: ${out || '(no stdout)'}${err ? ` | stderr: ${err}` : ''}`)
  const m = /STARTED_PID\s+(\d+)/.exec(out)
  if (!m) {
    return {
      ok: false,
      logFile,
      error: `Start-Process 失败: ${(err || out || r.error || '无输出').trim().slice(0, 400)}`,
    }
  }
  return { ok: true, pid: Number(m[1]), method: 'start-process', logFile }
}

/* --------------------------------------------------------------- MCP client */

async function mcpRpc(url, method, params, timeoutMs = 15000) {
  const r = await httpPost(url, { jsonrpc: '2.0', id: 1, method, params }, { timeoutMs })
  if (!r.ok && !r.text) return { error: r.error || `HTTP ${r.status}` }
  const body = parseRpcText(r.text)
  if (!body) return { error: `响应无法解析 (HTTP ${r.status})` }
  return body
}

async function mcpProbe(url, timeoutMs = 12000) {
  const init = await mcpRpc(url, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'game-orch', version: '1.1.0' },
  }, timeoutMs)
  if (!init?.result) return { ok: false, detail: `MCP initialize 失败 (${init?.error || '无 result'})` }
  const list = await mcpRpc(url, 'tools/list', {}, timeoutMs)
  const tools = (list?.result?.tools || []).map(t => t.name)
  if (!tools.length) return { ok: false, detail: `MCP tools/list 为空 (${list?.error || '无 result'})` }
  return {
    ok: true,
    tools,
    detail: `MCP ${init.result.serverInfo?.name || '?'} v${init.result.serverInfo?.version || '?'} · ${tools.length} tools`,
  }
}

async function mcpCall(url, name, args, timeoutMs = 20000) {
  const r = await mcpRpc(url, 'tools/call', { name, arguments: args }, timeoutMs)
  if (r?.error && !r?.result) return { ok: false, isError: true, text: '', error: String(r.error).slice(0, 400) }
  const result = r?.result || {}
  const text = (result.content || []).map(c => (typeof c === 'string' ? c : c?.text ?? '')).join('\n')
  return { ok: Object.keys(result).length > 0 && !result.isError, isError: Boolean(result.isError), text, error: result.isError ? text.slice(0, 400) : '' }
}

/* ------------------------------------------------------------- executors */

function makeExecutorFns(deps) {
  const getExecutor = deps.getExecutor
  const startExecutor = deps.startExecutor
  const stopExecutor = deps.stopExecutor

  async function read(id) {
    const ex = getExecutor ? getExecutor(id) : null
    return {
      running: Boolean(ex?.running),
      pid: ex?.pid || 0,
      recentLogs: Array.isArray(ex?.recentLogs) ? ex.recentLogs.slice(-8) : [],
      detail: ex?.running ? `执行器进程存活 (PID=${ex.pid || '?'})` : '执行器未运行',
    }
  }

  async function ensure(id, out, steps, goal) {
    let ex = await read(id)
    if (ex.running) {
      steps.executor = { ok: true, label: `执行器 ${id}-play (brain fleet)`, detail: ex.detail, pid: ex.pid, recentLogs: ex.recentLogs, goalSent: false, goalChars: String(goal || '').length }
      out.push(`[ok] 执行器: 已在运行 (${ex.detail})${goal ? '；本次季节目标未重新下发（执行器已在跑，/games/down 后再 up 才会带上新目标）' : ''}`)
      return { ok: true, ex }
    }
    if (!startExecutor) {
      steps.executor = { ok: false, label: '执行器 (brain fleet)', detail: '未注入 startExecutor（独立模式下无法拉起执行器；请走 brain 的 /games/<游戏>/up 或 MCP game_up）', recentLogs: ex.recentLogs }
      out.push('[fail] 执行器: 未注入 startExecutor（独立模式）')
      return { ok: false, ex }
    }
    const r = startExecutor(id, goal || undefined)
    out.push(`[..] 执行器: ${r?.message || JSON.stringify(r)}${goal ? '（季节阶段目标已作为主线一并下发）' : ''}`)
    if (!r?.ok) {
      steps.executor = { ok: false, label: '执行器 (brain fleet)', error: r?.message || 'startExecutor 返回失败', recentLogs: ex.recentLogs }
      out.push(`[fail] 执行器: ${r?.message || '启动失败'}`)
      return { ok: false, ex }
    }
    const w = await waitFor(async () => {
      const cur = await read(id)
      return { ok: cur.running, detail: cur.detail, recentLogs: cur.recentLogs }
    }, 30000, 1000)
    if (!w.ok) {
      steps.executor = { ok: false, label: '执行器 (brain fleet)', last: w.lastDetail, recentLogs: (w.value?.recentLogs || []).slice(-8) }
      out.push(`[fail] 执行器: 30s 内进程未存活 (最后: ${w.lastDetail})`)
      for (const l of steps.executor.recentLogs) out.push(`      | ${l}`)
      return { ok: false, ex }
    }
    steps.executor = { ok: true, label: '执行器 (brain fleet)', detail: w.value?.detail || '进程存活', recentLogs: (w.value?.recentLogs || []).slice(-8), goalSent: Boolean(goal), goalChars: String(goal || '').length }
    out.push(`[ok] 执行器: 已就绪 (${w.value?.detail || '进程存活'})`)
    return { ok: true, ex: { running: true } }
  }

  async function stop(id, out) {
    const r = stopExecutor ? stopExecutor(id) : { ok: true, message: '未注入 stopExecutor（跳过）' }
    out.push(`[${r?.ok === false ? 'fail' : 'ok'}] 执行器: ${r?.message || '已请求停止'}`)
    return r
  }

  return { read, ensure, stop }
}

/* ============================================================== STARDEW */

function classifyStardewState(text) {
  const s = String(text || '')
  if (!s) return { ok: false, inGame: false, detail: 'get_state 无返回' }
  if (s.includes('还没有进入存档') || s.includes('标题画面'))
    return { ok: true, inGame: false, detail: '游戏停在标题画面（尚未读档）' }
  if (s.includes('正在加载'))
    return { ok: true, inGame: false, detail: '存档正在加载' }
  const m = /第\s*([0-9一二三四五六七八九十]+)\s*年\s*([^\s，,。]+)/.exec(s)
  if (m) return { ok: true, inGame: true, detail: `已进入存档：第${m[1]}年${m[2]}`, preview: s.slice(0, 160) }
  return { ok: true, inGame: s.length > 200, detail: s.length > 200 ? `已进入存档（get_state ${s.length} 字）` : `状态未识别（get_state ${s.length} 字）`, preview: s.slice(0, 160) }
}

async function stardewGetState() {
  const r = await mcpCall(STARDEW.mcpUrl, 'get_state', {}, 15000)
  if (!r.ok) return { ok: false, inGame: false, detail: `get_state 失败: ${r.error || 'MCP 调用失败'}` }
  return classifyStardewState(r.text)
}

/* ------------------------------------------------ 星露谷季节阶段目标（可配置） */
/*
 * 目标按游戏内季节切换，权威配置在 C:\tmp\airi-game-plans\stardew-season-plan.json
 * （env AIRI_STARDEW_PLAN 覆盖路径）。结构：
 *   { seasons: { spring|summer|fall|winter: { nameZh, goals: [ { id, title, check, rollover } ] } } }
 *  - check：可验证的判定条件（给人/模型核对，不由代码求值）
 *  - rollover：换季时未完成是否放弃，默认 true；false = 跨季继续追
 *  - 可选 progressFile（相对本文件目录或绝对路径）：{ "<goalId>": true } 标记已完成
 * 读取/解析失败只记日志并退回内置兜底表，绝不抛异常打断游戏栈启动（验收要求）。
 */

const SEASON_KEYS = ['spring', 'summer', 'fall', 'winter']
const SEASON_ZH = { spring: '春', summer: '夏', fall: '秋', winter: '冬' }
const SEASON_DAYS = 28

// 内置兜底表：配置文件缺失/损坏时保证游戏栈仍能启动（权威内容以 JSON 为准）
const FALLBACK_SEASON_PLAN = {
  version: 1,
  seasons: {
    spring: { nameZh: '春', goals: [
      { id: 'spring-clear-farm', title: '把农场清出至少 40 格能种的地', check: 'clear_farm 累计清理 ≥40 格', rollover: true },
      { id: 'spring-plant-parsnip-cauliflower', title: '种下防风草和花椰菜各 15 株并浇水', check: '农田里 防风草 ≥15 株、花椰菜 ≥15 株', rollover: true },
      { id: 'spring-forage-leek', title: '采集野韭至少 8 个', check: '背包+箱子 野韭 ≥8 个', rollover: true },
      { id: 'spring-buy-strawberry', title: '复活节买草莓种子并种下至少 20 株', check: '春13 后 草莓 ≥20 株/种子', rollover: true },
    ] },
    summer: { nameZh: '夏', goals: [
      { id: 'summer-plant-blueberry-melon', title: '种蓝莓 20 株、甜瓜 10 株', check: '农田里 蓝莓 ≥20 株、甜瓜 ≥10 株', rollover: true },
      { id: 'summer-mine-40', title: '矿洞下到第 40 层', check: 'explore_mine 最深层数 ≥40', rollover: false },
      { id: 'summer-upgrade-tool', title: '把至少一把工具升级到铁级或以上', check: '工具等级比季初高 ≥1 级', rollover: false },
      { id: 'summer-fish', title: '钓鱼 15 条、至少 3 种', check: '鱼 ≥15 条且种类 ≥3', rollover: true },
    ] },
    fall: { nameZh: '秋', goals: [
      { id: 'fall-plant-pumpkin-cranberry', title: '种南瓜 10 株、蔓越莓 10 株', check: '农田里 南瓜 ≥10 株、蔓越莓 ≥10 株', rollover: true },
      { id: 'fall-greenhouse', title: '解锁温室（社区中心茶水间收齐）', check: 'get_board 茶水间完成，或出现温室建筑', rollover: false },
      { id: 'fall-brew-ale', title: '囤麦酒至少 10 瓶', check: '背包+箱子 麦酒 ≥10 瓶', rollover: true },
      { id: 'fall-collect-honey', title: '收蜂蜜至少 10 个', check: '背包+箱子 蜂蜜 ≥10 个', rollover: true },
    ] },
    winter: { nameZh: '冬', goals: [
      { id: 'winter-fish', title: '冬天钓鱼 25 条、至少 5 种', check: '鱼 ≥25 条且种类 ≥5', rollover: true },
      { id: 'winter-mine', title: '矿洞下到第 80 层，或再挖 100 个矿石', check: '矿洞 ≥80 层，或矿石多 ≥100 个', rollover: false },
      { id: 'winter-social-gift', title: '给 5 个村民送礼（生日优先）', check: '本周给 ≥5 位村民送过礼', rollover: true },
      { id: 'winter-prep-spring', title: '备好来年春种：种子、洒水器、肥料', check: '种子合计 ≥30、洒水器 ≥10、肥料 ≥20', rollover: true },
    ] },
  },
}

function normalizeSeasonPlan(raw) {
  const src = raw && typeof raw === 'object' ? raw.seasons : null
  if (!src || typeof src !== 'object') return null
  const seasons = {}
  let total = 0
  for (const key of SEASON_KEYS) {
    const s = src[key]
    const goals = Array.isArray(s?.goals) ? s.goals : (Array.isArray(s) ? s : [])
    const list = []
    for (const g of goals) {
      const id = String(g?.id || '').trim()
      const title = String(g?.title || '').trim()
      if (!id || !title) continue
      list.push({
        id,
        title,
        check: String(g?.check || '').trim(),
        // 没写 rollover 默认 true（换季未完成即放弃）
        rollover: g?.rollover === undefined ? true : g.rollover !== false,
      })
    }
    if (list.length) {
      seasons[key] = { nameZh: String(s?.nameZh || SEASON_ZH[key]), goals: list }
      total += list.length
    }
  }
  return total ? seasons : null
}

function resolveProgressFile(planPath, value) {
  const rel = String(value || '').trim() || 'stardew-season-progress.json'
  return path.isAbsolute(rel) ? rel : path.join(path.dirname(planPath), rel)
}

function readSeasonProgress(plan) {
  const done = new Set()
  try {
    const raw = JSON.parse(fs.readFileSync(plan.progressFile, 'utf8'))
    const table = raw && typeof raw === 'object' && raw.goals && typeof raw.goals === 'object' ? raw.goals : raw
    for (const [id, v] of Object.entries(table || {})) {
      if (v === true || v === 1 || v === 'done' || v?.done === true) done.add(id)
    }
  } catch { /* 没有 progress 文件 / 格式不对 → 没有目标算完成 */ }
  return done
}

/**
 * 读取季节目标配置；缺文件/坏 JSON 时退回内置兜底表并记一条 warn，永不抛异常。
 * @param {(line:string)=>void} [log]
 * @returns {{ok:true, path:string, source:'file'|'builtin', seasons:object, progressFile:string, detail?:string}}
 */
export function readSeasonPlan(log = () => {}) {
  const planPath = STARDEW.seasonPlanPath
  const warn = (detail) => { try { log(`[warn] 季节目标配置不可用（${detail}），已退回内置兜底表：${planPath}`) } catch {} }
  try {
    const raw = JSON.parse(fs.readFileSync(planPath, 'utf8'))
    const seasons = normalizeSeasonPlan(raw)
    if (!seasons) {
      warn('结构不合法，缺少 seasons.<spring|summer|fall|winter>.goals')
      return { ok: true, path: planPath, source: 'builtin', detail: '结构不合法', seasons: normalizeSeasonPlan(FALLBACK_SEASON_PLAN), progressFile: resolveProgressFile(planPath, raw?.progressFile) }
    }
    return { ok: true, path: planPath, source: 'file', seasons, progressFile: resolveProgressFile(planPath, raw.progressFile) }
  } catch (e) {
    const detail = e?.code === 'ENOENT' ? '文件不存在' : String(e?.message || e).slice(0, 200)
    warn(detail)
    return { ok: true, path: planPath, source: 'builtin', detail, seasons: normalizeSeasonPlan(FALLBACK_SEASON_PLAN), progressFile: resolveProgressFile(planPath, '') }
  }
}

/**
 * 从游戏内 get_state 解析当前季节与天数。实测形态：「时间：第4年秋24日 17:30（Wed）」。
 * 解析不出来（标题画面/加载中/MCP 异常）返回 null 并记一条日志，不抛异常、不阻断游戏栈启动。
 * @param {(line:string)=>void} [log]
 * @returns {Promise<null|{ok:true, year:number, season:string, seasonZh:string, day:number, daysLeft:number, daysLeftFrom:string, detail:string}>}
 */
export async function currentSeason(log = () => {}) {
  const say = (line) => { try { log(line) } catch {} }
  try {
    const r = await mcpCall(STARDEW.mcpUrl, 'get_state', {}, 15000)
    if (!r.ok) {
      say(`[warn] 季节目标: get_state 失败（${r.error || 'MCP 无响应'}），本次不启用季节目标`)
      return null
    }
    const stateText = String(r.text || '')
    // 优先匹配实时状态栏的「时间：第N年X季N日」，避免先命中长期笔记抬头里的旧日期
    const m = /时间[：:]\s*第\s*(\d+)\s*年\s*(春|夏|秋|冬)\s*(\d+)\s*日/.exec(stateText)
      || /第\s*(\d+)\s*年\s*(春|夏|秋|冬)\s*(\d+)\s*日/.exec(stateText)
    if (!m) {
      say('[warn] 季节目标: get_state 里没有「第N年X季N日」（可能仍在标题画面/加载中），本次不启用季节目标')
      return null
    }
    const year = Number(m[1])
    const seasonZh = m[2]
    const season = SEASON_KEYS.find(k => SEASON_ZH[k] === seasonZh) || null
    const day = Number(m[3])
    // 每季 28 天：day=24 → 本季还剩 4 天（与 get_board 的「本季还剩 N 天」一致）
    const daysLeft = Math.max(0, SEASON_DAYS - day)
    return { ok: true, year, season, seasonZh, day, daysLeft, daysLeftFrom: 'season-days', detail: `第${year}年${seasonZh}${day}日` }
  } catch (e) {
    say(`[warn] 季节目标: 解析当前季节异常（${String(e?.message || e).slice(0, 200)}），本次不启用季节目标`)
    return null
  }
}

/**
 * 当季目标清单 = 上季 rollover=false 仍未完成的（带入，done=false、carried=true）
 *                 + 当季全部目标（含 rollover=true，带 done 标记）。
 * @param {object|null} [seasonInfo] currentSeason() 的返回；省略则现取
 * @param {(line:string)=>void} [log]
 * @returns {Promise<Array<{id:string,title:string,check:string,rollover:boolean,done:boolean,carried:boolean,carriedFrom?:string,carriedFromZh?:string}>>}
 */
export async function activeGoals(seasonInfo = null, log = () => {}) {
  const season = seasonInfo && seasonInfo.season ? seasonInfo : await currentSeason(log)
  if (!season) return []
  const plan = readSeasonPlan(log)
  const done = readSeasonProgress(plan)
  const goals = []
  for (const key of SEASON_KEYS) {
    // rollover=false 的目标跨季一直追：其它季节里仍未完成（progress 未标完成）的都带入，当季的全量列出
    if (key === season.season) continue
    const s = plan.seasons[key]
    if (!s) continue
    for (const g of s.goals) {
      if (g.rollover || done.has(g.id)) continue
      goals.push({ ...g, done: false, carried: true, carriedFrom: key, carriedFromZh: s.nameZh || SEASON_ZH[key] })
    }
  }
  const current = plan.seasons[season.season] || { nameZh: season.seasonZh, goals: [] }
  for (const g of current.goals) goals.push({ ...g, done: done.has(g.id), carried: false })
  return goals
}

/**
 * 把「当前季节 + 当季目标清单」拼成执行器主线文本（注入每轮 prompt）。
 * @param {object|null} seasonInfo currentSeason() 的返回
 * @param {Array} goals activeGoals() 的返回
 * @returns {string} 空字符串表示不注入
 */
export function seasonGoalText(seasonInfo, goals) {
  if (!seasonInfo || !seasonInfo.season || !Array.isArray(goals) || !goals.length) return ''
  const current = goals.filter(g => !g.carried)
  const carried = goals.filter(g => g.carried)
  const lines = [
    `【季节阶段目标｜第${seasonInfo.year}年${seasonInfo.seasonZh}${seasonInfo.day}日，本季还剩 ${seasonInfo.daysLeft} 天】`,
    '按下面清单推进（○=未完成，✓=已完成）；当季目标尽量在换季前收尾，标「跨季」的未完成会带入下一季继续追。',
  ]
  for (const g of current) lines.push(`${g.done ? '✓' : '○'} [${g.id}] ${g.title}｜判定：${g.check}${g.rollover ? '｜换季未完成则放弃' : '｜跨季继续'}`)
  if (carried.length) {
    lines.push('—— 上季带入（rollover=false，仍未完成）：')
    for (const g of carried) lines.push(`○ [${g.id}] ${g.title}（${g.carriedFromZh}季带入）｜判定：${g.check}`)
  }
  return lines.join('\n')
}

export function createStardewStack(deps = {}) {
  const ex = makeExecutorFns(deps)
  const outLog = typeof deps.log === 'function' ? deps.log : () => {}
  let busy = false

  function logLine(out, line) {
    out.push(line)
    try { outLog(line) } catch {}
  }

  async function probe() {
    return mcpProbe(STARDEW.mcpUrl, 12000)
  }

  async function status() {
    const procs = await listProcesses().catch(() => [])
    const game = procs.find(p => STARDEW.processRes.some(re => re.test(p.name))) || null
    const [bridge, executor] = await Promise.all([
      probe().catch(e => ({ ok: false, detail: String(e?.message || e) })),
      ex.read('stardew'),
    ])
    let save = { ok: false, inGame: false, detail: '18080 离线，未探测存档' }
    if (bridge.ok) save = await stardewGetState().catch(e => ({ ok: false, inGame: false, detail: String(e?.message || e) }))
    const steps = {
      game: { ok: Boolean(game), label: '游戏本体 SMAPI/Stardew 进程', detail: game ? `PID=${game.pid} (${game.name})` : '未运行（game_up 会用 SMAPI 直启）', pid: game?.pid || 0 },
      bridge: { ok: Boolean(bridge.ok), label: 'MCP 桥 18080（游戏内 BlindWhaleFarmer mod）', detail: bridge.detail },
      save: { ok: Boolean(save.inGame), label: `存档（${STARDEW.saveName}）`, detail: save.detail, inGame: Boolean(save.inGame) },
      executor: { ok: Boolean(executor.running), label: '执行器 stardew-play (brain fleet)', detail: executor.detail, pid: executor.pid, recentLogs: executor.recentLogs },
    }
    return {
      id: 'stardew',
      name: STARDEW.name,
      implemented: 'up-down-status',
      running: Boolean(game && bridge.ok && executor.running),
      gameProcess: game ? { pid: game.pid, name: game.name } : null,
      steps,
      bridgePort: STARDEW.bridgePort,
      saveName: STARDEW.saveName,
      note: 'running=游戏进程 && 18080 MCP 桥 && 执行器；存档是否已载入单列在 steps.save（标题画面也能启动执行器，但执行器没有可玩内容）。',
    }
  }

  async function up(rawOpts = {}) {
    if (busy) return { ok: false, game: 'stardew', busy: true, log: ['[wait] 已有 stardew game_up 正在执行'] }
    busy = true
    const t0 = Date.now()
    const out = []
    const steps = {}
    const finish = async (ok, extra = {}) => {
      busy = false
      return { ok, game: 'stardew', implemented: true, elapsedMs: Date.now() - t0, steps, log: out, status: await status(), ...extra }
    }
    try {
      /* 1/4 游戏进程 */
      let procs = await listProcesses()
      let game = procs.find(p => STARDEW.processRes.some(re => re.test(p.name)))
      if (game) {
        steps.game = { ok: true, detail: `已在运行 PID=${game.pid} (${game.name})`, pid: game.pid }
        logLine(out, `[ok] 1/4 游戏进程: 已在运行 PID=${game.pid} (${game.name})`)
      }
      else {
        logLine(out, `[..] 1/4 游戏进程: 未运行 → 启动 ${path.join(STARDEW.gameDir, STARDEW.exeName)}（日志 ${STARDEW.stdLog}）`)
        const sp = await startProcessDetached({
          exe: path.join(STARDEW.gameDir, STARDEW.exeName),
          cwd: STARDEW.gameDir,
          logFile: STARDEW.stdLog,
          note: 'StardewModdingAPI.exe',
        })
        if (!sp.ok) {
          steps.game = { ok: false, error: sp.error, logTail: tailFile(STARDEW.stdLog) }
          logLine(out, `[fail] 1/4 游戏进程: ${sp.error}`)
          for (const l of steps.game.logTail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'game', error: sp.error })
        }
        const w = await waitFor(async () => {
          const list = await listProcesses()
          const g = list.find(p => STARDEW.processRes.some(re => re.test(p.name)))
          return { ok: Boolean(g), detail: g ? `PID=${g.pid} (${g.name})` : '进程尚未出现', pid: g?.pid || 0 }
        }, 120000, 1500)
        if (!w.ok) {
          const tail = tailFile(STARDEW.stdLog)
          steps.game = { ok: false, last: w.lastDetail, spawn: sp, logTail: tail }
          logLine(out, `[fail] 1/4 游戏进程: 120s 内未出现 (最后: ${w.lastDetail})`)
          for (const l of tail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'game', error: `SMAPI 120s 内未启动: ${w.lastDetail}` })
        }
        game = { pid: w.value.pid, name: 'SMAPI' }
        steps.game = { ok: true, detail: w.value.detail, pid: w.value.pid, spawn: sp }
        logLine(out, `[ok] 1/4 游戏进程: 已启动 (${w.value.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`)
      }

      /* 2/4 MCP 桥 */
      logLine(out, '[..] 2/4 MCP 桥: 等 18080 的 initialize + tools/list ...')
      const b = await waitFor(probe, 180000, 2000)
      if (!b.ok) {
        const st = await stardewGetState().catch(() => null)
        steps.bridge = { ok: false, last: b.lastDetail, tcp: await tcpOpen(STARDEW.bridgePort), observed: st }
        logLine(out, `[fail] 2/4 MCP 桥: 180s 内未就绪 (最后: ${b.lastDetail})`)
        return await finish(false, { failedStep: 'bridge', error: `18080 MCP 桥 180s 内未就绪: ${b.lastDetail}` })
      }
      steps.bridge = { ok: true, detail: b.value.detail, tools: b.value.tools }
      logLine(out, `[ok] 2/4 MCP 桥: 就绪 (${b.value.detail})，耗时 ${(b.waitedMs / 1000).toFixed(1)}s`)

      /* 3/4 存档 */
      const saveName = rawOpts.saveName || STARDEW.saveName
      logLine(out, `[..] 3/4 存档: get_state 检查是否已进入存档（目标存档 ${saveName}）...`)
      let st = await stardewGetState()
      if (st.inGame) {
        steps.save = { ok: true, detail: st.detail, loadedBy: 'already-loaded' }
        logLine(out, `[ok] 3/4 存档: ${st.detail}（无需读档）`)
      }
      else {
        const r = await mcpCall(STARDEW.mcpUrl, 'load_save', { save: saveName }, 30000)
        if (!r.ok) {
          steps.save = { ok: false, detail: `load_save 调用失败: ${r.error || '无响应'}`, observed: st }
          logLine(out, `[fail] 3/4 存档: load_save 失败 (${r.error || '无响应'})`)
          return await finish(false, { failedStep: 'save', error: `load_save 失败: ${r.error || '无响应'}` })
        }
        logLine(out, `[..] 3/4 存档: load_save 已下发 -> ${r.text.slice(0, 200)}`)
        const w = await waitFor(async () => {
          const cur = await stardewGetState()
          return { ok: cur.inGame, detail: cur.detail }
        }, 150000, 3000)
        if (!w.ok) {
          steps.save = { ok: false, last: w.lastDetail, loadSaveResp: r.text.slice(0, 300) }
          logLine(out, `[fail] 3/4 存档: 150s 内未进入游戏 (最后: ${w.lastDetail})`)
          return await finish(false, { failedStep: 'save', error: `读档后 150s 内未进入游戏: ${w.lastDetail}` })
        }
        steps.save = { ok: true, detail: w.value.detail, loadedBy: 'load_save', waitedMs: w.waitedMs }
        logLine(out, `[ok] 3/4 存档: 已进入游戏 (${w.value.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`)
      }

      /* 3.5/4 季节阶段目标（可配置：C:\tmp\airi-game-plans\stardew-season-plan.json） */
      logLine(out, '[..] 3.5/4 季节目标: 从 get_state 解析当前季节 + 读取当季目标清单 ...')
      let seasonGoal = ''
      try {
        const season = await currentSeason(line => logLine(out, line))
        if (season) {
          const goals = await activeGoals(season, line => logLine(out, line))
          const plan = readSeasonPlan(line => logLine(out, line))
          seasonGoal = seasonGoalText(season, goals)
          const currentCount = goals.filter(g => !g.carried).length
          steps.seasonPlan = {
            ok: true,
            detail: `${season.detail}（本季还剩 ${season.daysLeft} 天，来源 ${season.daysLeftFrom}）`,
            season: season.season,
            seasonZh: season.seasonZh,
            year: season.year,
            day: season.day,
            daysLeft: season.daysLeft,
            planPath: plan.path,
            planSource: plan.source,
            goals: goals.map(g => ({ id: g.id, title: g.title, check: g.check, rollover: g.rollover, carried: g.carried, done: g.done })),
          }
          logLine(out, `[ok] 3.5/4 季节目标: 当前${season.detail}（本季还剩 ${season.daysLeft} 天）｜当季 ${currentCount} 条 + 上季带入 ${goals.length - currentCount} 条｜配置来源 ${plan.source === 'file' ? plan.path : '内置兜底表'}`)
          for (const g of goals) logLine(out, `      ${g.carried ? '↩' : (g.done ? '✓' : '·')} [${g.id}] ${g.title} —— ${g.check}`)
        }
        else {
          steps.seasonPlan = { ok: false, detail: 'game_state 解析不出季节/日期（可能仍在标题画面或加载中）' }
          logLine(out, '[warn] 3.5/4 季节目标: 解析不出季节/日期，本次不注入季节目标（不阻断启动）')
        }
      }
      catch (e) {
        steps.seasonPlan = { ok: false, detail: String(e?.message || e).slice(0, 200) }
        logLine(out, `[warn] 3.5/4 季节目标: 读取异常（${String(e?.message || e).slice(0, 200)}），不阻断启动`)
      }

      /* 4/4 执行器 */
      logLine(out, '[..] 4/4 执行器: 检查 brain fleet 中的 stardew-play ...')
      const e = await ex.ensure('stardew', out, steps, seasonGoal)
      if (!e.ok)
        return await finish(false, { failedStep: 'executor', error: steps.executor?.error || steps.executor?.detail || '执行器未就绪' })

      logLine(out, '[ok] 星露谷游戏栈就绪：SMAPI 游戏进程 + 18080 MCP 桥 + 已载入存档 + 执行器。')
      return await finish(true)
    }
    catch (e) {
      logLine(out, `[fail] game_up 异常: ${String(e?.stack || e?.message || e)}`)
      return await finish(false, { error: String(e?.message || e) })
    }
  }

  async function down() {
    if (busy) return { ok: false, game: 'stardew', busy: true, log: ['[wait] 已有 stardew game_up/game_down 正在执行'] }
    busy = true
    const t0 = Date.now()
    const out = []
    const steps = {}
    const finish = async (ok, extra = {}) => { busy = false; return { ok, game: 'stardew', implemented: true, elapsedMs: Date.now() - t0, steps, log: out, status: await status(), ...extra } }
    try {
      await ex.stop('stardew', out)
      const procs = await listProcesses()
      const games = procs.filter(p => STARDEW.processRes.some(re => re.test(p.name)))
      if (!games.length) logLine(out, '[ok] 游戏进程: 未发现 SMAPI/Stardew 进程（本来就没跑）')
      for (const g of games) {
        const ok = await killPid(g.pid)
        logLine(out, `[${ok ? 'ok' : 'fail'}] 游戏进程: 停 ${g.name} PID=${g.pid}`)
      }
      steps.game = { killed: games.map(g => ({ pid: g.pid, name: g.name })) }
      const w = await waitFor(async () => {
        const list = await listProcesses()
        const left = list.filter(p => STARDEW.processRes.some(re => re.test(p.name)))
        const open = await tcpOpen(STARDEW.bridgePort, 600)
        return { ok: !left.length && !open, detail: left.length || open ? `残留进程=${left.length} 18080=${open ? 'OPEN' : 'closed'}` : '进程与端口已释放' }
      }, 30000, 1000)
      if (!w.ok) {
        logLine(out, `[fail] 清理: 30s 内未完全释放 —— ${w.lastDetail}`)
        return await finish(false, { failedStep: 'cleanup', error: w.lastDetail })
      }
      logLine(out, '[ok] 星露谷游戏栈已停止（执行器 + SMAPI/游戏进程），未触碰其它游戏/AIRI 进程。')
      return await finish(true)
    }
    catch (e) {
      logLine(out, `[fail] game_down 异常: ${String(e?.stack || e?.message || e)}`)
      return await finish(false, { error: String(e?.message || e) })
    }
  }

  return { id: 'stardew', name: STARDEW.name, status, up, down }
}

/* ============================================================= RIMWORLD */

function parseGABPFromLog(logPath) {
  try {
    if (!fs.existsSync(logPath)) return { ok: false, detail: `Player.log 不存在: ${logPath}` }
    const txt = fs.readFileSync(logPath, 'utf8')
    const port = /GABP server running standalone on port (\d+)/.exec(txt)
    const token = /Bridge token:\s*([0-9a-fA-F]{16,})/.exec(txt)
    if (!port || !token) return { ok: false, detail: `Player.log 里没有 GABP 端口/token（日志 ${txt.length} 字，可能还没启动完）` }
    const lastLine = txt.trimEnd().split('\n').slice(-1)[0] || ''
    return { ok: true, port: Number(port[1]), token: token[1], detail: `GABP 127.0.0.1:${port[1]} token=${token[1].slice(0, 8)}…`, logTail: lastLine.slice(0, 200) }
  }
  catch (e) {
    return { ok: false, detail: `读 Player.log 失败: ${String(e?.message || e)}` }
  }
}

function rimworldPaths() {
  return {
    conn: path.join(RIMWORLD.rimUimcpRoot, 'work', 'connection.json'),
    runtime: path.join(RIMWORLD.rimUimcpRoot, 'work', 'runtime.json'),
  }
}

function writeConnectionJson({ port, token, gamePid }) {
  const { conn } = rimworldPaths()
  fs.mkdirSync(path.dirname(conn), { recursive: true })
  fs.writeFileSync(conn, JSON.stringify({ host: '127.0.0.1', port, token, gamePid }, null, 2), 'utf8')
  return conn
}

function readRuntimeJson() {
  const { runtime } = rimworldPaths()
  try { return JSON.parse(fs.readFileSync(runtime, 'utf8')) } catch { return null }
}

async function runtimeHealth() {
  const h = await httpGet(`http://127.0.0.1:${RIMWORLD.runtimePort}/health`, 2500)
  return { ok: Boolean(h.ok && h.json), json: h.json || null, detail: h.ok ? JSON.stringify(h.json) : `18741 无响应 (${h.error || `HTTP ${h.status}`})`, error: h.error }
}

async function runtimeCall(method, args = {}, timeoutMs = 60000) {
  const rt = readRuntimeJson()
  if (!rt?.token || !rt?.url) return { ok: false, error: `runtime.json 缺失/不完整：${rimworldPaths().runtime}` }
  const r = await httpPost(`${rt.url}/call`, { method, args, requestId: `orch-${Date.now()}`, timeoutMs }, { timeoutMs: timeoutMs + 5000, headers: { authorization: `Bearer ${rt.token}` } })
  if (!r.ok && !r.text) return { ok: false, error: `18741 调用失败: ${r.error || `HTTP ${r.status}`}` }
  let json = null
  try { json = JSON.parse(r.text) } catch { return { ok: false, error: `18741 响应非 JSON (HTTP ${r.status})`, raw: r.text.slice(0, 300) } }
  if (json.success === false || json.error) return { ok: false, error: json.error?.message || JSON.stringify(json.error || json).slice(0, 300), json }
  return { ok: true, json, data: json.data }
}

async function aicoopHealth() {
  const h = await httpGet(`http://127.0.0.1:${RIMWORLD.aicoopPort}/health`, 2500)
  if (!h.ok || !h.json) return { ok: false, detail: `18087 无响应 (${h.error || `HTTP ${h.status}`})`, json: null }
  const j = h.json
  return { ok: Boolean(j.ok && j.child), detail: `18087 在线 service=${j.service || '?'} child=${j.child ? `PID=${j.childPid}` : '未存活'} initialized=${j.initialized}`, json: j }
}

async function aicoopGameState() {
  const r = await mcpCall(`http://127.0.0.1:${RIMWORLD.aicoopPort}/mcp`, 'game_state', {}, 20000)
  if (!r.ok) {
    const raw = String(r.text || r.error || '')
    if (raw.includes('game_unavailable')) return { ok: false, code: 'game_unavailable', detail: raw.includes('AICoopCompanion-v1') ? '命名管道 \\\\.\\pipe\\AICoopCompanion-v1 不存在（游戏未载入存档或 AICoop 队友 mod 未启用）' : raw.slice(0, 300), raw }
    return { ok: false, code: 'error', detail: raw.slice(0, 300) || 'game_state 调用失败' }
  }
  let parsed = null
  try { parsed = JSON.parse(r.text) } catch {}
  const valid = parsed ? parsed.ok === true : r.text.includes('"ok":true')
  return valid
    ? { ok: true, detail: `game_state 可用（session=${String(parsed?.result?.session || '').slice(0, 8)} tick=${parsed?.result?.tick ?? '?'}）`, parsed }
    : { ok: false, code: 'invalid', detail: String(r.text).slice(0, 300) }
}

export function createRimworldStack(deps = {}) {
  const ex = makeExecutorFns(deps)
  const outLog = typeof deps.log === 'function' ? deps.log : () => {}
  let busy = false

  function logLine(out, line) {
    out.push(line)
    try { outLog(line) } catch {}
  }

  async function probeRuntimeAndState() {
    const rt = await runtimeHealth()
    return { runtime: rt }
  }

  async function status() {
    const procs = await listProcesses().catch(() => [])
    const game = procs.find(p => RIMWORLD.processRes.some(re => re.test(p.name))) || null
    const [runtime, aicoop, executor] = await Promise.all([
      runtimeHealth().catch(e => ({ ok: false, detail: String(e?.message || e) })),
      aicoopHealth().catch(e => ({ ok: false, detail: String(e?.message || e) })),
      ex.read('rimworld'),
    ])
    let state = { ok: false, detail: '18087 离线，未探测 game_state' }
    if (aicoop.ok) state = await aicoopGameState().catch(e => ({ ok: false, detail: String(e?.message || e) }))
    let conn = null
    try { conn = JSON.parse(fs.readFileSync(rimworldPaths().conn, 'utf8')) } catch {}
    const steps = {
      game: { ok: Boolean(game), label: '游戏本体 RimWorldWin64', detail: game ? `PID=${game.pid} (${game.name})` : '未运行（game_up 会直启并 -logFile 固定到本栈日志）', pid: game?.pid || 0 },
      bridge: {
        ok: Boolean(runtime.ok),
        label: `rimUIMCP runtime host (${RIMWORLD.runtimePort})`,
        detail: runtime.ok ? `${runtime.detail} · connection.json=${conn ? `GABP ${conn.port} token=${String(conn.token || '').slice(0, 8)}…` : '缺失'}` : runtime.detail,
        pid: runtime.json?.pid || 0,
      },
      gameState: { ok: Boolean(aicoop.ok && state.ok), label: `AICoop MCP 桥 (${RIMWORLD.aicoopPort}) + game_state`, detail: `${aicoop.detail}${state ? ` · game_state: ${state.detail}` : ''}`, stateOk: Boolean(state.ok) },
      executor: { ok: Boolean(executor.running), label: '执行器 rimworld-play (brain fleet)', detail: executor.detail, pid: executor.pid, recentLogs: executor.recentLogs },
    }
    return {
      id: 'rimworld',
      name: RIMWORLD.name,
      implemented: 'up-down-status',
      running: Boolean(game && runtime.ok && aicoop.ok && state.ok && executor.running),
      gameProcess: game ? { pid: game.pid, name: game.name } : null,
      steps,
      bridgePort: RIMWORLD.aicoopPort,
      saveName: RIMWORLD.saveName,
      note: 'running=游戏进程 && 18741 runtime && 18087 aicoop && game_state 可用 && 执行器；任一维度失败会单列在 steps 里。',
    }
  }

  /** 杀掉本栈遗留的 node host.ts / aicoop-http 进程（确保新 connection.json 生效）。 */
  async function killBridgeLeftovers(out) {
    const procs = await listProcesses()
    const targets = procs.filter(p => {
      const isNode = /^node\.exe$/i.test(p.name)
      if (!isNode) return false
      if (/aicoop-http\.mjs/i.test(p.cmd)) return true
      if (/host\.ts/i.test(p.cmd) && /rimUIMCP/i.test(p.cmd)) return true
      return false
    })
    for (const t of targets) {
      const ok = await killPid(t.pid)
      logLine(out, `[${ok ? 'ok' : 'fail'}] 清理: 停遗留桥进程 node PID=${t.pid} (${path.basename(String(t.cmd)).slice(0, 80)})`)
    }
    // aicoop 的 python 子进程（aicoop_mcp.py）
    const pys = procs.filter(p => /^python\.exe$/i.test(p.name) && /aicoop_mcp\.py/i.test(p.cmd))
    for (const p of pys) {
      const ok = await killPid(p.pid)
      logLine(out, `[${ok ? 'ok' : 'fail'}] 清理: 停 aicoop python PID=${p.pid}`)
    }
    if (targets.length || pys.length) await sleep(800)
    return targets.length + pys.length
  }

  async function up(rawOpts = {}) {
    if (busy) return { ok: false, game: 'rimworld', busy: true, log: ['[wait] 已有 rimworld game_up 正在执行'] }
    busy = true
    const t0 = Date.now()
    const out = []
    const steps = {}
    const finish = async (ok, extra = {}) => {
      busy = false
      return { ok, game: 'rimworld', implemented: true, elapsedMs: Date.now() - t0, steps, log: out, status: await status(), ...extra }
    }
    try {
      /* 1/5 游戏进程 */
      let procs = await listProcesses()
      let game = procs.find(p => RIMWORLD.processRes.some(re => re.test(p.name)))
      if (game) {
        steps.game = { ok: true, detail: `已在运行 PID=${game.pid} (${game.name})`, pid: game.pid, reused: true }
        logLine(out, `[ok] 1/5 游戏进程: 已在运行 PID=${game.pid} (${game.name})`)
      }
      else {
        try {
          if (fs.existsSync(RIMWORLD.playerLog)) fs.renameSync(RIMWORLD.playerLog, RIMWORLD.playerLog.replace(/\.log$/, `-old-${Date.now()}.log`))
        } catch {}
        logLine(out, `[..] 1/5 游戏进程: 未运行 → 启动 ${path.join(RIMWORLD.gameDir, RIMWORLD.exeName)}（-logFile ${RIMWORLD.playerLog}）`)
        const sp = await startProcessDetached({
          exe: path.join(RIMWORLD.gameDir, RIMWORLD.exeName),
          cwd: RIMWORLD.gameDir,
          args: ['-logFile', RIMWORLD.playerLog, '-screen-fullscreen', '0', '-screen-width', '1600', '-screen-height', '900'],
          logFile: RIMWORLD.stdLog,
          note: 'RimWorldWin64.exe',
        })
        if (!sp.ok) {
          steps.game = { ok: false, error: sp.error, logTail: tailFile(RIMWORLD.stdLog) }
          logLine(out, `[fail] 1/5 游戏进程: ${sp.error}`)
          for (const l of steps.game.logTail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'game', error: sp.error })
        }
        const w = await waitFor(async () => {
          const list = await listProcesses()
          const g = list.find(p => RIMWORLD.processRes.some(re => re.test(p.name)))
          const t = parseGABPFromLog(RIMWORLD.playerLog)
          return { ok: Boolean(g && t.ok), detail: g ? `PID=${g.pid}; ${t.ok ? t.detail : t.detail}` : '进程尚未出现', pid: g?.pid || 0, token: t.ok ? t : null }
        }, 180000, 2000)
        if (!w.ok) {
          const tail = tailFile(RIMWORLD.playerLog, 20)
          steps.game = { ok: false, last: w.lastDetail, spawn: sp, logTail: tail }
          logLine(out, `[fail] 1/5 游戏进程: 180s 内未就绪 (最后: ${w.lastDetail})`)
          for (const l of tail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'game', error: `RimWorld 180s 内未就绪: ${w.lastDetail}` })
        }
        game = { pid: w.value.pid, name: RIMWORLD.exeName }
        steps.game = { ok: true, detail: w.value.detail, pid: w.value.pid, spawn: sp }
        steps.game.gabp = { port: w.value.token.port, token: w.value.token.token.slice(0, 8) + '…' }
        logLine(out, `[ok] 1/5 游戏进程: 就绪 (${w.value.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`)
      }

      /* 1b 解析 GABP（复用已运行实例时从本栈 Player.log 读） */
      let gabp = parseGABPFromLog(RIMWORLD.playerLog)
      if (!gabp.ok && game) {
        // 已运行但本栈日志没有 token：允许从 rimUIMCP work/connection.json 兜底（同一次启动的快照）
        try {
          const c = JSON.parse(fs.readFileSync(rimworldPaths().conn, 'utf8'))
          if (c?.port && c?.token) gabp = { ok: true, port: c.port, token: c.token, detail: `复用 connection.json GABP ${c.port}（本栈 Player.log 无 token）` }
        } catch {}
      }
      if (!gabp.ok) {
        steps.gabp = { ok: false, detail: gabp.detail }
        logLine(out, `[fail] GABP: ${gabp.detail}。如果游戏是手动启动的旧实例，请先 game_down 再 game_up。`)
        return await finish(false, { failedStep: 'gabp', error: `${gabp.detail}；需 game_down 旧实例后 game_up` })
      }
      steps.gabp = { ok: true, port: gabp.port, token: gabp.token.slice(0, 8) + '…', detail: gabp.detail }
      logLine(out, `[ok] GABP: ${gabp.detail}`)

      /* 2/5 rimUIMCP runtime host + connection.json */
      const connPath = writeConnectionJson({ port: gabp.port, token: gabp.token, gamePid: game.pid })
      logLine(out, `[..] 2/5 runtime: 写 ${connPath}，清理遗留 host/aicoop，起 node host.ts (18741) ...`)
      await killBridgeLeftovers(out)
      let rh = await runtimeHealth()
      if (!rh.ok) {
        const sp = await startProcessDetached({
          exe: NODE_EXE,
          args: [path.join(RIMWORLD.rimUimcpRoot, 'packages', 'runtime', 'src', 'host.ts')],
          cwd: RIMWORLD.rimUimcpRoot,
          env: { RIMUIMCP_ROOT: RIMWORLD.rimUimcpRoot },
          logFile: RIMWORLD.hostStdLog,
          note: 'rimUIMCP runtime host',
          hidden: true,
        })
        if (!sp.ok) {
          steps.runtime = { ok: false, error: sp.error, logTail: tailFile(RIMWORLD.hostStdLog) }
          logLine(out, `[fail] 2/5 runtime: ${sp.error}`)
          return await finish(false, { failedStep: 'runtime', error: sp.error })
        }
        const w = await waitFor(runtimeHealth, 60000, 1500)
        if (!w.ok) {
          steps.runtime = { ok: false, last: w.lastDetail, logTail: [...tailFile(RIMWORLD.hostStdLog, 12)] }
          logLine(out, `[fail] 2/5 runtime: 60s 内未就绪 (最后: ${w.lastDetail})`)
          for (const l of steps.runtime.logTail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'runtime', error: `18741 runtime 60s 内未就绪: ${w.lastDetail}` })
        }
        rh = w.value
        steps.runtime = { ok: true, detail: rh.detail, spawn: sp }
        logLine(out, `[ok] 2/5 runtime: 就绪 (${rh.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`)
      }
      else {
        steps.runtime = { ok: true, detail: rh.detail }
        logLine(out, `[ok] 2/5 runtime: 已在运行 (${rh.detail})`)
      }

      /* 3/5 读档 */
      const saveName = rawOpts.saveName || RIMWORLD.saveName
      logLine(out, `[..] 3/5 存档: session.status 检查是否已在游玩（目标存档 ${saveName}）...`)
      const cur = await runtimeCall('session.status', {}, 20000)
      const curState = cur.ok ? (cur.data?.state || cur.data?.programState || {}) : {}
      const playingNow = cur.ok && ((curState.programState === 'Playing') || (cur.data?.state?.programState === 'Playing') || (cur.data?.programState === 'Playing')) && (cur.data?.state?.hasCurrentGame ?? cur.data?.hasCurrentGame ?? true)
      if (playingNow) {
        steps.save = { ok: true, detail: `已处于游玩状态（session.status: Playing）`, loadedBy: 'already-playing' }
        logLine(out, '[ok] 3/5 存档: 已在游玩状态，无需读档')
      }
      else {
        const r = await runtimeCall('runtime.load', { name: saveName }, 150000)
        if (!r.ok) {
          steps.save = { ok: false, detail: `runtime.load 失败: ${r.error}`, response: r.json }
          logLine(out, `[fail] 3/5 存档: runtime.load 失败 (${r.error})`)
          return await finish(false, { failedStep: 'save', error: `runtime.load 失败: ${r.error}` })
        }
        logLine(out, `[..] 3/5 存档: runtime.load 已返回，等 programState=Playing ...`)
        const w = await waitFor(async () => {
          const c = await runtimeCall('session.status', {}, 20000)
          const d = c.data || {}
          const st = d.state || {}
          const programState = st.programState || d.programState
          const hasGame = st.hasCurrentGame ?? d.hasCurrentGame
          return { ok: programState === 'Playing' && hasGame !== false, detail: `programState=${programState || '?'} hasCurrentGame=${hasGame}` }
        }, 180000, 3000)
        if (!w.ok) {
          steps.save = { ok: false, last: w.lastDetail, loadResponse: (r.data || r.json) }
          logLine(out, `[fail] 3/5 存档: 180s 内未进入 Playing (最后: ${w.lastDetail})`)
          return await finish(false, { failedStep: 'save', error: `读档后 180s 内未进入 Playing: ${w.lastDetail}` })
        }
        steps.save = { ok: true, detail: w.value.detail, loadedBy: 'runtime.load', waitedMs: w.waitedMs }
        logLine(out, `[ok] 3/5 存档: 已进入游玩 (${w.value.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`)
      }

      /* 3.5/5 恢复时间：rimUIMCP 载入存档后默认把游戏暂停（paused for automation），
         此时 gameTick 永远停在载入值，AICoop 游玩循环里的 cli_execute 只会改指派、
         小人永远不动。必须显式 runtime.pause{paused:false} 把时间恢复到 Normal。 */
      const rp = await runtimeCall('runtime.pause', { paused: false }, 15000)
      const rpData = rp.data || rp.json?.data || {}
      const resumeOk = rp.ok && String(rpData.actualSpeed || '') === 'Normal'
      steps.resume = resumeOk
        ? { ok: true, detail: `actualSpeed=${rpData.actualSpeed} gameTick=${rpData.gameTick ?? '?'}`, speed: rpData.actualSpeed }
        : { ok: false, detail: rp.ok ? `actualSpeed=${rpData.actualSpeed ?? '?'}（未恢复到 Normal）` : `runtime.pause 失败: ${rp.error}` }
      logLine(out, `[${resumeOk ? 'ok' : 'fail'}] 3/5 时间: ${steps.resume.detail}`)

      /* 4/5 aicoop 18087 + game_state */
      logLine(out, `[..] 4/5 AICoop: 检查 18087 /health ...`)
      let ah = await aicoopHealth()
      if (!ah.ok) {
        logLine(out, `[..] 4/5 AICoop: ${ah.detail} → 启动 aicoop-http.mjs（日志 ${RIMWORLD.aicoopStdLog}）`)
        const sp = await startProcessDetached({
          exe: NODE_EXE,
          args: [RIMWORLD.aicoopScript],
          cwd: EXEC_RUN_DIR,
          env: { AICOOP_HTTP_PORT: String(RIMWORLD.aicoopPort) },
          logFile: RIMWORLD.aicoopStdLog,
          note: 'aicoop-http.mjs',
          hidden: true,
        })
        if (!sp.ok) {
          steps.aicoop = { ok: false, error: sp.error, logTail: tailFile(RIMWORLD.aicoopStdLog) }
          logLine(out, `[fail] 4/5 AICoop: ${sp.error}`)
          return await finish(false, { failedStep: 'aicoop', error: sp.error })
        }
        const w = await waitFor(aicoopHealth, 60000, 1500)
        if (!w.ok) {
          steps.aicoop = { ok: false, last: w.lastDetail, spawn: sp, logTail: [...tailFile(RIMWORLD.aicoopStdLog, 15), ...tailFile(path.join(EXEC_RUN_DIR, 'aicoop-http.log'), 15)].slice(-20) }
          logLine(out, `[fail] 4/5 AICoop: 60s 内未就绪 (最后: ${w.lastDetail})`)
          for (const l of steps.aicoop.logTail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'aicoop', error: `18087 aicoop 60s 内未就绪: ${w.lastDetail}` })
        }
        ah = w.value
        steps.aicoop = { ok: true, detail: ah.detail, spawn: sp }
        logLine(out, `[ok] 4/5 AICoop: 桥就绪 (${ah.detail})`)
      }
      else {
        steps.aicoop = { ok: true, detail: ah.detail }
        logLine(out, `[ok] 4/5 AICoop: 已在运行 (${ah.detail})`)
      }
      logLine(out, '[..] 4/5 AICoop: 调 tools/call game_state 验证游戏侧命名管道 ...')
      const gs = await waitFor(async () => {
        const r = await aicoopGameState()
        return { ok: r.ok, detail: r.detail, code: r.code }
      }, 90000, 2500)
      if (!gs.ok) {
        const last = await aicoopGameState().catch(() => ({ detail: gs.lastDetail }))
        steps.gameState = { ok: false, detail: last.detail || gs.lastDetail, code: last.code || 'unknown' }
        logLine(out, `[fail] 4/5 game_state: 90s 内不可用 (${last.detail || gs.lastDetail})`)
        if (String(steps.gameState.detail).includes('命名管道'))
          logLine(out, '[tip] 命名管道未出现：确认 ModsConfig.xml 启用了 local.aicoopcompanion，且游戏已载入存档（不是主菜单）。')
        return await finish(false, { failedStep: 'gameState', error: `game_state 不可用: ${last.detail || gs.lastDetail}` })
      }
      steps.gameState = { ok: true, detail: gs.value.detail }
      logLine(out, `[ok] 4/5 game_state: 可用 (${gs.value.detail})，耗时 ${(gs.waitedMs / 1000).toFixed(1)}s`)

      /* 5/5 执行器 */
      logLine(out, '[..] 5/5 执行器: 检查 brain fleet 中的 rimworld-play ...')
      const e = await ex.ensure('rimworld', out, steps)
      if (!e.ok)
        return await finish(false, { failedStep: 'executor', error: steps.executor?.error || steps.executor?.detail || '执行器未就绪' })

      logLine(out, '[ok] 环世界游戏栈就绪：RimWorldWin64 + 18741 runtime + 18087 AICoop(game_state) + 执行器。')
      return await finish(true)
    }
    catch (e) {
      logLine(out, `[fail] game_up 异常: ${String(e?.stack || e?.message || e)}`)
      return await finish(false, { error: String(e?.message || e) })
    }
  }

  async function down() {
    if (busy) return { ok: false, game: 'rimworld', busy: true, log: ['[wait] 已有 rimworld game_up/game_down 正在执行'] }
    busy = true
    const t0 = Date.now()
    const out = []
    const steps = {}
    const finish = async (ok, extra = {}) => { busy = false; return { ok, game: 'rimworld', implemented: true, elapsedMs: Date.now() - t0, steps, log: out, status: await status(), ...extra } }
    try {
      await ex.stop('rimworld', out)
      const procs = await listProcesses()

      /* 1) aicoop-http + python 子进程 */
      const aicoops = procs.filter(p => /^node\.exe$/i.test(p.name) && /aicoop-http\.mjs/i.test(p.cmd))
      for (const p of aicoops) {
        const ok = await killPid(p.pid)
        logLine(out, `[${ok ? 'ok' : 'fail'}] 桥: 停 node aicoop-http PID=${p.pid}`)
      }
      const pys = procs.filter(p => /^python\.exe$/i.test(p.name) && /aicoop_mcp\.py/i.test(p.cmd))
      for (const p of pys) {
        const ok = await killPid(p.pid)
        logLine(out, `[${ok ? 'ok' : 'fail'}] 桥: 停 aicoop python PID=${p.pid}`)
      }
      steps.aicoop = { killed: [...aicoops.map(p => p.pid), ...pys.map(p => p.pid)] }

      /* 2) rimUIMCP runtime host */
      const hosts = procs.filter(p => /^node\.exe$/i.test(p.name) && /host\.ts/i.test(p.cmd) && /rimUIMCP/i.test(p.cmd))
      for (const p of hosts) {
        const ok = await killPid(p.pid)
        logLine(out, `[${ok ? 'ok' : 'fail'}] runtime: 停 node host.ts PID=${p.pid}`)
      }
      steps.runtime = { killed: hosts.map(p => p.pid) }

      /* 3) 游戏本体（只按进程名，绝不按别的游戏/Steam 误杀） */
      const games = procs.filter(p => RIMWORLD.processRes.some(re => re.test(p.name)))
      for (const g of games) {
        const ok = await killPid(g.pid)
        logLine(out, `[${ok ? 'ok' : 'fail'}] 游戏进程: 停 ${g.name} PID=${g.pid}`)
      }
      steps.game = { killed: games.map(g => ({ pid: g.pid, name: g.name })) }

      /* 4) 等待端口与进程释放 */
      const w = await waitFor(async () => {
        const list = await listProcesses()
        const leftA = list.filter(p => (/^node\.exe$/i.test(p.name) && /aicoop-http\.mjs/i.test(p.cmd)) || (/^python\.exe$/i.test(p.name) && /aicoop_mcp\.py/i.test(p.cmd)))
        const leftH = list.filter(p => /^node\.exe$/i.test(p.name) && /host\.ts/i.test(p.cmd) && /rimUIMCP/i.test(p.cmd))
        const leftG = list.filter(p => RIMWORLD.processRes.some(re => re.test(p.name)))
        const [aicoopOpen, runtimeOpen] = await Promise.all([tcpOpen(RIMWORLD.aicoopPort, 600), tcpOpen(RIMWORLD.runtimePort, 600)])
        const ok = !leftA.length && !leftH.length && !leftG.length && !aicoopOpen && !runtimeOpen
        return { ok, detail: `aicoop残留=${leftA.length} host残留=${leftH.length} 游戏残留=${leftG.length} 18087=${aicoopOpen ? 'OPEN' : 'closed'} 18741=${runtimeOpen ? 'OPEN' : 'closed'}` }
      }, 30000, 1000)
      if (!w.ok) {
        logLine(out, `[fail] 清理: 30s 内未完全释放 —— ${w.lastDetail}`)
        return await finish(false, { failedStep: 'cleanup', error: w.lastDetail, detail: w.lastDetail })
      }
      logLine(out, '[ok] 环世界游戏栈已停止（执行器 + aicoop 18087 + runtime 18741 + RimWorldWin64），未触碰 Steam/AIRI/其它游戏。')
      return await finish(true)
    }
    catch (e) {
      logLine(out, `[fail] game_down 异常: ${String(e?.stack || e?.message || e)}`)
      return await finish(false, { error: String(e?.message || e) })
    }
  }

  return { id: 'rimworld', name: RIMWORLD.name, status, up, down }
}
