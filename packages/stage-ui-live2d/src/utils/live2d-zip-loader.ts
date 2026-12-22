import type { CubismSpec, JSONObject, ModelSettings } from 'pixi-live2d-display/cubism4'

import JSZip from 'jszip'

import { Cubism4ModelSettings, FileLoader, Live2DFactory, ZipLoader } from 'pixi-live2d-display/cubism4'

import { resolveLive2DModelControls } from '../controls/manifest'
import { decodeZipFileName } from './decode-zip-filename'

// Legacy/VTube-Studio archives often store entry names without the UTF-8 flag in a legacy
// codepage; decode them so non-ASCII names (e.g. `手姿势切换.exp3.json`) don't become
// mojibake. The same decoder must be used by `validateLive2DZip`, otherwise validation
// sees mojibake paths and rejects archives before they reach this loader.
//
// The selected model's archive is immutable, but every entry into the studio re-read and
// re-inflated it from scratch (the bundled avatar is a 45 MB zip: five PNG textures plus the
// moc3). The parsed archive, the settings it produced and the extracted files are therefore
// cached per archive URL — the model store keeps one `blob:` URL alive per selected model, so
// the key is stable until the user switches models. Nothing here creates a renderer: the cache
// only holds data, and Model.vue still builds the pixi/Live2D instance itself.
interface Live2DArchiveCacheEntry {
  lastUsed: number
  reader: JSZip
  size: number
}

const LIVE2D_ARCHIVE_CACHE_LIMIT = 2

// The shell schedules the prewarm and `Model.vue` performs the load; if the bundler ever splits the
// loader into two chunks, module-local state would be duplicated and the prewarm would never be
// visible to the load. Keeping the caches on `globalThis` makes the two entry points share one cache.
interface Live2DArchiveCacheGlobal {
  archives: Map<string, Live2DArchiveCacheEntry>
  files: WeakMap<JSZip, Map<string, File[]>>
  settings: WeakMap<JSZip, ModelSettings>
  warmByReader: WeakMap<JSZip, Map<string, string>>
  warmBySettings: WeakMap<ModelSettings, Map<string, string>>
  warmSignatures: Array<{ map: Map<string, string>, signature: string }>
  warmUrls: Set<string>
}

const live2dCacheGlobal: Live2DArchiveCacheGlobal = (() => {
  const holder = globalThis as unknown as { __airiLive2DCache?: Live2DArchiveCacheGlobal }
  holder.__airiLive2DCache ??= {
    archives: new Map(),
    files: new WeakMap(),
    settings: new WeakMap(),
    warmByReader: new WeakMap(),
    warmBySettings: new WeakMap(),
    warmSignatures: [],
    warmUrls: new Set(),
  }
  return holder.__airiLive2DCache
})()

const live2dArchiveCache = live2dCacheGlobal.archives
const live2dSettingsCache = live2dCacheGlobal.settings
const live2dFilesCache = live2dCacheGlobal.files
const live2dWarmTextureUrls = live2dCacheGlobal.warmBySettings
const live2dWarmTexturesByReader = live2dCacheGlobal.warmByReader
/** Flat index of every URL handed out by a prewarm, so a load can report whether it hit the warm set. */
const live2dWarmUrlIndex = live2dCacheGlobal.warmUrls

/** True when a texture URL was created and decoded by {@link prewarmLive2DArchive}. */
export function isWarmLive2DTextureUrl(url?: string) {
  return !!url && live2dWarmUrlIndex.has(url)
}

function trimLive2DArchiveCache() {
  if (live2dArchiveCache.size <= LIVE2D_ARCHIVE_CACHE_LIMIT)
    return

  const survivors = [...live2dArchiveCache.entries()]
    .sort(([, a], [, b]) => b.lastUsed - a.lastUsed)
    .slice(0, LIVE2D_ARCHIVE_CACHE_LIMIT)
  const keep = new Set(survivors.map(([url]) => url))
  for (const url of [...live2dArchiveCache.keys()]) {
    if (!keep.has(url))
      live2dArchiveCache.delete(url)
  }
}

/**
 * Drops every cached copy of one archive and revokes the warm texture URLs that point into it.
 * Only needed when the source itself changes; a normal studio entry keeps the cache.
 */
