import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

/**
 * The companion intentionally shares the AIRI desktop profile directory: the
 * renderer page is the same one the stage-tamagotchi shell shows, and the
 * boards / model roles / MCP config it edits live there.
 */
export function airiProfileDir(): string {
  const override = process.env.AIRI_PROFILE_DIR?.trim()
  if (override) return override
  return join(app.getPath('appData'), '@proj-airi', 'stage-tamagotchi')
}

export function readJsonFile<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(text) as T
  }
  catch {
    return fallback
  }
}

/** tmp + rename so a reader never sees a half-written JSON file. */
export function writeTextAtomic(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, content, 'utf8')
  try {
    renameSync(tmp, file)
  }
  catch {
    // A Windows reader can hold the target for a moment; one retry, then fall back.
    try {
      renameSync(tmp, file)
    }
    catch {
      writeFileSync(file, content, 'utf8')
    }
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  writeTextAtomic(file, JSON.stringify(value, null, 2))
}

/** The Stardew executor's shared board (same files the executor hot-reads). */
export const STARDEW_BOARD_DIR = process.env.STARDEW_BOARD_DIR || 'C:\\tmp\\stardew-board'
export const STARDEW_GOALS_FILE = join(STARDEW_BOARD_DIR, 'goals.json')

/** Shared QQ OneBot / history paths: inherit C:\tmp\airi-qq-* when present, else use headless-data\qq. */
export function resolveQqBaseDirs(): { qqDir: string, contextDir: string } {
  if (existsSync('C:\\tmp\\airi-qq-onebot\\config.json')) {
    return { qqDir: '', contextDir: 'C:\\tmp\\airi-qq-context' }
  }
  const base = join(airiProfileDir(), 'headless-data', 'qq')
  return { qqDir: base, contextDir: join(base, 'context') }
}

export function resolveQqOnebotConfigPath(): string {
  if (process.env.AIRI_QQ_CONFIG_PATH?.trim()) return process.env.AIRI_QQ_CONFIG_PATH.trim()
  if (existsSync('C:\\tmp\\airi-qq-onebot\\config.json')) return 'C:\\tmp\\airi-qq-onebot\\config.json'
  return join(airiProfileDir(), 'headless-data', 'qq', 'config.json')
}

export function resolveQqHistoryPath(): string {
  if (process.env.AIRI_QQ_HISTORY_PATH?.trim()) return process.env.AIRI_QQ_HISTORY_PATH.trim()
  if (existsSync('C:\\tmp\\airi-qq-brain\\qq-history.jsonl')) return 'C:\\tmp\\airi-qq-brain\\qq-history.jsonl'
  return join(airiProfileDir(), 'headless-data', 'qq', 'history.jsonl')
}

export function resolveQqExchangesPath(): string {
  if (process.env.AIRI_QQ_EXCHANGES_PATH?.trim()) return process.env.AIRI_QQ_EXCHANGES_PATH.trim()
  if (existsSync('C:\\tmp\\airi-qq-brain\\qq-exchanges.jsonl')) return 'C:\\tmp\\airi-qq-brain\\qq-exchanges.jsonl'
  return join(airiProfileDir(), 'headless-data', 'qq', 'exchanges.jsonl')
}

export function resolveQqGroupNamesPath(): string {
  if (process.env.AIRI_QQ_GROUP_NAMES_PATH?.trim()) return process.env.AIRI_QQ_GROUP_NAMES_PATH.trim()
  if (existsSync('C:\\tmp\\airi-qq-onebot\\group-names.json')) return 'C:\\tmp\\airi-qq-onebot\\group-names.json'
  return join(airiProfileDir(), 'headless-data', 'qq', 'group-names.json')
}

/** QQ OneBot config the companion QQ service hot-reloads by mtime. */
export const QQ_ONEBOT_CONFIG_PATH = resolveQqOnebotConfigPath()

export { join }
