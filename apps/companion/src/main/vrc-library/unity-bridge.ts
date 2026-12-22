import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { desktopCapturer } from 'electron'
import type {
  VrcAiDiagnosticIssue,
  VrcAiDiagnosticsResult,
  VrcCreateUnityProjectInput,
  VrcImportUnityResult,
  VrcModAvatarInfo,
  VrcModInfoSnapshot,
  VrcModSceneInfo,
  VrcUnityPackageInfo,
  VrcUnityProject,
} from '../../../../stage-tamagotchi/src/shared/eventa/vrc-library'
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from '../ipc/storage'
import {
  getVccSettingsPath,
  resolveVrcLibraryResourcesDir,
  type StoredVrcLibraryConfig,
} from './config'

const execFileAsync = promisify(execFile)

export interface VccSettingsJson {
  userProjects?: Array<string | { path?: string, name?: string, favorite?: boolean }>
  preferredUnityEditors?: Record<string, string>
  defaultProjectPath?: string
  [key: string]: unknown
}

export interface ProjectImportHistoryFile {
  imports?: Array<{ item: string, at?: number, files?: string[] }>
}

const VALID_VRC_TEMPLATES = new Set([
  'avatars-2022.3.22f1',
  'avatars-2022.3.6f1',
  'avatars-2019.4.31f1',
  'worlds-2022.3.22f1',
])

export function parseUnityProjectVersion(projectPath: string): string {
  const pvFile = join(projectPath, 'ProjectSettings', 'ProjectVersion.txt')
  if (!existsSync(pvFile)) return ''
  try {
    const content = readFileSync(pvFile, 'utf8')
    const match = /m_EditorVersion:\s*([^\r\n]+)/.exec(content)
    return match ? match[1].trim() : ''
  }
  catch {
    return ''
  }
}

export function readVpmPackages(projectPath: string): VrcUnityPackageInfo[] {
  const file = join(projectPath, 'Packages', 'vpm-manifest.json')
  const json = readJsonFile<{ locked?: Record<string, { version?: string }>, dependencies?: Record<string, { version?: string }> }>(file, {})
  const locked = json.locked || json.dependencies || {}
  return Object.entries(locked)
    .map(([id, info]) => ({ id, version: String(info?.version || '') }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export function collectSceneFiles(projectPath: string, limit = 60): string[] {
  const assetsDir = join(projectPath, 'Assets')
  if (!existsSync(assetsDir)) return []
  const out: string[] = []
  const queue = [assetsDir]
  while (queue.length > 0 && out.length < limit) {
    const cur = queue.shift()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = readdirSync(cur, { withFileTypes: true })
    }
    catch {
      continue
    }
    for (const ent of entries) {
      if (out.length >= limit) break
      const full = join(cur, ent.name)
      if (ent.isDirectory()) {
        if (!ent.name.startsWith('.')) queue.push(full)
      }
      else if (ent.isFile() && ent.name.toLowerCase().endsWith('.unity')) {
        const rel = full.slice(projectPath.length + 1).replace(/\\/g, '/')
        out.push(rel)
      }
    }
  }
  return out
}

export function parseVccUserProjects(settingsPath = getVccSettingsPath()): {
  settings: VccSettingsJson
  projectEntries: Array<{ path: string, favorite: boolean }>
} {
  const settings = readJsonFile<VccSettingsJson>(settingsPath, {})
  const raw = Array.isArray(settings.userProjects) ? settings.userProjects : []
  const seen = new Set<string>()
  const projectEntries: Array<{ path: string, favorite: boolean }> = []
  for (const item of raw) {
    const path = typeof item === 'string' ? item.trim() : String(item?.path || '').trim()
    if (!path) continue
    const key = path.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    projectEntries.push({
      path,
      favorite: typeof item === 'object' && item !== null ? Boolean(item.favorite) : false,
    })
  }
  return { settings, projectEntries }
}

async function listRunningUnityCommandLines(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='Unity.exe'\" | Select-Object -ExpandProperty CommandLine"],
      { timeout: 4000, windowsHide: true },
    )
    return stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  }
  catch {
    return []
  }
}

