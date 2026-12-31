import { sdkOutcome, checkToolOutcome } from './agent-core/outcome.mjs'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire, register } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { recallDesktopHistory } from './desktop-history.mjs'
import { AuditLogger } from './agent-core/audit-logger.mjs'
import { parseQqToolArguments, validateQqToolArgsAgainstSchema } from './agent-core/dispatch.mjs'
import { buildAccessContext, evaluateToolGovernance, executeWithGovernance, getToolGovernance } from './agent-core/governance.mjs'
import { createDefaultModelRegistry, routeModelForTask } from './agent-core/model-registry.mjs'
import { authorizeLitePlannedTool, planLiteToolDecision } from './agent-core/policy.mjs'
import { PersistentTaskStore } from './agent-core/task-store.mjs'
import { BUILTIN_TOOLS } from './builtin-mcp.mjs'
import { DEFAULT_SESSION_MAX_TOKENS, resolveGameResourcesDir, resolveWorkbuddyApiKey } from './config.mjs'
import { buildRuntimeCapabilityBlock, loadMemories, readJsonSafe, syncPersonaAgentsMd, writeJsonAtomic } from './memory-store.mjs'
import { applyRegexPipeline, buildPromptMessages, compilePromptPack, ensurePersonaPack } from './prompt-orchestration.mjs'
import { resolveOpenCodeSdkEntry } from './runtime-bootstrap.mjs'
import { syncWorkspaceToolCatalog } from './tool-catalog.mjs'

const TURN_CTX_START = '<!--airi-ctx:start-->'
const TURN_CTX_END = '<!--airi-ctx:end-->'

/**
 * Shared Stage B Step 4 gate for headless lite tool calls:
 * strictly parse JSON arguments and validate against the matching tool `inputSchema`
 * before reaching `mcpHandler.callTool`.
 */
export function parseAndValidateLiteToolCall(tc, toolDefs = BUILTIN_TOOLS) {
  const name = tc?.function?.name || 'unknown'
  const parsed = parseQqToolArguments(tc?.function?.arguments)
  if (!parsed.ok)
    return { ok: false, name, error: parsed.error, detail: parsed.detail }
  const def = Array.isArray(toolDefs) ? toolDefs.find(t => t?.name === name) : null
  if (def?.inputSchema) {
    const check = validateQqToolArgsAgainstSchema(parsed.args, def.inputSchema)
    if (!check.ok)
      return { ok: false, name, error: check.error, detail: check.detail }
  }
  return { ok: true, name, args: parsed.args }
}

/**
 * Phase F unified tool execution gate for Headless lite turns:
 *   dispatch (JSON + schema) -> policy (registered allowlist) -> governance (L0-L4 auth, timeout,
 *   AbortSignal cancel, redacted audit event) -> task-store step tracking.
 */
export async function executeGovernedLiteToolCall(engine, {
  sessionID,
  traceId = '',
  taskId = '',
  tc,
  registeredToolNames,
  allowAllTools = false,
  channel = 'studio',
  conversationType = 'private',
  verifiedActorId = null,
  actorVerified = true,
  ownerConfirmed = false,
  confirmationToken,
  signal,
  timeoutMs,
  toolDefs = BUILTIN_TOOLS,
}) {
  const checked = parseAndValidateLiteToolCall(tc, toolDefs)
  const fnName = checked.name
  const fnArgs = checked.ok ? checked.args : {}
  const toolCallId = String(tc?.id || `tc_${randomUUID().slice(0, 8)}`)
  const stepId = toolCallId
  const configuredOwnerId = engine?.cfg?.qqOwnerId ?? null
  // F-R2-02: NEVER default ownerId to `1`. When unconfigured, isOwner stays strictly false.
  const accessContext = buildAccessContext({
    verifiedActorId: verifiedActorId ?? (actorVerified && configuredOwnerId && channel === 'studio' ? configuredOwnerId : null),
    configuredOwnerId,
    actorVerified,
    channel,
    conversationType,
  })
  const convoObj = {
    key: String(sessionID || channel || 'studio'),
    type: conversationType === 'group' ? 'group' : 'private',
    id: accessContext.actorId && /^\d+$/.test(accessContext.actorId) ? Number(accessContext.actorId) : 0,
  }

  const recordSideEffect = (state, note = '') => {
    if (engine?.taskStore && taskId) {
      engine.taskStore.setStepSideEffectState(taskId, stepId, state, note)
    }
  }

  if (!checked.ok) {
    engine?.recordAuditEvent?.({
      traceId,
      taskId,
      toolCallId,
      convoKey: convoObj.key,
      toolName: fnName,
      riskLevel: 'L3',
      decision: 'denied',
      reasonCode: checked.error,
      durationMs: 0,
      sideEffectState: 'not_started',
    })
    return {
      ok: false,
      name: fnName,
      args: fnArgs,
      resultText: JSON.stringify({ ok: false, error: checked.error, detail: checked.detail }),
      out: null,
      status: 'denied',
      sideEffectState: 'not_started',
    }
  }

  const auth = authorizeLitePlannedTool(fnName, registeredToolNames, allowAllTools)
  if (!auth.allowed) {
    engine?.recordAuditEvent?.({
      traceId,
      taskId,
      toolCallId,
      convoKey: convoObj.key,
      toolName: fnName,
      riskLevel: 'L3',
      decision: 'denied',
      reasonCode: 'TOOL_NOT_AUTHORIZED',
      durationMs: 0,
      sideEffectState: 'not_started',
    })
    return {
      ok: false,
      name: fnName,
      args: fnArgs,
      resultText: JSON.stringify({ ok: false, error: 'TOOL_NOT_AUTHORIZED', reason: auth.reason, detail: auth.error }),
      out: null,
      status: 'denied',
      sideEffectState: 'not_started',
    }
  }

  const descriptor = getToolGovernance(fnName)
  const govCtx = {
    convo: convoObj,
    accessContext,
    args: fnArgs,
    confirmationToken,
    requireBoundConfirmation: descriptor.riskTier === 'L4',
    usedNonces: engine?.usedConfirmNonces,
    ownerConfirmed: Boolean(ownerConfirmed),
    traceId,
    taskId,
    toolCallId,
  }

  // F-R2-07: Pre-check authorization and synchronously persist pre-execution intent for L3/L4.
  const preCheck = evaluateToolGovernance(fnName, govCtx)
  if (!preCheck.allowed) {
    const denyEvt = {
      traceId,
      taskId,
      toolCallId,
      convoKey: convoObj.key,
      toolName: descriptor.name,
      riskLevel: descriptor.riskTier,
      decision: 'denied',
      reasonCode: preCheck.reasonCode || preCheck.reason || 'DENIED',
      durationMs: 0,
      sideEffectState: 'not_started',
    }
    if (descriptor.riskTier === 'L3' || descriptor.riskTier === 'L4') {
      engine?.auditLogger?.logCriticalSync?.(denyEvt) ?? engine?.recordAuditEvent?.(denyEvt)
    }
    else {
      engine?.recordAuditEvent?.(denyEvt)
    }
    return {
      ok: false,
      name: fnName,
      args: fnArgs,
      resultText: JSON.stringify({ ok: false, error: 'TOOL_GOVERNANCE_DENIED', reason: preCheck.reason, reasonCode: preCheck.reasonCode, detail: preCheck.detail }),
      out: null,
      status: 'denied',
      reasonCode: preCheck.reasonCode,
      descriptor,
      sideEffectState: 'not_started',
    }
  }

  if (descriptor.hasSideEffect && (descriptor.riskTier === 'L3' || descriptor.riskTier === 'L4') && engine?.auditLogger) {
    const intentWrite = engine.auditLogger.logCriticalSync({
      traceId,
      taskId,
      toolCallId,
      convoKey: convoObj.key,
      toolName: descriptor.name,
      riskLevel: descriptor.riskTier,
      decision: 'intent',
      reasonCode: 'PRE_EXEC_INTENT',
      durationMs: 0,
      sideEffectState: 'prepared',
    })
    if (!intentWrite.ok) {
      return {
        ok: false,
        name: fnName,
        args: fnArgs,
        resultText: JSON.stringify({ ok: false, error: 'AUDIT_PERSIST_FAILED', reasonCode: 'AUDIT_PERSIST_FAILED' }),
        out: null,
        status: 'denied',
        reasonCode: 'AUDIT_PERSIST_FAILED',
        descriptor,
        sideEffectState: 'not_started',
      }
    }
    recordSideEffect('prepared', 'intent_persisted')
  }

  // Skip confirmation token re-consumption inside executeWithGovernance since preCheck already consumed it once.
  const execGovCtx = {
    ...govCtx,
    confirmationToken: undefined,
    requireBoundConfirmation: false,
    ownerConfirmed: descriptor.riskTier === 'L4' ? true : Boolean(ownerConfirmed),
  }

  recordSideEffect('in_flight', 'calling_tool')
  let sideEffectState = descriptor.hasSideEffect ? 'in_flight' : 'not_started'
  const govResult = await executeWithGovernance(
    fnName,
    execGovCtx,
    async () => checkToolOutcome(fnName, await engine.mcpHandler.callTool(fnName, fnArgs)),
    {
      signal,
      timeoutMs,
      onAudit: (evt) => {
        const finalState = evt.status === 'ok'
          ? (descriptor.hasSideEffect ? 'applied' : 'not_started')
          : (evt.status === 'timeout' || evt.status === 'cancelled'
              ? (descriptor.hasSideEffect ? 'unknown' : 'not_applied')
              : (evt.status === 'denied' ? 'not_started' : 'unknown'))
        sideEffectState = finalState
        const rec = {
          traceId,
          taskId,
          toolCallId,
          convoKey: convoObj.key,
          toolName: descriptor.name,
          riskLevel: descriptor.riskTier,
          decision: evt.status === 'ok' ? 'ok' : evt.status,
          // F-R2-08: Never persist raw error.message / stack — only standardized reasonCode.
          reasonCode: evt.status === 'ok' ? 'OK' : String(evt.status || 'ERROR').toUpperCase(),
          durationMs: evt.durationMs,
          sideEffectState: finalState,
        }
        if (descriptor.riskTier === 'L3' || descriptor.riskTier === 'L4') {
          engine?.auditLogger?.logCriticalSync?.(rec) ?? engine?.recordAuditEvent?.(rec)
        }
        else {
          engine?.recordAuditEvent?.(rec)
        }
      },
    },
  )

  recordSideEffect(sideEffectState, govResult.status)

  if (govResult.ok) {
    return {
      ok: true,
      name: fnName,
      args: fnArgs,
      resultText: JSON.stringify(govResult.value),
      out: govResult.value,
      status: 'ok',
      descriptor: govResult.descriptor,
      audit: govResult.audit,
      sideEffectState,
    }
  }

  const errPayload = govResult.status === 'denied'
    ? { ok: false, error: 'TOOL_GOVERNANCE_DENIED', reason: govResult.reason, detail: govResult.detail }
    : { ok: false, error: `TOOL_${String(govResult.status).toUpperCase()}`, reason: govResult.status }
  return {
    ok: false,
    name: fnName,
    args: fnArgs,
    resultText: govResult.status === 'error' ? String(govResult.reason) : JSON.stringify(errPayload),
    out: null,
    status: govResult.status,
    descriptor: govResult.descriptor,
    audit: govResult.audit,
    sideEffectState,
  }
}
function stripInjectedTurnContext(text) {
  return String(text || '').replace(new RegExp(`\\n*${TURN_CTX_START}[\\s\\S]*?${TURN_CTX_END}`, 'g'), '').trim()
}

/** How much of a non-streamed answer may be replayed into the UI when a turn settles. */
const SETTLE_TEXT_TAIL_CHARS = 2000

