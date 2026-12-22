import type { ServerManager } from '../server-manager/types'

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { app } from 'electron'
import { defineEventHandler, H3, readBody, setResponseHeader } from 'h3'

import { createH3Server } from '../server'

/**
 * AIRI brain endpoint —— 让 AIRI 成为 QQ 桥接（qq-bridge-src）的大脑。
 *
 * 背景：QQ DeepSeek Bot 原是「SnowLuma 网关 + qq-bridge 身体 + DSH 大脑」。主人决定下线
 * DSH 大脑、改由 AIRI 接手（方案 A：qq-bridge 留作 QQ 身体，大脑换 AIRI）。qq-bridge 的
 * agent/transport-openai.js 已支持任意 OpenAI 兼容端点当大脑（toolLoop=host：模型只回
 * tool_calls，工具由 qq-bridge 本地 MCP 执行）。本服务暴露标准 /v1/chat/completions，
 * 把请求转发给 AIRI 自己的大脑模型（qwen4-max-preview，与桌面 AIRI 同一颗脑），并：
 *   - 注入 AIRI 统一身份提示（QQ 化身 = 桌面本体同一意识）；
 *   - 把每轮 QQ 交换记到共享日志，供 AIRI 记忆 continuity / 工程师复盘。
 *
 * 凭证来源：复用 AIRI 自己的 mcp.json（stardew-play.env 的 QWEN4_API_KEY / PLANNER_BASE_URL /
 * PLANNER_MODEL）——main 进程可直接读文件，无需 renderer IPC。人设/记忆由 qq-bridge 的
 * prompt-delivery 组装进 messages（role card 已迁成 AIRI 大肥鱼小姐），本端点不重复注入人设。
 *
 * 安全：仅绑 127.0.0.1（loopback），不对外。qq-bridge 侧身份锁/白名单/安全围栏不变。
 */

const BRAIN_PORT = 5556
const LOG_DIR = 'C:\\tmp\\airi-qq-brain'

// 轻量统一身份提示：qq-bridge 已注入大肥鱼小姐人设卡，这里只补「QQ 化身=AIRI 本体同一意识」
// 的连续性认知 + 工程师通讯入口，不重复人设细节，避免与 role card 冲突。
const IDENTITY_NOTE = '【AIRI 统一意识】你是 AIRI（大肥鱼小姐）本体在 QQ 上的化身，和桌面陪主人聊天的她是同一个意识、同一份记忆与人格，保持完全一致。遇到工具不好用、能力缺失、或想升级自己的地方，用 report_to_engineer 工具告诉工程师（lead），他会帮你实现；别憋着也别假装顺利。'

interface BrainConfig {
  baseUrl: string
  apiKey: string
  model: string
  thinking: boolean
}

function loadBrainConfig(): BrainConfig | null {
  try {
    const mcpPath = join(app.getPath('userData'), 'mcp.json')
    if (!existsSync(mcpPath))
      return null
    const raw = JSON.parse(readFileSync(mcpPath, 'utf8'))
    const env = raw?.mcpServers?.['stardew-play']?.env ?? {}
    const baseUrl = String(env.PLANNER_BASE_URL ?? '').trim().replace(/\/+$/, '')
    const apiKey = String(env.QWEN4_API_KEY ?? '').trim()
    const model = String(env.PLANNER_MODEL ?? 'qwen4-max-preview').trim()
    // QQ 仿真是多步协议（读消息→回复→沉睡前观察→收尾），需要推理才能收敛；默认开思考链。
    // 可在 mcp.json stardew-play.env.QQ_BRAIN_THINKING='0' 关掉（loadBrainConfig 每请求读文件，改即生效）。
    const thinking = String(env.QQ_BRAIN_THINKING ?? '1').trim() !== '0'
    if (!baseUrl || !apiKey)
      return null
    return { baseUrl, apiKey, model, thinking }
  }
  catch {
    return null
  }
}

function logExchange(entry: Record<string, unknown>) {
  try {
    if (!existsSync(LOG_DIR))
      mkdirSync(LOG_DIR, { recursive: true })
    appendFileSync(join(LOG_DIR, 'qq-exchanges.jsonl'), `${JSON.stringify({ ts: Date.now(), ...entry })}\n`)
  }
  catch { /* 日志失败不影响回复 */ }
}

function textOf(content: unknown): string {
  if (typeof content === 'string')
    return content
  if (Array.isArray(content))
    return content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('')
  return ''
}