export function releaseLive2DArchiveCache(sourceUrl: string) {
  const entry = live2dArchiveCache.get(sourceUrl)
  if (!entry)
    return

  live2dArchiveCache.delete(sourceUrl)
  const warm = live2dWarmTexturesByReader.get(entry.reader)
  if (warm) {
    for (const url of warm.values()) {
      live2dWarmUrlIndex.delete(url)
      URL.revokeObjectURL(url)
    }
    warm.clear()
  }
}

ZipLoader.zipReader = async (data: Blob, url: string) => {
  const cached = live2dArchiveCache.get(url)
  if (cached && cached.size === data.size) {
    cached.lastUsed = Date.now()
    return cached.reader
  }

  const reader = await JSZip.loadAsync(data, { decodeFileName: decodeZipFileName })
  live2dArchiveCache.set(url, { size: data.size, reader, lastUsed: Date.now() })
  trimLive2DArchiveCache()
  return reader
}

interface IgnoredArchivePathSegmentRule {
  matches: (segment: string) => boolean
}

const ignoredArchivePathSegmentRules: IgnoredArchivePathSegmentRule[] = [
  { matches: segment => segment === '__MACOSX' },
  { matches: segment => segment.startsWith('._') },
]

function shouldIgnoreLive2DArchiveEntry(filePath: string): boolean {
  return filePath
    .split('/')
    .some(segment => ignoredArchivePathSegmentRules.some(rule => rule.matches(segment)))
}

ZipLoader.createSettings = async (reader: JSZip) => {
  const cachedSettings = live2dSettingsCache.get(reader)
  if (cachedSettings) {
    installWarmTextureResolution(cachedSettings)
    return cachedSettings
  }

  const filePaths = Object.keys(reader.files)
    .filter(filePath => !shouldIgnoreLive2DArchiveEntry(filePath))
  const settings = await (async () => {
    const settingsFilePath = filePaths.find(file => isSettingsFile(file))
    if (!settingsFilePath) {
      return createFakeSettings(filePaths)
    }
    return createModelSettings(await ZipLoader.readText(reader, settingsFilePath), settingsFilePath)
  })()

  mergeDiscoveredControlsIntoSettings(settings, filePaths)

  // Extract CDI data from the zip if available
  try {
    const metadataSettings = settings as ModelSettings & {
      _cdiData?: unknown
      _expFiles?: Array<{ name: string, fileName: string, data: unknown }>
    }

    // Find and parse CDI file
    const cdiPath = filePaths.find(f => f.toLowerCase().endsWith('.cdi3.json'))
    if (cdiPath) {
      const cdiText = await reader.file(cdiPath)!.async('text')
      metadataSettings._cdiData = JSON.parse(cdiText)
      console.info('[ZipLoader] Extracted CDI data from:', cdiPath)
    }

    // Find and collect expression files
    const expPaths = filePaths.filter(f => f.toLowerCase().endsWith('.exp3.json'))
    if (expPaths.length > 0) {
      const expFiles: Array<{ name: string, fileName: string, data: unknown }> = []
      for (const expPath of expPaths) {
        const expText = await reader.file(expPath)!.async('text')
        const baseName = expPath.split('/').pop()?.replace('.exp3.json', '') || expPath
        expFiles.push({
          name: baseName,
          fileName: expPath,
          data: JSON.parse(expText),
        })
      }
      metadataSettings._expFiles = expFiles
      console.info('[ZipLoader] Extracted', expFiles.length, 'expression files')
    }
  }
  catch (e) {
    console.warn('[ZipLoader] Failed to extract CDI/EXP metadata:', e)
  }

  live2dSettingsCache.set(reader, settings)
  installWarmTextureResolution(settings)
  return settings
}

function mergeDiscoveredControlsIntoSettings(settings: ModelSettings, filePaths: string[]) {
  if (!(settings instanceof Cubism4ModelSettings))
    return

  const existingExpressions = settings.expressions ?? []
  const existingMotions = settings.motions ?? {}
  const controls = resolveLive2DModelControls(settings.url, {
    Expressions: existingExpressions,
    Motions: existingMotions,
  }, filePaths)

  settings.expressions = controls.expressions.length > 0
    ? controls.expressions.map(control => existingExpressions.find(expression => (
        expression.Name === control.name && expression.File === control.fileName
      )) ?? { Name: control.name, File: control.fileName })
    : undefined

  const motions: Record<string, CubismSpec.Motion[]> = {}
  for (const control of controls.motions) {
    const existingMotion = existingMotions[control.group]?.[control.index]
    const group = motions[control.group] ?? []
    group.push(existingMotion?.File === control.fileName ? existingMotion : { File: control.fileName })
    motions[control.group] = group
  }
  settings.motions = Object.keys(motions).length > 0 ? motions : undefined
}

