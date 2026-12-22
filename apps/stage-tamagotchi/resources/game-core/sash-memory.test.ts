import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  compactInTurnMessages,
  createSashMemory,
  sanitizeToolSequence,
  validateToolPairing,
} from './sash-memory.mjs'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeToolTurn(turn: number, toolName: string, argsObj: Record<string, unknown>, resultText: string) {
  const id = `call_${turn}`
  return [
    { role: 'user', content: `【第 ${turn} 轮】当前游戏状态：体力=200\n下一步？` },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id, type: 'function', function: { name: toolName, arguments: JSON.stringify(argsObj) } }],
    },
    { role: 'tool', tool_call_id: id, content: resultText },
  ]
}

describe('SASH++ two-timescale sawtooth memory & sticky pitfall ledger', () => {
  it('accumulates Lower Sash turns, triggers sawtooth reset at cap or milestone, and slides Upper Sash', () => {
    const dir = makeTempDir('airi-sash-')
    const persistFile = join(dir, 'sash.json')
    const sash = createSashMemory({
      persistFile,
      maxEpisodes: 3,
      maxLowerTurns: 4,
      maxFailures: 4,
    })
    const sys = { role: 'system', content: 'System guide' }

    // Turns 1..3 stay in Lower Sash without sawtooth reset
    for (let t = 1; t <= 3; t++) {
      const res = sash.commitTurn({
        turn: t,
        stateAnchor: `S1-T${t}`,
        messages: makeToolTurn(t, 'move_tile', { x: t, y: 5 }, `moved to (${t},5)`),
      })
      expect(res.reset).toBe(false)
      expect(res.lowerCount).toBe(t)
    }

    // Turn 4 hits maxLowerTurns=4 -> Meeting Rail promotes T1~T4 and clears Lower Sash (sawtooth drop)
    const capReset = sash.commitTurn({
      turn: 4,
      stateAnchor: 'S1-T4',
      messages: makeToolTurn(4, 'smelt', { ore: 'iron' }, '已装炉 5 个铁矿'),
    })
    expect(capReset.reset).toBe(true)
    expect(capReset.lowerCount).toBe(0)
    expect(capReset.upperCount).toBe(1)
    expect(capReset.episode?.span).toBe('T1~T4')

    const afterResetMsgs = sash.buildMessages(sys, '【第 5 轮】新状态')
    expect(afterResetMsgs.length).toBe(3) // system + SASH memory block + pending turn 5
    expect(String(afterResetMsgs[1].content)).toContain('Upper Sash 情节记忆')
    expect(String(afterResetMsgs[1].content)).toContain('T1~T4')

    // Explicit semantic resets (milestone / strategic / day-shift) slide Upper Sash past maxEpisodes=3
    sash.commitTurn({ turn: 5, stateAnchor: 'Spring5', messages: makeToolTurn(5, 'upgrade_tool', { tool: 'pickaxe' }, '升级成功') }, { promoteReason: 'milestone', outcome: '拿到铁镐' })
    sash.commitTurn({ turn: 6, stateAnchor: 'Spring6', messages: makeToolTurn(6, 'clear_zone', { zone: 'A' }, '清理完成') }, { promoteReason: 'day-shift' })
    sash.commitTurn({ turn: 7, stateAnchor: 'Spring7', messages: makeToolTurn(7, 'build', { kind: 'Silo' }, '建造筒仓成功') }, { promoteReason: 'task-done' })

    const snap = sash.snapshot()
    expect(snap.upperEpisodes).toBe(3)
    expect(snap.sawtoothCount).toBe(4)
    expect(snap.episodes.map(e => e.span)).toEqual(['T5', 'T6', 'T7'])
    expect(snap.episodes[0].outcome).toBe('拿到铁镐')
  })

  it('persists Sticky Pitfall Ledger across restarts & sawtooth resets and clears recovered tools', () => {
    const dir = makeTempDir('airi-sash-pitfall-')
    const persistFile = join(dir, 'sash.json')
    const s1 = createSashMemory({ persistFile, maxEpisodes: 4, maxLowerTurns: 3, maxFailures: 4 })

    s1.recordFailure({ tool: 'ship_items', reason: '唱歌的石头不能出货', turn: 2 })
    s1.recordFailure({ tool: 'ship_items', reason: '唱歌的石头不能出货', turn: 3 })
    s1.recordFailure({ tool: 'upgrade_tool', reason: '铁锭不足5个', turn: 4 })

    // Sawtooth reset clears Lower Sash, but Sticky Pitfall Ledger survives + persists to disk
    s1.commitTurn({ turn: 4, stateAnchor: 'D1', messages: makeToolTurn(4, 'upgrade_tool', {}, '失败') }, { promoteReason: 'strategic' })

    const reloaded = createSashMemory({ persistFile, maxEpisodes: 4, maxLowerTurns: 3, maxFailures: 4 })
    const memBlock = reloaded.formatMemoryBlock()
    expect(memBlock).toContain('Sticky 避坑账本')
    expect(memBlock).toContain('ship_items×2@T3')
    expect(memBlock).toContain('upgrade_tool×1@T4')

    reloaded.clearFailure({ tool: 'upgrade_tool' })
    expect(reloaded.formatMemoryBlock()).not.toContain('铁锭不足5个')
    expect(reloaded.formatMemoryBlock()).toContain('唱歌的石头不能出货')
  })

  it('maintains valid tool_calls <-> tool pairing under in-turn compaction and orphan pruning', () => {
    const turnMsgs = [
      { role: 'user', content: 'A'.repeat(500) },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_state', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'S'.repeat(1200) },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'smelt', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c2', content: 'LATEST_FULL_RESULT' },
    ]
    const compacted = compactInTurnMessages(turnMsgs, { olderToolLimit: 100, olderStateLimit: 50 })
    expect(validateToolPairing(compacted).ok).toBe(true)
    expect(String(compacted[2].content)).toContain('(已折)')
    expect(compacted[4].content).toBe('LATEST_FULL_RESULT')

    // Orphan tool or unanswered tool_calls must be stripped cleanly so API never returns 400
    const broken = [
      { role: 'tool', tool_call_id: 'orphan_0', content: 'stray' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'unanswered', type: 'function', function: { name: 'foo', arguments: '{}' } }] },
      ...turnMsgs.slice(1, 3),
    ]
    const repaired = sanitizeToolSequence(broken)
    expect(validateToolPairing(repaired).ok).toBe(true)
    expect(repaired.length).toBe(2)
  })
})