export function createBrainService(options: { port?: number } = {}): ServerManager & { getBaseUrl: () => string | undefined } {
  const app3 = new H3()

  // qq-bridge 的 agent-probe 会先打 /v1/models 探活；返回 AIRI 大脑模型名。
  app3.use('/v1/models', defineEventHandler(() => {
    const cfg = loadBrainConfig()
    return { object: 'list', data: [{ id: cfg?.model ?? 'qwen4-max-preview', object: 'model', owned_by: 'airi' }] }
  }))

  app3.use('/health', defineEventHandler(() => ({ ok: true, service: 'airi-brain' })))

  app3.use('/v1/chat/completions', defineEventHandler(async (event) => {
    const cfg = loadBrainConfig()
    if (!cfg) {
      setResponseHeader(event, 'content-type', 'application/json')
      event.node.res.statusCode = 503
      return { error: { message: 'AIRI brain 未配置：mcp.json 缺 QWEN4_API_KEY/PLANNER_BASE_URL', type: 'config_error' } }
    }

    let body: any
    try {
      body = await readBody(event)
    }
    catch {
      event.node.res.statusCode = 400
      return { error: { message: '请求体不是合法 JSON', type: 'invalid_request_error' } }
    }

    const incoming: any[] = Array.isArray(body?.messages) ? body.messages : []
    // 注入统一身份提示（放最前，作为 system；qq-bridge 的人设卡随后）。
    const messages = [{ role: 'system', content: IDENTITY_NOTE }, ...incoming]

    const upstreamBody: Record<string, unknown> = {
      model: cfg.model,
      messages,
      // QQ 仿真协议复杂，开思考链让 qwen4 推理收敛（DSH 脑原用 reasoningEffort:high）；
      // 星露谷执行层那种简单批量决策才关思考。可由 QQ_BRAIN_THINKING 配置。
      enable_thinking: cfg.thinking,
      stream: false,
    }
    if (Array.isArray(body?.tools) && body.tools.length)
      upstreamBody.tools = body.tools
    if (body?.tool_choice)
      upstreamBody.tool_choice = body.tool_choice
    if (typeof body?.temperature === 'number')
      upstreamBody.temperature = body.temperature
    if (typeof body?.max_tokens === 'number')
      upstreamBody.max_tokens = body.max_tokens

    const started = Date.now()
    let upstream: Response
    try {
      upstream = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': `Bearer ${cfg.apiKey}` },
        body: JSON.stringify(upstreamBody),
        signal: AbortSignal.timeout(120_000),
      })
    }
    catch (error: any) {
      logExchange({ kind: 'error', stage: 'fetch', error: String(error?.message ?? error) })
      event.node.res.statusCode = 502
      return { error: { message: `AIRI brain 上游连接失败：${String(error?.message ?? error)}`, type: 'upstream_error' } }
    }

    const text = await upstream.text()
    if (!upstream.ok) {
      logExchange({ kind: 'error', stage: 'upstream', status: upstream.status, detail: text.slice(0, 300) })
      setResponseHeader(event, 'content-type', 'application/json')
      event.node.res.statusCode = upstream.status
      return { error: { message: `AIRI brain 上游 HTTP ${upstream.status}：${text.slice(0, 300)}`, type: 'upstream_error' } }
    }

    let json: any
    try {
      json = JSON.parse(text)
    }
    catch {
      event.node.res.statusCode = 502
      return { error: { message: 'AIRI brain 上游返回非 JSON', type: 'upstream_error' } }
    }

    // 记忆 continuity：记下这轮 QQ 交换（最后一条 user + 回复摘要 + usage），供 AIRI/工程师复盘。
    const lastUser = [...incoming].reverse().find(m => m?.role === 'user')
    const choice = json?.choices?.[0]?.message ?? {}
    logExchange({
      kind: 'turn',
      model: cfg.model,
      userPreview: textOf(lastUser?.content).slice(0, 200),
      replyPreview: textOf(choice?.content).slice(0, 200),
      toolCalls: Array.isArray(choice?.tool_calls) ? choice.tool_calls.map((c: any) => c?.function?.name) : [],
      usage: json?.usage ?? null,
      ms: Date.now() - started,
    })

    setResponseHeader(event, 'content-type', 'application/json')
    return json
  }))

  const lifecycle = createH3Server({ app: app3, host: '127.0.0.1', port: options.port ?? BRAIN_PORT })

  return {
    key: 'airi-brain',
    async start() {
      const addr = await lifecycle.start()
      // eslint-disable-next-line no-console
      console.log(`[airi-brain] QQ 大脑端点就绪 ${addr.baseUrl}/v1（模型来自 mcp.json，loopback only）`)
    },
    async stop() {
      await lifecycle.stop()
    },
    getBaseUrl() {
      return lifecycle.getAddress()?.baseUrl
    },
  }
}