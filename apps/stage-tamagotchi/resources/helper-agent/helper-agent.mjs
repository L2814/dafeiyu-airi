#!/usr/bin/env node
/**
 * AIRI helper-agent — a small autonomous worker AIRI delegates tasks to.
 *
 * Speaks MCP over stdio (newline-delimited JSON-RPC 2.0, zero dependencies).
 * Tools: ask / status / answer / stop / health. Each `ask` starts an async job:
 * a bounded plan→execute→summarize loop against DeepSeek with a few safe tools
 * (fetch_url / calculate / current_time). The companion polls `status` for
 * incremental events (progress / question / result / error) and embodies the
 * job as a paper doll on stage. Modeled on OpenAmika's openamika-agents (MIT).
 *
 * Key via env DEEPSEEK_API_KEY (injected by mcp.json). Model: deepseek-flash.
 */

const VERSION = '0.1.0'
const API_BASE = process.env.DEEPSEEK_API_BASE || 'https://api.deepseek.com/v1'
const MODEL = process.env.HELPER_AGENT_MODEL || 'deepseek-flash'
const MAX_STEPS = Number(process.env.HELPER_AGENT_MAX_STEPS || 8)
const JOB_TIMEOUT_MS = Number(process.env.HELPER_AGENT_TIMEOUT_MS || 120_000)
const FETCH_MAX_CHARS = 6000

const jobs = new Map()
let jobSeq = 0

function log(...args) {
  // stderr only — stdout is the MCP channel.
  process.stderr.write(`[helper-agent] ${args.join(' ')}\n`)
}

function nowIso() {
  return new Date().toISOString()
}

// ---------------------------------------------------------------------------
// Safe built-in tools the worker may call while doing a task.
// ---------------------------------------------------------------------------
const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: 'HTTP GET a public URL and return its text (truncated). Use for research.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'http(s) URL' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: 'Evaluate a basic arithmetic expression (+ - * / % ** parentheses, numbers).',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string' } },
        required: ['expression'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'current_time',
      description: 'Get the current local date/time.',
      parameters: { type: 'object', properties: {} },
    },
  },
]

async function execTool(name, args) {
  if (name === 'current_time')
    return { time: nowIso(), locale: Intl.DateTimeFormat().resolvedOptions().timeZone }

  if (name === 'calculate') {
    const expr = String(args?.expression ?? '')
    if (!/^[\d\s+\-*/%().eE]+$/.test(expr))
      return { error: 'only basic arithmetic is allowed' }
    try {
      // eslint-disable-next-line no-new-func
      const value = Function(`"use strict"; return (${expr})`)()
      if (typeof value !== 'number' || !Number.isFinite(value))
        return { error: 'not a finite number' }
      return { expression: expr, value }
    }
    catch (e) {
      return { error: String(e?.message || e) }
    }
  }

  if (name === 'fetch_url') {
    const url = String(args?.url ?? '')
    if (!/^https?:\/\//i.test(url))
      return { error: 'only http(s) URLs are allowed' }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15_000)
      const res = await fetch(url, { signal: controller.signal, headers: { 'user-agent': 'airi-helper-agent/0.1' } })
      clearTimeout(timer)
      const text = await res.text()
      const stripped = text.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      return { status: res.status, url, text: stripped.slice(0, FETCH_MAX_CHARS) }
    }
    catch (e) {
      return { error: String(e?.message || e) }
    }
  }

  return { error: `unknown tool: ${name}` }
}

