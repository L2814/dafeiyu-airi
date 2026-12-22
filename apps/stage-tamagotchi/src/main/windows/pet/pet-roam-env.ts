/**
 * Whether the desktop pet walks around, resolved from the environment in one place.
 *
 * Two switches, because they answer different questions. `AIRI_PET_ROAM=1` says "yes, let her
 * walk"; `AIRI_PET_NO_ROAM=1` says "no, keep her parked" and wins over the other one so that a
 * launcher or a shell profile can pin her in place without having to hunt down the flag that
 * turned walking on. Neither switch is set means parked: a pet that wanders the desktop by
 * default is a surprise, and an opt-in switch is easier to reason about than a veto on top of a
 * default that moves.
 *
 * | `AIRI_PET_NO_ROAM` | `AIRI_PET_ROAM` | roaming |
 * | ------------------ | --------------- | ------- |
 * | `1` / `true`       | anything        | off     |
 * | unset / other      | `1` / `true`    | on      |
 * | unset / other      | unset / other   | off     |
 *
 * `1` and `true` are the only values that count, in either case. `0`, `false`, an empty string
 * and a typo all mean "not set" — a switch that silently turns itself on because someone typed
 * `TRUE ` with a space is worse than one that does nothing.
 */

/**
 * The two switches, as loose strings: `process.env` has no idea what a boolean is.
 *
 * The index signature is what makes `process.env` itself assignable: a type of only optional properties is a "weak
 * type" to TypeScript, and every object without one of those exact keys is rejected.
 */
export interface PetRoamEnv {
  readonly [name: string]: string | undefined
  readonly AIRI_PET_ROAM?: string
  readonly AIRI_PET_NO_ROAM?: string
}

function isSwitchOn(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

/**
 * `AIRI_PET_NO_ROAM` first, then `AIRI_PET_ROAM`, then parked.
 *
 * Pure, so the three-way precedence can be tested without touching `process.env`.
 */
export function resolvePetRoam(env: PetRoamEnv): boolean {
  if (isSwitchOn(env.AIRI_PET_NO_ROAM))
    return false
  if (isSwitchOn(env.AIRI_PET_ROAM))
    return true
  return false
}
