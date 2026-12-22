#!/usr/bin/env node
/**
 * game-orch.mjs — AIRI 游戏栈编排器（服务端 + MCP 桥 + 执行器）
 *
 * 由 oc-brain.mjs 的 /games/up | /games/down | /games/status 直接调用；
 * 同时通过 resources/game-orch/game-orch-mcp.mjs 暴露成 MCP 工具给 AIRI。
 *
 * 设计铁律（来自任务书）：
 *  - 绝不启动/重启 Steam 客户端（会弹人工确认），只拉起服务端/桥/执行器。
 *  - 长驻进程必须用 WMI Win32_Process.Create 分离启动（Start-Process/spawn 会被父命令结束带走）。
 *  - game_down 只停「本栈」：Factorio.exe 命令行含 test-llmplay、node 命令行含 factorio-mcp-http.mjs、
 *    以及这些进程的子进程。绝不碰 AIRI/OpenCode/其它游戏的进程。
 *  - 每步之后轮询健康，超时 120s；失败必须带确切原因（进程 PID、端口状态、日志尾部 20 行）。
 *
 * 交付状态：
 *  - factorio：完整 up/down/status（服务端 headless 34197/UDP + RCON 27017 + MCP 桥 18084 + brain 执行器）
 *  - stardew：完整 up/down/status（StardewModdingAPI.exe 直启 → 18080 游戏内 MCP 桥 → load_save 自动读档 → 执行器）
 *  - rimworld：完整 up/down/status（RimWorldWin64 直启 → 18741 rimUIMCP runtime → runtime.load 读档 → 18087 AICoop 桥 → 执行器）
 *  - stardew/rimworld 的实现在 game-orch-games.mjs；本文件只保留 factorio 细节 + 委托。
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

import { STARDEW, RIMWORLD, createStardewStack, createRimworldStack } from './game-orch-games.mjs'

export const GAME_IDS = ['factorio', 'stardew', 'rimworld']

const NODE_EXE = 'C:\\Program Files\\nodejs\\node.exe'
const EXEC_RUN_DIR = 'C:\\tmp\\exec-run'

const FACTORIO = {
  id: 'factorio',
  name: '异星工厂 Factorio 2.1',
  serverScript: 'start-game-factorio-server.cmd',
  serverLog: path.join(EXEC_RUN_DIR, 'game-factorio-server.log'),
  bridgeScript: 'start-game-factorio-bridge.cmd',
  bridgeStdLog: path.join(EXEC_RUN_DIR, 'game-factorio-bridge.std.log'),
  bridgeLog: path.join(EXEC_RUN_DIR, 'game-factorio-bridge.log'),
  rcon: { host: '127.0.0.1', port: 27017, password: 'lpf_rcon_pw' },
  udpPort: 34197,
  bridgeUrl: 'http://127.0.0.1:18084',
  rconMarker: 'game-orch-health',
}

/* 星露谷 / 环世界的 up/down/status 实现在 game-orch-games.mjs（本文件只保留 factorio 的完整实现，
 * 并把 stardew/rimworld 委托给独立的 stack 实现）。STARDEW/RIMWORLD 常量从新模块 import。 */

/* ----------------------------------------------------------------- helpers */

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

/** 跑一个子进程，拿 {code, stdout, stderr}，永不 reject。 */
function run(cmd, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    execFile(cmd, args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? String(err.message || err) : '',
      })
    })
  })
}

/** 跑一段 PowerShell（-NoProfile 保证不加载用户配置、无弹窗）。 */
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

/** TCP 端口是否有服务端在 accept。 */
function tcpOpen(port, timeoutMs = 900) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port })
    const done = (v) => { try { s.destroy() } catch {} ; resolve(v) }
    const timer = setTimeout(() => done(false), timeoutMs)
    s.on('connect', () => { clearTimeout(timer); done(true) })
    s.on('error', () => { clearTimeout(timer); done(false) })
  })
}