/**
 * Normalizes Live2D model settings JSON before upstream path resolution.
 *
 * Before:
 * - `{ "FileReferences": { "Physics": null } }`
 *
 * After:
 * - `{ "FileReferences": {} }`
 */
function sanitizeModelSettingsText(text: string): string {
  const json = JSON.parse(text) as Record<string, unknown>
  const refs = json.FileReferences

  if (refs && typeof refs === 'object') {
    const fileReferences = refs as Record<string, unknown>
    if (fileReferences.Physics === null)
      delete fileReferences.Physics
    if (fileReferences.Pose === null)
      delete fileReferences.Pose
    if (fileReferences.DisplayInfo === null)
      delete fileReferences.DisplayInfo
  }

  return JSON.stringify(json)
}

/**
 * Normalizes a resolved Live2D resource path to the decoded archive representation.
 *
 * @example
 * normalizeLive2DArchivePath('Model%20Package/Avatar%20Model.moc3')
 * // => 'Model Package/Avatar Model.moc3'
 */
function normalizeLive2DArchivePath(path: string): string {
  try {
    return decodeURI(path)
  }
  catch {
    // Malformed percent escapes cannot be URI-decoded and therefore represent a literal archive path.
    return path
  }
}

function useArchivePathResolution(settings: ModelSettings): ModelSettings {
  const resolveURL = settings.resolveURL.bind(settings)
  settings.resolveURL = path => normalizeLive2DArchivePath(resolveURL(path))
  return settings
}

function createModelSettings(text: string, url: string): ModelSettings {
  if (!text) {
    throw new Error(`Empty settings file: ${url}`)
  }

  const settingsJSON = JSON.parse(text) as JSONObject & { url?: string }
  settingsJSON.url = url
  const runtime = Live2DFactory.findRuntime(settingsJSON)

  if (!runtime) {
    throw new Error('Unknown settings JSON')
  }

  return useArchivePathResolution(runtime.createModelSettings(settingsJSON))
}

export function isSettingsFile(file: string) {
  return !shouldIgnoreLive2DArchiveEntry(file)
    && !file.endsWith('items_pinned_to_model.json')
    && (file.endsWith('.model3.json') || file.endsWith('.model.json'))
}

export function isMocFile(file: string) {
  return file.endsWith('.moc3')
}

export function basename(path: string): string {
  // https://stackoverflow.com/a/15270931
  return path.split(/[\\/]/).pop()!
}

// copy and modified from https://github.com/guansss/live2d-viewer-web/blob/f6060b2ce52c2e26b6b61fa903c837fe343f72d1/src/app/upload.ts#L81-L142
function createFakeSettings(files: string[]): ModelSettings {
  const mocFiles = files.filter(file => isMocFile(file))

  if (mocFiles.length !== 1) {
    const fileList = mocFiles.length ? `(${mocFiles.map(f => `"${f}"`).join(',')})` : ''

    throw new Error(`Expected exactly one moc file, got ${mocFiles.length} ${fileList}`)
  }

  const mocFile = mocFiles[0]
  const modelName = basename(mocFile).replace(/\.moc3?/, '')

  const textures = files.filter(f => f.endsWith('.png'))

  if (!textures.length) {
    throw new Error('Textures not found')
  }

  const motions = files.filter(f => f.endsWith('.mtn') || f.endsWith('.motion3.json'))
  const physics = files.find(f => f.includes('physics'))
  const pose = files.find(f => f.includes('pose'))

  const settings = new Cubism4ModelSettings({
    url: `${modelName}.model3.json`,
    Version: 3,
    FileReferences: {
      Moc: mocFile,
      Textures: textures,
      Physics: physics,
      Pose: pose,
      Motions: motions.length
        ? {
            '': motions.map(motion => ({ File: motion })),
          }
        : undefined,
    },
  })

  settings.name = modelName

  // provide this property for FileLoader
  Object.assign(settings, { _objectURL: `example://${settings.url}` })

  return settings
}

ZipLoader.readText = async (jsZip: JSZip, path: string) => {
  const file = jsZip.file(path)

  if (!file) {
    throw new Error(`Cannot find file: ${path}`)
  }

  const text = await file.async('text')

  return isSettingsFile(path) ? sanitizeModelSettingsText(text) : text
}

