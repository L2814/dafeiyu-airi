import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/home/user' },
  nativeImage: {},
  net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) },
  Notification: class {},
}))
vi.mock('../ipc/brain', () => ({ getActiveBrainUrl: () => 'https://example.com/brain' }))
vi.mock('../ipc/storage', () => ({
  airiProfileDir: () => '/home/user',
  resolveQqExchangesPath: () => '/home/user/exchanges',
  resolveQqGroupNamesPath: () => '/home/user/groups',
  resolveQqHistoryPath: () => '/home/user/history',
  resolveQqOnebotConfigPath: () => '/home/user/config',
}))
vi.mock('node:fs', () => ({
  appendFileSync: vi.fn(),
  existsSync: () => false,
  mkdirSync: vi.fn(),
  readFileSync: () => '{}',
  renameSync: vi.fn(),
  statSync: () => ({ mtimeMs: 1 }),
  unlinkSync: vi.fn(),
  writeFileSync: vi.fn(),
}))

type Convo = Parameters<typeof import('./qq-onebot').toolsForConvo>[0]
type QqConfig = Parameters<typeof import('./qq-onebot').toolsForConvo>[1]

const OWNER_ID = 10002
const SELF_ID = 10001
const GROUP_ID = 10003

const cfg = {
  selfId: SELF_ID,
  ownerId: OWNER_ID,
  whitelistGroups: [GROUP_ID],
  allowWrite: true,
} as unknown as QqConfig

// Every owner-private tool. A group turn made only of owner messages must not unlock any.
const OWNER_PRIVATE_TOOLS = [
  'qq_list_groups',
  'qq_remember',
  'qq_recall_memory',
  'qq_recall_image',
  'qq_allow_group',
  'qq_manage_blacklist',
  'qq_read_engineer',
  'qq_report_to_engineer',
  'qq_save_result',
  'engineer_pending',
  'tasks_list',
  'reminder_add',
  'reminder_list',
  'reminder_cancel',
  'desktop_notify',
  'ask_owner',
]

function convo(type: 'private' | 'group', id: number): Convo {
  return { key: `${type}:${id}`, type, id } as unknown as Convo
}

async function toolNames(conv: Convo, turnRole: 'owner' | 'member'): Promise<string[]> {
  const { toolsForConvo } = await import('./qq-onebot')
  return toolsForConvo(conv, cfg, turnRole).map((t: any) => String(t?.function?.name ?? ''))
}

describe('P0-1 owner-private tools are never exposed outside the owner private chat', () => {
  it('exposes owner-private tools in the owner private chat', async () => {
    const names = await toolNames(convo('private', OWNER_ID), 'owner')
    for (const name of OWNER_PRIVATE_TOOLS)
      expect(names).toContain(name)
    expect(names).toContain('farm_status')
    expect(names).toContain('smarthome_list_devices')
  })

  it('hides owner-private tools in a group even when the turn role is owner', async () => {
    const names = await toolNames(convo('group', GROUP_ID), 'owner')
    for (const name of OWNER_PRIVATE_TOOLS)
      expect(names).not.toContain(name)
    // farm_ tools stay available for an owner turn in a group.
    expect(names).toContain('farm_status')
    // Smart-home / OKM / cwagent stay owner-private.
    for (const name of names)
      expect(name.startsWith('smarthome_') || name.startsWith('okm_') || name.startsWith('cwagent_')).toBe(false)
  })

  it('hides owner-private tools in another user private chat even when the turn role is owner', async () => {
    const names = await toolNames(convo('private', 20001), 'owner')
    for (const name of OWNER_PRIVATE_TOOLS)
      expect(names).not.toContain(name)
    expect(names).toContain('farm_status')
  })

  it('hides owner-private and farm_ tools for a member turn in a group', async () => {
    const names = await toolNames(convo('group', GROUP_ID), 'member')
    for (const name of OWNER_PRIVATE_TOOLS)
      expect(names).not.toContain(name)
    expect(names.some(name => name.startsWith('farm_'))).toBe(false)
  })
})

describe('P0-1 permission gate for owner-private tools', () => {
  const ownerPrivateDenied = { ok: false, error: '这类信息只在主人的私聊里可见，这里不能用。' }

  it('allows owner-private tools in the owner private chat', async () => {
    const { checkToolPermission } = await import('./qq-onebot')
    for (const name of OWNER_PRIVATE_TOOLS)
      expect(checkToolPermission(name, convo('private', OWNER_ID), cfg, 'owner')).toBeNull()
  })

  it('denies owner-private tools in a group for both owner and member turns', async () => {
    const { checkToolPermission } = await import('./qq-onebot')
    for (const turnRole of ['owner', 'member'] as const) {
      for (const name of OWNER_PRIVATE_TOOLS)
        expect(checkToolPermission(name, convo('group', GROUP_ID), cfg, turnRole)).toEqual(ownerPrivateDenied)
    }
  })

  it('denies owner-private tools in another user private chat even for an owner turn', async () => {
    const { checkToolPermission } = await import('./qq-onebot')
    for (const name of OWNER_PRIVATE_TOOLS)
      expect(checkToolPermission(name, convo('private', 20001), cfg, 'owner')).toEqual(ownerPrivateDenied)
  })

  it('keeps the existing smart-home, OKM, and member-only farm restrictions', async () => {
    const { checkToolPermission } = await import('./qq-onebot')
    const group = convo('group', GROUP_ID)
    const smarthome = checkToolPermission('smarthome_list_devices', group, cfg, 'owner')
    expect(smarthome?.ok).toBe(false)
    const okm = checkToolPermission('okm_status', group, cfg, 'owner')
    expect(okm?.ok).toBe(false)
    const cwagent = checkToolPermission('cwagent_status', group, cfg, 'owner')
    expect(cwagent?.ok).toBe(false)
    // farm_ read tools remain usable for an owner turn in a group, but not for a member turn.
    expect(checkToolPermission('farm_status', group, cfg, 'owner')).toBeNull()
    expect(checkToolPermission('farm_status', group, cfg, 'member')?.ok).toBe(false)
  })
})
