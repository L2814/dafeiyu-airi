/**
 * Per-model drawable overrides.
 *
 * Some shipped models contain redundant or broken ArtMeshes that cannot be fixed
 * in the asset itself (the assets are read-only and shared with the upstream
 * model bundle). Hiding those drawables by name at runtime keeps the visual fix
 * local to the affected model: any model not listed here is a strict no-op.
 *
 * The table is keyed by the `model3.json` basename (`settings.url`), which is
 * stable across HTTP, `file://` and zip loading. Path, query string and letter
 * case are normalised away before lookup.
 *
 * The Cubism core rewrites `drawables.opacities` on every `update()`, so hiding
 * is applied once after load and then re-asserted right after each core update.
 * The re-assertion only writes when the value has drifted from 0.
 */

export interface DrawableOverrideRule {
  /** Drawable names that should be fully transparent for this model. */
  hide: readonly string[]
}

/**
 * Model key -> drawables to hide.
 *
 * `avatar.model3.json` is the DeepSeek companion model:
 * - `ArtMesh682` duplicates `ArtMesh246` (same 79 vertices / UVs) and the pair is
 *   the only true duplicate in this rig. Both are hidden: measured 2026-12-05,
 *   showing the pair on its own draws no visible pixel (the nose area stays flat),
 *   so hiding them costs nothing and keeps a duplicate out of the atlas.
 * - `ArtMesh44` / `ArtMesh45` / `ArtMesh46` are NOT redundant: they are the
 *   nose itself (bridge shading + tip stroke, ArtMesh44 is a dark `(65,10,6)`
 *   stroke at alpha 135). They must stay visible or the face reads flat.
 * - `ArtMesh45` is the pale long tip bar; stacked under `ArtMesh44` it leaves a
 *   stepped tail on the nose bridge, so per the owner's 2026-12-05 decision only
 *   this one is hidden. `ArtMesh44` / `ArtMesh46` must stay visible.
 */
export const drawableOverrides: Readonly<Record<string, DrawableOverrideRule>> = Object.freeze({
  'avatar.model3.json': Object.freeze({
    hide: Object.freeze(['ArtMesh246', 'ArtMesh682', 'ArtMesh45']),
  }),
})

