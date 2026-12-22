// node --test composables/live2d/drawable-overrides.test.mjs
// The repo vitest config only includes .github/scripts/**/*.test.ts, so these
// cases use the built-in node test runner against the TypeScript module (Node
// >= 22.6 strips erasable types on import).
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyDrawableOverrides,
  drawableOverrides,
  installDrawableOverrides,
  normalizeModelKey,
  resolveHiddenDrawables,
} from './drawable-overrides.ts'

const MODEL_KEY = 'avatar.model3.json'
const HIDDEN = ['ArtMesh246', 'ArtMesh682', 'ArtMesh45']

/**
 * Minimal stand-in for the Cubism core model: plain name table plus an opacity
 * array, and an update() that rewrites every opacity to 1 (as the real core
 * does when it recomputes drawable opacity from part opacity).
 */
function fakeCoreModel(ids, opacities = ids.map(() => 1)) {
  return {
    drawables: { ids, opacities },
    updates: 0,
    update() {
      this.updates += 1
      for (let i = 0; i < opacities.length; i++) {
        opacities[i] = 1
      }
    },
  }
}

test('hides only the registered drawables and leaves the rest untouched', () => {
  // The three registered names come first so their indices are 0/1/2; the nose
  // pieces (44/46) sit right after the hidden tail to prove they stay visible.
  const ids = ['ArtMesh246', 'ArtMesh682', 'ArtMesh45', 'ArtMesh44', 'ArtMesh46', 'ArtMesh999', 'ArtMesh1']
  const opacities = ids.map(() => 1)
  const core = fakeCoreModel(ids, opacities)

  const applied = applyDrawableOverrides(core, MODEL_KEY)

  assert.deepEqual(applied, [0, 1, 2])
  for (let i = 0; i < ids.length; i++) {
    assert.equal(opacities[i], HIDDEN.includes(ids[i]) ? 0 : 1, `opacity for ${ids[i]}`)
  }
})

test('unregistered model keys are a strict no-op', () => {
  const ids = ['ArtMesh682', 'ArtMesh44', 'ArtMesh246']
  const core = fakeCoreModel(ids, [1, 0.75, 1])
  const before = [...core.drawables.opacities]

  assert.deepEqual(applyDrawableOverrides(core, 'hiyori_free_zh.model3.json'), [])
  assert.deepEqual(core.drawables.opacities, before)
  assert.equal(core.updates, 0)
})

test('missing drawable names are skipped without throwing', () => {
  const ids = ['ArtMesh999', 'ArtMesh1']
  const core = fakeCoreModel(ids, [1, 1])
  const before = [...core.drawables.opacities]
  const debugs = []
  const originalDebug = console.debug
  console.debug = (...args) => { debugs.push(args.join(' ')) }
  try {
    assert.doesNotThrow(() => applyDrawableOverrides(core, MODEL_KEY))
  }
  finally {
    console.debug = originalDebug
  }

  assert.deepEqual(core.drawables.opacities, before)
  assert.equal(debugs.length, HIDDEN.length)
  assert.match(debugs[0], /ArtMesh246.*not found/)
})

test('model keys normalise from URLs, zip paths and casing', () => {
  assert.deepEqual(resolveHiddenDrawables('http://127.0.0.1:5500/room/avatar/avatar.model3.json?t=1'), HIDDEN)
  assert.deepEqual(resolveHiddenDrawables('zip://deepseek-chan/avatar.model3.json'), HIDDEN)
  assert.deepEqual(resolveHiddenDrawables('AVATAR.MODEL3.JSON'), HIDDEN)
  assert.equal(normalizeModelKey('C:\\models\\avatar.model3.json#x'), 'avatar.model3.json')
  assert.deepEqual(resolveHiddenDrawables('avatar.model3.json.bak'), [])
  assert.deepEqual(resolveHiddenDrawables(undefined), [])
})

test('install re-asserts the hidden opacities after every core update, disposer restores', () => {
  const ids = ['ArtMesh682', 'ArtMesh246', 'ArtMesh44']
  const core = fakeCoreModel(ids, [1, 1, 1])
  const dispose = installDrawableOverrides(core, MODEL_KEY)

  assert.equal(core.drawables.opacities[0], 0)
  core.update()
  assert.equal(core.drawables.opacities[0], 0, 'ArtMesh682 re-hidden after update')
  assert.equal(core.drawables.opacities[1], 0, 'ArtMesh246 re-hidden after update')
  assert.equal(core.drawables.opacities[2], 1, 'ArtMesh44 (the nose) is left visible')

  dispose()
  core.update()
  assert.equal(core.drawables.opacities[0], 1, 'disposer stopped re-asserting')
  assert.equal(core.drawables.opacities[1], 1, 'disposer stopped re-asserting')

  dispose()
  assert.equal(core.updates, 2, 'disposer is idempotent and does not wrap twice')
})

test('ArtMesh45 is hidden, ArtMesh46 stays visible', () => {
  const ids = ['ArtMesh44', 'ArtMesh45', 'ArtMesh46']
  const core = fakeCoreModel(ids, [1, 1, 1])

  applyDrawableOverrides(core, MODEL_KEY)

  assert.equal(core.drawables.opacities[0], 1, 'ArtMesh44 (the nose stroke) stays visible')
  assert.equal(core.drawables.opacities[1], 0, 'ArtMesh45 (the pale nose tail) is hidden')
  assert.equal(core.drawables.opacities[2], 1, 'ArtMesh46 (the nose shadow) stays visible')
})

test('registry only registers the companion model and freezes its rule', () => {
  assert.deepEqual(Object.keys(drawableOverrides), [MODEL_KEY])
  assert.deepEqual(drawableOverrides[MODEL_KEY].hide, HIDDEN)
  assert.equal(Object.isFrozen(drawableOverrides[MODEL_KEY].hide), true)
})
