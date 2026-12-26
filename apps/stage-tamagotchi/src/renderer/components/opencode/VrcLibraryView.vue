<script setup lang="ts">
import type { Live2DContext } from '@proj-airi/stage-ui-live2d'

import type {
  VrcAiDiagnosticIssue,
  VrcAssetDetailResult,
  VrcAssetItem,
  VrcAvatarFacet,
  VrcCreateUnityProjectInput,
  VrcLibraryConfig,
  VrcLibraryStatus,
  VrcModInfoSnapshot,
  VrcTreeNode,
  VrcUnityProject,
} from '../../../shared/eventa'
import type { TranscriptEntry } from './types'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

import vrcMascotChibiPng from '../../assets/brand/vrc-mascot-chibi.png'

import {
  vrcLibCaptureUnityWindow,
  vrcLibCreateUnityProject,
  vrcLibEnsureStarted,
  vrcLibGetAssetDetail,
  vrcLibGetConfig,
  vrcLibImportToUnity,
  vrcLibInspectModInfo,
  vrcLibInstallPlugin,
  vrcLibLaunchUnity,
  vrcLibListAssets,
  vrcLibListUnityProjects,
  vrcLibOpenExternalItem,
  vrcLibPickFolder,
  vrcLibReadAiDiagnostics,
  vrcLibRescan,
  vrcLibSaveConfig,
  vrcLibSendUnityAction,
  vrcLibSetActiveUnityProject,
  vrcLibStatus,
  vrcLibToggleFavorite,
  vrcLibVpmManage,
} from '../../../shared/eventa'
import VrcModWorkbenchView from './VrcModWorkbenchView.vue'

type SubTab = 'browse' | 'board' | 'store' | 'unity' | 'workbench' | 'tools'
type ProxyOpenTarget = 'board' | 'store' | 'sources' | 'partfind' | 'upload' | 'settings'

const props = defineProps<{
  live2d: Live2DContext
  entries: TranscriptEntry[]
  draft: string
  busy: boolean
  phaseLabel: string
  error?: string
}>()

const emit = defineEmits<{
  'update:draft': [string]
  'send': [string]
  'stop': []
}>()

const invokeGetConfig = useElectronEventaInvoke(vrcLibGetConfig)
const invokeSaveConfig = useElectronEventaInvoke(vrcLibSaveConfig)
const invokePickFolder = useElectronEventaInvoke(vrcLibPickFolder)
const invokeStatus = useElectronEventaInvoke(vrcLibStatus)
const invokeEnsureStarted = useElectronEventaInvoke(vrcLibEnsureStarted)
const invokeRescan = useElectronEventaInvoke(vrcLibRescan)
const invokeListAssets = useElectronEventaInvoke(vrcLibListAssets)
const invokeGetAssetDetail = useElectronEventaInvoke(vrcLibGetAssetDetail)
const invokeToggleFavorite = useElectronEventaInvoke(vrcLibToggleFavorite)
const invokeImportToUnity = useElectronEventaInvoke(vrcLibImportToUnity)
const invokeOpenExternal = useElectronEventaInvoke(vrcLibOpenExternalItem)
const invokeListUnityProjects = useElectronEventaInvoke(vrcLibListUnityProjects)
const invokeSetActiveUnityProject = useElectronEventaInvoke(vrcLibSetActiveUnityProject)
const invokeCreateUnityProject = useElectronEventaInvoke(vrcLibCreateUnityProject)
const invokeInstallPlugin = useElectronEventaInvoke(vrcLibInstallPlugin)
const invokeLaunchUnity = useElectronEventaInvoke(vrcLibLaunchUnity)
const invokeInspectModInfo = useElectronEventaInvoke(vrcLibInspectModInfo)
const invokeSendUnityAction = useElectronEventaInvoke(vrcLibSendUnityAction)
const invokeReadAiDiagnostics = useElectronEventaInvoke(vrcLibReadAiDiagnostics)
const invokeVpmManage = useElectronEventaInvoke(vrcLibVpmManage)
const invokeCaptureUnity = useElectronEventaInvoke(vrcLibCaptureUnityWindow)

const subTab = ref<SubTab>('browse')
const proxyToolTarget = ref<ProxyOpenTarget>('sources')
const status = ref<VrcLibraryStatus | null>(null)
const config = ref<VrcLibraryConfig | null>(null)

// Browse state
const searchQuery = ref('')
const selectedDir = ref('')
const selectedAvatar = ref('')
const favOnly = ref(false)
const assets = ref<VrcAssetItem[]>([])
const totalAssets = ref(0)
const treeRoot = ref<VrcTreeNode | undefined>(undefined)
const avatars = ref<VrcAvatarFacet[]>([])
const loadingAssets = ref(false)
const assetError = ref('')
const mascotSpeech = ref('已接入本地库，随时挑衣服换装~')
const mascotExpanded = ref(false)
const hideZeroCategories = ref(false)
const assetViewMode = ref<'grid' | 'list'>('grid')
const assetVisibleLimit = ref(24)
const searchInputRef = ref<HTMLInputElement | null>(null)
const selectedDetail = ref<VrcAssetDetailResult | null>(null)
const importingId = ref('')
const toastMsg = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined

const visibleTreeCategories = computed(() => {
  if (!hideZeroCategories.value)
    return flatTreeCategories.value
  return flatTreeCategories.value.filter(entry => entry.node.count > 0 || entry.node.path === selectedDir.value)
})

const visibleAssets = computed(() => assets.value.slice(0, assetVisibleLimit.value))

// Unity & Workbench state
const unityProjects = ref<VrcUnityProject[]>([])
const unitySearch = ref('')
const unityLoading = ref(false)
const modInfo = ref<VrcModInfoSnapshot | null>(null)
const diagnostics = ref<VrcAiDiagnosticIssue[]>([])
const unityPreviewUrl = ref('')
const unityWindowTitle = ref('')
const capturingUnity = ref(false)
const scanningDiag = ref(false)
const vpmOutput = ref('')
const showNewProjectModal = ref(false)
const newProjForm = ref<VrcCreateUnityProjectInput>({
  name: '',
  templateId: 'avatars-2022.3.22f1',
  installPlugin: true,
})

// Library Settings Modal state
const showConfigModal = ref(false)
const configDraft = ref({
  serverMode: 'embedded' as 'embedded' | 'remote',
  libraryRoots: [] as string[],
  remoteUrl: '',
  username: 'admin',
  password: '',
})
const savingConfig = ref(false)

let watchTimer: ReturnType<typeof setInterval> | undefined
let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined

watch(searchQuery, () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  searchDebounceTimer = setTimeout(() => {
    void loadAssets(true)
  }, 260)
})

