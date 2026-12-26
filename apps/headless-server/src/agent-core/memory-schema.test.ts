import { describe, expect, it } from 'vitest'
import {
  canPromoteProceduralMemory,
  createMemoryRecord,
  detectMemoryConflicts,
  filterMemoriesByAccess,
  isMemoryExpired,
  migrateLegacyMemoryRecord,
  promoteProceduralMemory,
  recordSkillOutcome,
  validateMemoryRecord,
} from './memory-schema.mjs'

const OWNER_ID = 10001
const OWNER_PRIV = { key: 'private:10001', type: 'private' as const, id: OWNER_ID }
const FRIEND_PRIV = { key: 'private:20002', type: 'private' as const, id: 20002 }
const GROUP_A = { key: 'group:30003', type: 'group' as const, id: 30003 }
const GROUP_B = { key: 'group:40004', type: 'group' as const, id: 40004 }

describe('agent-core/memory-schema (Stage D-1 / §5.1)', () => {
  it('creates valid 4-layer memories and migrates legacy records fail-closed to owner/unverified', () => {
    const rec = createMemoryRecord({
      layer: 'episodic',
      scope: 'group',
      sourceConvo: 'group:30003',
      description: 'Group quiz',
      body: 'Played trivia together',
      expiresAt: '2027-01-01T00:00:00.000Z',
    })
    expect(validateMemoryRecord(rec)).toEqual({ ok: true, errors: [] })
    expect(isMemoryExpired(rec, Date.parse('2026-12-25T00:00:00.000Z'))).toBe(false)
    expect(isMemoryExpired(rec, Date.parse('2027-02-01T00:00:00.000Z'))).toBe(true)

    const migrated = migrateLegacyMemoryRecord({
      id: 'mem-old-1',
      description: 'Owner snack',
      body: 'Prefers dark chocolate',
      importance: 8,
      source: 'headless',
      createdAt: '2026-12-01T00:00:00.000Z',
    })
    expect(migrated.layer).toBe('semantic')
    expect(migrated.scope).toBe('owner')
    expect(migrated.validationStatus).toBe('unverified')
    expect(validateMemoryRecord(migrated).ok).toBe(true)
  })

  it('isolates owner, friend, group, and public memories strictly and excludes expired/deprecated entries', () => {
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z')
    const list = [
      createMemoryRecord({ id: 'm-owner', scope: 'owner', description: 'SECRET', body: 'owner only' }),
      createMemoryRecord({ id: 'm-legacy', description: 'LEGACY', body: 'missing scope treated as owner' }),
      createMemoryRecord({ id: 'm-friend', scope: 'friend', sourceConvo: 'private:20002', description: 'F', body: 'friend' }),
      createMemoryRecord({ id: 'm-groupA', scope: 'group', sourceConvo: 'group:30003', description: 'GA', body: 'group A' }),
      createMemoryRecord({ id: 'm-pub', scope: 'public', description: 'P', body: 'everyone' }),
      createMemoryRecord({ id: 'm-exp', scope: 'public', description: 'E', body: 'old', expiresAt: '2026-12-20T00:00:00.000Z' }),
      createMemoryRecord({ id: 'm-dep', scope: 'public', description: 'D', body: 'bad', validationStatus: 'deprecated' }),
    ]

    expect(filterMemoriesByAccess(list, { convo: OWNER_PRIV, ownerId: OWNER_ID, nowMs }).map(x => x.id))
      .toEqual(['m-owner', 'm-legacy', 'm-friend', 'm-groupA', 'm-pub'])
    expect(filterMemoriesByAccess(list, { convo: FRIEND_PRIV, ownerId: OWNER_ID, nowMs }).map(x => x.id))
      .toEqual(['m-friend', 'm-pub'])
    expect(filterMemoriesByAccess(list, { convo: GROUP_A, ownerId: OWNER_ID, nowMs }).map(x => x.id))
      .toEqual(['m-groupA', 'm-pub'])
    expect(filterMemoriesByAccess(list, { convo: GROUP_B, ownerId: OWNER_ID, nowMs }).map(x => x.id))
      .toEqual(['m-pub'])
  })

  it('detects semantic conflicts within the same layer/scope without silently overwriting', () => {
    const existing = [
      createMemoryRecord({ id: 'c1', layer: 'semantic', scope: 'owner', description: 'Bedtime', body: '23:00' }),
      createMemoryRecord({ id: 'c2', layer: 'semantic', scope: 'group', description: 'Bedtime', body: '02:00' }),
    ]
    const candidate = createMemoryRecord({ id: 'c3', layer: 'semantic', scope: 'owner', description: 'bedtime', body: '00:30' })
    expect(detectMemoryConflicts(existing, candidate)).toEqual(['c1'])
  })

  it('NEVER promotes failed or under-tested procedural skills into verified skills', () => {
    let skill = createMemoryRecord({
      id: 'sk-1',
      layer: 'procedural',
      scope: 'owner',
      description: 'Export weekly report',
      body: 'Collect logs then write markdown',
    })

    // Failure alone must NOT promote
    skill = recordSkillOutcome(skill, { success: false, condition: 'windows', failureCase: 'locked file' })
    expect(skill.validationStatus).toBe('unverified')
    expect(canPromoteProceduralMemory(skill)).toMatchObject({ allowed: false })

    // Even 3 subsequent successes stay blocked while unresolved failure case remains
    skill = recordSkillOutcome(skill, { success: true, condition: 'windows' })
    skill = recordSkillOutcome(skill, { success: true, condition: 'windows' })
    skill = recordSkillOutcome(skill, { success: true, condition: 'windows' })
    const blocked = promoteProceduralMemory(skill)
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.reasons).toContain('success_rate_below_threshold')
      expect(blocked.reasons).toContain('unresolved_failure_cases')
    }

    // Fresh clean skill with 3/3 successes promotes cleanly, then a failure demotes to disputed
    let clean = createMemoryRecord({ id: 'sk-2', layer: 'procedural', scope: 'owner', description: 'Ping check', body: 'check health' })
    clean = recordSkillOutcome(clean, { success: true })
    clean = recordSkillOutcome(clean, { success: true })
    clean = recordSkillOutcome(clean, { success: true })
    const promoted = promoteProceduralMemory(clean)
    expect(promoted.ok).toBe(true)
    expect(promoted.record.validationStatus).toBe('verified')

    const regressed = recordSkillOutcome(promoted.record, { success: false, failureCase: 'timeout' })
    expect(regressed.validationStatus).toBe('disputed')
  })
})
