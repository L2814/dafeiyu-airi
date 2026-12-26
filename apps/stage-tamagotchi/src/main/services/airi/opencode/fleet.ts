import type { ChildProcess } from 'node:child_process'

import type { AgentOpenCodeGameStatus } from '../../../../shared/eventa'

import process from 'node:process'

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { app } from 'electron'

export type ManagedGameId = AgentOpenCodeGameStatus['id']

interface ExecutorSpec {
  id: ManagedGameId
  name: string
  port: number
  scriptRelPath: string
  bugOwner: 'engineer' | 'resident-1' | 'resident-2' | 'antigravity'
  defaultGoal: string
}

const EXECUTOR_SPECS: ExecutorSpec[] = [
  {
    id: 'stardew',
    name: '星露谷物语',
    port: 18080,
    scriptRelPath: join('resources', 'stardew-play', 'stardew-play.mjs'),
    bugOwner: 'engineer',
    defaultGoal: '继续自主经营农场、照顾作物动物并高效下矿采集。',
  },
  {
    id: 'rimworld',
    name: '环世界 1.6',
    port: 18081,
    scriptRelPath: join('resources', 'rimworld-play', 'rimworld-play.mjs'),
    bugOwner: 'resident-2',
    defaultGoal: '持续经营殖民地，安排小人种植/建造/储存与防卫，保持 1 倍速推进。',
  },
  {
    id: 'factorio',
    name: '异星工厂 2.1',
    port: 18082,
    scriptRelPath: join('resources', 'factorio-play', 'factorio-play.mjs'),
    bugOwner: 'resident-1',
    defaultGoal: '100% 零作弊开荒建厂：挖煤 -> 铁矿贴脸热能矿机直插石炉全自动炼铁 -> 收铁板滚雪球扩建产线。',
  },
  {
    id: 'minecraft',
    name: '我的世界',
    port: 18083,
    scriptRelPath: join('resources', 'minecraft-play', 'minecraft-play.mjs'),
    bugOwner: 'antigravity',
    defaultGoal: '在我的世界里采集生存并积累 Voyager 技能库。',
  },
]

interface ManagedExecutor {
  spec: ExecutorSpec
  proc: ChildProcess | null
  pid?: number
  startedAt?: string
  recentLogs: string[]
  rpcSeq: number
  lastHealthNote: string
}

const TEAM_BUS_DIR = process.env.ENGINEER_COMM_DIR || 'C:\\tmp\\engineer-comm'
const HY4_JOBS_FILE = process.env.HY4_JOBS_PATH || 'C:\\tmp\\hy4-jobs.jsonl'

const fleet = new Map<ManagedGameId, ManagedExecutor>()
for (const spec of EXECUTOR_SPECS) {
  fleet.set(spec.id, {
    spec,
    proc: null,
    recentLogs: [],
    rpcSeq: 0,
    lastHealthNote: '待巡检',
  })
}

let watchdogEnabled = true
let watchdogTimer: ReturnType<typeof setInterval> | null = null
let lastWatchdogAt = ''
let lastWatchdogSummary = 'AIRI 自动巡检哨兵已待命（每 90 秒自动盯梢各游戏并向 antigravity / DSH 上报问题）'
const lastAlertAt = new Map<string, number>()

function resolveAppRoot(): string {
  const candidates = [
    process.cwd(),
    app.getAppPath(),
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'),
    'C:\\Users\\PC\\AppData\\Local\\Temp\\ref\\airi\\apps\\stage-tamagotchi',
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'resources', 'game-core', 'game-core.mjs')))
      return dir
  }
  return 'C:\\Users\\PC\\AppData\\Local\\Temp\\ref\\airi\\apps\\stage-tamagotchi'
}

function readGatewayEnv(): Record<string, string> {
  const envOut: Record<string, string> = {}
  try {
    const mcpPath = join(app.getPath('userData'), 'mcp.json')
    if (existsSync(mcpPath)) {
      const parsed = JSON.parse(readFileSync(mcpPath, 'utf8')) as {
        mcpServers?: Record<string, { env?: Record<string, string> }>
      }
      const srcEnv = parsed?.mcpServers?.['stardew-play']?.env
        ?? parsed?.mcpServers?.['helper-agent']?.env
        ?? {}
      for (const [k, v] of Object.entries(srcEnv)) {
        if (typeof v === 'string' && v.trim())
          envOut[k] = v
      }
    }
  }
  catch {}
  if (!envOut.DEEPSEEK_API_BASE)
    envOut.DEEPSEEK_API_BASE = 'http://127.0.0.1:7863/v1'
  envOut.GAME_PLAY_MODEL = 'hy4flash-free'
  envOut.STARDEW_PLAY_MODEL = 'hy4flash-free'
  return envOut
}