function httpJson(url, opts = {}) {
  const { method = 'GET', body, timeoutMs = 2500 } = opts
  return new Promise((resolve) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    fetch(url, {
      method,
      headers: {
        Accept: 'application/json, text/event-stream',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    }).then(async (res) => {
      clearTimeout(timer)
      const text = await res.text()
      let json = null
      try { json = JSON.parse(text) } catch {}
      resolve({ ok: res.ok, status: res.status, text: text.slice(0, 800), json, error: '' })
    }, (err) => {
      clearTimeout(timer)
      resolve({ ok: false, status: 0, text: '', json: null, error: String(err?.name === 'AbortError' ? 'timeout' : (err?.code || err?.message || err)) })
    })
  })
}

/** Win32 进程快照：pid/ppid/name/cmdline。 */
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

/** UDP 端口绑定者（Windows 下 Get-NetUDPEndpoint 最可靠；netstat 在 UTF16 控制台里常被过滤器漏掉）。 */
async function udpOwner(port) {
  const r = await ps(`$e = Get-NetUDPEndpoint -LocalPort ${port} -ErrorAction SilentlyContinue; if ($e) { $e | Select-Object LocalAddress,LocalPort,OwningProcess | ConvertTo-Json -Compress -Depth 3 } else { '' }`, 20000)
  const txt = r.stdout.trim()
  if (!txt) return { bound: false, pid: 0, detail: `UDP ${port} 未绑定` }
  try {
    let j = JSON.parse(txt)
    if (!Array.isArray(j)) j = [j]
    const one = j.find(x => Number(x.LocalPort) === port) || j[0]
    if (!one) return { bound: false, pid: 0, detail: `UDP ${port} 未绑定` }
    return { bound: true, pid: Number(one.OwningProcess) || 0, detail: `UDP ${one.LocalAddress || '0.0.0.0'}:${one.LocalPort} PID=${one.OwningProcess}` }
  }
  catch {
    return { bound: false, pid: 0, detail: `UDP ${port} 解析失败` }
  }
}

/** 极简 Factorio RCON 客户端（协议：int32 长度 + id + type + body + 双 NUL）。 */
function rconExec({ host = '127.0.0.1', port = 27017, password }, command, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port })
    let buf = Buffer.alloc(0)
    let authed = false
    let settled = false
    const finish = (r) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { sock.destroy() } catch {}
      resolve(r)
    }
    const timer = setTimeout(() => finish({ ok: false, authOk: authed, output: '', error: `RCON ${host}:${port} 超时` }), timeoutMs)
    const packet = (id, type, body) => {
      const b = Buffer.from(body, 'utf8')
      const size = 4 + 4 + b.length + 2
      const out = Buffer.alloc(4 + size)
      out.writeInt32LE(size, 0)
      out.writeInt32LE(id, 4)
      out.writeInt32LE(type, 8)
      b.copy(out, 12)
      out.writeUInt8(0, 12 + b.length)
      out.writeUInt8(0, 13 + b.length)
      return out
    }
    sock.on('connect', () => sock.write(packet(1, 3, password)))
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 4) {
        const size = buf.readInt32LE(0)
        if (size < 10 || buf.length < 4 + size) break
        const id = buf.readInt32LE(4)
        const type = buf.readInt32LE(8)
        const body = buf.slice(12, 4 + size - 2).toString('utf8')
        buf = buf.slice(4 + size)
        if (!authed) {
          if (id === -1) return finish({ ok: false, authOk: false, output: '', error: 'RCON 密码错误' })
          authed = true
          sock.write(packet(2, 2, command))
          continue
        }
        return finish({ ok: true, authOk: true, output: body, error: '' })
      }
    })
    sock.on('error', (e) => finish({ ok: false, authOk: false, output: '', error: `RCON 连接失败: ${e.code || e.message}` }))
  })
}

