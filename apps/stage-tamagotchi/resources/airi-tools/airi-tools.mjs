#!/usr/bin/env node
/**
 * airi-tools.mjs — 把「工具目录」暴露成一个 MCP 工具：tool_index。
 *
 * AIRI 调用工具前不再靠提示词里背清单：她读 C:\tmp\airi-tools\README.md，
 * 或者直接调 tool_index({ query: "关键词" }) 在这里按名字/用途/来源检索。
 * 目录内容由 apps/stage-tamagotchi/scripts/gen-tool-catalog.mjs 从真实工具定义
 * 自动生成（MCP tools/list + QQ 原生 TOOLS），本服务只负责读取和过滤。
 *
 * 环境变量：AIRI_TOOLS_DIR 覆盖目录（默认 C:\tmp\airi-tools）。
 * 协议：MCP stdio，换行分隔 JSON-RPC（与 resources/airi-memory 一致）。
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const DIR = process.env.AIRI_TOOLS_DIR || 'C:\\tmp\\airi-tools'
const README = path.join(DIR, 'README.md')
const INDEX = path.join(DIR, 'index.json')

function reply(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

function loadCatalog() {
  const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'))
  const readme = fs.readFileSync(README, 'utf8')
  return { index, readme }
}

function matches(tool, query) {
  const q = query.toLowerCase().trim()
  if (!q) return true
  const hay = `${tool.name} ${tool.server} ${tool.source} ${tool.description}`.toLowerCase()
  return q.split(/\s+/).every(part => hay.includes(part))
}

const TOOLS = [
  {
    name: 'tool_index',
    description: '工具目录检索器（先看这里，再决定调什么工具）。不带 query 返回 README 总目录 + 全部工具名/数量；带 query 按关键词（工具名/用途/server）过滤，返回每个命中工具的文档路径、参数、风险等级和调用方式。目录由真实工具定义自动生成，不要凭记忆猜工具名。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，如“记忆/发送/schedule/factorio”；留空返回总目录' },
        limit: { type: 'integer', description: '最多返回多少条（默认 20）' },
        full: { type: 'boolean', description: 'true 时连 README 全文一起返回（默认 false，只返回命中条目）' },
      },
    },
  },
]

async function callTool(name, args) {
  if (name !== 'tool_index') return { isError: true, content: [{ type: 'text', text: `unknown tool ${name}` }] }
  const query = String(args?.query ?? '').trim()
  const limit = Math.max(1, Math.min(100, Number(args?.limit ?? 20)))
  let catalog
  try { catalog = loadCatalog() }
  catch (err) {
    return {
      isError: true,
      content: [{
        type: 'text',
        text: `工具目录还没生成（${DIR}）：${err.message}。让主人运行 \`cd apps\\stage-tamagotchi && pnpm tools:catalog\` 重新生成。`,
      }],
    }
  }
  const { index, readme } = catalog
  // 不带 query 时要能一眼看全：返回目录里全部工具，而不是被 limit 截断。
  // 带 query 才按 limit 截（默认 20），避免无关结果刷屏。
  const hits = query
    ? index.tools.filter(t => matches(t, query)).slice(0, limit)
    : index.tools.slice()
  const result = {
    total: index.total,
    returned: hits.length,
    bySource: index.bySource,
    generatedAt: index.generatedAt,
    docDir: DIR,
    query: query || null,
    matched: hits.length,
    tools: hits.map(t => ({
      name: t.name,
      server: t.server,
      source: t.source,
      risk: t.risk,
      use: t.description,
      params: t.params,
      doc: path.join(DIR, t.doc),
      call: t.source === 'native-qq' ? `QQ 模块每轮自动注册 (${t.name})` : `tools.${t.server}.${t.name}(...)`,
      example: t.example,
    })),
  }
  if (!query || args?.full) result.readme = readme
  if (index.unavailableServers?.length) result.unavailableServers = index.unavailableServers.map(s => s.name)
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  let msg
  try { msg = JSON.parse(line) }
  catch { return }
  if (!msg || typeof msg !== 'object') return
  const { id, method, params } = msg
  if (method === 'initialize') {
    return reply({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'airi-tools', version: '1.0.0' } } })
  }
  if (method === 'notifications/initialized') return
  if (method === 'tools/list') return reply({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
  if (method === 'tools/call') {
    const name = String(params?.name ?? '')
    const args = params?.arguments || {}
    try {
      const out = await callTool(name, args)
      return reply({ jsonrpc: '2.0', id, result: out })
    }
    catch (error) {
      return reply({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(error?.message || error) }] } })
    }
  }
  if (id !== undefined) reply({ jsonrpc: '2.0', id, result: {} })
})
