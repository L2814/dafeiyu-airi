<script setup lang="ts">
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useConsciousnessStore } from '@proj-airi/stage-ui/stores/modules/consciousness'
import { useConsciousnessSettingsStore } from '@proj-airi/stage-ui/stores/modules/consciousness-settings'
import { useVisionStore } from '@proj-airi/stage-ui/stores/modules/vision/store'
import { useProviderStore } from '@proj-airi/stage-ui/stores/providers/provider'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

const router = useRouter()
const { t } = useI18n()
const cards = useAiriCardStore()
const consciousness = useConsciousnessStore()
const reasoningSettings = useConsciousnessSettingsStore()
const vision = useVisionStore()
const providers = useProviderStore()
const { activeCard } = storeToRefs(cards)
const { activeProvider, activeModel } = storeToRefs(consciousness)
const { reasoning } = storeToRefs(reasoningSettings)
const { enabled: visionEnabled, activeProvider: visionProvider, activeModel: visionModel, useForChat: visionForChat } = storeToRefs(vision)
const modelSelectionNote = ref('')
const visionSelectionNote = ref('')
const modelProviderId = computed(() => activeCard.value?.extensions?.airi?.modules?.consciousness?.provider || activeProvider.value)
const modelId = computed(() => activeCard.value?.extensions?.airi?.modules?.consciousness?.model || activeModel.value)
const visionProviderId = computed(() => activeCard.value?.extensions?.airi?.modules?.vision?.provider || visionProvider.value)
const visionModelId = computed(() => activeCard.value?.extensions?.airi?.modules?.vision?.model || visionModel.value)
const contextWindow = ref(-1)
const saveNote = ref('')
const visionProviders = computed(() => providers.configuredVisionProvidersMetadata ?? [])
const modelProviders = computed(() => providers.configuredChatProvidersMetadata ?? [])
const contextLabel = computed(() => contextWindow.value < 0 ? '不限制轮数' : `${contextWindow.value} 轮`)
const currentVisionModels = computed(() => visionProviderId.value ? providers.getModelsForProvider(visionProviderId.value) ?? [] : [])
const currentChatModels = computed(() => modelProviderId.value ? providers.getModelsForProvider(modelProviderId.value) ?? [] : [])
const visionConfigured = computed(() => visionEnabled.value && !!visionProviderId.value && !!visionModelId.value)

onMounted(async () => {
  await cards.ready
  contextWindow.value = activeCard.value?.extensions?.airi?.contextWindow ?? -1
  const chatProvider = modelProviderId.value
  const visionProvider = visionProviderId.value
  await Promise.all([
    chatProvider ? providers.fetchModelsForProvider(chatProvider) : Promise.resolve(),
    visionProvider ? providers.fetchModelsForProvider(visionProvider) : Promise.resolve(),
  ])
})

watch(activeCard, (card) => {
  contextWindow.value = card?.extensions?.airi?.contextWindow ?? -1
})

async function saveContextWindow() {
  const card = activeCard.value
  if (!card)
    return
  const value = Number(contextWindow.value)
  if (!Number.isInteger(value) || value < -1 || value > 10000) {
    saveNote.value = '请输入 -1 到 10000 的整数；-1 表示不限制。'
    return
  }
  const next = structuredClone(card)
  next.extensions.airi.contextWindow = value
  const ok = await cards.updateCard(cards.activeCardId, next)
  saveNote.value = ok ? '上下文设置已保存并应用。' : '保存失败，请稍后重试。'
}

async function selectChatProvider(id: string) {
  const existingModel = id === modelProviderId.value ? modelId.value : ''
  const catalog = id ? await providers.fetchModelsForProvider(id) : { models: [] }
  const model = existingModel && catalog.models.some(item => item.id === existingModel)
    ? existingModel
    : (catalog.defaultModel ?? providers.getDefaultModelForProvider(id) ?? catalog.models[0]?.id ?? '')
  const ok = await cards.updateActiveCardConsciousness({ provider: id, model })
  modelSelectionNote.value = ok ? '模型选择已应用到当前角色卡。' : '角色卡尚未就绪，未能应用模型选择。'
}

async function selectChatModel(id: string) {
  const ok = await cards.updateActiveCardConsciousness({ provider: modelProviderId.value, model: id })
  modelSelectionNote.value = ok ? '模型选择已应用到当前角色卡。' : '角色卡尚未就绪，未能应用模型选择。'
}

async function selectVisionProvider(id: string) {
  const existingModel = id === visionProviderId.value ? visionModelId.value : ''
  const catalog = id ? await providers.fetchModelsForProvider(id) : { models: [] }
  const model = existingModel && catalog.models.some(item => item.id === existingModel)
    ? existingModel
    : (catalog.defaultModel ?? providers.getDefaultModelForProvider(id) ?? catalog.models[0]?.id ?? '')
  const ok = await cards.updateActiveCardVision({ provider: id, model })
  visionSelectionNote.value = ok ? '视觉模型已应用到当前角色卡。' : '角色卡尚未就绪，未能应用视觉模型。'
}

