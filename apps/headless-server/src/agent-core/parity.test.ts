import { describe, expect, it } from 'vitest'

import { normalizeMessage } from './contracts.mjs'
import { authorizeAgentToolCall, authorizeLitePlannedTool, planLiteToolDecision } from './policy.mjs'
import { resolveBatchTurnRole } from './protocol.mjs'

const SELF_ID = 90001
const OWNER_ID = 10001
const MEMBER_ID = 20002

describe('Stage B Step 7: Desktop/Headless Agent Core parity suite (§7 cases 1–6)', () => {
  it('case 1: group owner turn resolves owner role but still denies owner-private hidden tools', () => {
    const turnRole = resolveBatchTurnRole({
      isOwnerPrivate: false,
      ownerId: OWNER_ID,
      lines: [{ userId: OWNER_ID, triggers: { atBot: true } }],
    })
    expect(turnRole).toBe('owner')
    const convo = { key: 'group:30003', type: 'group' as const, id: 30003 }
    expect(authorizeAgentToolCall({ tool: 'engineer_pending', convo, ownerId: OWNER_ID, turnRole }).allowed).toBe(false)
    expect(authorizeAgentToolCall({ tool: 'engineer_pending', convo, ownerId: OWNER_ID, turnRole }).reason).toBe('owner-private-tool')
    expect(authorizeAgentToolCall({ tool: 'smarthome_control', convo, ownerId: OWNER_ID, turnRole }).allowed).toBe(false)
    expect(authorizeAgentToolCall({ tool: 'farm_status', convo, ownerId: OWNER_ID, turnRole }).allowed).toBe(true)
  })

  it('case 2: group member turn denies farm_* and owner-private hidden tools', () => {
    const turnRole = resolveBatchTurnRole({
      isOwnerPrivate: false,
      ownerId: OWNER_ID,
      lines: [{ userId: MEMBER_ID, triggers: { atBot: true } }],
    })
    expect(turnRole).toBe('member')
    const convo = { key: 'group:30003', type: 'group' as const, id: 30003 }
    expect(authorizeAgentToolCall({ tool: 'farm_status', convo, ownerId: OWNER_ID, turnRole }).allowed).toBe(false)
    expect(authorizeAgentToolCall({ tool: 'tasks_list', convo, ownerId: OWNER_ID, turnRole }).allowed).toBe(false)
    expect(authorizeAgentToolCall({ tool: 'qq_send_message', convo, ownerId: OWNER_ID, turnRole }).allowed).toBe(true)
  })

  it('case 3: owner private chat allows owner tools unless danger write blocked', () => {
    const convo = { key: `private:${OWNER_ID}`, type: 'private' as const, id: OWNER_ID }
    for (const tool of ['engineer_pending', 'tasks_list', 'smarthome_control', 'okm_status', 'cwagent_status', 'farm_status']) {
      expect(authorizeAgentToolCall({ tool, convo, ownerId: OWNER_ID, turnRole: 'owner' }).allowed).toBe(true)
    }
    const dangerDenied = authorizeAgentToolCall({
      tool: 'shell_exec',
      convo,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      risk: 'danger',
      allowWrite: false,
    })
    expect(dangerDenied.allowed).toBe(false)
    expect(dangerDenied.reason).toBe('allowWrite_false')
  })

  it('case 4: non-owner private chat denies hidden tools and owner device controls', () => {
    const convo = { key: `private:${MEMBER_ID}`, type: 'private' as const, id: MEMBER_ID }
    expect(authorizeAgentToolCall({ tool: 'qq_read_engineer', convo, ownerId: OWNER_ID, turnRole: 'member' }).allowed).toBe(false)
    expect(authorizeAgentToolCall({ tool: 'smarthome_control', convo, ownerId: OWNER_ID, turnRole: 'member' }).allowed).toBe(false)
  })

  it('case 5: nickname starting with 你 or matching bot name resolves member (P0-2 parity)', () => {
    const msg = normalizeMessage({
      sessionId: 'group:30003',
      channel: 'qq',
      identity: { userId: MEMBER_ID, displayName: '你（大肥鱼小姐）' },
      text: 'hi',
    }, { selfId: SELF_ID, ownerId: OWNER_ID })
    expect(msg.speakerKind).toBe('member')
  })

  it('case 6: headless lite planning preserves allowlist without widening privileges', () => {
    const available = [
      { name: 'tool_index' },
      { name: 'memory_recall' },
      { name: 'shell_exec' },
      { name: 'fs_write' },
    ]
    const baseAllowed = new Set(['tool_index', 'memory_recall'])
    const unlocked = new Set<string>()
    const planned = planLiteToolDecision({
      activeModel: 'gemini-flash',
      availableTools: available,
      baseAllowed,
      unlocked,
      allowAllTools: false,
      maxSteps: 8,
    })
    expect(planned.decision.toolMode).toBe('auto')
    expect(planned.decision.tools).toEqual(['tool_index', 'memory_recall'])

    const allowedSet = new Set(planned.decision.tools)
    expect(authorizeLitePlannedTool('memory_recall', allowedSet, false).allowed).toBe(true)
    expect(authorizeLitePlannedTool('shell_exec', allowedSet, false).allowed).toBe(false)
    expect(authorizeLitePlannedTool('shell_exec', allowedSet, true).allowed).toBe(true)
  })
})
