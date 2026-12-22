/**
 * Loop Breaker — code-enforced anti-repeat guard for the FSM Dispatcher.
 *
 * Real 2026-12-03 trace showed flash models repeating the same failing FSM call
 * dozens of times (fsm_morning_chores NEED_HAY x42, STATE_UNAVAILABLE x147 at ~19ms
 * intervals). Prompt rules ("别重复") did not stop it, so this module enforces it:
 *  - same FSM + same non-DONE code `threshold` times in a row -> FSM removed from the
 *    tool list for `cooldownTurns` turns (PARTIAL counts; only DONE resets).
 *  - one FSM may run at most `maxPerTurn` times per turn.
 *  - system codes (game/state unreachable) are not the FSM's fault: no cooldown, but
 *    exponential backoff, and after `systemWaitAfter` in a row ask caller to wait for game.
 */

export const SYSTEM_CODES = new Set(['STATE_UNAVAILABLE', 'FSM_EXCEPTION'])

export function createLoopBreaker({
  threshold = 2,
  cooldownTurns = 5,
  maxPerTurn = 2,
  backoffBaseMs = 5000,
  backoffMaxMs = 20000,
  systemWaitAfter = 3,
} = {}) {
  const perFsm = new Map() // fsm -> { lastCode, streak, cooldownUntil, cooldownCode }
  let currentTurn = 0
  let turnCounts = new Map()
  let systemStreak = 0

  const entry = (fsm) => {
    if (!perFsm.has(fsm)) perFsm.set(fsm, { lastCode: '', streak: 0, cooldownUntil: -1, cooldownCode: '' })
    return perFsm.get(fsm)
  }

  function beginTurn(turn) {
    currentTurn = turn
    turnCounts = new Map()
  }

  function isCooling(fsm, turn = currentTurn) {
    const e = perFsm.get(fsm)
    return Boolean(e && turn < e.cooldownUntil)
  }

  function allow(fsm, turn = currentTurn) {
    if (isCooling(fsm, turn)) {
      const e = perFsm.get(fsm)
      return { ok: false, reason: `[LoopBreaker] ${fsm} 冷却中（还剩 ${e.cooldownUntil - turn} 轮，原因 ${e.cooldownCode} 连续失败）。别再调它，换候选台里别的状态机。` }
    }
    const n = turnCounts.get(fsm) || 0
    if (n >= maxPerTurn) {
      return { ok: false, reason: `[LoopBreaker] ${fsm} 本轮已调用 ${n} 次（上限 ${maxPerTurn}），本轮换别的状态机。` }
    }
    turnCounts.set(fsm, n + 1)
    return { ok: true, reason: '' }
  }

  function record({ fsm, status, code, turn = currentTurn }) {
    const out = { cooldownStarted: false, streak: 0, cooldownTurns, backoffMs: 0, waitForGame: false }
    if (SYSTEM_CODES.has(code)) {
      systemStreak++
      if (systemStreak >= systemWaitAfter) {
        out.waitForGame = true
        systemStreak = 0
      }
      else {
        out.backoffMs = Math.min(backoffMaxMs, backoffBaseMs * 2 ** (systemStreak - 1))
      }
      return out
    }
    systemStreak = 0
    const e = entry(fsm)
    if (status === 'DONE') {
      e.lastCode = ''
      e.streak = 0
      return out
    }
    e.streak = e.lastCode === code ? e.streak + 1 : 1
    e.lastCode = code
    out.streak = e.streak
    if (e.streak >= threshold) {
      e.cooldownUntil = turn + 1 + cooldownTurns
      e.cooldownCode = code
      e.streak = 0
      e.lastCode = ''
      out.cooldownStarted = true
    }
    return out
  }

  function filterTools(tools, turn = currentTurn) {
    return tools.filter(t => !isCooling(t?.function?.name, turn))
  }

  function cockpitNote(turn = currentTurn) {
    const lines = []
    for (const [fsm, e] of perFsm) {
      if (turn < e.cooldownUntil) lines.push(`- ${fsm}: [COOLDOWN ${e.cooldownUntil - turn}] ${e.cooldownCode} 连续失败，已暂时下架`)
    }
    return lines.length ? `\n\n🧯【Loop Breaker 冷却中（代码强制，暂不可调）】\n${lines.join('\n')}` : ''
  }

  function snapshot() {
    return {
      systemStreak,
      cooling: [...perFsm].filter(([, e]) => currentTurn < e.cooldownUntil).map(([fsm, e]) => ({ fsm, code: e.cooldownCode, until: e.cooldownUntil })),
    }
  }

  return { beginTurn, allow, record, filterTools, cockpitNote, isCooling, snapshot }
}