function pushLog(entry: ManagedExecutor, line: string) {
  const clean = line.replace(/\r/g, '').trim()
  if (!clean)
    return
  const stamped = `[${new Date().toTimeString().slice(0, 8)}] ${clean.slice(0, 180)}`
  entry.recentLogs.push(stamped)
  if (entry.recentLogs.length > 16)
    entry.recentLogs.splice(0, entry.recentLogs.length - 16)
}

function sendRpc(entry: ManagedExecutor, method: string, params: Record<string, unknown> = {}) {
  if (!entry.proc?.stdin || entry.proc.killed)
    return
  const id = ++entry.rpcSeq
  const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params })
  try {
    entry.proc.stdin.write(`${msg}\n`)
  }
  catch {}
}

export function startManagedExecutor(gameId: ManagedGameId, goal?: string): { ok: boolean, message: string, pid?: number } {
  const entry = fleet.get(gameId)
  if (!entry)
    return { ok: false, message: `未知游戏执行器: ${gameId}` }
  if (entry.proc && !entry.proc.killed)
    return { ok: true, message: `${entry.spec.name} 执行器已在 AIRI 麾下运行 (PID=${entry.pid})`, pid: entry.pid }

  const scriptPath = join(resolveAppRoot(), entry.spec.scriptRelPath)
  if (!existsSync(scriptPath))
    return { ok: false, message: `找不到执行器脚本: ${scriptPath}` }

  const child = spawn(process.execPath.endsWith('electron.exe') ? 'node' : process.execPath, [scriptPath], {
    cwd: dirname(scriptPath),
    env: {
      ...process.env,
      ...readGatewayEnv(),
      ENGINEER_COMM_DIR: TEAM_BUS_DIR,
      HY4_JOBS_PATH: HY4_JOBS_FILE,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  entry.proc = child
  entry.pid = child.pid
  entry.startedAt = new Date().toISOString()
  pushLog(entry, `AIRI 已拉起 ${entry.spec.name} 专属执行器 (PID=${child.pid})`)

  child.stdout?.on('data', (chunk: Uint8Array) => {
    const lines = String(chunk).split('\n')
    for (const line of lines) {
      if (line.trim())
        pushLog(entry, line)
    }
  })
  child.stderr?.on('data', (chunk: Uint8Array) => {
    const lines = String(chunk).split('\n')
    for (const line of lines) {
      if (line.trim())
        pushLog(entry, `ERR: ${line}`)
    }
  })
  child.on('exit', (code) => {
    pushLog(entry, `执行器已退出 (code=${code ?? 'null'})`)
    if (entry.proc === child) {
      entry.proc = null
      entry.pid = undefined
    }
  })

  // MCP initialize + start_playing
  setTimeout(() => {
    sendRpc(entry, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'airi-opencode-commander', version: '2.0.0' },
    })
  }, 400)

  setTimeout(() => {
    const toolName = gameId === 'stardew' ? 'play_stardew' : 'start_playing'
    const args = gameId === 'stardew'
      ? { goal: goal || entry.spec.defaultGoal }
      : { goal: goal || entry.spec.defaultGoal }
    sendRpc(entry, 'tools/call', { name: toolName, arguments: args })
    pushLog(entry, `已下发主线指令 -> ${goal || entry.spec.defaultGoal}`)
  }, 1200)

  return { ok: true, message: `已启动 AIRI 麾下 ${entry.spec.name} 执行器 (PID=${child.pid})`, pid: child.pid }
}

export function stopManagedExecutor(gameId: ManagedGameId): { ok: boolean, message: string } {
  const entry = fleet.get(gameId)
  if (!entry)
    return { ok: false, message: `未知游戏执行器: ${gameId}` }
  if (!entry.proc || entry.proc.killed)
    return { ok: true, message: `${entry.spec.name} 执行器当前未运行` }

  try {
    sendRpc(entry, 'tools/call', { name: 'stop_playing', arguments: {} })
  }
  catch {}
  try {
    entry.proc.kill()
  }
  catch {}
  entry.proc = null
  entry.pid = undefined
  pushLog(entry, '已停止执行器')
  return { ok: true, message: `已停止 ${entry.spec.name} 执行器` }
}

function reportWatchdogAlert(alertKey: string, to: string, title: string, detail: string) {
  const now = Date.now()
  const prev = lastAlertAt.get(alertKey) || 0
  if (now - prev < 6 * 60_000)
    return
  lastAlertAt.set(alertKey, now)

  try {
    mkdirSync(TEAM_BUS_DIR, { recursive: true })
    const metaPath = join(TEAM_BUS_DIR, 'meta.json')
    const busPath = join(TEAM_BUS_DIR, 'bus.jsonl')
    let meta = { inboxSeq: 0, outboxSeq: 0, busSeq: 385 }
    if (existsSync(metaPath)) {
      try {
        meta = { ...meta, ...JSON.parse(readFileSync(metaPath, 'utf8')) }
      }
      catch {}
    }
    const busId = ++meta.busSeq
    writeFileSync(metaPath, JSON.stringify(meta), 'utf8')
    const ts = new Date().toISOString()
    appendFileSync(busPath, `${JSON.stringify({
      id: busId,
      ts,
      from: 'airi',
      to,
      category: 'problem',
      message: `【AIRI OpenCode 自动哨兵巡检告警】${title}\n${detail}`,
      context: 'airi-opencode-watchdog',
      inReplyTo: null,
      read: false,
    })}\n`, 'utf8')

    if (to === 'resident-1' || to === 'resident-2' || to === 'engineer') {
      appendFileSync(HY4_JOBS_FILE, `${JSON.stringify({
        id: `j-watchdog-${busId}`,
        createdAt: ts,
        from: 'airi-watchdog',
        to,
        status: 'pending',
        title,
        detail,
      })}\n`, 'utf8')
    }
  }
  catch {}
}

async function callMcpToolBrief(port: number, toolName: string): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: {} } }),
      signal: AbortSignal.timeout(2500),
    })
    if (!res.ok)
      return null
    const data = await res.json() as { result?: { content?: Array<{ text?: string }> } }
    return data?.result?.content?.[0]?.text ?? null
  }
  catch {
    return null
  }
}