/** Strip directories, query string and hash, then lower-case a model key. */
export function normalizeModelKey(modelKey?: string | null): string {
  if (!modelKey) {
    return ''
  }
  const withoutQuery = String(modelKey).split(/[?#]/, 1)[0]
  const segments = withoutQuery.split(/[\\/]/)
  return (segments[segments.length - 1] ?? '').trim().toLowerCase()
}

/** Hidden drawable names registered for a model key; empty means "no override". */
export function resolveHiddenDrawables(modelKey?: string | null): readonly string[] {
  const key = normalizeModelKey(modelKey)
  if (!key) {
    return []
  }
  return drawableOverrides[key]?.hide ?? []
}

type CoreModelLike = any

function isIndexedOpacityStore(store: any): boolean {
  return Array.isArray(store) || ArrayBuffer.isView(store)
}

/** Opacity stores exposed by the pixi-live2d-display Cubism wrapper. */
function opacityStores(coreModel: CoreModelLike): any[] {
  const stores: any[] = []
  const candidates = [
    coreModel?.drawables?.opacities,
    coreModel?._drawables?.opacities,
    coreModel?._model?.drawables?.opacities,
  ]
  for (const candidate of candidates) {
    if (candidate && !stores.includes(candidate)) {
      stores.push(candidate)
    }
  }
  return stores
}

function readDrawableOpacity(coreModel: CoreModelLike, index: number): number | undefined {
  for (const store of opacityStores(coreModel)) {
    if (isIndexedOpacityStore(store)) {
      return Number(store[index])
    }
    if (typeof store?.at === 'function') {
      const value = store.at(index)
      if (value !== undefined && value !== null) {
        return Number(value)
      }
    }
  }
  if (typeof coreModel?.getDrawableOpacity === 'function') {
    try {
      return Number(coreModel.getDrawableOpacity(index))
    }
    catch {}
  }
  return undefined
}

function writeDrawableOpacity(coreModel: CoreModelLike, index: number, value: number): boolean {
  let written = false
  for (const store of opacityStores(coreModel)) {
    if (isIndexedOpacityStore(store)) {
      store[index] = value
      written = true
      continue
    }
    if (typeof store?.set === 'function') {
      store.set(index, value)
      written = true
      continue
    }
    if (typeof store?.setValueById === 'function') {
      store.setValueById(index, value)
      written = true
    }
  }
  if (!written) {
    const setter = coreModel?.setDrawableOpacityByIndex ?? coreModel?.setDrawableOpacity
    if (typeof setter === 'function') {
      setter.call(coreModel, index, value)
      written = true
    }
  }
  return written
}

/** Drawable names in model order, tolerant of the different core shapes. */
function readDrawableIds(coreModel: CoreModelLike): readonly string[] {
  const direct = coreModel?.drawables?.ids
  if (Array.isArray(direct)) {
    return direct
  }
  if (typeof coreModel?.getDrawableIds === 'function') {
    try {
      const ids = coreModel.getDrawableIds()
      if (Array.isArray(ids)) {
        return ids
      }
    }
    catch {}
  }
  const internal = coreModel?._drawableIds
  if (Array.isArray(internal)) {
    return internal
  }
  if (internal && typeof internal.getSize === 'function' && typeof internal.at === 'function') {
    const ids: string[] = []
    for (let i = 0; i < internal.getSize(); i++) {
      ids.push(String(internal.at(i)))
    }
    return ids
  }
  return []
}

/**
 * Hide the drawables registered for `modelKey`.
 *
 * Resolves names through `coreModel.drawables.ids` (or the equivalent accessor)
 * instead of hard-coded indices. Unknown names and unknown model keys are
 * skipped, never thrown. Returns the drawable indices that were hidden so the
 * caller can re-assert them after core updates.
 */
export function applyDrawableOverrides(coreModel: CoreModelLike, modelKey?: string | null): number[] {
  const hidden = resolveHiddenDrawables(modelKey)
  if (!hidden.length || !coreModel) {
    return []
  }
  const ids = readDrawableIds(coreModel)
  if (!ids.length) {
    console.debug(`[live2d] drawable overrides skipped: "${normalizeModelKey(modelKey)}" exposes no drawable ids`)
    return []
  }

  const applied: number[] = []
  for (const name of hidden) {
    const index = ids.indexOf(name)
    if (index < 0) {
      console.debug(`[live2d] drawable override skipped: "${name}" not found in "${normalizeModelKey(modelKey)}"`)
      continue
    }
    if (readDrawableOpacity(coreModel, index) !== 0 && !writeDrawableOpacity(coreModel, index, 0)) {
      console.debug(`[live2d] drawable override skipped: "${name}" has no writable opacity store`)
      continue
    }
    applied.push(index)
  }
  return applied
}

/**
 * Apply overrides now and keep them applied across core updates.
 *
 * Wraps the instance `coreModel.update` (the only place the core rewrites
 * opacities) and re-zeros the hidden drawables after each call, but only when a
 * value is no longer 0. Returns an idempotent disposer that restores the
 * original method; no event listeners are registered.
 */
export function installDrawableOverrides(coreModel: CoreModelLike, modelKey?: string | null): () => void {
  const indices = applyDrawableOverrides(coreModel, modelKey)
  if (!indices.length || typeof coreModel?.update !== 'function') {
    return () => {}
  }

  const originalUpdate = coreModel.update
  const reassert = () => {
    for (const index of indices) {
      if (readDrawableOpacity(coreModel, index) !== 0) {
        writeDrawableOpacity(coreModel, index, 0)
      }
    }
  }

  const patchedUpdate = function (this: CoreModelLike, ...args: any[]) {
    const result = originalUpdate.apply(this, args)
    reassert()
    return result
  }

  coreModel.update = patchedUpdate
  return () => {
    if (coreModel.update === patchedUpdate) {
      coreModel.update = originalUpdate
    }
  }
}
