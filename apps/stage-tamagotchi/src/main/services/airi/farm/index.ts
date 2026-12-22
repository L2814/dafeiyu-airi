import { app } from 'electron'
import { join } from 'node:path'

import type { FarmStatus, FarmWatcher } from './watcher'

import { readFarmStateViaMcp } from './mcp'
import { createFarmWatcher } from './watcher'

/**
 * Wires the farm mod's MCP server into the room's snapshot file.
 *
 * Deliberately not an MCP client registration: the mod's tools are meant to be
 * driven by one agent at a time (its own AI or a client), and AIRI registering
 * them would put 53 farm tools in every conversation's context. This watcher only
 * reads `get_state` — the room needs to know where she is, not how to farm.
 */

export interface FarmServiceOptions {
  url?: string
  intervalMs?: number
  snapshotFile?: string
  read?: () => Promise<string>
  log?: (message: string) => void
  onChange?: (status: FarmStatus) => void
}

export interface FarmService {
  watcher: FarmWatcher
  stop: () => void
}

const DEFAULT_FARM_URL = 'http://127.0.0.1:18080/mcp'

export function setupFarm(options: FarmServiceOptions = {}): FarmService {
  const log = options.log ?? ((message: string) => console.info(message))
  const url = options.url ?? process.env.AIRI_FARM_URL ?? DEFAULT_FARM_URL
  const snapshotFile = options.snapshotFile ?? join(app.getPath('userData'), 'room-state.json')

  const watcher = createFarmWatcher({
    read: options.read ?? (() => readFarmStateViaMcp(url)),
    snapshotFile,
    intervalMs: options.intervalMs,
    log,
    onChange: options.onChange,
  })

  watcher.start()
  log(`[farm] watching ${url} → ${snapshotFile}`)

  return {
    watcher,
    stop: () => watcher.stop(),
  }
}