function showToast(msg: string) {
  toastMsg.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastMsg.value = ''
  }, 4200)
}

const activeProject = computed(() =>
  unityProjects.value.find(p => p.isActive)
  || unityProjects.value.find(p => p.path.toLowerCase() === (config.value?.activeUnityProjectPath || '').toLowerCase())
  || null,
)

const filteredUnityProjects = computed(() => {
  const q = unitySearch.value.trim().toLowerCase()
  if (!q) return unityProjects.value
  return unityProjects.value.filter(p =>
    p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
  )
})

const flatTreeCategories = computed(() => {
  const root = treeRoot.value
  if (!root?.children) return [] as Array<{ node: VrcTreeNode, depth: number }>
  const top = root.children.length === 1 ? (root.children[0].children || []) : root.children
  const out: Array<{ node: VrcTreeNode, depth: number }> = []
  for (const node of top) {
    out.push({ node, depth: 0 })
    if (selectedDir.value && (selectedDir.value === node.path || selectedDir.value.startsWith(`${node.path}/`))) {
      for (const child of node.children || []) {
        out.push({ node: child, depth: 1 })
      }
    }
  }
  return out
})

const iframeSrc = computed(() => {
  const base = status.value?.proxyUrl
  if (!base) return ''
  let target: ProxyOpenTarget = proxyToolTarget.value
  if (subTab.value === 'board') target = 'board'
  else if (subTab.value === 'store') target = 'store'
  return `${base}/?airi_open=${target}#vrc-desktop`
})

function assetDisplayTitle(item: VrcAssetItem): string {
  return item.customName || item.boothName?.trim() || item.title
}

function isModelAsset(item: VrcAssetItem): boolean {
  return item.category === '本体' || (!item.model && /模型|avatar|本体|素体/i.test(item.category || ''))
}

async function refreshStatusAndConfig() {
  const [cfg, st] = await Promise.all([
    invokeGetConfig(),
    invokeEnsureStarted(),
  ])
  config.value = cfg
  status.value = st
}

async function loadAssets(resetOffset = true) {
  loadingAssets.value = true
  assetError.value = ''
  try {
    const res = await invokeListAssets({
      dir: selectedDir.value || undefined,
      q: searchQuery.value.trim() || undefined,
      kind: favOnly.value ? 'fav' : '',
      avatar: selectedAvatar.value || undefined,
      limit: 60,
      offset: resetOffset ? 0 : assets.value.length,
    })
    if (!res.ok) {
      assetError.value = res.error || status.value?.lastError || '加载素材列表失败'
      assets.value = []
      totalAssets.value = 0
      return
    }
    assets.value = res.items
    totalAssets.value = res.total
    treeRoot.value = res.tree
    avatars.value = res.avatars
    mascotSpeech.value = res.total > 0
      ? (searchQuery.value.trim() || selectedAvatar.value
          ? `已筛出 ${res.total} 件适配素材~`
          : `库内共 ${res.total} 件素材，点卡片即可导入~`)
      : '没有找到匹配素材，换个关键词试试？'
  }
  catch (err) {
    assetError.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    loadingAssets.value = false
  }
}

async function loadUnityProjects() {
  unityLoading.value = true
  try {
    const res = await invokeListUnityProjects()
    if (res.ok) {
      unityProjects.value = res.projects
      if (!config.value?.activeUnityProjectPath && res.projects[0]) {
        await selectUnityProject(res.projects[0].path)
      }
    }
  }
  finally {
    unityLoading.value = false
  }
}

async function selectUnityProject(projectPath: string) {
  await invokeSetActiveUnityProject({ projectPath })
  await refreshStatusAndConfig()
  await loadUnityProjects()
  await refreshWorkbenchData()
}

async function refreshWorkbenchData() {
  const target = activeProject.value?.path
  if (!target) {
    modInfo.value = null
    diagnostics.value = []
    return
  }
  const [info, diag] = await Promise.all([
    invokeInspectModInfo({ projectPath: target, touchWatch: subTab.value === 'workbench' }),
    invokeReadAiDiagnostics({ projectPath: target, triggerScan: false }),
  ])
  if (info.ok) modInfo.value = info
  if (diag.ok) diagnostics.value = diag.issues
}

async function handleRescan() {
  const res = await invokeRescan()
  showToast(res.message)
  setTimeout(() => {
    void refreshStatusAndConfig().then(() => loadAssets())
  }, 1000)
}

async function openAssetModal(item: VrcAssetItem) {
  selectedDetail.value = { ok: true, item }
  const detail = await invokeGetAssetDetail({ id: item.id })
  if (detail.ok && detail.item) {
    selectedDetail.value = detail
  }
}

async function handleToggleFavorite(item: VrcAssetItem, ev?: Event) {
  ev?.stopPropagation()
  const nextFav = !item.favorite
  const res = await invokeToggleFavorite({ id: item.id, favorite: nextFav })
  if (res.ok) {
    item.favorite = nextFav
    showToast(nextFav ? `已收藏「${assetDisplayTitle(item)}」` : `已取消收藏「${assetDisplayTitle(item)}」`)
  }
}

async function handleImportAsset(item: VrcAssetItem, fileNames?: string[]) {
  const proj = activeProject.value?.path
  if (!proj) {
    showToast('请先在「Unity 工程」页选择一个目标工程')
    subTab.value = 'unity'
    return
  }
  importingId.value = item.id
  mascotSpeech.value = `正在导入「${assetDisplayTitle(item)}」…`
  try {
    const res = await invokeImportToUnity({ itemId: item.id, projectPath: proj, fileNames })
    showToast(res.message)
    if (res.ok) {
      item.imported = true
      mascotSpeech.value = '导入队列已送到 Unity 啦！'
    }
  }
  finally {
    importingId.value = ''
  }
}

async function handleCreateUnityProject() {
  if (!newProjForm.value.name.trim()) return
  const res = await invokeCreateUnityProject(newProjForm.value)
  showToast(res.message)
  if (res.ok) {
    showNewProjectModal.value = false
    newProjForm.value.name = ''
    await refreshStatusAndConfig()
    await loadUnityProjects()
    await refreshWorkbenchData()
  }
}

async function handleCaptureUnity() {
  capturingUnity.value = true
  try {
    const res = await invokeCaptureUnity({ projectName: activeProject.value?.name })
    if (res.ok && res.dataUrl) {
      unityPreviewUrl.value = res.dataUrl
      unityWindowTitle.value = res.windowTitle || 'Unity Editor'
      showToast(`已捕获 ${unityWindowTitle.value}`)
    }
    else {
      showToast(res.error || '未能捕获 Unity 窗口')
    }
  }
  finally {
    capturingUnity.value = false
  }
}

