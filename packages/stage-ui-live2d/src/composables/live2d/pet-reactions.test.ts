import { describe, expect, it } from 'vitest'
import { createReactionMachine, FLIP_LINE, SPIN_COOLDOWN_MS, SPIN_SEQUENCE, sweptAngle, TRIPLE_WINDOW_MS } from './pet-reactions'

describe('pet reactions', () => {
  it('answers a touch with a sound, never with a description of the place', () => {
    const machine = createReactionMachine({ random: () => 0 })
    const answer = machine.onTouch('waist', 1000)
    expect(answer.line).toBe('呜…')
    expect(answer.flipped).toBe(false)
    expect(answer.line).not.toMatch(/腰|摸|碰/)
  })

  it('flips on the third poke in the same place', () => {
    const machine = createReactionMachine({ random: () => 0 })
    expect(machine.onTouch('head', 1000).flipped).toBe(false)
    expect(machine.onTouch('head', 1500).flipped).toBe(false)
    const third = machine.onTouch('head', 2000)
    expect(third.flipped).toBe(true)
    expect(third.line).toBe(FLIP_LINE)
  })

  it('answers a sustained pat sparingly without advancing the tap combo', () => {
    const machine = createReactionMachine({ random: () => 0 })
    expect(machine.onPat('head', 1000)?.line).toBe('嘿…')
    expect(machine.onPat('head', 1500)).toBeUndefined()
    expect(machine.onTouch('head', 1600).flipped).toBe(false)
    expect(machine.onTouch('head', 1700).flipped).toBe(false)
    expect(machine.onTouch('head', 1800).flipped).toBe(true)
  })

  it('does not count pokes in different places as one run', () => {
    const machine = createReactionMachine({ random: () => 0 })
    machine.onTouch('head', 1000)
    machine.onTouch('hair', 1200)
    expect(machine.onTouch('head', 1400).flipped).toBe(false)
  })

  it('starts a new run when the pokes are too far apart', () => {
    const machine = createReactionMachine({ random: () => 0 })
    machine.onTouch('head', 1000)
    machine.onTouch('head', 1000 + TRIPLE_WINDOW_MS + 1)
    expect(machine.onTouch('head', 1000 + TRIPLE_WINDOW_MS * 2 + 2).flipped).toBe(false)
  })

  it('runs dizzy, fed up, then the black look when someone circles her head', () => {
    const machine = createReactionMachine()
    expect(machine.onSpin(10_000).map(step => step.expression)).toEqual(SPIN_SEQUENCE.map(step => step.expression))
    expect(machine.busy(10_000 + 100)).toBe(true)
  })

  it('will not play the spin twice in a row', () => {
    const machine = createReactionMachine()
    machine.onSpin(10_000)
    expect(machine.onSpin(10_000 + SPIN_COOLDOWN_MS - 1)).toEqual([])
    expect(machine.onSpin(10_000 + SPIN_COOLDOWN_MS).length).toBe(SPIN_SEQUENCE.length)
  })

  it('measures the angle actually swept, the short way round', () => {
    expect(sweptAngle({ x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(Math.PI / 2, 5)
    // Crossing the -pi/pi seam must not read as a full turn.
    expect(Math.abs(sweptAngle({ x: -1, y: -0.01 }, { x: -1, y: 0.01 }))).toBeLessThan(0.05)
  })
})
