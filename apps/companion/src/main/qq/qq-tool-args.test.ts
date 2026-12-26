import { describe, expect, it, vi } from 'vitest'

import {
  executeQqToolCall,
  parseQqToolArguments,
  validateQqToolArgsAgainstSchema,
} from './qq-tool-dispatch'

describe('P0-3 strict tool argument parsing and schema validation', () => {
  it('rejects malformed JSON, null, arrays, and primitives', () => {
    for (const bad of ['{bad', '{"fact":', 'null', '[]', '"str"', '123', null, [], 42, true]) {
      const res = parseQqToolArguments(bad)
      expect(res.ok).toBe(false)
      if (!res.ok)
        expect(res.error).toBe('INVALID_TOOL_ARGUMENTS')
    }
    expect(parseQqToolArguments(undefined)).toEqual({ ok: true, args: {} })
    expect(parseQqToolArguments('')).toEqual({ ok: true, args: {} })
    expect(parseQqToolArguments('{"fact":"ok"}')).toEqual({ ok: true, args: { fact: 'ok' } })
  })

  it('never reaches permission check or handler on bad JSON or schema violations', async () => {
    const checkToolPermission = vi.fn(() => null)
    const saveQqMemory = vi.fn(() => ({ ok: true }))
    const schema = {
      type: 'object',
      required: ['fact'],
      properties: {
        fact: { type: 'string', minLength: 2, maxLength: 10 },
        level: { type: 'integer', minimum: 1, maximum: 5 },
        mode: { type: 'string', enum: ['a', 'b'] },
      },
    }
    const deps: any = {
      checkToolPermission,
      saveQqMemory,
      getToolSchema: (name: string) => (name === 'qq_remember' ? schema : undefined),
    }
    const ctx: any = {
      convo: { key: 'private:10001', type: 'private', id: 10001 },
      cfg: {},
      turnRole: 'owner',
      state: { batchToolTrace: [] },
    }

    const badCalls = [
      '{truncated',
      'null',
      '[]',
      JSON.stringify({}), // missing required fact
      JSON.stringify({ fact: 123 }), // wrong type
      JSON.stringify({ fact: 'x' }), // minLength
      JSON.stringify({ fact: '01234567890' }), // maxLength
      JSON.stringify({ fact: 'ok', level: 9 }), // above maximum
      JSON.stringify({ fact: 'ok', level: 2.5 }), // non-integer
      JSON.stringify({ fact: 'ok', mode: 'z' }), // invalid enum
    ]
    for (const raw of badCalls) {
      const res = await executeQqToolCall({ function: { name: 'qq_remember', arguments: raw } }, ctx, deps)
      expect(res.ok).toBe(false)
      expect(res.error).toBe('INVALID_TOOL_ARGUMENTS')
    }
    expect(checkToolPermission).not.toHaveBeenCalled()
    expect(saveQqMemory).not.toHaveBeenCalled()

    // Valid owner call passes through to handler normally
    const okRes = await executeQqToolCall(
      { function: { name: 'qq_remember', arguments: JSON.stringify({ fact: 'hi', level: 3, mode: 'a' }) } },
      { ...ctx, turnRole: 'owner' },
      deps,
    )
    expect(okRes.ok).toBe(true)
    expect(checkToolPermission).toHaveBeenCalledTimes(1)
    expect(saveQqMemory).toHaveBeenCalledTimes(1)
  })

  it('passes when no schema is registered', () => {
    expect(validateQqToolArgsAgainstSchema({ any: 1 }, undefined)).toEqual({ ok: true })
  })

  it('accepts numbers for fields declared as string-or-number and rejects other wrong types', () => {
    const schema = {
      type: 'object',
      properties: {
        replyToMessageId: { type: ['string', 'number'] },
        dueAt: { type: ['string', 'number'] },
      },
    }
    expect(validateQqToolArgsAgainstSchema({ replyToMessageId: 123, dueAt: 1700000000000 }, schema)).toEqual({ ok: true })
    expect(validateQqToolArgsAgainstSchema({ replyToMessageId: 'abc', dueAt: '2026-12-25T09:00:00+08:00' }, schema)).toEqual({ ok: true })
    expect(validateQqToolArgsAgainstSchema({ replyToMessageId: true }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:replyToMessageId' })
    expect(validateQqToolArgsAgainstSchema({ dueAt: [] }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:dueAt' })
  })
})

describe('P2-3 schema validator covers unknown types, arrays, nested objects, and additionalProperties', () => {
  it('rejects an unknown schema type instead of accepting the value', () => {
    const schema = { type: 'object', properties: { value: { type: 'any' } } }
    expect(validateQqToolArgsAgainstSchema({ value: 1 }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:value' })
  })

  it('validates array items', () => {
    const schema = { type: 'object', properties: { messages: { type: 'array', items: { type: 'string', minLength: 2 } } } }
    expect(validateQqToolArgsAgainstSchema({ messages: ['ok', 'yes'] }, schema)).toEqual({ ok: true })
    expect(validateQqToolArgsAgainstSchema({ messages: 'not-array' }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:messages' })
    expect(validateQqToolArgsAgainstSchema({ messages: ['ok', 3] }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:messages[1]' })
    expect(validateQqToolArgsAgainstSchema({ messages: ['ok', 'x'] }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'too_short:messages[1]' })
  })

  it('validates nested object properties', () => {
    const schema = {
      type: 'object',
      properties: {
        nested: { type: 'object', required: ['count'], properties: { count: { type: 'integer' } } },
      },
    }
    expect(validateQqToolArgsAgainstSchema({ nested: { count: 2 } }, schema)).toEqual({ ok: true })
    expect(validateQqToolArgsAgainstSchema({ nested: {} }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'missing_required:nested.count' })
    expect(validateQqToolArgsAgainstSchema({ nested: { count: '2' } }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:nested.count' })
    expect(validateQqToolArgsAgainstSchema({ nested: 5 }, schema)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'invalid_type:nested' })
  })

  it('rejects unknown properties when additionalProperties is false and allows them otherwise', () => {
    const strict = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        nested: { type: 'object', additionalProperties: false, properties: { count: { type: 'integer' } } },
      },
      additionalProperties: false,
    }
    expect(validateQqToolArgsAgainstSchema({ name: 'x' }, strict)).toEqual({ ok: true })
    expect(validateQqToolArgsAgainstSchema({ name: 'x', extra: 1 }, strict)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'unknown_property:extra' })
    expect(validateQqToolArgsAgainstSchema({ nested: { count: 1, extra: 1 } }, strict)).toEqual({ ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'unknown_property:nested.extra' })
    const loose = { type: 'object', properties: { name: { type: 'string' } } }
    expect(validateQqToolArgsAgainstSchema({ name: 'x', extra: 1 }, loose)).toEqual({ ok: true })
  })
})
