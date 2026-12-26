/**
 * Pure QQ tool argument parsing and schema validation.
 * Moved verbatim from `apps/companion/src/main/qq/qq-tool-dispatch.ts` so the
 * companion and the headless server share one implementation.
 */

/**
 * JSON-schema subset accepted by `validateQqToolArgsAgainstSchema`.
 * Unknown keywords stay readable so callers can pass provider schemas unchanged.
 *
 * @typedef {{
 *   type?: string | string[]
 *   enum?: readonly unknown[]
 *   minimum?: number
 *   maximum?: number
 *   minLength?: number
 *   maxLength?: number
 *   items?: QqToolJsonSchema
 *   properties?: Record<string, QqToolJsonSchema>
 *   required?: readonly unknown[]
 *   additionalProperties?: boolean
 *   [keyword: string]: unknown
 * }} QqToolJsonSchema
 */

/**
 * @param {unknown} rawArgs
 * @returns {{ ok: true, args: Record<string, unknown> } | { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: string }}
 */
export function parseQqToolArguments(
  rawArgs,
) {
  if (rawArgs === undefined || rawArgs === '')
    return { ok: true, args: {} }
  let parsed
  if (typeof rawArgs === 'string') {
    try {
      parsed = JSON.parse(rawArgs)
    }
    catch {
      return { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'malformed_json' }
    }
  }
  else {
    parsed = rawArgs
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: 'arguments_must_be_object' }
  }
  return { ok: true, args: parsed }
}

/**
 * @typedef {{ ok: true } | { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: string }} QqToolArgValidation
 */

/**
 * @param {string} detail
 * @returns {QqToolArgValidation}
 */
function invalidQqToolArg(detail) {
  return { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail }
}

/**
 * Validate one value against the JSON-schema subset used by QQ tool schemas:
 * type (string or union), enum, minimum, maximum, minLength, maxLength,
 * properties, array items, and additionalProperties === false.
 * Unknown type keywords fail closed. oneOf/anyOf are not enforced yet, because no
 * QQ tool schema uses them.
 *
 * @param {unknown} val
 * @param {QqToolJsonSchema} schema
 * @param {string} path
 * @returns {QqToolArgValidation}
 */
function validateQqToolArgValue(
  val,
  schema,
  path,
) {
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const matches = types.some((t) => {
      if (t === 'string') return typeof val === 'string'
      if (t === 'number') return typeof val === 'number' && Number.isFinite(val)
      if (t === 'integer') return typeof val === 'number' && Number.isInteger(val)
      if (t === 'boolean') return typeof val === 'boolean'
      if (t === 'array') return Array.isArray(val)
      if (t === 'object') return !!val && typeof val === 'object' && !Array.isArray(val)
      if (t === 'null') return val === null
      // Unknown type keywords fail closed instead of accepting every value.
      return false
    })
    if (!matches)
      return invalidQqToolArg(`invalid_type:${path}`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(val))
    return invalidQqToolArg(`invalid_enum:${path}`)
  if (typeof val === 'number') {
    if (typeof schema.minimum === 'number' && val < schema.minimum)
      return invalidQqToolArg(`below_minimum:${path}`)
    if (typeof schema.maximum === 'number' && val > schema.maximum)
      return invalidQqToolArg(`above_maximum:${path}`)
  }
  if (typeof val === 'string') {
    if (typeof schema.minLength === 'number' && val.length < schema.minLength)
      return invalidQqToolArg(`too_short:${path}`)
    if (typeof schema.maxLength === 'number' && val.length > schema.maxLength)
      return invalidQqToolArg(`too_long:${path}`)
  }
  if (Array.isArray(val) && schema.items && typeof schema.items === 'object') {
    for (let i = 0; i < val.length; i++) {
      const itemCheck = validateQqToolArgValue(val[i], schema.items, `${path}[${i}]`)
      if (!itemCheck.ok)
        return itemCheck
    }
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const record = val
    const childProps = schema.properties && typeof schema.properties === 'object'
      ? schema.properties
      : undefined
    if (childProps) {
      for (const [key, childRaw] of Object.entries(childProps)) {
        if (record[key] === undefined)
          continue
        const childSchema = childRaw
        if (!childSchema || typeof childSchema !== 'object')
          continue
        const childCheck = validateQqToolArgValue(record[key], childSchema, `${path}.${key}`)
        if (!childCheck.ok)
          return childCheck
      }
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && (record[key] === undefined || record[key] === null))
          return invalidQqToolArg(`missing_required:${path}.${key}`)
      }
    }
    if (schema.additionalProperties === false) {
      const declared = new Set(childProps ? Object.keys(childProps) : [])
      for (const key of Object.keys(record)) {
        if (!declared.has(key))
          return invalidQqToolArg(`unknown_property:${path}.${key}`)
      }
    }
  }
  return { ok: true }
}

/**
 * @param {Record<string, unknown>} args
 * @param {QqToolJsonSchema | undefined} schema
 * @returns {{ ok: true } | { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: string }}
 */
export function validateQqToolArgsAgainstSchema(
  args,
  schema,
) {
  if (!schema || typeof schema !== 'object')
    return { ok: true }
  const required = schema.required
  if (Array.isArray(required)) {
    for (const key of required) {
      if (typeof key === 'string' && (args[key] === undefined || args[key] === null)) {
        return { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: `missing_required:${key}` }
      }
    }
  }
  const props = schema.properties
  if (props && typeof props === 'object') {
    for (const [key, propRaw] of Object.entries(props)) {
      if (args[key] === undefined)
        continue
      const prop = propRaw
      if (!prop || typeof prop !== 'object')
        continue
      const check = validateQqToolArgValue(args[key], prop, key)
      if (!check.ok)
        return check
    }
  }
  if (schema.additionalProperties === false) {
    const declared = new Set(props && typeof props === 'object' ? Object.keys(props) : [])
    for (const key of Object.keys(args)) {
      if (!declared.has(key))
        return { ok: false, error: 'INVALID_TOOL_ARGUMENTS', detail: `unknown_property:${key}` }
    }
  }
  return { ok: true }
}
