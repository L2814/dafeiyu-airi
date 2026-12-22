#!/usr/bin/env node
/**
 * Background watchdog for hsr-currency-wars-agent (multi-round progress + anomaly guard).
 * Writes structured telemetry to C:\tmp\airi-daily-grind\cwagent-watch.json and posts
 * concise milestone/alert notifications to local agent-comm bus (18795) if available.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { getCwagentStatus, stopCwagent, WATCH_STATE_FILE } from './cwagent-ctl.mjs'

function parseArgs(argv) {
  const out = { rounds: 1, poll: 15, autoStop: true, initialRun: '' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--rounds' && argv[i + 1]) out.rounds = Math.max(1, Number(argv[++i]) || 1)
    else if (argv[i] === '--poll' && argv[i + 1]) out.poll = Math.max(5, Number(argv[++i]) || 15)
    else if (argv[i] === '--auto-stop' && argv[i + 1]) out.autoStop = argv[++i] !== '0'
    else if (argv[i] === '--initial-run' && argv[i + 1]) out.initialRun = argv[++i]
  }
  return out
}

async function notifyBus(message, category = 'progress') {
  try {
    await fetch('http://127.0.0.1:18795/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: 'comm_send',
          arguments: { from: 'cwagent-watch', to: 'all', message, category, context: 'cwagent-monitor' },
        },
      }),
      signal: AbortSignal.timeout(4000),
    })
  }
  catch { /* bus optional */ }
}

function saveState(state) {
  mkdirSync(dirname(WATCH_STATE_FILE), { recursive: true })
  state.updatedAt = new Date().toISOString()
  writeFileSync(WATCH_STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const state = {
    watcherPid: process.pid,
    status: 'watching',
    targetRounds: opts.rounds,
    pollSeconds: opts.poll,
    autoStopOnCritical: opts.autoStop,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    seenRunIds: [],
    completedRuns: [],
    current: null,
    alerts: [],
    autoStopped: false,
    events: [],
  }

  const pushEvent = (msg) => {
    state.events.push(`${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${msg}`)
    if (state.events.length > 40) state.events = state.events.slice(-40)
  }

  pushEvent(`巡检已启动：目标 ${opts.rounds} 轮，每 ${opts.poll}s 检查一次，高危自动急停=${opts.autoStop}`)
  saveState(state)

  let sawRunningEver = Boolean(opts.initialRun)
  let startupIdlePolls = 0
  const alertedKeys = new Set()
  const recordedDone = new Set()

  while (true) {
    const st = await getCwagentStatus()
    const run = st.latestRun
    if (st.running) {
      sawRunningEver = true
      startupIdlePolls = 0
    }
    else if (!sawRunningEver) {
      startupIdlePolls += 1
    }

    if (run) {
      if (!state.seenRunIds.includes(run.runId)) {
        state.seenRunIds.push(run.runId)
        pushEvent(`发现对局 ${run.runId} (${run.model || '?'} / ${run.difficulty || '?'})`)
      }
      state.current = {
        runId: run.runId,
        running: st.running,
        node: run.node,
        screen: run.screen,
        stepCount: run.stepCount,
        lastStepAgeSec: run.lastStepAgeSec,
        totalInputTokens: run.totalInputTokens,
        result: run.result,
        alerts: run.alerts,
      }

      for (const a of run.alerts || []) {
        const key = `${run.runId}:${a.code}`
        if (!alertedKeys.has(key)) {
          alertedKeys.add(key)
          state.alerts.push({ at: new Date().toISOString(), runId: run.runId, ...a })
          pushEvent(`[告警:${a.severity}] ${run.runId} - ${a.message}`)
          await notifyBus(`[货币战争巡检告警] ${run.runId} (${run.node || run.screen || '?'}): ${a.message}`, 'problem')
        }
        if (opts.autoStop && a.severity === 'critical' && !state.autoStopped && st.running) {
          state.autoStopped = true
          pushEvent(`触发高危自动急停 (${a.code})，正在下发 stop.flag...`)
          saveState(state)
          await stopCwagent({
            by: 'cwagent-watch',
            reason: `自动熔断(${a.code}): ${a.message}`,
            stopWatcher: false,
          })
          await notifyBus(`[货币战争自动急停] ${run.runId} 命中高危规则 ${a.code}，已自动叫停。`, 'problem')
          state.status = 'auto_stopped'
          saveState(state)
          return
        }
      }

      if ((run.result || run.endedAt) && !recordedDone.has(run.runId)) {
        recordedDone.add(run.runId)
        const summary = {
          runId: run.runId,
          result: run.result || 'ended',
          steps: run.stepCount,
          inputTokens: run.totalInputTokens,
          endedAt: run.endedAt,
          reportHead: run.reportSummary.slice(0, 4),
        }
        state.completedRuns.push(summary)
        pushEvent(`对局结束 ${run.runId}: result=${summary.result}, steps=${summary.steps}, inTokens=${summary.inputTokens}`)
        await notifyBus(`[货币战争战报 ${state.completedRuns.length}/${opts.rounds}] ${run.runId} -> ${summary.result} (${summary.steps}步, ${summary.inputTokens} tokens)`, 'progress')
      }
    }

    saveState(state)

    if (!st.running && sawRunningEver) {
      // Wait one brief confirm cycle if targetRounds > completedRuns and HTTP server says stopped vs between-rounds.
      if (state.completedRuns.length >= opts.rounds || (st.httpPlay && !st.httpPlay.running)) {
        state.status = 'completed'
        pushEvent(`监测结束：已完成 ${state.completedRuns.length} 轮。`)
        saveState(state)
        return
      }
    }
    if (!sawRunningEver && startupIdlePolls >= 8) {
      state.status = 'idle_timeout'
      pushEvent('等待开局超时（超过 2 分钟未检测到对局启动），巡检自动退出。')
      saveState(state)
      return
    }

    await new Promise(r => setTimeout(r, opts.poll * 1000))
  }
}

await main()