/** Default per-reply output ceiling, mirrored from config.mjs for engines built without cfg. */
const DEFAULT_MAX_OUTPUT_TOKENS = 320

/** First-sentence / character budget used when trimming old assistant answers out of a prompt. */
const HISTORY_TRIM_MAX_CHARS = 120

/**
 * Shared completion fetch with single jittered retry on 429/5xx and model fallback chain.
 */
async function fetchCompletionWithFallback(baseUrl, headers, baseBody, candidateModels, timeoutMs = 90_000) {
  const models = [...new Set((candidateModels || []).map(m => String(m || '').trim()).filter(Boolean))]
  if (models.length === 0) models.push(baseBody.model)
  const url = `${String(baseUrl).replace(/\/+$/, '')}/chat/completions`
  let lastErr = null
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...baseBody, model }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (res.ok) return { res, usedModel: model }
        const retryable = res.status === 429 || res.status >= 500
        const errData = await res.json().catch(() => ({}))
        lastErr = new Error(errData?.error?.message || `LLM HTTP ${res.status}`)
        if (retryable && attempt === 0) {
          await new Promise(r => setTimeout(r, 600 + Math.floor(Math.random() * 400)))
          continue
        }
        break
      }
      catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err))
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 600 + Math.floor(Math.random() * 400)))
          continue
        }
      }
    }
  }
  throw lastErr || new Error('LLM request failed')
}

/**
 * opencode 的 MCP 配置只认 `disabled`，没有 `enabled`（`@opencode/schema/dist/mcp.js`：
 * RemoteConfig/LocalConfig 都只有 `disabled?: boolean`）。AIRI 早先写的 `enabled: true`
 * 在 2.3.2 上被静默忽略——开着恰好是对的，但 `enabled: false` 会变成「以为关了其实还开着」。
 * 这里统一翻译成 opencode 认的形状，入口函数只有一个，免得四处漏。
 */
export function normalizeMcpEntry(entry) {
  if (!entry || typeof entry !== 'object') return entry
  const { enabled, ...rest } = entry
  if (enabled === false) return { ...rest, disabled: true }
  return rest
}

/**
 * 陪伴场景用不到的 opencode 自带工具（`agent.permissions` deny 后它们连目录行都不再出现，
 * 见 `@opencode/core` `Tool.snapshot` 的 whollyDisabled 分支）。
 *
 * 铁律：`execute` 和 `search` 绝不在表内——code mode 下整份工具面都压在这两个上，
 * 摘掉任何一个等于把所有工具一起废掉。
 *
 * 取舍：这些都是「管理 OpenCode 自己」的工具（worktree / session 迁移 / 模型列表 /
 * MCP resource 读取），陪伴对话不会用；MCP resource 能力 feygate 自己也有对应工具。
 * 只在 `AIRI_TRIM_BUILTIN_TOOLS=1` 时生效（默认关，见 writeOpenCodeWorkspaceConfig）。
 */
const TRIM_BUILTIN_TOOL_NAMES = [
  // 必须写全名 `opencode.<tool>`：匹配规则是锚定的通配符（`@opencode/schema` wildcard.match
  // 用 `^...$` 包住模式），裸名 `models` 匹配不到注册名 `opencode.models`，配了也白配。
  // 参照物：core 自己列禁用清单也用全名（`generate-bswnq38v.js` 的 FORBIDDEN_TOOLS
  // = "opencode.session_move" / "opencode.worktree_create" …）。
  'opencode.models',
  'opencode.worktree_create',
  'opencode.worktree_list',
  'opencode.worktree_remove',
  'opencode.session_move',
  'opencode.list_mcp_resources',
  'opencode.list_mcp_resource_templates',
  'opencode.read_mcp_resource',
  // Built-in opencode websearch uses bare permission id `websearch` and cancels after ~60s locally;
  // `question` also blocks on interactive `forms.ask`; automation duplicates AIRI `schedule_*`.
  'websearch',
  'question',
  'experimental_image_generate',
  'automation',
  'opencode.automation_create',
  'opencode.automation_list',
  'opencode.automation_pause',
  'opencode.automation_resume',
  'opencode.automation_delete',
]

/** 默认开启精简（除非 `AIRI_TRIM_BUILTIN_TOOLS=0`），返回 deny 规则数组。 */
function trimBuiltinPermissions() {
  if (process.env.AIRI_TRIM_BUILTIN_TOOLS === '0') return null
  return TRIM_BUILTIN_TOOL_NAMES.map(action => ({ action, resource: '*', effect: 'deny' }))
}

const LITE_STUDIO_CORE_TOOLS = new Set([
  'tool_index',
  'live2d_perform',
  'memory_recall',
  'memory_save',
  'web_search',
  'camera_look',
  'qq_send',
  'conductor_dispatch',
  'conductor_read',
])

const LITE_WORKSPACE_CORE_TOOLS = new Set([
  ...LITE_STUDIO_CORE_TOOLS,
  'fs_read',
  'fs_write',
  'shell_exec',
  'conductor_list',
])

/**
 * Shorten an assistant answer so it cannot become the format example for later turns.
 * Keeps the whole answer when it is already short, otherwise the first two sentences (or the
 * first HISTORY_TRIM_MAX_CHARS characters when sentences are long). User messages are untouched:
 * only our own past answers are the ones being copied (length audit 2026-11-30: 带历史时
 * 102→384→531→899 汉字持续爬升，同 prompt 每轮独立则无趋势).
 */
export function trimHistoryForPrompt(text, maxChars = HISTORY_TRIM_MAX_CHARS) {
  const src = String(text ?? '').trim()
  if (!src) return ''
  if (src.length <= maxChars) return src
  const sentences = src.match(/[^。！？!?…\n]+[。！？!?…]*/g) || []
  const firstTwo = sentences.slice(0, 2).join('').trim()
  if (firstTwo && firstTwo.length <= maxChars) return firstTwo
  const cut = src.slice(0, maxChars)
  return `${cut.replace(/[\s，,、；;：:]+$/, '')}…`
}

function extractLastOcMessageId(raw) {
  if (!Array.isArray(raw) || !raw.length) return ''
  let best = raw[0]
  let bestTs = Number(best?.time?.created || 0)
  if (raw.length > 1) {
    const lastTs = Number(raw[raw.length - 1]?.time?.created || 0)
    if (lastTs > bestTs) best = raw[raw.length - 1]
  }
  return String(best?.info?.id || best?.id || '')
}

export function mapOcRawToSimpleMessages(raw, limit = 8) {
  if (!Array.isArray(raw) || !raw.length) return []
  const typed = raw.filter(m => m?.type === 'user' || m?.type === 'assistant')
  const newestFirst = typed.length > 1
    && Number(typed[0]?.time?.created || 0) > Number(typed[typed.length - 1]?.time?.created || 0)
  const ordered = newestFirst ? [...typed].reverse() : typed
  // Build and drop empty entries BEFORE slicing. OpenCode emits one assistant record per tool step
  // and most of them carry no text, so `slice(-limit)` used to land entirely inside tool steps and
  // push the user's question out of the window — buildSessionHandoff then degraded to "话题推进".
  const built = ordered.map(m => ({
    role: m.type,
    content: m.type === 'user'
      ? stripInjectedTurnContext(String(m.text || ''))
      : (m.content || []).filter(p => p?.type === 'text').map(p => p.text).join(''),
  })).filter(m => m.content)
  // `slice(-0)` would return the whole array, so a 0/NaN limit must still mean "at least one line".
  const max = Number.isFinite(Number(limit)) ? Math.max(1, Math.floor(Number(limit))) : 8
  const windowed = built.slice(-max)
  // A handoff window without the user's question is not a conversation summary: keep the most
  // recent user line even when it sits just outside the window (chronological order preserved).
  if (!windowed.some(m => m.role === 'user')) {
    const lastUser = built.filter(m => m.role === 'user').pop()
    if (lastUser) windowed.unshift(lastUser)
  }
  return windowed
}

function cleanAssistantOutput(text, pack, channel = 'studio') {
  const src = String(text ?? '')
  if (!src) return src
  const cleaned = applyRegexPipeline(src, pack?.regexRules || [], {
    placement: 'output',
    channel,
    charName: pack?.personaCard?.name || '大肥鱼小姐',
  }).text
  return cleaned || src
}

/**
 * Best-effort real tool name from an OpenCode event payload.
 * Prefers the message part (where the concrete tool lives), then the top-level fields.
 * Returns '' when nothing better than the generic placeholder is known, so callers can
 * fall back to a previously remembered name instead of overwriting it with `tool`.
 */
function resolveToolName(data) {
  const candidates = [
    data?.part?.tool,
    data?.part?.toolName,
    data?.name,
    data?.toolName,
    data?.tool,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim()
      if (trimmed && trimmed !== 'tool') return trimmed
    }
  }
  return ''
}

// Readable labels for the SSE/UI layer. The raw `name` is never replaced, so existing consumers
// keep working; `displayName` only says what the user is actually watching.
const BUILTIN_TOOL_DISPLAY_NAMES = {
  tool_index: '检索工具目录 tool_index',
  live2d_perform: 'Live2D 表情动作 live2d_perform',
  memory_recall: '回忆记忆 memory_recall',
  memory_save: '保存记忆 memory_save',
  schedule_list: '查看定时任务 schedule_list',
  schedule_create: '创建定时任务 schedule_create',
  schedule_delete: '删除定时任务 schedule_delete',
  comm_agents: '查看协同总线 comm_agents',
  comm_send: '发送协同消息 comm_send',
  comm_read: '读取协同消息 comm_read',
  airi_runtime_status: '运行状态 airi_runtime_status',
  airi_install_live2d_core: '安装 Live2D Core airi_install_live2d_core',
  airi_install_opencode_engine: '安装 OpenCode 引擎 airi_install_opencode_engine',
  fs_read: '读取文件 fs_read',
  fs_write: '写入文件 fs_write',
  shell_exec: '执行命令 shell_exec',
  web_search: '联网搜索 web_search',
  web_fetch: '抓取网页 web_fetch',
  screen_capture: '截屏 screen_capture',
  camera_look: '摄像头拍照 camera_look',
  browser_open: '打开浏览器 browser_open',
  qq_status: 'QQ 状态 qq_status',
  qq_read: '读取 QQ 消息 qq_read',
  qq_send: '发送 QQ 消息 qq_send',
}
const BUILTIN_TOOL_NAMES = new Set(BUILTIN_TOOLS.map(tool => tool.name))

function stringifyToolInput(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  }
  catch {
    return ''
  }
}

/**
 * OpenCode's "code mode" funnels every call through one generic `execute` tool whose input holds
 * the real call as code, e.g. `{ code: 'await tools.airi_builtin.screen_capture({})' }`.
 * Return the builtin tool name found in that input ('' when it is not a builtin call).
 */
