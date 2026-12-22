import { basename } from 'node:path'
import { BrowserWindow, dialog, shell } from 'electron'
import type {
  VrcAssetListQuery,
  VrcCreateUnityProjectInput,
  VrcImportUnityInput,
  VrcLibrarySaveConfigInput,
} from '../../../../stage-tamagotchi/src/shared/eventa/vrc-library'
import {
  loadStoredVrcConfig,
  saveStoredVrcConfig,
  toPublicVrcConfig,
} from '../vrc-library/config'
import { VrcLibraryBridge } from '../vrc-library/server-bridge'
import {
  captureUnityWindow,
  createUnityProjectFromTemplate,
  extractArchivesIfNeeded,
  getProjectImportHistory,
  inspectModInfo,
  installVrcLibPluginToProject,
  launchUnityEditor,
  listUnityProjects,
  queueUnityPackageImport,
  readAiDiagnostics,
  runVpmCommand,
  sendUnityRequestAction,
} from '../vrc-library/unity-bridge'
import type { IpcApi } from './types'

let bridge: VrcLibraryBridge | null = null

function ensureBridge(): VrcLibraryBridge {
  if (!bridge) {
    bridge = new VrcLibraryBridge(
      () => loadStoredVrcConfig(),
      {
        getActiveProjectState: () => {
          const cfg = loadStoredVrcConfig()
          if (!cfg.activeUnityProjectPath) {
            return { current: null, exists: false }
          }
          const name = basename(cfg.activeUnityProjectPath)
          return {
            current: { name, path: cfg.activeUnityProjectPath, avatar: name },
            exists: true,
          }
        },
        getProjectImportHistory: (projectPath: string) => getProjectImportHistory(projectPath),
      },
    )
  }
  return bridge
}

export async function disposeVrcLibrary(): Promise<void> {
  if (!bridge) return
  const b = bridge
  bridge = null
  await b.dispose()
}

