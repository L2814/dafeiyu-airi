/**
 * Expected-vs-Actual Action Reconciliation Ledger for Stardew Valley.
 *
 * Inspired by the Balatro "predict -> act -> verify" lesson:
 * When the agent acts thinking it achieved something (planted, cleared, bought,
 * smelted, shipped, earned) but the live game state did not actually change in
 * the expected direction, record the concrete factual mismatch with conditions
 * into a bounded JSONL ledger AND emit a conditional pitfall note for SASH++.
 *
 * Never writes rigid "ALWAYS/NEVER" rules (avoids the Hermes local-optimum trap):
 * every pitfall states "<condition>: expected <X>, actual <Y>".
 */

import { join } from 'node:path'
import { appendRotatingJsonl } from '../game-core/log-rotate.mjs'
import { extractPlotStats } from './economy-calc.mjs'

/** Capture compact numerical state snapshot before/after an action or turn. */
export function captureStateSnapshot(parsed) {
  if (!parsed) return null
  const plots = extractPlotStats(parsed.rawText)
  const bagTotalItems = (Array.isArray(parsed.bagItems) ? parsed.bagItems : [])
    .reduce((sum, it) => sum + (Number(it?.count) || 0), 0)
  return {
    day: String(parsed.day || ''),
    hour: Number.isFinite(parsed.hour) ? parsed.hour : 0,
    minute: Number.isFinite(parsed.minute) ? parsed.minute : 0,
    location: String(parsed.location || ''),
    gold: Number.isFinite(parsed.gold) ? parsed.gold : 0,
    energy: Number.isFinite(parsed.energy) ? parsed.energy : 0,
    energyMax: Number.isFinite(parsed.energyMax) ? parsed.energyMax : 270,
    freeSlots: Number.isFinite(parsed.freeSlots) ? parsed.freeSlots : 0,
    bagTotalItems,
    totalCrops: plots.totalCrops,
    emptyTilled: plots.emptyTilled,
  }
}

/** Compute concrete delta between two snapshots. */
export function diffSnapshots(before, after) {
  if (!before || !after) return null
  return {
    goldDelta: after.gold - before.gold,
    energyDelta: after.energy - before.energy,
    freeSlotsDelta: after.freeSlots - before.freeSlots,
    bagItemsDelta: after.bagTotalItems - before.bagTotalItems,
    cropsDelta: after.totalCrops - before.totalCrops,
    emptyTilledDelta: (before.emptyTilled !== null && after.emptyTilled !== null)
      ? (after.emptyTilled - before.emptyTilled)
      : null,
    locationChanged: before.location !== after.location,
    dayChanged: before.day !== after.day,
  }
}

/**
 * Derive minimal factual expectation for tools/FSMs whose success MUST change state.
 * Returns null for read-only/navigation/uncertain tools so we never produce false alarms.
 */
export function inferExpectation(toolName, args = {}) {
  const name = String(toolName || '')
  if (name === 'plant' || name === 'plant_crops' || name === 'fsm_build_plot_crop') {
    return { kind: 'crops_up', label: '在种作物数量增加', minCropsDelta: 1 }
  }
  if (name === 'buy') {
    return { kind: 'spend_gold_or_gain_item', label: '扣金币或背包物品增加' }
  }
  if (name === 'upgrade_tool') {
    return { kind: 'spend_gold', label: '扣除升级金币' }
  }
  if (name === 'ship_haul' || name === 'ship_items') {
    return { kind: 'free_slots_or_items', label: '背包空位增加或物品减少' }
  }
  if (name === 'clear_area' || name === 'clear_farm' || name === 'clear_zone') {
    return { kind: 'energy_or_items', label: '消耗体力或获得木/石/纤维', area: String(args?.area || args?.zone || '') }
  }
  return null
}

/**
 * Compare expected effect vs actual snapshot delta.
 * Returns { status: 'ok' | 'mismatch' | 'skipped', summary, pitfallReason, delta, expected }.
 */