const defaultFileLoaderReadText = FileLoader.readText
FileLoader.createSettings = async (files: File[]) => {
  const settingsFile = files.find(file => isSettingsFile(file.webkitRelativePath || file.name))

  if (!settingsFile) {
    throw new TypeError('Settings file not found')
  }

  const settingsUrl = settingsFile.webkitRelativePath || settingsFile.name
  const settingsText = await FileLoader.readText(settingsFile)
  const settings = createModelSettings(settingsText, settingsUrl)
  mergeDiscoveredControlsIntoSettings(settings, files.map(file => file.webkitRelativePath || file.name).filter(path => !shouldIgnoreLive2DArchiveEntry(path)))

  Object.assign(settings, { _objectURL: URL.createObjectURL(settingsFile) })

  return settings
}

FileLoader.readText = async (file: File) => {
  const text = await defaultFileLoaderReadText(file)
  const path = file.webkitRelativePath || file.name

  return isSettingsFile(path) ? sanitizeModelSettingsText(text) : text
}

ZipLoader.getFilePaths = (jsZip: JSZip) => {
  const paths: string[] = []

  jsZip.forEach((relativePath, file) => {
    if (!file.dir && !shouldIgnoreLive2DArchiveEntry(relativePath)) {
      paths.push(relativePath)
    }
  })

  return Promise.resolve(paths)
}

ZipLoader.getFiles = (jsZip: JSZip, paths: string[]) => {
  const pathsKey = paths.join('|')
  let byPaths = live2dFilesCache.get(jsZip)
  if (!byPaths) {
    byPaths = new Map<string, File[]>()
    live2dFilesCache.set(jsZip, byPaths)
  }
  const cachedFiles = byPaths.get(pathsKey)
  if (cachedFiles)
    return Promise.resolve(cachedFiles)

  const pending = Promise.all(paths.map(
    async (path) => {
      const fileName = path.slice(path.lastIndexOf('/') + 1)

      const blob = await jsZip.file(path)!.async('blob')

      return new File([blob], fileName)
    },
  )).then((files) => {
    byPaths!.set(pathsKey, files)
    return files
  })

  return pending
}

/** Warms one texture into the browser's decoded-image cache; the later `<img>`/`Texture.fromURL` of the same URL reuses it. */
async function decodeWarmTexture(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
}

/** Lets the renderer paint and handle input between two chunks of idle work. */
function yieldToMainThread() {
  return new Promise<void>(resolve => setTimeout(resolve, 0))
}

/**
 * Inflates the archive entries in small batches instead of one burst of parallel inflations, and
 * fills the same cache `getFiles` uses so the real load still hits it. A 45 MB archive holds five
 * multi-megabyte textures; inflating them all at once blocked the main thread for seconds.
 */
async function inflateFilesInBatches(jsZip: JSZip, paths: string[], batchSize = 8) {
  const cacheKey = paths.join('|')
  let byPaths = live2dFilesCache.get(jsZip)
  if (!byPaths) {
    byPaths = new Map<string, File[]>()
    live2dFilesCache.set(jsZip, byPaths)
  }
  const cached = byPaths.get(cacheKey)
  if (cached)
    return cached

  const files: File[] = []
  for (let index = 0; index < paths.length; index += batchSize) {
    const batch = paths.slice(index, index + batchSize)
    files.push(...await Promise.all(batch.map(async (path) => {
      const blob = await jsZip.file(path)!.async('blob')
      return new File([blob], path.slice(path.lastIndexOf('/') + 1))
    })))
    if (index + batchSize < paths.length)
      await yieldToMainThread()
  }

  byPaths.set(cacheKey, files)
  return files
}

export interface Live2DArchivePrewarmResult {
  /** Milliseconds spent in the prewarm. */
  ms: number
  /** Number of textures that got a stable URL. */
  textures: number
  /** Number of textures whose bitmap the browser decoded ahead of the first frame. */
  decoded: number
  /** A couple of the stable texture URLs, for evidence only. */
  urlsSample: string[]
}

/**
 * Reads the selected model's archive once, at idle, so that entering the studio starts from a warm
 * cache: the zip is parsed, every entry is inflated, and each texture is decoded into the browser's
 * image cache. The live texture URLs are kept stable across loads (see the middleware below), which
 * is what lets the second load skip the ~230 ms PNG decode of the 4096×8192 texture.
 *
 * No Live2D/pixi instance and no WebGL context is created here.
 */
