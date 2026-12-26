/**
 * Save-scoped persistence helper for Stardew Valley automation.
 *
 * Keeps every mutable board file (flags, ledgers, memory, layout gates, unlock state)
 * isolated under `<boardDir>/saves/<saveId>/` so starting a new save or switching
 * farm maps never leaks stale flags or coordinates from a previous run.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function parseSaveId(stateText) {
  const m = String(stateText || '').match(/【当前存档】\s*([A-Za-z0-9_\-\u4e00-\u9fa5]+)/)
  return m ? m[1].trim() : ''
}

export function sanitizeSaveId(saveId) {
  const cleaned = String(saveId || '')
    .trim()
    .replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]/g, '_')
    .slice(0, 80)
  return cleaned
}

export function resolveSaveScope(boardDir, saveId) {
  const safe = sanitizeSaveId(saveId)
  const dir = safe ? join(boardDir, 'saves', safe) : boardDir
  return {
    saveId: safe,
    dir,
    paths: {
      milkPailFlag: join(dir, 'milk-pail-needed.flag'),
      hayFlag: join(dir, 'hay-needed.flag'),
      scarecrowFlag: join(dir, 'scarecrow-placed.flag'),
      scarecrowLockedFile: join(dir, 'scarecrow-locked.json'),
      goalLedgerFile: join(dir, 'goal-ledger.json'),
      sashMemoryFile: join(dir, 'sash-memory.json'),
      zonesFile: join(dir, 'zones.json'),
      layoutGateFile: join(dir, 'layout-gate.json'),
      unlockStateFile: join(dir, 'unlock-state.json'),
      planLedgerFile: join(dir, 'plan-ledger.jsonl'),
      fsmTraceFile: join(dir, 'fsm-trace.jsonl'),
      metaFile: join(dir, 'meta.json'),
    },
  }
}

export function ensureSaveScope(boardDir, saveId) {
  const scope = resolveSaveScope(boardDir, saveId)
  mkdirSync(scope.dir, { recursive: true })
  if (scope.saveId && !existsSync(scope.paths.metaFile)) {
    writeFileSync(
      scope.paths.metaFile,
      JSON.stringify({ saveId: scope.saveId, createdAt: new Date().toISOString() }, null, 2),
      'utf8',
    )
  }
  return scope
}
