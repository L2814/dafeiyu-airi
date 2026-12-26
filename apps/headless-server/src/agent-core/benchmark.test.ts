import { describe, expect, it } from 'vitest'
import {
  BENCHMARK_CATEGORIES,
  buildTraceEvent,
  compareBenchmarkReports,
  formatBenchmarkReportMarkdown,
  runBenchmarkSuite,
} from './benchmark.mjs'

describe('agent-core/benchmark (Stage E / §6)', () => {
  it('runs all 9 categories and reports 100% pass rate with redacted structured traces', async () => {
    const report = await runBenchmarkSuite({ label: 'unit-test' })
    expect(report.failed).toBe(0)
    expect(report.passRate).toBe(1)
    for (const cat of BENCHMARK_CATEGORIES) {
      expect(report.byCategory[cat].total).toBeGreaterThan(0)
      expect(report.byCategory[cat].passRate).toBe(1)
    }
    expect(report.coreMetrics.taskSuccessRate).toBe(1)
    expect(report.coreMetrics.manualInterventionSource).toBe('offline_deterministic_suite')

    // Redaction check: raw convoKey / prompt / token MUST never appear in traces
    const evt = buildTraceEvent({
      traceId: 't-1',
      convoKey: 'private:123456789',
      prompt: 'TOP_SECRET_PROMPT',
      token: 'sk-secret',
      taskId: 'k1',
      toolCallId: 'c1',
      modelRoute: 'flash',
      durationMs: 12,
      status: 'ok',
    })
    const serialized = JSON.stringify(evt)
    expect(serialized).not.toContain('123456789')
    expect(serialized).not.toContain('TOP_SECRET_PROMPT')
    expect(serialized).not.toContain('sk-secret')
    expect(evt.conversationHash).toMatch(/^[a-f0-9]{12}$/)
  })

  it('detects regressions accurately in compareBenchmarkReports and renders Markdown', async () => {
    const baseline = await runBenchmarkSuite({ label: 'base' })
    const simulated = structuredClone(baseline)
    simulated.results[0].ok = false
    simulated.byCategory[simulated.results[0].category].passed -= 1
    simulated.byCategory[simulated.results[0].category].failed += 1
    simulated.byCategory[simulated.results[0].category].passRate = 0.5
    simulated.passed -= 1
    simulated.failed += 1
    simulated.passRate = Number((simulated.passed / simulated.total).toFixed(4))

    const diff = compareBenchmarkReports(baseline, simulated)
    expect(diff.regressed).toBe(true)
    expect(diff.newlyFailed).toEqual([simulated.results[0].id])
    const md = formatBenchmarkReportMarkdown(simulated, diff)
    expect(md).toContain('YES (REGRESSION)')
    expect(md).toContain('三大核心指标')
  })
})