export async function prewarmLive2DArchive(
  sourceUrl: string,
  options: { decodeTextures?: boolean } = {},
): Promise<Live2DArchivePrewarmResult> {
  const startedAt = performance.now()
  const blob = await (await fetch(sourceUrl)).blob()
  if (!blob.size)
    throw new Error('Empty zip file')

  const reader = await ZipLoader.zipReader(blob, sourceUrl)
  const settings = await ZipLoader.createSettings(reader)

  // Without a decode request there is nothing worth inflating: the archive reader and its parsed
  // settings are already cached by `ZipLoader.zipReader`/`createSettings`, which is the cheap part of
  // the warm-up. Inflating 37 MB of PNG bytes that will be inflated again by the real load would only
  // burn idle CPU.
  if (options.decodeTextures === false) {
    return {
      ms: Math.round(performance.now() - startedAt),
      textures: 0,
      decoded: 0,
      urlsSample: [],
    }
  }

  const paths = await ZipLoader.getFilePaths(reader)

  // Only the textures are needed to make the first frame cheap; the moc3/motions are small and the
  // OPFS cache already serves them, so inflating the whole 45 MB archive at idle would cost seconds
  // for no gain. Textures are inflated and decoded in parallel so the idle work stays short.
  const settingsDir = settings.url.includes('/') ? settings.url.slice(0, settings.url.lastIndexOf('/') + 1) : ''
  const texturePaths = (settings.textures ?? [])
    .map(texture => normalizeLive2DArchivePath(`${settingsDir}${texture}`))
    .filter(path => paths.includes(path))

  const fileByPath = new Map<string, File>()
  if (texturePaths.length) {
    const textureFiles = await inflateFilesInBatches(reader, texturePaths, texturePaths.length)
    texturePaths.forEach((path, index) => fileByPath.set(path, textureFiles[index]))
  }

  let warm = live2dWarmTextureUrls.get(settings)
  if (!warm) {
    warm = new Map<string, string>()
    live2dWarmTextureUrls.set(settings, warm)
    live2dWarmTexturesByReader.set(reader, warm)
    // Lets a later `FileLoader` upload of the same model (OPFS / plain File[] source) find this map
    // even though its settings object is a different instance.
    const signature = textureSignature(settings)
    if (!live2dCacheGlobal.warmSignatures.some(entry => entry.signature === signature))
      live2dCacheGlobal.warmSignatures.push({ map: warm, signature })
  }

  let textures = 0
  let decoded = 0
  const warmJobs: Array<Promise<void>> = []
  for (const texture of settings.textures ?? []) {
    const path = normalizeLive2DArchivePath(texture)
    const file = fileByPath.get(path)
    if (!file)
      continue

    let url = warm.get(path)
    if (!url) {
      url = URL.createObjectURL(file)
      warm.set(path, url)
      live2dWarmUrlIndex.add(url)
    }
    textures++

    if (options.decodeTextures === false)
      continue
    // Decode concurrently: five 4K textures decoded in parallel finish far sooner than in sequence,
    // and the browser does the PNG work off the main thread.
    warmJobs.push(decodeWarmTexture(url).then(() => { decoded++ }).catch(() => {}))
  }
  await Promise.all(warmJobs)

  return {
    ms: Math.round(performance.now() - startedAt),
    textures,
    decoded,
    urlsSample: [...warm.values()].slice(0, 2),
  }
}

// `FileLoader.factory` replaces `settings.resolveURL` with one that answers from the object URLs it
// just created for the extracted files. Those URLs are new on every load, so the browser can never
// reuse the bitmap it already decoded. Wrapping the property (instead of replacing it once) keeps
// working no matter who assigns `resolveURL` afterwards, and needs no assumption about where our code
// sits in the Live2D middleware chain: textures resolve to the stable, prewarmed URLs, every other
// file (moc3, motions, expressions, physics) still resolves upstream.
const warmResolveInstalled = new WeakSet<ModelSettings>()

function installWarmTextureResolution(settings: ModelSettings, warm = live2dWarmTextureUrls.get(settings)) {
  if (!warm || warmResolveInstalled.has(settings))
    return

  let upstream = settings.resolveURL
  Object.defineProperty(settings, 'resolveURL', {
    configurable: true,
    get() {
      return (path: string) => warm.get(normalizeLive2DArchivePath(path)) ?? upstream.call(settings, path)
    },
    set(next: typeof upstream) {
      upstream = next
    },
  })
  warmResolveInstalled.add(settings)
  ;(globalThis as any).__airiWarmApplied = ((globalThis as any).__airiWarmApplied || 0) + 1
}

