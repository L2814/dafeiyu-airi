import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

/**
 * One `get_state` call against the mod's local MCP server.
 *
 * A fresh client per poll on purpose: the server lives inside the game process and
 * disappears whenever the game closes or reloads a save, and a stale session that
 * *looks* connected is much harder to debug than an extra handshake every 15s.
 * Connecting is loopback-only, so it costs a few milliseconds.
 */
export async function readFarmStateViaMcp(url: string, timeoutMs = 12_000): Promise<string> {
  const transport = new StreamableHTTPClientTransport(new URL(url))
  const client = new Client({ name: 'airi-farm', version: '0.1.0' }, { capabilities: {} })

  const timer = setTimeout(() => {
    void client.close().catch(() => {})
  }, timeoutMs)

  try {
    await client.connect(transport)
    const result = await client.callTool({ name: 'get_state', arguments: {} })
    const content = (result as { content?: Array<{ type?: string, text?: string }> }).content ?? []
    const text = content
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text as string)
      .join('\n')
      .trim()
    if (!text)
      throw new Error('get_state returned no text')
    return text
  }
  finally {
    clearTimeout(timer)
    await client.close().catch(() => {})
  }
}