function resolveBuiltinToolName(data) {
  const candidates = [stringifyToolInput(data?.input ?? data?.args ?? data?.part?.state?.input)]
  const calls = data?.metadata?.toolCalls || data?.part?.state?.metadata?.toolCalls
  if (Array.isArray(calls)) {
    for (const call of calls) {
      if (typeof call?.tool === 'string') candidates.push(call.tool)
    }
  }
  const patterns = [
    /tools\.airi_builtin\.([a-z0-9_]+)/i,
    /\bairi_builtin[._]([a-z0-9_]+)/i,
    /["']name["']\s*:\s*["']([a-z0-9_]+)["']/i,
  ]
  for (const candidate of candidates) {
    const raw = String(candidate || '').trim()
    if (!raw) continue
    if (BUILTIN_TOOL_NAMES.has(raw)) return raw
    // The code may be JSON-encoded inside the input string.
    const text = raw.replace(/\\"/g, '"').replace(/\\'/g, '\'')
    for (const pattern of patterns) {
      const match = text.match(pattern)
      if (match && BUILTIN_TOOL_NAMES.has(match[1].toLowerCase())) return match[1].toLowerCase()
    }
  }
  return ''
}

function isBuiltinToolName(name) {
  return Boolean(name) && BUILTIN_TOOL_NAMES.has(name)
}

/**
 * Everything the SSE layer needs about one tool event. `name` stays exactly what the engine
 * reported (compatibility); `displayName` and `source` are presentation-only additions.
 */
function resolveToolInfo(data) {
  const name = resolveToolName(data)
  const builtinName = resolveBuiltinToolName(data)
  if (!name || name === 'execute') {
    return {
      name: name || (builtinName ? 'execute' : ''),
      displayName: builtinName ? (BUILTIN_TOOL_DISPLAY_NAMES[builtinName] || builtinName) : (name || ''),
      source: builtinName ? 'builtin' : 'opencode',
      builtinName,
    }
  }
  const builtin = isBuiltinToolName(name)
  return {
    name,
    displayName: builtin ? (BUILTIN_TOOL_DISPLAY_NAMES[name] || name) : name,
    source: builtin ? 'builtin' : 'opencode',
    builtinName: builtin ? name : '',
  }
}

function safeInstallPtyHooks() {
  process.env.OPENCODE_NODE_PTY_PATH = join(import.meta.dirname, 'pty-fallback.cjs')
  // Check whether `@opencode/pty-<platform>-<arch>` exists; if not, register benign ESM fallback
  try {
    const sdkEntry = process.env.OC_SDK_ENTRY || ''
    if (sdkEntry) {
      const req = createRequire(sdkEntry)
      req.resolve('@opencode/pty')
    }
  }
  catch {
    try {
      register('./pty-loader-hook.mjs', import.meta.url)
    }
    catch {}
  }
}

export class HeadlessEngine {
  constructor(cfg, { mcpHandler, broadcast }) {
    this.cfg = cfg
    this.mcpHandler = mcpHandler
    this.broadcast = broadcast
    this.oc = null
    this.engineType = 'lite'
    this.sdkError = ''
    this.activeModel = cfg.models[0] || 'deepseek-chat'
    this.currentSession = null
    // OpenCode sessions live in the embedded host's memory, so ids handed out by one
    // brain process are gone after a restart. `sessionAlias` maps a stale id the UI
    // still holds onto to the session that replaced it, so SSE clients subscribed with
    // the old id keep receiving the new session's stream.
    this.sessionAlias = new Map()
    this.sessionOwner = null
    this.sessionValidated = new Set()
    this.aborted = new Set()
    this.toolNames = new Map()
    // Presentation-only view (displayName/source) per tool call id; keeps `name` untouched.
    this.toolDisplay = new Map()
    this.sessionUnlockedTools = new Map()
    this.lastMcpServers = {}
    this.liteSessions = new Map()
    this.liteAbortControllers = new Map()
    this.activeTurnBySession = new Map()
    this.usedConfirmNonces = new Set()
    this.modelRegistry = createDefaultModelRegistry()
    this.auditLogFile = cfg?.dataDir ? join(cfg.dataDir, 'agent-audit.jsonl') : null
    this.auditLogger = new AuditLogger({
      filePath: this.auditLogFile,
      maxBytes: 20 * 1024 * 1024,
      maxFiles: 10,
      maxQueue: 4096,
      flushIntervalMs: 250,
      ringSize: 200,
    })
    // Single-writer constraint (F-R2-09): HeadlessEngine is the sole writer of `agent-tasks.json`.
    this.taskStore = cfg?.dataDir ? new PersistentTaskStore(join(cfg.dataDir, 'agent-tasks.json')) : null
    if (this.taskStore) {
      const loaded = this.taskStore.load()
      if (loaded.ok)
        this.taskStore.recoverRunningTasks('engine_startup_recovery')
    }
    this.livePort = cfg.port
    this.eventLoopStarted = false
    // Last time any streamed part of a turn arrived, per session. `runOpenCodeTurn`
    // waits for this to go quiet before emitting `done`, otherwise the UI drops the
    // assistant bubble (thinking…) before the text deltas have been broadcast.
    this.sessionLastEventAt = new Map()
    // Text already broadcast for the current turn, per session, so `settleTurnText()`
    // only backfills a missing suffix if events were lost.
    this.sessionStreamedText = new Map()
    // Authoritative OpenCode SDK turn completion waiters resolved by `session.execution.succeeded`
    // / `session.execution.failed` / `session.execution.interrupted`, eliminating the 7s blind quiet/settle poll.
    this.executionWaiters = new Map()
    this.sessionProvider = new Map()
    this.channelSessions = new Map()
    this.sessionPromptTokens = new Map()
    this.pendingHandoff = new Map()
    this.rotatedTo = new Map()
    this.sashEpisodesByChannel = readJsonSafe(join(cfg.dataDir, 'sash-episodes.json'), {}) || {}
    this.conductor = null
  }

  setConductor(conductor) {
    this.conductor = conductor
  }

  touchSessionStream(sessionID) {
    if (sessionID) this.sessionLastEventAt.set(String(sessionID), Date.now())
  }

  resolveExecutionWaiter(sessionID, result) {
    const key = String(sessionID || '')
    if (!key) return
    const waiter = this.executionWaiters.get(key)
    if (waiter) {
      this.executionWaiters.delete(key)
      waiter(result)
    }
  }

  waitForExecutionDone(sessionID, timeoutMs = 90_000) {
    const key = String(this.resolveSessionID(sessionID) || sessionID || '')
    if (!key) return Promise.resolve({ ok: true, reason: 'missing-session' })
    return new Promise((resolveDone) => {
      const timer = setTimeout(() => {
        if (this.executionWaiters.get(key) === finish) {
          this.executionWaiters.delete(key)
        }
        resolveDone({ ok: false, reason: 'timeout' })
      }, timeoutMs)
      const finish = (res) => {
        clearTimeout(timer)
        resolveDone(res)
      }
      this.executionWaiters.set(key, finish)
    })
  }

  async waitForQuiet(sessionID, quietMs = 900, maxMs = 90_000) {
    const key = String(sessionID)
    const deadline = Date.now() + maxMs
    let mark = Date.now()
    while (Date.now() < deadline) {
      const last = this.sessionLastEventAt.get(key) || 0
      if (last > mark) mark = last
      if (Date.now() - mark >= quietMs) return true
      await new Promise(r => setTimeout(r, 120))
    }
    return false
  }

  /** Id of the newest stored message, used as a baseline before prompting a new turn. */
  async lastMessageId(sessionID) {
    if (!this.oc || !sessionID) return ''
    try {
      const res = await this.oc.message.list({ sessionID })
      return extractLastOcMessageId(res?.data)
    }
    catch {
      return ''
    }
  }

  /** Assistant text produced by the turn that started after message `sinceId`. */
  async readAssistantTextSince(sessionID, sinceId, knownMsgIds = null) {
    if (!this.oc || !sessionID) return ''
    try {
      const res = await this.oc.message.list({ sessionID })
      const raw = Array.isArray(res?.data) ? res.data : []
      if (!raw.length) return ''
      let picked = []
      if (knownMsgIds instanceof Set && knownMsgIds.size > 0) {
        picked = raw.filter(m => m && !knownMsgIds.has(String(m?.info?.id || m?.id || '')))
      }
      else if (sinceId) {
        const at = raw.findIndex(m => String(m?.info?.id || m?.id || '') === String(sinceId))
        if (at >= 0) {
          // Determine list order: if `raw[0]` is newer than `raw[at]` (or `at > 0` when older messages come after),
          // newer turns live in `raw.slice(0, at)`; otherwise oldest-first stores them in `raw.slice(at + 1)`.
          const newestFirst = raw.length > 1
            && Number(raw[0]?.time?.created || 0) >= Number(raw[raw.length - 1]?.time?.created || 0)
          picked = newestFirst ? raw.slice(0, at) : raw.slice(at + 1)
        }
        else {
          picked = raw
        }
      }
      else {
        picked = raw
      }
      const assistantMsgs = picked.filter(m => (m?.type || m?.info?.role) === 'assistant')
      if (!assistantMsgs.length) return ''
      // Keep only the newest assistant turn in `picked` so old turns never repeat.
      const sorted = [...assistantMsgs].sort((a, b) => Number(a?.time?.created || 0) - Number(b?.time?.created || 0))
      const latest = sorted[sorted.length - 1]
      return (latest?.content || []).filter(p => p?.type === 'text').map(p => p.text).join('')
    }
    catch {
      return ''
    }
  }

  /**
   * Poll briefly for stored assistant text only if the stream did not emit everything already.
   * When `executionSucceeded` already fired, at most one short read is needed.
   */
  async settleTurnText(sessionID, sinceId, streamed, timeoutMs = 450, knownMsgIds = null) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const full = await this.readAssistantTextSince(sessionID, sinceId, knownMsgIds)
      if (full) {
        if (!streamed) {
          const tail = full.length > SETTLE_TEXT_TAIL_CHARS ? full.slice(-SETTLE_TEXT_TAIL_CHARS) : full
          this.broadcast(sessionID, { type: 'text', text: tail })
        }
        else if (full.startsWith(streamed)) {
          const tail = full.slice(streamed.length)
          if (tail) this.broadcast(sessionID, { type: 'text', text: tail })
        }
        return full
      }
      if (Date.now() >= deadline) return streamed
      await new Promise(r => setTimeout(r, 80))
    }
  }

  async ocSessionExists(sessionID) {
    const id = String(sessionID || '')
    if (!id || this.engineType !== 'opencode' || !this.oc) return false
    if (this.sessionOwner === this.oc && this.sessionValidated.has(id)) return true
    try {
      await this.oc.sessions.get({ sessionID: id })
      this.sessionOwner = this.oc
      this.sessionValidated.add(id)
      return true
    }
    catch {
      return false
    }
  }

  /** Whether `sessionID` (alias-resolved) names a session this process can still use. */
  async hasSession(sessionID) {
    const id = this.resolveSessionID(sessionID)
    if (!id) return false
    if (this.engineType === 'opencode' && this.oc) return this.ocSessionExists(id)
    return this.liteSessions.has(id) || existsSync(this.liteSessionFile(id))
  }

  /** Whether an SSE client subscribed with `clientSessionID` should see `eventSessionID`. */
  isSessionVisibleTo(clientSessionID, eventSessionID) {
    if (!clientSessionID || !eventSessionID) return true
    const client = String(clientSessionID)
    const evt = String(eventSessionID)
    if (client === evt) return true
    if (this.sessionAlias.get(client) === evt) return true
    // Follow auto-rotation chain briefly so active SSE listeners never miss first tokens of the new session.
    let cur = this.rotatedTo.get(client)
    for (let i = 0; i < 6 && cur; i++) {
      if (cur === evt) return true
      cur = this.rotatedTo.get(cur)
    }
    return false
  }

  resolveSessionID(sessionID) {
    const id = sessionID ? String(sessionID) : this.currentSession
    if (!id) return id
    return this.sessionAlias.get(id) || id
  }

  setListenPort(port) {
    this.livePort = port
  }

  getInfo() {
    return {
      engineType: this.engineType,
      requestedMode: this.cfg.engineMode,
      activeModel: this.activeModel,
      models: this.cfg.models,
      workerModel: this.getWorkerModelId(),
      workerBaseUrl: this.cfg.workerBaseUrl || this.cfg.llmBaseUrl,
      sdkPresent: Boolean(resolveOpenCodeSdkEntry(this.cfg)),
      sdkError: this.sdkError || undefined,
      ptyUsingFallback: true,
    }
  }

  readSessionsIndex() {
    const list = readJsonSafe(this.cfg.sessionsIndexFile, [])
    return Array.isArray(list) ? list : []
  }

  recordSessionMeta(sessionID, patch = {}) {
    if (!sessionID) return
    const list = this.readSessionsIndex()
    const idx = list.findIndex(s => s.id === sessionID)
    const now = new Date().toISOString()
    const next = {
      id: sessionID,
      title: patch.title || list[idx]?.title || 'AIRI 无头助手',
      model: patch.model || list[idx]?.model || this.activeModel,
      channel: patch.channel || list[idx]?.channel || 'studio',
      lastPromptTokens: patch.lastPromptTokens ?? list[idx]?.lastPromptTokens ?? 0,
      createdAt: list[idx]?.createdAt || now,
      updatedAt: patch.touchUpdatedAt === false ? (list[idx]?.updatedAt || now) : now,
      lastPreview: patch.lastPreview ?? list[idx]?.lastPreview ?? '',
      turns: (list[idx]?.turns || 0) + (patch.incTurn ? 1 : 0),
    }
    if (idx >= 0) list[idx] = next
    else list.unshift(next)
    writeJsonAtomic(this.cfg.sessionsIndexFile, list.slice(0, 60))
  }

  /** Effective per-reply output ceiling (config.mjs → AIRI_MAX_OUTPUT_TOKENS, default 320). */
  maxOutputTokens() {
    const n = Number(this.cfg?.maxOutputTokens)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_OUTPUT_TOKENS
  }

  /** Context ceiling written into opencode.json so OpenCode's native auto-compaction triggers before bloat. */
  maxContextTokens() {
    const n = Number(this.cfg?.maxContextTokens)
    return Number.isFinite(n) && n >= 8192 ? Math.floor(n) : 64000
  }

  workerContextTokens() {
    const n = Number(this.cfg?.workerContextTokens)
    return Number.isFinite(n) && n >= 8192 ? Math.floor(n) : 96000
  }

  writeOpenCodeWorkspaceConfig() {
    syncPersonaAgentsMd(this.cfg)
    const compat = this.cfg.detectedCompat || {}
    const useLocalPool = !this.cfg.llmApiKey && (compat.oc2api || compat.workbuddy)
    const freeIds = ['hy4flash-free', 'hy4-flash-free', 'deepseek-v4.1-flash-free']
    // The host only forwards `options.maxTokens` when it is a number, and the prompt endpoint
    // (`sessions.prompt`) does not accept it at all, so the output ceiling has to live in the
    // provider config: `limit.output` becomes `max_tokens` for every call of this model.
    const outputLimit = this.maxOutputTokens()
    const contextLimit = this.maxContextTokens()
    const workerContextLimit = this.workerContextTokens()
    const modelEntries = Object.fromEntries(
      this.cfg.models.map(id => [id, { name: id, limit: { context: contextLimit, output: outputLimit } }]),
    )
    const workerBaseUrl = String(this.cfg.workerBaseUrl || this.cfg.llmBaseUrl || '').trim().replace(/\/+$/, '')
    const workerApiKey = String(this.cfg.workerApiKey || this.cfg.llmApiKey || 'sk-empty').trim()
    const workerModels = [...new Set([
      ...(this.cfg.workerModel ? [this.cfg.workerModel] : []),
      ...this.cfg.models,
    ])]
    const workerModelEntries = Object.fromEntries(
      workerModels.map(id => [id, { name: id, limit: { context: workerContextLimit, output: Math.max(8192, outputLimit) } }]),
    )
    const providers = {
      airi: {
        npm: '@ai-sdk/openai-compatible',
        name: 'airi',
        options: {
          baseURL: this.cfg.llmBaseUrl,
          apiKey: this.cfg.llmApiKey || 'sk-empty',
        },
        models: modelEntries,
      },
      'airi-worker': {
        npm: '@ai-sdk/openai-compatible',
        name: 'airi-worker',
        options: {
          baseURL: workerBaseUrl,
          apiKey: workerApiKey,
        },
        models: workerModelEntries,
      },
    }
    if (compat.oc2api) {
      providers.o2a = {
        npm: '@ai-sdk/openai-compatible',
        name: 'o2a',
        options: { baseURL: 'http://127.0.0.1:7864/v1', apiKey: 'oc2api-local-key' },
        models: Object.fromEntries(freeIds.map(id => [id, { name: id }])),
      }
    }
    if (compat.workbuddy) {
      const workbuddyApiKey = String(this.cfg.workbuddyApiKey || resolveWorkbuddyApiKey()).trim()
      providers.workbuddy = {
        npm: '@ai-sdk/openai-compatible',
        name: 'workbuddy',
        options: { baseURL: 'http://127.0.0.1:7863/v1', apiKey: workbuddyApiKey },
        models: Object.fromEntries([
          ...freeIds,
          'deepseek-v4.1-flash',
          'deepseek-v4-pro',
          'hy4flash',
          'deepseek-v4-flash',
          'glm-5.3',
          'glm-5.3-flash',
          'quick-answer',
          'minimax-m3.1-flash',
        ].map(id => [id, { name: id }])),
      }
    }

    const mcp = {
      airi_builtin: {
        type: 'remote',
        url: `http://127.0.0.1:${this.livePort}/mcp`,
        enabled: true,
      },
      ...this.cfg.remoteMcps,
    }
    if (compat.agentComm && !mcp.agent_comm) {
      mcp.agent_comm = { type: 'remote', url: 'http://127.0.0.1:18795/mcp', enabled: true }
    }
    if (compat.feyagate && !mcp.feyagate) {
      mcp.feyagate = { type: 'remote', url: 'http://127.0.0.1:38081/mcp', enabled: true }
    }
    const gameRes = resolveGameResourcesDir()
    if (gameRes.hasGamePackMcp && !mcp.game_pack) {
      mcp.game_pack = {
        type: 'local',
        command: [process.execPath, gameRes.gamePackMcp],
        enabled: true,
      }
    }
    if (gameRes.hasGameOrchMcp && !mcp.game_orch) {
      mcp.game_orch = {
        type: 'local',
        command: [process.execPath, gameRes.gameOrchMcp],
        environment: { OC_BRAIN_URL: `http://127.0.0.1:${this.livePort || this.cfg.port || 18810}` },
        enabled: true,
      }
    }
    if (compat.stardewMcp && !mcp.stardew)
      mcp.stardew = { type: 'remote', url: 'http://127.0.0.1:18080/mcp', enabled: true }
    if (compat.factorioMcp && !mcp.factorio)
      mcp.factorio = { type: 'remote', url: 'http://127.0.0.1:18084/mcp', enabled: true }
    if (compat.rimworldMcp && !mcp.rimworld)
      mcp.rimworld = { type: 'remote', url: 'http://127.0.0.1:18087/mcp', enabled: true }
    if (compat.minecraftMcp && !mcp.minecraft)
      mcp.minecraft = { type: 'remote', url: 'http://127.0.0.1:18083/mcp', enabled: true }
    if (gameRes.hasBetterGiMcp && !mcp.bettergi) {
      const betterGiRoot = String(process.env.DSH_GAME_DAILY_BETTERGI_ROOT || process.env.BETTERGI_ROOT || '').trim()
      mcp.bettergi = {
        type: 'local',
        command: [process.execPath, gameRes.betterGiMcp],
        environment: {
          ...(betterGiRoot ? { BETTERGI_ROOT: betterGiRoot, DSH_GAME_DAILY_BETTERGI_ROOT: betterGiRoot } : {}),
          ...(gameRes.hasBetterGiSkillScripts ? { BETTERGI_SKILL_DIR: gameRes.betterGiSkillScripts } : {}),
          BETTERGI_MCP: gameRes.betterGiMcp,
          AIRI_DAILY_GRIND: '1',
        },
        enabled: true,
      }
    }
    if (gameRes.hasDailyGrindMcp && !mcp.daily_grind) {
      mcp.daily_grind = {
        type: 'local',
        command: [process.execPath, gameRes.dailyGrindMcp],
        environment: {
          AIRI_DAILY_GRIND: '1',
          ...(gameRes.hasBetterGiSkillScripts ? { BETTERGI_SKILL_DIR: gameRes.betterGiSkillScripts } : {}),
        },
        enabled: true,
      }
    }
    if (this.cfg.vrcProxyUrl) {
      mcp.vrc_library = {
        type: 'remote',
        url: `${this.cfg.vrcProxyUrl}/mcp`,
        enabled: true,
      }
    }
    const defaultModelRef = useLocalPool
      ? (compat.oc2api ? `o2a/${freeIds[0]}` : `workbuddy/${freeIds[0]}`)
      : `airi/${this.activeModel}`
    if (useLocalPool && this.activeModel === 'deepseek-chat') {
      this.activeModel = freeIds[0]
    }
    // opencode 不认 `enabled`，只认 `disabled`：先统一翻译，再决定要不要摘内置工具。
    const mcpForOpenCode = Object.fromEntries(
      Object.entries(mcp).map(([name, entry]) => [name, normalizeMcpEntry(entry)]),
    )
    this.lastMcpServers = mcpForOpenCode
    const permissions = trimBuiltinPermissions()
    const ocConfig = {
      $schema: 'https://opencode.ai/config.json',
      provider: providers,
      model: defaultModelRef,
      websearch: false,
      compaction: {
        auto: true,
        background: true,
      },
      mcp: mcpForOpenCode,
      ...(permissions ? { permissions } : {}),
    }
    mkdirSync(this.cfg.workspaceDir, { recursive: true })
    writeFileSync(join(this.cfg.workspaceDir, 'opencode.json'), `${JSON.stringify(ocConfig, null, 2)}\n`, 'utf8')
    syncWorkspaceToolCatalog(this.cfg, { builtinTools: BUILTIN_TOOLS, mcpServers: mcpForOpenCode })
  }

  async reloadWithConfig(nextCfg) {
    this.cfg = nextCfg
    if (this.cfg.models.length > 0 && !this.cfg.models.includes(this.activeModel)) {
      this.activeModel = this.cfg.models[0]
    }
    this.sessionProvider.clear()
    await this.dispose()
    return await this.init()
  }

  async init() {
    this.writeOpenCodeWorkspaceConfig()
    if (this.cfg.engineMode === 'lite') {
      this.engineType = 'lite'
      return this.getInfo()
    }

    const sdkEntry = resolveOpenCodeSdkEntry(this.cfg)
    if (!sdkEntry) {
      this.engineType = 'lite'
      this.sdkError = this.cfg.engineMode === 'opencode' ? '未找到 @opencode/sdk，自动降级为内置轻量工具内核' : ''
      return this.getInfo()
    }

    try {
      safeInstallPtyHooks()
      const mod = await import(pathToFileURL(sdkEntry).href)
      const OpenCode = mod.OpenCode || mod.default?.OpenCode || mod
      if (typeof OpenCode?.create !== 'function') {
        throw new Error('OpenCode.create missing in SDK entry')
      }
      const createOptions = { config: { directory: this.cfg.workspaceDir } }
      // Sessions must survive a brain restart: the SDK defaults `database.path` to
      // `:memory:`, which throws every session away on exit, so the next turn re-sends the
      // whole conversation as fresh input (~43k prompt) and the cache hit rate collapses.
      // Pin the session store to a file inside the data dir (not the workspace).
      const sessionDbPath = join(this.cfg.dataDir, 'opencode-session.db')
      try {
        this.oc = await OpenCode.create({ ...createOptions, database: { path: sessionDbPath } })
        this.sessionDbPath = sessionDbPath
        if (!existsSync(sessionDbPath)) {
          console.warn(`[engine] opencode 会话库未落盘，持久化可能未生效: ${sessionDbPath}`)
        }
      }
      catch (dbErr) {
        // Persistence must never keep the brain from starting: warn loudly, then fall back
        // to the SDK default `:memory:` host so tools keep working this run.
        const dbMessage = dbErr instanceof Error ? dbErr.message : String(dbErr)
        this.sessionDbPath = ''
        this.sessionDbWarn = dbMessage
        console.warn(`[engine] opencode 会话库持久化失败，回落 :memory: (${sessionDbPath}): ${dbMessage}`)
        this.oc = await OpenCode.create(createOptions)
      }
      this.engineType = 'opencode'
      this.sdkError = ''
      if (!this.eventLoopStarted) {
        this.eventLoopStarted = true
        void this.pumpOpenCodeEvents()
      }
    }
    catch (err) {
      this.oc = null
      this.engineType = 'lite'
      this.sdkError = err instanceof Error ? err.message : String(err)
    }
    return this.getInfo()
  }

  async pumpOpenCodeEvents() {
    if (!this.oc?.events?.subscribe) return
    try {
      for await (const ev of this.oc.events.subscribe()) {
        const d = ev?.data || {}
        const sid = d.sessionID || d.sessionId || d?.part?.sessionID
        if (sid && this.conductor?.ownsSession?.(sid)) {
          this.conductor.handleOpenCodeEvent(ev)
          continue
        }
        this.touchSessionStream(sid)
        if (ev.type === 'session.text.delta') {
          const delta = d.delta ?? d.text ?? ''
          if (delta) {
            const key = d.sessionID ? String(d.sessionID) : ''
            const seen = key ? (this.sessionStreamedText.get(key) || '') : ''
            if (key) this.sessionStreamedText.set(key, seen + delta)
            this.broadcast(d.sessionID, { type: 'text', text: delta })
          }
        }
        else if (ev.type === 'session.text.ended') {
          const full = typeof d.text === 'string' ? d.text : ''
          const key = d.sessionID ? String(d.sessionID) : ''
          const seen = key ? (this.sessionStreamedText.get(key) || '') : ''
          if (full && key) {
            if (!seen) {
              this.sessionStreamedText.set(key, full)
              this.broadcast(d.sessionID, { type: 'text', text: full })
            }
            else if (full.startsWith(seen) && full.length > seen.length) {
              const tail = full.slice(seen.length)
              this.sessionStreamedText.set(key, full)
              this.broadcast(d.sessionID, { type: 'text', text: tail })
            }
          }
        }
        else if (ev.type === 'session.reasoning.delta') {
          this.broadcast(d.sessionID, { type: 'reasoning', text: d.delta ?? '' })
        }
        else if (ev.type === 'session.tool.input.started') {
          // The concrete tool name is announced here (with the same id `session.tool.called`
          // and `session.tool.success` later carry), so remember it before the call event.
          const key = d.id || d.callID || d.part?.id || d.part?.callID || ''
          const info = resolveToolInfo(d)
          if (key && info.name) this.toolNames.set(key, info.name)
          if (key && (info.builtinName || info.displayName))
            this.toolDisplay.set(key, { displayName: info.displayName, source: info.source, builtinName: info.builtinName })
        }
        else if (ev.type === 'session.tool.input.delta' || ev.type === 'session.tool.input.ended' || ev.type === 'session.tool.progress') {
          // Streaming input/metadata only; nothing to forward.
        }
        else if (ev.type === 'session.tool.called') {
          const key = d.id || d.part?.id || d.part?.callID || d.callID || ''
          const info = resolveToolInfo(d)
          const stored = key ? this.toolDisplay.get(key) : null
          const name = info.name || (key ? this.toolNames.get(key) : '') || ''
          const view = info.builtinName
            ? info
            : (stored?.builtinName ? { displayName: stored.displayName, source: 'builtin', builtinName: stored.builtinName } : info)
          if (key && name) this.toolNames.set(key, name)
          if (key) this.toolDisplay.set(key, view)
          this.broadcast(d.sessionID, {
            type: 'tool.start',
            id: d.id,
            name: name || 'tool',
            displayName: view.displayName || name || 'tool',
            source: view.source || 'opencode',
            input: d.input || d.args || d.part?.state?.input || null,
          })
        }
        else if (ev.type === 'session.tool.success' || ev.type === 'session.tool.failed') {
          const key = d.id || d.part?.id || d.part?.callID || d.callID || ''
          const own = resolveToolName(d)
          const info = resolveToolInfo(d)
          const stored = key ? this.toolDisplay.get(key) : null
          if (key && own) this.toolNames.set(key, own)
          const name = own || (key ? this.toolNames.get(key) : '') || 'tool'
          const view = info.builtinName
            ? info
            : (stored?.builtinName ? { displayName: stored.displayName, source: 'builtin', builtinName: stored.builtinName } : info)
          this.broadcast(d.sessionID, {
            type: 'tool.end',
            id: d.id,
            name,
            displayName: view.displayName || name,
            source: view.source || 'opencode',
            ok: sdkOutcome({ type: ev.type, data: d }, name) === 'done',
            outcome: sdkOutcome({ type: ev.type, data: d }, name),
            truncated: Boolean(d.metadata?.truncated || d.part?.state?.metadata?.truncated),
            text: JSON.stringify(d.content ?? d.output ?? d.error ?? '').slice(0, 2000),
          })
        }
        else if (ev.type === 'session.step.ended' && d.tokens) {
          const measuredPrompt = Number(d.tokens.input || 0) + Number(d.tokens.cache?.read || 0)
          if (d.sessionID && measuredPrompt > 0) {
            const sidKey = String(d.sessionID)
            this.sessionPromptTokens.set(sidKey, measuredPrompt)
            this.recordSessionMeta(sidKey, { lastPromptTokens: measuredPrompt, touchUpdatedAt: false })
          }
          this.broadcast(d.sessionID, {
            type: 'usage',
            // Attribution: without these three a usage event cannot be tied to a session
            // or a model, so token accounting can only guess from timing.
            sessionID: d.sessionID || null,
            model: this.activeModel,
            source: 'engine',
            input: d.tokens.input,
            output: d.tokens.output,
            cacheRead: d.tokens.cache?.read ?? 0,
            cost: d.cost ?? 0,
          })
        }
        else if (ev.type === 'session.execution.succeeded') {
          this.resolveExecutionWaiter(d.sessionID, { ok: true })
        }
        else if (ev.type === 'session.execution.failed' || ev.type === 'session.execution.interrupted') {
          this.resolveExecutionWaiter(d.sessionID, {
            ok: false,
            interrupted: ev.type.endsWith('interrupted'),
            error: d.error?.message || d.error || d.message || '执行失败',
          })
        }
      }
    }
    catch {}
  }

  liteSessionFile(sessionID) {
    return join(this.cfg.dataDir, 'sessions', `${String(sessionID).replace(/[^\w.-]/g, '_')}.json`)
  }

  loadLiteMessages(sessionID) {
    if (this.liteSessions.has(sessionID)) return this.liteSessions.get(sessionID)
    const file = this.liteSessionFile(sessionID)
    if (!existsSync(file)) return []
    const saved = readJsonSafe(file, [])
    return Array.isArray(saved) ? saved : []
  }

  saveLiteMessages(sessionID, msgs) {
    this.liteSessions.set(sessionID, msgs)
    writeJsonAtomic(this.liteSessionFile(sessionID), msgs.slice(-80))
  }

  /**
   * Session-layer token ceiling actually used by the token rule.
   *
   * `sessionMaxTokens` has to stay *below* `maxContextTokens` (the value written into
   * opencode.json as `limit.context`), otherwise OpenCode compacts the session on its own first
   * and `measuredTokens >= sessionMaxTokens` practically never fires — the session rule silently
   * loses control. When the two are equal (or the session ceiling is above it), derive 0.85 ×
   * context instead. A ceiling already below the context window (e.g. the live 56000) is a
   * deliberate operator choice and is returned untouched.
   */
  effectiveSessionMaxTokens() {
    const raw = Number(this.cfg?.sessionMaxTokens ?? DEFAULT_SESSION_MAX_TOKENS)
    // 0 是运维显式表达的「关掉 token 轮转」（clampNonNegativeInt 会照收 0），必须保持关闭：
    // 回落到默认值会把「关掉」变成「启用轮转 @54400」，语义正好相反。
    if (raw === 0) return 0
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SESSION_MAX_TOKENS
    const contextLimit = Number(this.cfg?.maxContextTokens ?? 0)
    if (Number.isFinite(contextLimit) && contextLimit > 0 && raw >= contextLimit)
      return Math.max(1, Math.floor(contextLimit * 0.85))
    return raw
  }

  inspectRotationNeed(sessionID, meta, nowMs = Date.now()) {
    if (!sessionID || !meta || Number(meta.turns || 0) <= 0) return null
    const turns = Number(meta.turns || 0)
    const maxTurns = Number(this.cfg?.sessionMaxTurns ?? 24)
    if (Number.isFinite(maxTurns) && maxTurns > 0 && turns >= maxTurns) {
      return { reason: 'turns', detail: `本段会话已满 ${turns} 轮，已自动开启新会话并保留衔接要点` }
    }
    // 工具输出会计入 measuredPrompt（一次排查就能把 input+cache 顶到 40k+），但那是短会话里的
    // 一次性峰值，不是上下文真的膨胀。少于这个轮数时不做 token 轮转，只留 turns/idle 两条规则。
    const rawMinTurns = Number(this.cfg?.sessionMinTurnsBeforeTokenRotate ?? 4)
    const minTurns = Number.isFinite(rawMinTurns) ? Math.max(0, Math.floor(rawMinTurns)) : 4
    const maxTokens = this.effectiveSessionMaxTokens()
    const measuredTokens = this.sessionPromptTokens.get(sessionID) || Number(meta.lastPromptTokens || 0)
    if (turns >= minTurns && Number.isFinite(maxTokens) && maxTokens > 0 && measuredTokens >= maxTokens) {
      return { reason: 'tokens', detail: `上下文已达 ${(measuredTokens / 1000).toFixed(1)}k tokens，已自动开启新会话防止膨胀` }
    }
    const idleMins = Number(this.cfg?.sessionIdleRotateMinutes ?? 45)
    if (Number.isFinite(idleMins) && idleMins > 0 && turns >= 4 && meta.updatedAt) {
      const lastTs = Date.parse(meta.updatedAt)
      if (Number.isFinite(lastTs) && (nowMs - lastTs) >= idleMins * 60_000) {
        const gapMin = Math.floor((nowMs - lastTs) / 60_000)
        return { reason: 'idle', detail: `距上次交流已间隔 ${gapMin} 分钟，已自动开启新会话并保留衔接要点` }
      }
    }
    return null
  }

  async buildSessionHandoff(sessionID, reasonDetail = '', channel = 'studio') {
    if (!sessionID) return ''
    let items = []
    if (this.engineType === 'opencode' && this.oc) {
      try {
        const res = await this.oc.message.list({ sessionID })
        items = mapOcRawToSimpleMessages(Array.isArray(res?.data) ? res.data : [], 6)
      }
      catch {}
    }
    else {
      items = this.loadLiteMessages(sessionID)
        .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .slice(-6)
        .map(m => ({ role: m.role, content: String(m.content || '') }))
    }
    const lines = items
      .map((m) => {
        const clean = stripInjectedTurnContext(String(m.content || '')).replace(/\s+/g, ' ').trim()
        if (!clean) return ''
        const clipped = clean.length > 140 ? `${clean.slice(0, 140)}…` : clean
        return `- ${m.role === 'user' ? '主人' : '你'}: ${clipped}`
      })
      .filter(Boolean)
    if (!lines.length) return ''

    // SASH++ Upper Sash sliding episodes: preserve chronological key decisions across multiple sawtooth session resets.
    const chKey = String(channel || 'studio')
    const prevList = Array.isArray(this.sashEpisodesByChannel[chKey]) ? this.sashEpisodesByChannel[chKey] : []
    const userSnippet = items.filter(m => m.role === 'user').map(m => stripInjectedTurnContext(m.content).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(-2).join(' / ').slice(0, 120)
    const botSnippet = items.filter(m => m.role === 'assistant').map(m => m.content.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(-1)[0]?.slice(0, 110) || ''
    // 用户片段为空时（窗口里只剩工具步或 assistant 记录）退到 lastPreview / 切分原因，
    // 别写死"话题推进"这种零信息占位——它会让下一次 handoff 看起来像有内容其实什么也没记住。
    let metaPreview = ''
    try {
      metaPreview = String(this.readSessionsIndex().find(s => s.id === sessionID)?.lastPreview || '').replace(/\s+/g, ' ').trim()
    }
    catch {}
    const topicFallback = userSnippet
      || metaPreview.slice(0, 120)
      || `（本段无可提取的用户原话，切分原因：${String(reasonDetail || 'sawtooth')}）`
    const episodeEntry = {
      at: new Date().toISOString().slice(11, 16),
      reason: String(reasonDetail || 'sawtooth').slice(0, 40),
      summary: `${topicFallback}${botSnippet ? ` -> ${botSnippet}` : ''}`,
    }
    const nextEpisodes = [...prevList, episodeEntry].slice(-12)
    this.sashEpisodesByChannel[chKey] = nextEpisodes
    writeJsonAtomic(join(this.cfg.dataDir, 'sash-episodes.json'), this.sashEpisodesByChannel)

    const upperBlock = nextEpisodes.length > 1
      ? `[SASH 上层情节记忆（跨 ${nextEpisodes.length} 次会话锯齿保留，最新在后）]\n${nextEpisodes.slice(0, -1).map((e, i) => `${i + 1}. [${e.at}] ${e.summary}`).join('\n')}\n\n`
      : ''
    return `${upperBlock}[自动新会话衔接（${reasonDetail || '防上下文膨胀切分'}）· 以下仅作背景记忆，不必机械复述]\n${lines.join('\n')}`
  }

  peekPendingHandoff(sessionID) {
    return this.pendingHandoff.get(String(sessionID || '')) || ''
  }

  clearPendingHandoff(sessionID) {
    const key = String(sessionID || '')
    if (this.pendingHandoff.has(key)) this.pendingHandoff.delete(key)
  }

  /**
   * Move a pending handoff when a session id is aliased onto a new one. Without this the digest
   * stays keyed by the id nobody resolves to any more, so `peekPendingHandoff()` can never find it
   * again: the handoff is silently lost (and leaks in the map). Both alias sites call this.
   */
  carryHandoffAlias(fromKey, toKey) {
    const from = String(fromKey || '')
    const to = String(toKey || '')
    if (!from || !to || from === to) return ''
    const carried = this.pendingHandoff.get(from) || ''
    if (!carried) return ''
    this.pendingHandoff.delete(from)
    // 目标键若已有 digest（同一次 turn 里先记录、后换键），保留它，不要覆盖。
    if (!this.pendingHandoff.has(to)) this.pendingHandoff.set(to, carried)
    return carried
  }

  /**
   * @deprecated Do NOT use on the turn path. This is read-and-delete: if the following
   * `sessions.prompt` fails the handoff is gone forever, which is exactly the original amnesia
   * bug. Turn paths use `peekPendingHandoff()` + `clearPendingHandoff()` after success. No
   * production caller remains; kept only for external compatibility.
   */
  consumePendingHandoff(sessionID) {
    const key = String(sessionID || '')
    const digest = this.pendingHandoff.get(key) || ''
    if (digest) this.pendingHandoff.delete(key)
    return digest
  }

  async ensureSession(title, requestedId = null, reset = false, options = {}) {
    const requested = requestedId ? String(requestedId) : null
    const requestedMeta = requested ? this.readSessionsIndex().find(s => s.id === requested) : null
    const channel = options?.channel === 'workspace'
      ? 'workspace'
      : (options?.channel === 'studio'
          ? 'studio'
          : (options?.channel === 'qq'
              ? 'qq'
              : (requestedMeta?.channel === 'workspace' ? 'workspace' : 'studio')))
    if (reset) {
      this.channelSessions.delete(channel)
      if (channel === 'studio' || !requestedId) this.currentSession = null
    }
    const ocMode = this.engineType === 'opencode' && Boolean(this.oc)
    const channelCurrent = this.channelSessions.get(channel) || (channel === 'studio' ? this.currentSession : null)
    const candidate = requested ? (this.sessionAlias.get(requested) || requested) : channelCurrent

    if (candidate) {
      // In opencode mode an id is only usable if the current embedded host still knows
      // it; a session from a previous brain process must be replaced, not trusted.
      if (!ocMode || await this.ocSessionExists(candidate)) {
        if (channel === 'studio' || !this.currentSession) this.currentSession = candidate
        this.channelSessions.set(channel, candidate)
        if (requested) this.sessionAlias.set(requested, candidate)
        this.recordSessionMeta(candidate, { title, channel, touchUpdatedAt: false })
        return {
          sessionID: candidate,
          model: channel === 'workspace' ? this.getWorkerModelId() : this.activeModel,
          channel,
        }
      }
      this.sessionAlias.delete(candidate)
      this.sessionValidated.delete(candidate)
    }

    let createdId = ''
    if (ocMode) {
      const s = await this.oc.sessions.create({
        title: title || (channel === 'workspace' ? '大肥鱼工作舱' : 'AIRI 无头助手'),
        location: { directory: this.cfg.workspaceDir },
      })
      createdId = s.id
      this.sessionOwner = this.oc
      this.sessionValidated.add(createdId)
      // Only the caller's own id is remapped, and only onto the session that *replaced it*
      // (that id no longer names anything in this host). Never alias some other session
      // from the index onto this one: doing so let a stray request with a made-up id
      // hijack the conversation the desktop UI was showing.
      if (requested && requested !== createdId) {
        this.sessionAlias.set(requested, createdId)
        // The handoff may be keyed by the id that just stopped existing; carry it across the alias
        // so the first turn of the replacement session can still read the previous session's digest.
        this.carryHandoffAlias(requested, createdId)
      }
      const providerID = channel === 'workspace' ? 'airi-worker' : 'airi'
      const modelID = channel === 'workspace' ? this.getWorkerModelId() : this.activeModel
      try {
        await this.oc.sessions.switchModel({
          sessionID: createdId,
          model: { providerID, id: modelID },
        })
        this.sessionProvider.set(createdId, `${providerID}:${modelID}`)
      }
      catch {}
    }
    else {
      createdId = `lite-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      this.saveLiteMessages(createdId, [])
    }

    if (channel === 'studio' || !this.currentSession) this.currentSession = createdId
    this.channelSessions.set(channel, createdId)
    this.recordSessionMeta(createdId, {
      title: title || (channel === 'workspace' ? '大肥鱼工作舱' : 'AIRI 无头助手'),
      channel,
    })
    return {
      sessionID: createdId,
      model: channel === 'workspace' ? this.getWorkerModelId() : this.activeModel,
      channel,
    }
  }

  getWorkerModelId() {
    return String(this.cfg?.workerModel || '').trim() || this.activeModel
  }

  async ensureSessionProvider(sessionID, channel = 'studio', overrideProvider = '') {
    if (this.engineType !== 'opencode' || !this.oc?.sessions?.switchModel || !sessionID) return
    const desiredProvider = overrideProvider || (channel === 'workspace' ? 'airi-worker' : 'airi')
    const desiredModelId = desiredProvider === 'airi-worker' ? this.getWorkerModelId() : this.activeModel
    const key = `${desiredProvider}:${desiredModelId}`
    if (this.sessionProvider.get(sessionID) === key) return
    try {
      await this.oc.sessions.switchModel({
        sessionID,
        model: { providerID: desiredProvider, id: desiredModelId },
      })
      this.sessionProvider.set(sessionID, key)
    }
    catch {}
  }

  async switchModel(model) {
    const clean = String(model || '').trim()
    if (!clean) throw new Error('model name required')
    this.activeModel = clean
    this.sessionProvider.clear()
    if (this.engineType === 'opencode' && this.oc && this.currentSession) {
      await this.oc.sessions.switchModel({
        sessionID: this.currentSession,
        model: { providerID: 'airi', id: clean },
      }).then(() => {
        this.sessionProvider.set(this.currentSession, `airi:${clean}`)
      }).catch(() => {})
    }
    if (this.currentSession) {
      this.recordSessionMeta(this.currentSession, { model: clean })
    }
    return { ok: true, model: this.activeModel, sessionID: this.currentSession }
  }

  async getState(sessionID, channel = 'studio') {
    const id = this.resolveSessionID(sessionID)
    if (!id) return { sessionID: null, model: this.activeModel, messages: [] }
    const pack = ensurePersonaPack(this.cfg)
    if (this.engineType === 'opencode' && this.oc) {
      try {
        const res = await this.oc.message.list({ sessionID: id })
        const raw = Array.isArray(res?.data) ? res.data : []
        // The host stores one timeline of typed entries per session: `user` (text),
        // `assistant` (content parts) plus non-message entries like `idle` / `model-switched`.
        const messages = raw
          .filter(m => m?.type === 'user' || m?.type === 'assistant')
          .map((m, idx) => ({
            id: m.id || String(idx),
            role: m.type,
            text: m.type === 'user'
              ? stripInjectedTurnContext(String(m.text || ''))
              : cleanAssistantOutput((m.content || []).filter(p => p?.type === 'text').map(p => p.text).join(''), pack, channel),
          }))
        return { sessionID: id, model: this.activeModel, messages }
      }
      catch {}
    }
    const msgs = this.loadLiteMessages(id)
      .filter(m => m.role === 'user' || (m.role === 'assistant' && m.content))
      .map((m, idx) => ({
        id: `${id}-${idx}`,
        role: m.role,
        text: m.role === 'assistant' ? cleanAssistantOutput(m.content, pack, channel) : String(m.content || ''),
      }))
    return { sessionID: id, model: this.activeModel, messages: msgs }
  }

  async chat(text, requestedSessionId, options = {}) {
    // A blank prompt must not create a session or reach the model: that is half of how the
    // UI ended up talking into an empty session that nobody was watching.
    if (!String(text ?? '').trim()) return { ok: false, error: 'empty text' }
    // An id the caller made up is rejected instead of being silently turned into a session
    // (or redirected onto whatever session happened to be current). Want a fresh session?
    // Omit the id.
    if (requestedSessionId && !(await this.hasSession(requestedSessionId)))
      return { ok: false, error: 'unknown session' }
    const channel = options?.channel === 'workspace' ? 'workspace' : (options?.channel === 'qq' ? 'qq' : 'studio')
    const rawReq = requestedSessionId ? String(requestedSessionId) : null
    let targetId = rawReq ? (this.sessionAlias.get(rawReq) || rawReq) : (this.channelSessions.get(channel) || (channel === 'studio' ? this.currentSession : null))
    const sessionsIndex = this.readSessionsIndex()
    let targetMeta = targetId ? sessionsIndex.find(s => s.id === targetId) : null

    let sessionID = ''
    let rotatedFrom = ''
    let rotateReason = ''
    let rotateMessage = ''

    // Isolate studio vs workspace channels cleanly so 90k chat logs never bleed into gpt-6.2-sol.
    if (
      targetId && targetMeta?.channel && targetMeta.channel !== channel
      && (targetMeta.channel === 'studio' || targetMeta.channel === 'workspace')
      && (channel === 'studio' || channel === 'workspace')
      && Number(targetMeta.turns || 0) > 0
    ) {
      const channelSid = this.channelSessions.get(channel) || null
      targetId = channelSid
      targetMeta = targetId ? sessionsIndex.find(s => s.id === targetId) : null
      if (!targetId) {
        const isolated = await this.ensureSession(channel === 'workspace' ? '大肥鱼工作舱' : '大肥鱼 OpenCode', null, true, { channel })
        sessionID = isolated.sessionID
        rotatedFrom = rawReq || ''
        rotateReason = 'channel-isolated'
        rotateMessage = channel === 'workspace' ? '工作舱已自动隔离为独立会话' : '已切回独立主聊天会话'
        if (rotatedFrom) {
          this.rotatedTo.set(rotatedFrom, sessionID)
          this.broadcast(rotatedFrom, { type: 'session', sessionID, previousSessionID: rotatedFrom, channel, reason: rotateReason, message: rotateMessage })
        }
      }
    }

    if (!sessionID) {
      const rot = this.inspectRotationNeed(targetId, targetMeta)
      if (rot) {
        const handoff = await this.buildSessionHandoff(targetId, rot.detail, channel)
        const fresh = await this.ensureSession(channel === 'workspace' ? '大肥鱼工作舱' : '大肥鱼 OpenCode', null, true, { channel })
        sessionID = fresh.sessionID
        if (handoff) this.pendingHandoff.set(sessionID, handoff)
        rotatedFrom = targetId
        rotateReason = rot.reason
        rotateMessage = rot.detail
        this.rotatedTo.set(targetId, sessionID)
        this.broadcast(targetId, { type: 'session', sessionID, previousSessionID: targetId, channel, reason: rotateReason, message: rotateMessage })
      }
      else {
        const ensured = await this.ensureSession(channel === 'workspace' ? '大肥鱼工作舱' : undefined, targetId, false, { channel })
        sessionID = ensured.sessionID
      }
    }

    this.aborted.delete(sessionID)
    this.recordSessionMeta(sessionID, { lastPreview: String(text).slice(0, 60), channel, incTurn: true })

    if (this.engineType === 'opencode' && this.oc) {
      void this.runOpenCodeTurn(sessionID, text, channel)
    }
    else {
      void this.runLiteTurn(sessionID, text, channel)
    }
    const turnModel = channel === 'workspace' ? this.getWorkerModelId() : this.activeModel
    return {
      sessionID,
      model: turnModel,
      accepted: true,
      engine: this.engineType,
      channel,
      ...(rotatedFrom ? { rotatedFrom, rotateReason, rotateMessage } : {}),
    }
  }

  get recentAuditEvents() {
    return this.auditLogger ? this.auditLogger.recent() : []
  }

  recordAuditEvent(evt) {
    if (!evt || typeof evt !== 'object' || !this.auditLogger) return { ok: false, reasonCode: 'AUDIT_DISABLED' }
    return this.auditLogger.log(evt)
  }

  async abort(sessionID, targetTaskId) {
    const id = this.resolveSessionID(sessionID)
    if (id) {
      this.aborted.add(id)
      const active = this.activeTurnBySession.get(String(id))
      if (active && (!targetTaskId || active.taskId === targetTaskId)) {
        if (!active.ac.signal.aborted) {
          this.taskStore?.requestCancel?.(active.taskId, 'abort_requested')
          active.ac.abort()
        }
      }
      const legacyAc = this.liteAbortControllers.get(String(id))
      if (legacyAc && !legacyAc.signal.aborted && (!targetTaskId || active?.taskId === targetTaskId)) {
        legacyAc.abort()
      }
      this.resolveExecutionWaiter(id, { ok: false, interrupted: true })
    }
    if (this.engineType === 'opencode' && this.oc && id) {
      await this.oc.sessions.interrupt({ sessionID: id }).catch(() => {})
    }
    return { ok: true }
  }

  async runOpenCodeTurn(sessionID, text, channel = 'studio') {
    const turnKey = String(sessionID)
    const turnModel = channel === 'workspace' ? this.getWorkerModelId() : this.activeModel
    try {
      this.sessionStreamedText.set(turnKey, '')
      this.broadcast(sessionID, { type: 'status', text: 'thinking', model: turnModel })
      const beforeList = await this.oc.message.list({ sessionID: turnKey }).catch(() => ({ data: [] }))
      const rawBefore = Array.isArray(beforeList?.data) ? beforeList.data : []
      const recentMessages = mapOcRawToSimpleMessages(rawBefore, 8)
      // Peek, then clear only after the prompt is accepted: a failed submission must not swallow
      // the handoff (it is the only carrier of the previous session's context).
      const handoff = this.peekPendingHandoff(turnKey)
      const memHits = [
        handoff,
        await recallDesktopHistory(this.cfg, this.readSessionsIndex(), turnKey, text, channel),
        loadMemories(this.cfg, text, 4).items.map(m => `- ${m.description}: ${m.body}`).join('\n'),
      ].filter(Boolean).join('\n\n')
      const pack = ensurePersonaPack(this.cfg)
      const compiled = compilePromptPack(pack, {
        channel,
        userInput: text,
        recentMessages,
        memoriesText: memHits,
      })
      const turnPrompt = compiled.dynamicContextBlock
        ? `${compiled.sanitizedInput}\n\n${TURN_CTX_START}\n${compiled.dynamicContextBlock}\n${TURN_CTX_END}`
        : compiled.sanitizedInput
      // Snapshot baseline ids before prompting so `settleTurnText()` only ever inspects this turn.
      let knownMsgIds = new Set(rawBefore.map(m => String(m?.info?.id || m?.id || '')).filter(Boolean))
      let sinceId = extractLastOcMessageId(rawBefore)
      let activeSessionID = turnKey
      const turnProvider = channel === 'workspace' ? 'airi-worker' : 'airi'
      await this.ensureSessionProvider(activeSessionID, channel, turnProvider)
      let execWaiter = this.waitForExecutionDone(turnKey)
      try {
        await this.oc.sessions.prompt({ sessionID, text: turnPrompt })
        this.sessionValidated.add(turnKey)
        this.clearPendingHandoff(turnKey)
      }
      catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (!/session not found/i.test(message)) throw err
        this.executionWaiters.delete(turnKey)
        const fresh = await this.ensureSession(undefined, null, true)
        this.sessionAlias.set(turnKey, fresh.sessionID)
        // Alias swap: carry the pending handoff onto the new id. Otherwise a second failure here
        // (or any later turn resolving through the alias) could never peek it again — the digest
        // would be orphaned under the dead id and lost.
        this.carryHandoffAlias(turnKey, fresh.sessionID)
        this.broadcast(null, { type: 'session', sessionID: fresh.sessionID, previousSessionID: sessionID })
        activeSessionID = String(fresh.sessionID)
        this.sessionStreamedText.set(activeSessionID, '')
        knownMsgIds = new Set()
        sinceId = ''
        await this.ensureSessionProvider(activeSessionID, channel, turnProvider)
        execWaiter = this.waitForExecutionDone(activeSessionID)
        await this.oc.sessions.prompt({ sessionID: activeSessionID, text: turnPrompt })
        this.sessionValidated.add(activeSessionID)
        // Cleared under both keys: the handoff was just migrated to `activeSessionID` above.
        this.clearPendingHandoff(turnKey)
        this.clearPendingHandoff(activeSessionID)
      }
      // Wait directly for `session.execution.succeeded` (which arrives ~6ms after final token)
      // instead of blocking every turn behind a blind 900ms quiet timer + 6000ms settle timeout.
      let execResult = await execWaiter
      if (
        channel !== 'workspace'
        && execResult && !execResult.ok && !execResult.interrupted
        && /output[-_ ]?limit|truncated.*output token limit|stop reason:\s*length/i.test(String(execResult.error || ''))
      ) {
        // Companion chat keeps the 320-token limit by default, so retry once on airi-worker if a
        // tool call payload overflows that ceiling, then restore `airi` right after the turn.
        try {
          await this.ensureSessionProvider(activeSessionID, channel, 'airi-worker')
          const snap = await this.oc.message.list({ sessionID: activeSessionID }).catch(() => ({ data: [] }))
          const snapList = Array.isArray(snap?.data) ? snap.data : []
          knownMsgIds = new Set(snapList.map(m => String(m?.info?.id || m?.id || '')).filter(Boolean))
          sinceId = extractLastOcMessageId(snapList)
          execWaiter = this.waitForExecutionDone(activeSessionID)
          await this.oc.sessions.prompt({
            sessionID: activeSessionID,
            text: '上一步因工具参数较长触发输出上限。请继续完成刚才中断的工具调用或操作；最终给用户的口语回复仍保持 1~3 句简短自然。',
          })
          execResult = await execWaiter
        }
        finally {
          await this.ensureSessionProvider(activeSessionID, channel, 'airi')
        }
      }
      if (execResult && !execResult.ok && !execResult.interrupted && execResult.error) {
        this.broadcast(activeSessionID, { type: 'error', message: String(execResult.error) })
      }
      const liveKey = String(this.resolveSessionID(activeSessionID))
      const streamed = this.sessionStreamedText.get(activeSessionID) || this.sessionStreamedText.get(liveKey) || ''
      const settledText = await this.settleTurnText(liveKey, sinceId, streamed, streamed ? 0 : 800, knownMsgIds)
      const cleanedText = cleanAssistantOutput(settledText, pack, channel)
      if (cleanedText) this.sessionStreamedText.set(liveKey, cleanedText)
      this.broadcast(sessionID, { type: 'done', model: turnModel, channel, text: cleanedText || undefined })
    }
    catch (err) {
      this.executionWaiters.delete(turnKey)
      this.broadcast(sessionID, { type: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  async runLiteTurn(sessionID, userText, channel = 'studio') {
    let liteModel = this.activeModel
    const traceId = randomUUID()
    const taskId = `lite_${traceId.slice(0, 8)}`
    const routeMeta = routeModelForTask({
      taskKind: channel === 'workspace' ? 'code_analysis' : 'chat',
      requiresTools: true,
    }, this.modelRegistry)
    const ac = new AbortController()
    this.liteAbortControllers.set(String(sessionID), ac)
    this.activeTurnBySession.set(String(sessionID), { taskId, ac })
    if (this.taskStore) {
      const created = this.taskStore.createTask({
        id: taskId,
        goal: `${channel}_turn`,
        ownerId: Number(this.cfg?.qqOwnerId || 0),
        checkpoint: { traceId, model: liteModel, routeTier: routeMeta.selected?.tier || null, authorizationNote: routeMeta.authorizationNote },
      })
      if (created.ok) this.taskStore.transition(taskId, 'running', 'lite_turn_started')
    }
    try {
      const history = this.loadLiteMessages(sessionID)
      const pack = ensurePersonaPack(this.cfg)
      const handoff = this.peekPendingHandoff(sessionID)
      const memHits = [
        handoff,
        await recallDesktopHistory(this.cfg, this.readSessionsIndex(), sessionID, userText, channel),
        loadMemories(this.cfg, userText, 4).items.map(m => `- ${m.description}: ${m.body}`).join('\n'),
      ].filter(Boolean).join('\n\n')
      const compiled = compilePromptPack(pack, {
        channel,
        userInput: userText,
        recentMessages: history.slice(-12),
        memoriesText: memHits,
        capabilityBlock: buildRuntimeCapabilityBlock(this.cfg),
      })

      history.push({ role: 'user', content: compiled.sanitizedInput || userText })
      this.saveLiteMessages(sessionID, history)
      // Prompt history only: long earlier answers are re-read as a format example, so they are
      // trimmed on the way out (getState()/the stored transcript keeps the full text for the UI).
      const promptHistory = history.map(m => (m.role === 'assistant' && typeof m.content === 'string'
        ? { ...m, content: trimHistoryForPrompt(m.content) }
        : m))

      syncPersonaAgentsMd(this.cfg)
      syncWorkspaceToolCatalog(this.cfg, { builtinTools: BUILTIN_TOOLS, mcpServers: this.lastMcpServers })
      const promptMessages = buildPromptMessages(compiled, promptHistory.slice(-18), {
        channel,
        rules: pack.regexRules,
        includeExamples: channel !== 'workspace',
        maxHistory: 18,
        maxExamplePairs: 10,
      })
      const sampling = channel === 'workspace' ? { temperature: 0.4 } : (compiled.sampling || { temperature: 1.0 })
      const unlocked = this.sessionUnlockedTools.get(String(sessionID)) || new Set()
      this.sessionUnlockedTools.set(String(sessionID), unlocked)
      const baseAllowed = channel === 'workspace' ? LITE_WORKSPACE_CORE_TOOLS : LITE_STUDIO_CORE_TOOLS
      const allowAllTools = process.env.AIRI_LITE_ALL_TOOLS === '1'
      let registeredToolNames = new Set()
      const buildOpenAiTools = () => {
        const allTools = this.mcpHandler.listAllTools()
        registeredToolNames = new Set(allTools.map(t => String(t?.name ?? '')).filter(Boolean))
        const { visibleTools: visible } = planLiteToolDecision({
          activeModel: liteModel,
          availableTools: allTools,
          baseAllowed,
          unlocked,
          allowAllTools,
          maxSteps: 8,
        })
        return visible.map(t => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.inputSchema || { type: 'object', properties: {} },
          },
        }))
      }

      const useWorkerEndpoint = channel === 'workspace' && Boolean(this.cfg.workerBaseUrl || this.cfg.workerApiKey || this.cfg.workerModel)
      const liteBaseUrl = useWorkerEndpoint ? (this.cfg.workerBaseUrl || this.cfg.llmBaseUrl) : this.cfg.llmBaseUrl
      const liteApiKey = useWorkerEndpoint ? (this.cfg.workerApiKey || this.cfg.llmApiKey) : this.cfg.llmApiKey
      liteModel = useWorkerEndpoint ? this.getWorkerModelId() : this.activeModel

      const modelChain = useWorkerEndpoint ? [liteModel] : [liteModel, ...(this.cfg.models || [])]
      this.broadcast(sessionID, { type: 'status', text: `thinking (${liteModel})`, model: liteModel })
      let handoffDelivered = false
      for (let step = 0; step < 8; step++) {
        if (this.aborted.has(sessionID)) break
        const headers = { 'content-type': 'application/json' }
        if (liteApiKey) headers.authorization = `Bearer ${liteApiKey}`

        const { res } = await fetchCompletionWithFallback(liteBaseUrl, headers, {
          model: liteModel,
          messages: promptMessages,
          ...sampling,
          tools: buildOpenAiTools(),
          stream: true,
          // Direct OpenAI-compatible call, so the hard ceiling is a real request field here.
          ...(channel === 'workspace' ? {} : { max_tokens: this.maxOutputTokens() }),
        }, modelChain, 90_000)
        const contentType = String(res.headers.get('content-type') || '').toLowerCase()
        let msg
        let usage = null
        let streamedInTurn = false
        if (contentType.includes('text/event-stream') && res.body) {
          let contentBuf = ''
          let reasoningBuf = ''
          const tcMap = new Map()
          const reader = res.body.getReader()
          const dec = new TextDecoder()
          let sseBuf = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            sseBuf += dec.decode(value, { stream: true })
            const lines = sseBuf.split(/\r?\n/)
            sseBuf = lines.pop() || ''
            for (const rawLine of lines) {
              const line = rawLine.trim()
              if (!line.startsWith('data:')) continue
              const payload = line.slice(5).trim()
              if (!payload || payload === '[DONE]') continue
              let chunk
              try { chunk = JSON.parse(payload) } catch { continue }
              if (chunk?.usage) usage = chunk.usage
              const delta = chunk?.choices?.[0]?.delta
              if (!delta) continue
              if (delta.reasoning_content) {
                const r = String(delta.reasoning_content)
                reasoningBuf += r
                this.broadcast(sessionID, { type: 'reasoning', text: r })
              }
              if (delta.content) {
                const t = String(delta.content)
                contentBuf += t
                streamedInTurn = true
                this.broadcast(sessionID, { type: 'text', text: t })
              }
              if (Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0
                  const prev = tcMap.get(idx) || { id: tc.id || `tc-${idx}`, type: 'function', function: { name: '', arguments: '' } }
                  if (tc.id) prev.id = tc.id
                  if (tc.function?.name) prev.function.name += tc.function.name
                  if (tc.function?.arguments) prev.function.arguments += tc.function.arguments
                  tcMap.set(idx, prev)
                }
              }
            }
          }
          msg = {
            content: contentBuf || null,
            reasoning_content: reasoningBuf || undefined,
            tool_calls: [...tcMap.values()],
          }
        }
        else {
          const data = await res.json().catch(() => ({}))
          msg = data.choices?.[0]?.message
          usage = data.usage || null
        }
        if (!msg) throw new Error('LLM returned empty choice')
        // The handoff text has now actually reached the model; only now is it safe to drop it.
        if (handoff && !handoffDelivered) {
          this.clearPendingHandoff(sessionID)
          handoffDelivered = true
        }

        if (usage) {
          const measured = Number(usage.prompt_tokens || 0)
          if (measured > 0) {
            this.sessionPromptTokens.set(String(sessionID), measured)
            this.recordSessionMeta(String(sessionID), { lastPromptTokens: measured, touchUpdatedAt: false })
          }
          this.broadcast(sessionID, {
            type: 'usage',
            // Lite/fallback path: the OpenAI-compatible endpoint reports prompt tokens but no
            // cache fields, so `cacheRead: 0` here means "not provided", not "cache miss".
            // `source` lets stats tell the two apart.
            sessionID,
            model: liteModel,
            source: 'fallback',
            input: usage.prompt_tokens || 0,
            output: usage.completion_tokens || 0,
            cacheRead: 0,
            cost: 0,
          })
        }
        if (!streamedInTurn && msg.reasoning_content) {
          this.broadcast(sessionID, { type: 'reasoning', text: String(msg.reasoning_content) })
        }

        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
        if (msg.content && toolCalls.length === 0) {
          const replyText = cleanAssistantOutput(String(msg.content), pack, channel)
          history.push({ role: 'assistant', content: replyText })
          this.saveLiteMessages(sessionID, history)
          if (!streamedInTurn)
            this.broadcast(sessionID, { type: 'text', text: replyText })
          break
        }

        const assistantToolMsg = { role: 'assistant', content: msg.content || null, tool_calls: toolCalls }
        history.push(assistantToolMsg)
        promptMessages.push(assistantToolMsg)
        if (toolCalls.length === 0) break

        for (const tc of toolCalls) {
          const stepId = String(tc?.id || `step_${randomUUID().slice(0, 8)}`)
          if (this.taskStore) {
            const taskRec = this.taskStore.tasks.get(taskId)
            if (taskRec && !taskRec.steps.some(s => s.id === stepId)) {
              taskRec.steps.push({
                id: stepId,
                title: String(tc?.function?.name || 'unknown'),
                toolName: String(tc?.function?.name || 'unknown'),
                status: 'running',
                attempts: 0,
                maxAttempts: 1,
                idempotent: false,
                sideEffectApplied: false,
                updatedAt: Date.now(),
              })
            }
          }
          const execRes = await executeGovernedLiteToolCall(this, {
            sessionID,
            traceId,
            taskId,
            tc,
            registeredToolNames,
            allowAllTools,
            signal: ac.signal,
            toolDefs: BUILTIN_TOOLS,
          })
          const fnName = execRes.name
          const fnArgs = execRes.args
          this.broadcast(sessionID, { type: 'tool.start', id: tc.id, name: fnName, input: fnArgs, traceId, taskId })
          if (execRes.ok && fnName === 'tool_index' && Array.isArray(execRes.out?.matchedNames)) {
            for (const n of execRes.out.matchedNames) unlocked.add(String(n))
          }
          if (this.taskStore) {
            this.taskStore.recordStepResult(taskId, stepId, {
              status: execRes.ok ? 'completed' : 'failed',
              sideEffectApplied: Boolean(execRes.ok && execRes.descriptor?.hasSideEffect),
              idempotent: Boolean(execRes.descriptor?.idempotent),
              ...(execRes.ok ? {} : { error: execRes.status }),
            })
          }
          this.broadcast(sessionID, { type: 'tool.end', id: tc.id, name: fnName, ok: execRes.ok, text: execRes.resultText.slice(0, 2000), traceId, taskId })
          history.push({ role: 'tool', tool_call_id: tc.id, content: execRes.resultText })
          promptMessages.push({ role: 'tool', tool_call_id: tc.id, content: execRes.resultText.slice(0, 6000) })
        }
        this.saveLiteMessages(sessionID, history)
      }
      if (this.taskStore) {
        if (ac.signal.aborted) this.taskStore.finalizeCancel(taskId, 'cancelled', 'aborted')
        else this.taskStore.transition(taskId, 'completed', 'lite_turn_done')
      }
      this.broadcast(sessionID, { type: 'done', model: liteModel, traceId, taskId, routeTier: routeMeta.selected?.tier || null })
    }
    catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (this.taskStore) {
        if (ac.signal.aborted) this.taskStore.finalizeCancel(taskId, 'cancelled', 'aborted')
        else this.taskStore.transition(taskId, 'failed', 'lite_turn_error')
      }
      this.broadcast(sessionID, { type: 'error', message: msg, traceId, taskId })
      this.broadcast(sessionID, { type: 'done', model: liteModel, error: msg, traceId, taskId })
    }
    finally {
      if (this.liteAbortControllers.get(String(sessionID)) === ac)
        this.liteAbortControllers.delete(String(sessionID))
      if (this.activeTurnBySession.get(String(sessionID))?.taskId === taskId)
        this.activeTurnBySession.delete(String(sessionID))
    }
  }

  /** Lightweight direct completion for standalone QQ / XiaoAi voice auto-replies without polluting workspace sessions. */
  async completeQqReply(systemPrompt, messages = [], options = {}) {
    const compat = this.cfg.detectedCompat || {}
    let baseUrl = this.cfg.llmBaseUrl
    let apiKey = this.cfg.llmApiKey
    let model = this.activeModel || 'deepseek-chat'
    if (!apiKey) {
      if (compat.workbuddy) {
        baseUrl = 'http://127.0.0.1:7863/v1'
        apiKey = String(this.cfg.workbuddyApiKey || resolveWorkbuddyApiKey()).trim()
        model = 'deepseek-v4.1-flash'
      }
      else if (compat.oc2api) {
        baseUrl = 'http://127.0.0.1:7864/v1'
        apiKey = 'oc2api-local-key'
        model = 'deepseek-v4.1-flash-free'
      }
    }
    const headers = { 'content-type': 'application/json' }
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
    const maxTokens = Math.max(240, Number(options.maxTokens) || 1024)
    const { res } = await fetchCompletionWithFallback(baseUrl, headers, {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.slice(-12),
      ],
      max_tokens: maxTokens,
      temperature: 1.0,
      stream: false,
    }, [model, ...(this.cfg.models || [])], 25_000)
    const data = await res.json().catch(() => ({}))
    return String(data?.choices?.[0]?.message?.content || '').trim()
  }

  async dispose() {
    if (this.oc?.close) {
      await this.oc.close().catch(() => {})
      this.oc = null
    }
  }
}
