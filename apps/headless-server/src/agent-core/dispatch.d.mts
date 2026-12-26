/**
 * JSON-schema subset accepted by `validateQqToolArgsAgainstSchema`.
 * Unknown keywords stay readable so callers can pass provider schemas unchanged.
 */
export interface QqToolJsonSchema {
  type?: string | string[]
  enum?: readonly unknown[]
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  items?: QqToolJsonSchema
  properties?: Record<string, QqToolJsonSchema>
  required?: readonly unknown[]
  additionalProperties?: boolean
  [keyword: string]: unknown
}

export function parseQqToolArguments(
  rawArgs: unknown,
): { ok: true, args: Record<string, unknown> } | { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: string }

export function validateQqToolArgsAgainstSchema(
  args: Record<string, unknown>,
  schema: QqToolJsonSchema | undefined,
): { ok: true } | { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: string }
