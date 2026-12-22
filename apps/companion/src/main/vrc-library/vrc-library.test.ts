import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  desktopCapturer: { getSources: vi.fn(async () => []) },
}))

import {
  loadStoredVrcConfig,
  normalizeRemoteUrl,
  normalizeRoots,
  saveStoredVrcConfig,
  toPublicVrcConfig,
} from './config'
import {
  transformProxyCompanionJs,
  transformProxyDesktopJs,
  transformProxyHtml,
} from './server-bridge'
import {
  createUnityProjectFromTemplate,
  inspectModInfo,
  installVrcLibPluginToProject,
  parseVccUserProjects,
  queueUnityPackageImport,
  readAiDiagnostics,
  sendUnityRequestAction,
} from './unity-bridge'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('vrc-library config & normalization', () => {
  it('deduplicates roots case-insensitively and normalizes remote URL', () => {
    expect(normalizeRoots(['E:\\改模用的素材\\', 'e:\\改模用的素材', ' ', 'D:/VRC/'])).toEqual([
      'E:\\改模用的素材',
      'D:\\VRC',
    ])
    expect(normalizeRemoteUrl('nas.local:18891///')).toBe('http://nas.local:18891')
    expect(normalizeRemoteUrl('https://vrc.example.com/')).toBe('https://vrc.example.com')
  })

  it('persists config atomically and masks passwords in public view', () => {
    const profileDir = makeTempDir('airi-vrc-cfg-')
    const init = loadStoredVrcConfig(profileDir)
    expect(init.embeddedPassword.length).toBeGreaterThanOrEqual(16)

    const saved = saveStoredVrcConfig({
      serverMode: 'remote',
      remoteUrl: 'http://192.168.1.50:18891/',
      username: 'alice',
      password: 'secret-pass',
      activeUnityProjectPath: 'E:\\Proj\\Milltina',
    }, profileDir)

    const pub = toPublicVrcConfig(saved)
    expect(pub).toEqual({
      libraryRoots: init.libraryRoots,
      serverMode: 'remote',
      remoteUrl: 'http://192.168.1.50:18891',
      username: 'alice',
      hasPassword: true,
      activeUnityProjectPath: 'E:\\Proj\\Milltina',
    })
  })
})

describe('vrc-library reverse proxy rewriters', () => {
  it('hides duplicate companion Live2D and injects AIRI embed script into HTML', () => {
    const html = '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head><body><main>ok</main></body></html>'
    const out = transformProxyHtml(html)
    expect(out).not.toContain('Content-Security-Policy')
    expect(out).toContain('#companion, .companion')
    expect(out).toContain("sessionStorage.setItem('vrc-desktop', '1')")
  })

  it('rewrites DESK_ORIGIN to AIRI loopback proxy bridge and neutralizes companion.js', () => {
    const src = "const DESK_ORIGIN = 'http://wails.localhost';\nconsole.log(DESK_ORIGIN);"
    expect(transformProxyDesktopJs(src)).toContain("const DESK_ORIGIN = window.location.origin + '/__airi_desk';")
    const stub = transformProxyCompanionJs()
    expect(stub).toContain('function bindCompanion(){}')
    expect(stub).not.toContain('Live2DCubismCore')
  })
})