/** WMI 分离启动：cmd.exe /c <script> >> <log> 2>&1。返回 WMI 创建出来的 cmd PID。 */
async function spawnDetached(scriptName, logFile) {
  const scriptPath = path.join(EXEC_RUN_DIR, scriptName)
  if (!fs.existsSync(scriptPath))
    return { ok: false, error: `启动脚本不存在: ${scriptPath}` }
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }) } catch {}
  const cmdline = `cmd.exe /c "${scriptPath} >> ${logFile} 2>&1"`
  const escaped = cmdline.replace(/'/g, "''")
  const script = [
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${escaped}' }`,
    'if ($r.ReturnValue -ne 0) { Write-Output ("WMI_FAIL " + $r.ReturnValue); exit 1 }',
    'Write-Output ("WMI_PID " + [int]$r.ProcessId)',
  ].join('; ')
  const r = await ps(script, 25000)
  const m = /WMI_PID\s+(\d+)/.exec(r.stdout)
  if (!m) {
    const fail = /WMI_FAIL\s+(\d+)/.exec(r.stdout)
    return { ok: false, error: `WMI Create 失败${fail ? ` ReturnValue=${fail[1]}` : ''}: ${(r.stdout || r.stderr || r.error).trim().slice(0, 300)}` }
  }
  return { ok: true, pid: Number(m[1]), scriptPath, logFile }
}

