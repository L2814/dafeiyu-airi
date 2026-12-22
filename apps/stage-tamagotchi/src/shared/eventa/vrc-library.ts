import { defineInvokeEventa } from '@moeru/eventa'

export type VrcLibraryServerMode = 'embedded' | 'remote'

export interface VrcLibraryConfig {
  libraryRoots: string[]
  serverMode: VrcLibraryServerMode
  remoteUrl: string
  username: string
  hasPassword: boolean
  activeUnityProjectPath: string
}

export interface VrcLibrarySaveConfigInput {
  libraryRoots?: string[]
  serverMode?: VrcLibraryServerMode
  remoteUrl?: string
  username?: string
  password?: string
  activeUnityProjectPath?: string
}

export interface VrcLibraryStatus {
  ready: boolean
  running: boolean
  mode: VrcLibraryServerMode
  serverUrl: string
  proxyUrl: string
  version: string
  proxyPort: number
  libraryRoots: string[]
  scanning: boolean
  scanText: string
  totalItems: number
  lastError?: string
}

export interface VrcTreeNode {
  name: string
  path: string
  count: number
  coverId?: string
  cover?: string
  children?: VrcTreeNode[]
}

export interface VrcAvatarFacet {
  name: string
  ja?: string
  count: number
  dir?: string
  coverId?: string
  cover?: string
}

export interface VrcAssetFile {
  n: string
  e: string
  s: number
}

export interface VrcAssetItem {
  id: string
  title: string
  customName?: string
  path: string
  category?: string
  model?: string
  avatar?: string
  cover?: string
  coverUrl?: string
  images?: string[]
  imageUrls?: string[]
  files?: VrcAssetFile[]
  favorite?: boolean
  booth?: string
  boothName?: string
  boothPurchase?: string
  author?: string
  shop?: string
  tags?: string[]
  added?: number
  updated?: number
  size?: number
  packagePreview?: string
  archiveCover?: boolean
  sameBody?: string[]
  imported?: boolean
}

export interface VrcAssetListQuery {
  dir?: string
  q?: string
  kind?: '' | 'fav' | 'dup' | 'untagged' | 'recent'
  sort?: 'new' | 'name' | 'size' | 'random'
  avatar?: string
  direct?: boolean
  limit?: number
  offset?: number
}

export interface VrcAssetListResult {
  ok: boolean
  total: number
  items: VrcAssetItem[]
  subdirs: VrcTreeNode[]
  tree?: VrcTreeNode
  avatars: VrcAvatarFacet[]
  importedIds: string[]
  error?: string
}

export interface VrcAssetDetailResult {
  ok: boolean
  item?: VrcAssetItem
  intros?: Array<{ source: string, text: string }>
  note?: string
  boothEnabled?: boolean
  error?: string
}

export interface VrcUnityPackageInfo {
  id: string
  version: string
}

export interface VrcUnityProject {
  name: string
  path: string
  unityVersion: string
  lastModified: number
  favorite: boolean
  hasVrcLibPlugin: boolean
  vrcLibVersion?: string
  vpmPackages: VrcUnityPackageInfo[]
  isActive: boolean
  isUnityRunning: boolean
  sceneCount: number
  hasModInfo: boolean
}

export interface VrcModRowInfo {
  label: string
  display: string
  rank: string
  next?: string
  tip?: string
}

export interface VrcModTexInfo {
  name: string
  path: string
  format: string
  width: number
  height: number
  mb: number
  usedBy: string[]
}

export interface VrcModMeshInfo {
  path: string
  tris: number
  skinned: boolean
  active: boolean
  slots: number
  verts: number
  blendShapes: number
}

export interface VrcModMatInfo {
  name: string
  path: string
  shader: string
  users: number
}

export interface VrcModParamInfo {
  name: string
  type: string
  synced: boolean
  saved: boolean
  def: number
}

export interface VrcModPhysBoneInfo {
  path: string
  root: string
  transforms: number
  colliders: number
}

export interface VrcModAvatarInfo {
  name: string
  noDescriptor: boolean
  fromSdk: boolean
  rank: string
  sizeX: number
  sizeY: number
  sizeZ: number
  viewX: number
  viewY: number
  viewZ: number
  hasView: boolean
  stats: VrcModRowInfo[]
  textures: VrcModTexInfo[]
  meshes: VrcModMeshInfo[]
  materials: VrcModMatInfo[]
  paramsAsset?: string
  menuAsset?: string
  parameters: VrcModParamInfo[]
  syncedBits: number
  menuControls: number
  physbones: VrcModPhysBoneInfo[]
  maComponents: number
}

export interface VrcModSceneInfo {
  path: string
  loaded: boolean
  active: boolean
}

export interface VrcModInfoSnapshot {
  ok: boolean
  projectPath: string
  playMode: boolean
  plugin?: string
  unity?: string
  scene?: string
  time?: number
  avatars: VrcModAvatarInfo[]
  scenes: VrcModSceneInfo[]
  sourceFile: 'modinfo-play.json' | 'modinfo.json' | 'static-scan'
  importsCount: number
  importedItemIds: string[]
  error?: string
}

export interface VrcAiDiagnosticIssue {
  kind: 'compile' | 'console' | 'scene' | string
  message: string
  stack: string
  file: string
  line: number
  object?: string
}