describe('vrc-library Unity bridge & plugin integration', () => {
  it('parses mixed string/object userProjects from VCC settings.json with UTF-8 BOM', () => {
    const dir = makeTempDir('airi-vcc-')
    const settingsPath = join(dir, 'settings.json')
    writeFileSync(settingsPath, `\uFEFF${JSON.stringify({
      userProjects: [
        'E:\\Projects\\Milltina',
        'e:\\projects\\milltina',
        { path: 'E:\\Projects\\Shinano', favorite: true },
      ],
    })}`, 'utf8')

    const parsed = parseVccUserProjects(settingsPath)
    expect(parsed.projectEntries).toEqual([
      { path: 'E:\\Projects\\Milltina', favorite: false },
      { path: 'E:\\Projects\\Shinano', favorite: true },
    ])
  })

  it('creates template project, installs com.hazyshore.vrclib, writes import requests and reads modinfo/ai diagnostics', async () => {
    const ws = makeTempDir('airi-unity-')
    const projectsRoot = join(ws, 'Projects')
    mkdirSync(projectsRoot, { recursive: true })
    const settingsPath = join(ws, 'vcc-settings.json')
    writeFileSync(settingsPath, JSON.stringify({ defaultProjectPath: projectsRoot, userProjects: [] }), 'utf8')

    const created = createUnityProjectFromTemplate(
      { name: 'Milltina Test', templateId: 'avatars-2022.3.22f1', installPlugin: true },
      'E:\\airi\\apps\\companion\\resources\\vrc-library',
      settingsPath,
    )
    expect(created.ok).toBe(true)
    expect(created.projectPath).toBeTruthy()
    const proj = created.projectPath!

    expect(existsSync(join(proj, 'Packages', 'com.hazyshore.vrclib', 'package.json'))).toBe(true)
    const psText = readFileSync(join(proj, 'ProjectSettings', 'ProjectSettings.asset'), 'utf8')
    expect(psText).toContain('productName: Milltina Test')
    expect(psText).not.toContain('productGUID: 00000000000000000000000000000000')
    expect(psText).toMatch(/productGUID:\s*[0-9a-f]{32}/)

    // Explicitly verify re-install helper too
    const installed = installVrcLibPluginToProject(proj, 'E:\\airi\\apps\\companion\\resources\\vrc-library')
    expect(installed.ok).toBe(true)
    expect(installed.version).toBe('0.27.10')

    // Fallback static modinfo before Unity runs
    const staticInfo = inspectModInfo(proj, false)
    expect(staticInfo.ok).toBe(true)
    expect(staticInfo.sourceFile).toBe('static-scan')

    // Real modinfo.json + ai-issues.json from plugin
    const vrcLibDir = join(proj, 'Library', 'VrcLibrary')
    mkdirSync(vrcLibDir, { recursive: true })
    writeFileSync(join(vrcLibDir, 'modinfo.json'), JSON.stringify({
      playMode: false,
      plugin: '0.27.10',
      unity: '2022.3.22f1',
      scene: 'Main',
      avatars: [{ name: 'Milltina', rank: 'Poor', noDescriptor: false, fromSdk: true, sizeX: 0.6, sizeY: 1.45, sizeZ: 0.4, viewX: 0, viewY: 1.32, viewZ: 0.08, hasView: true, stats: [], textures: [], meshes: [], materials: [], parameters: [], syncedBits: 16, menuControls: 4, physbones: [], maComponents: 2 }],
      scenes: [{ path: 'Assets/Main.unity', loaded: true, active: true }],
    }), 'utf8')
    const liveInfo = inspectModInfo(proj, true)
    expect(liveInfo.sourceFile).toBe('modinfo.json')
    expect(liveInfo.avatars[0]?.name).toBe('Milltina')

    // Diagnostic request + read
    sendUnityRequestAction(proj, 'aiScan', { id: 'scan-1' })
    writeFileSync(join(vrcLibDir, 'ai-issues.json'), JSON.stringify({
      scan: 'scan-1',
      issues: [{ kind: 'scene', message: 'Missing script on Dress', stack: '', file: '', line: 0, object: 'Milltina/Dress' }],
    }), 'utf8')
    const diag = readAiDiagnostics(proj, false)
    expect(diag.issues).toHaveLength(1)
    expect(diag.issues[0]?.object).toBe('Milltina/Dress')

    // Queue PackageImportBridge.cs request (with fast reply simulation)
    const pkgFile = join(ws, 'Outfit.unitypackage')
    writeFileSync(pkgFile, 'dummy-pkg', 'utf8')
    const importPromise = queueUnityPackageImport(proj, 'item-42', [pkgFile])
    // Even without Unity writing reply, wait cleanly or verify request file + history written
    const hist = JSON.parse(readFileSync(join(vrcLibDir, 'history.json'), 'utf8'))
    expect(hist.imports[0].item).toBe('item-42')
    const res = await importPromise
    expect(res.ok).toBe(true)
    expect(res.queuedForUnityOpen).toBe(true)
  })
})
