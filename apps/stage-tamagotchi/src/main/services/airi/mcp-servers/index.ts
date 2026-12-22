import type { createContext } from '@moeru/eventa/adapters/electron/main'

import type {
  ElectronMcpApplyResult,
  ElectronMcpCallToolPayload,
  ElectronMcpCallToolResult,
  ElectronMcpConfigFile,
  ElectronMcpConfigText,
  ElectronMcpRuntimeStatus,
  ElectronMcpServerConfig,
  ElectronMcpServerRuntimeStatus,
  ElectronMcpTestPayload,
  ElectronMcpTestResult,
  ElectronMcpToolDescriptor,
  ElectronStardewLaunchResult,
} from '../../../../shared/eventa'

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { app, shell } from 'electron'

import {
  electronMcpApplyAndRestart,
  electronMcpCallTool,
  electronMcpGetRuntimeStatus,
  electronMcpListTools,
  electronMcpOpenConfigFile,
  electronMcpReadConfigText,
  electronMcpTestServer,
  electronMcpWriteConfigText,
  electronStardewLaunch,
} from '../../../../shared/eventa'
import { isHttpServerConfig, parseElectronMcpConfigText } from '../../../../shared/mcp-config'
import { onAppBeforeQuit } from '../../../libs/bootkit/lifecycle'

/** A transport that the MCP client can drive. Both kinds expose `close`. */
type McpTransport = StdioClientTransport | StreamableHTTPClientTransport

interface McpServerSession {
  client: Client
  transport: McpTransport
  config: ElectronMcpServerConfig
}

export interface McpManager {
  ensureConfigFile: () => Promise<{ path: string }>
  openConfigFile: () => Promise<{ path: string }>
  applyAndRestart: () => Promise<ElectronMcpApplyResult>
  /** Returns the complete active-server catalog. Any discovery failure rejects with server names and reasons. */
  listTools: () => Promise<ElectronMcpToolDescriptor[]>
  callTool: (payload: ElectronMcpCallToolPayload) => Promise<ElectronMcpCallToolResult>
  stopAll: () => Promise<void>
  getRuntimeStatus: () => ElectronMcpRuntimeStatus
  readConfigText: () => Promise<ElectronMcpConfigText>
  writeConfigText: (text: string) => Promise<ElectronMcpConfigText>
  testServer: (payload: ElectronMcpTestPayload) => Promise<ElectronMcpTestResult>
}

const defaultMcpConfig: ElectronMcpConfigFile = {
  mcpServers: {},
}
const toolNameSeparator = '::'
const mcpRequestTimeoutMsec = 10_000
const mcpRequestMaxTotalTimeoutMsec = 15_000
const mcpTestStderrMaxChars = 16_000

function stringifyError(error: unknown) {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}

function getConfigPath() {
  return join(app.getPath('userData'), 'mcp.json')
}

function parseQualifiedToolName(name: string) {
  const separatorIndex = name.indexOf(toolNameSeparator)
  if (separatorIndex <= 0 || separatorIndex === name.length - toolNameSeparator.length) {
    throw new Error(`invalid qualified tool name: ${name}`)
  }

  return {
    serverName: name.slice(0, separatorIndex),
    toolName: name.slice(separatorIndex + toolNameSeparator.length),
  }
}

function resolveFallbackToolName(toolName: string): string | undefined {
  const normalizedTransportPrefix = toolName
    .replace(/^\.(?:stdio|stdo)::/, '')
    .replace(/^(?:stdio|stdo)::/, '')
  if (normalizedTransportPrefix !== toolName) {
    return normalizedTransportPrefix
  }

  const lastSeparatorIndex = toolName.lastIndexOf(toolNameSeparator)
  if (lastSeparatorIndex <= 0 || lastSeparatorIndex === toolName.length - toolNameSeparator.length) {
    return undefined
  }

  return toolName.slice(lastSeparatorIndex + toolNameSeparator.length)
}

async function closeSession(session: McpServerSession) {
  try {
    await session.client.close()
  }
  catch {
    await session.transport.close()
  }
}

