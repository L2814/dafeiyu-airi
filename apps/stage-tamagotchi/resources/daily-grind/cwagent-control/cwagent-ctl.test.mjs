import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzeRunDir, startCwagent } from './cwagent-ctl.mjs'

test('analyzeRunDir flags out-of-match cash-shop screen and high loop count', () => {
  const dir = join(tmpdir(), `cwagent-ctl-test-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  try {
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ model: 'glm-5.3-flash', difficulty: 'A5-1' }))
    const steps = []
    for (let i = 1; i <= 12; i++) {
      steps.push(JSON.stringify({
        step: i,
        ts: '01:54:39',
        node: '1-8',
        screen: i === 12 ? 'other' : 'prepare',
        texts: i === 12 ? ['(0.5,0.29) 扫码支付', '(0.5,0.40) 商品：无名客的荣勋'] : ['(0.24,0.04) 备战阶段'],
        decision: { usage: { input_tokens: 1000, output_tokens: 50 }, actions: [{ type: 'click' }] },
      }))
    }
    writeFileSync(join(dir, 'steps.jsonl'), `${steps.join('\n')}\n`)

    const report = analyzeRunDir(dir, Date.now() + 1000)
    assert.ok(report)
    assert.equal(report.stepCount, 12)
    assert.equal(report.totalInputTokens, 12000)
    const codes = report.alerts.map(a => a.code)
    assert.ok(codes.includes('OUT_OF_MATCH_OR_PAYMENT'))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('startCwagent refuses silent main_desktop UAC fallback when 8770 serve is offline', async () => {
  const prevUrl = process.env.CWAGENT_URL
  process.env.CWAGENT_URL = 'http://127.0.0.1:59999'
  try {
    const res = await startCwagent({ rounds: 3, mode: 'auto', dryRun: true })
    assert.equal(res.ok, false)
    assert.equal(res.needsChildSessionBoot, true)
  }
  finally {
    if (prevUrl === undefined) delete process.env.CWAGENT_URL
    else process.env.CWAGENT_URL = prevUrl
  }
})

test('analyzeRunDir does not emit live critical alerts on already settled runs', () => {
  const dir = join(tmpdir(), `cwagent-ctl-settled-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  try {
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({
      model: 'glm-5.3-flash',
      difficulty: 'A5-1',
      result: 'settlement',
      ended_at: '2026-12-14 02:20:00',
    }))
    writeFileSync(join(dir, 'steps.jsonl'), `${JSON.stringify({
      step: 1,
      ts: '02:10:00',
      node: '1-8',
      screen: 'other',
      texts: ['无名勋礼'],
      decision: { usage: { input_tokens: 500, output_tokens: 20 } },
    })}\n`)

    const report = analyzeRunDir(dir, Date.now() + 600_000)
    assert.equal(report.alerts.length, 0)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('startCwagent refuses silent main_desktop UAC fallback when 8770 serve is offline', async () => {
  const prevUrl = process.env.CWAGENT_URL
  process.env.CWAGENT_URL = 'http://127.0.0.1:59999'
  try {
    const res = await startCwagent({ rounds: 3, mode: 'auto', dryRun: true })
    assert.equal(res.ok, false)
    assert.equal(res.needsChildSessionBoot, true)
  }
  finally {
    if (prevUrl === undefined) delete process.env.CWAGENT_URL
    else process.env.CWAGENT_URL = prevUrl
  }
})
