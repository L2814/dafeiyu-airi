import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { UsageLedgerEntry, UsageLedgerSummary } from '../../../../shared/eventa/usage-ledger'

import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { app } from 'electron'

import { usageLedgerRecord, usageLedgerSummary } from '../../../../shared/eventa/usage-ledger'

/**
 * A metered-call ledger on sqlite, following OpenAmika's `requests` table.
 *
 * Why this exists: the renderer's ledger lives in localStorage (≈5 MB), so after enough weeks the
 * oldest rounds are evicted without a word. Their schema also separates `cost_usd` from
 * `pricing_json`, which is the honest way to record an estimate: the number and the rate card that
 * produced it travel together.
 *
 * The columns we do not have data for (phase, turn_id, usage_complete, issues_json, error_code,
 * budget_scope, reservation_usd) are created anyway, so a later port of their settle logic needs no
 * migration.
 */
const CREATE_REQUESTS = `CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'chat',
  turn_id TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  tokens_json TEXT,
  usage_complete INTEGER NOT NULL DEFAULT 0,
  pricing_status TEXT NOT NULL DEFAULT 'estimated',
  cost_usd REAL,
  pricing_json TEXT NOT NULL DEFAULT '{}',
  issues_json TEXT NOT NULL DEFAULT '[]',
  error_code TEXT,
  budget_scope TEXT,
  reservation_usd REAL NOT NULL DEFAULT 0
)`

const CREATE_INDEX = 'CREATE INDEX IF NOT EXISTS requests_started_at ON requests(started_at)'

export interface UsageLedger {
  record: (entry: UsageLedgerEntry) => { ok: boolean, error?: string }
  summary: (since?: string) => UsageLedgerSummary
  close: () => void
}

/**
 * `node:sqlite` ships with the Node inside Electron, so nothing has to be built or downloaded.
 * Loading it lazily keeps a missing module a reported failure rather than a crash on startup.
 */
function loadNodeSqlite(): { DatabaseSync: new (p: string) => DatabaseLike } {
  // eslint-disable-next-line ts/no-require-imports
  return require('node:sqlite') as { DatabaseSync: new (p: string) => DatabaseLike }
}

interface DatabaseLike {
  exec: (sql: string) => void
  prepare: (sql: string) => {
    run: (...params: unknown[]) => unknown
    all: (...params: unknown[]) => unknown[]
  }
  close: () => void
}

/**
 * Opens (and migrates) the ledger.
 *
 * `node:sqlite` is built into the Node that Electron ships, so there is no native module to build —
 * which matters here because this machine cannot fetch prebuilt binaries. If the module is missing
 * the caller gets a ledger whose methods report the failure instead of throwing at startup.
 */
export function openUsageLedger(path: string, options: { sqlite?: { DatabaseSync: new (p: string) => DatabaseLike } } = {}): UsageLedger {
  let db: DatabaseLike | undefined
  let failure: string | undefined
  try {
    const sqlite = options.sqlite ?? loadNodeSqlite()
    db = new sqlite.DatabaseSync(path)
    // WAL keeps a per-round insert from paying a full fsync; the ledger is append-only.
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(CREATE_REQUESTS)
    db.exec(CREATE_INDEX)
  }
  catch (error) {
    failure = `sqlite unavailable: ${error instanceof Error ? error.message : String(error)}`
    db = undefined
  }

  function record(entry: UsageLedgerEntry) {
    if (!db)
      return { ok: false, error: failure ?? 'sqlite unavailable' }
    try {
      const tokens = JSON.stringify({
        ...(entry.inputTokens === undefined ? {} : { input: entry.inputTokens }),
        ...(entry.outputTokens === undefined ? {} : { output: entry.outputTokens }),
        ...(entry.totalTokens === undefined ? {} : { total: entry.totalTokens }),
      })
      db.prepare(`INSERT OR REPLACE INTO requests
        (id, provider, model, started_at, finished_at, status, tokens_json, usage_complete, cost_usd, pricing_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        entry.id,
        entry.provider ?? 'unknown',
        entry.model,
        entry.startedAt,
        entry.finishedAt ?? null,
        entry.status ?? 'done',
        tokens,
        entry.totalTokens === undefined ? 0 : 1,
        entry.costUsd ?? null,
        entry.pricingJson ?? '{}',
      )
      return { ok: true }
    }
    catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  function summary(since?: string): UsageLedgerSummary {
    const empty: UsageLedgerSummary = { ok: false, requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, byModel: [] }
    if (!db)
      return { ...empty, error: failure ?? 'sqlite unavailable' }
    try {
      const where = since ? 'WHERE started_at >= ?' : ''
      const params = since ? [since] : []
      const totals = db.prepare(`SELECT COUNT(*) AS requests,
          COALESCE(SUM(json_extract(tokens_json, '$.input')), 0) AS input_tokens,
          COALESCE(SUM(json_extract(tokens_json, '$.output')), 0) AS output_tokens,
          COALESCE(SUM(cost_usd), 0) AS cost_usd
        FROM requests ${where}`).all(...params)[0] as Record<string, number> | undefined
      const byModel = db.prepare(`SELECT model,
          COUNT(*) AS requests,
          COALESCE(SUM(json_extract(tokens_json, '$.total')), 0) AS total_tokens,
          COALESCE(SUM(cost_usd), 0) AS cost_usd
        FROM requests ${where} GROUP BY model ORDER BY total_tokens DESC`).all(...params)
        .map(row => ({
          model: String((row as Record<string, unknown>).model),
          requests: Number((row as Record<string, unknown>).requests ?? 0),
          totalTokens: Number((row as Record<string, unknown>).total_tokens ?? 0),
          costUsd: Number((row as Record<string, unknown>).cost_usd ?? 0),
        }))
      return {
        ok: true,
        requests: Number(totals?.requests ?? 0),
        inputTokens: Number(totals?.input_tokens ?? 0),
        outputTokens: Number(totals?.output_tokens ?? 0),
        costUsd: Number(totals?.cost_usd ?? 0),
        byModel,
      }
    }
    catch (error) {
      return { ...empty, error: error instanceof Error ? error.message : String(error) }
    }
  }

  return {
    record,
    summary,
    close: () => {
      try {
        db?.close()
      }
      catch {}
    },
  }
}

export function usageLedgerPath(): string {
  return join(app.getPath('userData'), 'usage.sqlite')
}

export function setupUsageLedger(context: ReturnType<typeof createContext>['context']) {
  const ledger = openUsageLedger(usageLedgerPath())
  const disposers = [
    defineInvokeHandler(context, usageLedgerRecord, (entry: UsageLedgerEntry) => ledger.record(entry)),
    defineInvokeHandler(context, usageLedgerSummary, (payload?: { since?: string }) => ledger.summary(payload?.since)),
  ]
  console.info('[usage] sqlite ledger at', usageLedgerPath())
  return {
    ledger,
    dispose() {
      for (const dispose of disposers)
        dispose()
      ledger.close()
    },
  }
}
