/**
 * Stage B Step 5 — Shared no-tool Agent Core workflow runner (pure JS, port-injected).
 *
 * Unifies Headless QQ auto-reply onto the canonical Agent Core contracts
 * (`NormalizedMessage` -> `AgentDecision(toolMode:'none')` -> single `complete` -> `AgentResponse`)
 * without introducing any tools, changing memory permissions, or altering single-message delivery.
 */
import {
  buildResponseSegment,
  createNoToolWorkflowDecision,
  normalizeMessage,
  validateAgentDecision,
} from './contracts.mjs'
import { resolveBatchTurnRole } from './protocol.mjs'

export function defaultIsSilentReply(text) {
  const clean = String(text ?? '').trim()
  return !clean || clean === 'SILENT' || clean === '沉默'
}

/**
 * Execute one deterministic no-tool agent turn using injected ports.
 * Returns an `AgentRunResult` (`{ decision, turnRole, message, toolResults: [], response }`).
 */
export async function runNoToolAgentTurn(opts) {
  const {
    message: rawMessage,
    ids = { selfId: 0, ownerId: 0 },
    isOwnerPrivate = false,
    activeModel = 'headless-no-tool',
    candidates,
    complete,
    transformOutput,
    isSilent = defaultIsSilentReply,
  } = opts || {}

  if (typeof complete !== 'function') {
    throw new TypeError('runNoToolAgentTurn: complete port must be a function')
  }

  // 1. Perception
  const message = normalizeMessage(rawMessage, ids)

  // 2. Planning (strictly toolMode:'none', tools:[], maxSteps:0)
  const decision = createNoToolWorkflowDecision(activeModel, candidates)
  const check = validateAgentDecision(decision)
  if (!check.ok) {
    throw new Error(`runNoToolAgentTurn: invalid decision (${check.error})`)
  }

  // 3. Authorization (deterministic turn role computation; no tools granted)
  const turnRole = resolveBatchTurnRole({
    isOwnerPrivate: Boolean(isOwnerPrivate),
    ownerId: Number(ids?.ownerId ?? 0),
    lines: [{
      userId: message.identity.userId,
      triggers: message.triggers,
    }],
  })

  // 4. Execution (single completion call, zero tool loop)
  const rawReply = await complete({ message, decision, turnRole })
  if (isSilent(rawReply)) {
    return {
      message,
      turnRole,
      decision,
      toolResults: [],
      response: { segments: [], finished: true, deliveryVerified: false },
    }
  }

  // 5. Verification & output transform
  const finalReply = typeof transformOutput === 'function'
    ? String(transformOutput(rawReply, { message, decision, turnRole }) ?? '').trim()
    : String(rawReply ?? '').trim()

  if (isSilent(finalReply)) {
    return {
      message,
      turnRole,
      decision,
      toolResults: [],
      response: { segments: [], finished: true, deliveryVerified: false },
    }
  }

  // 6. Response (canonical single text segment)
  const segment = buildResponseSegment({ kind: 'text', text: finalReply })
  return {
    message,
    turnRole,
    decision,
    toolResults: [],
    response: {
      segments: [segment],
      finished: true,
      deliveryVerified: false,
    },
  }
}