export function getProjectImportHistory(projectPath: string): ProjectImportHistoryFile {
  if (!projectPath) return { imports: [] }
  const histPath = join(projectPath, 'Library', 'VrcLibrary', 'history.json')
  const data = readJsonFile<ProjectImportHistoryFile>(histPath, { imports: [] })
  return { imports: Array.isArray(data.imports) ? data.imports : [] }
}

export function recordProjectImportHistory(projectPath: string, itemId: string, files: string[]): void {
  const histPath = join(projectPath, 'Library', 'VrcLibrary', 'history.json')
  const cur = getProjectImportHistory(projectPath)
  const list = cur.imports || []
  if (!list.some(r => r.item === itemId)) {
    list.push({ item: itemId, at: Math.floor(Date.now() / 1000), files })
  }
  writeJsonAtomic(histPath, { imports: list })
}

export function installVrcLibPluginToProject(
  projectPath: string,
  resourcesDir = resolveVrcLibraryResourcesDir(),
): { ok: boolean, message: string, version?: string } {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return { ok: false, message: `不是有效的 Unity 工程目录：${projectPath}` }
  }
  const srcPlugin = join(resourcesDir, 'unity-plugin', 'com.hazyshore.vrclib')
  if (!existsSync(join(srcPlugin, 'package.json'))) {
    return { ok: false, message: `未找到内置插件：${srcPlugin}` }
  }
  const pkgJson = readJsonFile<{ version?: string }>(join(srcPlugin, 'package.json'), {})
  const dstPlugin = join(projectPath, 'Packages', 'com.hazyshore.vrclib')
  cpSync(srcPlugin, dstPlugin, { recursive: true, force: true })

  // Register local file dependency in Packages/manifest.json if not already listed
  const manifestPath = join(projectPath, 'Packages', 'manifest.json')
  const manifest = readJsonFile<{ dependencies?: Record<string, string>, [k: string]: unknown }>(manifestPath, { dependencies: {} })
  manifest.dependencies = manifest.dependencies || {}
  if (!manifest.dependencies['com.hazyshore.vrclib']) {
    manifest.dependencies['com.hazyshore.vrclib'] = 'file:com.hazyshore.vrclib'
    writeJsonAtomic(manifestPath, manifest)
  }

  return {
    ok: true,
    version: pkgJson.version || '0.27.10',
    message: `已安装 com.hazyshore.vrclib (${pkgJson.version || '0.27.10'}) 到 ${basename(projectPath)}`,
  }
}