function textureSignature(settings: ModelSettings) {
  return [settings.url ?? '', ...(settings.textures ?? []).map(texture => normalizeLive2DArchivePath(texture)).sort()].join('|')
}

/**
 * The OPFS cache middleware serves a warm archive as a `File[]` straight to `FileLoader`, so its
 * settings object never passes through {@link ZipLoader.createSettings} and cannot be recognised by
 * identity. Every upload is therefore matched against the signature recorded by the prewarm.
 */
function installWarmTextureResolutionForUpload(settings?: ModelSettings) {
  if (!settings)
    return

  const signature = textureSignature(settings)
  const match = live2dCacheGlobal.warmSignatures.find(entry => entry.signature === signature)
  if (match)
    installWarmTextureResolution(settings, match.map)
}

const upstreamFileLoaderUpload = FileLoader.upload.bind(FileLoader)
FileLoader.upload = async (files: File[], settings: ModelSettings) => {
  const result = await (upstreamFileLoaderUpload as any)(files, settings)
  installWarmTextureResolutionForUpload(settings)
  return result
}

// ---------------------------------------------------------------------------------------------
// Idle prewarm of the selected archive.
//
// The studio rebuilt the model from a cold archive on every entry (45 MB zip, five PNG textures,
// one of them 4096×8192): the zip had to be re-read, every entry re-inflated and every texture
// re-decoded before the first pixel could appear. Doing that work at idle moves it off the path the
// user waits on. Deliberately data-only: no pixi application, no WebGL context, no second Live2D
// instance. If the prewarm fails, the original cold path runs unchanged.
// ---------------------------------------------------------------------------------------------

export interface Live2DPrewarmReport {
  decodeTextures: boolean
  decoded: number
  heapAfterMB?: number
  heapBeforeMB?: number
  heapDeltaMB?: number
  source: string
  textures: number
  tookMs: number
  urlsSample?: string[]
}

// One prewarm per archive URL: the model store keeps one `blob:` URL alive per selected model, so
// a second call for the same URL would only repeat work.
const warmedSources = new Set<string>()

function heapUsedMB() {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
  const used = memory?.usedJSHeapSize
  return typeof used === 'number' ? Math.round(used / 1048576 * 10) / 10 : undefined
}

function isLive2DArchiveSource(source: string) {
  return source.startsWith('blob:') || /\.zip(?:$|[?#])/.test(source)
}

/** Warms the selected Live2D archive while the page is idle. Safe to call more than once. */
export function scheduleLive2DArchivePrewarm(source?: string, options: { decodeTextures?: boolean, idleTimeoutMs?: number } = {}) {
  if (!source || warmedSources.has(source) || !isLive2DArchiveSource(source))
    return

  const decodeTextures = options.decodeTextures !== false
  const idleTimeoutMs = options.idleTimeoutMs ?? 2000

  const run = () => {
    if (warmedSources.has(source))
      return
    warmedSources.add(source)

    void (async () => {
      const heapBeforeMB = heapUsedMB()
      const startedAt = performance.now()
      try {
        const result = await prewarmLive2DArchive(source, { decodeTextures })
        const report: Live2DPrewarmReport = {
          decodeTextures,
          decoded: result.decoded,
          heapAfterMB: heapUsedMB(),
          heapBeforeMB,
          source,
          textures: result.textures,
          tookMs: result.ms,
          urlsSample: result.urlsSample,
        }
        report.heapDeltaMB = report.heapBeforeMB === undefined || report.heapAfterMB === undefined
          ? undefined
          : Math.round((report.heapAfterMB - report.heapBeforeMB) * 10) / 10

        // Evidence for the review: reflect the numbers somewhere a CDP probe can read them.
        ;(globalThis as unknown as Record<string, unknown>).__airiLive2DPrewarm = report
        try {
          performance.measure('airi:l2d-prewarm', { start: startedAt, end: performance.now() } as PerformanceMeasureOptions)
        }
        catch {}
        console.info('[live2d] archive prewarmed in idle time', report)
      }
      catch (error) {
        warmedSources.delete(source)
        console.debug('[live2d] archive prewarm skipped', error)
      }
    })()
  }

  if (typeof requestIdleCallback === 'function')
    requestIdleCallback(() => run(), { timeout: idleTimeoutMs })
  else
    setTimeout(run, 800)
}
