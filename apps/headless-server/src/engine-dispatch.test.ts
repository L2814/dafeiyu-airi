import { describe, expect, it } from 'vitest'

import { BUILTIN_TOOLS } from './builtin-mcp.mjs'
import { parseAndValidateLiteToolCall } from './engine.mjs'

describe('Stage B Step 4: headless lite tool argument gate', () => {
  it('rejects malformed JSON, null, arrays, and primitives before mcpHandler.callTool', () => {
    for (const raw of ['{bad', '{"command":', 'null', '[]', '"str"', '42', null, [], 123, true]) {
      const res = parseAndValidateLiteToolCall({ function: { name: 'shell_exec', arguments: raw } }, BUILTIN_TOOLS)
      expect(res.ok).toBe(false)
      expect(res.error).toBe('INVALID_TOOL_ARGUMENTS')
    }
  })

  it('rejects schema violations against BUILTIN_TOOLS inputSchema', () => {
    const missing = parseAndValidateLiteToolCall({ function: { name: 'fs_write', arguments: JSON.stringify({ path: 'a.txt' }) } }, BUILTIN_TOOLS)
    expect(missing.ok).toBe(false)
    expect(missing.error).toBe('INVALID_TOOL_ARGUMENTS')

    const wrongType = parseAndValidateLiteToolCall({ function: { name: 'shell_exec', arguments: JSON.stringify({ command: 123 }) } }, BUILTIN_TOOLS)
    expect(wrongType.ok).toBe(false)
    expect(wrongType.error).toBe('INVALID_TOOL_ARGUMENTS')

    const badEnum = parseAndValidateLiteToolCall({ function: { name: 'xiaoai_speak_custom', arguments: JSON.stringify({ action: 'explode' }) } }, BUILTIN_TOOLS)
    expect(badEnum.ok).toBe(false)
    expect(badEnum.error).toBe('INVALID_TOOL_ARGUMENTS')
  })

  it('accepts valid arguments and empty args for tools without required fields', () => {
    const okShell = parseAndValidateLiteToolCall({ function: { name: 'shell_exec', arguments: JSON.stringify({ command: 'echo ok', timeoutMs: 5000 }) } }, BUILTIN_TOOLS)
    expect(okShell).toEqual({ ok: true, name: 'shell_exec', args: { command: 'echo ok', timeoutMs: 5000 } })

    const okNoArgs = parseAndValidateLiteToolCall({ function: { name: 'comm_agents', arguments: undefined } }, BUILTIN_TOOLS)
    expect(okNoArgs).toEqual({ ok: true, name: 'comm_agents', args: {} })

    const unknownTool = parseAndValidateLiteToolCall({ function: { name: 'custom_ext_tool', arguments: JSON.stringify({ a: 1 }) } }, BUILTIN_TOOLS)
    expect(unknownTool).toEqual({ ok: true, name: 'custom_ext_tool', args: { a: 1 } })
  })
})
