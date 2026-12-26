<script setup lang="ts">
import type {
  ModelChannelAssignments,
  ModelProviderEntry,
  ModelProviderHubSnapshot,
  ModelProviderUpsertInput,
  QqBotConfigSnapshot,
} from '../../../shared/eventa'
import type { StudioBackdropMode } from './types'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { computed, onMounted, ref } from 'vue'

import ProviderWizardModal from './ProviderWizardModal.vue'

import {
  electronBrainGetRuntime,
  electronBrainInstallLive2dCore,
  electronBrainSaveRuntime,
  electronOpenEditor,
  electronOpenInlay,
  electronOpenSettings,
  electronQqGetConfig,
  electronQqSaveConfig,
  electronSettingsDeleteProvider,
  electronSettingsGetProviders,
  electronSettingsImportOpenCode,
  electronSettingsProbeProvider,
  electronSettingsSaveAssignments,
  electronSettingsSaveProvider,
  petResize,
} from '../../../shared/eventa'
import { setBrainBase } from '../../utils/brainClient'

const props = defineProps<{
  autoSpeak: boolean
  speechSpeed: number
  backdrop: StudioBackdropMode
  defaultToOpenCode: boolean
  activeModel?: string
}>()

const emit = defineEmits<{
  'update:autoSpeak': [boolean]
  'update:speechSpeed': [number]
  'update:backdrop': [StudioBackdropMode]
  'update:defaultToOpenCode': [boolean]
  'providersUpdated': [ModelProviderHubSnapshot]
  'syncBrain': []
}>()

type SettingsSection = 'providers' | 'qq' | 'engine' | 'persona-pet' | 'advanced'

const activeSection = ref<SettingsSection>('providers')

// Electron IPC invocations
const invokeGetProviders = useElectronEventaInvoke(electronSettingsGetProviders)
const invokeSaveProvider = useElectronEventaInvoke(electronSettingsSaveProvider)
const invokeDeleteProvider = useElectronEventaInvoke(electronSettingsDeleteProvider)
const invokeProbeProvider = useElectronEventaInvoke(electronSettingsProbeProvider)
const invokeSaveAssignments = useElectronEventaInvoke(electronSettingsSaveAssignments)
const invokeImportOpenCode = useElectronEventaInvoke(electronSettingsImportOpenCode)
const invokeGetQqConfig = useElectronEventaInvoke(electronQqGetConfig)
const invokeSaveQqConfig = useElectronEventaInvoke(electronQqSaveConfig)
const invokeGetBrainRuntime = useElectronEventaInvoke(electronBrainGetRuntime)
const invokeSaveBrainRuntime = useElectronEventaInvoke(electronBrainSaveRuntime)
const invokeInstallCore = useElectronEventaInvoke(electronBrainInstallLive2dCore)
const invokePetResize = useElectronEventaInvoke(petResize)
const invokeOpenSettings = useElectronEventaInvoke(electronOpenSettings)
const invokeOpenInlay = useElectronEventaInvoke(electronOpenInlay)
const invokeOpenEditor = useElectronEventaInvoke(electronOpenEditor)

// 1. Model Providers & Channel Routing state
const providers = ref<ModelProviderEntry[]>([])
const assignments = ref<ModelChannelAssignments>({
  workspacePrimary: 'o2a/hy4-flash-free',
  workspaceFallback: 'deepseek/hy4flash-free',
  studioPrimary: 'o2a/hy4-flash-free',
  studioFallback: 'deepseek/hy4flash-free',
  qqJudge: 'hy4-flash-free',
  qqDraft: 'hy4-flash-free',
  qqReview: '',
})
const providersBusy = ref(false)
const providersNotice = ref('')
const probingRowId = ref<string | null>(null)
const wizardOpen = ref(false)
const wizardEditing = ref<ModelProviderEntry | null>(null)

const allProviderModelRefs = computed(() => {
  const out: Array<{ ref: string, bareModel: string, label: string, slug: string, providerName: string }> = []
  for (const p of providers.value) {
    if (!p.enabled)
      continue
    for (const m of p.models) {
      out.push({
        ref: `${p.slug}/${m}`,
        bareModel: m,
        label: `${p.name} / ${m}`,
        slug: p.slug,
        providerName: p.name,
      })
    }
  }
  return out
})

/** Model ids for the QQ track pickers: de-duplicated in provider order, bare id as value. */
const qqTrackModelOptions = computed(() => {
  const seen = new Set<string>()
  const out: Array<{ model: string, slug: string, label: string }> = []
  for (const opt of allProviderModelRefs.value) {
    if (seen.has(opt.bareModel))
      continue
    seen.add(opt.bareModel)
    out.push({ model: opt.bareModel, slug: opt.slug, label: `${opt.bareModel}（${opt.slug}）` })
  }
  return out
})

type QqTrackKey = 'judge' | 'draft' | 'deep'
const CUSTOM_TRACK_SENTINEL = '__custom__'
const qqTrackCustom = ref<Record<QqTrackKey, boolean>>({ judge: false, draft: false, deep: false })

function isKnownTrackModel(model: string): boolean {
  return qqTrackModelOptions.value.some(opt => opt.model === model)
}

function trackFieldOf(key: QqTrackKey): 'trackJudge' | 'trackDraft' | 'trackDeep' {
  if (key === 'judge')
    return 'trackJudge'
  if (key === 'draft')
    return 'trackDraft'
  return 'trackDeep'
}

/** Select model: keeps the stored value when it is unknown to the provider list. */
function createTrackSelect(key: QqTrackKey) {
  const field = trackFieldOf(key)
  return computed<string>({
    get() {
      const current = qqForm.value[field]
      if (qqTrackCustom.value[key])
        return CUSTOM_TRACK_SENTINEL
      // Stored value not offered by any provider: keep it editable instead of losing it.
      if (current && !isKnownTrackModel(current))
        return CUSTOM_TRACK_SENTINEL
      return current
    },
    set(value: string) {
      if (value === CUSTOM_TRACK_SENTINEL) {
        qqTrackCustom.value[key] = true
        return
      }
      qqTrackCustom.value[key] = false
      qqForm.value[field] = value
    },
  })
}

const judgeTrackSelect = createTrackSelect('judge')
const draftTrackSelect = createTrackSelect('draft')
const deepTrackSelect = createTrackSelect('deep')


function protocolBadgeLabel(protocol: ModelProviderEntry['protocol']): string {
  if (protocol === 'o2a')
    return 'o2a'
  if (protocol === 'vision')
    return 'Vision'
  if (protocol === 'anthropic')
    return 'Claude'
  if (protocol === 'gemini')
    return 'Gemini'
  if (protocol === 'ollama')
    return 'Ollama'
  return 'OpenAI'
}

function protocolBadgeClass(protocol: ModelProviderEntry['protocol']): string {
  if (protocol === 'vision')
    return 'bg-purple-100 text-purple-700'
  if (protocol === 'anthropic')
    return 'bg-amber-100 text-amber-800'
  if (protocol === 'o2a')
    return 'bg-sky-100 text-sky-700'
  return 'bg-indigo-50 text-indigo-700'
}

async function loadProviders() {
  try {
    const snap = await invokeGetProviders()
    providers.value = snap.providers || []
    assignments.value = snap.assignments || assignments.value
    emit('providersUpdated', snap)
  }
  catch (err) {
    providersNotice.value = `加载模型源失败：${errorMessageFrom(err) ?? '仅在桌面应用内可用'}`
  }
}

