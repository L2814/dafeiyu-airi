import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function probePort(port, timeoutMs = 250) {
  return new Promise((resolvePort) => {
    const sock = connect({ port, host: '127.0.0.1' })
    const timer = setTimeout(() => { sock.destroy(); resolvePort(false) }, timeoutMs)
    sock.once('connect', () => { clearTimeout(timer); sock.destroy(); resolvePort(true) })
    sock.once('error', () => { clearTimeout(timer); sock.destroy(); resolvePort(false) })
  })
}

/**
 * One desktop chat reply is capped at this many output tokens by default.
 * AGENTS.md already tells the model to answer in one or two sentences, but nothing enforced it:
 * the opencode host fell back to the provider default (8192 tokens ≈ 12k characters), and once a
 * long answer was stored in the session it was re-fed next turn and copied as the format example,
 * so replies ratcheted longer every turn (length audit 2026-11-30: 102→384→531→899 汉字).
 * 320 tokens is about 320 汉字 for deepseek-chat, i.e. a generous multi-paragraph ceiling.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 320
export const DEFAULT_MAX_CONTEXT_TOKENS = 64000
export const DEFAULT_WORKER_CONTEXT_TOKENS = 96000
export const DEFAULT_SESSION_MAX_TURNS = 24
export const DEFAULT_SESSION_IDLE_ROTATE_MINUTES = 45
/**
 * Token ceiling that triggers a sawtooth session rotation.
 *
 * It used to be 36000, but tool-heavy turns count their tool output into measuredPrompt
 * (input + cache.read): two investigation rounds reached 38.1k / 45.2k, so the very next
 * sentence rotated the session and the model looked amnesiac after one or two exchanges.
 *
 * It must also stay strictly BELOW DEFAULT_MAX_CONTEXT_TOKENS (64000): that value is written
 * into opencode.json as `limit.context`, and OpenCode compacts a session itself once it reaches
 * the context limit. Setting the session ceiling equal to (or above) the context window makes
 * `measuredTokens >= sessionMaxTokens` practically unreachable, so the session rule loses control
 * of the rotation. 54400 = 0.85 × 64000 keeps a margin where the session layer still decides
 * first; `HeadlessEngine.effectiveSessionMaxTokens()` derives the same ratio defensively when an
 * operator sets sessionMaxTokens at or above maxContextTokens.
 */
export const DEFAULT_SESSION_MAX_TOKENS = 54400

/**
 * Resolves the API key for local WorkBuddyAPI2 (127.0.0.1:7863): explicit env wins,
 * then the local wb2api config file outside test mode, falling back to 'workbuddy-local-key'.
 */
export function resolveWorkbuddyApiKey(env = process.env) {
  const explicit = String(env.AIRI_WORKBUDDY_API_KEY || env.WB2API_KEY || '').trim()
  if (explicit) return explicit
  if (env.AIRI_NO_DESKTOP_AUTODETECT === '1' || env.NODE_ENV === 'test') {
    return 'workbuddy-local-key'
  }
  const candidates = [
    String(env.AIRI_WB2API_CONFIG || '').trim(),
    ...(process.platform === 'win32'
      ? [
          join(homedir(), 'Documents', 'deepseek-harness', 'default-workspace', '_wb', 'wb2api', 'config.json'),
          'C:\\Users\\PC\\Documents\\deepseek-harness\\default-workspace\\_wb\\wb2api\\config.json',
        ]
      : []),
  ].filter(Boolean)
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue
      const parsed = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
      const key = String(parsed?.api_key || parsed?.apiKey || '').trim()
      if (key) return key
    }
    catch {}
  }
  return 'workbuddy-local-key'
}
/**
 * Minimum completed turns before the token rule may rotate. Tool output inflates measuredPrompt
 * in a single round; short conversations must not be cut because of one investigation.
 */
export const DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE = 4

function clampTokenBudget(raw, fallback = DEFAULT_MAX_OUTPUT_TOKENS) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0)
    return fallback
  return Math.min(8192, Math.max(32, Math.floor(n)))
}

function clampContextWindow(raw, fallback, min = 8192, max = 1_000_000) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0)
    return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function clampNonNegativeInt(raw, fallback, max = 1_000_000) {
  if (raw === undefined || raw === null || raw === '')
    return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0)
    return fallback
  return Math.min(max, Math.floor(n))
}

