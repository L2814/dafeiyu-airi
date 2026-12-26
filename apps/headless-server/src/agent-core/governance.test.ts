import { describe, expect, it } from 'vitest'
import {
  buildAuditEvent,
  createGovernanceRegistry,
  evaluateToolGovernance,
  executeWithGovernance,
  getToolGovernance,
} from './governance.mjs'

const OWNER_ID = 10001
const OWNER_PRIV = { key: 'private:10001', type: 'private' as const, id: OWNER_ID }
const FRIEND_PRIV = { key: 'private:20002', type: 'private' as const, id: 20002 }
const GROUP_CHAT = { key: 'group:30003', type: 'group' as const, id: 30003 }

describe('agent-core/governance (Stage C-3 / P1-4)', () => {
  it('classifies L0–L4 tiers accurately and fails safe to L3 for unknown tools', () => {
    const l0 = getToolGovernance('weather_get')
    expect(l0.riskTier).toBe('L0')
    expect(l0.hasSideEffect).toBe(false)
    expect(l0.retryable).toBe(true)
    expect(l0.idempotent).toBe(true)

    const l1 = getToolGovernance('tasks_list')
    expect(l1.riskTier).toBe('L1')
    expect(l1.auditLevel).toBe('full')

    const l2 = getToolGovernance('memory_save')
    expect(l2.riskTier).toBe('L2')
    expect(l2.hasSideEffect).toBe(true)
    expect(l2.retryable).toBe(false)

    const l3 = getToolGovernance('smarthome_toggle')
    expect(l3.riskTier).toBe('L3')
    expect(l3.auditLevel).toBe('strict')

    const l4 = getToolGovernance('shell_exec')
    expect(l4.riskTier).toBe('L4')
    expect(l4.requiresOwnerConfirm).toBe(true)

    const unknown = getToolGovernance('mystery_unregistered_action')
    expect(unknown.riskTier).toBe('L3')
    expect(unknown.unknown).toBe(true)
    expect(unknown.requiresOwnerConfirm).toBe(true)
    expect(unknown.retryable).toBe(false)
  })

  it('enforces deterministic L4 owner-private + confirmation checks and write kill-switch', () => {
    // Non-owner / group always blocked on L4 even if ownerConfirmed=true
    const groupRes = evaluateToolGovernance('shell_exec', {
      convo: GROUP_CHAT,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      ownerConfirmed: true,
    })
    expect(groupRes.allowed).toBe(false)

    // Owner private without explicit confirmation blocked
    const unconfirmed = evaluateToolGovernance('shell_exec', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      ownerConfirmed: false,
    })
    expect(unconfirmed.allowed).toBe(false)
    expect(unconfirmed.reason).toBe('allowWrite_false')

    // Owner private with explicit confirmation allowed
    const confirmed = evaluateToolGovernance('shell_exec', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      ownerConfirmed: true,
    })
    expect(confirmed.allowed).toBe(true)

    // allowWrite: false blocks L2 side effect even in owner private
    const noWrite = evaluateToolGovernance('memory_save', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      allowWrite: false,
    })
    expect(noWrite.allowed).toBe(false)
    expect(noWrite.reason).toBe('allowWrite_false')

    // Friend private blocked on L1 restricted tools
    const friendRestricted = evaluateToolGovernance('tasks_list', {
      convo: FRIEND_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'member',
    })
    expect(friendRestricted.allowed).toBe(false)
  })

  it('enforces path, device, and command scope restrictions deterministically', () => {
    expect(evaluateToolGovernance('fs_delete', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      ownerConfirmed: true,
      allowedPathPrefixes: ['E:/airi/tmp'],
      targetPath: 'E:/airi/tmp/../secret.txt',
    }).allowed).toBe(false)

    expect(evaluateToolGovernance('fs_delete', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      ownerConfirmed: true,
      allowedPathPrefixes: ['E:/airi/tmp'],
      targetPath: 'E:/airi/tmp/cache.json',
    }).allowed).toBe(true)

    expect(evaluateToolGovernance('smarthome_toggle', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      allowedDevices: ['lamp_desk'],
      targetDevice: 'door_lock',
    }).allowed).toBe(false)

    expect(evaluateToolGovernance('shell_exec', {
      convo: OWNER_PRIV,
      ownerId: OWNER_ID,
      turnRole: 'owner',
      ownerConfirmed: true,
      allowedCommands: ['git status'],
      targetCommand: 'rm -rf /',
    }).allowed).toBe(false)
  })

  it('supports custom registry validation, timeout, cancellation, and redacted audit events', async () => {
    const registry = createGovernanceRegistry([
      { name: 'custom_safe_calc', riskTier: 'L0', timeoutMs: 200 },
    ])
    expect(getToolGovernance('custom_safe_calc', registry).timeoutMs).toBe(200)

    const audits: any[] = []
    const okRes = await executeWithGovernance(
      'custom_safe_calc',
      { convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'member', traceId: 't1', taskId: 'k1', toolCallId: 'c1' },
      async () => 42,
      { registry, onAudit: e => audits.push(e) },
    )
    expect(okRes.ok).toBe(true)
    if (okRes.ok) expect(okRes.value).toBe(42)
    expect(audits[0].conversationHash).not.toContain('30003')
    expect(audits[0].traceId).toBe('t1')

    // Timeout
    const timeoutRes = await executeWithGovernance(
      'custom_safe_calc',
      { convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'member' },
      async () => await new Promise(r => setTimeout(r, 200)),
      { registry, timeoutMs: 20 },
    )
    expect(timeoutRes.ok).toBe(false)
    if (!timeoutRes.ok) expect(timeoutRes.status).toBe('timeout')

    // Cancellation
    const ac = new AbortController()
    const cancelPromise = executeWithGovernance(
      'custom_safe_calc',
      { convo: GROUP_CHAT, ownerId: OWNER_ID, turnRole: 'member' },
      async () => await new Promise(r => setTimeout(r, 200)),
      { registry, signal: ac.signal },
    )
    setTimeout(() => ac.abort(), 10)
    const cancelRes = await cancelPromise
    expect(cancelRes.ok).toBe(false)
    if (!cancelRes.ok) expect(cancelRes.status).toBe('cancelled')

    // Audit redaction sanity
    const evt = buildAuditEvent('shell_exec', { convo: OWNER_PRIV, traceId: 'tr' }, { allowed: false, status: 'denied', reason: 'not_owner' })
    expect(evt.conversationHash).toMatch(/^[a-f0-9]{12}$/)
    expect(evt.riskTier).toBe('L4')
  })
})
