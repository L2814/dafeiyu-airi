<script setup lang="ts">
import type { BrainMemoryItem } from '../../utils/brainClient'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useLocalStorage } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref } from 'vue'

import WholeHomeWorld from '../WholeHomeWorld.vue'

import {
  electronBrainGetRuntime,
  electronBrainInstallLive2dCore,
  electronBrainSaveRuntime,
  electronOpenEditor,
  electronOpenInlay,
  electronOpenSettings,
} from '../../../shared/eventa'
import { brainApi, setBrainBase } from '../../utils/brainClient'

const emit = defineEmits<{
  openSettingsTab: []
}>()

const cardStore = useAiriCardStore()
const { cards, activeCardId } = storeToRefs(cardStore)

const openSettings = useElectronEventaInvoke(electronOpenSettings)
const openInlay = useElectronEventaInvoke(electronOpenInlay)
const openEditor = useElectronEventaInvoke(electronOpenEditor)

// P1 native collapsible panels (persisted; keeps Settings as single authoritative config hub)
const showLegacyRuntime = useLocalStorage('airi.toolbox.legacyRuntimeOpen', false)
const showQuickLinks = useLocalStorage('airi.toolbox.quickLinksOpen', false)

type MemoryScopeFilter = 'all' | 'manual' | 'desktop' | 'group' | 'image'
const memScopeFilter = ref<MemoryScopeFilter>('all')
const memVisibleLimit = ref(20)
const expandedMemoryId = ref<string | null>(null)

const memQuery = ref('')
const memories = ref<BrainMemoryItem[]>([])
const memTotal = ref(0)
const memLoading = ref(false)
const newMemDesc = ref('')
const newMemBody = ref('')
const memNotice = ref<string>()
const showWholeHome = ref(false)

function classifyMemoryScope(m: BrainMemoryItem): Exclude<MemoryScopeFilter, 'all'> {
  const src = String(m.source || '').toLowerCase()
  const desc = String(m.description || '')
  if (desc.startsWith('[图片内容]') || src.includes('image') || src.includes('sticker'))
    return 'image'
  if (src.includes('group') || src.includes('群'))
    return 'group'
  if (src.includes('manual') || src.includes('user') || src.includes('手动'))
    return 'manual'
  return 'desktop'
}

function memoryScopeLabel(m: BrainMemoryItem): string {
  const s = classifyMemoryScope(m)
  if (s === 'image')
    return '图片'
  if (s === 'group')
    return '群聊'
  if (s === 'manual')
    return '手动'
  return '桌面'
}

const filteredMemories = computed(() => {
  if (memScopeFilter.value === 'all')
    return memories.value
  return memories.value.filter(m => classifyMemoryScope(m) === memScopeFilter.value)
})

const visibleMemories = computed(() => filteredMemories.value.slice(0, memVisibleLimit.value))

const cardList = computed(() => {
  return [...cards.value.entries()].map(([id, card]) => ({
    id,
    name: card.name || id,
    note: card.notes || card.description || '',
  }))
})

const SETTINGS_LINKS = [
  { label: 'Live2D / 3D 模型与换装', route: '/settings/models' },
  { label: '语音合成 (TTS)', route: '/settings/modules/speech' },
  { label: '语音识别 (Hearing / ASR)', route: '/settings/modules/hearing' },
  { label: 'MCP 工具池配置', route: '/settings/modules/mcp' },
  { label: 'Home Assistant 家居', route: '/settings/modules/home-assistant' },
  { label: '系统与快捷键总设置', route: '/settings/system' },
]

async function loadMemories() {
  memLoading.value = true
  try {
    const res = await brainApi.memories(memQuery.value, 40)
    memories.value = res.items
    memTotal.value = res.total
  }
  catch (err) {
    memNotice.value = `读取记忆失败: ${errorMessageFrom(err) ?? '请确认 oc-brain 在线'}`
  }
  finally {
    memLoading.value = false
  }
}

async function addNewMemory() {
  const desc = newMemDesc.value.trim()
  if (!desc)
    return
  memNotice.value = undefined
  try {
    await brainApi.addMemory(desc, newMemBody.value.trim(), 6)
    newMemDesc.value = ''
    newMemBody.value = ''
    memNotice.value = '已写入长期记忆库，OpenCode 与 QQ 下回合即可召回。'
    await loadMemories()
  }
  catch (err) {
    memNotice.value = `写入记忆失败: ${errorMessageFrom(err) ?? '未知错误'}`
  }
}