async function handleTriggerAiScan() {
  const proj = activeProject.value?.path
  if (!proj) return
  scanningDiag.value = true
  try {
    const res = await invokeReadAiDiagnostics({ projectPath: proj, triggerScan: true })
    if (res.error) showToast(res.error)
    setTimeout(async () => {
      const updated = await invokeReadAiDiagnostics({ projectPath: proj, triggerScan: false })
      if (updated.ok) diagnostics.value = updated.issues
      scanningDiag.value = false
    }, 1500)
  }
  catch {
    scanningDiag.value = false
  }
}

function openSettingsModal() {
  configDraft.value = {
    serverMode: config.value?.serverMode || 'embedded',
    libraryRoots: [...(config.value?.libraryRoots || [])],
    remoteUrl: config.value?.remoteUrl || '',
    username: config.value?.username || 'admin',
    password: '',
  }
  showConfigModal.value = true
}

async function addLibraryRootFolder() {
  const picked = await invokePickFolder({ title: '选择本地 VRC 素材根目录（如 E:\\改模用的素材）' })
  if (!picked.canceled && picked.path) {
    if (!configDraft.value.libraryRoots.some(r => r.toLowerCase() === picked.path!.toLowerCase())) {
      configDraft.value.libraryRoots.push(picked.path)
    }
  }
}

async function saveLibraryConfig() {
  savingConfig.value = true
  try {
    await invokeSaveConfig({
      serverMode: configDraft.value.serverMode,
      libraryRoots: configDraft.value.libraryRoots,
      remoteUrl: configDraft.value.remoteUrl,
      username: configDraft.value.username,
      password: configDraft.value.password || undefined,
    })
    showConfigModal.value = false
    await refreshStatusAndConfig()
    await loadAssets()
    showToast('VRC 素材库配置已保存并生效')
  }
  finally {
    savingConfig.value = false
  }
}

function onGlobalKeyDown(ev: KeyboardEvent) {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k' && subTab.value === 'browse') {
    ev.preventDefault()
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
  }
}

function onIframeMessage(ev: MessageEvent) {
  if (ev.data?.type !== 'airi-vrc-import') return
  const payload = ev.data.payload
  const itemId = payload?.item?.id
  if (!itemId) return
  void invokeImportToUnity({
    itemId,
    projectPath: activeProject.value?.path || '',
  }).then((res) => {
    showToast(res.message)
  })
}

watch(subTab, (next) => {
  if (next === 'workbench') {
    void refreshWorkbenchData()
  }
  else if (next === 'unity' && unityProjects.value.length === 0) {
    void loadUnityProjects()
  }
})

watch([selectedDir, selectedAvatar, favOnly], () => {
  void loadAssets(true)
})

// The sidecar is a separate process that has to spawn, log in and answer its first scan. Waiting for
// that inside onMounted froze the whole tab before anything was painted, so startup is now fire-and-
// forget: the shell renders sync, the config comes from disk, and the list is requested once the
// sidecar answers. 12 s is well past the bridge's own 12 s spawn deadline.
const STARTUP_POLL_INTERVAL_MS = 400
const STARTUP_POLL_DEADLINE_MS = 15_000

let startupPollTimer: ReturnType<typeof setTimeout> | undefined
let unmounted = false

function waitForSidecarReady() {
  const deadline = Date.now() + STARTUP_POLL_DEADLINE_MS
  const tick = async () => {
    if (unmounted) return
    try {
      const st = await invokeStatus()
      status.value = st
      if (st?.ready) {
        await loadAssets()
        // The header names the active Unity project, which comes from the project list. Loading it
        // after the list keeps the click-to-list path free while still filling the header a moment
        // later; the Unity tab also loads it on first visit.
        setTimeout(() => {
          if (!unmounted && unityProjects.value.length === 0)
            void loadUnityProjects()
        }, 1200)
        return
      }
      if (st?.lastError && !st?.running) {
        // The sidecar never came up (missing library folder, busy port): show the reason instead of
        // polling for the whole deadline.
        assetError.value = st.lastError
        loadingAssets.value = false
        return
      }
    }
    catch {}
    if (Date.now() >= deadline) {
      assetError.value = status.value?.lastError || '素材库服务启动超时，请稍后在设置里重试'
      loadingAssets.value = false
      return
    }
    startupPollTimer = setTimeout(() => void tick(), STARTUP_POLL_INTERVAL_MS)
  }
  void tick()
}

// Cover art is the heaviest part of a 60-card result page: every card used to ask the browser to
// decode its image at once, in one burst that the user feels right after the list paints. A card now
// gets its `src` only when it comes within 320 px of the viewport, and is dropped right after.
const coverObserver = typeof IntersectionObserver === 'undefined'
  ? null
  : new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting)
        continue
      const el = entry.target as HTMLImageElement
      const src = el.dataset.coverSrc
      if (src && el.getAttribute('src') !== src)
        el.src = src
      coverObserver?.unobserve(el)
    }
  }, { rootMargin: '320px 0px' })

function applyLazyCover(el: HTMLImageElement, src?: string) {
  if (!src)
    return

  el.dataset.coverSrc = src
  // No `src` yet: the browser must not start the decode until the card is near the viewport.
  el.removeAttribute('src')
  if (coverObserver)
    coverObserver.observe(el)
  else
    el.src = src
}

const vLazyCover = {
  mounted(el: HTMLImageElement, binding: { value?: string }) {
    applyLazyCover(el, binding.value)
  },
  updated(el: HTMLImageElement, binding: { value?: string, oldValue?: string }) {
    if (binding.value === binding.oldValue)
      return
    coverObserver?.unobserve(el)
    applyLazyCover(el, binding.value)
  },
  unmounted(el: HTMLImageElement) {
    coverObserver?.unobserve(el)
  },
}

onMounted(() => {
  unmounted = false
  window.addEventListener('keydown', onGlobalKeyDown)
  window.addEventListener('message', onIframeMessage)
  watchTimer = setInterval(() => {
    if (subTab.value === 'workbench' && activeProject.value?.path) {
      void refreshWorkbenchData()
    }
  }, 3000)

  // Synchronous shell only: the skeleton, the sub tabs and the saved config are already local, so
  // the tab paints on this frame. Nothing here awaits the sidecar.
  loadingAssets.value = true
  void (async () => {
    try {
      config.value = await invokeGetConfig()
    }
    catch {}
    if (unmounted) return
    // `ensureStarted` now returns while the sidecar is still coming up; the poll below waits for it.
    try {
      status.value = await invokeEnsureStarted()
    }
    catch {}
    if (unmounted) return
    waitForSidecarReady()
  })()
})

onUnmounted(() => {
  unmounted = true
  window.removeEventListener('keydown', onGlobalKeyDown)
  window.removeEventListener('message', onIframeMessage)
  if (watchTimer) clearInterval(watchTimer)
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  if (toastTimer) clearTimeout(toastTimer)
  if (startupPollTimer) clearTimeout(startupPollTimer)
})
</script>