export function createUnityProjectFromTemplate(
  input: VrcCreateUnityProjectInput,
  resourcesDir = resolveVrcLibraryResourcesDir(),
  settingsPath = getVccSettingsPath(),
): { ok: boolean, projectPath?: string, message: string } {
  const cleanName = String(input.name || '').trim().replace(/[\\/:*?"<>|]+/g, '-')
  if (!cleanName) {
    return { ok: false, message: '请输入新 Unity 工程名称' }
  }
  const { settings } = parseVccUserProjects(settingsPath)
  const parentDir = input.parentDir?.trim()
    || (typeof settings.defaultProjectPath === 'string' && settings.defaultProjectPath.trim())
    || 'E:\\VRM-Export-Work'
  const templateId = input.templateId && VALID_VRC_TEMPLATES.has(input.templateId)
    ? input.templateId
    : 'avatars-2022.3.22f1'
  const templateDir = join(resourcesDir, 'alcom-templates', templateId)
  if (!existsSync(templateDir)) {
    return { ok: false, message: `未找到工程模板：${templateDir}` }
  }

  const targetDir = join(parentDir, cleanName)
  if (existsSync(targetDir)) {
    return { ok: false, message: `目标目录已存在：${targetDir}` }
  }

  mkdirSync(targetDir, { recursive: true })
  cpSync(templateDir, targetDir, { recursive: true })

  const psAsset = join(targetDir, 'ProjectSettings', 'ProjectSettings.asset')
  if (existsSync(psAsset)) {
    let text = readFileSync(psAsset, 'utf8')
    text = text.replace(/productGUID:\s*0+/g, `productGUID: ${randomBytes(16).toString('hex')}`)
    text = text.replace(/productName:\s*(?:\{vrc-get-productName\}|vrc-get-template-[^\r\n]*)/g, `productName: ${cleanName}`)
    writeTextAtomic(psAsset, text)
  }

  if (input.installPlugin !== false) {
    installVrcLibPluginToProject(targetDir, resourcesDir)
  }

  // Register newly created project inside VCC settings if settings file exists or parent exists
  const currentList = Array.isArray(settings.userProjects) ? [...settings.userProjects] : []
  const already = currentList.some(e => (typeof e === 'string' ? e : e?.path)?.toLowerCase() === targetDir.toLowerCase())
  if (!already) {
    currentList.unshift(targetDir)
    settings.userProjects = currentList
    writeJsonAtomic(settingsPath, settings)
  }

  return { ok: true, projectPath: targetDir, message: `已创建 Unity 改模工程：${targetDir}` }
}

export async function listUnityProjects(cfg: StoredVrcLibraryConfig): Promise<{
  ok: boolean
  projects: VrcUnityProject[]
  defaultProjectDir: string
  preferredUnity2022?: string
  activeProjectPath: string
  error?: string
}> {
  try {
    const { settings, projectEntries } = parseVccUserProjects()
    const cmdLines = await listRunningUnityCommandLines()
    const activeLower = (cfg.activeUnityProjectPath || '').toLowerCase()

    const projects: VrcUnityProject[] = []
    for (const entry of projectEntries) {
      if (!existsSync(entry.path) || !existsSync(join(entry.path, 'Assets'))) continue
      const pluginPkg = join(entry.path, 'Packages', 'com.hazyshore.vrclib', 'package.json')
      const hasVrcLibPlugin = existsSync(pluginPkg)
      const pluginMeta = hasVrcLibPlugin ? readJsonFile<{ version?: string }>(pluginPkg, {}) : null
      const vpmPackages = readVpmPackages(entry.path)
      const normPathLower = resolve(entry.path).toLowerCase()
      const isUnityRunning = cmdLines.some(line => line.toLowerCase().includes(normPathLower))
      const lastModified = Math.floor(statSync(entry.path).mtimeMs / 1000)

      projects.push({
        name: basename(entry.path),
        path: entry.path,
        unityVersion: parseUnityProjectVersion(entry.path) || '2022.3.22f1',
        lastModified,
        favorite: entry.favorite,
        hasVrcLibPlugin,
        vrcLibVersion: pluginMeta?.version,
        vpmPackages,
        isActive: activeLower === normPathLower,
        isUnityRunning,
        sceneCount: collectSceneFiles(entry.path, 25).length,
        hasModInfo: existsSync(join(entry.path, 'Library', 'VrcLibrary', 'modinfo.json'))
          || existsSync(join(entry.path, 'Library', 'VrcLibrary', 'modinfo-play.json')),
      })
    }

    return {
      ok: true,
      projects,
      defaultProjectDir: String(settings.defaultProjectPath || 'E:\\VRM-Export-Work'),
      preferredUnity2022: settings.preferredUnityEditors?.['2022'] || settings.preferredUnityEditors?.['2019'],
      activeProjectPath: cfg.activeUnityProjectPath,
    }
  }
  catch (err) {
    return {
      ok: false,
      projects: [],
      defaultProjectDir: 'E:\\VRM-Export-Work',
      activeProjectPath: cfg.activeUnityProjectPath,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function touchModInfoWatch(projectPath: string): void {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) return
  const vrcDir = join(projectPath, 'Library', 'VrcLibrary')
  mkdirSync(vrcDir, { recursive: true })
  const watchPath = join(vrcDir, 'modinfo-watch')
  try {
    if (existsSync(watchPath)) {
      const now = new Date()
      utimesSync(watchPath, now, now)
    }
    else {
      writeFileSync(watchPath, String(Date.now()), 'utf8')
    }
  }
  catch {
    // Ignore file lock if Unity reads concurrently
  }
}

export function inspectModInfo(projectPath: string, touchWatch = true): VrcModInfoSnapshot {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return {
      ok: false,
      projectPath,
      playMode: false,
      avatars: [],
      scenes: [],
      sourceFile: 'static-scan',
      importsCount: 0,
      importedItemIds: [],
      error: '请先选择有效的 Unity 工程目录',
    }
  }

  if (touchWatch) {
    touchModInfoWatch(projectPath)
  }

  const vrcDir = join(projectPath, 'Library', 'VrcLibrary')
  const playPath = join(vrcDir, 'modinfo-play.json')
  const editPath = join(vrcDir, 'modinfo.json')
  const history = getProjectImportHistory(projectPath).imports || []
  const importedItemIds = history.map(r => r.item)

  let chosenPath = ''
  let sourceFile: VrcModInfoSnapshot['sourceFile'] = 'static-scan'
  const editExists = existsSync(editPath)
  const playExists = existsSync(playPath)
  if (playExists && editExists) {
    if (statSync(playPath).mtimeMs >= statSync(editPath).mtimeMs) {
      chosenPath = playPath
      sourceFile = 'modinfo-play.json'
    }
    else {
      chosenPath = editPath
      sourceFile = 'modinfo.json'
    }
  }
  else if (playExists) {
    chosenPath = playPath
    sourceFile = 'modinfo-play.json'
  }
  else if (editExists) {
    chosenPath = editPath
    sourceFile = 'modinfo.json'
  }

  if (chosenPath) {
    const raw = readJsonFile<{
      playMode?: boolean
      plugin?: string
      unity?: string
      scene?: string
      time?: number
      avatars?: VrcModAvatarInfo[]
      scenes?: VrcModSceneInfo[]
    } | null>(chosenPath, null)
    if (raw) {
      return {
        ok: true,
        projectPath,
        playMode: Boolean(raw.playMode),
        plugin: raw.plugin,
        unity: raw.unity,
        scene: raw.scene,
        time: raw.time,
        avatars: Array.isArray(raw.avatars) ? raw.avatars : [],
        scenes: Array.isArray(raw.scenes) ? raw.scenes : [],
        sourceFile,
        importsCount: importedItemIds.length,
        importedItemIds,
      }
    }
  }

  // Fallback static scan when Unity hasn't exported modinfo.json yet
  const scenes = collectSceneFiles(projectPath, 40).map(p => ({ path: p, loaded: false, active: false }))
  return {
    ok: true,
    projectPath,
    playMode: false,
    unity: parseUnityProjectVersion(projectPath),
    scene: scenes[0]?.path ? basename(scenes[0].path, '.unity') : '未打开场景',
    avatars: [],
    scenes,
    sourceFile: 'static-scan',
    importsCount: importedItemIds.length,
    importedItemIds,
  }
}

export function sendUnityRequestAction(
  projectPath: string,
  action: 'openScene' | 'textureCleanup' | 'aiScan' | 'aiRefresh',
  opts?: { scene?: string, id?: string },
): { ok: boolean, message: string } {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return { ok: false, message: '请先选择有效的 Unity 工程目录' }
  }
  const vrcDir = join(projectPath, 'Library', 'VrcLibrary')
  mkdirSync(vrcDir, { recursive: true })
  const reqPath = join(vrcDir, 'request.json')
  writeJsonAtomic(reqPath, {
    action,
    scene: opts?.scene || '',
    id: opts?.id || `airi-${Date.now()}`,
    guids: [],
  })
  return { ok: true, message: `已向 Unity 工程发送指令：${action}` }
}

export function readAiDiagnostics(projectPath: string, triggerScan = false): VrcAiDiagnosticsResult {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return { ok: false, scan: '', issues: [], error: '请先选择有效的 Unity 工程目录' }
  }
  if (triggerScan) {
    sendUnityRequestAction(projectPath, 'aiScan', { id: `airi-scan-${Date.now()}` })
  }
  const file = join(projectPath, 'Library', 'VrcLibrary', 'ai-issues.json')
  const raw = readJsonFile<{ scan?: string, issues?: VrcAiDiagnosticIssue[] } | null>(file, null)
  if (!raw) {
    return {
      ok: true,
      scan: '',
      issues: [],
      error: triggerScan ? '已触发 Unity Console / 场景检查，请 1~2 秒后刷新读取结果' : undefined,
    }
  }
  return {
    ok: true,
    scan: String(raw.scan || ''),
    issues: Array.isArray(raw.issues) ? raw.issues : [],
  }
}

export async function runVpmCommand(
  projectPath: string,
  action: 'resolve' | 'upgrade' | 'list' | 'install',
  packageId?: string,
  version?: string,
): Promise<{ ok: boolean, output: string }> {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return { ok: false, output: '无效的 Unity 工程目录' }
  }
  if (action === 'list') {
    const pkgs = readVpmPackages(projectPath)
    return { ok: true, output: JSON.stringify(pkgs, null, 2) }
  }
  const vrcGet = join(resolveVrcLibraryResourcesDir(), 'bin', 'vrc-get.exe')
  if (!existsSync(vrcGet)) {
    return { ok: false, output: `缺少 vrc-get.exe: ${vrcGet}` }
  }
  const args = ['-p', projectPath]
  if (action === 'resolve') {
    args.push('resolve')
  }
  else if (action === 'upgrade') {
    args.push('upgrade')
    if (packageId) args.push(packageId)
  }
  else if (action === 'install') {
    if (!packageId) return { ok: false, output: '缺少包 ID' }
    args.push('install', version ? `${packageId}@${version}` : packageId)
  }
  try {
    const { stdout, stderr } = await execFileAsync(vrcGet, args, { timeout: 60_000, windowsHide: true })
    return { ok: true, output: `${stdout}${stderr}`.trim() || 'vrc-get 执行完成' }
  }
  catch (err: any) {
    return {
      ok: false,
      output: `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || err}`.trim(),
    }
  }
}