export async function detectLocalDesktopCompat(env = process.env) {
  if (env.AIRI_NO_DESKTOP_AUTODETECT === '1' || env.NODE_ENV === 'test') {
    return {
      oc2api: false,
      workbuddy: false,
      agentComm: false,
      feyagate: false,
      tts: false,
      stt: false,
      stardewMcp: false,
      factorioMcp: false,
      rimworldMcp: false,
      minecraftMcp: false,
    }
  }
  const [oc2api, workbuddy, agentComm, feyagate, tts, stt, stardewMcp, factorioMcp, rimworldMcp, minecraftMcp] = await Promise.all([
    probePort(7864),
    probePort(7863),
    probePort(18795),
    probePort(38081),
    probePort(8931),
    probePort(8932),
    probePort(18080),
    probePort(18084),
    probePort(18087),
    probePort(18083),
  ])
  return { oc2api, workbuddy, agentComm, feyagate, tts, stt, stardewMcp, factorioMcp, rimworldMcp, minecraftMcp }
}

/**
 * Resolves the bundled stage-tamagotchi game resources (`game-pack`, `game-orch`, `game-core`)
 * when available in the desktop/monorepo tree so headless-server mounts game MCP packs directly.
 */
export function resolveGameResourcesDir(env = process.env) {
  const explicit = String(env.AIRI_GAME_RESOURCES_DIR || '').trim()
  const moduleDir = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    explicit ? resolve(explicit) : '',
    resolve(moduleDir, '..', '..', 'stage-tamagotchi', 'resources'),
    resolve(moduleDir, '..', 'resources'),
  ].filter(Boolean)

  for (const dir of candidates) {
    const gamePackMcp = join(dir, 'game-pack', 'game-pack-mcp.mjs')
    const gamePackLib = join(dir, 'game-pack', 'game-pack-lib.mjs')
    const gameOrchMcp = join(dir, 'game-orch', 'game-orch-mcp.mjs')
    const gameOrchLib = join(dir, 'game-orch', 'game-orch.mjs')
    const dailyGrindMcp = join(dir, 'daily-grind', 'daily-grind-mcp.mjs')
    const betterGiMcp = join(dir, 'daily-grind', 'bettergi-mcp', 'bettergi-mcp.mjs')
    const betterGiSkillScripts = join(dir, 'daily-grind', 'bettergi-control', 'scripts')
    if (existsSync(gamePackMcp) || existsSync(gameOrchMcp) || existsSync(betterGiMcp)) {
      return {
        resourcesDir: dir,
        gamePackMcp,
        gamePackLib,
        gameOrchMcp,
        gameOrchLib,
        dailyGrindMcp,
        betterGiMcp,
        betterGiSkillScripts,
        hasGamePackMcp: existsSync(gamePackMcp),
        hasGamePackLib: existsSync(gamePackLib),
        hasGameOrchMcp: existsSync(gameOrchMcp),
        hasGameOrchLib: existsSync(gameOrchLib),
        hasDailyGrindMcp: existsSync(dailyGrindMcp),
        hasBetterGiMcp: existsSync(betterGiMcp),
        hasBetterGiSkillScripts: existsSync(betterGiSkillScripts),
      }
    }
  }
  return {
    resourcesDir: '',
    gamePackMcp: '',
    gamePackLib: '',
    gameOrchMcp: '',
    gameOrchLib: '',
    dailyGrindMcp: '',
    betterGiMcp: '',
    betterGiSkillScripts: '',
    hasGamePackMcp: false,
    hasGamePackLib: false,
    hasGameOrchMcp: false,
    hasGameOrchLib: false,
    hasDailyGrindMcp: false,
    hasBetterGiMcp: false,
    hasBetterGiSkillScripts: false,
  }
}

/**
 * Resolves the writable AIRI headless data directory across Windows, Linux/Docker NAS,
 * and Android Termux without relying on legacy hardcoded `C:\tmp` directories.
 */
export function resolveDataDir(env = process.env) {
  const explicit = String(env.AIRI_DATA_DIR || env.AIRI_HEADLESS_DATA_DIR || '').trim()
  if (explicit) return resolve(explicit)
  if (process.platform === 'win32') {
    const appData = env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    return join(appData, '@proj-airi', 'headless-server')
  }
  const xdg = String(env.XDG_DATA_HOME || '').trim()
  return xdg ? join(resolve(xdg), 'airi-headless') : join(homedir(), '.airi-headless')
}

