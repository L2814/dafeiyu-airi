import { describe, expect, it, vi } from 'vitest'

import { buildOwnerPrivateContext, filterMemoryEntriesForConvo } from './qq-privacy'
import { executeQqToolCall } from './qq-tool-dispatch'

const PENDING_MARKER = '__TEST_OWNER_PENDING_MARKER__'
const TASKS_MARKER = '__TEST_OWNER_TASKS_MARKER__'
const OWNER_MEM_MARKER = '__TEST_OWNER_PRIVATE_MEM__'
const LEGACY_MEM_MARKER = '__TEST_LEGACY_UNSCOPED_MEM__'
const FRIEND_A_MARKER = '__TEST_FRIEND_A_MEM__'
const GROUP_1_MARKER = '__TEST_GROUP_1_MEM__'
const PUBLIC_MARKER = '__TEST_PUBLIC_MEM__'

const FIXTURE_MEMORIES = [
  { id: '1', description: 'owner note', body: OWNER_MEM_MARKER, persona: 'private:10001' },
  { id: '2', description: 'legacy profile', body: LEGACY_MEM_MARKER },
  { id: '3', description: 'friend A note', body: FRIEND_A_MARKER, persona: 'private:20002' },
  { id: '4', description: 'group 1 note', body: GROUP_1_MARKER, persona: 'group:30003' },
  { id: '5', description: 'public rule', body: PUBLIC_MARKER, scope: 'public' },
  { id: '6', description: 'deleted note', body: 'should never appear', persona: 'group:30003', deleted: true },
]

describe('P0-1 privacy scope boundaries', () => {
  it('blocks pending & tasks reads completely outside owner private chat', () => {
    const readPending = vi.fn(() => PENDING_MARKER)
    const readTasks = vi.fn(() => TASKS_MARKER)

    expect(buildOwnerPrivateContext({ ownerPriv: false, readPending, readTasks })).toBe('')
    expect(readPending).not.toHaveBeenCalled()
    expect(readTasks).not.toHaveBeenCalled()

    const ownerCtx = buildOwnerPrivateContext({ ownerPriv: true, readPending, readTasks })
    expect(ownerCtx).toContain(PENDING_MARKER)
    expect(ownerCtx).toContain(TASKS_MARKER)
    expect(readPending).toHaveBeenCalledTimes(1)
    expect(readTasks).toHaveBeenCalledTimes(1)
  })

  it('scopes memory entries strictly for owner private, non-owner private, and group chats', () => {
    const ownerBodies = filterMemoryEntriesForConvo(FIXTURE_MEMORIES, {
      convoKey: 'private:10001',
      ownerPriv: true,
    }).map(e => e.body)
    expect(ownerBodies).toContain(OWNER_MEM_MARKER)
    expect(ownerBodies).toContain(LEGACY_MEM_MARKER)
    expect(ownerBodies).toContain(PUBLIC_MARKER)
    expect(ownerBodies).not.toContain('should never appear')

    const friendBodies = filterMemoryEntriesForConvo(FIXTURE_MEMORIES, {
      convoKey: 'private:20002',
      ownerPriv: false,
    }).map(e => e.body)
    expect(friendBodies).toEqual([FRIEND_A_MARKER, PUBLIC_MARKER])
    expect(friendBodies).not.toContain(OWNER_MEM_MARKER)
    expect(friendBodies).not.toContain(LEGACY_MEM_MARKER)
    expect(friendBodies).not.toContain(GROUP_1_MARKER)

    const groupBodies = filterMemoryEntriesForConvo(FIXTURE_MEMORIES, {
      convoKey: 'group:30003',
      ownerPriv: false,
    }).map(e => e.body)
    expect(groupBodies).toEqual([GROUP_1_MARKER, PUBLIC_MARKER])
    expect(groupBodies).not.toContain(OWNER_MEM_MARKER)
    expect(groupBodies).not.toContain(LEGACY_MEM_MARKER)
    expect(groupBodies).not.toContain(FRIEND_A_MARKER)
  })

  it('prevents qq_recall_memory tool from leaking owner/cross-convo memories', async () => {
    const deps: any = {
      checkToolPermission: () => null,
      loadMemory: () => FIXTURE_MEMORIES,
      retrieveMemory: (entries: any[]) => entries.map(e => `${e.description}：${e.body}`),
      isOwnerPrivate: (convo: any) => convo.key === 'private:10001',
      log: () => {},
    }
    const baseCtx: any = { cfg: {}, turnRole: 'member', state: { batchToolTrace: [] } }

    const friendRes: any = await executeQqToolCall(
      { function: { name: 'qq_recall_memory', arguments: JSON.stringify({ query: 'MARKER' }) } },
      { ...baseCtx, convo: { key: 'private:20002', type: 'private', id: 20002 } },
      deps,
    )
    const friendJoined = JSON.stringify(friendRes)
    expect(friendJoined).toContain(FRIEND_A_MARKER)
    expect(friendJoined).toContain(PUBLIC_MARKER)
    expect(friendJoined).not.toContain(OWNER_MEM_MARKER)
    expect(friendJoined).not.toContain(LEGACY_MEM_MARKER)

    const ownerRes: any = await executeQqToolCall(
      { function: { name: 'qq_recall_memory', arguments: JSON.stringify({ query: 'MARKER' }) } },
      { ...baseCtx, turnRole: 'owner', convo: { key: 'private:10001', type: 'private', id: 10001 } },
      deps,
    )
    const ownerJoined = JSON.stringify(ownerRes)
    expect(ownerJoined).toContain(OWNER_MEM_MARKER)
    expect(ownerJoined).toContain(LEGACY_MEM_MARKER)
  })
})