export function launchUnityEditor(projectPath: string, scene?: string): { ok: boolean, message: string } {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return { ok: false, message: '无效的 Unity 工程目录' }
  }
  const version = parseUnityProjectVersion(projectPath)
  const { settings } = parseVccUserProjects()
  const preferred = settings.preferredUnityEditors || {}
  let exe = (version.startsWith('2019') ? preferred['2019'] : preferred['2022']) || preferred['2022'] || preferred['2019'] || ''
  if (!exe || !existsSync(exe)) {
    const hubCandidate = version
      ? `C:\\Program Files\\Unity\\Hub\\Editor\\${version}\\Editor\\Unity.exe`
      : 'C:\\Program Files\\Unity\\Hub\\Editor\\2022.3.22f1\\Editor\\Unity.exe'
    if (existsSync(hubCandidate)) exe = hubCandidate
  }
  if (!exe || !existsSync(exe)) {
    return { ok: false, message: `未在本机找到 Unity.exe (${version || '2022.3.22f1'})` }
  }

  const args = ['-projectPath', projectPath]
  if (scene && scene.startsWith('Assets/') && scene.endsWith('.unity')) {
    args.push('-openfile', join(projectPath, scene))
  }
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' })
  child.unref()
  return { ok: true, message: `正在启动 Unity (${version || '默认'})：${basename(projectPath)}` }
}

