#!/usr/bin/env node
/**
 * AIRI Schedule MCP Server (airi-schedule.mjs)
 * 让 OpenCode 本体（brain）直接给自己排定时播报。
 *
 * 工具：schedule_create / schedule_list / schedule_delete
 *   - 实际落盘与投递由 brain 常驻调度器 (resources/oc-brain/scheduler.mjs) 负责；
 *     本 MCP 只是这三个工具到 brain HTTP 接口的薄封装：
 *       POST   /schedule      建任务
 *       GET    /schedule      列任务
 *       DELETE /schedule?id=  删任务
 * 运行环境：OpenCode MCP pool 以 stdio JSON-RPC 拉起；OC_BRAIN_URL 指向 brain。
 */
import process from 'node:process'
import readline from 'node:readline'

const BRAIN = (process.env.OC_BRAIN_URL || `http://127.0.0.1:${process.env.OC_BRAIN_PORT || 18800}`).replace(/\/$/, '')

function fmtTarget(target) {
  if (target === 'qq.private.voice')
    return 'QQ 语音私聊'
  if (target === 'qq.group')
    return 'QQ 群'
  if (target === 'desktop')
    return '桌面（SSE 让窗口念出来）'
  return 'QQ 文本私聊'
}

async function brainRequest(pathname, options = {}) {
  const r = await fetch(`${BRAIN}${pathname}`, {
    method: options.method || 'GET',
    headers: { 'content-type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(30000),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok || data?.ok === false)
    throw new Error(data?.error || `brain ${pathname} HTTP ${r.status}`)
  return data
}

const TOOLS = [
  {
    name: 'schedule_create',
    description: '给「未来的自己」排一条定时播报：到点由 brain 调度器按 target 投递（默认只发主人 QQ 私聊）。只给 text 就发原话；给 prompt 则到点先用人设卡 + /chat 现生成一句。at 支持 ISO 或相对写法（"2分钟后"/"in 30 minutes"）；rruleText 用「每日 08:00」表示每天固定时刻。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '到点要说的原话（与 prompt 二选一）' },
        prompt: { type: 'string', description: '让未来的自己临场生成一句话的提示（与 text 二选一）' },
        target: {
          type: 'string',
          enum: ['qq.private', 'qq.private.voice', 'qq.group', 'desktop'],
          description: '投递目标；默认 qq.private。qq.private.voice = TTS 语音私聊；qq.group 需 config allowGroupSchedule=true；desktop = 桌面窗口念出来',
        },
        at: { type: 'string', description: '一次性时间：ISO 时间（2026-11-22T18:30:00+08:00）或相对写法（"2分钟后" / "in 30 minutes"）' },
        rruleText: { type: 'string', description: '每天重复的时刻，如 "08:00" / "每日 8:00"；与 at 二选一' },
        voice: { type: 'boolean', description: '是否语音投递（qq.private.voice 自动为 true）' },
        groupId: { type: 'string', description: 'target=qq.group 时的群号；不填用 config 的第一个白名单群' },
      },
    },
  },
  {
    name: 'schedule_list',
    description: '列出当前所有定时任务（含 lastRun / nextAt / enabled），用来确认自己排了什么、什么时候触发。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'schedule_delete',
    description: '按 id 删掉一条定时任务。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'schedule_list 返回的任务 id（sch_ 开头）' } },
      required: ['id'],
    },
  },
]

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
function reply(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

async function createTool(args) {
  const data = await brainRequest('/schedule', { method: 'POST', body: { ...args, createdBy: 'airi-schedule-mcp' } })
  const rec = data.schedule || {}
  const nextAt = data.nextAt || rec.nextAt || rec.at || rec.rruleText || null
  return {
    ok: true,
    id: rec.id,
    target: rec.target,
    targetLabel: fmtTarget(rec.target),
    nextAt,
    voice: Boolean(rec.voice),
    hint: `已排好：${nextAt || '待计算'} → ${fmtTarget(rec.target)}。到点由 brain 调度器自动投递，不用你守着。`,
  }
}

async function listTool() {
  const data = await brainRequest('/schedule')
  const schedules = Array.isArray(data.schedules) ? data.schedules : []
  return {
    ok: true,
    count: schedules.length,
    schedules: schedules.map(t => ({
      id: t.id,
      target: t.target,
      targetLabel: fmtTarget(t.target),
      at: t.at || null,
      rruleText: t.rruleText || null,
      nextAt: t.nextAt || null,
      text: t.text ? String(t.text).slice(0, 80) : null,
      prompt: t.prompt ? String(t.prompt).slice(0, 80) : null,
      voice: Boolean(t.voice),
      enabled: t.enabled !== false,
      lastRun: t.lastRun || null,
      lastMessageId: t.lastMessageId || null,
      lastError: t.lastError || null,
    })),
  }
}

async function deleteTool(args) {
  const id = String(args?.id ?? '').trim()
  if (!id)
    throw new Error('schedule_delete 需要 id')
  const data = await brainRequest(`/schedule?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
  return { ok: Boolean(data.ok), id, deleted: Number(data.deleted || 0) }
}

rl.on('line', async (line) => {
  const s = line.trim()
  if (!s)
    return
  let msg
  try {
    msg = JSON.parse(s)
  }
  catch {
    return
  }
  const { id, method, params } = msg
  if (id === undefined)
    return
  if (method === 'initialize') {
    return reply({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'airi-schedule-mcp', version: '1.0.0' },
      },
    })
  }
  if (method === 'tools/list') {
    return reply({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
  }
  if (method === 'tools/call') {
    try {
      const name = params?.name
      const args = params?.arguments || {}
      let out
      if (name === 'schedule_create')
        out = await createTool(args)
      else if (name === 'schedule_list')
        out = await listTool()
      else if (name === 'schedule_delete')
        out = await deleteTool(args)
      else
        throw new Error(`Unknown tool: ${name}`)
      return reply({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } })
    }
    catch (err) {
      return reply({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] } })
    }
  }
  return reply({ jsonrpc: '2.0', id, result: {} })
})

process.stderr.write(`[airi-schedule-mcp] ready -> ${BRAIN}\n`)