export async function probeOneManagedGame(spec: ExecutorSpec): Promise<AgentOpenCodeGameStatus> {
  const entry = fleet.get(spec.id)!
  let online = false
  let summary = '未连接'

  const probeMcp = async (timeoutMs: number) => {
    const mcpRes = await fetch(`http://127.0.0.1:${spec.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (mcpRes.ok) {
      online = true
      summary = 'MCP 服务在线'
    }
  }
  try {
    if (spec.id === 'stardew') {
      await probeMcp(3000)
    }
    else {
      const res = await fetch(`http://127.0.0.1:${spec.port}/health`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) {
        online = true
        summary = (await res.text()).slice(0, 120) || '在线'
      }
      else {
        await probeMcp(2500)
      }
    }
  }
  catch {}

  // Deep live check for RimWorld & Factorio when online
  if (online && spec.id === 'rimworld') {
    const txt = await callMcpToolBrief(spec.port, 'get_colony_state')
    if (txt) {
      try {
        const j = JSON.parse(txt) as { programState?: string, mapId?: string, gameTick?: number, colonists?: unknown[] }
        summary = `${j.programState || '?'} · ${j.mapId || '无地图'} · tick=${j.gameTick ?? 0} · 殖民者=${j.colonists?.length ?? 0}人`
        entry.lastHealthNote = j.programState === 'Playing' ? '实机游玩正常' : `注意：停留在 ${j.programState}`
      }
      catch {}
    }
  }
  else if (online && spec.id === 'factorio') {
    const txt = await callMcpToolBrief(spec.port, 'get_state')
    if (txt) {
      try {
        const j = JSON.parse(txt) as { ok?: boolean, mode?: string, tick?: number, position?: { x: number, y: number }, active_task?: { type?: string, target?: unknown }, inventory?: Record<string, number> }
        if (j.ok) {
          const pos = j.position ? `(${Math.round(j.position.x)},${Math.round(j.position.y)})` : ''
          const coal = j.inventory?.coal ?? 0
          const plate = j.inventory?.['iron-plate'] ?? 0
          summary = `${j.mode} · tick=${j.tick} · 位置${pos} · 煤=${coal} 铁板=${plate} · 任务=${j.active_task?.type || '待命'}`
          entry.lastHealthNote = '零作弊实机运行中'
        }
        else {
          summary = txt.slice(0, 140)
          entry.lastHealthNote = '状态异常，已待上报'
        }
      }
      catch {
        summary = txt.slice(0, 140)
      }
    }
  }
  else if (online && spec.id === 'stardew') {
    entry.lastHealthNote = 'SMAPI MCP 在线'
  }
  else {
    entry.lastHealthNote = '游戏桥接离线'
  }

  return {
    id: spec.id,
    name: spec.name,
    port: spec.port,
    online,
    summary,
    executorRunning: Boolean(entry.proc && !entry.proc.killed),
    executorPid: entry.pid,
    healthNote: entry.lastHealthNote,
    recentLogs: entry.recentLogs.slice(-5),
  }
}