function openAddWizard() {
  wizardEditing.value = null
  wizardOpen.value = true
}

function openEditWizard(item: ModelProviderEntry) {
  wizardEditing.value = item
  wizardOpen.value = true
}

async function handleSaveProviderWizard(payload: ModelProviderUpsertInput) {
  providersBusy.value = true
  providersNotice.value = ''
  try {
    const snap = await invokeSaveProvider(payload)
    providers.value = snap.providers
    assignments.value = snap.assignments
    wizardOpen.value = false
    providersNotice.value = `已保存模型源「${payload.name}」，并同步通道配置`
    emit('providersUpdated', snap)
    emit('syncBrain')
  }
  catch (err) {
    providersNotice.value = `保存失败：${errorMessageFrom(err)}`
  }
  finally {
    providersBusy.value = false
  }
}

async function toggleProviderEnabled(item: ModelProviderEntry) {
  providersBusy.value = true
  try {
    const snap = await invokeSaveProvider({
      id: item.id,
      slug: item.slug,
      name: item.name,
      protocol: item.protocol,
      baseUrl: item.baseUrl,
      models: item.models,
      enabled: !item.enabled,
    })
    providers.value = snap.providers
    assignments.value = snap.assignments
    emit('providersUpdated', snap)
  }
  finally {
    providersBusy.value = false
  }
}

async function testProviderRow(item: ModelProviderEntry) {
  probingRowId.value = item.id
  providersNotice.value = ''
  try {
    const res = await invokeProbeProvider({
      id: item.id,
      protocol: item.protocol,
      baseUrl: item.baseUrl,
    })
    await loadProviders()
    providersNotice.value = res.ok
      ? `${item.name} 测速正常 (${res.latencyMs}ms，发现 ${res.models.length} 个模型)`
      : `${item.name} 探测失败：${res.error || '连接超时'}`
  }
  catch (err) {
    providersNotice.value = `探测失败：${errorMessageFrom(err)}`
  }
  finally {
    probingRowId.value = null
  }
}

async function removeProviderRow(item: ModelProviderEntry) {
  providersBusy.value = true
  try {
    const snap = await invokeDeleteProvider({ id: item.id })
    providers.value = snap.providers
    assignments.value = snap.assignments
    emit('providersUpdated', snap)
    providersNotice.value = `已移除模型源「${item.name}」`
  }
  finally {
    providersBusy.value = false
  }
}

async function importFromOpenCode() {
  providersBusy.value = true
  providersNotice.value = ''
  try {
    const snap = await invokeImportOpenCode()
    providers.value = snap.providers
    assignments.value = snap.assignments
    emit('providersUpdated', snap)
    providersNotice.value = `已从本机 OpenCode 配置导入并去重合并（当前共 ${snap.providers.length} 个模型源）`
  }
  catch (err) {
    providersNotice.value = `导入失败：${errorMessageFrom(err)}`
  }
  finally {
    providersBusy.value = false
  }
}

async function saveChannelAssignments() {
  providersBusy.value = true
  providersNotice.value = ''
  try {
    const snap = await invokeSaveAssignments({ ...assignments.value })
    providers.value = snap.providers
    assignments.value = snap.assignments
    emit('providersUpdated', snap)
    emit('syncBrain')
    providersNotice.value = '已实时同步各通道默认模型与 QQ 三轨配置'
  }
  catch (err) {
    providersNotice.value = `同步失败：${errorMessageFrom(err)}`
  }
  finally {
    providersBusy.value = false
  }
}

// 2. QQ Bot Settings state
const qqConfig = ref<QqBotConfigSnapshot | null>(null)
const qqForm = ref({
  enable: true,
  quietAll: false,
  httpUrl: 'http://127.0.0.1:3000',
  wsUrl: 'ws://127.0.0.1:3001',
  token: '',
  selfId: '100000001',
  ownerId: '2814797645',
  whitelistGroupsText: '',
  observeGroupsText: '',
  privateAllowListText: '',
  namesText: '',
  keywordsText: '',
  bystanderTopicsText: '',
  groupProbability: 0.03,
  replyToOwnerInGroup: true,
  reactionOnMention: true,
  desktopVoiceSync: false,
  allowWrite: true,
  rateLimitPerMinute: 8,
  batchWindowMs: 4000,
  minReplyIntervalMs: 15000,
  maxAutoReplies: 4,
  maxTokens: 2048,
  modelTimeoutMs: 20000,
  thinking: false,
  trackJudge: 'hy4-flash-free',
  trackDraft: 'hy4-flash-free',
  trackDeep: 'hy4-flash-free',
  trackReview: '',
  observeEnabled: true,
  observeMinGapMs: 240000,
  observeMinLines: 5,
  observePerHourCap: 8,
  proactiveEnabled: true,
  proactivePerDayCap: 4,
  voiceEnabled: true,
  voicePrivateChance: 0.35,
  voiceGroupChance: 0.05,
})
const qqSaving = ref(false)
const qqNotice = ref('')

function parseNumList(raw: string): number[] {
  return raw
    .split(/[\s,，;；\n]+/)
    .map(s => Number(s.trim()))
    .filter(n => Number.isFinite(n) && n > 0)
}

function parseStrList(raw: string): string[] {
  return raw
    .split(/[\n,，;；]+/)
    .map(s => s.trim())
    .filter(Boolean)
}

async function loadQqConfig() {
  try {
    const snap = await invokeGetQqConfig()
    qqConfig.value = snap
    qqForm.value = {
      enable: snap.enable,
      quietAll: snap.quietAll,
      httpUrl: snap.httpUrl,
      wsUrl: snap.wsUrl,
      token: '',
      selfId: String(snap.selfId || ''),
      ownerId: String(snap.ownerId || ''),
      whitelistGroupsText: snap.whitelistGroups.join(', '),
      observeGroupsText: snap.observeGroups.join(', '),
      privateAllowListText: snap.privateAllowList.join(', '),
      namesText: snap.names.join(', '),
      keywordsText: snap.keywords.join(', '),
      bystanderTopicsText: snap.bystanderTopics.join(', '),
      groupProbability: snap.groupProbability,
      replyToOwnerInGroup: snap.replyToOwnerInGroup,
      reactionOnMention: snap.reactionOnMention,
      desktopVoiceSync: snap.desktopVoiceSync,
      allowWrite: snap.allowWrite,
      rateLimitPerMinute: snap.rateLimitPerMinute,
      batchWindowMs: snap.batchWindowMs,
      minReplyIntervalMs: snap.minReplyIntervalMs,
      maxAutoReplies: snap.maxAutoReplies,
      maxTokens: snap.maxTokens,
      modelTimeoutMs: snap.modelTimeoutMs,
      thinking: snap.thinking,
      trackJudge: snap.tracks.judge,
      trackDraft: snap.tracks.draft,
      trackDeep: snap.tracks.deep ?? '',
      trackReview: snap.tracks.review,
      observeEnabled: snap.observe.enabled,
      observeMinGapMs: snap.observe.minGapMs,
      observeMinLines: snap.observe.minLines,
      observePerHourCap: snap.observe.perHourCap,
      proactiveEnabled: snap.proactive.enabled,
      proactivePerDayCap: snap.proactive.perDayCap,
      voiceEnabled: snap.voicePolicy.enabled,
      voicePrivateChance: snap.voicePolicy.privateChance,
      voiceGroupChance: snap.voicePolicy.groupChance,
    }
  }
  catch (err) {
    qqNotice.value = `读取 QQ 参数失败：${errorMessageFrom(err)}`
  }
}

