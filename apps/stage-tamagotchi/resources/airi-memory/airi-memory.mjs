#!/usr/bin/env node
/**
 * AIRI Memory MCP Server (airi-memory.mjs)
 * Gives OpenCode Brain direct native code-mode access to:
 *   1. AIRI's long-term memory store (userData/memory.json, ~927 entries) -> recall & save
 *   2. QQ cross-channel recent messages (C:\tmp\airi-qq-brain\qq-history.jsonl)
 * Runs cleanly over stdio JSON-RPC 2.0 inside OpenCode's MCP pool.
 */
import process from 'node:process'
import readline from 'node:readline'

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MEMORY_PATH = process.env.AIRI_MEMORY_PATH
  || join(process.env.APPDATA || 'C:\\Users\\PC\\AppData\\Roaming', '@proj-airi', 'stage-tamagotchi', 'memory.json')
const EXISTING_DUMP_PATH = process.env.AIRI_MEMORY_DUMP_PATH || 'C:\\tmp\\airi-existing-memory.json'
const OPENCODE_MEM_PATH = process.env.AIRI_OPENCODE_MEMORY_PATH || 'C:\\tmp\\airi-opencode-memories.json'
const QQ_HISTORY_PATH = process.env.AIRI_QQ_HISTORY_PATH
  || 'C:\\tmp\\airi-qq-brain\\qq-history.jsonl'

function readJsonArray(filePath) {
  try {
    if (!existsSync(filePath))
      return []
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (Array.isArray(parsed))
      return parsed
    if (Array.isArray(parsed?.memories))
      return parsed.memories
    return []
  }
  catch {
    return []
  }
}

function loadMemories() {
  const byId = new Map()
  for (const sourcePath of [EXISTING_DUMP_PATH, MEMORY_PATH, OPENCODE_MEM_PATH]) {
    for (const item of readJsonArray(sourcePath)) {
      if (item && typeof item === 'object') {
        const key = String(item.id || `${item.description}:${item.updatedAt || ''}`)
        byId.set(key, item)
      }
    }
  }
  const list = [...byId.values()]
  return { raw: list, list, shape: 'array' }
}