export async function queueUnityPackageImport(
  projectPath: string,
  itemId: string,
  localPackagePaths: string[],
): Promise<VrcImportUnityResult> {
  if (!projectPath || !existsSync(join(projectPath, 'Assets'))) {
    return { ok: false, importedFiles: [], message: '请先选择有效的 Unity 工程目录' }
  }
  if (localPackagePaths.length === 0) {
    return { ok: false, importedFiles: [], message: '未找到可导入的 .unitypackage 文件' }
  }

  // Ensure PackageImportBridge.cs plugin is installed so Unity processes inbox requests
  installVrcLibPluginToProject(projectPath)

  const inbox = join(projectPath, 'Library', 'VrcLibrary', 'imports')
  mkdirSync(inbox, { recursive: true })
  const reqFile = join(inbox, `import-${Date.now()}.request`)
  const expires = Date.now() + 5 * 60 * 1000
  writeJsonAtomic(reqFile, {
    project: resolve(projectPath),
    packagePath: localPackagePaths[0],
    packagePaths: localPackagePaths,
    expires,
  })

  // Record in project import history right away so badge/counter updates smoothly
  recordProjectImportHistory(projectPath, itemId, localPackagePaths.map(p => basename(p)))

  // Poll briefly (up to 3.5s) in case Unity is already open and picks up the request
  const replyFile = `${reqFile}.reply`
  const deadline = Date.now() + 3500
  while (Date.now() < deadline) {
    if (existsSync(replyFile)) {
      const reply = readJsonFile<{ pid?: number, error?: string }>(replyFile, {})
      if (reply.error) {
        return { ok: false, importedFiles: localPackagePaths, unityPid: reply.pid, message: reply.error }
      }
      return {
        ok: true,
        importedFiles: localPackagePaths,
        unityPid: reply.pid,
        message: `Unity 已接收导入队列（${localPackagePaths.map(p => basename(p)).join(', ')}）`,
      }
    }
    await new Promise(r => setTimeout(r, 200))
  }

  return {
    ok: true,
    importedFiles: localPackagePaths,
    queuedForUnityOpen: true,
    message: `已将 ${localPackagePaths.length} 个 UnityPackage 加入工程导入队列，若 Unity 尚未打开请点击「启动 Unity」后将自动弹出导入框`,
  }
}