const getBrainRuntime = useElectronEventaInvoke(electronBrainGetRuntime)
const saveBrainRuntimeInvoke = useElectronEventaInvoke(electronBrainSaveRuntime)
const installLive2dCoreInvoke = useElectronEventaInvoke(electronBrainInstallLive2dCore)

const runtimeInfo = ref<Record<string, any> | null>(null)
const runtimeNotice = ref('')
const savingRuntime = ref(false)
const installingCore = ref(false)
const showQqSettings = ref(false)
const audioInputs = ref<Array<{ deviceId: string, label: string }>>([])
const selectedAudioInput = ref(localStorage.getItem('settings/audio/input') || 'default')
const personaSummary = ref<{
  name: string
  worldEnabled: number
  regexEnabled: number
  worldEntries: Array<{ id: string, title: string, keys: string[], constant: boolean, enabled: boolean, channels: string[], content: string }>
  regexRules: Array<{ id: string, name: string, placement: string[], enabled: boolean, channels: string[], pattern: string }>
} | null>(null)
const showPersonaRules = ref(false)
const personaImportNotice = ref('')
const importingPersona = ref(false)
const stImportInputRef = ref<HTMLInputElement | null>(null)

async function loadPersonaPackSummary() {
  try {
    const res = await brainApi.personaPack()
    if (res?.ok) {
      personaSummary.value = {
        name: res.card?.name || '大肥鱼小姐',
        worldEnabled: res.worldEnabledCount || 0,
        regexEnabled: res.regexEnabledCount || 0,
        worldEntries: Array.isArray(res.worldEntries) ? res.worldEntries : [],
        regexRules: Array.isArray(res.regexRules) ? res.regexRules : [],
      }
    }
  }
  catch {}
}

async function handleTogglePersonaRule(kind: 'worldbook' | 'regex', id: string, nextEnabled: boolean) {
  try {
    await brainApi.togglePersonaRule(kind, id, nextEnabled)
    await loadPersonaPackSummary()
  }
  catch (err) {
    personaImportNotice.value = `切换失败：${errorMessageFrom(err)}`
  }
}

async function handleStFileSelected(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importingPersona.value = true
  personaImportNotice.value = ''
  try {
    const res = await brainApi.importPersonaFile(file, 'auto')
    const kindLabel = res.kind === 'card' ? '角色卡' : res.kind === 'worldbook' ? '世界书' : '正则脚本'
    personaImportNotice.value = `已导入酒馆${kindLabel}「${res.cardName}」（世界书 +${res.worldImported} · 正则 +${res.regexImported}）`
    await loadPersonaPackSummary()
  }
  catch (err) {
    personaImportNotice.value = `导入失败：${errorMessageFrom(err)}`
  }
  finally {
    importingPersona.value = false
  }
}

async function refreshAudioInputs() {
  try {
    const devs = await navigator.mediaDevices?.enumerateDevices?.()
    if (!devs) return
    audioInputs.value = devs
      .filter(d => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `麦克风 ${idx + 1} (${d.deviceId.slice(0, 6)})`,
      }))
  }
  catch {}
}

function updateSelectedAudioInput(deviceId: string) {
  selectedAudioInput.value = deviceId
  try {
    localStorage.setItem('settings/audio/input', deviceId)
  }
  catch {}
}
const runtimeForm = ref({
  mode: 'integrated' as 'integrated' | 'external' | 'remote',
  engineMode: 'auto' as 'auto' | 'opencode' | 'lite',
  llmBaseUrl: '',
  llmApiKey: '',
  modelChain: '',
  remoteUrl: '',
  onebotHttpUrl: '',
  onebotWsUrl: '',
  onebotToken: '',
  qqSelfId: '',
  qqOwnerId: '',
})

