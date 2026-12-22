<script setup lang="ts">
import type {
  ModelProviderEntry,
  ModelProviderProtocol,
  ModelProviderUpsertInput,
  ProviderProbeResult,
} from '../../../shared/eventa'

import { computed, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  editingProvider?: ModelProviderEntry | null
  busy?: boolean
  probeFn: (input: { id?: string, protocol: ModelProviderProtocol, baseUrl: string, apiKey?: string }) => Promise<ProviderProbeResult>
}>()

const emit = defineEmits<{
  close: []
  save: [ModelProviderUpsertInput]
}>()

interface ProviderTemplate {
  id: string
  label: string
  name: string
  protocol: ModelProviderProtocol
  baseUrl: string
  sampleModels: string[]
}

const TEMPLATES: ProviderTemplate[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    name: 'DeepSeek 官方',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    sampleModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'o2a',
    label: '本地免费网关 (o2a)',
    name: '本地免费网关 (o2a)',
    protocol: 'o2a',
    baseUrl: 'http://127.0.0.1:7864/v1',
    sampleModels: ['hy4-flash-free', 'hy4flash-free', 'deepseek-v4.1-flash-free'],
  },
  {
    id: 'zhipu',
    label: '智谱 BigModel / 视觉',
    name: '智谱视觉源',
    protocol: 'vision',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    sampleModels: ['glm-5.3-flash', 'glm-4v-flash', 'glm-4-flash'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic / Claude',
    name: 'Anthropic 中转站',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    sampleModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-thinking', 'claude-3-5-haiku-latest'],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    name: 'Gemini API',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    sampleModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型',
    name: 'Ollama 本地推理',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    sampleModels: ['qwen2.5:14b', 'deepseek-r1:14b'],
  },
]

const name = ref('')
const protocol = ref<ModelProviderProtocol>('openai')
const baseUrl = ref('')
const apiKey = ref('')
const showApiKey = ref(false)
const enabled = ref(true)
const discoveredModels = ref<string[]>([])
const selectedModels = ref<string[]>([])
const manualModelId = ref('')
const assignTargets = ref<Array<'workspacePrimary' | 'studioPrimary' | 'studioFallback' | 'qqJudge' | 'qqDraft'>>(['workspacePrimary'])

const probing = ref(false)
const probeResult = ref<ProviderProbeResult | null>(null)
const formError = ref('')

const isEditing = computed(() => Boolean(props.editingProvider))

const currentStep = computed(() => {
  if (!baseUrl.value.trim())
    return 1
  if (!probeResult.value && selectedModels.value.length === 0)
    return 2
  return 3
})

watch(
  () => [props.open, props.editingProvider] as const,
  ([isOpen, existing]) => {
    if (!isOpen)
      return
    formError.value = ''
    probeResult.value = null
    showApiKey.value = false
    manualModelId.value = ''
    if (existing) {
      name.value = existing.name
      protocol.value = existing.protocol
      baseUrl.value = existing.baseUrl
      apiKey.value = ''
      enabled.value = existing.enabled
      discoveredModels.value = [...existing.models]
      selectedModels.value = [...existing.models]
      assignTargets.value = []
      if (existing.lastStatus === 'ok' && existing.lastLatencyMs !== undefined && existing.lastLatencyMs !== null) {
        probeResult.value = {
          ok: true,
          latencyMs: existing.lastLatencyMs,
          models: existing.models,
        }
      }
    }
    else {
      name.value = ''
      protocol.value = 'openai'
      baseUrl.value = ''
      apiKey.value = ''
      enabled.value = true
      discoveredModels.value = []
      selectedModels.value = []
      assignTargets.value = ['workspacePrimary']
    }
  },
  { immediate: true },
)

function applyTemplate(tpl: ProviderTemplate) {
  name.value = tpl.name
  protocol.value = tpl.protocol
  baseUrl.value = tpl.baseUrl
  discoveredModels.value = [...tpl.sampleModels]
  selectedModels.value = [...tpl.sampleModels]
  probeResult.value = null
}

function toggleModel(modelId: string) {
  const idx = selectedModels.value.indexOf(modelId)
  if (idx >= 0)
    selectedModels.value = selectedModels.value.filter(m => m !== modelId)
  else
    selectedModels.value = [...selectedModels.value, modelId]
}

function addManualModel() {
  const clean = manualModelId.value.trim()
  if (!clean)
    return
  if (!discoveredModels.value.includes(clean))
    discoveredModels.value = [...discoveredModels.value, clean]
  if (!selectedModels.value.includes(clean))
    selectedModels.value = [...selectedModels.value, clean]
  manualModelId.value = ''
}