export async function extractArchivesIfNeeded(downloadedFiles: string[]): Promise<string[]> {
  const readyPackages: string[] = []
  for (const file of downloadedFiles) {
    const ext = extname(file).toLowerCase()
    if (ext === '.unitypackage') {
      readyPackages.push(file)
    }
    else if (ext === '.zip') {
      const extractDir = `${file}_unpacked`
      mkdirSync(extractDir, { recursive: true })
      try {
        await execFileAsync(
          'powershell',
          ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${file.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`],
          { timeout: 60_000, windowsHide: true },
        )
        const walk = [extractDir]
        while (walk.length > 0) {
          const cur = walk.shift()!
          for (const ent of readdirSync(cur, { withFileTypes: true })) {
            const p = join(cur, ent.name)
            if (ent.isDirectory()) walk.push(p)
            else if (ent.isFile() && ent.name.toLowerCase().endsWith('.unitypackage')) readyPackages.push(p)
          }
        }
      }
      catch {
        // Ignore non-zip or corrupted archive, caller sees readyPackages count
      }
    }
  }
  return readyPackages
}

export async function captureUnityWindow(projectName?: string): Promise<{
  ok: boolean
  dataUrl?: string
  windowTitle?: string
  error?: string
}> {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1280, height: 720 },
      fetchWindowIcons: false,
    })
    const needle = (projectName || '').toLowerCase()
    const match = sources.find(s =>
      s.name.toLowerCase().includes('unity') && (!needle || s.name.toLowerCase().includes(needle)),
    ) || sources.find(s => s.name.toLowerCase().includes('unity'))

    if (!match) {
      return { ok: false, error: '未检测到正在运行的 Unity 窗口，请先打开 Unity 工程后再捕获画面' }
    }
    const png = match.thumbnail.toPNG()
    return {
      ok: true,
      windowTitle: match.name,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