async function loadBrainRuntime() {
  try {
    let snap: Record<string, any> | null = null
    try {
      snap = await getBrainRuntime()
    }
    catch {
      const cfg = await brainApi.getConfig()
      snap = {
        mode: 'remote',
        remoteUrl: '',
        activeUrl: window.location.origin,
        ready: Boolean(cfg.ok),
        engineType: cfg.engineType || 'lite',
        engineMode: cfg.engineMode || 'auto',
        llmBaseUrl: cfg.llmBaseUrl || '',
        hasApiKey: Boolean(cfg.hasApiKey),
        models: cfg.models || [],
        live2dCoreInstalled: Boolean(cfg.live2dCore?.installed),
        onebotHttpUrl: cfg.onebotHttpUrl || '',
        onebotWsUrl: cfg.onebotWsUrl || '',
        hasOnebotToken: Boolean(cfg.hasOnebotToken),
        qqSelfId: cfg.qqSelfId || 0,
        qqOwnerId: cfg.qqOwnerId || 0,
      }
    }
    if (!snap) return
    runtimeInfo.value = snap
    runtimeForm.value = {
      mode: snap.mode || 'integrated',
      engineMode: snap.engineMode || 'auto',
      llmBaseUrl: snap.llmBaseUrl || '',
      llmApiKey: '',
      modelChain: (snap.models || []).join(','),
      remoteUrl: snap.remoteUrl || '',
      onebotHttpUrl: snap.onebotHttpUrl || '',
      onebotWsUrl: snap.onebotWsUrl || '',
      onebotToken: '',
      qqSelfId: snap.qqSelfId ? String(snap.qqSelfId) : '',
      qqOwnerId: snap.qqOwnerId ? String(snap.qqOwnerId) : '',
    }
  }
  catch {}
}

async function saveBrainRuntime() {
  savingRuntime.value = true
  runtimeNotice.value = ''
  try {
    const qqSelfIdNum = Number(runtimeForm.value.qqSelfId)
    const qqOwnerIdNum = Number(runtimeForm.value.qqOwnerId)
    const payload = {
      mode: runtimeForm.value.mode,
      remoteUrl: runtimeForm.value.remoteUrl,
      engineMode: runtimeForm.value.engineMode,
      llmBaseUrl: runtimeForm.value.llmBaseUrl || undefined,
      llmApiKey: runtimeForm.value.llmApiKey || undefined,
      modelChain: runtimeForm.value.modelChain || undefined,
      onebotHttpUrl: runtimeForm.value.onebotHttpUrl !== '' ? runtimeForm.value.onebotHttpUrl : undefined,
      onebotWsUrl: runtimeForm.value.onebotWsUrl !== '' ? runtimeForm.value.onebotWsUrl : undefined,
      onebotToken: runtimeForm.value.onebotToken || undefined,
      qqSelfId: Number.isFinite(qqSelfIdNum) && qqSelfIdNum > 0 ? qqSelfIdNum : undefined,
      qqOwnerId: Number.isFinite(qqOwnerIdNum) && qqOwnerIdNum > 0 ? qqOwnerIdNum : undefined,
    }
    let res: Record<string, any>
    try {
      res = await saveBrainRuntimeInvoke(payload)
      if (res.activeUrl) setBrainBase(res.activeUrl)
    }
    catch {
      res = await brainApi.saveConfig(payload)
      await loadBrainRuntime()
    }
    runtimeInfo.value = { ...(runtimeInfo.value || {}), ...res }
    runtimeForm.value.llmApiKey = ''
    runtimeForm.value.onebotToken = ''
    runtimeNotice.value = res.ok === false
      ? `配置更新失败：${res.error || '未知错误'}`
      : `已生效：${res.mode === 'integrated' ? '内置一体引擎' : res.mode === 'external' ? '外置兼容 :18800' : '服务实例'} (${res.engineType || res.engine?.engineType || 'ready'})`
    void loadMemories()
  }
  catch (err) {
    runtimeNotice.value = `保存失败：${errorMessageFrom(err)}`
  }
  finally {
    savingRuntime.value = false
  }
}

async function handleBootstrapLive2dCore() {
  installingCore.value = true
  runtimeNotice.value = ''
  try {
    const res = await installLive2dCoreInvoke()
    runtimeNotice.value = res.message || (res.ok ? 'Live2D Core 已安装就绪' : '安装失败')
    await loadBrainRuntime()
  }
  catch (err) {
    runtimeNotice.value = `安装失败：${errorMessageFrom(err)}`
  }
  finally {
    installingCore.value = false
  }
}