function toggleAssign(target: 'workspacePrimary' | 'studioPrimary' | 'studioFallback' | 'qqJudge' | 'qqDraft') {
  if (assignTargets.value.includes(target))
    assignTargets.value = assignTargets.value.filter(t => t !== target)
  else
    assignTargets.value = [...assignTargets.value, target]
}

function inferModelBadges(id: string): string[] {
  const lower = id.toLowerCase()
  const out: string[] = []
  if (/vision|4v|vl|sonnet|gemini|gpt-4o|5\.3/.test(lower))
    out.push('Vision')
  if (/reasoner|thinking|r1|o1|o3/.test(lower))
    out.push('Thinking')
  if (/flash|mini|haiku|free/.test(lower))
    out.push('高速低延迟')
  if (!out.length || /chat|sonnet|qwen|deepseek|glm/.test(lower))
    out.unshift('Tools')
  return out.slice(0, 3)
}

async function runProbe() {
  if (!baseUrl.value.trim()) {
    formError.value = '请先填写 API Base URL'
    return
  }
  formError.value = ''
  probing.value = true
  try {
    const res = await props.probeFn({
      id: props.editingProvider?.id,
      protocol: protocol.value,
      baseUrl: baseUrl.value.trim(),
      apiKey: apiKey.value.trim() || undefined,
    })
    probeResult.value = res
    if (res.ok && res.models.length > 0) {
      const merged = Array.from(new Set([...res.models, ...discoveredModels.value]))
      discoveredModels.value = merged
      if (selectedModels.value.length === 0)
        selectedModels.value = res.models.slice(0, 6)
    }
  }
  finally {
    probing.value = false
  }
}

function submitSave() {
  if (!name.value.trim()) {
    formError.value = '请填写模型源名称'
    return
  }
  if (!baseUrl.value.trim()) {
    formError.value = '请填写 API 地址 (Base URL)'
    return
  }
  const finalModels = selectedModels.value.length > 0 ? selectedModels.value : discoveredModels.value
  if (finalModels.length === 0) {
    formError.value = '请先拉取模型或手动至少输入一个模型 ID'
    return
  }
  formError.value = ''
  emit('save', {
    id: props.editingProvider?.id,
    slug: props.editingProvider?.slug,
    name: name.value.trim(),
    protocol: protocol.value,
    baseUrl: baseUrl.value.trim(),
    apiKey: apiKey.value.trim() || undefined,
    models: finalModels,
    enabled: enabled.value,
    assignTo: assignTargets.value,
    lastLatencyMs: probeResult.value?.latencyMs,
    lastStatus: probeResult.value ? (probeResult.value.ok ? 'ok' : 'error') : undefined,
  })
}
</script>