/**
 * Creates the transport for one server configuration.
 *
 * Use when:
 * - Starting a server from `mcp.json` or from a connection test
 *
 * Expects:
 * - `config` already passed the MCP config schema
 *
 * Returns:
 * - A stdio transport that spawns `config.command`, or a streamable HTTP
 *   transport that reaches `config.url` and sends `config.headers` on every request
 */
function createTransport(config: ElectronMcpServerConfig): McpTransport {
  if (isHttpServerConfig(config)) {
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers: config.headers },
    })
  }

  return new StdioClientTransport({
    command: config.command,
    args: config.args ?? [],
    env: config.env,
    cwd: config.cwd,
    stderr: 'pipe',
  })
}

/**
 * Connects an MCP client with a hard deadline. `Client.connect` waits on the server's
 * initialize reply with no timeout of its own; a stalled server would otherwise block
 * the caller indefinitely. On expiry the transport is closed and the connect rejects.
 */
function connectWithTimeout(client: Client, transport: McpTransport, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      void transport.close().catch(() => {})
      reject(new Error(`MCP connect timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    client.connect(transport).then(
      () => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        resolve()
      },
      (error) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * Builds the runtime status row for one server.
 *
 * Use when:
 * - Recording that a server started, stopped, or failed
 *
 * Expects:
 * - `config` already passed the MCP config schema
 * - `options.pid` is known for stdio servers only
 *
 * Returns:
 * - A status that reports a process for stdio servers and an endpoint for HTTP servers
 */
function describeRuntime(
  name: string,
  config: ElectronMcpServerConfig,
  state: ElectronMcpServerRuntimeStatus['state'],
  options: { pid?: number | null, lastError?: string } = {},
): ElectronMcpServerRuntimeStatus {
  const lastError = options.lastError === undefined ? {} : { lastError: options.lastError }

  if (isHttpServerConfig(config)) {
    return { name, state, transport: 'http', url: config.url, ...lastError }
  }

  return {
    name,
    state,
    transport: 'stdio',
    command: config.command,
    args: config.args ?? [],
    pid: options.pid ?? null,
    ...lastError,
  }
}

/**
 * Owns MCP sessions and runtime status in the main process.
 * `applyAndRestart` replaces the sessions from disk. `stopAll` closes them.
 * Discovery returns a complete catalog or rejects with all server failures.
 */
export function createMcpManager(): McpManager {
  const log = useLogg('main/mcp').useGlobalConfig()
  const sessions = new Map<string, McpServerSession>()
  const runtimeStatuses = new Map<string, ElectronMcpServerRuntimeStatus>()
  let updatedAt = Date.now()

  // Stdio MCP servers are child processes that can exit unexpectedly (e.g. the
  // stardew-play worker's pipe closes mid-session). Without auto-restart the server
  // stays "Not connected" and play stops until a manual relaunch. Track intentional
  // stops so we only resurrect *unexpected* exits, with backoff + a retry ceiling.
  let stoppingAll = false
  const restartTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const restartHealthyTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const restartCounts = new Map<string, number>()
  const MAX_AUTO_RESTARTS = 8

  const setRuntimeStatus = (status: ElectronMcpServerRuntimeStatus) => {
    runtimeStatuses.set(status.name, status)
    updatedAt = Date.now()
  }

  const ensureConfigFile = async () => {
    const path = getConfigPath()
    await mkdir(app.getPath('userData'), { recursive: true })

    try {
      await readFile(path, 'utf-8')
    }
    catch {
      await writeFile(path, `${JSON.stringify(defaultMcpConfig, null, 2)}\n`)
    }

    return { path }
  }

  const openConfigFile = async () => {
    const { path } = await ensureConfigFile()
    shell.showItemInFolder(path)
    return { path }
  }

  const readConfigFile = async (path: string): Promise<ElectronMcpConfigFile> => {
    const raw = await readFile(path, 'utf-8')
    return parseElectronMcpConfigText(raw)
  }

  const stopAll = async () => {
    stoppingAll = true
    for (const timer of restartTimers.values()) clearTimeout(timer)
    restartTimers.clear()
    for (const timer of restartHealthyTimers.values()) clearTimeout(timer)
    restartHealthyTimers.clear()
    const entries = [...sessions.entries()]
    for (const [name, session] of entries) {
      await closeSession(session)
      setRuntimeStatus(describeRuntime(name, session.config, 'stopped'))
      sessions.delete(name)
    }
    stoppingAll = false
  }

  // Resurrect a stdio server whose child process exited on its own. Skips intentional
  // stops (stopAll) and servers already replaced by a newer session; backs off and gives
  // up after MAX_AUTO_RESTARTS so a permanently-broken server cannot loop forever.
  const scheduleAutoRestart = (name: string, config: ElectronMcpServerConfig, transport: McpTransport) => {
    if (stoppingAll || isHttpServerConfig(config))
      return
    const current = sessions.get(name)
    if (!current || current.transport !== transport)
      return
    const count = (restartCounts.get(name) ?? 0) + 1
    restartCounts.set(name, count)
    if (count > MAX_AUTO_RESTARTS) {
      log.withFields({ serverName: name }).warn(`auto-restart gave up after ${MAX_AUTO_RESTARTS} unexpected exits`)
      setRuntimeStatus(describeRuntime(name, config, 'error', { lastError: 'process kept exiting; auto-restart gave up' }))
      return
    }
    const delay = Math.min(30_000, 1000 * 2 ** (count - 1))
    log.withFields({ serverName: name }).warn(`stdio process exited unexpectedly; auto-restart #${count} in ${delay}ms`)
    setRuntimeStatus(describeRuntime(name, config, 'stopped', { lastError: 'process exited; auto-restarting' }))
    const timer = setTimeout(() => {
      restartTimers.delete(name)
      if (stoppingAll)
        return
      const still = sessions.get(name)
      if (still && still.transport !== transport)
        return
      sessions.delete(name)
      startServer(name, config).then(() => {
        const healthy = setTimeout(() => {
          restartCounts.delete(name)
          restartHealthyTimers.delete(name)
        }, 60_000)
        restartHealthyTimers.set(name, healthy)
      }).catch((error) => {
        log.withFields({ serverName: name }).warn(`auto-restart failed: ${stringifyError(error)}`)
        setRuntimeStatus(describeRuntime(name, config, 'error', { lastError: stringifyError(error) }))
      })
    }, delay)
    restartTimers.set(name, timer)
  }

  const startServer = async (name: string, config: ElectronMcpServerConfig) => {
    const transport = createTransport(config)
    const client = new Client({
      name: `proj-airi:stage-tamagotchi:mcp:${name}`,
      version: app.getVersion(),
    })

    try {
      // The MCP initialize handshake has no built-in deadline. A game-hosted server
      // (Stardew mod) can stall it while the game main thread is busy loading a save,
      // which would hang applyAndRestart — and the chat turn that triggered it — forever.
      // Bound the connect so a slow server fails fast instead of blocking the turn.
      await connectWithTimeout(client, transport, 20_000)
      if (transport instanceof StdioClientTransport) {
        transport.stderr?.on('data', (data) => {
          const text = data.toString('utf-8').trim()
          if (text) {
            log.withFields({ serverName: name }).warn(text)
          }
        })
        // Chain (not replace) the client's own close handler so the Client still learns
        // the connection closed, then trigger auto-restart for unexpected exits.
        const clientOnClose = transport.onclose
        transport.onclose = () => {
          clientOnClose?.()
          scheduleAutoRestart(name, config, transport)
        }
      }
      sessions.set(name, { client, transport, config })
      setRuntimeStatus(describeRuntime(name, config, 'running', {
        pid: transport instanceof StdioClientTransport ? transport.pid : null,
      }))
    }
    catch (error) {
      await transport.close().catch(() => {})
      throw error
    }
  }

  const applyAndRestart = async (): Promise<ElectronMcpApplyResult> => {
    const { path } = await ensureConfigFile()
    const config = await readConfigFile(path)

    await stopAll()
    runtimeStatuses.clear()

    const result: ElectronMcpApplyResult = {
      path,
      started: [],
      failed: [],
      skipped: [],
    }

    for (const [name, server] of Object.entries(config.mcpServers)) {
      if (server.enabled === false) {
        result.skipped.push({ name, reason: 'disabled' })
        setRuntimeStatus(describeRuntime(name, server, 'stopped'))
        continue
      }

      try {
        await startServer(name, server)
        result.started.push({ name })
      }
      catch (error) {
        const message = stringifyError(error)
        result.failed.push({ name, error: message })
        setRuntimeStatus(describeRuntime(name, server, 'error', { lastError: message }))
      }
    }

    updatedAt = Date.now()

    return result
  }

  const listTools = async (): Promise<ElectronMcpToolDescriptor[]> => {
    const entries = [...sessions.entries()].sort(([left], [right]) => left.localeCompare(right))
    const listResult = await Promise.allSettled(entries.map(async ([serverName, session]) => {
      const response = await session.client.listTools(undefined, {
        timeout: mcpRequestTimeoutMsec,
        maxTotalTimeout: mcpRequestMaxTotalTimeoutMsec,
      })
      return response.tools.map<ElectronMcpToolDescriptor>(item => ({
        serverName,
        name: `${serverName}${toolNameSeparator}${item.name}`,
        toolName: item.name,
        description: item.description,
        inputSchema: item.inputSchema,
      }))
    }))
    const tools: ElectronMcpToolDescriptor[] = []
    const failures: Error[] = []

    // Each result matches the sorted session snapshot. A partial catalog must
    // not report successful discovery while a server's tools remain unknown.
    for (const [index, result] of listResult.entries()) {
      if (result.status === 'fulfilled') {
        tools.push(...result.value)
        continue
      }

      const [serverName] = entries[index]
      log.withFields({ serverName }).withError(result.reason).warn('failed to list tools from mcp server')
      failures.push(new Error(`MCP server "${serverName}": ${errorMessageFrom(result.reason) ?? 'Unknown error.'}`, { cause: result.reason }))
    }

    if (failures.length > 0)
      throw new AggregateError(failures, failures.map(error => error.message).join('\n'))

    return tools
  }

  const callTool = async (payload: ElectronMcpCallToolPayload): Promise<ElectronMcpCallToolResult> => {
    const { serverName, toolName } = parseQualifiedToolName(payload.name)
    const session = sessions.get(serverName)
    if (!session) {
      throw new Error(`mcp server is not running: ${serverName}`)
    }

    let result
    try {
      result = await session.client.callTool({
        name: toolName,
        arguments: payload.arguments ?? {},
      }, undefined, {
        timeout: mcpRequestTimeoutMsec,
        maxTotalTimeout: mcpRequestMaxTotalTimeoutMsec,
      })
    }
    catch (error) {
      const fallbackToolName = resolveFallbackToolName(toolName)
      if (!fallbackToolName || fallbackToolName === toolName) {
        throw error
      }

      log.withFields({
        serverName,
        requestedToolName: toolName,
        fallbackToolName,
      }).warn('retrying mcp tool call with normalized tool name')

      result = await session.client.callTool({
        name: fallbackToolName,
        arguments: payload.arguments ?? {},
      }, undefined, {
        timeout: mcpRequestTimeoutMsec,
        maxTotalTimeout: mcpRequestMaxTotalTimeoutMsec,
      })
    }

    const normalized: ElectronMcpCallToolResult = {}
    if ('content' in result && Array.isArray(result.content)) {
      normalized.content = result.content as Array<Record<string, unknown>>
    }
    if ('structuredContent' in result && result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)) {
      normalized.structuredContent = result.structuredContent as Record<string, unknown>
    }
    if ('isError' in result && typeof result.isError === 'boolean') {
      normalized.isError = result.isError
    }
    if ('toolResult' in result) {
      normalized.toolResult = result.toolResult
    }

    return normalized
  }

  const getRuntimeStatus = (): ElectronMcpRuntimeStatus => {
    return {
      path: getConfigPath(),
      servers: [...runtimeStatuses.values()].sort((left, right) => left.name.localeCompare(right.name)),
      updatedAt,
    }
  }

  const readConfigText = async (): Promise<ElectronMcpConfigText> => {
    const { path } = await ensureConfigFile()
    const text = await readFile(path, 'utf-8')
    return { path, text }
  }

  const writeConfigText = async (text: string): Promise<ElectronMcpConfigText> => {
    const { path } = await ensureConfigFile()
    const validated = parseElectronMcpConfigText(text)
    const normalized = `${JSON.stringify(validated, null, 2)}\n`
    await writeFile(path, normalized)
    return { path, text: normalized }
  }

  const testServer = async (payload: ElectronMcpTestPayload): Promise<ElectronMcpTestResult> => {
    const startedAt = Date.now()
    let transport: McpTransport | null = null
    let client: Client | null = null
    const stderrChunks: string[] = []

    const withDeadline = <V>(promise: Promise<V>, ms: number, label: string): Promise<V> => {
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      })
      return Promise.race([promise, timeout]).finally(() => {
        if (timer)
          clearTimeout(timer)
      })
    }

    try {
      transport = createTransport(payload.config)
      client = new Client({
        name: `proj-airi:stage-tamagotchi:mcp:test:${payload.name}`,
        version: app.getVersion(),
      })

      if (transport instanceof StdioClientTransport) {
        transport.stderr?.on('data', (data) => {
          const text = data.toString('utf-8')
          if (text)
            stderrChunks.push(text)
        })
      }

      await withDeadline(client.connect(transport), mcpRequestMaxTotalTimeoutMsec, 'connect')

      const response = await client.listTools(undefined, {
        timeout: mcpRequestTimeoutMsec,
        maxTotalTimeout: mcpRequestMaxTotalTimeoutMsec,
      })

      if (stderrChunks.length > 0) {
        log.withFields({ serverName: payload.name }).debug(stderrChunks.join('').trim())
      }

      return {
        ok: true,
        tools: response.tools.map(tool => tool.name),
        durationMs: Date.now() - startedAt,
      }
    }
    catch (error) {
      const message = stringifyError(error)
      // Keep only the tail so a noisy failed server cannot flood the settings UI.
      const stderr = stderrChunks.join('').trim().slice(-mcpTestStderrMaxChars)
      return {
        ok: false,
        error: stderr ? `${message}\n\n${stderr}` : message,
        durationMs: Date.now() - startedAt,
      }
    }
    finally {
      if (client) {
        await client.close().catch(() => {})
      }
      if (transport) {
        await transport.close().catch(() => {})
      }
    }
  }

  return {
    ensureConfigFile,
    openConfigFile,
    applyAndRestart,
    listTools,
    callTool,
    stopAll,
    getRuntimeStatus,
    readConfigText,
    writeConfigText,
    testServer,
  }
}