export interface VrcAiDiagnosticsResult {
  ok: boolean
  scan: string
  issues: VrcAiDiagnosticIssue[]
  error?: string
}

export interface VrcImportUnityInput {
  itemId: string
  projectPath: string
  fileNames?: string[]
}

export interface VrcImportUnityResult {
  ok: boolean
  importedFiles: string[]
  unityPid?: number
  queuedForUnityOpen?: boolean
  message: string
}

export interface VrcCreateUnityProjectInput {
  name: string
  parentDir?: string
  templateId?: 'avatars-2022.3.22f1' | 'avatars-2022.3.6f1' | 'avatars-2019.4.31f1' | 'worlds-2022.3.22f1'
  installPlugin?: boolean
}

export const vrcLibGetConfig = defineInvokeEventa<VrcLibraryConfig>('eventa:invoke:electron:vrc-library:get-config')
export const vrcLibSaveConfig = defineInvokeEventa<VrcLibraryConfig, VrcLibrarySaveConfigInput>('eventa:invoke:electron:vrc-library:save-config')
export const vrcLibPickFolder = defineInvokeEventa<{ canceled: boolean, path?: string }, { title?: string, defaultPath?: string } | undefined>('eventa:invoke:electron:vrc-library:pick-folder')

export const vrcLibStatus = defineInvokeEventa<VrcLibraryStatus>('eventa:invoke:electron:vrc-library:status')
export const vrcLibEnsureStarted = defineInvokeEventa<VrcLibraryStatus>('eventa:invoke:electron:vrc-library:ensure-started')
export const vrcLibRestart = defineInvokeEventa<VrcLibraryStatus>('eventa:invoke:electron:vrc-library:restart')
export const vrcLibRescan = defineInvokeEventa<{ ok: boolean, message: string }>('eventa:invoke:electron:vrc-library:rescan')

export const vrcLibListAssets = defineInvokeEventa<VrcAssetListResult, VrcAssetListQuery>('eventa:invoke:electron:vrc-library:list-assets')
export const vrcLibGetAssetDetail = defineInvokeEventa<VrcAssetDetailResult, { id: string }>('eventa:invoke:electron:vrc-library:get-asset-detail')
export const vrcLibToggleFavorite = defineInvokeEventa<{ ok: boolean, favorite: boolean, error?: string }, { id: string, favorite: boolean }>('eventa:invoke:electron:vrc-library:toggle-favorite')
export const vrcLibImportToUnity = defineInvokeEventa<VrcImportUnityResult, VrcImportUnityInput>('eventa:invoke:electron:vrc-library:import-to-unity')
export const vrcLibOpenExternalItem = defineInvokeEventa<{ ok: boolean }, { url?: string, path?: string }>('eventa:invoke:electron:vrc-library:open-external')

export const vrcLibListUnityProjects = defineInvokeEventa<{ ok: boolean, projects: VrcUnityProject[], defaultProjectDir: string, preferredUnity2022?: string, activeProjectPath: string, error?: string }>('eventa:invoke:electron:vrc-library:list-unity-projects')
export const vrcLibSetActiveUnityProject = defineInvokeEventa<{ ok: boolean, activeProjectPath: string }, { projectPath: string }>('eventa:invoke:electron:vrc-library:set-active-unity-project')
export const vrcLibCreateUnityProject = defineInvokeEventa<{ ok: boolean, projectPath?: string, message: string }, VrcCreateUnityProjectInput>('eventa:invoke:electron:vrc-library:create-unity-project')
export const vrcLibInstallPlugin = defineInvokeEventa<{ ok: boolean, message: string, version?: string }, { projectPath: string }>('eventa:invoke:electron:vrc-library:install-plugin')
export const vrcLibLaunchUnity = defineInvokeEventa<{ ok: boolean, message: string }, { projectPath: string, scene?: string }>('eventa:invoke:electron:vrc-library:launch-unity')
export const vrcLibInspectModInfo = defineInvokeEventa<VrcModInfoSnapshot, { projectPath: string, touchWatch?: boolean }>('eventa:invoke:electron:vrc-library:inspect-mod-info')
export const vrcLibSendUnityAction = defineInvokeEventa<{ ok: boolean, message: string }, { projectPath: string, action: 'openScene' | 'textureCleanup' | 'aiScan' | 'aiRefresh', scene?: string, id?: string }>('eventa:invoke:electron:vrc-library:send-unity-action')
export const vrcLibReadAiDiagnostics = defineInvokeEventa<VrcAiDiagnosticsResult, { projectPath: string, triggerScan?: boolean }>('eventa:invoke:electron:vrc-library:read-ai-diagnostics')
export const vrcLibVpmManage = defineInvokeEventa<{ ok: boolean, output: string }, { projectPath: string, action: 'resolve' | 'upgrade' | 'list' | 'install', packageId?: string, version?: string }>('eventa:invoke:electron:vrc-library:vpm-manage')
export const vrcLibCaptureUnityWindow = defineInvokeEventa<{ ok: boolean, dataUrl?: string, windowTitle?: string, error?: string }, { projectName?: string } | undefined>('eventa:invoke:electron:vrc-library:capture-unity-window')