async function saveQqConfig() {
  qqSaving.value = true
  qqNotice.value = ''
  try {
    const snap = await invokeSaveQqConfig({
      enable: qqForm.value.enable,
      quietAll: qqForm.value.quietAll,
      httpUrl: qqForm.value.httpUrl.trim(),
      wsUrl: qqForm.value.wsUrl.trim(),
      ...(qqForm.value.token.trim() ? { token: qqForm.value.token.trim() } : {}),
      selfId: Number(qqForm.value.selfId) || undefined,
      ownerId: Number(qqForm.value.ownerId) || undefined,
      whitelistGroups: parseNumList(qqForm.value.whitelistGroupsText),
      observeGroups: parseNumList(qqForm.value.observeGroupsText),
      privateAllowList: parseNumList(qqForm.value.privateAllowListText),
      names: parseStrList(qqForm.value.namesText),
      keywords: parseStrList(qqForm.value.keywordsText),
      bystanderTopics: parseStrList(qqForm.value.bystanderTopicsText),
      groupProbability: Number(qqForm.value.groupProbability) || 0,
      replyToOwnerInGroup: qqForm.value.replyToOwnerInGroup,
      reactionOnMention: qqForm.value.reactionOnMention,
      desktopVoiceSync: qqForm.value.desktopVoiceSync,
      allowWrite: qqForm.value.allowWrite,
      rateLimitPerMinute: Number(qqForm.value.rateLimitPerMinute) || 8,
      batchWindowMs: Number(qqForm.value.batchWindowMs) || 4000,
      minReplyIntervalMs: Number(qqForm.value.minReplyIntervalMs) || 15000,
      maxAutoReplies: Number(qqForm.value.maxAutoReplies) || 4,
      maxTokens: Number(qqForm.value.maxTokens) || 2048,
      modelTimeoutMs: Number(qqForm.value.modelTimeoutMs) || 20000,
      thinking: qqForm.value.thinking,
      tracks: {
        judge: qqForm.value.trackJudge.trim() || qqConfig.value?.tracks.judge || '',
        draft: qqForm.value.trackDraft.trim() || qqConfig.value?.tracks.draft || '',
        ...(qqForm.value.trackDeep.trim() || qqConfig.value?.tracks.deep ? { deep: qqForm.value.trackDeep.trim() || qqConfig.value?.tracks.deep } : {}),
        review: qqForm.value.trackReview.trim(),
      },
      observe: {
        enabled: qqForm.value.observeEnabled,
        minGapMs: Number(qqForm.value.observeMinGapMs) || 240000,
        minLines: Number(qqForm.value.observeMinLines) || 5,
        perHourCap: Number(qqForm.value.observePerHourCap) || 8,
      },
      proactive: {
        enabled: qqForm.value.proactiveEnabled,
        minIdleMs: qqConfig.value?.proactive.minIdleMs ?? 300000,
        minGapMs: qqConfig.value?.proactive.minGapMs ?? 600000,
        maxGapMs: qqConfig.value?.proactive.maxGapMs ?? 1200000,
        perDayCap: Number(qqForm.value.proactivePerDayCap) || 4,
      },
      voicePolicy: {
        enabled: qqForm.value.voiceEnabled,
        privateChance: Number(qqForm.value.voicePrivateChance) || 0,
        groupChance: Number(qqForm.value.voiceGroupChance) || 0,
        minGapMs: qqConfig.value?.voicePolicy.minGapMs ?? 180000,
        maxChars: qqConfig.value?.voicePolicy.maxChars ?? 80,
      },
    })
    qqConfig.value = snap
    qqForm.value.token = ''
    qqNotice.value = snap.ok ? '已保存 QQ 机器人参数并热重载 OneBot 连接' : `保存失败：${snap.error}`
    // Sync channel assignment display if tracks changed here
    assignments.value.qqJudge = snap.tracks.judge
    assignments.value.qqDraft = snap.tracks.draft
    assignments.value.qqReview = snap.tracks.review
  }
  catch (err) {
    qqNotice.value = `保存失败：${errorMessageFrom(err)}`
  }
  finally {
    qqSaving.value = false
  }
}

// 3. Brain Runtime + Engine state
const runtimeInfo = ref<Record<string, any> | null>(null)
const engineForm = ref({
  mode: 'integrated' as 'integrated' | 'external' | 'remote',
  engineMode: 'auto' as 'auto' | 'opencode' | 'lite',
  remoteUrl: '',
})
const engineSaving = ref(false)
const installingCore = ref(false)
const engineNotice = ref('')

async function loadEngineRuntime() {
  try {
    const snap = await invokeGetBrainRuntime()
    runtimeInfo.value = snap
    engineForm.value = {
      mode: snap.mode || 'integrated',
      engineMode: snap.engineMode || 'auto',
      remoteUrl: snap.remoteUrl || '',
    }
  }
  catch {}
}

async function saveEngineRuntime() {
  engineSaving.value = true
  engineNotice.value = ''
  try {
    const res = await invokeSaveBrainRuntime({
      mode: engineForm.value.mode,
      engineMode: engineForm.value.engineMode,
      remoteUrl: engineForm.value.remoteUrl.trim() || undefined,
    })
    if (res.activeUrl)
      setBrainBase(res.activeUrl)
    runtimeInfo.value = res
    engineNotice.value = res.ok === false
      ? `应用失败：${res.error || '未知错误'}`
      : `引擎模式已切换并就绪：${res.mode} (${res.engineType})`
    emit('syncBrain')
  }
  catch (err) {
    engineNotice.value = `应用失败：${errorMessageFrom(err)}`
  }
  finally {
    engineSaving.value = false
  }
}

async function bootstrapLive2dCore() {
  installingCore.value = true
  engineNotice.value = ''
  try {
    const res = await invokeInstallCore()
    engineNotice.value = res.message || (res.ok ? 'Live2D Core 已安装就绪' : '安装失败')
    await loadEngineRuntime()
  }
  catch (err) {
    engineNotice.value = `安装失败：${errorMessageFrom(err)}`
  }
  finally {
    installingCore.value = false
  }
}

// 4. Audio & Desktop Pet state
const audioInputs = ref<Array<{ deviceId: string, label: string }>>([])
const selectedAudioInput = ref(localStorage.getItem('settings/audio/input') || 'default')
const petNotice = ref('')

async function refreshAudioInputs() {
  try {
    const devs = await navigator.mediaDevices?.enumerateDevices?.()
    if (!devs)
      return
    audioInputs.value = devs
      .filter(d => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `麦克风 ${idx + 1} (${d.deviceId.slice(0, 6)})`,
      }))
  }
  catch {}
}

function updateSelectedAudioInput(id: string) {
  selectedAudioInput.value = id
  try {
    localStorage.setItem('settings/audio/input', id)
  }
  catch {}
}

async function resizeDesktopPet(payload: { width?: number, factor?: number, resetPosition?: boolean }) {
  try {
    const res = await invokePetResize(payload as any)
    petNotice.value = `桌面桌宠已更新：${res.width}×${res.height}px（位置与尺寸已永久记忆）`
  }
  catch (err) {
    petNotice.value = `调整失败：${errorMessageFrom(err)}`
  }
}