function resolveDesktopCompatFile(explicitEnv, legacyPath, defaultPath, env) {
  if (explicitEnv) return resolve(explicitEnv)
  if (env.AIRI_NO_DESKTOP_AUTODETECT !== '1' && env.NODE_ENV !== 'test' && existsSync(legacyPath)) {
    return legacyPath
  }
  return defaultPath
}

/**
 * Builds the complete path map and runtime configuration for all headless services
 * from environment variables and persisted `config.json`.
 */
export function loadHeadlessConfig(env = process.env) {
  const dataDir = resolveDataDir(env)
  const paths = {
    dataDir,
    workspaceDir: resolve(env.AIRI_WORKSPACE_DIR || join(dataDir, 'workspace')),
    configFile: join(dataDir, 'config.json'),
    memoryFile: resolve(env.AIRI_MEMORY_PATH || join(dataDir, 'memory', 'memories.json')),
    qqHistoryFile: resolveDesktopCompatFile(
      env.AIRI_QQ_HISTORY_PATH,
      'C:\\tmp\\airi-qq-brain\\qq-history.jsonl',
      join(dataDir, 'qq', 'history.jsonl'),
      env,
    ),
    qqExchangesFile: resolveDesktopCompatFile(
      env.AIRI_QQ_EXCHANGES_PATH,
      'C:\\tmp\\airi-qq-brain\\qq-exchanges.jsonl',
      join(dataDir, 'qq', 'exchanges.jsonl'),
      env,
    ),
    qqConfigFile: resolveDesktopCompatFile(
      env.AIRI_QQ_CONFIG_PATH,
      'C:\\tmp\\airi-qq-onebot\\config.json',
      join(dataDir, 'qq', 'config.json'),
      env,
    ),
    qqGroupNamesFile: resolveDesktopCompatFile(
      env.AIRI_QQ_GROUP_NAMES_PATH,
      'C:\\tmp\\airi-qq-onebot\\group-names.json',
      join(dataDir, 'qq', 'group-names.json'),
      env,
    ),
    schedulesFile: resolve(env.AIRI_SCHEDULES_PATH || join(dataDir, 'schedules', 'schedules.json')),
    scheduleStateFile: resolve(env.AIRI_SCHEDULE_STATE_PATH || join(dataDir, 'schedules', 'state.json')),
    teamCommFile: resolve(env.AIRI_TEAM_COMM_PATH || join(dataDir, 'team-comm', 'messages.jsonl')),
    sessionsIndexFile: join(dataDir, 'sessions-index.json'),
    personaCardFile: resolve(env.AIRI_PERSONA_CARD || join(dataDir, 'persona-card.json')),
    worldbookFile: resolve(env.AIRI_WORLDBOOK_PATH || join(dataDir, 'worldbook.json')),
    regexRulesFile: resolve(env.AIRI_REGEX_RULES_PATH || join(dataDir, 'regex-rules.json')),
    runtimeAssetsDir: resolve(env.AIRI_RUNTIME_ASSETS_DIR || join(dataDir, 'runtime-assets')),
    // `/models/` static root. The repo-relative .tools/stage copy holds the vendored
    // MediaPipe and Live2D assets, so the desktop renderer can load them from any port.
    modelRoot: resolve(env.AIRI_MODEL_ROOT || env.OC_MODEL_ROOT || resolve(import.meta.dirname, '../../../.tools/stage')),
    nodesFile: join(dataDir, 'nodes.json'),
  }

  for (const dir of [
    paths.dataDir,
    paths.workspaceDir,
    join(dataDir, 'memory'),
    join(dataDir, 'qq'),
    join(dataDir, 'schedules'),
    join(dataDir, 'team-comm'),
    join(paths.runtimeAssetsDir, 'live2d-core'),
    join(paths.runtimeAssetsDir, 'live2d-models'),
    join(paths.runtimeAssetsDir, 'engine'),
  ]) {
    mkdirSync(dir, { recursive: true })
  }

  let stored = {}
  if (existsSync(paths.configFile)) {
    try {
      stored = JSON.parse(readFileSync(paths.configFile, 'utf8'))
    }
    catch {
      stored = {}
    }
  }

  const host = String(env.AIRI_HOST || stored.host || '127.0.0.1').trim() || '127.0.0.1'
  const port = Number(env.AIRI_PORT || env.OC_BRAIN_PORT || stored.port || 18800)
  const envBaseUrl = String(env.LLM_BASE_URL || env.OPENAI_BASE_URL || env.DEEPSEEK_API_BASE || '').trim().replace(/\/+$/, '')
  const llmBaseUrl = envBaseUrl || String(stored.llmBaseUrl || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '')
  const explicitLlmKey = String(env.LLM_API_KEY || env.OPENAI_API_KEY || '').trim()
  const useEnvDeepseekKey = Boolean(env.DEEPSEEK_API_KEY) && (
    Boolean(env.DEEPSEEK_API_BASE)
    || /api\.deepseek\.com/i.test(llmBaseUrl)
    || !String(stored.llmApiKey || '').trim()
  )
  const llmApiKey = explicitLlmKey
    || (useEnvDeepseekKey ? String(env.DEEPSEEK_API_KEY || '').trim() : '')
    || String(stored.llmApiKey || '').trim()
  const modelChainRaw = String(env.AIRI_MODEL_CHAIN || env.LLM_MODEL || stored.modelChain || 'deepseek-chat').trim()
  const models = modelChainRaw.split(',').map(s => s.trim()).filter(Boolean)
  const workerBaseUrl = String(env.AIRI_WORKER_BASE_URL || env.WORKER_LLM_BASE_URL || stored.workerBaseUrl || '').trim().replace(/\/+$/, '')
  const workerApiKey = String(env.AIRI_WORKER_API_KEY || env.WORKER_LLM_API_KEY || stored.workerApiKey || '').trim()
  const workerModel = String(env.AIRI_WORKER_MODEL || env.WORKER_LLM_MODEL || stored.workerModel || '').trim()

  const engineModeRaw = String(env.AIRI_ENGINE || stored.engineMode || 'auto').trim().toLowerCase()
  const engineMode = engineModeRaw === 'opencode' || engineModeRaw === 'lite' ? engineModeRaw : 'auto'

  const webDir = resolveStaticWebDir(env)
  const vrcProxyUrl = String(env.AIRI_VRC_LIBRARY_URL || stored.vrcProxyUrl || '').trim().replace(/\/+$/, '')
  const externalCommUrl = String(env.AIRI_EXTERNAL_COMM_URL || stored.externalCommUrl || '').trim()
  const remoteMcps = parseRemoteMcps(env.AIRI_REMOTE_MCPS, stored.remoteMcps)
  // Per-reply output ceiling; AIRI_MAX_OUTPUT_TOKENS overrides the 320-token default.
  const maxOutputTokens = clampTokenBudget(env.AIRI_MAX_OUTPUT_TOKENS ?? stored.maxOutputTokens)
  const maxContextTokens = clampContextWindow(env.AIRI_MAX_CONTEXT_TOKENS ?? stored.maxContextTokens, DEFAULT_MAX_CONTEXT_TOKENS)
  const workerContextTokens = clampContextWindow(env.AIRI_WORKER_CONTEXT_TOKENS ?? stored.workerContextTokens, DEFAULT_WORKER_CONTEXT_TOKENS)
  const sessionMaxTurns = clampNonNegativeInt(env.AIRI_SESSION_MAX_TURNS ?? stored.sessionMaxTurns, DEFAULT_SESSION_MAX_TURNS, 500)
  const sessionIdleRotateMinutes = clampNonNegativeInt(env.AIRI_SESSION_IDLE_ROTATE_MINUTES ?? stored.sessionIdleRotateMinutes, DEFAULT_SESSION_IDLE_ROTATE_MINUTES, 1440)
  const sessionMaxTokens = clampNonNegativeInt(env.AIRI_SESSION_MAX_TOKENS ?? stored.sessionMaxTokens, DEFAULT_SESSION_MAX_TOKENS, 500_000)
  const sessionMinTurnsBeforeTokenRotate = clampNonNegativeInt(env.AIRI_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE ?? stored.sessionMinTurnsBeforeTokenRotate, DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE, 100)

  return {
    ...paths,
    host,
    port,
    llmBaseUrl,
    llmApiKey,
    models: models.length > 0 ? models : ['deepseek-chat'],
    workerBaseUrl,
    workerApiKey,
    workerModel,
    workbuddyApiKey: resolveWorkbuddyApiKey(env),
    engineMode,
    maxOutputTokens,
    maxContextTokens,
    workerContextTokens,
    sessionMaxTurns,
    sessionIdleRotateMinutes,
    sessionMaxTokens,
    sessionMinTurnsBeforeTokenRotate,
    webDir,
    vrcProxyUrl,
    externalCommUrl,
    remoteMcps,
    onebotHttpUrl: String(env.AIRI_ONEBOT_HTTP_URL || stored.onebotHttpUrl || '').trim().replace(/\/+$/, ''),
    onebotWsUrl: String(env.AIRI_ONEBOT_WS_URL || stored.onebotWsUrl || '').trim().replace(/\/+$/, ''),
    onebotToken: String(env.AIRI_ONEBOT_TOKEN || stored.onebotToken || '').trim(),
    qqOwnerId: Number(env.AIRI_QQ_OWNER_ID || stored.qqOwnerId || 0),
    qqSelfId: Number(env.AIRI_QQ_SELF_ID || stored.qqSelfId || 0),
  }
}

