import { describe, expect, it } from 'vitest'

import { composePlayPrompt, planSessionTurn, STARDEW_SESSION_COOLDOWN_MS, STARDEW_SESSION_MAX_MINUTES, STARDEW_SESSION_MAX_TURNS, STARDEW_SESSION_OWNER_PAUSE_MS } from './stardew-session'

const base = {
  active: true,
  now: 1_000_000,
  startedAt: 1_000_000 - 60_000,
  turnsPlayed: 1,
  lastTurnAt: 1_000_000 - 10_000,
  busy: false,
  gameConnected: true,
}

describe('planSessionTurn', () => {
  it('does nothing when no session is active', () => {
    const d = planSessionTurn({ ...base, active: false })
    expect(d.go).toBe(false)
    expect(d.stop).toBeUndefined()
  })

  it('ends the session when the game disconnects', () => {
    const d = planSessionTurn({ ...base, gameConnected: false })
    expect(d.go).toBe(false)
    expect(d.stop).toBeTruthy()
  })

  it('ends the session at the turn ceiling', () => {
    const d = planSessionTurn({ ...base, turnsPlayed: STARDEW_SESSION_MAX_TURNS })
    expect(d.go).toBe(false)
    expect(d.stop).toBeTruthy()
  })

  it('ends the session at the time ceiling', () => {
    const d = planSessionTurn({ ...base, startedAt: base.now - STARDEW_SESSION_MAX_MINUTES * 60_000 })
    expect(d.go).toBe(false)
    expect(d.stop).toBeTruthy()
  })

  it('waits while a turn is running', () => {
    const d = planSessionTurn({ ...base, busy: true })
    expect(d.go).toBe(false)
    expect(d.stop).toBeUndefined()
    expect(d.reason).toBe('turn running')
  })

  it('yields to a recent owner message', () => {
    const d = planSessionTurn({ ...base, ownerLastAt: base.now - 1_000 })
    expect(d.go).toBe(false)
    expect(d.reason).toBe('owner talking')
  })

  it('resumes once the owner has been quiet past the pause window', () => {
    const d = planSessionTurn({ ...base, ownerLastAt: base.now - STARDEW_SESSION_OWNER_PAUSE_MS - 1 })
    expect(d.go).toBe(true)
  })

  it('honours the cooldown between turns', () => {
    const d = planSessionTurn({ ...base, lastTurnAt: base.now - 1_000 })
    expect(d.go).toBe(false)
    expect(d.reason).toBe('cooldown')
  })

  it('fires a continuation when idle, connected and past the cooldown', () => {
    const d = planSessionTurn({ ...base, lastTurnAt: base.now - STARDEW_SESSION_COOLDOWN_MS - 1 })
    expect(d.go).toBe(true)
    expect(d.reason).toBe('play')
  })

  it('fires the first turn even with no previous turn', () => {
    const d = planSessionTurn({ ...base, turnsPlayed: 0, lastTurnAt: 0 })
    expect(d.go).toBe(true)
  })
})

describe('composePlayPrompt', () => {
  it('tells her to keep playing and names the stop tool', () => {
    const text = composePlayPrompt(2)
    expect(text).toContain('第 3 轮')
    expect(text).toContain('stardew::get_state')
    expect(text).toContain('stardew_stop')
    expect(text).toContain('一直玩')
  })
})