// ---------------------------------------------------------------------------
// DeepSeek chat completion (one step).
// ---------------------------------------------------------------------------
async function chatStep(messages, useTools) {
  const key = process.env.DEEPSEEK_API_KEY
  if (!key)
    throw new Error('DEEPSEEK_API_KEY is not set')
  const body = { model: MODEL, messages, temperature: 0.4, max_tokens: 1200, reasoning_effort: 'none' }
  if (useTools) {
    body.tools = TOOL_DEFS
    body.tool_choice = 'auto'
  }
  const res = await fetch(`${API_BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`DeepSeek ${res.status}: ${text.slice(0, 300)}`)
  }
  const data = await res.json()
  const choice = data.choices?.[0]?.message ?? {}
  const usage = data.usage ?? {}
  return { message: choice, usage }
}

function pushEvent(job, type, text, extra = {}) {
  job.events.push({ seq: job.events.length, type, text, at: nowIso(), ...extra })
}

// ---------------------------------------------------------------------------
// The autonomous job loop.
// ---------------------------------------------------------------------------
async function runJob(job) {
  const system = [
    'You are a focused helper agent working on a task delegated by a companion AI.',
    'Work autonomously: break the task into steps, use the tools when useful, then give a clear final answer.',
    'Keep each thinking step short. When you are done, reply with the final answer as plain text (no tool call).',
    'If you genuinely need the user to decide something, ask one concise question as plain text prefixed with "QUESTION:".',
    'Answer in the same language as the task (Chinese task → Chinese answer).',
  ].join(' ')

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: job.context ? `Task: ${job.task}\n\nContext: ${job.context}` : `Task: ${job.task}` },
  ]

  const deadline = Date.now() + JOB_TIMEOUT_MS
  let totalUsage = { prompt_tokens: 0, completion_tokens: 0 }
  let toolsSupported = true

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (job.stopped) {
        job.state = 'stopped'
        pushEvent(job, 'progress', '已停止。')
        return
      }
      if (Date.now() > deadline) {
        job.state = 'error'
        job.error = 'job timed out'
        pushEvent(job, 'error', '作业超时。')
        return
      }

      // Fold in any user answers queued since the last step.
      while (job.inbox.length) {
        const text = job.inbox.shift()
        messages.push({ role: 'user', content: text })
        pushEvent(job, 'progress', `收到补充：${text}`)
      }

      let result
      try {
        result = await chatStep(messages, toolsSupported)
      }
      catch (e) {
        // Some models reject the tools field; retry once without tools.
        if (toolsSupported && /tool|function/i.test(String(e?.message))) {
          toolsSupported = false
          result = await chatStep(messages, false)
        }
        else {
          throw e
        }
      }

      totalUsage.prompt_tokens += result.usage.prompt_tokens ?? 0
      totalUsage.completion_tokens += result.usage.completion_tokens ?? 0
      const msg = result.message
      messages.push(msg)

      const toolCalls = msg.tool_calls
      if (toolCalls && toolCalls.length) {
        for (const call of toolCalls) {
          const name = call.function?.name
          let args = {}
          try { args = JSON.parse(call.function?.arguments || '{}') }
          catch { args = {} }
          pushEvent(job, 'progress', `调用 ${name}…`, { tool: name })
          const out = await execTool(name, args)
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(out) })
        }
        continue
      }

      const content = (msg.content || '').trim()
      if (content.startsWith('QUESTION:')) {
        const question = content.slice('QUESTION:'.length).trim()
        job.state = 'waiting'
        job.pending = { kind: 'question', text: question }
        pushEvent(job, 'question', question)
        // Wait for an answer (poll loop folds inbox). Resume on next ask/answer.
        await waitForAnswer(job, deadline)
        job.pending = null
        job.state = 'running'
        continue
      }

      // Final answer.
      job.state = 'done'
      job.result = content
      job.usage = totalUsage
      pushEvent(job, 'result', content)
      return
    }

    // Step cap reached — summarize what we have.
    messages.push({ role: 'user', content: 'Step limit reached. Give your best final answer now as plain text.' })
    const final = await chatStep(messages, false)
    job.state = 'done'
    job.result = (final.message.content || '').trim()
    job.usage = totalUsage
    pushEvent(job, 'result', job.result)
  }
  catch (e) {
    job.state = 'error'
    job.error = String(e?.message || e)
    pushEvent(job, 'error', job.error)
    log('job error', job.id, job.error)
  }
}

function waitForAnswer(job, deadline) {
  return new Promise((resolve) => {
    const tick = () => {
      if (job.stopped || job.inbox.length || Date.now() > deadline)
        return resolve()
      setTimeout(tick, 500)
    }
    tick()
  })
}

// ---------------------------------------------------------------------------
// Tool handlers (MCP tools/call).
// ---------------------------------------------------------------------------
function handleAsk(args) {
  const task = String(args?.task ?? '').trim()
  if (!task)
    return { isError: true, result: { error: 'task is required' } }
  const id = `job-${++jobSeq}-${Date.now().toString(36)}`
  const job = {
    id,
    task,
    context: args?.context ? String(args.context) : '',
    state: 'running',
    events: [],
    inbox: [],
    pending: null,
    result: null,
    error: null,
    usage: null,
    stopped: false,
    startedAt: nowIso(),
  }
  jobs.set(id, job)
  pushEvent(job, 'progress', `开始任务：${task}`)
  // Fire and forget — the companion polls status.
  runJob(job).catch(e => log('runJob fatal', String(e)))
  return { result: { job: id, state: job.state } }
}

function handleStatus(args) {
  const job = jobs.get(String(args?.job ?? ''))
  if (!job)
    return { isError: true, result: { error: 'unknown job' } }
  const cursor = Number(args?.cursor ?? 0)
  const events = job.events.filter(e => e.seq >= cursor)
  return {
    result: {
      job: job.id,
      state: job.state,
      cursor: job.events.length,
      events,
      pending: job.pending,
      result: job.result,
      error: job.error,
      usage: job.usage,
    },
  }
}

function handleAnswer(args) {
  const job = jobs.get(String(args?.job ?? ''))
  if (!job)
    return { isError: true, result: { error: 'unknown job' } }
  const text = String(args?.text ?? '').trim()
  if (!text)
    return { isError: true, result: { error: 'text is required' } }
  job.inbox.push(text)
  return { result: { job: job.id, state: job.state, queued: true } }
}

function handleStop(args) {
  const job = jobs.get(String(args?.job ?? ''))
  if (!job)
    return { isError: true, result: { error: 'unknown job' } }
  job.stopped = true
  job.state = 'stopped'
  pushEvent(job, 'progress', '已停止。')
  return { result: { job: job.id, state: job.state } }
}

function handleHealth() {
  return { result: { ok: true, version: VERSION, model: MODEL, detail: `${jobs.size} job(s) in memory` } }
}

const TOOLS = [
  { name: 'ask', description: 'Delegate a task to the helper agent. Returns {job,state}; poll status for progress.', inputSchema: { type: 'object', properties: { task: { type: 'string' }, context: { type: 'string' } }, required: ['task'] } },
  { name: 'status', description: 'Poll a job. Returns {state,events(since cursor),pending,result,error,usage}.', inputSchema: { type: 'object', properties: { job: { type: 'string' }, cursor: { type: 'number' } }, required: ['job'] } },
  { name: 'answer', description: 'Send the user\'s reply / extra context to a running or waiting job.', inputSchema: { type: 'object', properties: { job: { type: 'string' }, text: { type: 'string' } }, required: ['job', 'text'] } },
  { name: 'stop', description: 'Cancel a job.', inputSchema: { type: 'object', properties: { job: { type: 'string' } }, required: ['job'] } },
  { name: 'health', description: 'Worker health.', inputSchema: { type: 'object', properties: {} } },
]

function dispatchTool(name, args) {
  switch (name) {
    case 'ask': return handleAsk(args)
    case 'status': return handleStatus(args)
    case 'answer': return handleAnswer(args)
    case 'stop': return handleStop(args)
    case 'health': return handleHealth()
    default: return { isError: true, result: { error: `unknown tool: ${name}` } }
  }
}

// ---------------------------------------------------------------------------
// MCP stdio JSON-RPC transport (newline-delimited).
// ---------------------------------------------------------------------------
function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function handleMessage(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'airi-helper-agent', version: VERSION },
    })
    return
  }
  if (method === 'notifications/initialized' || method === 'initialized')
    return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      const { result, isError } = dispatchTool(name, args)
      respond(id, { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!isError })
    }
    catch (e) {
      respond(id, { content: [{ type: 'text', text: JSON.stringify({ error: String(e?.message || e) }) }], isError: true })
    }
    return
  }
  if (id !== undefined)
    respondError(id, -32601, `method not found: ${method}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line)
      continue
    try {
      handleMessage(JSON.parse(line))
    }
    catch (e) {
      log('parse error', String(e))
    }
  }
})
process.stdin.on('end', () => process.exit(0))
log(`ready v${VERSION} model=${MODEL} maxSteps=${MAX_STEPS}`)