async function selectVisionModel(id: string) {
  const ok = await cards.updateActiveCardVision({ provider: visionProviderId.value, model: id })
  visionSelectionNote.value = ok ? '视觉模型已应用到当前角色卡。' : '角色卡尚未就绪，未能应用视觉模型。'
}

async function setReasoning(value: boolean) {
  await reasoningSettings.setReasoning(value)
}

function openSettings(path: string) {
  void router.push(path)
}

function addModelSource() {
  void router.push('/settings/providers')
}
</script>

<template>
  <div class="agent-page text-$fg-color">
    <header class="page-header">
      <div>
        <p class="eyebrow">
          AGENT CONTROL
        </p>
        <h1>Agent 控制台</h1>
        <p class="muted">
          集中管理 AIRI 的推理、上下文、视觉能力与外部工具。
        </p>
      </div>
      <div class="runtime-status">
        <span class="status-dot" />运行中<span class="muted">· 本地设置即时保存</span>
      </div>
    </header>

    <section class="control-section">
      <div class="section-heading">
        <div><h2>推理模型</h2><p>使用现有 provider 配置与凭证。</p></div><div class="actions">
          <button class="primary-action" @click="addModelSource">
            {{ t('tamagotchi.settings.pages.agent.open-providers') }}
          </button><button class="text-action" @click="openSettings('/settings/models')">
            管理模型资产 ↗
          </button>
        </div>
      </div>
      <div class="field-grid">
        <label class="field"><span>模型源</span><select :value="modelProviderId" @change="selectChatProvider(($event.target as HTMLSelectElement).value)"><option value="">选择模型源</option><option v-for="item in modelProviders" :key="item.id" :value="item.id">{{ item.name ?? item.id }}</option></select></label>
        <label class="field"><span>对话模型</span><select :value="modelId" :disabled="!modelProviderId" @change="selectChatModel(($event.target as HTMLSelectElement).value)"><option value="">选择模型</option><option v-for="item in currentChatModels" :key="item.id" :value="item.id">{{ item.name ?? item.id }}</option></select></label>
      </div>
      <p class="inline-note">
        当前：{{ modelProviderId || '未配置' }}<span v-if="modelId"> / {{ modelId }}</span>
      </p><p class="inline-note">
        {{ modelSelectionNote }}
      </p>
    </section>

    <section class="control-section">
      <div class="section-heading">
        <div><h2>思考与上下文</h2><p>推理档位由所选模型/provider 决定支持范围。</p></div>
      </div>
      <div class="field-grid">
        <label class="field"><span>思考等级</span><select :value="reasoning" @change="setReasoning(($event.target as HTMLSelectElement).value === 'true')"><option value="false">关闭</option><option value="true">模型默认 / 启用推理</option></select><small>当前 provider 暴露开/关两档；不支持的模型会忽略该设置。</small></label>
        <label class="field"><span>上下文轮数</span><div class="input-suffix"><input v-model.number="contextWindow" type="number" min="-1" max="10000" step="1"><span>轮</span></div><small>-1 表示保留完整会话；当前：{{ contextLabel }}</small></label>
      </div>
      <div class="actions">
        <button class="primary-action" @click="saveContextWindow">
          保存上下文
        </button><span class="muted">{{ saveNote }}</span>
      </div>
    </section>

    <section class="control-section">
      <div class="section-heading">
        <div><h2>视觉能力</h2><p>启用后，聊天和工具返回的图片可以交给视觉模型理解。</p></div><label class="switch"><input v-model="visionEnabled" type="checkbox"><span>识图启用</span></label>
      </div>
      <div class="field-grid">
        <label class="field"><span>视觉模型源</span><select :value="visionProviderId" :disabled="!visionEnabled" @change="selectVisionProvider(($event.target as HTMLSelectElement).value)"><option value="">选择视觉模型源</option><option v-for="item in visionProviders" :key="item.id" :value="item.id">{{ item.name ?? item.id }}</option></select></label>
        <label class="field"><span>视觉模型</span><select :value="visionModelId" :disabled="!visionEnabled || !visionProviderId" @change="selectVisionModel(($event.target as HTMLSelectElement).value)"><option value="">选择模型</option><option v-for="item in currentVisionModels" :key="item.id" :value="item.id">{{ item.name ?? item.id }}</option></select></label>
      </div>
      <label class="check-row"><input v-model="visionForChat" type="checkbox" :disabled="!visionEnabled"><span>用于聊天图片理解</span></label><p class="inline-note">
        {{ visionSelectionNote }}
      </p><p v-if="visionEnabled && !visionConfigured" class="warning-note">
        识图已启用，但当前角色卡没有完整的视觉模型配置。
      </p>
      <div class="actions">
        <button class="text-action" @click="addModelSource">
          添加或配置 Provider ↗
        </button>
      </div>
    </section>

    <section class="control-section tools-section">
      <div class="section-heading">
        <div><h2>工具与权限</h2><p>查看外部能力连接；添加或编辑 MCP server 不会在此页暴露密钥。</p></div><button class="primary-action" @click="openSettings('/settings/modules/mcp')">
          管理 MCP 工具
        </button>
      </div>
      <div class="tool-summary">
        <span class="tool-mark">MCP</span><div><strong>模型上下文协议</strong><p>连接状态、工具测试、配置文件与应用重启均由现有 MCP 设置页管理。</p></div><button class="text-action" @click="openSettings('/settings/modules/mcp')">
          打开 MCP 管理 ↗
        </button>
      </div>
      <p class="security-note">
        模型凭证沿用 AIRI Provider 设置的本机安全存储与同步策略。不要把 API key 写进角色卡或聊天提示。
      </p>
    </section>

    <footer class="page-footer">
      <span>当前角色卡</span><strong>{{ activeCard?.name ?? '加载中' }}</strong><span class="muted">角色卡上下文设置会随卡片同步。</span>
    </footer>
  </div>