export async function setupMcpManager() {
  const log = useLogg('main/mcp').useGlobalConfig()
  const manager = createMcpManager()

  onAppBeforeQuit(async () => {
    await manager.stopAll()
  })

  await manager.ensureConfigFile()

  try {
    await manager.applyAndRestart()
  }
  catch (error) {
    log.withError(error).warn('failed to apply mcp stdio config during startup')
  }

  return manager
}

const STARDEW_DEFAULT_EXE = 'E:\\Steam\\steamapps\\common\\Stardew Valley\\StardewModdingAPI.exe'
const STARDEW_MCP_PORT = 18080
const STARDEW_SERVER_NAME = 'stardew'

function stardewExePath(): string {
  return process.env.AIRI_STARDEW_EXE?.trim() || STARDEW_DEFAULT_EXE
}

/** True when something is already accepting TCP connections on the local MCP port. */
function isPortListening(port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    const done = (ok: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isPortListening(port))
      return true
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return false
}

/**
 * Launch Stardew Valley (SMAPI) if it is not already up, wait for the BlindWhaleFarmer
 * mod's local MCP port, then reconnect the MCP bridge so its tools become callable.
 * The mod hosts the MCP server from mod load (before a save is opened), so the port
 * comes up at the title screen; world tools still ask the player to load a save.
 */
