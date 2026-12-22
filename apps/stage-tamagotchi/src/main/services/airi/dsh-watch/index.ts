/**
 * Watches the coding session that lives next door.
 *
 * The petbox project this repository borrows behaviours from reacts to a DSH session — it notices a
 * command running, a subagent finishing, an error. Its version watched a socket; the session we have on
 * this machine keeps its state in `~/.dsh/storages`, where every turn writes the session cache. That is a
 * coarser signal (it cannot tell "running" from "thinking") but it needs no protocol and cannot lie about
 * whether the agent did something.
 *
 * Reads only: nothing here writes into DSH's own state.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir, stat } from 'node:fs/promises'

import type { createContext } from '@moeru/eventa/adapters/electron/main'

import { defineInvokeHandler } from '@moeru/eventa'

import { dshActivity } from '../../../../shared/eventa'

/** A write this recent counts as "she is working right now". */
export const DSH_BUSY_WINDOW_MS = 120_000

export interface DshActivityReport {
  busy: boolean
  at: number
  lastWriteAt: number
}

/** Where DSH keeps its state. `DSH_HOME` first, so a test (or a second profile) can point elsewhere. */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.DSH_HOME?.trim()
  return override || join(homedir(), '.dsh')
}

async function mtimeOf(path: string): Promise<number> {
  try {
    const stats = await stat(path)
    return stats.mtimeMs
  }
  catch {
    return 0
  }
}

/**
 * Latest write anywhere the session cache touches.
 *
 * Only two places are read: `storages/workspace.json` and the per-session files. Anything deeper would
 * mean walking a tree every few seconds for a signal this coarse.
 */
export async function newestWriteAt(home: string): Promise<number> {
  const storages = join(home, 'storages')
  const sessions = join(storages, 'session_projcache', 'sessions')
  const candidates: number[] = [await mtimeOf(join(storages, 'workspace.json'))]
  try {
    const names = await readdir(sessions)
    for (const name of names) {
      if (!name.endsWith('.json'))
        continue
      candidates.push(await mtimeOf(join(sessions, name)))
    }
  }
  catch {
    // No session cache yet: the workspace file alone still answers the question.
  }
  return Math.max(...candidates, 0)
}

/** Pure form of the question the renderer asks, so a test needs no clock and no filesystem. */
export function summarizeActivity(lastWriteAt: number, now: number, busyWindowMs = DSH_BUSY_WINDOW_MS): DshActivityReport {
  const busy = lastWriteAt > 0 && now - lastWriteAt < busyWindowMs
  return { busy, at: now, lastWriteAt }
}

export interface DshWatchOptions {
  home?: string
  busyWindowMs?: number
  now?: () => number
}

/**
 * Answers "is somebody working next door" when the renderer asks.
 *
 * Pulled rather than pushed: events from main to a single-window context only arrive when an
 * `ipcMainEvent` is attached (see `petCursorAt`), and a poll every few seconds costs one stat call.
 */
export function setupDshWatch(context: ReturnType<typeof createContext>['context'], options: DshWatchOptions = {}): () => void {
  const home = options.home ?? resolveDshHome()
  const now = options.now ?? (() => Date.now())
  return defineInvokeHandler(context, dshActivity, async () => {
    const lastWriteAt = await newestWriteAt(home)
    return summarizeActivity(lastWriteAt, now(), options.busyWindowMs)
  })
}