export async function runWatchdogSweep(): Promise<{ games: AgentOpenCodeGameStatus[], summary: string, updatedAt: string }> {
  const games = await Promise.all(EXECUTOR_SPECS.map(spec => probeOneManagedGame(spec)))
  const alerts: string[] = []

  for (const g of games) {
    const spec = EXECUTOR_SPECS.find(s => s.id === g.id)!
    if (g.id === 'rimworld') {
      if (!g.online) {
        alerts.push('环世界桥接(:18081)离线')
        reportWatchdogAlert('rimworld-offline', 'antigravity', '环世界桥接(:18081)离线', 'AIRI 哨兵检测到环世界 MCP :18081 未在线，请排查 rimUIMCP 运行时与可见窗口。')
      }
      else if (!g.summary.includes('Playing')) {
        alerts.push(`环世界未进入实机地图(${g.summary})`)
        reportWatchdogAlert('rimworld-not-playing', 'resident-2', '环世界停留在非游玩态', `当前状态: ${g.summary}，请排查进图与 rimUIMCP 操控宏。`)
      }
    }
    if (g.id === 'factorio') {
      if (!g.online) {
        alerts.push('异星工厂桥接(:18082)离线')
        reportWatchdogAlert('factorio-offline', 'antigravity', '异星工厂桥接(:18082)离线', 'AIRI 哨兵检测到异星工厂 MCP :18082 未在线，请排查 RCON 服务器与桥接。')
      }
      else if (g.summary.includes('Error') || g.summary.includes('Cannot execute')) {
        alerts.push(`异星工厂 Mod 报错(${g.summary.slice(0, 60)})`)
        reportWatchdogAlert('factorio-mod-error', spec.bugOwner, '异星工厂 Lua Mod 运行报错', `get_state 返回异常: ${g.summary}`)
      }
    }
    if (g.id === 'stardew' && !g.online) {
      alerts.push('星露谷(:18080)离线')
      reportWatchdogAlert('stardew-offline', 'engineer', '星露谷 SMAPI MCP(:18080)离线', 'AIRI 哨兵检测到星露谷 :18080 无响应，请排查游戏状态。')
    }
  }

  lastWatchdogAt = new Date().toISOString()
  const onlineNames = games.filter(g => g.online).map(g => g.name).join(' / ') || '无'
  lastWatchdogSummary = alerts.length
    ? `⚠️ 巡检发现 ${alerts.length} 项异常并已自动上报总线：${alerts.join('；')}`
    : `✅ 巡检正常（在线游戏：${onlineNames}），AIRI 持续盯梢中`

  return { games, summary: lastWatchdogSummary, updatedAt: lastWatchdogAt }
}

export function getWatchdogState() {
  return {
    enabled: watchdogEnabled,
    lastAt: lastWatchdogAt,
    summary: lastWatchdogSummary,
  }
}

export function setWatchdogEnabled(enabled: boolean) {
  watchdogEnabled = enabled
  if (watchdogEnabled && !watchdogTimer) {
    watchdogTimer = setInterval(() => {
      if (watchdogEnabled)
        void runWatchdogSweep().catch(() => {})
    }, 90_000)
  }
  else if (!watchdogEnabled && watchdogTimer) {
    clearInterval(watchdogTimer)
    watchdogTimer = null
  }
  return getWatchdogState()
}

export function startWatchdogLoop() {
  setWatchdogEnabled(true)
  setTimeout(() => {
    if (watchdogEnabled)
      void runWatchdogSweep().catch(() => {})
  }, 5_000)
}

export function disposeFleet() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer)
    watchdogTimer = null
  }
  for (const id of fleet.keys())
    stopManagedExecutor(id)
}
