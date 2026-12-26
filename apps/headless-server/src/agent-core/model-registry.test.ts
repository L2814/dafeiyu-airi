import { describe, expect, it } from 'vitest'
import {
  createDefaultModelRegistry,
  createModelRegistry,
  evaluateRoutingTable,
  formatRoutingTableMarkdown,
  recordModelBenchmark,
  routeModelForTask,
} from './model-registry.mjs'

describe('agent-core/model-registry (Stage D-2 / §5.2)', () => {
  it('defaults to unmeasured placeholders and routes tasks deterministically by tier & capability', () => {
    const reg = createDefaultModelRegistry()
    expect(reg.get('local-small-router')?.measured).toBe(false)

    const intent = routeModelForTask({ taskKind: 'intent' }, reg)
    expect(intent.ok).toBe(true)
    expect(intent.selected?.tier).toBe('local')
    expect(intent.authorizationNote).toBe('enforced_by_policy_not_model')

    // Requiring tools excludes local placeholder automatically
    const intentWithTools = routeModelForTask({ taskKind: 'intent', requiresTools: true }, reg)
    expect(intentWithTools.ok).toBe(true)
    expect(intentWithTools.selected?.tier).toBe('flash')

    const code = routeModelForTask({ taskKind: 'code_analysis', requiresTools: true }, reg)
    expect(code.ok).toBe(true)
    expect(code.selected?.tier).toBe('reasoning')
    expect(code.fallbackChain).toEqual(['cloud-flash-default'])
  })

  it('prefers measured higher-success models and enforces latency / toolSuccessRate constraints', () => {
    const reg = createModelRegistry([
      { id: 'flash-a', tier: 'flash', supportsTools: true, contextWindow: 64_000 },
      { id: 'flash-b', tier: 'flash', supportsTools: true, contextWindow: 64_000 },
      { id: 'reason-a', tier: 'reasoning', supportsTools: true, contextWindow: 128_000 },
    ])

    expect(recordModelBenchmark(reg, 'flash-a', {
      costPer1kInput: 0.002,
      costPer1kOutput: 0.006,
      avgLatencyMs: 900,
      toolSuccessRate: 0.72,
      taskSuccessRate: 0.75,
    }).ok).toBe(true)

    expect(recordModelBenchmark(reg, 'flash-b', {
      costPer1kInput: 0.001,
      costPer1kOutput: 0.003,
      avgLatencyMs: 420,
      toolSuccessRate: 0.94,
      taskSuccessRate: 0.91,
    }).ok).toBe(true)

    const picked = routeModelForTask({ taskKind: 'tool_standard', requiresTools: true, minToolSuccessRate: 0.85 }, reg)
    expect(picked.ok).toBe(true)
    expect(picked.selected?.id).toBe('flash-b')
    expect(picked.fallbackChain).toEqual(['reason-a']) // flash-a filtered out by minToolSuccessRate

    // Impossible latency constraint fails cleanly without returning invalid model
    const impossible = routeModelForTask({ taskKind: 'tool_standard', maxLatencyMs: 100 }, reg)
    // reason-a is unmeasured so still allowed unless strict measured filter; verify fallback behavior
    expect(impossible.selected?.id).toBe('reason-a')
  })

  it('generates structured routing evaluation report and Markdown table', () => {
    const reg = createDefaultModelRegistry()
    const report = evaluateRoutingTable([
      { taskId: 'R1', taskKind: 'classify' },
      { taskId: 'R2', taskKind: 'chat' },
      { taskId: 'R3', taskKind: 'code_analysis', requiresTools: true },
    ], reg)
    expect(report).toMatchObject({ total: 3, matched: 3, unmatched: 0, measuredCount: 0 })
    const md = formatRoutingTableMarkdown(report)
    expect(md).toContain('| R1 | classify | local-small-router | local | no |')
    expect(md).toContain('| R3 | code_analysis | cloud-reasoning-default | reasoning | no |')
  })
})