async function launchStardew(manager: McpManager): Promise<ElectronStardewLaunchResult> {
  const log = useLogg('main/stardew').useGlobalConfig()
  const port = STARDEW_MCP_PORT
  const exe = stardewExePath()
  const t0 = Date.now()
  const stamp = () => `+${Date.now() - t0}ms`
  try {
    log.log(`launchStardew start ${stamp()}`)
    let alreadyRunning = await isPortListening(port)
    log.withFields({ alreadyRunning }).log(`port check ${stamp()}`)
    let launched = false
    if (!alreadyRunning) {
      if (!existsSync(exe)) {
        return { ok: false, launched: false, alreadyRunning: false, mcpReady: false, port, error: `找不到星露谷启动器：${exe}（可用环境变量 AIRI_STARDEW_EXE 指定路径）` }
      }
      // SMAPI is a console-subsystem .NET app: a bare detached spawn (DETACHED_PROCESS,
      // no console) crashes it instantly with 0xE0434352. `cmd /c start` goes through
      // ShellExecute, which allocates the console the game needs, then returns at once
      // while the game keeps running on its own.
      const child = spawn('cmd.exe', ['/c', 'start', '', exe], { cwd: dirname(exe), detached: true, stdio: 'ignore', windowsHide: true })
      child.unref()
      launched = true
      log.withFields({ exe }).log('launched Stardew Valley (SMAPI)')
      const ready = await waitForPort(port, 90_000)
      if (!ready) {
        return { ok: false, launched: true, alreadyRunning: false, mcpReady: false, port, error: '游戏已启动，但 90 秒内 MCP 端口 18080 未就绪（确认 SMAPI 与 BlindWhaleFarmer mod 已加载）' }
      }
      alreadyRunning = true
    }
    log.log(`applyAndRestart begin ${stamp()}`)
    await manager.applyAndRestart()
    log.log(`applyAndRestart done ${stamp()}`)
    const status = manager.getRuntimeStatus()
    const mcpReady = status.servers.some(server => server.name === STARDEW_SERVER_NAME && server.state === 'running')
    log.withFields({ mcpReady }).log(`launchStardew complete ${stamp()}`)
    return { ok: true, launched, alreadyRunning, mcpReady, port }
  }
  catch (error) {
    return { ok: false, launched: false, alreadyRunning: false, mcpReady: false, port, error: errorMessageFrom(error) }
  }
}

export function createMcpServersService(params: { context: ReturnType<typeof createContext>['context'], manager: McpManager }) {
  defineInvokeHandler(params.context, electronMcpOpenConfigFile, async () => {
    return params.manager.openConfigFile()
  })

  defineInvokeHandler(params.context, electronMcpApplyAndRestart, async () => {
    return params.manager.applyAndRestart()
  })

  defineInvokeHandler(params.context, electronMcpGetRuntimeStatus, async () => {
    return params.manager.getRuntimeStatus()
  })

  defineInvokeHandler(params.context, electronMcpListTools, async () => {
    return params.manager.listTools()
  })

  defineInvokeHandler(params.context, electronMcpCallTool, async (payload) => {
    return params.manager.callTool(payload)
  })

  defineInvokeHandler(params.context, electronMcpReadConfigText, async () => {
    return params.manager.readConfigText()
  })

  defineInvokeHandler(params.context, electronMcpWriteConfigText, async (payload) => {
    return params.manager.writeConfigText(payload.text)
  })

  defineInvokeHandler(params.context, electronMcpTestServer, async (payload) => {
    return params.manager.testServer(payload)
  })

  defineInvokeHandler(params.context, electronStardewLaunch, async () => {
    return launchStardew(params.manager)
  })
}