export function registerVrcLibrary(api: IpcApi): void {
  const getBridge = () => ensureBridge()

  api.on('eventa:invoke:electron:vrc-library:get-config', () => {
    return toPublicVrcConfig(loadStoredVrcConfig())
  })

  api.on('eventa:invoke:electron:vrc-library:save-config', async (payload: VrcLibrarySaveConfigInput) => {
    const next = saveStoredVrcConfig(payload || {})
    // Force restart if roots/mode/remote config changed
    if (
      payload?.libraryRoots !== undefined
      || payload?.serverMode !== undefined
      || payload?.remoteUrl !== undefined
      || payload?.username !== undefined
      || payload?.password !== undefined
    ) {
      await getBridge().ensureStarted(true)
    }
    return toPublicVrcConfig(next)
  })

  api.on('eventa:invoke:electron:vrc-library:pick-folder', async (payload?: { title?: string, defaultPath?: string }) => {
    const win = api.window() || BrowserWindow.getFocusedWindow()
    const result = await dialog.showOpenDialog(win ?? undefined as any, {
      title: payload?.title || '选择 VRC 素材目录或 Unity 工程文件夹',
      defaultPath: payload?.defaultPath,
      properties: ['openDirectory', 'dontAddToRecent'],
    })
    if (result.canceled || !result.filePaths[0]) {
      return { canceled: true }
    }
    return { canceled: false, path: result.filePaths[0] }
  })

  api.on('eventa:invoke:electron:vrc-library:status', async () => {
    return await getBridge().getStatus()
  })

  // Returns while the sidecar is still coming up (see ensureStartedInBackground); the renderer paints
  // its shell at once and polls `vrc-library:status` until `ready`.
  api.on('eventa:invoke:electron:vrc-library:ensure-started', async () => {
    return await getBridge().ensureStartedInBackground(false)
  })

  api.on('eventa:invoke:electron:vrc-library:restart', async () => {
    return await getBridge().ensureStarted(true)
  })

  api.on('eventa:invoke:electron:vrc-library:rescan', async () => {
    return await getBridge().rescan()
  })

  api.on('eventa:invoke:electron:vrc-library:list-assets', async (query: VrcAssetListQuery) => {
    return await getBridge().listAssets(query || {})
  })

  api.on('eventa:invoke:electron:vrc-library:get-asset-detail', async (payload: { id: string }) => {
    return await getBridge().getAssetDetail(payload?.id || '')
  })

  api.on('eventa:invoke:electron:vrc-library:toggle-favorite', async (payload: { id: string, favorite: boolean }) => {
    return await getBridge().toggleFavorite(payload?.id || '', Boolean(payload?.favorite))
  })

  api.on('eventa:invoke:electron:vrc-library:import-to-unity', async (payload: VrcImportUnityInput) => {
    const projectPath = payload?.projectPath || loadStoredVrcConfig().activeUnityProjectPath
    if (!projectPath) {
      return { ok: false, importedFiles: [], message: '请先在「Unity 工程」页选中一个当前改模工程' }
    }
    const b = getBridge()
    const detail = await b.getAssetDetail(payload.itemId)
    if (!detail.ok || !detail.item) {
      return { ok: false, importedFiles: [], message: detail.error || '读取素材信息失败' }
    }
    const candidateFiles = (detail.item.files || []).filter((f) => {
      if (payload.fileNames?.length) return payload.fileNames.includes(f.n)
      const lower = f.n.toLowerCase()
      return lower.endsWith('.unitypackage') || lower.endsWith('.zip')
    })
    if (candidateFiles.length === 0) {
      return { ok: false, importedFiles: [], message: '该素材下没有 .unitypackage 或 .zip 文件可供 Unity 导入' }
    }

    const downloaded: string[] = []
    for (const file of candidateFiles.slice(0, 6)) {
      downloaded.push(await b.downloadAssetFileToDisk(detail.item.id, file.n))
    }
    const unityPackages = await extractArchivesIfNeeded(downloaded)
    if (unityPackages.length === 0) {
      return { ok: false, importedFiles: downloaded, message: '未在下载文件或压缩包中找到 .unitypackage' }
    }
    return await queueUnityPackageImport(projectPath, detail.item.id, unityPackages)
  })

  api.on('eventa:invoke:electron:vrc-library:open-external', async (payload: { url?: string, path?: string }) => {
    if (payload?.url && /^https?:\/\//i.test(payload.url)) {
      await shell.openExternal(payload.url)
      return { ok: true }
    }
    if (payload?.path) {
      await shell.openPath(payload.path)
      return { ok: true }
    }
    return { ok: false }
  })

  api.on('eventa:invoke:electron:vrc-library:list-unity-projects', async () => {
    return await listUnityProjects(loadStoredVrcConfig())
  })

  api.on('eventa:invoke:electron:vrc-library:set-active-unity-project', (payload: { projectPath: string }) => {
    const next = saveStoredVrcConfig({ activeUnityProjectPath: payload?.projectPath || '' })
    return { ok: true, activeProjectPath: next.activeUnityProjectPath }
  })

  api.on('eventa:invoke:electron:vrc-library:create-unity-project', (payload: VrcCreateUnityProjectInput) => {
    const result = createUnityProjectFromTemplate(payload || { name: '' })
    if (result.ok && result.projectPath) {
      saveStoredVrcConfig({ activeUnityProjectPath: result.projectPath })
    }
    return result
  })

  api.on('eventa:invoke:electron:vrc-library:install-plugin', (payload: { projectPath: string }) => {
    return installVrcLibPluginToProject(payload?.projectPath || '')
  })

  api.on('eventa:invoke:electron:vrc-library:launch-unity', (payload: { projectPath: string, scene?: string }) => {
    return launchUnityEditor(payload?.projectPath || '', payload?.scene)
  })

  api.on('eventa:invoke:electron:vrc-library:inspect-mod-info', (payload: { projectPath: string, touchWatch?: boolean }) => {
    return inspectModInfo(payload?.projectPath || '', payload?.touchWatch !== false)
  })

  api.on('eventa:invoke:electron:vrc-library:send-unity-action', (payload: { projectPath: string, action: 'openScene' | 'textureCleanup' | 'aiScan' | 'aiRefresh', scene?: string, id?: string }) => {
    return sendUnityRequestAction(payload?.projectPath || '', payload.action, { scene: payload.scene, id: payload.id })
  })

  api.on('eventa:invoke:electron:vrc-library:read-ai-diagnostics', (payload: { projectPath: string, triggerScan?: boolean }) => {
    return readAiDiagnostics(payload?.projectPath || '', Boolean(payload?.triggerScan))
  })

  api.on('eventa:invoke:electron:vrc-library:vpm-manage', async (payload: { projectPath: string, action: 'resolve' | 'upgrade' | 'list' | 'install', packageId?: string, version?: string }) => {
    return await runVpmCommand(payload?.projectPath || '', payload.action, payload.packageId, payload.version)
  })

  api.on('eventa:invoke:electron:vrc-library:capture-unity-window', async (payload?: { projectName?: string }) => {
    return await captureUnityWindow(payload?.projectName)
  })
}