function parseRemoteMcps(envJson, storedList) {
  if (envJson) {
    try {
      const parsed = JSON.parse(envJson)
      if (parsed && typeof parsed === 'object') return parsed
    }
    catch {}
  }
  return storedList && typeof storedList === 'object' ? storedList : {}
}

function resolveStaticWebDir(env) {
  const explicit = String(env.AIRI_WEB_DIR || env.OC_APP_DIR || '').trim()
  if (explicit && existsSync(join(explicit, 'index.html'))) return resolve(explicit)
  const candidates = [
    resolve(import.meta.dirname, '../../stage-web/dist'),
    resolve(import.meta.dirname, '../../stage-tamagotchi/out/bundle/renderer'),
    resolve(import.meta.dirname, '../public'),
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html'))) return dir
  }
  return ''
}

export function ensureDefaultFiles(cfg) {
  if (!existsSync(cfg.configFile)) {
    writeFileSync(cfg.configFile, JSON.stringify({
      llmBaseUrl: cfg.llmBaseUrl,
      llmApiKey: cfg.llmApiKey,
      modelChain: cfg.models.join(','),
      engineMode: cfg.engineMode,
      vrcProxyUrl: cfg.vrcProxyUrl,
      remoteMcps: cfg.remoteMcps,
      onebotHttpUrl: cfg.onebotHttpUrl,
      onebotWsUrl: cfg.onebotWsUrl,
      onebotToken: cfg.onebotToken,
      qqOwnerId: cfg.qqOwnerId,
      qqSelfId: cfg.qqSelfId,
    }, null, 2), 'utf8')
  }
  if (!existsSync(cfg.memoryFile) && process.platform === 'win32' && process.env.AIRI_NO_DESKTOP_AUTODETECT !== '1') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    const legacyMem = join(appData, '@proj-airi', 'stage-tamagotchi', 'memory.json')
    if (existsSync(legacyMem)) {
      try { copyFileSync(legacyMem, cfg.memoryFile) } catch {}
    }
  }
  if (!existsSync(cfg.qqConfigFile)) {
    writeFileSync(cfg.qqConfigFile, JSON.stringify({
      enable: true,
      httpUrl: cfg.onebotHttpUrl,
      wsUrl: cfg.onebotWsUrl,
      token: cfg.onebotToken,
      ownerId: cfg.qqOwnerId,
      selfId: cfg.qqSelfId,
      whitelistGroups: [],
      allowGroupSchedule: false,
      quietAll: false,
    }, null, 2), 'utf8')
  }
}

