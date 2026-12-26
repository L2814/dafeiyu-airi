import { describe, expect, it } from 'vitest'
import { LocalDesktopPerceptionGate } from './qq-desktop-perception'
import {
  buildFull56ToolGovernancePlan,
  evaluateBatchRolloutGate,
  summarize56ToolGovernancePlan,
} from './qq-tool-governance-batches'

describe('56-Tool Batch Governance & Local Event-Filtered Desktop Perception', () => {
  it('classifies all 56 tools with 0 unclassified and keeps all 17 Batch C L4 tools locked', () => {
    const plan = buildFull56ToolGovernancePlan()
    const summary = summarize56ToolGovernancePlan(plan)
    expect(summary.total).toBe(56)
    expect(summary.unclassified).toEqual([])
    expect(summary.byBatch.batch_0_governed).toBe(14)
    expect(summary.byBatch.batch_a_read_query).toBe(10)
    expect(summary.byBatch.batch_b_stateful_conv).toBe(15)
    expect(summary.byBatch.batch_c_high_risk_l4).toBe(17)
    expect(summary.canaryLockedCount).toBe(17)

    // Unknown tool fails closed
    expect(evaluateBatchRolloutGate('mystery_shell', { isOwnerPrivate: true }).allowed).toBe(false)
    // Batch C tool blocked even in owner private unless batch unlocked AND explicitly confirmed
    expect(evaluateBatchRolloutGate('smarthome_control', { isOwnerPrivate: true }).reasonCode).toBe('BATCH_C_LOCKED')
    expect(evaluateBatchRolloutGate('smarthome_control', { isOwnerPrivate: true, enabledBatches: ['batch_c_high_risk_l4'] }).reasonCode).toBe('L4_CONFIRM_REQUIRED')
    expect(evaluateBatchRolloutGate('smarthome_control', { isOwnerPrivate: false, enabledBatches: ['batch_c_high_risk_l4'], ownerExplicitlyConfirmed: true }).reasonCode).toBe('OWNER_PRIVATE_REQUIRED')
    expect(evaluateBatchRolloutGate('smarthome_control', { isOwnerPrivate: true, enabledBatches: ['batch_c_high_risk_l4'], ownerExplicitlyConfirmed: true }).allowed).toBe(true)
    // Batch A owner-private read blocked in group
    expect(evaluateBatchRolloutGate('okm_status', { isOwnerPrivate: false }).reasonCode).toBe('OWNER_PRIVATE_REQUIRED')
    expect(evaluateBatchRolloutGate('okm_status', { isOwnerPrivate: true }).allowed).toBe(true)
  })

  it('hard-blocks privacy windows and filters >99% of an 8h 1fps desktop stream under daily cap', () => {
    const gate = new LocalDesktopPerceptionGate({
      minDiffScore: 0.22,
      minCloudIntervalMs: 120_000,
      dailyCloudBudget: 120,
    })

    // Privacy hard blocks even on ownerRequested=true
    for (const [app, title] of [
      ['Bitwarden', 'Vault - Personal'],
      ['Chrome', 'Alipay 支付收银台'],
      ['Code', '.env - secret'],
      ['Edge', 'InPrivate Browsing'],
      ['QQ', '私聊 - 好友'],
    ]) {
      const d = gate.evaluate({ tsMs: 1798200000000, appName: app, windowTitle: title, frameDiffScore: 1, ownerRequested: true })
      expect(d.kind).toBe('ignore_privacy_blocked')
      expect(d.shouldCallCloudVision).toBe(false)
    }

    // Simulate 8h @ 1fps = 28,800 frames with periodic window switches and small diffs
    const baseTs = Date.parse('2026-12-26T01:00:00Z')
    let cloudCalls = 0
    for (let s = 0; s < 28_800; s++) {
      const winGroup = Math.floor(s / 60) // window changes once per minute (480 switches)
      const diff = (s % 15 === 0) ? 0.35 : 0.03
      const d = gate.evaluate({
        tsMs: baseTs + s * 1000,
        appName: winGroup % 10 === 0 ? 'Explorer' : 'VSCode',
        windowTitle: `workspace-file-${winGroup}.ts`,
        frameDiffScore: diff,
      })
      if (d.shouldCallCloudVision) cloudCalls++
    }
    expect(cloudCalls).toBeLessThanOrEqual(120)
    expect(gate.getFilterRatio()).toBeGreaterThan(0.995)
    expect(gate.stats.droppedDailyBudget).toBeGreaterThan(0)
  })
})