export function reconcileAction({
  toolName,
  args = {},
  toolStatus = 'DONE',
  before,
  after,
} = {}) {
  const expected = inferExpectation(toolName, args)
  const delta = diffSnapshots(before, after)
  if (!expected || !delta) {
    return { status: 'skipped', summary: '', pitfallReason: '', delta, expected }
  }
  // Only flag mismatches when the tool/FSM *claimed* success (DONE / non-error).
  // Known errors/PRECHECK_FAIL are already handled by LoopBreaker.
  if (toolStatus && toolStatus !== 'DONE') {
    return { status: 'skipped', summary: '', pitfallReason: '', delta, expected }
  }
  if (delta.dayChanged) {
    return { status: 'skipped', summary: '', pitfallReason: '', delta, expected }
  }

  let matched = true
  let detail = ''

  if (expected.kind === 'crops_up') {
    // Some state snapshots don't expose crop counts (e.g. player off-farm), so only
    // flag when both snapshots are on Farm and before/after crop counters are comparable.
    if (before.location.startsWith('Farm') && after.location.startsWith('Farm')) {
      if (delta.cropsDelta < expected.minCropsDelta && delta.bagItemsDelta >= 0) {
        matched = false
        detail = `在种=${before.totalCrops}->${after.totalCrops} (Δ${delta.cropsDelta}), 背包物品Δ${delta.bagItemsDelta}`
      }
    }
  }
  else if (expected.kind === 'spend_gold_or_gain_item') {
    if (delta.goldDelta >= 0 && delta.bagItemsDelta <= 0 && delta.freeSlotsDelta >= 0) {
      matched = false
      detail = `金币=${before.gold}->${after.gold}g (Δ${delta.goldDelta}), 物品Δ${delta.bagItemsDelta}`
    }
  }
  else if (expected.kind === 'spend_gold') {
    if (delta.goldDelta >= 0) {
      matched = false
      detail = `金币=${before.gold}->${after.gold}g (未扣款)`
    }
  }
  else if (expected.kind === 'free_slots_or_items') {
    if (delta.freeSlotsDelta <= 0 && delta.bagItemsDelta >= 0) {
      matched = false
      detail = `空位=${before.freeSlots}->${after.freeSlots}, 物品Δ${delta.bagItemsDelta}`
    }
  }
  else if (expected.kind === 'energy_or_items') {
    if (delta.energyDelta >= 0 && delta.bagItemsDelta <= 0 && !delta.locationChanged) {
      matched = false
      detail = `体力=${before.energy}->${after.energy}, 物品Δ${delta.bagItemsDelta}`
    }
  }

  if (matched) {
    return {
      status: 'ok',
      summary: `${toolName} 对账一致（Δ金${delta.goldDelta} Δ体${delta.energyDelta} Δ空位${delta.freeSlotsDelta} Δ作物${delta.cropsDelta}）`,
      pitfallReason: '',
      delta,
      expected,
    }
  }

  const cond = `${after.day || before.day} ${after.location || before.location}`
  const pitfallReason = `[对账偏差] 在(${cond})调用 ${toolName} 报成功，但预期「${expected.label}」，实际：${detail}。请先复核现场状态与前提条件，勿当成已完成。`
  return {
    status: 'mismatch',
    summary: pitfallReason,
    pitfallReason,
    delta,
    expected,
  }
}

/** Append one reconciliation record to `<boardDir>/reconcile-ledger.jsonl` (best effort). */
export function appendReconcileRecord(boardDir, record) {
  if (!boardDir || !record) return
  try {
    appendRotatingJsonl(
      join(boardDir, 'reconcile-ledger.jsonl'),
      JSON.stringify({ ts: new Date().toISOString(), ...record }),
    )
  } catch { /* best effort telemetry */ }
}

/** Format a compact reminder banner when mismatches occurred on the previous turn. */
export function formatReconcileBanner(mismatches) {
  const list = (Array.isArray(mismatches) ? mismatches : []).filter(Boolean).slice(-2)
  if (list.length === 0) return ''
  return `\n\n🧾【上轮对账偏差 · 假成功提醒】\n${list.map(m => `- ${m}`).join('\n')}\n`
}