export function saveHeadlessConfig(cfg, patch = {}) {
  let stored = {}
  if (existsSync(cfg.configFile)) {
    try { stored = JSON.parse(readFileSync(cfg.configFile, 'utf8')) } catch { stored = {} }
  }
  const nextStored = {
    ...stored,
    ...(patch.llmBaseUrl !== undefined ? { llmBaseUrl: String(patch.llmBaseUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.llmApiKey !== undefined && patch.llmApiKey !== '' ? { llmApiKey: String(patch.llmApiKey).trim() } : {}),
    ...(patch.modelChain !== undefined ? { modelChain: String(patch.modelChain).trim() } : {}),
    ...(Array.isArray(patch.models) ? { modelChain: patch.models.join(',') } : {}),
    ...(patch.workerBaseUrl !== undefined ? { workerBaseUrl: String(patch.workerBaseUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.workerApiKey !== undefined && patch.workerApiKey !== '' ? { workerApiKey: String(patch.workerApiKey).trim() } : {}),
    ...(patch.workerModel !== undefined ? { workerModel: String(patch.workerModel).trim() } : {}),
    ...(patch.maxContextTokens !== undefined ? { maxContextTokens: clampContextWindow(patch.maxContextTokens, DEFAULT_MAX_CONTEXT_TOKENS) } : {}),
    ...(patch.workerContextTokens !== undefined ? { workerContextTokens: clampContextWindow(patch.workerContextTokens, DEFAULT_WORKER_CONTEXT_TOKENS) } : {}),
    ...(patch.sessionMaxTurns !== undefined ? { sessionMaxTurns: clampNonNegativeInt(patch.sessionMaxTurns, DEFAULT_SESSION_MAX_TURNS, 500) } : {}),
    ...(patch.sessionIdleRotateMinutes !== undefined ? { sessionIdleRotateMinutes: clampNonNegativeInt(patch.sessionIdleRotateMinutes, DEFAULT_SESSION_IDLE_ROTATE_MINUTES, 1440) } : {}),
    ...(patch.sessionMaxTokens !== undefined ? { sessionMaxTokens: clampNonNegativeInt(patch.sessionMaxTokens, DEFAULT_SESSION_MAX_TOKENS, 500_000) } : {}),
    ...(patch.sessionMinTurnsBeforeTokenRotate !== undefined ? { sessionMinTurnsBeforeTokenRotate: clampNonNegativeInt(patch.sessionMinTurnsBeforeTokenRotate, DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE, 100) } : {}),
    ...(patch.engineMode === 'auto' || patch.engineMode === 'opencode' || patch.engineMode === 'lite' ? { engineMode: patch.engineMode } : {}),
    ...(patch.vrcProxyUrl !== undefined ? { vrcProxyUrl: String(patch.vrcProxyUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.onebotHttpUrl !== undefined ? { onebotHttpUrl: String(patch.onebotHttpUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.onebotWsUrl !== undefined ? { onebotWsUrl: String(patch.onebotWsUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.onebotToken !== undefined && patch.onebotToken !== '' ? { onebotToken: String(patch.onebotToken).trim() } : {}),
    ...(patch.qqOwnerId !== undefined ? { qqOwnerId: Number(patch.qqOwnerId) || 0 } : {}),
    ...(patch.qqSelfId !== undefined ? { qqSelfId: Number(patch.qqSelfId) || 0 } : {}),
    ...(patch.remoteMcps && typeof patch.remoteMcps === 'object' ? { remoteMcps: patch.remoteMcps } : {}),
  }
  const tmp = `${cfg.configFile}.tmp-${process.pid}-${Date.now()}`
  mkdirSync(dirname(cfg.configFile), { recursive: true })
  writeFileSync(tmp, JSON.stringify(nextStored, null, 2), 'utf8')
  try { renameSync(tmp, cfg.configFile) } catch { writeFileSync(cfg.configFile, JSON.stringify(nextStored, null, 2), 'utf8') }

  if (nextStored.llmBaseUrl) cfg.llmBaseUrl = nextStored.llmBaseUrl
  if (nextStored.llmApiKey !== undefined) cfg.llmApiKey = nextStored.llmApiKey
  if (nextStored.modelChain) {
    const parsed = nextStored.modelChain.split(',').map(s => s.trim()).filter(Boolean)
    if (parsed.length > 0) cfg.models = parsed
  }
  if (nextStored.workerBaseUrl !== undefined) cfg.workerBaseUrl = String(nextStored.workerBaseUrl || '').trim()
  if (nextStored.workerApiKey !== undefined) cfg.workerApiKey = String(nextStored.workerApiKey || '').trim()
  if (nextStored.workerModel !== undefined) cfg.workerModel = String(nextStored.workerModel || '').trim()
  if (nextStored.maxContextTokens !== undefined) cfg.maxContextTokens = clampContextWindow(nextStored.maxContextTokens, DEFAULT_MAX_CONTEXT_TOKENS)
  if (nextStored.workerContextTokens !== undefined) cfg.workerContextTokens = clampContextWindow(nextStored.workerContextTokens, DEFAULT_WORKER_CONTEXT_TOKENS)
  if (nextStored.sessionMaxTurns !== undefined) cfg.sessionMaxTurns = clampNonNegativeInt(nextStored.sessionMaxTurns, DEFAULT_SESSION_MAX_TURNS, 500)
  if (nextStored.sessionIdleRotateMinutes !== undefined) cfg.sessionIdleRotateMinutes = clampNonNegativeInt(nextStored.sessionIdleRotateMinutes, DEFAULT_SESSION_IDLE_ROTATE_MINUTES, 1440)
  if (nextStored.sessionMaxTokens !== undefined) cfg.sessionMaxTokens = clampNonNegativeInt(nextStored.sessionMaxTokens, DEFAULT_SESSION_MAX_TOKENS, 500_000)
  if (nextStored.sessionMinTurnsBeforeTokenRotate !== undefined) cfg.sessionMinTurnsBeforeTokenRotate = clampNonNegativeInt(nextStored.sessionMinTurnsBeforeTokenRotate, DEFAULT_SESSION_MIN_TURNS_BEFORE_TOKEN_ROTATE, 100)
  if (nextStored.engineMode) cfg.engineMode = nextStored.engineMode
  if (nextStored.vrcProxyUrl !== undefined) cfg.vrcProxyUrl = nextStored.vrcProxyUrl
  if (nextStored.onebotHttpUrl !== undefined) cfg.onebotHttpUrl = nextStored.onebotHttpUrl
  if (nextStored.onebotWsUrl !== undefined) cfg.onebotWsUrl = nextStored.onebotWsUrl
  if (nextStored.onebotToken !== undefined) cfg.onebotToken = nextStored.onebotToken
  if (nextStored.qqOwnerId !== undefined) cfg.qqOwnerId = Number(nextStored.qqOwnerId) || 0
  if (nextStored.qqSelfId !== undefined) cfg.qqSelfId = Number(nextStored.qqSelfId) || 0
  if (nextStored.remoteMcps) cfg.remoteMcps = nextStored.remoteMcps

  const hasQqPatch = patch.onebotHttpUrl !== undefined
    || patch.onebotWsUrl !== undefined
    || (patch.onebotToken !== undefined && patch.onebotToken !== '')
    || patch.qqOwnerId !== undefined
    || patch.qqSelfId !== undefined
    || Array.isArray(patch.whitelistGroups)
    || patch.qqQuietAll !== undefined
  if (hasQqPatch) {
    let qqStored = {}
    if (existsSync(cfg.qqConfigFile)) {
      try { qqStored = JSON.parse(readFileSync(cfg.qqConfigFile, 'utf8')) } catch { qqStored = {} }
    }
    const nextQq = {
      ...(qqStored && typeof qqStored === 'object' ? qqStored : {}),
      ...(patch.onebotHttpUrl !== undefined ? { httpUrl: cfg.onebotHttpUrl } : {}),
      ...(patch.onebotWsUrl !== undefined ? { wsUrl: cfg.onebotWsUrl } : {}),
      ...(patch.onebotToken !== undefined && patch.onebotToken !== '' ? { token: cfg.onebotToken } : {}),
      ...(patch.qqOwnerId !== undefined ? { ownerId: cfg.qqOwnerId } : {}),
      ...(patch.qqSelfId !== undefined ? { selfId: cfg.qqSelfId } : {}),
      ...(Array.isArray(patch.whitelistGroups) ? { whitelistGroups: patch.whitelistGroups.map(Number).filter(n => n > 0) } : {}),
      ...(patch.qqQuietAll !== undefined ? { quietAll: Boolean(patch.qqQuietAll) } : {}),
    }
    const qqTmp = `${cfg.qqConfigFile}.tmp-${process.pid}-${Date.now()}`
    mkdirSync(dirname(cfg.qqConfigFile), { recursive: true })
    writeFileSync(qqTmp, JSON.stringify(nextQq, null, 2), 'utf8')
    try { renameSync(qqTmp, cfg.qqConfigFile) } catch { writeFileSync(cfg.qqConfigFile, JSON.stringify(nextQq, null, 2), 'utf8') }
  }
  return cfg
}
