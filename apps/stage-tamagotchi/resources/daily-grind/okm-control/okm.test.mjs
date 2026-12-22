import assert from 'node:assert/strict'
import test from 'node:test'
import { stopOkmProject } from './okm.mjs'

test('stopOkmProject dryRun supports child_session and maapetit targets', async () => {
  const child = await stopOkmProject({ project: 'child_session', closeGame: true, dryRun: true })
  assert.equal(child.ok, true)
  assert.equal(child.dryRun, true)
  assert.ok(child.targetNames.includes('ScriptManager.Agent'))
  assert.ok(child.targetNames.includes('StarRail'))

  const petit = await stopOkmProject({ project: 'maapetit', closeGame: true, dryRun: true })
  assert.equal(petit.ok, true)
  assert.equal(petit.dryRun, true)
  assert.ok(petit.targetNames.includes('MaaPetit'))
})