onMounted(() => {
  void loadMemories()
  void loadBrainRuntime()
  void refreshAudioInputs()
  void loadPersonaPackSummary()
})
</script>

<template>
  <div data-airi-page="toolbox" class="h-full min-h-0 w-full flex flex-1 flex-col gap-4 overflow-y-auto bg-[#f9fbfe] p-5 text-[#243b53]">
    <!-- Integrated Brain & Multi-Platform Runtime Control (collapsed by default; Settings is single config hub) -->
    <section class="border border-[#d5e1f0] rounded-[10px] bg-white p-3.5">
      <div class="flex flex-wrap items-center justify-between gap-2" :class="showLegacyRuntime ? 'mb-3' : ''">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-xs text-slate-800 font-semibold">
            一体整合大脑 & 引擎运行设置
          </h3>
          <span
            class="rounded-full px-2 py-0.5 text-[10px] font-medium"
            :class="runtimeInfo?.ready ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'"
          >
            {{ runtimeInfo?.ready ? `${runtimeInfo.mode === 'integrated' ? '内置一体' : runtimeInfo.mode === 'external' ? '外置兼容' : '远程 NAS'} · ${runtimeInfo.engineType}` : '连接中 / 待配置' }}
          </span>
          <button
            type="button"
            class="border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-2.5 py-0.5 text-[11px] text-[#365070] transition hover:border-[#aac8f0] hover:bg-[#eaf2fc] hover:text-[#1d5fb8]"
            @click="emit('openSettingsTab')"
          >
            前往设置 ›
          </button>
          <button
            type="button"
            class="border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-2.5 py-0.5 text-[11px] text-[#365070] transition hover:border-[#aac8f0] hover:bg-[#eaf2fc] hover:text-[#1d5fb8]"
            @click="showLegacyRuntime = !showLegacyRuntime"
          >
            {{ showLegacyRuntime ? '收起配置 ▴' : '展开旧版配置 ▾' }}
          </button>
        </div>
        <div v-if="showLegacyRuntime" class="flex items-center gap-2">
          <span class="text-[11px] text-slate-500">
            Live2D Core: {{ runtimeInfo?.live2dCoreInstalled ? '已就绪' : '未安装' }}
          </span>
          <button
            type="button"
            class="border border-[#d5e1f0] rounded-full bg-[#f0f5fa] px-2.5 py-0.5 text-[11px] text-[#1d5fb8] hover:bg-[#eaf2fc] disabled:opacity-50"
            :disabled="installingCore"
            @click="void handleBootstrapLive2dCore()"
          >
            {{ installingCore ? '拉取中…' : '自动装回/修复 Core' }}
          </button>
        </div>
      </div>

      <div v-show="showLegacyRuntime">

      <div class="grid grid-cols-1 gap-2.5 text-xs md:grid-cols-6">
        <select
          v-model="runtimeForm.mode"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 text-slate-700 outline-none focus:border-sky-300"
        >
          <option value="integrated">
            内置一体化（推荐）
          </option>
          <option value="external">
            外置兼容 (:18800)
          </option>
          <option value="remote">
            连接远程 NAS
          </option>
        </select>

        <select
          v-if="runtimeForm.mode === 'integrated'"
          v-model="runtimeForm.engineMode"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 text-slate-700 outline-none focus:border-sky-300"
        >
          <option value="auto">
            引擎: 自动 (OpenCode/Lite)
          </option>
          <option value="opencode">
            引擎: OpenCode SDK
          </option>
          <option value="lite">
            引擎: 极轻内置内核
          </option>
        </select>
        <input
          v-else-if="runtimeForm.mode === 'remote'"
          v-model="runtimeForm.remoteUrl"
          type="text"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300 md:col-span-2"
          placeholder="远程无头脑地址 (http://NAS-IP:18800)"
        >

        <input
          v-if="runtimeForm.mode !== 'remote'"
          v-model="runtimeForm.llmBaseUrl"
          type="text"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300 md:col-span-2"
          placeholder="模型 API 地址 (如 https://api.deepseek.com/v1)"
        >
        <input
          v-if="runtimeForm.mode !== 'remote'"
          v-model="runtimeForm.llmApiKey"
          type="password"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300"
          :placeholder="runtimeInfo?.hasApiKey ? 'API Key (已保存，留空不变)' : 'API Key (可选)'"
        >
        <button
          type="button"
          class="h-8 rounded-xl bg-gradient-to-r from-pink-400 to-sky-400 px-3 text-xs text-white font-semibold hover:brightness-105 disabled:opacity-50"
          :disabled="savingRuntime"
          @click="void saveBrainRuntime()"
        >
          {{ savingRuntime ? '应用中…' : '保存并切换' }}
        </button>
      </div>
      <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div class="flex flex-wrap items-center gap-3">
          <button
            type="button"
            class="text-slate-500 underline-offset-2 hover:text-sky-600 hover:underline"
            @click="showQqSettings = !showQqSettings"
          >
            {{ showQqSettings ? '收起 QQ / OneBot 接入设置 ▲' : `QQ / OneBot 接入：${runtimeInfo?.onebotHttpUrl ? `已配置 (${runtimeInfo.qqSelfId || '自动'})` : '未配置 / 点击展开设置'} ▼` }}
          </button>
          <label class="flex items-center gap-1.5 text-slate-500">
            <span>🎤 语音输入麦：</span>
            <select
              :value="selectedAudioInput"
              class="h-6 max-w-56 border border-slate-200 rounded-lg bg-slate-50/80 px-2 text-[11px] text-slate-700 outline-none focus:border-sky-300"
              @focus="void refreshAudioInputs()"
              @change="updateSelectedAudioInput(($event.target as HTMLSelectElement).value)"
            >
              <option value="default">系统默认麦克风</option>
              <option v-for="d in audioInputs" :key="d.deviceId" :value="d.deviceId">
                {{ d.label }}
              </option>
            </select>
          </label>
        </div>
        <div v-if="runtimeNotice" class="text-sky-700">
          {{ runtimeNotice }}
        </div>
      </div>

      <div v-if="showQqSettings" class="mt-2.5 grid grid-cols-1 gap-2 border-t border-slate-100 pt-2.5 text-xs md:grid-cols-5">
        <input
          v-model="runtimeForm.onebotHttpUrl"
          type="text"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300"
          placeholder="OneBot HTTP (http://127.0.0.1:3000)"
        >
        <input
          v-model="runtimeForm.onebotWsUrl"
          type="text"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300"
          placeholder="OneBot WS (ws://127.0.0.1:3001)"
        >
        <input
          v-model="runtimeForm.onebotToken"
          type="password"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300"
          :placeholder="runtimeInfo?.hasOnebotToken ? 'OneBot Token (已保存)' : 'OneBot Token (可选)'"
        >
        <input
          v-model="runtimeForm.qqSelfId"
          type="text"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300"
          placeholder="Bot QQ 号 (selfId)"
        >
        <input
          v-model="runtimeForm.qqOwnerId"
          type="text"
          class="h-8 border border-slate-200 rounded-xl bg-slate-50/70 px-2.5 outline-none focus:border-sky-300"
          placeholder="主人 QQ 号 (ownerId)"
        >
      </div>
      </div>
    </section>

    <!-- Top Bento Row -->
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <!-- Character Card Switcher & Companion Windows -->
      <section class="border border-slate-200/75 rounded-2xl bg-white/90 p-4 shadow-[0_6px_24px_rgba(148,163,184,0.08)] backdrop-blur-xl">
        <div class="mb-3 flex items-center justify-between">
          <h3 class="text-xs text-slate-800 font-semibold">
            人设角色卡与桌面形态
          </h3>
          <div class="flex gap-1.5">
            <button
              class="border border-sky-200 rounded-full bg-sky-50 px-3 py-1 text-[11px] text-sky-700 font-medium transition hover:bg-sky-100"
              @click="void openInlay()"
            >
              悬浮桌宠
            </button>
            <button
              class="border border-slate-200 rounded-full bg-white px-3 py-1 text-[11px] text-slate-600 transition hover:border-sky-300 hover:text-sky-600"
              @click="void openEditor()"
            >
              模型编辑器
            </button>
          </div>
        </div>

        <div class="flex flex-wrap gap-2">
          <button
            v-for="c in cardList"
            :key="c.id"
            class="border rounded-xl px-3.5 py-1.5 text-left text-xs transition"
            :class="activeCardId === c.id
              ? 'border-pink-300 bg-gradient-to-r from-pink-50 to-sky-50 text-pink-700 font-semibold shadow-xs'
              : 'border-slate-200 bg-white text-slate-600 hover:border-sky-200 hover:text-slate-800'"
            @click="void cardStore.activateCard(c.id)"
          >
            {{ activeCardId === c.id ? '当前 · ' : '' }}{{ c.name }}
          </button>
          <div v-if="cardList.length === 0" class="text-[11px] text-slate-400">
            正在加载角色卡…
          </div>
        </div>

        <div class="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div class="flex flex-wrap items-center gap-2">
            <button
              class="border border-pink-200 rounded-xl bg-pink-50/70 px-3 py-1.5 text-[11px] text-pink-700 font-medium hover:bg-pink-100/80"
              @click="showWholeHome = !showWholeHome"
            >
              {{ showWholeHome ? '收起全屋桌面小屋' : '展开原版全屋小屋' }}
            </button>
            <input
              ref="stImportInputRef"
              type="file"
              accept=".json,.png"
              class="hidden"
              @change="void handleStFileSelected($event)"
            >
            <button
              type="button"
              class="border border-sky-200 rounded-xl bg-sky-50/80 px-3 py-1.5 text-[11px] text-sky-700 font-medium hover:bg-sky-100 disabled:opacity-50"
              :disabled="importingPersona"
              @click="stImportInputRef?.click()"
            >
              {{ importingPersona ? '导入中…' : '导入 SillyTavern 卡/世界书/正则 (.json/.png)' }}
            </button>
          </div>
          <div v-if="personaSummary" class="flex items-center gap-2 text-[11px] text-slate-500">
            <span>
              内核：{{ personaSummary.name }} · 世界书 {{ personaSummary.worldEnabled }} 条 · 正则 {{ personaSummary.regexEnabled }} 条
            </span>
            <button
              type="button"
              class="border border-slate-200 rounded-lg bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600 hover:border-sky-300 hover:text-sky-700"
              @click="showPersonaRules = !showPersonaRules"
            >
              {{ showPersonaRules ? '收起明细 ▲' : '管理规则 ▼' }}
            </button>
          </div>
        </div>
        <div v-if="personaImportNotice" class="mt-2 text-[11px] text-sky-700">
          {{ personaImportNotice }}
        </div>
        <div v-if="showPersonaRules && personaSummary" class="mt-3 space-y-3 border-t border-slate-100 pt-3">
          <div>
            <div class="mb-1.5 text-[11px] text-slate-700 font-semibold">
              世界书条目（World Book）
            </div>
            <div class="max-h-44 space-y-1.5 overflow-y-auto pr-1">
              <label
                v-for="wb in personaSummary.worldEntries"
                :key="wb.id"
                class="flex cursor-pointer items-start gap-2 border border-slate-100 rounded-xl bg-slate-50/70 px-2.5 py-1.5 text-[11px] hover:border-sky-200"
              >
                <input
                  type="checkbox"
                  class="mt-0.5 accent-sky-500"
                  :checked="wb.enabled"
                  @change="void handleTogglePersonaRule('worldbook', wb.id, ($event.target as HTMLInputElement).checked)"
                >
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5 text-slate-800 font-medium">
                    <span>{{ wb.title }}</span>
                    <span class="rounded bg-slate-200/80 px-1 text-[9px] text-slate-600">
                      {{ wb.constant ? '常驻' : `关键词(${wb.keys.slice(0, 3).join('/')})` }}
                    </span>
                    <span v-if="wb.channels.length" class="rounded bg-sky-50 px-1 text-[9px] text-sky-700">
                      {{ wb.channels.join('/') }}
                    </span>
                  </div>
                  <div class="mt-0.5 truncate text-[10px] text-slate-500">
                    {{ wb.content }}
                  </div>
                </div>
              </label>
            </div>
          </div>
          <div>
            <div class="mb-1.5 text-[11px] text-slate-700 font-semibold">
              输出与语音正则清洗（Regex）
            </div>
            <div class="max-h-36 space-y-1.5 overflow-y-auto pr-1">
              <label
                v-for="rx in personaSummary.regexRules"
                :key="rx.id"
                class="flex cursor-pointer items-center justify-between gap-2 border border-slate-100 rounded-xl bg-slate-50/70 px-2.5 py-1.5 text-[11px] hover:border-sky-200"
              >
                <span class="flex items-center gap-2 text-slate-800">
                  <input
                    type="checkbox"
                    class="accent-sky-500"
                    :checked="rx.enabled"
                    @change="void handleTogglePersonaRule('regex', rx.id, ($event.target as HTMLInputElement).checked)"
                  >
                  <span class="font-medium">{{ rx.name }}</span>
                </span>
                <span class="shrink-0 text-[10px] text-slate-500">
                  {{ rx.placement.join('+') }}{{ rx.channels.length ? ` · ${rx.channels.join('/')}` : '' }}
                </span>
              </label>
            </div>
          </div>
        </div>
      </section>

      <!-- System Settings Deep Links (collapsed by default) -->
      <section class="border border-[#d5e1f0] rounded-[10px] bg-white p-4">
        <div class="flex items-center justify-between gap-2" :class="showQuickLinks ? 'mb-3' : ''">
          <h3 class="text-xs text-slate-800 font-semibold">
            系统设置直达
          </h3>
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-2.5 py-1 text-[11px] text-[#365070] hover:bg-[#eaf2fc] hover:text-[#1d5fb8]"
              @click="showQuickLinks = !showQuickLinks"
            >
              {{ showQuickLinks ? '收起 ▴' : '展开 6 个入口 ▾' }}
            </button>
            <button
              class="border border-[#d5e1f0] rounded-lg bg-white px-2.5 py-1 text-[11px] text-[#365070] hover:border-[#aac8f0] hover:text-[#1d5fb8]"
              @click="void openSettings({ route: '/settings' })"
            >
              完整设置 ↗
            </button>
          </div>
        </div>
        <p v-if="!showQuickLinks" class="mt-2 text-[11.5px] text-slate-500 leading-relaxed">
          模型源、大脑引擎、音频设备与调试工具已统一收口至「设置」，默认折叠以便给长期记忆馆留出空间。
        </p>
        <div v-show="showQuickLinks" class="grid grid-cols-2 gap-2">
          <button
            v-for="item in SETTINGS_LINKS"
            :key="item.route"
            class="border border-[#e4ecf7] rounded-lg bg-[#f5f8fd] px-3 py-2 text-left text-[11px] text-slate-700 font-medium transition hover:border-[#aac8f0] hover:bg-[#eaf2fc] hover:text-[#1d5fb8]"
            @click="void openSettings({ route: item.route })"
          >
            {{ item.label }}
          </button>
        </div>
      </section>
    </div>

    <!-- Optional WholeHomeWorld -->
    <section v-if="showWholeHome" class="h-110 shrink-0 overflow-hidden border border-sky-200 rounded-2xl bg-white shadow-sm">
      <WholeHomeWorld />
    </section>

    <!-- Long-Term Memory Manager (source/scope filter + pagination + single-column readability) -->
    <section class="min-h-96 flex flex-1 flex-col border border-[#d5e1f0] rounded-[10px] bg-white p-4">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-xs text-slate-800 font-semibold">
            长期记忆馆（共 {{ memTotal }} 条 · 与 OpenCode / QQ 同步）
          </h3>
          <p class="mt-0.5 text-[11px] text-slate-500">
            按来源标签只读筛选（不修改原始记忆归属与权限），点击单条可展开全文。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <input
            v-model="memQuery"
            type="text"
            class="h-8 w-52 border border-[#d5e1f0] rounded-lg bg-[#f8fbff] px-3 text-xs text-slate-800 outline-none focus:border-[#1d5fb8] focus:bg-white placeholder-slate-400"
            placeholder="搜索记忆关键词…"
            @keydown.enter.prevent="memVisibleLimit = 20; void loadMemories()"
          >
          <button
            class="h-8 border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-3 text-xs text-[#1d5fb8] font-medium hover:bg-[#eaf2fc]"
            @click="memVisibleLimit = 20; void loadMemories()"
          >
            {{ memLoading ? '检索中…' : '搜索' }}
          </button>
        </div>
      </div>

      <!-- Scope Filter Tabs (read-only) -->
      <div class="mb-2.5 flex flex-wrap items-center gap-1.5">
        <button
          v-for="tab in ([
            { id: 'all', label: '全部' },
            { id: 'manual', label: '手动录入' },
            { id: 'desktop', label: '桌面' },
            { id: 'group', label: '群聊（未核验）' },
            { id: 'image', label: '图片描述' },
          ] as const)"
          :key="tab.id"
          type="button"
          class="border rounded-full px-2.5 py-0.5 text-[11px] transition"
          :class="memScopeFilter === tab.id
            ? 'border-[#1d5fb8] bg-[#eaf2fc] text-[#1d5fb8] font-semibold'
            : 'border-[#d5e1f0] bg-white text-slate-600 hover:bg-[#f0f5fa]'"
          @click="memScopeFilter = tab.id; memVisibleLimit = 20"
        >
          {{ tab.label }}
        </button>
        <span class="ml-auto text-[11px] text-slate-400">
          当前显示 {{ visibleMemories.length }} / {{ filteredMemories.length }} 条
        </span>
      </div>

      <!-- Quick Add Memory Bar -->
      <div class="mb-3 flex flex-wrap items-center gap-2 border border-[#e4ecf7] rounded-lg bg-[#f8fbff] p-2">
        <input
          v-model="newMemDesc"
          type="text"
          class="h-8 min-w-48 flex-1 border border-[#d5e1f0] rounded-lg bg-white px-2.5 text-xs text-slate-800 outline-none focus:border-[#1d5fb8] placeholder-slate-400"
          placeholder="新记忆标题（如：星露谷优先补洒水器）"
        >
        <input
          v-model="newMemBody"
          type="text"
          class="h-8 min-w-48 flex-1 border border-[#d5e1f0] rounded-lg bg-white px-2.5 text-xs text-slate-800 outline-none focus:border-[#1d5fb8] placeholder-slate-400"
          placeholder="补充细节（可选）"
        >
        <button
          data-airi-role="primary"
          class="h-8 rounded-lg bg-[#1d5fb8] px-3.5 text-xs text-white font-semibold disabled:opacity-40 hover:bg-[#174e98]"
          :disabled="!newMemDesc.trim()"
          @click="void addNewMemory()"
        >
          写入记忆
        </button>
      </div>

      <div v-if="memNotice" class="mb-2 text-[11px] text-[#1d5fb8]">
        {{ memNotice }}
      </div>

      <div class="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-1">
        <div
          v-for="m in visibleMemories"
          :key="m.id"
          class="cursor-pointer border border-[#e4ecf7] rounded-lg bg-[#fbfdff] px-3 py-2 text-xs transition hover:border-[#aac8f0] hover:bg-[#f5f9ff]"
          @click="expandedMemoryId = expandedMemoryId === m.id ? null : m.id"
        >
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="text-slate-800 font-semibold" :class="expandedMemoryId === m.id ? '' : 'line-clamp-2'">
              {{ m.description }}
            </span>
            <div class="flex shrink-0 items-center gap-1.5">
              <span class="border border-[#d5e1f0] rounded-full bg-[#f0f5fa] px-2 py-0.5 text-[9.5px] text-[#365070]">
                {{ memoryScopeLabel(m) }}
              </span>
              <span class="border border-[#e4ecf7] rounded-full bg-white px-2 py-0.5 text-[9.5px] text-slate-500">
                权重 {{ m.importance }}
              </span>
            </div>
          </div>
          <p v-if="m.body" class="mt-1 text-[11px] text-slate-500 leading-relaxed" :class="expandedMemoryId === m.id ? 'whitespace-pre-wrap' : 'line-clamp-2'">
            {{ m.body }}
          </p>
        </div>

        <button
          v-if="visibleMemories.length < filteredMemories.length"
          type="button"
          class="mt-1 self-center border border-[#d5e1f0] rounded-lg bg-[#f0f5fa] px-4 py-1.5 text-[11.5px] text-[#1d5fb8] font-medium hover:bg-[#eaf2fc]"
          @click="memVisibleLimit += 20"
        >
          加载更多（剩余 {{ filteredMemories.length - visibleMemories.length }} 条）
        </button>
      </div>
    </section>
  </div>
</template>
