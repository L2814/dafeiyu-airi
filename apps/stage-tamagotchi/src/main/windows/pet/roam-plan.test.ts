import { describe, expect, it } from 'vitest'
import { DEFAULT_DWELL, initialRoamState, planStep } from './roam-plan'

const config = { speed: 10, dwell: DEFAULT_DWELL, turnChance: 0, bounds: { minX: 0, maxX: 100 } }
const never = () => 0.99
const always = () => 0

describe('planStep', () => {
  it('walks one speed step in the facing direction', () => {
    const result = planStep(initialRoamState(40, 1), config, never)
    expect(result.moved).toBe(true)
    expect(result.state.x).toBe(50)
    expect(result.state.facing).toBe(1)
    expect(result.state.walking).toBe(true)
  })

  it('walks left when facing left', () => {
    const result = planStep(initialRoamState(40, -1), config, never)
    expect(result.state.x).toBe(30)
  })

  it('stops and turns when it reaches the right edge', () => {
    const result = planStep(initialRoamState(95, 1), config, never)
    expect(result.state.x).toBe(100)
    expect(result.state.walking).toBe(false)
    expect(result.state.facing).toBe(-1)
    expect(result.turned).toBe(true)
    expect(result.state.wait).toBeGreaterThan(0)
  })

  it('stops and turns when it reaches the left edge', () => {
    const result = planStep(initialRoamState(5, -1), config, never)
    expect(result.state.x).toBe(0)
    expect(result.state.facing).toBe(1)
    expect(result.state.wait).toBeGreaterThan(0)
  })

  it('stands still while the dwell timer drains', () => {
    const waiting = { x: 100, facing: 1 as const, walking: false, wait: 3 }
    const first = planStep(waiting, config, never)
    expect(first.moved).toBe(false)
    expect(first.state.wait).toBe(2)
    expect(first.state.walking).toBe(false)
  })

  it('sets off again once the dwell timer runs out, keeping its facing', () => {
    const waiting = { x: 100, facing: -1 as const, walking: false, wait: 0 }
    const result = planStep(waiting, config, never)
    expect(result.state.walking).toBe(true)
    expect(result.state.facing).toBe(-1)
    expect(result.turned).toBe(false)
  })

  it('may turn around when it sets off', () => {
    const waiting = { x: 50, facing: 1 as const, walking: false, wait: 0 }
    const result = planStep(waiting, { ...config, turnChance: 1 }, always)
    expect(result.turned).toBe(true)
    expect(result.state.facing).toBe(-1)
  })

  it('pauses mid-stride without turning', () => {
    const result = planStep(initialRoamState(40, 1), { ...config, turnChance: 0 }, () => 0)
    expect(result.state.walking).toBe(false)
    expect(result.turned).toBe(false)
    expect(result.state.facing).toBe(1)
    expect(result.state.x).toBe(50)
  })

  it('never leaves the allowed range', () => {
    let state = initialRoamState(0, -1)
    for (let i = 0; i < 500; i++) {
      const result = planStep(state, { ...config, turnChance: 0.5 }, Math.random)
      expect(result.state.x).toBeGreaterThanOrEqual(0)
      expect(result.state.x).toBeLessThanOrEqual(100)
      state = result.state
    }
  })
})
