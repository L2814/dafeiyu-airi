// Embedded opencode HTTP server (阶段 0 影子并行用).
//
// `@opencode/server` 2.3.2 自带 `ServerProcess.start`，可以在 Node 进程内以库方式
// 起一个完整的 opcode server（HTTP + SSE + SQLite），不再依赖 SDK 的 `OpenCode.create`。
// 这条路径的意义：事件变成真实的服务端事件（session.execution.succeeded 等），
// 不需要 waitForQuiet/settleTurnText 这种启发式补丁。
//
// E:\airi 内禁止 pnpm install，所以依赖用绝对路径解析（resolveOcDep），
// 解析失败给出可操作的错误信息，由上层回落 sdk 引擎。
import { existsSync, mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// opencode 2.3.2 的包根目录（含 @opencode/* 与 effect）。可用 AIRI_OC_ROOT 覆盖。
const DEFAULT_OC_PKG_ROOT = 'C:\\tmp\\oc-engine\\2.3.2\\node_modules'
const OC_VERSION = '2.3.2'
const MIN_NODE_MAJOR = 22

function ocPkgRoot() {
  const fromEnv = String(process.env.AIRI_OC_ROOT || '').trim()
  return fromEnv || DEFAULT_OC_PKG_ROOT
}

/**
 * 解析 opencode 依赖的绝对路径。所有 opencode/effect 的 import 都必须经过这里，
 * 这样依赖缺失时只会在一个地方炸，并带着明确的修复提示。
 * @param {string} spec 形如 `@opencode/server/dist/process.js` 或 `effect/dist/index.js`
 */
export function resolveOcDep(spec) {
  const root = ocPkgRoot()
  const abs = join(root, ...String(spec).split('/'))
  if (!existsSync(abs)) {
    throw new Error(
      `[oc-server] 找不到 opencode 依赖 "${spec}": ${abs}`
      + `（需要 opencode ${OC_VERSION} 的 node_modules 目录，可用 AIRI_OC_ROOT 覆盖；当前 AIRI_OC_ROOT="${process.env.AIRI_OC_ROOT || ''}"）`,
    )
  }
  return abs
}

async function loadOcDep(spec) {
  const abs = resolveOcDep(spec)
  try {
    return await import(pathToFileURL(abs).href)
  }
  catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`[oc-server] 加载 ${spec} 失败: ${abs} | node=${process.versions.node} | ${message}`)
  }
}

function assertNodeVersion() {
  const major = Number(String(process.versions.node).split('.')[0])
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    throw new Error(
      `[oc-server] opencode ${OC_VERSION} 需要 Node >= ${MIN_NODE_MAJOR}，当前 ${process.versions.node}；`
      + '请用 Node 24 启动（AIRI_OC_NODE 指向 node24 的可执行文件）',
    )
  }
}

/**
 * 在进程内启动 opcode HTTP server。
 * 只绑 127.0.0.1；SQLite 落在 dataDir/opencode-server.db；关掉 filewatcher（否则
 * 关停后 watcher 事件会让进程不退出）。
 *
 * @param {object} opts
 * @param {number} [opts.port]
 * @param {string} opts.dataDir
 * @param {string} [opts.workspaceDir] opencode 的 config.directory / 默认 location
 * @param {string} [opts.password] 缺省 32 位 hex 随机串
 * @returns {Promise<{url:string,port:number,hostname:string,password:string,authHeader:string,dbPath:string,nodeVersion:string,ocVersion:string,stop:()=>Promise<void>}>}
 */
export async function startServer(opts = {}) {
  const { dataDir, workspaceDir } = opts
  if (!dataDir)
    throw new Error('[oc-server] startServer 需要 dataDir')
  assertNodeVersion()

  const hostname = opts.hostname || '127.0.0.1'
  const password = opts.password || randomBytes(16).toString('hex')
  if (String(password).length < 8)
    throw new Error('[oc-server] password 太短')
  const requestedPort = Number(opts.port || 0)

  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(dataDir, 'opencode-server.db')

  const { Effect, Exit, Scope } = await loadOcDep('effect/dist/index.js')
  const { start } = await loadOcDep('@opencode/server/dist/process.js')
  if (typeof start !== 'function')
    throw new Error('[oc-server] @opencode/server 未导出 start()')

  const options = {
    app: {
      name: opts.appName || 'airi-headless',
      version: opts.appVersion || 'headless-0.1.0',
    },
    hostname,
    port: requestedPort || undefined,
    password,
    database: { path: dbPath },
    fs: { filewatcher: false },
  }
  if (workspaceDir)
    options.config = { directory: workspaceDir }

  const scope = Scope.makeUnsafe('sequential')
  let server
  try {
    server = await Effect.runPromise(Scope.provide(scope)(start(options)))
  }
  catch (err) {
    await Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => {})
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`[oc-server] ServerProcess.start 失败 (node=${process.versions.node}): ${message}`)
  }

  const boundPort = Number(server?.address?.port ?? requestedPort)
  if (!boundPort)
    throw new Error('[oc-server] ServerProcess 未返回监听端口')

  let stopped = false
  const handle = {
    url: `http://${hostname}:${boundPort}`,
    port: boundPort,
    hostname,
    password,
    authHeader: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
    dbPath,
    nodeVersion: process.versions.node,
    ocVersion: OC_VERSION,
    async stop() {
      if (stopped) return
      stopped = true
      // 不要 await server.shutdown：它是 Latch.await，没人会 open。
      // 关掉我们持有的 Scope 就会关掉 listener / 子 fiber（filewatcher 已关）。
      try {
        await Effect.runPromise(Scope.close(scope, Exit.void))
      }
      catch (err) {
        console.warn(`[oc-server] 关闭 scope 出错: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  }
  if (!existsSync(dbPath))
    console.warn(`[oc-server] 会话库未落盘: ${dbPath}`)
  return handle
}

/** `startServer` 的语义化别名，便于调用方按 `startServer/stopServer` 成对使用。 */
export async function stopServer(handle) {
  if (handle && typeof handle.stop === 'function')
    await handle.stop()
}