function recallMemories(query = '', limit = 8) {
  const { list } = loadMemories()
  const active = list.filter(m => m && !m.deleted)
  const q = String(query || '').trim().toLowerCase()
  const tokens = q.split(/[\s,，。？！!?、;；:：/]+/).filter(t => t.length >= 2)
  const scored = []
  for (let i = 0; i < active.length; i++) {
    const m = active[i]
    const desc = String(m.description || m.title || '')
    const body = String(m.body || m.content || '')
    const hay = `${desc}\n${body}`.toLowerCase()
    let score = 0
    if (q && hay.includes(q))
      score += 10
    for (const t of tokens) {
      if (hay.includes(t))
        score += 3
    }
    if (!q && (m.importance || 0) >= 4)
      score += Number(m.importance || 1)
    if (score > 0 || !q) {
      scored.push({
        score: score + Number(m.importance || 0) * 0.25 + (i / Math.max(1, active.length)) * 0.1,
        id: m.id,
        importance: m.importance ?? 1,
        description: desc,
        body: body.slice(0, 320),
        ...(m.image ? { image: m.image, imageUrl: m.imageUrl || '' } : {}),
      })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  return {
    totalMemories: active.length,
    hits: scored.slice(0, Math.max(1, Math.min(20, Number(limit) || 8))),
  }
}

function saveMemory({ description, body = '', importance = 4, image = '' }) {
  const desc = String(description || '').trim()
  if (!desc)
    throw new Error('description 不能为空')
  const savedList = readJsonArray(OPENCODE_MEM_PATH)
  const item = {
    id: `oc-mem-${Date.now().toString(36)}`,
    description: desc,
    body: String(body || ''),
    importance: Math.max(1, Math.min(10, Number(importance) || 4)),
    createdAt: new Date().toISOString(),
    source: 'opencode-brain',
    ...(image
      ? {
          image: String(image),
          imageUrl: String(image).startsWith('http')
            ? String(image)
            : `http://127.0.0.1:18800/memory-images/${String(image).split(/[\\/]/).pop()}`,
        }
      : {}),
  }
  savedList.push(item)
  writeFileSync(OPENCODE_MEM_PATH, JSON.stringify(savedList, null, 2), 'utf8')
  const { list } = loadMemories()
  return { ok: true, saved: item, totalMemories: list.length }
}

/**
 * 忘记：只允许删除 opencode-brain 自己写入的记忆（source==='opencode-brain'），
 * 原版 AIRI 的 927 条历史记忆永不删除，避免一键抹掉人格底座。
 */
function forgetMemories({ id, query } = {}) {
  const savedList = readJsonArray(OPENCODE_MEM_PATH)
  const q = String(query || '').trim().toLowerCase()
  let removed = 0
  const kept = []
  for (const item of savedList) {
    const own = item && item.source === 'opencode-brain'
    const byId = id && String(item?.id || '') === String(id)
    const byQuery = q && `${item?.description || ''}\n${item?.body || ''}`.toLowerCase().includes(q)
    if (own && (byId || byQuery)) {
      removed += 1
      continue
    }
    kept.push(item)
  }
  if (removed > 0)
    writeFileSync(OPENCODE_MEM_PATH, JSON.stringify(kept, null, 2), 'utf8')
  const { list } = loadMemories()
  return { ok: true, removed, remainingBrainMemories: kept.length, totalMemories: list.length }
}

/**
 * 索引：返回「只有摘要」的清单，用于把记忆索引注入系统提示，
 * 由模型自己决定要不要 read（记忆内容仍通过 memory_recall 取全文）。
 */
function memoryIndex({ limit = 40 } = {}) {
  const { list } = loadMemories()
  const active = list.filter(m => m && !m.deleted)
  const ranked = active
    .map((m, i) => ({
      id: m.id,
      description: String(m.description || m.title || '').slice(0, 90),
      importance: Number(m.importance || 1),
      source: m.source || 'airi',
      updatedAt: m.updatedAt || m.createdAt || '',
      _i: i,
    }))
    .sort((a, b) => (b.importance - a.importance) || (b.updatedAt > a.updatedAt ? 1 : -1) || (a._i - b._i))
    .slice(0, Math.max(1, Math.min(120, Number(limit) || 40)))
    .map(({ _i, ...rest }) => rest)
  return { totalMemories: active.length, index: ranked }
}

function readQqRecent(limit = 12) {
  if (!existsSync(QQ_HISTORY_PATH))
    return { count: 0, messages: [] }
  const lines = readFileSync(QQ_HISTORY_PATH, 'utf8').trim().split('\n').filter(Boolean)
  const out = []
  for (const line of lines.slice(-Math.max(1, Math.min(40, Number(limit) || 12)))) {
    try {
      const j = JSON.parse(line)
      out.push({
        sender: j.sender || 'unknown',
        source: j.source || 'qq',
        text: String(j.text || '').slice(0, 300),
        ts: j.ts || j.time || '',
      })
    }
    catch {}
  }
  return { count: out.length, messages: out }
}

function logQqSync(sender, text, source = 'opencode') {
  try {
    mkdirSync('C:\\tmp\\airi-qq-brain', { recursive: true })
    appendFileSync(QQ_HISTORY_PATH, `${JSON.stringify({
      ts: new Date().toISOString(),
      sender,
      text: String(text || '').slice(0, 1200),
      source,
    })}\n`, 'utf8')
  }
  catch {}
}

const TOOLS = [
  {
    name: 'memory_recall',
    description: '从 AIRI 长期记忆库（~927条重要回忆、喜好、游戏经历、约定）按关键词检索相关记忆。当用户问“还记得吗/以前/喜好/上次”或需要回忆上下文时调用。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词（留空则按重要性返回核心长期记忆）' },
        limit: { type: 'number', description: '返回条数，默认 8' },
      },
    },
  },
  {
    name: 'memory_save',
    description: '将新的重要事实、主人偏好、游戏约定长期存入 AIRI 记忆库（持久化到 memory.json）。',
    inputSchema: {
      type: 'object',
      properties: {
        description: { type: 'string', description: '简明一句话记忆摘要' },
        body: { type: 'string', description: '可选补充细节' },
        importance: { type: 'number', description: '重要度 1-10，默认 5' },
        image: { type: 'string', description: '可选图片：本地路径（C:\\tmp\\airi-memory\\images\\x.jpg）或 http 地址；记忆会把图一起存下，之后 recall 能看图' },
      },
      required: ['description'],
    },
  },
  {
    name: 'qq_recent',
    description: '读取主人与大肥鱼在 QQ 端与桌面端的最近跨端对话记录，保持两端记忆一致。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '读取条数，默认 12' },
      },
    },
  },
  {
    name: 'memory_forget',
    description: '忘记一条由你自己写入（source=opencode-brain）的记忆。原版 AIRI 的 927 条历史记忆不会被删除。用 id 精确删，或用 query 按关键词删。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要删除的记忆 id（优先）' },
        query: { type: 'string', description: '没有 id 时按关键词匹配删除' },
      },
    },
  },
  {
    name: 'memory_index',
    description: '取回 AIRI 长期记忆的「索引」（只有摘要+重要度，不含正文），用于拼进系统提示让模型知道有什么可回忆；要正文再用 memory_recall。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '索引条数，默认 40，最多 120' },
      },
    },
  },
]

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
function reply(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

rl.on('line', (line) => {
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
        serverInfo: { name: 'airi-memory-mcp', version: '1.0.0' },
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
      if (name === 'memory_recall') {
        out = recallMemories(args.query, args.limit)
      }
      else if (name === 'memory_save') {
        out = saveMemory(args)
      }
      else if (name === 'memory_forget') {
        out = forgetMemories(args)
      }
      else if (name === 'memory_index') {
        out = memoryIndex(args)
      }
      else if (name === 'qq_recent') {
        out = readQqRecent(args.limit)
      }
      else if (name === 'sync_note') {
        logQqSync(args.sender || '大肥鱼小姐', args.text, 'opencode')
        out = { ok: true }
      }
      else {
        throw new Error(`Unknown tool: ${name}`)
      }
      return reply({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } })
    }
    catch (err) {
      return reply({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(err?.message || err) }] } })
    }
  }
  return reply({ jsonrpc: '2.0', id, result: {} })
})

process.stderr.write('[airi-memory-mcp] ready\n')