<template>
  <div
    v-if="open"
    data-testid="provider-wizard-modal"
    class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4 backdrop-blur-sm"
    @click.self="emit('close')"
  >
    <div class="max-h-[90vh] w-full max-w-3xl flex flex-col overflow-hidden border border-slate-200 rounded-3xl bg-white shadow-[0_28px_65px_rgba(15,23,42,0.22)]">
      <!-- Modal Header -->
      <div class="flex items-center justify-between border-b border-slate-100 from-[#fff5fa] via-[#ffffff] to-[#f3faff] bg-gradient-to-r px-6 py-4">
        <div>
          <h2 class="text-base text-slate-900 font-extrabold">
            {{ isEditing ? `编辑模型源 · ${editingProvider?.name}` : '新增模型源向导' }}
          </h2>
          <p class="mt-0.5 text-xs text-slate-500">
            支持 DeepSeek / OpenAI 兼容 / Anthropic / Gemini / Ollama 本地服务
          </p>
        </div>
        <button
          type="button"
          class="h-8 w-8 flex items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          @click="emit('close')"
        >
          ✕
        </button>
      </div>

      <!-- 3-Step Indicator Bar -->
      <div class="flex items-center gap-3 border-b border-slate-100 bg-slate-50/70 px-6 py-2.5 text-xs">
        <span :class="['inline-flex items-center gap-1.5 font-semibold', currentStep > 1 ? 'text-emerald-600' : 'text-pink-600 font-bold']">
          <span :class="['h-5 w-5 inline-flex items-center justify-center rounded-full text-[11px]', currentStep > 1 ? 'bg-emerald-100 text-emerald-700' : 'bg-gradient-to-r from-pink-400 to-sky-400 text-white']">
            {{ currentStep > 1 ? '✓' : '1' }}
          </span>
          1. 选模板与地址
        </span>
        <span class="h-px flex-1 bg-slate-200" />
        <span :class="['inline-flex items-center gap-1.5 font-semibold', currentStep > 2 ? 'text-emerald-600' : currentStep === 2 ? 'text-pink-600 font-bold' : 'text-slate-400']">
          <span :class="['h-5 w-5 inline-flex items-center justify-center rounded-full text-[11px]', currentStep > 2 ? 'bg-emerald-100 text-emerald-700' : currentStep === 2 ? 'bg-gradient-to-r from-pink-400 to-sky-400 text-white' : 'bg-slate-200 text-slate-500']">
            {{ currentStep > 2 ? '✓' : '2' }}
          </span>
          2. 填密钥并测速
        </span>
        <span class="h-px flex-1 bg-slate-200" />
        <span :class="['inline-flex items-center gap-1.5 font-semibold', currentStep === 3 ? 'text-pink-600 font-bold' : 'text-slate-400']">
          <span :class="['h-5 w-5 inline-flex items-center justify-center rounded-full text-[11px]', currentStep === 3 ? 'bg-gradient-to-r from-pink-400 to-sky-400 text-white' : 'bg-slate-200 text-slate-500']">
            3
          </span>
          3. 勾选模型与绑定场景
        </span>
      </div>

      <!-- Body -->
      <div class="flex flex-col gap-3.5 overflow-y-auto px-6 py-4 text-xs">
        <!-- Quick Templates (shown on Add) -->
        <div v-if="!isEditing" class="flex flex-wrap items-center gap-1.5">
          <span class="mr-1 text-[11px] text-slate-500 font-semibold">快捷模板：</span>
          <button
            v-for="tpl in TEMPLATES"
            :key="tpl.id"
            type="button"
            class="border border-slate-200 rounded-full bg-slate-50 px-2.5 py-1 text-[11px] text-slate-700 font-medium transition hover:border-pink-300 hover:bg-pink-50 hover:text-pink-700"
            @click="applyTemplate(tpl)"
          >
            {{ tpl.label }}
          </button>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="flex flex-col gap-1">
            <span class="text-slate-700 font-bold">模型源名称</span>
            <input
              v-model="name"
              type="text"
              class="h-9 border border-slate-200 rounded-xl bg-slate-50/70 px-3 text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
              placeholder="如：DeepSeek 官方 / OpenRouter / 本地 Ollama"
            >
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-slate-700 font-bold">协议适配器</span>
            <select
              v-model="protocol"
              class="h-9 border border-slate-200 rounded-xl bg-slate-50/70 px-3 text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
            >
              <option value="openai">OpenAI Compatible (/v1/chat/completions)</option>
              <option value="o2a">o2a 本地免费池兼容</option>
              <option value="anthropic">Anthropic Messages (/v1/messages)</option>
              <option value="gemini">Google Gemini REST</option>
              <option value="ollama">Ollama 本地推理 (/api/tags)</option>
              <option value="vision">多模态视觉源 (GLM-V / VL)</option>
            </select>
          </label>
        </div>

        <!-- URL + API Key + Test Button -->
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between">
            <span class="text-slate-700 font-bold">API 地址与密钥</span>
            <span v-if="probeResult?.ok" class="text-[11px] text-emerald-600 font-bold">
              ✓ 探测通过 · {{ probeResult.latencyMs }}ms（发现 {{ probeResult.models.length }} 个模型）
            </span>
            <span v-else-if="probeResult && !probeResult.ok" class="text-[11px] text-rose-600 font-semibold">
              ✗ {{ probeResult.error || '连接失败' }}
            </span>
          </div>
          <div class="flex flex-col gap-2 sm:flex-row">
            <input
              v-model="baseUrl"
              type="text"
              class="h-9 flex-[1.3] border border-slate-200 rounded-xl bg-slate-50/70 px-3 font-mono text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
              placeholder="https://api.deepseek.com/v1"
            >
            <div class="relative flex flex-1 items-center">
              <input
                v-model="apiKey"
                :type="showApiKey ? 'text' : 'password'"
                class="h-9 w-full border border-slate-200 rounded-xl bg-slate-50/70 pl-3 pr-8 font-mono text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
                :placeholder="editingProvider?.hasApiKey ? `已保存 (${editingProvider.keyMasked})，留空不变` : 'API Key（本地源可留空）'"
              >
              <button
                type="button"
                class="absolute right-2 text-xs text-slate-400 hover:text-slate-700"
                @click="showApiKey = !showApiKey"
              >
                {{ showApiKey ? '🙈' : '👁' }}
              </button>
            </div>
            <button
              type="button"
              class="h-9 shrink-0 border border-sky-200 rounded-xl bg-sky-50 px-3.5 text-sky-700 font-bold transition hover:bg-sky-100 disabled:opacity-50"
              :disabled="probing"
              @click="void runProbe()"
            >
              {{ probing ? '探测中…' : '↻ 拉取模型 & 测速' }}
            </button>
          </div>
        </div>

        <!-- Model Selection Table -->
        <div class="overflow-hidden border border-slate-200 rounded-2xl">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2">
            <span class="text-slate-600 font-bold">
              模型列表（已选 {{ selectedModels.length }} / {{ discoveredModels.length }}）
            </span>
            <div class="flex items-center gap-1.5">
              <input
                v-model="manualModelId"
                type="text"
                class="h-7 w-44 border border-slate-200 rounded-lg bg-white px-2.5 font-mono text-[11px] outline-none focus:border-sky-300"
                placeholder="手动输入模型 ID"
                @keydown.enter.prevent="addManualModel()"
              >
              <button
                type="button"
                class="h-7 rounded-lg bg-sky-100 px-2.5 text-[11px] text-sky-700 font-semibold hover:bg-sky-200"
                @click="addManualModel()"
              >
                ＋ 添加
              </button>
            </div>
          </div>

          <div class="max-h-44 divide-y divide-slate-100 overflow-y-auto">
            <div v-if="discoveredModels.length === 0" class="px-4 py-5 text-center text-slate-400">
              点击右侧「↻ 拉取模型 &amp; 测速」自动发现可用模型，或在右上角手动添加模型 ID。
            </div>
            <button
              v-for="modelId in discoveredModels"
              :key="modelId"
              type="button"
              class="w-full flex items-center justify-between px-3.5 py-2 text-left transition hover:bg-pink-50/40"
              @click="toggleModel(modelId)"
            >
              <div class="flex items-center gap-2.5">
                <span
                  :class="[
                    'h-4 w-4 inline-flex items-center justify-center rounded border text-[10px]',
                    selectedModels.includes(modelId)
                      ? 'border-pink-400 bg-gradient-to-r from-pink-400 to-sky-400 text-white'
                      : 'border-slate-300 bg-white text-transparent',
                  ]"
                >✓</span>
                <span class="font-mono text-slate-800 font-medium">{{ modelId }}</span>
              </div>
              <div class="flex items-center gap-1.5">
                <span
                  v-for="badge in inferModelBadges(modelId)"
                  :key="badge"
                  :class="[
                    'rounded-md px-1.5 py-0.5 text-[10px] font-semibold',
                    badge === 'Vision' ? 'bg-purple-100 text-purple-700' : badge === 'Tools' ? 'bg-sky-100 text-sky-700' : 'bg-slate-100 text-slate-600',
                  ]"
                >
                  {{ badge }}
                </span>
              </div>
            </button>
          </div>
        </div>

        <!-- Quick Scene Assignment -->
        <div class="flex flex-wrap items-center justify-between gap-2 border border-slate-300 rounded-2xl border-dashed bg-slate-50/80 px-3.5 py-2.5">
          <span class="text-slate-700 font-bold">保存后顺手设为：</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="opt in [
                { key: 'workspacePrimary' as const, label: '工作舱总指挥主用' },
                { key: 'studioPrimary' as const, label: '直播间对话主用' },
                { key: 'studioFallback' as const, label: '直播间备用回退' },
                { key: 'qqDraft' as const, label: 'QQ 起草轨' },
              ]"
              :key="opt.key"
              type="button"
              :class="[
                'rounded-full border px-2.5 py-1 text-[11px] font-semibold transition',
                assignTargets.includes(opt.key)
                  ? 'border-pink-400 bg-pink-50 text-pink-700'
                  : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300',
              ]"
              @click="toggleAssign(opt.key)"
            >
              {{ assignTargets.includes(opt.key) ? '✓ ' : '' }}{{ opt.label }}
            </button>
          </div>
        </div>

        <div v-if="formError" class="border border-rose-200 rounded-xl bg-rose-50 px-3 py-2 text-rose-700 font-medium">
          {{ formError }}
        </div>
      </div>

      <!-- Footer -->
      <div class="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
        <span class="text-[11px] text-slate-500">
          保存后将同步注册进 OpenCode 引擎与模型路由池
        </span>
        <div class="flex items-center gap-2.5">
          <button
            type="button"
            class="border border-slate-200 rounded-xl bg-white px-4 py-2 text-xs text-slate-600 font-semibold hover:bg-slate-50"
            @click="emit('close')"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="provider-wizard-save"
            class="rounded-xl from-pink-500 to-sky-500 bg-gradient-to-r px-5 py-2 text-xs text-white font-bold shadow-sm transition disabled:opacity-50 hover:brightness-105"
            :disabled="busy"
            @click="submitSave()"
          >
            {{ busy ? '保存并同步中…' : isEditing ? '保存修改' : '完成添加并启用' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
