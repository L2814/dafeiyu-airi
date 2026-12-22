import { readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { FarmSnapshot } from './state'

import { parseFarmState, roomPatchForFarm } from './state'

/**
 * Keeps the room honest about where she is while she is playing.
 *
 * The watcher never plays the game and never decides anything: it asks the mod for
 * its text state, extracts the handful of fields the room shows, and writes them
 * into the same snapshot file the room already reads. If the game is closed the
 * poll fails quietly and the room falls back to its clock — which is correct, she
 * is not in the mine when there is no mine.
 */

export interface FarmStatus {
  playing: boolean
  lastAt?: string
  lastError?: string
  polls: number
  failures: number
  snapshot?: FarmSnapshot
}

export interface FarmWatcherOptions {
  /** Read the mod's text state. Injected so tests never need a game or a socket. */
  read: () => Promise<string>
  /** Snapshot file the room reads, normally `{userData}/room-state.json`. */
  snapshotFile: string
  intervalMs?: number
  log?: (message: string) => void
  now?: () => Date
  /** Called after every successful write, for the status panel. */
  onChange?: (status: FarmStatus) => void
}

export interface FarmWatcher {
  start: () => void
  stop: () => void
  /** One poll, exposed so a manual refresh (or a test) does not wait for the timer. */
  poll: () => Promise<FarmStatus>
  status: () => FarmStatus
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return {}
    throw error
  }
}

/**
 * Merge, do not overwrite: another writer may own `entries` or `weather`, and a
 * blind `writeFile` here would silently erase the room's drawers.
 */
async function mergePatch(file: string, patch: Record<string, unknown>): Promise<void> {
  const current = await readJson(file)
  const next = { ...current, ...patch, at: new Date().toISOString() }
  if (JSON.stringify(next) === JSON.stringify(current))
    return
  const temporary = join(dirname(file), `.${Date.now()}.room-state.tmp`)
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  // Rename is atomic on the same volume, so the room never reads a half-written file.
  await rename(temporary, file)
}

export function createFarmWatcher(options: FarmWatcherOptions): FarmWatcher {
  const {
    read,
    snapshotFile,
    intervalMs = 15_000,
    log = () => {},
    now = () => new Date(),
    onChange,
  } = options

  let timer: ReturnType<typeof setInterval> | undefined
  let inFlight = false
  let status: FarmStatus = { playing: false, polls: 0, failures: 0 }
  // After this many failed polls in a row the room should stop claiming she is in the
  // mine: a closed game is indistinguishable from a crashed one, and stale beats wrong.
  const staleAfterFailures = 3
  let wrotePlaying = false

  const poll = async (): Promise<FarmStatus> => {
    if (inFlight)
      return status
    inFlight = true
    try {
      const text = await read()
      const snapshot = parseFarmState(text)
      const patch = roomPatchForFarm(snapshot)
      if (patch) {
        await mergePatch(snapshotFile, patch)
        wrotePlaying = true
      }
      status = {
        playing: Boolean(patch),
        lastAt: now().toISOString(),
        polls: status.polls + 1,
        failures: status.failures,
        snapshot,
      }
    }
    catch (error) {
      status = {
        ...status,
        playing: false,
        polls: status.polls + 1,
        failures: status.failures + 1,
        lastError: error instanceof Error ? error.message : String(error),
      }
      // One line, once per transition: a closed game should not fill the log every 15s.
      if (status.failures === 1)
        log(`[farm] no state from the game yet: ${status.lastError}`)
      if (wrotePlaying && status.failures >= staleAfterFailures) {
        wrotePlaying = false
        // `game: null` is how the room is told to forget the last location.
        await mergePatch(snapshotFile, { pose: 'idle', game: null }).catch(() => {})
        log(`[farm] the game has been quiet for ${status.failures} polls; the room goes back to the clock`)
      }
    }
    finally {
      inFlight = false
      onChange?.(status)
    }
    return status
  }

  return {
    start: () => {
      if (timer)
        return
      void poll()
      timer = setInterval(() => { void poll() }, intervalMs)
      timer.unref?.()
    },
    stop: () => {
      if (timer)
        clearInterval(timer)
      timer = undefined
    },
    poll,
    status: () => status,
  }
}