async function killPid(pid) {
  if (!pid || pid === process.pid) return false
  try { process.kill(pid, 'SIGKILL') } catch (e) {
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

/* ---------------------------------------------------- per-game health checks */

async function factorioServerHealth() {
  const [rcon, udp, procs] = await Promise.all([
    // Factorio 控制台里裸 `rcon.print(...)` 不返回文本，必须加 `/c` 才会把输出回给 RCON
    rconExec(FACTORIO.rcon, `/c rcon.print("${FACTORIO.rconMarker}")`),
    udpOwner(FACTORIO.udpPort),
    listProcesses(),
  ])
  const srv = procs.find(p => /Factorio\.exe$/i.test(p.name) && /test-llmplay/i.test(p.cmd))
  const markerSeen = Boolean(rcon.ok && rcon.output.includes(FACTORIO.rconMarker))
  const bits = []
  bits.push(markerSeen
    ? `RCON 127.0.0.1:27017 已认证，/c rcon.print("${FACTORIO.rconMarker}") -> "${rcon.output.trim().slice(0, 80)}"`
    : `RCON 不可用 (${rcon.error || `返回 "${rcon.output.trim().slice(0, 60)}"`})`)
  bits.push(udp.bound ? `UDP 34197 已绑定 (PID=${udp.pid})` : `UDP 34197 未绑定`)
  if (srv) bits.push(`服务端 PID=${srv.pid}`)
  return {
    ok: Boolean(rcon.ok && udp.bound),
    detail: bits.join(' · '),
    rcon: { ok: rcon.ok, markerSeen, output: rcon.output.trim().slice(0, 200), error: rcon.error },
    udp,
    pid: srv?.pid || udp.pid || 0,
  }
}

async function factorioBridgeHealth() {
  const [h, procs] = await Promise.all([
    httpJson(`${FACTORIO.bridgeUrl}/health`, { timeoutMs: 3000 }),
    listProcesses(),
  ])
  const node = procs.find(p => /node\.exe$/i.test(p.name) && /factorio-mcp-http\.mjs/.test(p.cmd))
  if (!h.ok || !h.json) {
    return {
      ok: false,
      reachable: false,
      detail: `18084 无响应 (${h.error || `HTTP ${h.status}`})${node ? ` · 残留桥进程 PID=${node.pid}` : ''}`,
      pid: node?.pid || 0,
      childPid: 0,
    }
  }
  const j = h.json
  const rcon = String(j.rcon || '')
  const rconMatch = rcon.includes(String(FACTORIO.rcon.port))
  const ok = Boolean(j.ok) && Boolean(j.child) && rconMatch
  const why = []
  why.push(j.child ? `child 存活 (PID=${j.childPid})` : 'child 未存活')
  why.push(`桥 RCON=${rcon || '?'}${rconMatch ? ' 匹配' : ` 不匹配(应为 27017)`}`)
  return {
    ok,
    reachable: true,
    detail: why.join(' · '),
    pid: Number(j.pid) || node?.pid || 0,
    childPid: Number(j.childPid) || 0,
    rcon,
    raw: j,
  }
}

async function factorioExecutorHealth(getExecutor) {
  const ex = getExecutor ? getExecutor('factorio') : null
  const running = Boolean(ex?.running)
  return {
    ok: running,
    running,
    pid: ex?.pid || 0,
    detail: running ? `执行器进程存活 (PID=${ex.pid})` : '执行器未运行',
    recentLogs: Array.isArray(ex?.recentLogs) ? ex.recentLogs.slice(-8) : [],
  }
}

/** 通用桥探测：先 /health，再退回 MCP tools/list（星露谷 SMAPI 桥只有 /mcp）。 */
async function probeBridge(port) {
  const h = await httpJson(`http://127.0.0.1:${port}/health`, { timeoutMs: 2000 })
  if (h.ok && h.text)
    return { ok: true, detail: `http://127.0.0.1:${port} 在线 (${h.text.slice(0, 120)})` }
  const m = await httpJson(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    timeoutMs: 2500,
  })
  if (m.ok)
    return { ok: true, detail: `http://127.0.0.1:${port} MCP tools/list 有响应` }
  const why = h.status ? `HTTP ${h.status}` : (h.error || '无响应')
  return { ok: false, detail: `http://127.0.0.1:${port} 离线 (${why})` }
}

/* ------------------------------------------------------- game specs (public) */

const GAME_NAMES = {
  factorio: FACTORIO.name,
  stardew: STARDEW.name,
  rimworld: RIMWORLD.name,
}

/**
 * @param {object} opts
 * @param {string} [opts.appRoot] AIRI app 根目录（只用于文档/错误提示）
 * @param {(id:string, goal?:string)=>object} [opts.startExecutor] brain 的执行器启动函数
 * @param {(id:string)=>object} [opts.stopExecutor] brain 的执行器停止函数
 * @param {(id:string)=>object|null} [opts.getExecutor] brain 的执行器快照函数
 * @param {(...a:any[])=>void} [opts.log] brain 日志函数
 */
export function createGameOrchestrator(opts = {}) {
  const { startExecutor, stopExecutor, getExecutor, log = () => {} } = opts
  const inflight = new Map()
  const progress = new Map()

  // stardew / rimworld 的独立实现（游戏本体 + 存档 + MCP 桥 + 执行器）
  const stardewStack = createStardewStack({ getExecutor, startExecutor, stopExecutor, log })
  const rimworldStack = createRimworldStack({ getExecutor, startExecutor, stopExecutor, log })
  const stacks = { stardew: stardewStack, rimworld: rimworldStack }

  function tracked(phase, line, out) {
    progress.set('factorio', { phase, line, at: new Date().toISOString() })
    out.push(line)
    try { log(line) } catch {}
  }

  /* --------------------------------------------------------------- status */

  async function status() {
    const base = {
      updatedAt: new Date().toISOString(),
      games: {},
      progress: Object.fromEntries(progress),
    }

    const [server, bridge, executor, procs] = await Promise.all([
      factorioServerHealth().catch(e => ({ ok: false, detail: String(e?.message || e) })),
      factorioBridgeHealth().catch(e => ({ ok: false, detail: String(e?.message || e) })),
      factorioExecutorHealth(getExecutor).catch(e => ({ ok: false, detail: String(e?.message || e) })),
      listProcesses().catch(() => []),
    ])
    base.games.factorio = {
      id: 'factorio',
      name: FACTORIO.name,
      implemented: 'up-down-status',
      running: Boolean(server.ok && bridge.ok && executor.ok),
      steps: {
        server: { ok: Boolean(server.ok), label: '服务端 headless (UDP 34197 + RCON 27017)', detail: server.detail, pid: server.pid || 0 },
        bridge: { ok: Boolean(bridge.ok), label: 'MCP 桥 factorio-mcp-http (18084 → RCON 27017)', detail: bridge.detail, pid: bridge.pid || 0, childPid: bridge.childPid || 0 },
        executor: { ok: Boolean(executor.ok), label: '执行器 factorio-play (brain fleet)', detail: executor.detail, pid: executor.pid || 0, recentLogs: executor.recentLogs },
      },
    }

    for (const stack of [stardewStack, rimworldStack]) {
      const view = await stack.status().catch(e => ({
        id: stack.id,
        name: stack.name,
        implemented: 'up-down-status',
        running: false,
        error: String(e?.message || e),
        steps: {},
      }))
      base.games[view.id] = view
    }
    return base
  }

  /* ------------------------------------------------------------------ up */

  async function up(rawGame) {
    const game = String(rawGame || '').trim().toLowerCase()
    if (!GAME_IDS.includes(game))
      return { ok: false, game, error: `未知 game: ${rawGame}（可选 ${GAME_IDS.join(' / ')}）`, log: [`[fail] 未知 game: ${rawGame}`] }
    if (game === 'stardew' || game === 'rimworld') {
      const stack = stacks[game]
      const res = await stack.up()
      return { ...res, game, updatedAt: new Date().toISOString() }
    }
    if (inflight.has(game))
      return { ok: false, game, busy: true, log: ['[wait] 已有 game_up 正在执行；用 game_status 看 progress 字段。'] }

    inflight.set(game, Date.now())
    const t0 = Date.now()
    const out = []
    const steps = {}
    const finish = async (ok, extra = {}) => {
      const res = {
        ok,
        game,
        implemented: true,
        elapsedMs: Date.now() - t0,
        steps,
        log: out,
        status: await status(),
        ...extra,
      }
      inflight.delete(game)
      progress.delete(game)
      return res
    }

    try {
      /* ---- step 1/3: 服务端 ---- */
      tracked('server', '[..] 1/3 服务端: 检查 RCON 27017 / UDP 34197 ...', out)
      let s = await factorioServerHealth()
      steps.server = s
      if (s.ok) {
        tracked('server', `[ok] 1/3 服务端: 已在运行 (${s.detail})`, out)
      }
      else {
        tracked('server', `[..] 1/3 服务端: 未就绪 (${s.detail}) → WMI 分离启动 ${FACTORIO.serverScript}`, out)
        const sp = await spawnDetached(FACTORIO.serverScript, FACTORIO.serverLog)
        if (!sp.ok) {
          steps.server = { ok: false, error: sp.error, logTail: tailFile(FACTORIO.serverLog) }
          tracked('server', `[fail] 1/3 服务端: ${sp.error}`, out)
          tracked('server', `      日志尾部 20 行 (${FACTORIO.serverLog}):`, out)
          for (const l of steps.server.logTail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'server', error: sp.error })
        }
        tracked('server', `[..] 1/3 服务端: WMI 已派发 PID=${sp.pid}，日志 ${FACTORIO.serverLog}，等待健康 (超时 120s) ...`, out)
        const w = await waitFor(factorioServerHealth, 120000, 2000)
        const procAlive = await (async () => {
          try { process.kill(sp.pid, 0); return true } catch { return false }
        })()
        if (!w.ok) {
          const fresh = await factorioServerHealth().catch(() => null)
          const tail = tailFile(FACTORIO.serverLog)
          steps.server = { ok: false, last: w.lastDetail, wmiPid: sp.pid, wmiPidAlive: procAlive, logTail: tail, observed: fresh }
          tracked('server', `[fail] 1/3 服务端: 120s 内未就绪 (最后: ${w.lastDetail})`, out)
          tracked('server', `      启动进程 PID=${sp.pid} ${procAlive ? '仍在运行' : '已退出'}；端口状态见 status.steps.server`, out)
          tracked('server', `      日志尾部 20 行 (${FACTORIO.serverLog}):`, out)
          for (const l of tail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'server', error: `服务端 120s 内未就绪: ${w.lastDetail}` })
        }
        s = w.value
        steps.server = { ...s, wmiPid: sp.pid, waitedMs: w.waitedMs }
        tracked('server', `[ok] 1/3 服务端: 就绪 (${s.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`, out)
      }

      /* ---- step 2/3: MCP 桥 ---- */
      tracked('bridge', '[..] 2/3 MCP 桥: 检查 18084 → RCON 27017 ...', out)
      let b = await factorioBridgeHealth()
      steps.bridge = b
      if (b.ok) {
        tracked('bridge', `[ok] 2/3 MCP 桥: 已在运行 (${b.detail})`, out)
      }
      else {
        if (b.reachable && (b.pid || b.childPid)) {
          tracked('bridge', `[..] 2/3 MCP 桥: 运行中但配置不对 (${b.detail})，先停旧桥 PID=${b.pid}${b.childPid ? ` / child ${b.childPid}` : ''}`, out)
          if (b.childPid) await killPid(b.childPid)
          if (b.pid) await killPid(b.pid)
        }
        else if (b.pid) {
          tracked('bridge', `[..] 2/3 MCP 桥: 发现残留桥进程 PID=${b.pid}（18084 无响应），先清掉`, out)
          await killPid(b.pid)
        }
        tracked('bridge', `[..] 2/3 MCP 桥: WMI 分离启动 ${FACTORIO.bridgeScript} (env FMCP_RCON_PORT=27017)`, out)
        const sp = await spawnDetached(FACTORIO.bridgeScript, FACTORIO.bridgeStdLog)
        if (!sp.ok) {
          steps.bridge = { ok: false, error: sp.error, logTail: tailFile(FACTORIO.bridgeLog) }
          tracked('bridge', `[fail] 2/3 MCP 桥: ${sp.error}`, out)
          for (const l of steps.bridge.logTail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'bridge', error: sp.error })
        }
        tracked('bridge', `[..] 2/3 MCP 桥: WMI 已派发 PID=${sp.pid}，等待健康 (超时 120s) ...`, out)
        const w = await waitFor(factorioBridgeHealth, 120000, 2000)
        if (!w.ok) {
          const fresh = await factorioBridgeHealth().catch(() => null)
          const tail = [...tailFile(FACTORIO.bridgeLog, 12), ...tailFile(FACTORIO.bridgeStdLog, 20)].slice(-20)
          steps.bridge = { ok: false, last: w.lastDetail, wmiPid: sp.pid, logTail: tail, observed: fresh }
          tracked('bridge', `[fail] 2/3 MCP 桥: 120s 内未就绪 (最后: ${w.lastDetail})`, out)
          tracked('bridge', `      启动进程 PID=${sp.pid}；日志尾部 20 行:`, out)
          for (const l of tail) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'bridge', error: `MCP 桥 120s 内未就绪: ${w.lastDetail}` })
        }
        b = w.value
        steps.bridge = { ...b, wmiPid: sp.pid, waitedMs: w.waitedMs }
        tracked('bridge', `[ok] 2/3 MCP 桥: 就绪 (${b.detail})，耗时 ${(w.waitedMs / 1000).toFixed(1)}s`, out)
      }

      /* ---- step 3/3: 执行器 ---- */
      tracked('executor', '[..] 3/3 执行器: 检查 brain fleet 中的 factorio-play ...', out)
      let ex = await factorioExecutorHealth(getExecutor)
      if (ex.ok) {
        tracked('executor', `[ok] 3/3 执行器: 已在运行 (${ex.detail})`, out)
      }
      else {
        if (!startExecutor) {
          tracked('executor', '[fail] 3/3 执行器: 未注入 startExecutor（独立模式不支持）', out)
          steps.executor = { ok: false, detail: '未注入 startExecutor' }
          return await finish(false, { failedStep: 'executor', error: 'startExecutor 未注入' })
        }
        const r = startExecutor('factorio')
        tracked('executor', `[..] 3/3 执行器: ${r?.message || JSON.stringify(r)}`, out)
        if (!r?.ok) {
          steps.executor = { ok: false, error: r?.message || 'startExecutor 返回失败', recentLogs: ex.recentLogs }
          tracked('executor', `[fail] 3/3 执行器: ${r?.message || '启动失败'}`, out)
          for (const l of (ex.recentLogs || []).slice(-8)) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'executor', error: r?.message || '启动失败' })
        }
        const w = await waitFor(async () => {
          const cur = await factorioExecutorHealth(getExecutor)
          return { ok: cur.running, detail: cur.detail, recentLogs: cur.recentLogs }
        }, 30000, 1000)
        if (!w.ok) {
          steps.executor = { ok: false, last: w.lastDetail, recentLogs: (w.value?.recentLogs || []).slice(-8) }
          tracked('executor', `[fail] 3/3 执行器: 30s 内进程未存活 (最后: ${w.lastDetail})`, out)
          for (const l of steps.executor.recentLogs) out.push(`      | ${l}`)
          return await finish(false, { failedStep: 'executor', error: `执行器启动后 30s 内退出: ${w.lastDetail}` })
        }
        ex = { ok: true, pid: w.value?.detail }
        steps.executor = { ok: true, detail: w.value?.detail || '进程存活', recentLogs: (w.value?.recentLogs || []).slice(-8) }
        tracked('executor', `[ok] 3/3 执行器: 已就绪 (${w.value?.detail || '进程存活'})`, out)
      }

      tracked('done', `[ok] factorio 游戏栈就绪：服务端 34197/UDP + RCON 27017、MCP 桥 18084、执行器已拉起。`, out)
      return await finish(true)
    }
    catch (e) {
      out.push(`[fail] game_up 异常: ${String(e?.stack || e?.message || e)}`)
      return await finish(false, { error: String(e?.message || e) })
    }
  }

  /* ---------------------------------------------------------------- down */

  async function down(rawGame) {
    const game = String(rawGame || '').trim().toLowerCase()
    if (!GAME_IDS.includes(game))
      return { ok: false, game, error: `未知 game: ${rawGame}（可选 ${GAME_IDS.join(' / ')}）`, log: [`[fail] 未知 game: ${rawGame}`] }
    if (game === 'stardew' || game === 'rimworld') {
      const stack = stacks[game]
      const res = await stack.down()
      return { ...res, game, updatedAt: new Date().toISOString() }
    }
    if (inflight.has(game))
      return { ok: false, game, busy: true, log: ['[wait] 已有 game_up/game_down 正在执行，请稍后重试。'] }

    inflight.set(game, Date.now())
    const t0 = Date.now()
    const out = []
    const steps = {}
    try {
      /* 1) 执行器 */
      const stopRes = stopExecutor ? stopExecutor('factorio') : { ok: true, message: '未注入 stopExecutor（跳过）' }
      out.push(`[${stopRes?.ok === false ? 'fail' : 'ok'}] 1/3 执行器: ${stopRes?.message || '已请求停止'}`)
      steps.executor = stopRes || { ok: true }

      /* 2) MCP 桥（只认 factorio-mcp-http.mjs 的 node 进程 + 它的 factorio-mcp.exe 子进程） */
      const procs = await listProcesses()
      const bridges = procs.filter(p => /node\.exe$/i.test(p.name) && /factorio-mcp-http\.mjs/.test(p.cmd))
      const killedBridges = []
      if (!bridges.length) {
        out.push('[ok] 2/3 MCP 桥: 未发现 factorio-mcp-http 进程（本来就没跑）')
      }
      for (const b of bridges) {
        const children = procs.filter(p => p.ppid === b.pid && /factorio-mcp\.exe$/i.test(p.name))
        for (const c of children) {
          const okc = await killPid(c.pid)
          killedBridges.push({ pid: c.pid, role: 'factorio-mcp.exe child', ok: okc })
          out.push(`[${okc ? 'ok' : 'fail'}] 2/3 MCP 桥: 停子进程 factorio-mcp.exe PID=${c.pid}`)
        }
        const okb = await killPid(b.pid)
        killedBridges.push({ pid: b.pid, role: 'node factorio-mcp-http', ok: okb })
        out.push(`[${okb ? 'ok' : 'fail'}] 2/3 MCP 桥: 停桥进程 node PID=${b.pid} (${path.basename(String(b.cmd)).slice(0, 80)})`)
      }
      steps.bridge = { killed: killedBridges }

      /* 3) 服务端（只认命令行含 test-llmplay 的 Factorio.exe，绝不按名字误杀） */
      const procs2 = await listProcesses()
      const servers = procs2.filter(p => /Factorio\.exe$/i.test(p.name) && /test-llmplay/i.test(p.cmd))
      const killedServers = []
      if (!servers.length) {
        out.push('[ok] 3/3 服务端: 未发现 test-llmplay 的 Factorio.exe（本来就没跑）')
      }
      for (const s of servers) {
        const oks = await killPid(s.pid)
        killedServers.push({ pid: s.pid, ok: oks })
        out.push(`[${oks ? 'ok' : 'fail'}] 3/3 服务端: 停 Factorio.exe PID=${s.pid}`)
      }
      steps.server = { killed: killedServers }

      /* 4) 等端口释放 + 确认进程消失 */
      const w = await waitFor(async () => {
        const [rcon, udp, procs3] = await Promise.all([
          tcpOpen(27017, 600), udpOwner(34197), listProcesses(),
        ])
        const b2 = procs3.filter(p => /node\.exe$/i.test(p.name) && /factorio-mcp-http\.mjs/.test(p.cmd))
        const s2 = procs3.filter(p => /Factorio\.exe$/i.test(p.name) && /test-llmplay/i.test(p.cmd))
        const ok = !rcon && !udp.bound && !b2.length && !s2.length
        return {
          ok,
          detail: `${ok ? '端口已释放' : `残余: RCON=${rcon ? 'OPEN' : 'closed'} UDP34197=${udp.bound ? 'bound' : 'free'} 桥进程=${b2.length} 服务端=${s2.length}`}`,
        }
      }, 30000, 1000)
      if (w.ok) {
        out.push(`[ok] 端口与进程: 27017/TCP 已关闭、34197/UDP 已释放、本栈进程已清空（耗时 ${(w.waitedMs / 1000).toFixed(1)}s）`)
      }
      else {
        out.push(`[fail] 端口与进程: 30s 内未完全释放 —— ${w.lastDetail}`)
        const tail = await listProcesses()
        const leftovers = tail.filter(p => (/node\.exe$/i.test(p.name) && /factorio-mcp-http\.mjs/.test(p.cmd)) || (/Factorio\.exe$/i.test(p.name) && /test-llmplay/i.test(p.cmd)))
        for (const l of leftovers) out.push(`      | 残留 PID=${l.pid} ${l.name} ${l.cmd.slice(0, 160)}`)
        steps.cleanup = { ok: false, detail: w.lastDetail, leftovers: leftovers.map(l => ({ pid: l.pid, name: l.name, cmd: l.cmd.slice(0, 200) })) }
        return { ok: false, game, implemented: true, elapsedMs: Date.now() - t0, steps, log: out, status: await status(), failedStep: 'cleanup', error: w.lastDetail }
      }

      out.push(`[ok] factorio 游戏栈已停止（执行器 + MCP 桥 + 服务端），且未触碰 AIRI/OpenCode 及其它游戏进程。`)
      return { ok: true, game, implemented: true, elapsedMs: Date.now() - t0, steps, log: out, status: await status() }
    }
    catch (e) {
      out.push(`[fail] game_down 异常: ${String(e?.stack || e?.message || e)}`)
      return { ok: false, game, implemented: true, elapsedMs: Date.now() - t0, steps, log: out, error: String(e?.message || e), status: await status() }
    }
    finally {
      inflight.delete(game)
    }
  }

  return { status, up, down, GAME_IDS, GAME_NAMES }
}
