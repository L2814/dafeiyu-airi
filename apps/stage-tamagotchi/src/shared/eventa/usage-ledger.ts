import { defineInvokeEventa } from '@moeru/eventa'

/**
 * One metered model call, shaped after OpenAmika's `requests` table
 * (`brain/f_usage.py`, MIT): id / provider / model / started_at / finished_at / status /
 * tokens_json / cost_usd / pricing_json.
 *
 * Why this exists: the renderer keeps a rolling ledger in localStorage, which is capped by the
 * browser quota and silently drops the oldest rounds. A companion that has been running for weeks
 * needs a ledger that grows.
 */
export interface UsageLedgerEntry {
  id: string
  provider?: string
  model: string
  startedAt: string
  finishedAt?: string
  status?: string
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  costUsd?: number
  /** Their `pricing_json`: which rate card produced `cost_usd`, so an estimate is never mistaken for a bill. */
  pricingJson?: string
}

export interface UsageLedgerSummary {
  ok: boolean
  error?: string
  requests: number
  inputTokens: number
  outputTokens: number
  costUsd: number
  byModel: Array<{ model: string, requests: number, totalTokens: number, costUsd: number }>
}

export const usageLedgerRecord = defineInvokeEventa<{ ok: boolean, error?: string }, UsageLedgerEntry>(
  'eventa:invoke:usage-ledger:record',
)

export const usageLedgerSummary = defineInvokeEventa<UsageLedgerSummary, { since?: string }>(
  'eventa:invoke:usage-ledger:summary',
)