</template>

<style scoped>
.agent-page { max-width: 980px; margin: 0 auto; padding: 8px 16px 40px; color: inherit; }
.page-header,.section-heading,.field-grid,.actions,.tool-summary,.page-footer { display:flex; align-items:center; justify-content:space-between; gap:16px; }
.page-header { padding:12px 0 22px; align-items:flex-end; }
h1 { margin:3px 0 5px; font-size:24px; font-weight:650; }
h2 { margin:0; font-size:16px; font-weight:600; }
p { margin:5px 0 0; }
.eyebrow { color:#168a78; font-size:11px; font-weight:700; letter-spacing:0; }
.muted,small { color:#737a80; font-size:12px; }
.runtime-status { white-space:nowrap; font-size:12px; }
.status-dot { display:inline-block; width:8px; height:8px; margin-right:7px; border-radius:50%; background:#36a781; }
.control-section { padding:19px 0; border-top:1px solid color-mix(in srgb, currentColor 14%, transparent); }
.section-heading { margin-bottom:16px; }
.field-grid { align-items:flex-start; justify-content:flex-start; }
.field { display:flex; flex:1; min-width:220px; flex-direction:column; gap:7px; font-size:13px; }
.field select,.field input { width:100%; min-width:0; height:36px; padding:0 10px; border:1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius:5px; background:transparent; color:inherit; }
.field small { line-height:1.4; }
.input-suffix { display:flex; align-items:center; gap:9px; }
.input-suffix input { flex:1; }
.inline-note { margin-top:10px; color:#737a80; font-size:12px; }
.actions { justify-content:flex-start; margin-top:13px; }
.primary-action,.text-action { border:0; cursor:pointer; font:inherit; }
.primary-action { min-height:34px; padding:0 12px; border-radius:5px; background:#158a78; color:white; font-size:12px; }
.text-action { background:transparent; color:#168a78; font-size:12px; white-space:nowrap; }
.switch,.check-row { display:flex; align-items:center; gap:8px; font-size:12px; }
.switch input,.check-row input { width:16px; height:16px; accent-color:#168a78; }
.check-row { margin-top:15px; }
.tool-summary { justify-content:flex-start; padding:12px 0 0; }
.tool-summary p { color:#737a80; font-size:12px; }
.tool-mark { display:grid; width:42px; height:32px; place-items:center; border-radius:4px; background:#e8f4f1; color:#137c6d; font-size:10px; font-weight:700; }
.tool-summary .muted { margin-left:auto; }
.security-note { margin-top:15px; color:#737a80; font-size:12px; }
.page-footer { justify-content:flex-start; padding-top:13px; border-top:1px solid color-mix(in srgb, currentColor 14%, transparent); font-size:12px; }
@media (max-width:640px) { .page-header,.section-heading { align-items:flex-start; flex-direction:column; } .field-grid { flex-direction:column; align-items:stretch; } .field { min-width:0; } .runtime-status { white-space:normal; } }
</style>

<route lang="yaml">
meta:
  layout: settings
  title: Agent 控制台
  subtitle: 设置
  description: 模型、上下文、视觉能力与工具权限
  icon: i-solar:cpu-bolt-bold-duotone
  settingsEntry: true
  order: 1
  stageTransition:
    name: slide
</route>
