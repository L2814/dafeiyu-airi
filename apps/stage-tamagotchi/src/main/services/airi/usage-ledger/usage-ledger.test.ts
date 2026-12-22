import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { openUsageLedger } from './index'

const dirs: string[] = []

function ledgerAtTempPath() {
  const dir = mkdtempSync(join(tmpdir(), 'airi-usage-'))
  dirs.push(dir)
  return openUsageLedger(join(dir, 'usage.sqlite'), { sqlite: { DatabaseSync: DatabaseSync as never } })
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

describe('usage ledger', () => {
  it('records a round and sums it back', () => {
    const ledger = ledgerAtTempPath()
    expect(ledger.record({
      id: 'round-1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      startedAt: '2026-11-09T05:00:00.000Z',
      inputTokens: 53_100,
      outputTokens: 224,
      totalTokens: 53_324,
      costUsd: 0.0145,
    })).toEqual({ ok: true })

    const summary = ledger.summary()
    expect(summary.ok).toBe(true)
    expect(summary.requests).toBe(1)
    expect(summary.inputTokens).toBe(53_100)
    expect(summary.outputTokens).toBe(224)
    expect(summary.costUsd).toBeCloseTo(0.0145, 6)
    ledger.close()
  })

  it('keeps rounds the localStorage ledger would have evicted', () => {
    const ledger = ledgerAtTempPath()
    for (let index = 0; index < 620; index++) {
      ledger.record({
        id: `round-${index}`,
        model: 'deepseek-flash',
        startedAt: `2026-10-01T00:${String(index % 60).padStart(2, '0')}:00.000Z`,
        totalTokens: 10,
      })
    }
    expect(ledger.summary().requests).toBe(620)
    ledger.close()
  })

  it('groups by model and survives a repeated id', () => {
    const ledger = ledgerAtTempPath()
    ledger.record({ id: 'a', model: 'deepseek-flash', startedAt: '2026-11-09T01:00:00.000Z', totalTokens: 10, costUsd: 0.001 })
    ledger.record({ id: 'b', model: 'deepseek-chat', startedAt: '2026-11-09T02:00:00.000Z', totalTokens: 90, costUsd: 0.01 })
    ledger.record({ id: 'a', model: 'deepseek-flash', startedAt: '2026-11-09T01:00:00.000Z', totalTokens: 20, costUsd: 0.002 })

    const summary = ledger.summary()
    expect(summary.requests).toBe(2)
    expect(summary.byModel.map(row => row.model)).toEqual(['deepseek-chat', 'deepseek-flash'])
    expect(summary.byModel.find(row => row.model === 'deepseek-flash')?.totalTokens).toBe(20)
    ledger.close()
  })

  it('filters by start date', () => {
    const ledger = ledgerAtTempPath()
    ledger.record({ id: 'old', model: 'm', startedAt: '2026-10-01T00:00:00.000Z', totalTokens: 1 })
    ledger.record({ id: 'new', model: 'm', startedAt: '2026-11-09T00:00:00.000Z', totalTokens: 2 })

    expect(ledger.summary('2026-11-01T00:00:00.000Z').requests).toBe(1)
    expect(ledger.summary().requests).toBe(2)
    ledger.close()
  })

  it('reports a missing sqlite module instead of throwing', () => {
    const ledger = openUsageLedger(join(tmpdir(), 'airi-usage-missing', 'usage.sqlite'), {
      sqlite: { DatabaseSync: class { constructor() { throw new Error('no sqlite here') } } as never },
    })
    expect(ledger.summary().ok).toBe(false)
    expect(ledger.summary().error).toContain('no sqlite here')
    expect(ledger.record({ id: 'x', model: 'm', startedAt: 'now' }).ok).toBe(false)
    ledger.close()
  })
})