const SETTINGS_LINKS = [
  { label: 'Live2D / 3D 模型与换装', route: '/settings/models', desc: '切换角色模型、调整口型动作参数' },
  { label: '语音合成 (TTS) 参数', route: '/settings/modules/speech', desc: '声线、语速与本地 TTS 端点配置' },
  { label: '语音识别 (ASR) 模块', route: '/settings/modules/hearing', desc: 'VAD 唤醒与本地语音识别服务' },
  { label: 'MCP 工具池配置', route: '/settings/modules/mcp', desc: '管理 external/local MCP Server 列表' },
  { label: 'Home Assistant 家居', route: '/settings/modules/home-assistant', desc: '智能家居桥接与设备授权' },
  { label: '完整原生系统总设置', route: '/settings/system', desc: 'AIRI 全量底层高级设置项' },
]

onMounted(() => {
  void loadProviders()
  void loadQqConfig()
  void loadEngineRuntime()
  void refreshAudioInputs()
})
</script>

<template>
  <div
    data-airi-page="settings"
    data-testid="airi-settings-center"
    class="h-full min-h-0 w-full flex flex-1 overflow-hidden bg-[#f9fbfe] text-[#243b53]"
  >
    <div class="mx-auto h-full min-h-0 max-w-7xl w-full flex gap-5 px-5 py-5">
      <!-- Option 2 Left Sidebar Navigation -->
      <aside class="w-60 flex shrink-0 flex-col justify-between border border-slate-200/80 rounded-2xl bg-white p-3.5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
        <div>
          <div class="px-3 pb-2.5 pt-1 text-[11px] text-slate-400 font-bold tracking-wider uppercase">
            AIRI 统一设置中心
          </div>
          <nav class="space-y-1">
            <button
              type="button"
              data-settings-tab="providers"
              :class="[
                'w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition',
                activeSection === 'providers'
                  ? 'border border-[#aac8f0] bg-[#eaf2fc] text-[#1d5fb8] font-bold'
                  : 'text-slate-600 hover:bg-[#f0f5fa] hover:text-slate-900',
              ]"
              @click="activeSection = 'providers'"
            >
              <span>模型源与 API 池</span>
              <span
                :class="[
                  'rounded-full px-2 py-0.5 text-[10px]',
                  activeSection === 'providers' ? 'border border-pink-200 bg-white text-pink-600' : 'bg-slate-100 text-slate-500',
                ]"
              >
                {{ providers.length }}
              </span>
            </button>

            <button
              type="button"
              data-settings-tab="qq"
              :class="[
                'w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition',
                activeSection === 'qq'
                  ? 'border border-[#aac8f0] bg-[#eaf2fc] text-[#1d5fb8] font-bold'
                  : 'text-slate-600 hover:bg-[#f0f5fa] hover:text-slate-900',
              ]"
              @click="activeSection = 'qq'"
            >
              <span>QQ 机器人参数</span>
              <span
                :class="[
                  'h-2 w-2 rounded-full',
                  qqConfig?.runtimeStatus?.wsConnected ? 'bg-emerald-500' : qqConfig?.enable ? 'bg-amber-400' : 'bg-slate-300',
                ]"
              />
            </button>

            <button
              type="button"
              data-settings-tab="engine"
              :class="[
                'w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition',
                activeSection === 'engine'
                  ? 'border border-[#aac8f0] bg-[#eaf2fc] text-[#1d5fb8] font-bold'
                  : 'text-slate-600 hover:bg-[#f0f5fa] hover:text-slate-900',
              ]"
              @click="activeSection = 'engine'"
            >
              <span>OpenCode 引擎模式</span>
            </button>

            <button
              type="button"
              data-settings-tab="persona-pet"
              :class="[
                'w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition',
                activeSection === 'persona-pet'
                  ? 'border border-[#aac8f0] bg-[#eaf2fc] text-[#1d5fb8] font-bold'
                  : 'text-slate-600 hover:bg-[#f0f5fa] hover:text-slate-900',
              ]"
              @click="activeSection = 'persona-pet'"
            >
              <span>声音 / 桌面桌宠</span>
            </button>

            <button
              type="button"
              data-settings-tab="advanced"
              :class="[
                'w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition',
                activeSection === 'advanced'
                  ? 'border border-[#aac8f0] bg-[#eaf2fc] text-[#1d5fb8] font-bold'
                  : 'text-slate-600 hover:bg-[#f0f5fa] hover:text-slate-900',
              ]"
              @click="activeSection = 'advanced'"
            >
              <span>原生高阶模块</span>
            </button>
          </nav>
        </div>

        <div class="border-t border-slate-100 px-2.5 pt-3 text-[11px] text-slate-500 leading-relaxed">
          平时保持两栏极简清单；点击右上角 <strong class="text-slate-700">＋ 新增模型源</strong> 时弹出三步向导，修改实时同步 OpenCode 与 QQ 端。
        </div>
      </aside>

      <!-- Option 2 Right Main Content Pane -->
      <div class="min-w-0 flex flex-1 flex-col gap-4 overflow-y-auto pr-1">
        <!-- SECTION 1: Model Providers + Channel Assignment (Option 2 Signature View) -->
        <template v-if="activeSection === 'providers'">
          <section class="border border-slate-200/80 rounded-2xl bg-white p-5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
            <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 class="text-base text-slate-900 font-extrabold">
                  已接入模型源
                </h2>
                <p class="mt-0.5 text-xs text-slate-500">
                  支持任意 OpenAI 兼容 / Anthropic / Gemini / Ollama 本地地址热切换与连通测速
                </p>
              </div>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="border border-slate-200 rounded-xl bg-white px-3.5 py-2 text-xs text-slate-700 font-semibold transition hover:border-sky-300 hover:bg-sky-50/60"
                  :disabled="providersBusy"
                  @click="void importFromOpenCode()"
                >
                  从 OpenCode 导入
                </button>
                <button
                  type="button"
                  data-testid="add-provider-btn"
                  data-airi-role="primary"
                  class="rounded-lg bg-[#1d5fb8] px-4 py-2 text-xs text-white font-semibold transition hover:bg-[#174e98] disabled:opacity-50"
                  @click="openAddWizard()"
                >
                  ＋ 新增模型源
                </button>
              </div>
            </div>

            <div v-if="providersNotice" class="mb-3 border border-sky-200 rounded-xl bg-sky-50 px-3.5 py-2 text-xs text-sky-800 font-medium">
              {{ providersNotice }}
            </div>

            <div class="space-y-2.5">
              <div
                v-for="item in providers"
                :key="item.id"
                :data-provider-id="item.id"
                class="grid grid-cols-1 items-center gap-3 border border-slate-200/80 rounded-2xl bg-[#fbfcff] px-4 py-3 lg:grid-cols-[220px_1fr_140px_180px]"
              >
                <div class="flex items-center gap-2">
                  <span class="truncate text-sm text-slate-900 font-bold">{{ item.name }}</span>
                  <span :class="['shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold', protocolBadgeClass(item.protocol)]">
                    {{ protocolBadgeLabel(item.protocol) }}
                  </span>
                </div>

                <div class="min-w-0">
                  <div class="truncate font-mono text-xs text-slate-600">
                    {{ item.baseUrl }}
                    <span v-if="item.hasApiKey" class="ml-1.5 text-slate-400">· Key: {{ item.keyMasked }}</span>
                    <span v-else class="ml-1.5 text-slate-400">· 免密钥</span>
                  </div>
                  <div class="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                    模型: {{ item.models.length ? item.models.join(', ') : '(尚未配置模型)' }}
                  </div>
                </div>

                <div>
                  <span
                    v-if="!item.enabled"
                    class="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-[11px] text-slate-500 font-bold"
                  >
                    ● 已停用
                  </span>
                  <span
                    v-else-if="item.lastStatus === 'ok'"
                    class="inline-flex rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] text-emerald-700 font-bold"
                  >
                    ● 正常 · {{ item.lastLatencyMs ?? '--' }}ms
                  </span>
                  <span
                    v-else-if="item.lastStatus === 'error'"
                    class="inline-flex rounded-full bg-amber-100 px-2.5 py-1 text-[11px] text-amber-800 font-bold"
                    :title="item.lastError"
                  >
                    ● 探测异常
                  </span>
                  <span
                    v-else
                    class="inline-flex rounded-full bg-sky-100 px-2.5 py-1 text-[11px] text-sky-700 font-bold"
                  >
                    ● 就绪 · 待测速
                  </span>
                </div>

                <div class="flex items-center justify-end gap-2.5 text-xs text-slate-600 font-semibold">
                  <button
                    type="button"
                    class="hover:text-sky-600 disabled:opacity-50"
                    :disabled="probingRowId === item.id"
                    @click="void testProviderRow(item)"
                  >
                    {{ probingRowId === item.id ? '测速中…' : '测试' }}
                  </button>
                  <button
                    type="button"
                    class="hover:text-pink-600"
                    @click="openEditWizard(item)"
                  >
                    编辑
                  </button>
                  <button
                    v-if="!item.builtIn"
                    type="button"
                    class="text-rose-500 hover:text-rose-700"
                    @click="void removeProviderRow(item)"
                  >
                    删除
                  </button>
                  <button
                    type="button"
                    :aria-label="item.enabled ? '停用模型源' : '启用模型源'"
                    :class="[
                      'relative h-5 w-9 inline-flex shrink-0 items-center rounded-full transition-colors',
                      item.enabled ? 'bg-sky-400' : 'bg-slate-300',
                    ]"
                    @click="void toggleProviderEnabled(item)"
                  >
                    <span
                      :class="[
                        'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
                        item.enabled ? 'translate-x-4.5' : 'translate-x-0.5',
                      ]"
                    />
                  </button>
                </div>
              </div>
            </div>
          </section>

          <!-- Panel 2: Channel Assignment (matches Option 2 bottom card) -->
          <section class="border border-slate-200/80 rounded-2xl bg-white p-5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
            <div class="mb-3.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-sm text-slate-900 font-extrabold">
                  按通道分派默认模型与回退
                </h3>
                <p class="mt-0.5 text-xs text-slate-500">
                  当前大脑模型：<span class="font-mono text-sky-700 font-semibold">{{ activeModel || '自动路由' }}</span>
                </p>
              </div>
              <div class="flex items-center gap-2.5">
                <span class="hidden text-xs text-sky-600 font-bold sm:inline">保存即同步 OpenCode 与 QQ</span>
                <button
                  type="button"
                  data-testid="save-assignments-btn"
                  data-airi-role="primary"
                  class="rounded-lg bg-[#1d5fb8] px-4 py-2 text-xs text-white font-semibold transition hover:bg-[#174e98] disabled:opacity-50"
                  :disabled="providersBusy"
                  @click="void saveChannelAssignments()"
                >
                  保存通道分配
                </button>
              </div>
            </div>

            <div class="min-w-0 space-y-2.5">
              <div class="grid grid-cols-1 min-w-0 items-center gap-3 border border-[#d5e1f0] rounded-[10px] bg-[#fbfcff] px-3.5 py-2.5 xl:grid-cols-[minmax(170px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <div class="min-w-0">
                  <div class="text-xs text-slate-800 font-bold">工作舱 OpenCode 主大脑</div>
                  <div class="text-[11px] text-slate-400">代码分析 / 多子窗口总控</div>
                </div>
                <select
                  v-model="assignments.workspacePrimary"
                  class="h-9 w-full min-w-0 max-w-full border border-[#d5e1f0] rounded-lg bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-[#1d5fb8]"
                >
                  <option :value="assignments.workspacePrimary">{{ assignments.workspacePrimary }} (当前)</option>
                  <option v-for="opt in allProviderModelRefs" :key="`wp-${opt.ref}`" :value="opt.ref">
                    主力：{{ opt.label }}
                  </option>
                </select>
                <select
                  v-model="assignments.workspaceFallback"
                  class="h-9 w-full min-w-0 max-w-full border border-[#d5e1f0] rounded-lg bg-white px-2.5 font-mono text-xs text-slate-700 outline-none focus:border-[#1d5fb8]"
                >
                  <option :value="assignments.workspaceFallback">{{ assignments.workspaceFallback || '无回退' }} (当前回退)</option>
                  <option v-for="opt in allProviderModelRefs" :key="`wf-${opt.ref}`" :value="opt.ref">
                    回退：{{ opt.label }}
                  </option>
                </select>
              </div>

              <div class="grid grid-cols-1 min-w-0 items-center gap-3 border border-[#d5e1f0] rounded-[10px] bg-[#fbfcff] px-3.5 py-2.5 xl:grid-cols-[minmax(170px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <div class="min-w-0">
                  <div class="text-xs text-slate-800 font-bold">直播间 &amp; 桌宠语音对话</div>
                  <div class="text-[11px] text-slate-400">低延迟流式吐字与互动</div>
                </div>
                <select
                  v-model="assignments.studioPrimary"
                  class="h-9 w-full min-w-0 max-w-full border border-[#d5e1f0] rounded-lg bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-[#1d5fb8]"
                >
                  <option :value="assignments.studioPrimary">{{ assignments.studioPrimary }} (当前)</option>
                  <option v-for="opt in allProviderModelRefs" :key="`sp-${opt.ref}`" :value="opt.ref">
                    主力：{{ opt.label }}
                  </option>
                </select>
                <select
                  v-model="assignments.studioFallback"
                  class="h-9 w-full min-w-0 max-w-full border border-[#d5e1f0] rounded-lg bg-white px-2.5 font-mono text-xs text-slate-700 outline-none focus:border-[#1d5fb8]"
                >
                  <option :value="assignments.studioFallback">{{ assignments.studioFallback || '无回退' }} (当前回退)</option>
                  <option v-for="opt in allProviderModelRefs" :key="`sf-${opt.ref}`" :value="opt.ref">
                    回退：{{ opt.label }}
                  </option>
                </select>
              </div>

              <div class="grid grid-cols-1 min-w-0 items-center gap-3 border border-[#d5e1f0] rounded-[10px] bg-[#fbfcff] px-3.5 py-2.5 xl:grid-cols-[minmax(170px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <div class="min-w-0">
                  <div class="text-xs text-slate-800 font-bold">QQ 三轨聊天（判别 / 起草）</div>
                  <div class="text-[11px] text-slate-400">同步写入 OneBot tracks 配置</div>
                </div>
                <select
                  v-model="assignments.qqJudge"
                  class="h-9 w-full min-w-0 max-w-full border border-[#d5e1f0] rounded-lg bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-[#1d5fb8]"
                >
                  <option :value="assignments.qqJudge">判别轨：{{ assignments.qqJudge }}</option>
                  <option v-for="opt in allProviderModelRefs" :key="`qj-${opt.ref}`" :value="opt.bareModel">
                    判别：{{ opt.label }}
                  </option>
                </select>
                <select
                  v-model="assignments.qqDraft"
                  class="h-9 w-full min-w-0 max-w-full border border-[#d5e1f0] rounded-lg bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-[#1d5fb8]"
                >
                  <option :value="assignments.qqDraft">起草轨：{{ assignments.qqDraft }}</option>
                  <option v-for="opt in allProviderModelRefs" :key="`qd-${opt.ref}`" :value="opt.bareModel">
                    起草：{{ opt.label }}
                  </option>
                </select>
              </div>
            </div>
          </section>
        </template>

        <!-- SECTION 2: Full QQ Bot / OneBot Parameters -->
        <template v-else-if="activeSection === 'qq'">
          <section class="border border-slate-200/80 rounded-2xl bg-white p-5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
            <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div class="flex items-center gap-2">
                  <h2 class="text-base text-slate-900 font-extrabold">
                    QQ 机器人参数 · OneBot11
                  </h2>
                  <span
                    :class="[
                      'rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                      qqConfig?.runtimeStatus?.wsConnected ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800',
                    ]"
                  >
                    {{ qqConfig?.runtimeStatus?.wsConnected ? '● WebSocket 已连接' : '● 未连接 / 待开启' }}
                  </span>
                </div>
                <p class="mt-0.5 text-xs text-slate-500">
                  直接读写 OneBot11 配置，点击保存立即热重载 WebSocket 与群聊策略，无需重启软件
                </p>
              </div>
              <button
                type="button"
                data-testid="save-qq-config-btn"
                class="rounded-xl from-pink-500 to-sky-500 bg-gradient-to-r px-4 py-2 text-xs text-white font-bold shadow-xs transition hover:brightness-105 disabled:opacity-50"
                :disabled="qqSaving"
                @click="void saveQqConfig()"
              >
                {{ qqSaving ? '保存并热重载中…' : '保存 QQ 参数并热重载' }}
              </button>
            </div>

            <div v-if="qqNotice" class="mb-3 border border-sky-200 rounded-xl bg-sky-50 px-3.5 py-2 text-xs text-sky-800 font-medium">
              {{ qqNotice }}
            </div>

            <!-- Master switches -->
            <div class="mb-4 flex flex-wrap gap-2.5 text-xs">
              <label class="flex cursor-pointer items-center gap-2 border border-slate-200 rounded-xl bg-slate-50 px-3 py-2 font-semibold">
                <input v-model="qqForm.enable" type="checkbox" class="accent-pink-500">
                <span>启用 QQ 机器人服务</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 border border-slate-200 rounded-xl bg-slate-50 px-3 py-2 font-semibold">
                <input v-model="qqForm.quietAll" type="checkbox" class="accent-pink-500">
                <span>全局免打扰（QQ 侧暂时禁言）</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 border border-slate-200 rounded-xl bg-slate-50 px-3 py-2 font-semibold">
                <input v-model="qqForm.replyToOwnerInGroup" type="checkbox" class="accent-pink-500">
                <span>群聊优先响应主人说话</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 border border-slate-200 rounded-xl bg-slate-50 px-3 py-2 font-semibold">
                <input v-model="qqForm.reactionOnMention" type="checkbox" class="accent-pink-500">
                <span>被 @ 时自动贴表情回应</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 border border-slate-200 rounded-xl bg-slate-50 px-3 py-2 font-semibold">
                <input v-model="qqForm.desktopVoiceSync" type="checkbox" class="accent-pink-500">
                <span>QQ 语音同步在电脑端播报</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 border border-slate-200 rounded-xl bg-slate-50 px-3 py-2 font-semibold">
                <input v-model="qqForm.thinking" type="checkbox" class="accent-pink-500">
                <span>QQ 对话开启深度思考链</span>
              </label>
            </div>

            <!-- OneBot Connection & Identity -->
            <div class="grid grid-cols-1 gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] p-4 text-xs md:grid-cols-5">
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">OneBot HTTP 地址</span>
                <input v-model="qqForm.httpUrl" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">OneBot WS 地址</span>
                <input v-model="qqForm.wsUrl" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">Access Token</span>
                <input
                  v-model="qqForm.token"
                  type="password"
                  class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300"
                  :placeholder="qqConfig?.hasToken ? `已保存 (${qqConfig.tokenMasked})，留空不变` : '可选'"
                >
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">机器人 QQ (selfId)</span>
                <input v-model="qqForm.selfId" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">主人 QQ (ownerId)</span>
                <input v-model="qqForm.ownerId" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
            </div>

            <!-- Whitelists & Wake Triggers -->
            <div class="mt-3.5 grid grid-cols-1 gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] p-4 text-xs md:grid-cols-2">
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">群聊白名单（whitelistGroups · 逗号/换行分隔群号）</span>
                <input v-model="qqForm.whitelistGroupsText" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-3 font-mono outline-none focus:border-sky-300" placeholder="200000002, 942819536">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">只看不插嘴群（observeGroups · 仅 @ 时回复）</span>
                <input v-model="qqForm.observeGroupsText" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-3 font-mono outline-none focus:border-sky-300" placeholder="留空表示按统一规则">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">唤醒称呼（names · 群里喊这些词会响应）</span>
                <input v-model="qqForm.namesText" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-3 outline-none focus:border-sky-300" placeholder="大肥鱼, 肥鱼, AIRI">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">触发关键词（keywords）</span>
                <input v-model="qqForm.keywordsText" type="text" class="h-9 border border-slate-200 rounded-xl bg-white px-3 outline-none focus:border-sky-300" placeholder="大肥鱼, 小鱼, 在吗">
              </label>
            </div>

            <!-- Throttling, Observe, Proactive, Voice Policy & Tracks -->
            <div class="mt-3.5 grid grid-cols-2 gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] p-4 text-xs md:grid-cols-4">
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">随机插话概率 (0~1)</span>
                <input v-model.number="qqForm.groupProbability" type="number" step="0.01" min="0" max="1" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">每分钟回复上限</span>
                <input v-model.number="qqForm.rateLimitPerMinute" type="number" min="1" max="60" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">聚合窗口 (batchWindowMs)</span>
                <input v-model.number="qqForm.batchWindowMs" type="number" step="500" min="500" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">自动发言间隔 (ms)</span>
                <input v-model.number="qqForm.minReplyIntervalMs" type="number" step="1000" min="0" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">连续自动最多轮数</span>
                <input v-model.number="qqForm.maxAutoReplies" type="number" min="1" max="20" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">暗中观察 · 最短间隔 (ms)</span>
                <input v-model.number="qqForm.observeMinGapMs" type="number" step="10000" min="10000" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">暗中观察 · 触发最少行数</span>
                <input v-model.number="qqForm.observeMinLines" type="number" min="1" max="50" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-slate-600 font-bold">私聊主动语音概率 (0~1)</span>
                <input v-model.number="qqForm.voicePrivateChance" type="number" step="0.05" min="0" max="1" class="h-9 border border-slate-200 rounded-xl bg-white px-2.5 font-mono outline-none focus:border-sky-300">
              </label>

              <div class="col-span-2 flex flex-col gap-1">
                <span class="text-slate-600 font-bold">QQ 判别轨模型 (tracks.judge)</span>
                <div class="flex flex-col gap-1.5 md:flex-row">
                  <select
                    v-model="judgeTrackSelect"
                    data-testid="qq-track-judge-select"
                    class="h-9 min-w-0 flex-1 border border-slate-200 rounded-xl bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-sky-300"
                  >
                    <option value="" disabled>
                      选择模型…
                    </option>
                    <option v-for="opt in qqTrackModelOptions" :key="`tj-${opt.model}`" :value="opt.model">
                      {{ opt.label }}
                    </option>
                    <option :value="CUSTOM_TRACK_SENTINEL">
                      自定义…
                    </option>
                  </select>
                  <input
                    v-if="judgeTrackSelect === CUSTOM_TRACK_SENTINEL"
                    v-model="qqForm.trackJudge"
                    type="text"
                    class="h-9 min-w-0 flex-1 border border-slate-200 rounded-xl bg-white px-2.5 font-mono text-xs outline-none focus:border-sky-300"
                    placeholder="纯模型 id，如 deepseek-v4.1-flash-free"
                  >
                </div>
                <span class="text-[11px] text-slate-400">选项来自已配置 provider，写入值为纯模型 id</span>
              </div>
              <div class="col-span-2 flex flex-col gap-1">
                <span class="text-slate-600 font-bold">QQ 起草轨模型 (tracks.draft)</span>
                <div class="flex flex-col gap-1.5 md:flex-row">
                  <select
                    v-model="draftTrackSelect"
                    data-testid="qq-track-draft-select"
                    class="h-9 min-w-0 flex-1 border border-slate-200 rounded-xl bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-sky-300"
                  >
                    <option value="" disabled>
                      选择模型…
                    </option>
                    <option v-for="opt in qqTrackModelOptions" :key="`td-${opt.model}`" :value="opt.model">
                      {{ opt.label }}
                    </option>
                    <option :value="CUSTOM_TRACK_SENTINEL">
                      自定义…
                    </option>
                  </select>
                  <input
                    v-if="draftTrackSelect === CUSTOM_TRACK_SENTINEL"
                    v-model="qqForm.trackDraft"
                    type="text"
                    class="h-9 min-w-0 flex-1 border border-slate-200 rounded-xl bg-white px-2.5 font-mono text-xs outline-none focus:border-sky-300"
                    placeholder="纯模型 id，如 deepseek-v4.1-flash-free"
                  >
                </div>
                <span class="text-[11px] text-slate-400">深聊时会与深聊轨一起作为候选</span>
              </div>
              <div class="col-span-2 flex flex-col gap-1">
                <span class="text-slate-600 font-bold">深聊轨模型 (tracks.deep)</span>
                <div class="flex flex-col gap-1.5 md:flex-row">
                  <select
                    v-model="deepTrackSelect"
                    data-testid="qq-track-deep-select"
                    class="h-9 min-w-0 flex-1 border border-slate-200 rounded-xl bg-white px-2.5 font-mono text-xs text-slate-800 outline-none focus:border-sky-300"
                  >
                    <option value="" disabled>
                      选择模型…
                    </option>
                    <option v-for="opt in qqTrackModelOptions" :key="`tp-${opt.model}`" :value="opt.model">
                      {{ opt.label }}
                    </option>
                    <option :value="CUSTOM_TRACK_SENTINEL">
                      自定义…
                    </option>
                  </select>
                  <input
                    v-if="deepTrackSelect === CUSTOM_TRACK_SENTINEL"
                    v-model="qqForm.trackDeep"
                    type="text"
                    class="h-9 min-w-0 flex-1 border border-slate-200 rounded-xl bg-white px-2.5 font-mono text-xs outline-none focus:border-sky-300"
                    placeholder="纯模型 id，如 deepseek-v4.1-flash-free"
                  >
                </div>
                <span class="text-[11px] text-slate-400">留空则不覆盖现有 deep 轨</span>
              </div>
            </div>
          </section>
        </template>

        <!-- SECTION 3: Engine & Brain Runtime -->
        <template v-else-if="activeSection === 'engine'">
          <section class="border border-slate-200/80 rounded-2xl bg-white p-5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
            <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 class="text-base text-slate-900 font-extrabold">
                  OpenCode 与大脑连接模式
                </h2>
                <p class="mt-0.5 text-xs text-slate-500">
                  当前连接地址：<span class="font-mono text-sky-700">{{ runtimeInfo?.activeUrl || 'http://127.0.0.1:18800' }}</span>
                </p>
              </div>
              <div class="flex items-center gap-2">
                <span
                  :class="[
                    'rounded-full px-3 py-1 text-xs font-bold',
                    runtimeInfo?.ready ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800',
                  ]"
                >
                  {{ runtimeInfo?.ready ? `在线 · ${runtimeInfo.engineType}` : '连接中 / 待配置' }}
                </span>
                <button
                  type="button"
                  class="rounded-xl from-pink-500 to-sky-500 bg-gradient-to-r px-4 py-2 text-xs text-white font-bold shadow-xs hover:brightness-105 disabled:opacity-50"
                  :disabled="engineSaving"
                  @click="void saveEngineRuntime()"
                >
                  {{ engineSaving ? '应用中…' : '应用运行模式' }}
                </button>
              </div>
            </div>

            <div v-if="engineNotice" class="mb-3 border border-sky-200 rounded-xl bg-sky-50 px-3.5 py-2 text-xs text-sky-800 font-medium">
              {{ engineNotice }}
            </div>

            <div class="grid grid-cols-1 gap-3 text-xs md:grid-cols-3">
              <label class="flex flex-col gap-1">
                <span class="text-slate-700 font-bold">运行形态 (Runtime Mode)</span>
                <select v-model="engineForm.mode" class="h-9 border border-slate-200 rounded-xl bg-slate-50/70 px-3 outline-none focus:border-sky-300">
                  <option value="integrated">内置一体化引擎 (推荐)</option>
                  <option value="external">外置兼容大脑 (:18800)</option>
                  <option value="remote">连接远程 NAS / 服务器</option>
                </select>
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-slate-700 font-bold">调度内核 (Engine Core)</span>
                <select
                  v-model="engineForm.engineMode"
                  :disabled="engineForm.mode !== 'integrated'"
                  class="h-9 border border-slate-200 rounded-xl bg-slate-50/70 px-3 outline-none disabled:opacity-50 focus:border-sky-300"
                >
                  <option value="auto">自动 (OpenCode / Lite)</option>
                  <option value="opencode">OpenCode SDK 2.3.x</option>
                  <option value="lite">极轻内置直接内核</option>
                </select>
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-slate-700 font-bold">远程服务端地址</span>
                <input
                  v-model="engineForm.remoteUrl"
                  :disabled="engineForm.mode !== 'remote'"
                  type="text"
                  class="h-9 border border-slate-200 rounded-xl bg-slate-50/70 px-3 font-mono outline-none disabled:opacity-50 focus:border-sky-300"
                  placeholder="http://NAS-IP:18800"
                >
              </label>
            </div>

            <div class="mt-4 flex flex-wrap items-center justify-between gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] px-4 py-3 text-xs">
              <div>
                <div class="text-slate-800 font-bold">Live2D Cubism Core 状态</div>
                <div class="mt-0.5 text-[11px] text-slate-500">
                  状态：{{ runtimeInfo?.live2dCoreInstalled ? '已安装就绪' : '未检测到本地 Core' }}
                </div>
              </div>
              <button
                type="button"
                class="border border-sky-200 rounded-xl bg-sky-50 px-3.5 py-2 text-xs text-sky-700 font-bold hover:bg-sky-100 disabled:opacity-50"
                :disabled="installingCore"
                @click="void bootstrapLive2dCore()"
              >
                {{ installingCore ? '拉取中…' : '自动安装 / 修复 Core' }}
              </button>
            </div>
          </section>
        </template>

        <!-- SECTION 4: Voice, Live Studio & Desktop Live2D Controls -->
        <template v-else-if="activeSection === 'persona-pet'">
          <section class="border border-slate-200/80 rounded-2xl bg-white p-5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
            <h2 class="mb-4 text-base text-slate-900 font-extrabold">
              语音、直播间与桌面 Live2D 设置
            </h2>

            <div class="space-y-3 text-xs">
              <div class="flex flex-wrap items-center justify-between gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] px-4 py-3">
                <div>
                  <div class="text-slate-800 font-bold">回复自动朗读与 Live2D 口型同步</div>
                  <div class="text-[11px] text-slate-500">直播间开启后自动把文字转为语音并用真实音量波形驱动嘴型</div>
                </div>
                <button
                  type="button"
                  :class="[
                    'rounded-full px-4 py-1.5 font-bold transition',
                    props.autoSpeak ? 'bg-pink-500 text-white' : 'bg-slate-200 text-slate-600',
                  ]"
                  @click="emit('update:autoSpeak', !props.autoSpeak)"
                >
                  {{ props.autoSpeak ? '已开启 🔊' : '已静音 🔇' }}
                </button>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] px-4 py-3">
                <div>
                  <div class="text-slate-800 font-bold">语音语速与慢速防人机化（WSOLA 无损变速）</div>
                  <div class="text-[11px] text-slate-500">慢速档位保持原声线共振峰后平滑放慢，避免合成拉伸金属失真</div>
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <button
                    v-for="preset in [
                      { label: '轻柔慢说 (0.88x)', value: 0.88 },
                      { label: '舒缓 (0.94x)', value: 0.94 },
                      { label: '自然 (1.0x)', value: 1 },
                      { label: '轻快 (1.08x)', value: 1.08 },
                    ]"
                    :key="preset.value"
                    type="button"
                    :class="[
                      'rounded-xl border px-2.5 py-1.5 font-semibold transition',
                      Math.abs(props.speechSpeed - preset.value) < 0.02
                        ? 'border-pink-400 bg-pink-50 text-pink-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-pink-300',
                    ]"
                    @click="emit('update:speechSpeed', preset.value)"
                  >
                    {{ preset.label }}
                  </button>
                </div>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] px-4 py-3">
                <div>
                  <div class="text-slate-800 font-bold">启动后默认打开本伴侣主页</div>
                  <div class="text-[11px] text-slate-500">开启后启动客户端直接进入直播间 / 设置工作区</div>
                </div>
                <button
                  type="button"
                  :class="[
                    'rounded-full px-4 py-1.5 font-bold transition',
                    props.defaultToOpenCode ? 'bg-sky-500 text-white' : 'bg-slate-200 text-slate-600',
                  ]"
                  @click="emit('update:defaultToOpenCode', !props.defaultToOpenCode)"
                >
                  {{ props.defaultToOpenCode ? '已设为默认' : '普通入口' }}
                </button>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3 border border-slate-100 rounded-2xl bg-[#fbfcff] px-4 py-3">
                <div>
                  <div class="text-slate-800 font-bold">语音输入麦克风设备</div>
                  <div class="text-[11px] text-slate-500">用于直播间语音按住说话或识别通道</div>
                </div>
                <select
                  :value="selectedAudioInput"
                  class="h-9 max-w-72 border border-slate-200 rounded-xl bg-white px-3 outline-none focus:border-sky-300"
                  @focus="void refreshAudioInputs()"
                  @change="updateSelectedAudioInput(($event.target as HTMLSelectElement).value)"
                >
                  <option value="default">系统默认麦克风</option>
                  <option v-for="d in audioInputs" :key="d.deviceId" :value="d.deviceId">
                    {{ d.label }}
                  </option>
                </select>
              </div>

              <div class="border border-slate-100 rounded-2xl bg-[#fbfcff] p-4">
                <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div class="text-slate-800 font-bold">桌面 Live2D 大小与位置记忆</div>
                    <div class="text-[11px] text-slate-500">
                      按住 <kbd class="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">Ctrl</kbd> + 鼠标滚轮即可在桌面上直接放大缩小，位置和尺寸都会永久记住
                    </div>
                  </div>
                  <span v-if="petNotice" class="text-[11px] text-sky-700 font-semibold">{{ petNotice }}</span>
                </div>
                <div class="flex flex-wrap gap-2">
                  <button
                    v-for="preset in [
                      { label: '小号 (260px)', width: 260 },
                      { label: '标准 (420px)', width: 420 },
                      { label: '大号 (560px)', width: 560 },
                      { label: '超大 (720px)', width: 720 },
                    ]"
                    :key="preset.width"
                    type="button"
                    class="border border-slate-200 rounded-xl bg-white px-3 py-1.5 text-slate-700 font-semibold hover:border-pink-300 hover:bg-pink-50"
                    @click="void resizeDesktopPet({ width: preset.width })"
                  >
                    {{ preset.label }}
                  </button>
                  <button
                    type="button"
                    class="border border-sky-200 rounded-xl bg-sky-50 px-3 py-1.5 text-sky-700 font-semibold hover:bg-sky-100"
                    @click="void resizeDesktopPet({ resetPosition: true } as any)"
                  >
                    重置回右下角
                  </button>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- SECTION 5: Native AIRI Modules -->
        <template v-else>
          <section class="border border-slate-200/80 rounded-2xl bg-white p-5 shadow-[0_4px_18px_rgba(15,23,42,0.03)]">
            <div class="mb-4 flex items-center justify-between">
              <div>
                <h2 class="text-base text-slate-900 font-extrabold">
                  AIRI 原生高阶模块入口
                </h2>
                <p class="mt-0.5 text-xs text-slate-500">
                  直达原生模型换装、语音底层、MCP 与桌面悬浮形态窗口
                </p>
              </div>
              <div class="flex gap-2">
                <button
                  type="button"
                  class="border border-sky-200 rounded-xl bg-sky-50 px-3.5 py-2 text-xs text-sky-700 font-bold hover:bg-sky-100"
                  @click="void invokeOpenInlay()"
                >
                  唤出悬浮桌宠
                </button>
                <button
                  type="button"
                  class="border border-slate-200 rounded-xl bg-white px-3.5 py-2 text-xs text-slate-700 font-bold hover:border-sky-300"
                  @click="void invokeOpenEditor()"
                >
                  Live2D 编辑器
                </button>
              </div>
            </div>

            <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
              <button
                v-for="item in SETTINGS_LINKS"
                :key="item.route"
                type="button"
                class="flex flex-col border border-slate-200/80 rounded-2xl bg-[#fbfcff] p-4 text-left transition hover:border-pink-300 hover:bg-pink-50/40"
                @click="void invokeOpenSettings({ route: item.route })"
              >
                <div class="flex items-center justify-between text-xs text-slate-800 font-bold">
                  <span>{{ item.label }}</span>
                  <span class="text-slate-400">↗</span>
                </div>
                <p class="mt-1 text-[11px] text-slate-500">
                  {{ item.desc }}
                </p>
              </button>
            </div>
          </section>
        </template>
      </div>
    </div>

    <ProviderWizardModal
      :open="wizardOpen"
      :editing-provider="wizardEditing"
      :busy="providersBusy"
      :probe-fn="invokeProbeProvider"
      @close="wizardOpen = false"
      @save="handleSaveProviderWizard"
    />
  </div>
</template>