<template>
  <div data-airi-page="vrc-library" class="relative h-full min-h-0 w-full flex flex-1 flex-col overflow-hidden bg-[#f9fbfe] text-[#243b53]">
    <!-- Top Sub-Navigation Bar (unified calm sea-blue) -->
    <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#e1e9f4] bg-white px-4 py-2">
      <div class="flex flex-wrap items-center gap-1.5" role="tablist">
        <button
          v-for="tab in ([
            { id: 'browse', label: '素材浏览', icon: '🧸' },
            { id: 'board', label: '搭配图', icon: '👗' },
            { id: 'store', label: 'BOOTH商店', icon: '🛍️' },
            { id: 'unity', label: 'Unity工程', icon: '🧊' },
            { id: 'workbench', label: 'AI改模 & 捏脸', icon: '✨' },
            { id: 'tools', label: '高级工具', icon: '🧰' },
          ] as const)"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="subTab === tab.id"
          class="flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition"
          :class="subTab === tab.id
            ? 'bg-[#1d5fb8] text-white'
            : 'border border-[#d5e1f0] bg-white text-[#475569] hover:bg-[#f0f5fa] hover:text-[#1d5fb8]'"
          @click="subTab = tab.id"
        >
          <span>{{ tab.icon }}</span>
          <span>{{ tab.label }}</span>
        </button>
      </div>

      <!-- Right Status Chips (Mockup 2 Top-Right) -->
      <div class="flex items-center gap-2 text-xs">
        <button
          type="button"
          class="border border-slate-200/80 rounded-full bg-white/90 px-3 py-1 text-[11px] text-slate-600 transition hover:border-sky-300 hover:text-slate-900"
          @click="subTab = 'unity'"
        >
          当前工程: <span class="text-slate-800 font-semibold">{{ activeProject?.name || '未选工程' }}</span>
          <span v-if="activeProject" class="text-slate-400"> ({{ activeProject.unityVersion }})</span>
        </button>

        <span
          v-if="modInfo?.avatars?.[0]?.rank"
          class="border border-emerald-200 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] text-emerald-700 font-semibold"
        >
          SDK 性能: {{ modInfo.avatars[0].rank }}
        </span>

        <button
          v-if="activeProject"
          type="button"
          class="border border-slate-200/80 rounded-full bg-white/90 px-2.5 py-1 text-[11px] text-slate-600 hover:border-pink-200 hover:text-pink-600"
          @click="void invokeSendUnityAction({ projectPath: activeProject.path, action: 'textureCleanup' }).then(r => showToast(r.message))"
        >
          工程瘦身
        </button>

        <button
          type="button"
          class="border border-slate-200/80 rounded-full bg-white/90 px-2.5 py-1 text-[11px] text-slate-600 hover:border-sky-300 hover:text-sky-700"
          @click="openSettingsModal()"
        >
          ⚙ 库设置
        </button>
      </div>
    </div>

    <!-- Floating Toast -->
    <div
      v-if="toastMsg"
      class="pointer-events-none fixed left-1/2 top-24 z-50 border border-pink-200 rounded-full bg-white/95 px-4 py-1.5 text-xs text-slate-800 shadow-lg backdrop-blur-xl -translate-x-1/2"
    >
      {{ toastMsg }}
    </div>

    <!-- SUB-TAB 1: Native Pastel Library Browser (Mockup 1) -->
    <div v-if="subTab === 'browse'" class="relative min-h-0 flex flex-1 gap-3 overflow-hidden p-3">
      <!-- Left Category Sidebar (Mockup 1 Left) -->
      <aside class="w-56 flex shrink-0 flex-col overflow-hidden border border-white rounded-2xl bg-white/88 shadow-[0_8px_28px_rgba(148,163,184,0.12)] backdrop-blur-xl">
        <div class="flex-1 overflow-y-auto p-2.5 space-y-1">
          <button
            type="button"
            class="w-full flex items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium transition"
            :class="selectedDir === ''
              ? 'bg-sky-50 text-sky-700 font-semibold'
              : 'text-slate-700 hover:bg-slate-50'"
            @click="selectedDir = ''"
          >
            <span class="flex items-center gap-2"><span>📁</span> 全部分类</span>
            <span class="text-[11px] opacity-75">({{ treeRoot?.count ?? totalAssets }})</span>
          </button>

          <div class="mb-1 flex items-center justify-between px-2 py-1 text-[10.5px] text-slate-500">
            <span>分类目录</span>
            <button
              type="button"
              class="rounded px-1.5 py-0.5 text-[10px] transition"
              :class="hideZeroCategories ? 'bg-[#eaf2fc] text-[#1d5fb8] font-medium' : 'hover:bg-[#f0f5fa] text-slate-500'"
              @click="hideZeroCategories = !hideZeroCategories"
            >
              {{ hideZeroCategories ? '已隐藏0件' : '隐藏0件' }}
            </button>
          </div>

          <button
            v-for="entry in visibleTreeCategories"
            :key="entry.node.path"
            type="button"
            class="w-full flex items-center justify-between rounded-xl px-3 py-1.5 text-left text-xs transition"
            :style="{ paddingLeft: `${12 + entry.depth * 14}px` }"
            :class="[
              selectedDir === entry.node.path
                ? 'bg-[#eaf2fc] text-[#1d5fb8] font-semibold'
                : 'text-slate-600 hover:bg-[#f5f8fd]',
              entry.node.count === 0 ? 'opacity-50' : '',
            ]"
            @click="selectedDir = entry.node.path; assetVisibleLimit = 24"
          >
            <span class="flex min-w-0 items-center gap-2">
              <span>📂</span>
              <span class="truncate">{{ entry.node.name }}</span>
            </span>
            <span class="shrink-0 text-[10px] text-slate-400">{{ entry.node.count }}</span>
          </button>
        </div>

        <!-- Bottom Library Ready Chip (Mockup 1 Bottom-Left) -->
        <div class="border-t border-slate-100 p-2.5">
          <button
            type="button"
            class="w-full flex items-center justify-between border border-slate-100 rounded-xl bg-slate-50/90 px-3 py-2 text-xs text-slate-700 transition hover:border-sky-200 hover:bg-sky-50/60"
            @click="openSettingsModal()"
          >
            <span class="flex items-center gap-2">
              <span>📁</span>
              <span class="font-medium">{{ status?.ready ? (status.mode === 'remote' ? '远程库已就绪' : '本地库已就绪') : '未配置素材库' }}</span>
            </span>
            <span
              class="h-2.5 w-2.5 rounded-full"
              :class="status?.ready ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]' : 'bg-amber-400'"
            />
          </button>
        </div>
      </aside>

      <!-- Main Search & Asset Grid (Mockup 1 Center) -->
      <main class="relative min-w-0 flex flex-1 flex-col gap-3 overflow-hidden">
        <!-- Search & Filters Row -->
        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <div class="relative min-w-60 flex-1">
            <span class="pointer-events-none absolute left-3.5 top-1/2 text-slate-400 -translate-y-1/2">🔍</span>
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              type="text"
              class="h-9 w-full border border-white rounded-full bg-white/95 pl-9 pr-4 text-xs text-slate-800 shadow-[0_4px_16px_rgba(148,163,184,0.1)] outline-none focus:border-sky-300 placeholder-slate-400"
              placeholder="Ctrl+K 搜索素材 / 分类 / BOOTH..."
              @keydown.enter.prevent="void loadAssets(true)"
            >
          </div>

          <select
            v-model="selectedAvatar"
            class="h-9 border border-white rounded-full bg-white/95 px-3.5 text-xs text-slate-700 shadow-[0_4px_16px_rgba(148,163,184,0.1)] outline-none focus:border-sky-300"
          >
            <option value="">
              适配模型 (全部)
            </option>
            <option v-for="av in avatars" :key="av.name" :value="av.name">
              {{ av.name }} ({{ av.count }})
            </option>
          </select>

          <button
            type="button"
            class="h-9 border rounded-full px-3.5 text-xs font-medium shadow-[0_4px_16px_rgba(148,163,184,0.1)] transition"
            :class="favOnly
              ? 'border-pink-300 bg-pink-50 text-pink-700'
              : 'border-white bg-white/95 text-slate-700 hover:border-pink-200'"
            @click="favOnly = !favOnly"
          >
            ★ 收藏
          </button>

          <button
            type="button"
            class="h-9 border rounded-full px-3 text-xs font-medium transition"
            :class="assetViewMode === 'list' ? 'border-[#1d5fb8] bg-[#eaf2fc] text-[#1d5fb8]' : 'border-[#d5e1f0] bg-white text-slate-600 hover:bg-[#f0f5fa]'"
            @click="assetViewMode = assetViewMode === 'grid' ? 'list' : 'grid'"
          >
            {{ assetViewMode === 'grid' ? '☰ 列表' : '⊞ 网格' }}
          </button>

          <button
            type="button"
            class="h-9 border border-white rounded-full bg-white/95 px-3.5 text-xs text-slate-700 font-medium shadow-[0_4px_16px_rgba(148,163,184,0.1)] hover:border-sky-200 hover:text-sky-700"
            @click="handleRescan()"
          >
            ⟳ 同步状态
          </button>
        </div>

        <!-- Asset Cards Grid / Compact List -->
        <div class="flex-1 overflow-y-auto pb-16 pr-1">
          <div v-if="assetError" class="mb-3 border border-amber-200 rounded-2xl bg-amber-50/90 p-4 text-xs text-amber-800">
            <div class="font-semibold">
              {{ assetError }}
            </div>
            <button
              type="button"
              class="mt-2 rounded-full bg-amber-500 px-3 py-1 text-[11px] text-white font-medium"
              @click="openSettingsModal()"
            >
              配置素材目录 / NAS 地址
            </button>
          </div>

          <div v-if="loadingAssets" class="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-4">
            <div
              v-for="idx in 8"
              :key="idx"
              class="h-64 animate-pulse border border-white rounded-2xl bg-white/75 p-3"
            />
          </div>

          <div v-else-if="assets.length === 0" class="flex h-64 flex-col items-center justify-center border border-white rounded-2xl bg-white/80 text-xs text-slate-400">
            <div>当前筛选条件下暂无素材</div>
            <button
              type="button"
              class="mt-2 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-sky-600"
              @click="selectedDir = ''; selectedAvatar = ''; searchQuery = ''; favOnly = false; void loadAssets(true)"
            >
              重置筛选条件
            </button>
          </div>

          <div
            v-else
            :class="assetViewMode === 'list' ? 'flex flex-col gap-2' : 'grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-4'"
          >
            <div
              v-for="item in visibleAssets"
              :key="item.id"
              class="group flex cursor-pointer overflow-hidden border border-[#d5e1f0] rounded-[10px] bg-white p-2.5 transition hover:border-[#8ab4ea]"
              :class="assetViewMode === 'list' ? 'flex-row items-center gap-3' : 'flex-col'"
              @click="void openAssetModal(item)"
            >
              <!-- Cover Artwork (compact when no cover, generous when cover exists) -->
              <div
                class="relative overflow-hidden rounded-lg bg-[#f4f7fb]"
                :class="assetViewMode === 'list'
                  ? 'h-12 w-16 shrink-0'
                  : (item.coverUrl ? 'aspect-[4/3] w-full' : 'h-20 w-full')"
              >
                <img
                  v-if="item.coverUrl"
                  v-lazy-cover="item.coverUrl"
                  :alt="assetDisplayTitle(item)"
                  loading="lazy"
                  decoding="async"
                  class="h-full w-full object-cover transition duration-300 group-hover:scale-103"
                >
                <div v-else class="flex h-full w-full flex-col items-center justify-center text-slate-300">
                  <span class="text-3xl">📦</span>
                  <span class="mt-1 text-[10px]">无封面预览</span>
                </div>

                <!-- Left Top Badge -->
                <span
                  v-if="item.imported"
                  class="absolute left-2 top-2 rounded-full bg-emerald-500/90 px-2 py-0.5 text-[10px] text-white font-semibold shadow-2xs"
                >
                  已导入
                </span>
                <span
                  v-else-if="item.boothPurchase"
                  class="absolute left-2 top-2 rounded-full bg-emerald-100/95 px-2 py-0.5 text-[10px] text-emerald-700 font-semibold"
                >
                  已购
                </span>
                <span
                  v-else-if="item.model || item.avatar"
                  class="absolute left-2 top-2 rounded-full bg-sky-100/95 px-2 py-0.5 text-[10px] text-sky-700 font-semibold"
                >
                  适配
                </span>

                <!-- Favorite Button -->
                <button
                  type="button"
                  class="absolute right-2 top-2 h-6 w-6 flex items-center justify-center rounded-full bg-white/90 text-xs shadow-xs transition hover:scale-110"
                  :class="item.favorite ? 'text-amber-400' : 'text-slate-300 hover:text-amber-400'"
                  @click="handleToggleFavorite(item, $event)"
                >
                  ★
                </button>
              </div>

              <!-- Title + Chips -->
              <div class="mt-2.5 flex flex-1 flex-col justify-between gap-2 px-0.5">
                <div>
                  <div class="line-clamp-2 text-xs text-slate-800 font-semibold leading-snug" :title="item.title">
                    {{ assetDisplayTitle(item) }}
                  </div>
                  <div class="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                    <span v-if="item.category" class="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{{ item.category }}</span>
                    <span v-if="item.model" class="rounded bg-sky-50 px-1.5 py-0.5 text-sky-600">{{ item.model }}</span>
                  </div>
                </div>

                <!-- Action Buttons matching Mockup 1 Card 1 -->
                <div class="flex items-center gap-1.5 pt-1" @click.stop>
                  <button
                    type="button"
                    class="flex-1 border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-2.5 py-1 text-[11px] text-[#1d5fb8] font-semibold transition hover:border-[#8ab4ea] hover:bg-[#eaf2fc] disabled:opacity-50"
                    :disabled="importingId === item.id"
                    @click="void handleImportAsset(item)"
                  >
                    {{ importingId === item.id ? '导入中…' : (isModelAsset(item) ? '用它改模' : '导入工程') }}
                  </button>
                  <button
                    v-if="item.booth"
                    type="button"
                    class="border border-slate-200 rounded-lg bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:border-sky-300 hover:text-sky-700"
                    @click="void invokeOpenExternal({ url: `https://booth.pm/ja/items/${item.booth}` })"
                  >
                    在BOOTH查看
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="visibleAssets.length < assets.length" class="mt-3 flex justify-center">
            <button
              type="button"
              class="border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-4 py-1.5 text-xs text-[#1d5fb8] font-medium hover:bg-[#eaf2fc]"
              @click="assetVisibleLimit += 24"
            >
              加载更多素材（已显示 {{ visibleAssets.length }} / {{ assets.length }}）
            </button>
          </div>
        </div>

        <!-- Compact non-blocking Mascot Tip Pill (expands only on click) -->
        <div class="pointer-events-auto absolute bottom-2 right-2 z-20 overflow-hidden border border-[#d5e1f0] bg-white/96 shadow-sm" :class="mascotExpanded ? 'w-44 rounded-2xl' : 'rounded-full'">
          <button
            type="button"
            class="w-full flex items-center justify-between gap-2 px-3 py-1 text-[11px] text-[#365070] font-medium hover:bg-[#f0f5fa]"
            @click="mascotExpanded = !mascotExpanded"
          >
            <span>🐟 {{ totalAssets }} 件素材</span>
            <span class="text-[10px] opacity-75">{{ mascotExpanded ? '收起 ×' : '提示 ▴' }}</span>
          </button>
          <template v-if="mascotExpanded">
            <div class="mx-2.5 mt-1.5 rounded-xl bg-sky-50/90 px-2.5 py-1 text-center text-[10px] text-sky-800 font-medium">
              {{ mascotSpeech }}
            </div>
            <div class="h-44 w-full flex items-center justify-center p-1.5">
              <img
                :src="vrcMascotChibiPng"
                alt="大肥鱼小姐"
                class="h-full w-full object-contain"
              >
            </div>
          </template>
        </div>
      </main>
    </div>

    <!-- SUB-TAB 2/3/6: Proxied vrc-library Web Panels (Pairing Board / BOOTH Store / Advanced Tools, Duplicate Mascot Stripped) -->
    <div v-else-if="subTab === 'board' || subTab === 'store' || subTab === 'tools'" class="min-h-0 flex flex-1 flex-col overflow-hidden p-3">
      <div v-if="subTab === 'tools'" class="mb-2 flex shrink-0 items-center gap-2">
        <button
          v-for="tool in ([
            { id: 'sources', label: '来源自动补全' },
            { id: 'partfind', label: '部件高精度检索' },
            { id: 'upload', label: '上传 / 整理向导' },
            { id: 'settings', label: '服务端完整设置' },
          ] as const)"
          :key="tool.id"
          type="button"
          class="rounded-full px-3 py-1 text-xs font-medium transition"
          :class="proxyToolTarget === tool.id
            ? 'bg-pink-500 text-white shadow-2xs'
            : 'border border-slate-200 bg-white text-slate-600 hover:border-pink-200'"
          @click="proxyToolTarget = tool.id"
        >
          {{ tool.label }}
        </button>
      </div>

      <div class="relative min-h-0 flex-1 overflow-hidden border border-white rounded-2xl bg-white shadow-[0_8px_28px_rgba(148,163,184,0.12)]">
        <iframe
          v-if="iframeSrc"
          :key="iframeSrc"
          :src="iframeSrc"
          class="h-full w-full border-0"
          title="VRC 素材库内嵌视图"
        />
        <div v-else class="flex h-full flex-col items-center justify-center gap-2 text-xs text-slate-400">
          <span>素材库本地代理尚未启动，请先在「⚙ 库设置」添加素材目录或连接远程 NAS。</span>
          <button
            type="button"
            class="rounded-full bg-sky-500 px-4 py-1.5 text-white font-medium"
            @click="openSettingsModal()"
          >
            打开库设置
          </button>
        </div>
      </div>
    </div>

    <!-- SUB-TAB 4: Unity Projects + VPM + Plugin Manager -->
    <div v-else-if="subTab === 'unity'" class="min-h-0 flex flex-1 flex-col gap-3 overflow-hidden p-4">
      <div class="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <input
            v-model="unitySearch"
            type="text"
            class="h-9 w-72 border border-white rounded-full bg-white/95 px-4 text-xs shadow-xs outline-none focus:border-sky-300"
            placeholder="过滤本机 VCC / ALCOM Unity 工程…"
          >
          <button
            type="button"
            class="h-9 border border-white rounded-full bg-white/95 px-3.5 text-xs text-slate-600 shadow-xs hover:text-sky-700"
            @click="void loadUnityProjects()"
          >
            {{ unityLoading ? '扫描中…' : '刷新工程' }}
          </button>
        </div>
        <button
          type="button"
          class="h-9 rounded-full bg-gradient-to-r from-pink-400 to-sky-400 px-4 text-xs text-white font-semibold shadow-sm"
          @click="showNewProjectModal = true"
        >
          + 新建改模工程 (ALCOM 模板)
        </button>
      </div>

      <div v-if="vpmOutput" class="shrink-0 border border-sky-200 rounded-xl bg-sky-50/85 p-3 text-[11px] text-slate-700">
        <div class="mb-1 flex items-center justify-between font-semibold">
          <span>vrc-get 输出</span>
          <button type="button" class="text-slate-400 hover:text-slate-700" @click="vpmOutput = ''">
            关闭
          </button>
        </div>
        <pre class="max-h-24 overflow-y-auto whitespace-pre-wrap font-mono text-[10px]">{{ vpmOutput }}</pre>
      </div>

      <div class="grid grid-cols-1 gap-3 overflow-y-auto pb-4 lg:grid-cols-2 xl:grid-cols-3">
        <div
          v-for="proj in filteredUnityProjects"
          :key="proj.path"
          class="flex flex-col justify-between gap-2.5 border rounded-2xl bg-white/95 p-3.5 shadow-[0_6px_20px_rgba(148,163,184,0.1)] transition"
          :class="proj.isActive ? 'border-sky-300 ring-2 ring-sky-100' : 'border-white hover:border-pink-200'"
        >
          <div>
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-sm text-slate-800 font-semibold">
                  {{ proj.name }}
                </div>
                <div class="mt-0.5 truncate text-[10px] text-slate-400" :title="proj.path">
                  {{ proj.path }}
                </div>
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <span v-if="proj.isUnityRunning" class="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] text-emerald-700 font-semibold">
                  Unity 运行中
                </span>
                <span class="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">
                  {{ proj.unityVersion }}
                </span>
              </div>
            </div>

            <div class="mt-2 flex flex-wrap gap-1">
              <span
                class="rounded-full px-2 py-0.5 text-[10px]"
                :class="proj.hasVrcLibPlugin ? 'bg-pink-50 text-pink-700' : 'bg-amber-50 text-amber-700'"
              >
                {{ proj.hasVrcLibPlugin ? `改模插件 v${proj.vrcLibVersion || '0.27.10'}` : '未安装改模插件' }}
              </span>
              <span
                v-for="pkg in proj.vpmPackages.slice(0, 3)"
                :key="pkg.id"
                class="rounded-full bg-slate-50 px-2 py-0.5 text-[10px] text-slate-500"
              >
                {{ pkg.id.split('.').pop() }} {{ pkg.version }}
              </span>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 text-[11px]">
            <button
              type="button"
              class="rounded-full px-3 py-1 font-medium transition"
              :class="proj.isActive
                ? 'bg-sky-500 text-white'
                : 'border border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100'"
              @click="void selectUnityProject(proj.path)"
            >
              {{ proj.isActive ? '✓ 当前工程' : '设为当前' }}
            </button>

            <button
              type="button"
              class="border border-slate-200 rounded-full bg-white px-2.5 py-1 text-slate-700 hover:border-sky-300"
              @click="void invokeLaunchUnity({ projectPath: proj.path }).then(r => showToast(r.message))"
            >
              启动 Unity
            </button>

            <button
              v-if="!proj.hasVrcLibPlugin"
              type="button"
              class="border border-pink-200 rounded-full bg-pink-50 px-2.5 py-1 text-pink-700 hover:bg-pink-100"
              @click="void invokeInstallPlugin({ projectPath: proj.path }).then(r => { showToast(r.message); void loadUnityProjects() })"
            >
              安装插件
            </button>

            <button
              type="button"
              class="border border-slate-200 rounded-full bg-white px-2.5 py-1 text-slate-600 hover:border-sky-300"
              @click="void invokeVpmManage({ projectPath: proj.path, action: 'resolve' }).then(r => { vpmOutput = r.output; showToast(r.ok ? 'VPM Resolve 完成' : 'VPM Resolve 失败') })"
            >
              VPM Resolve
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- SUB-TAB 5: 3-Pane AI Modding & BlendShape Workbench (Mockup 2) -->
    <VrcModWorkbenchView
      v-else-if="subTab === 'workbench'"
      :live2d="live2d"
      :active-project="activeProject"
      :mod-info="modInfo"
      :diagnostics="diagnostics"
      :unity-preview-url="unityPreviewUrl"
      :unity-window-title="unityWindowTitle"
      :capturing-unity="capturingUnity"
      :scanning-diag="scanningDiag"
      :entries="entries"
      :draft="draft"
      :busy="busy"
      :phase-label="phaseLabel"
      :error="error"
      @update:draft="emit('update:draft', $event)"
      @send="emit('send', $event)"
      @stop="emit('stop')"
      @capture-unity="void handleCaptureUnity()"
      @trigger-ai-scan="void handleTriggerAiScan()"
      @trigger-texture-cleanup="activeProject && void invokeSendUnityAction({ projectPath: activeProject.path, action: 'textureCleanup' }).then(r => showToast(r.message))"
      @open-scene="activeProject && void invokeSendUnityAction({ projectPath: activeProject.path, action: 'openScene', scene: $event }).then(r => showToast(r.message))"
      @open-unity-tab="subTab = 'unity'"
      @refresh-mod-info="void refreshWorkbenchData()"
      @export-asset-board="subTab = 'board'"
    />

    <!-- Asset Detail Modal -->
    <div
      v-if="selectedDetail?.item"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-6 backdrop-blur-xs"
      @click.self="selectedDetail = null"
    >
      <div class="max-h-[85vh] max-w-3xl w-full flex flex-col overflow-hidden border border-white rounded-3xl bg-white shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <div class="min-w-0">
            <h3 class="truncate text-sm text-slate-900 font-semibold">
              {{ assetDisplayTitle(selectedDetail.item) }}
            </h3>
            <p class="truncate text-[11px] text-slate-400">
              {{ selectedDetail.item.path }}
            </p>
          </div>
          <button
            type="button"
            class="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600 hover:bg-slate-200"
            @click="selectedDetail = null"
          >
            关闭
          </button>
        </div>

        <div class="flex-1 overflow-y-auto p-5 space-y-4">
          <div v-if="selectedDetail.item.imageUrls?.length" class="grid grid-cols-3 gap-2">
            <img
              v-for="(imgUrl, i) in selectedDetail.item.imageUrls.slice(0, 6)"
              :key="i"
              :src="imgUrl"
              class="h-32 w-full rounded-xl object-cover shadow-2xs"
            >
          </div>

          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="rounded-full bg-gradient-to-r from-pink-400 to-sky-400 px-4 py-1.5 text-xs text-white font-semibold shadow-sm"
              @click="void handleImportAsset(selectedDetail.item)"
            >
              导入到当前工程 ({{ activeProject?.name || '选工程' }})
            </button>
            <button
              type="button"
              class="border border-sky-200 rounded-full bg-sky-50 px-4 py-1.5 text-xs text-sky-700 font-medium"
              @click="subTab = 'workbench'; selectedDetail = null; emit('send', `请分析我刚看中的 VRC 素材「${assetDisplayTitle(selectedDetail.item)}」(分类:${selectedDetail.item.category || ''}, 适配:${selectedDetail.item.model || '多素体'}), 当前工程是「${activeProject?.name || '未选'}」，帮我规划装配和改模注意事项。`)"
            >
              🤖 让大肥鱼分析配装
            </button>
            <button
              v-if="selectedDetail.item.booth"
              type="button"
              class="border border-slate-200 rounded-full bg-white px-4 py-1.5 text-xs text-slate-700"
              @click="void invokeOpenExternal({ url: `https://booth.pm/ja/items/${selectedDetail.item.booth}` })"
            >
              打开 BOOTH 原页 ↗
            </button>
          </div>

          <div v-if="selectedDetail.item.files?.length" class="border border-slate-100 rounded-2xl bg-slate-50/70 p-3">
            <div class="mb-2 text-xs text-slate-700 font-semibold">
              包含文件 ({{ selectedDetail.item.files.length }})
            </div>
            <div class="space-y-1.5">
              <div
                v-for="f in selectedDetail.item.files"
                :key="f.n"
                class="flex items-center justify-between border border-white rounded-xl bg-white px-3 py-1.5 text-xs"
              >
                <span class="truncate text-slate-700">{{ f.n }}</span>
                <button
                  v-if="/\.(unitypackage|zip)$/i.test(f.n)"
                  type="button"
                  class="shrink-0 rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] text-sky-700 font-medium hover:bg-sky-100"
                  @click="void handleImportAsset(selectedDetail.item, [f.n])"
                >
                  仅导此包
                </button>
              </div>
            </div>
          </div>

          <div v-if="selectedDetail.intros?.length" class="border border-slate-100 rounded-2xl bg-slate-50/60 p-3.5 text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">
            {{ selectedDetail.intros[0].text }}
          </div>
        </div>
      </div>
    </div>

    <!-- Library Config Modal -->
    <div
      v-if="showConfigModal"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-6 backdrop-blur-xs"
      @click.self="showConfigModal = false"
    >
      <div class="max-w-lg w-full border border-white rounded-3xl bg-white p-5 shadow-2xl space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="text-sm text-slate-900 font-semibold">
            VRC 素材库连接设置
          </h3>
          <button type="button" class="text-xs text-slate-400 hover:text-slate-700" @click="showConfigModal = false">
            关闭
          </button>
        </div>

        <div class="flex gap-2">
          <button
            type="button"
            class="flex-1 rounded-xl border py-2 text-xs font-medium"
            :class="configDraft.serverMode === 'embedded' ? 'border-sky-400 bg-sky-50 text-sky-700' : 'border-slate-200 text-slate-600'"
            @click="configDraft.serverMode = 'embedded'"
          >
            本机内置引擎 (推荐)
          </button>
          <button
            type="button"
            class="flex-1 rounded-xl border py-2 text-xs font-medium"
            :class="configDraft.serverMode === 'remote' ? 'border-pink-400 bg-pink-50 text-pink-700' : 'border-slate-200 text-slate-600'"
            @click="configDraft.serverMode = 'remote'"
          >
            远程 NAS 素材库
          </button>
        </div>

        <div v-if="configDraft.serverMode === 'embedded'" class="space-y-2">
          <div class="flex items-center justify-between text-xs text-slate-700 font-medium">
            <span>本地素材库根目录</span>
            <button type="button" class="rounded-lg bg-sky-50 px-2.5 py-1 text-[11px] text-sky-700" @click="void addLibraryRootFolder()">
              + 选择文件夹
            </button>
          </div>
          <div v-for="(root, idx) in configDraft.libraryRoots" :key="root" class="flex items-center justify-between border border-slate-200 rounded-xl px-3 py-1.5 text-xs">
            <span class="truncate text-slate-700">{{ root }}</span>
            <button type="button" class="text-rose-500 hover:underline" @click="configDraft.libraryRoots.splice(idx, 1)">
              移除
            </button>
          </div>
        </div>

        <div v-else class="space-y-2.5 text-xs">
          <input
            v-model="configDraft.remoteUrl"
            type="text"
            class="h-9 w-full border border-slate-200 rounded-xl px-3 outline-none focus:border-sky-300"
            placeholder="例如 http://192.168.1.50:18891"
          >
          <div class="grid grid-cols-2 gap-2">
            <input v-model="configDraft.username" type="text" class="h-9 border border-slate-200 rounded-xl px-3 outline-none" placeholder="账号">
            <input v-model="configDraft.password" type="password" class="h-9 border border-slate-200 rounded-xl px-3 outline-none" placeholder="密码 (留空保持不变)">
          </div>
        </div>

        <div class="flex justify-end gap-2 border-t border-slate-100 pt-3">
          <button type="button" class="border border-slate-200 rounded-full px-4 py-1.5 text-xs text-slate-600" @click="showConfigModal = false">
            取消
          </button>
          <button
            type="button"
            class="rounded-full bg-gradient-to-r from-pink-400 to-sky-400 px-5 py-1.5 text-xs text-white font-semibold"
            :disabled="savingConfig"
            @click="void saveLibraryConfig()"
          >
            {{ savingConfig ? '保存中…' : '保存并启动' }}
          </button>
        </div>
      </div>
    </div>

    <!-- New Unity Project Modal -->
    <div
      v-if="showNewProjectModal"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-6 backdrop-blur-xs"
      @click.self="showNewProjectModal = false"
    >
      <div class="max-w-md w-full border border-white rounded-3xl bg-white p-5 shadow-2xl space-y-3.5 text-xs">
        <h3 class="text-sm text-slate-900 font-semibold">
          新建 Unity 改模工程
        </h3>
        <input
          v-model="newProjForm.name"
          type="text"
          class="h-9 w-full border border-slate-200 rounded-xl px-3 outline-none focus:border-sky-300"
          placeholder="工程名称（例如 Milltina-CyberMaid）"
        >
        <select v-model="newProjForm.templateId" class="h-9 w-full border border-slate-200 rounded-xl px-3 outline-none">
          <option value="avatars-2022.3.22f1">
            VRChat Avatars (Unity 2022.3.22f1 · 推荐)
          </option>
          <option value="avatars-2022.3.6f1">
            VRChat Avatars (Unity 2022.3.6f1)
          </option>
          <option value="avatars-2019.4.31f1">
            VRChat Avatars (Unity 2019.4.31f1)
          </option>
          <option value="worlds-2022.3.22f1">
            VRChat Worlds (Unity 2022.3.22f1)
          </option>
        </select>
        <label class="flex items-center gap-2 text-slate-600">
          <input v-model="newProjForm.installPlugin" type="checkbox">
          <span>自动安装 com.hazyshore.vrclib 改模与导入插件</span>
        </label>
        <div class="flex justify-end gap-2 pt-2">
          <button type="button" class="border border-slate-200 rounded-full px-4 py-1.5" @click="showNewProjectModal = false">
            取消
          </button>
          <button
            type="button"
            class="rounded-full bg-gradient-to-r from-pink-400 to-sky-400 px-5 py-1.5 text-white font-semibold"
            @click="void handleCreateUnityProject()"
          >
            创建工程
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
