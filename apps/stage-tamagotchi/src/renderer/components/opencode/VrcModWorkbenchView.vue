<script setup lang="ts">
import type { Live2DContext } from '@proj-airi/stage-ui-live2d'

import type {
  VrcAiDiagnosticIssue,
  VrcModInfoSnapshot,
  VrcUnityProject,
} from '../../../shared/eventa'
import type { TranscriptEntry } from './types'

import { computed, nextTick, onMounted, ref, watch } from 'vue'

import vrcMascotChibiPng from '../../assets/brand/vrc-mascot-chibi.png'

const props = defineProps<{
  live2d: Live2DContext
  activeProject: VrcUnityProject | null
  modInfo: VrcModInfoSnapshot | null
  diagnostics: VrcAiDiagnosticIssue[]
  unityPreviewUrl: string
  unityWindowTitle: string
  capturingUnity: boolean
  scanningDiag: boolean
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
  'captureUnity': []
  'triggerAiScan': []
  'triggerTextureCleanup': []
  'openScene': [string]
  'openUnityTab': []
  'refreshModInfo': []
  'exportAssetBoard': []
}>()

interface SculptSlider {
  key: string
  label: string
  value: number
  tone: 'sky' | 'pink'
}

const DEFAULT_SLIDERS: SculptSlider[] = [
  { key: 'smile', label: '微笑', value: 68, tone: 'sky' },
  { key: 'blink', label: '眨眼', value: 76, tone: 'sky' },
  { key: 'cheek', label: '脸颊', value: 82, tone: 'sky' },
  { key: 'brow', label: '眉眼', value: 58, tone: 'pink' },
  { key: 'mouth', label: '张嘴', value: 52, tone: 'pink' },
  { key: 'highlight', label: '高光', value: 38, tone: 'pink' },
]

const sliders = ref<SculptSlider[]>(DEFAULT_SLIDERS.map(s => ({ ...s })))
const referenceImageUrl = ref<string>('')
const exportBoardChecked = ref(false)
const pendingStepText = ref('自动装配配饰与 BlendShape 校验')
const chatScrollEl = ref<HTMLDivElement | null>(null)
const refFileInput = ref<HTMLInputElement | null>(null)

const storageKey = computed(() => `airi.vrc.sculpt.${props.activeProject?.path || 'default'}`)

watch(storageKey, (key) => {
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const saved = JSON.parse(raw) as Record<string, number>
      sliders.value = DEFAULT_SLIDERS.map(s => ({
        ...s,
        value: typeof saved[s.key] === 'number' ? saved[s.key] : s.value,
      }))
      return
    }
  }
  catch {}
  sliders.value = DEFAULT_SLIDERS.map(s => ({ ...s }))
}, { immediate: true })

function persistSliders() {
  try {
    const map: Record<string, number> = {}
    for (const s of sliders.value) map[s.key] = s.value
    localStorage.setItem(storageKey.value, JSON.stringify(map))
  }
  catch {}
}

watch(() => props.entries.length, () => {
  void nextTick(() => {
    if (chatScrollEl.value) {
      chatScrollEl.value.scrollTop = chatScrollEl.value.scrollHeight
    }
  })
})

onMounted(() => {
  void nextTick(() => {
    if (chatScrollEl.value) {
      chatScrollEl.value.scrollTop = chatScrollEl.value.scrollHeight
    }
  })
})

const currentAvatar = computed(() => props.modInfo?.avatars?.[0] ?? null)

const metricBars = computed(() => {
  const av = currentAvatar.value
  const physCount = av?.physbones?.length ?? 0
  const matCount = av?.materials?.length ?? 0
  const meshCount = av?.meshes?.length ?? 0
  const totalTris = (av?.meshes || []).reduce((sum, m) => sum + (m.tris || 0), 0)
  return [
    {
      label: 'PhysBone',
      detail: av ? `${physCount} 组件` : '等待导出',
      pct: Math.min(100, Math.max(12, Math.round((physCount / 16) * 100))),
    },
    {
      label: '材质',
      detail: av ? `${matCount} 个` : '等待导出',
      pct: Math.min(100, Math.max(14, Math.round((matCount / 24) * 100))),
    },
    {
      label: '网格',
      detail: av ? `${meshCount} 网格 · ${Math.round(totalTris / 1000)}k 面` : '等待导出',
      pct: Math.min(100, Math.max(16, Math.round((totalTris / 90000) * 100))),
    },
  ]
})

const vpmChips = computed(() => {
  const pkgs = props.activeProject?.vpmPackages || []
  if (pkgs.length === 0) return ['VRChat SDK', 'Modular Avatar', 'VRCFury']
  return pkgs.slice(0, 8).map((p) => {
    if (p.id === 'com.vrchat.avatars') return `VRChat SDK ${p.version || ''}`.trim()
    if (p.id === 'nadena.dev.modular-avatar') return `Modular Avatar ${p.version || ''}`.trim()
    if (p.id === 'com.vrcfury.vrcfury') return `VRCFury ${p.version || ''}`.trim()
    return `${p.id.split('.').pop()} ${p.version || ''}`.trim()
  })
})

function onReferenceUpload(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') referenceImageUrl.value = reader.result
  }
  reader.readAsDataURL(file)
}

function buildAiContextPrefix(): string {
  const proj = props.activeProject
  const av = currentAvatar.value
  const sliderText = sliders.value.map(s => `${s.label}=${s.value}%`).join(', ')
  const diagText = props.diagnostics.length > 0
    ? `当前 Unity Console/场景报错 (${props.diagnostics.length}条): ${props.diagnostics.slice(0, 3).map(d => `[${d.kind}] ${d.message}`).join(' | ')}`
    : '当前无已知 Console 报错'
  const avatarText = av
    ? `当前 Avatar「${av.name}」, 性能评级: ${av.rank || '未测'}, 材质:${av.materials.length}, 网格:${av.meshes.length}, PhysBone:${av.physbones.length}`
    : '尚未读取到 ModInfo (可打开 Unity 或运行 Play 模式导出)'
  return `[VRC 改模工作台上下文] 工程: ${proj?.name || '未选'} (${proj?.path || ''}) | Unity ${props.modInfo?.unity || proj?.unityVersion || ''} | ${avatarText} | 捏脸形态键目标: ${sliderText} | ${diagText}`
}

function triggerAiSculpt() {
  const prompt = `${buildAiContextPrefix()}\n请作为 AIRI 改模助手，结合当前参考图预期与形态键滑条目标（${sliders.value.map(s => `${s.label}:${s.value}%`).join('、')}），给出可直接执行的 Unity BlendShape 调参方案、Modular Avatar / VRCFury 参数设置或修复步骤。`
  emit('send', prompt)
}

function triggerConfirmStep() {
  const prompt = `${buildAiContextPrefix()}\n用户已确认步骤「${pendingStepText.value}（允许并备份）」。请给出针对当前工程的详细备份确认检查点与执行操作清单。`
  emit('send', prompt)
}

function sendChatMessage() {
  const txt = props.draft.trim()
  if (!txt) return
  const full = `${buildAiContextPrefix()}\n用户指令: ${txt}`
  emit('update:draft', '')
  emit('send', full)
}
</script>

<template>
  <div class="h-full min-h-0 w-full flex flex-1 gap-3 overflow-hidden p-3 text-slate-800">
    <!-- Left Column: Unity Project & Mod Info (Mockup 2 Left) -->
    <aside class="w-64 flex shrink-0 flex-col overflow-hidden border border-white rounded-2xl bg-white/88 shadow-[0_8px_28px_rgba(148,163,184,0.12)] backdrop-blur-xl">
      <div class="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
        <span class="text-xs text-slate-800 font-semibold">Unity 工程与改模信息</span>
        <button
          type="button"
          class="text-[11px] text-sky-600 hover:underline"
          @click="emit('refreshModInfo')"
        >
          刷新
        </button>
      </div>

      <div class="flex-1 overflow-y-auto p-3 space-y-3.5">
        <!-- Active Project Header -->
        <div class="border border-sky-100 rounded-xl bg-gradient-to-br from-sky-50/80 to-pink-50/70 p-2.5">
          <div class="flex items-center justify-between gap-1">
            <span class="truncate text-xs text-slate-800 font-semibold">
              {{ activeProject?.name || '尚未选中 Unity 工程' }}
            </span>
            <button
              type="button"
              class="shrink-0 rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] text-sky-600 shadow-2xs hover:bg-sky-50"
              @click="emit('openUnityTab')"
            >
              切换
            </button>
          </div>
          <div class="mt-1 truncate text-[10px] text-slate-500" :title="activeProject?.path">
            {{ activeProject ? `Unity ${activeProject.unityVersion} · ${modInfo?.sourceFile || 'static'}` : '请在「Unity工程」页选择工程' }}
          </div>
        </div>

        <!-- Installed VPM Packages -->
        <div>
          <div class="mb-1.5 text-[11px] text-slate-600 font-medium">
            已安装 VPM 包
          </div>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="chip in vpmChips"
              :key="chip"
              class="border border-slate-200/80 rounded-full bg-slate-50 px-2.5 py-0.5 text-[10px] text-slate-700"
            >
              {{ chip }}
            </span>
          </div>
        </div>

        <!-- SDK Performance Bars (Mockup 2 bars) -->
        <div class="space-y-2.5 border-t border-slate-100 pt-2.5">
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-slate-600 font-medium">性能概览</span>
            <span
              class="rounded-full px-2 py-0.5 text-[10px] font-semibold"
              :class="currentAvatar?.rank === 'Good' || currentAvatar?.rank === 'Excellent'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-sky-50 text-sky-700'"
            >
              {{ currentAvatar?.rank || '待测量' }}
            </span>
          </div>
          <div v-for="bar in metricBars" :key="bar.label" class="space-y-1">
            <div class="flex items-center justify-between text-[11px]">
              <span class="text-slate-700 font-medium">{{ bar.label }}</span>
              <span class="text-[10px] text-slate-500">{{ bar.detail }}</span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                class="h-full rounded-full bg-gradient-to-r from-emerald-300 via-sky-300 to-sky-400 transition-all"
                :style="{ width: `${bar.pct}%` }"
              />
            </div>
          </div>
        </div>

        <!-- Scenes & Diagnostics -->
        <div v-if="modInfo?.scenes?.length" class="border-t border-slate-100 pt-2.5">
          <div class="mb-1.5 text-[11px] text-slate-600 font-medium">
            工程场景
          </div>
          <div class="max-h-24 overflow-y-auto space-y-1">
            <button
              v-for="sc in modInfo.scenes.slice(0, 6)"
              :key="sc.path"
              type="button"
              class="w-full flex items-center justify-between border border-slate-100 rounded-lg px-2 py-1 text-left text-[10px] hover:border-sky-200 hover:bg-sky-50/60"
              @click="emit('openScene', sc.path)"
            >
              <span class="truncate">{{ sc.path.replace(/^Assets\//, '') }}</span>
              <span v-if="sc.active" class="shrink-0 text-emerald-600">当前</span>
            </button>
          </div>
        </div>

        <div class="border-t border-slate-100 pt-2.5">
          <div class="mb-1.5 flex items-center justify-between">
            <span class="text-[11px] text-slate-600 font-medium">报错诊断 ({{ diagnostics.length }})</span>
            <button
              type="button"
              class="rounded-md border border-pink-200 bg-pink-50 px-2 py-0.5 text-[10px] text-pink-600 hover:bg-pink-100"
              :disabled="!activeProject || scanningDiag"
              @click="emit('triggerAiScan')"
            >
              {{ scanningDiag ? '扫描中…' : '扫描 Console' }}
            </button>
          </div>
          <div v-if="diagnostics.length === 0" class="rounded-lg bg-slate-50 px-2.5 py-2 text-[10px] text-slate-400">
            未发现未解决的 Console / 场景报错
          </div>
          <div v-else class="max-h-28 overflow-y-auto space-y-1">
            <button
              v-for="(issue, idx) in diagnostics.slice(0, 6)"
              :key="idx"
              type="button"
              class="w-full border border-rose-100 rounded-lg bg-rose-50/70 px-2 py-1 text-left text-[10px] text-rose-700 hover:bg-rose-100/70"
              @click="emit('send', `${buildAiContextPrefix()}\n请帮我诊断并修复这条 Unity ${issue.kind} 报错：${issue.message} (${issue.object || issue.file})`)"
            >
              <div class="truncate font-medium">
                [{{ issue.kind }}] {{ issue.message }}
              </div>
            </button>
          </div>
        </div>
      </div>

      <!-- Bottom Export Row (Mockup 2 Bottom-Left) -->
      <div class="flex items-center justify-between border-t border-slate-100 bg-white/95 px-3 py-2.5">
        <button
          type="button"
          class="text-[11px] text-slate-700 font-medium hover:text-sky-600"
          @click="emit('exportAssetBoard')"
        >
          导出素材清单到搭配图 ({{ modInfo?.importsCount || 0 }})
        </button>
        <button
          type="button"
          role="switch"
          :aria-checked="exportBoardChecked"
          class="relative h-5 w-9 rounded-full transition"
          :class="exportBoardChecked ? 'bg-sky-400' : 'bg-slate-200'"
          @click="exportBoardChecked = !exportBoardChecked; emit('exportAssetBoard')"
        >
          <span
            class="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all"
            :class="exportBoardChecked ? 'left-4.5' : 'left-0.5'"
          />
        </button>
      </div>
    </aside>

    <!-- Center Column: Side-by-side Reference vs Unity + Confirm Strip + BlendShapes (Mockup 2 Center) -->
    <main class="min-w-0 flex flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
      <!-- Dual Viewport Card Row -->
      <div class="grid grid-cols-2 gap-3 shrink-0">
        <!-- Reference Image Pane -->
        <div class="flex flex-col overflow-hidden border border-white rounded-2xl bg-white/88 shadow-[0_8px_24px_rgba(148,163,184,0.1)] backdrop-blur-xl">
          <div class="flex items-center justify-between border-b border-slate-100 px-3.5 py-2">
            <span class="text-xs text-slate-700 font-semibold">参考图</span>
            <div class="flex items-center gap-1.5">
              <input ref="refFileInput" type="file" accept="image/*" class="hidden" @change="onReferenceUpload">
              <button
                type="button"
                class="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600 hover:border-sky-300"
                @click="refFileInput?.click()"
              >
                上传参考图
              </button>
            </div>
          </div>
          <div class="relative flex h-56 items-center justify-center bg-gradient-to-b from-slate-50/70 to-white p-2">
            <img
              v-if="referenceImageUrl"
              :src="referenceImageUrl"
              alt="参考图"
              class="max-h-full max-w-full rounded-xl object-contain shadow-xs"
            >
            <div v-else class="flex flex-col items-center gap-2 text-center text-xs text-slate-400">
              <span>上传妆容 / 捏脸 / 穿搭参考图</span>
              <button
                type="button"
                class="rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-[11px] text-sky-600 hover:bg-sky-100"
                @click="refFileInput?.click()"
              >
                选择本地图片
              </button>
            </div>
          </div>
        </div>

        <!-- Unity Live Viewport Pane -->
        <div class="flex flex-col overflow-hidden border border-white rounded-2xl bg-white/88 shadow-[0_8px_24px_rgba(148,163,184,0.1)] backdrop-blur-xl">
          <div class="flex items-center justify-between border-b border-slate-100 px-3.5 py-2">
            <span class="text-xs text-slate-700 font-semibold">Unity 实时视口</span>
            <button
              type="button"
              class="rounded-lg border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700 hover:bg-sky-100"
              :disabled="capturingUnity"
              @click="emit('captureUnity')"
            >
              {{ capturingUnity ? '捕获中…' : '捕获视口' }}
            </button>
          </div>
          <div class="relative flex h-56 items-center justify-center bg-gradient-to-b from-slate-100/70 to-slate-50/50 p-2">
            <img
              v-if="unityPreviewUrl"
              :src="unityPreviewUrl"
              :alt="unityWindowTitle || 'Unity 实时视口'"
              class="max-h-full max-w-full rounded-xl object-contain shadow-xs"
            >
            <div v-else class="flex flex-col items-center gap-2 text-center text-xs text-slate-400">
              <span>点击「捕获视口」抓取 Unity Editor 画面对比效果</span>
              <button
                type="button"
                class="rounded-full border border-pink-200 bg-pink-50 px-3 py-1 text-[11px] text-pink-600 hover:bg-pink-100"
                @click="emit('captureUnity')"
              >
                立即抓取 Unity 窗口
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Confirm Step Pill Bar (Mockup 2 Middle) -->
      <div class="flex shrink-0 items-center justify-between gap-3 border border-white rounded-2xl bg-white/92 px-4 py-2.5 shadow-[0_6px_20px_rgba(148,163,184,0.1)] backdrop-blur-xl">
        <div class="flex min-w-0 items-center gap-2 text-xs text-slate-700">
          <span class="shrink-0 font-semibold">步骤确认：</span>
          <input
            v-model="pendingStepText"
            type="text"
            class="min-w-0 flex-1 bg-transparent text-xs text-slate-600 outline-none"
          >
        </div>
        <button
          type="button"
          class="shrink-0 rounded-full bg-gradient-to-r from-pink-400 to-sky-400 px-5 py-1.5 text-xs text-white font-semibold shadow-sm transition hover:brightness-105"
          :disabled="busy"
          @click="triggerConfirmStep()"
        >
          允许并备份
        </button>
      </div>

      <!-- Face Sculpting BlendShape Panel (Mockup 2 Bottom) -->
      <div class="flex flex-1 flex-col justify-start gap-3 border border-white rounded-2xl bg-white/90 p-4 shadow-[0_8px_24px_rgba(148,163,184,0.1)] backdrop-blur-xl">
        <div class="flex items-center justify-between">
          <span class="text-xs text-slate-800 font-semibold">面部形态键滑条 (BlendShapes)</span>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="text-[11px] text-slate-500 hover:text-sky-600"
              @click="emit('triggerTextureCleanup')"
            >
              工程瘦身
            </button>
          </div>
        </div>

        <div class="grid grid-cols-12 items-center gap-4">
          <div class="col-span-9 min-w-0 grid grid-cols-2 gap-x-4 gap-y-3">
            <div v-for="s in sliders" :key="s.key" class="min-w-0 flex items-center gap-2">
              <span class="w-8 shrink-0 text-xs text-slate-700 font-medium">{{ s.label }}</span>
              <input
                v-model.number="s.value"
                type="range"
                min="0"
                max="100"
                class="h-1.5 min-w-0 w-full flex-1 cursor-pointer appearance-none rounded-full"
                :class="s.tone === 'pink' ? 'accent-pink-400 bg-pink-100' : 'accent-sky-400 bg-sky-100'"
                @input="persistSliders()"
              >
              <span class="w-7 shrink-0 text-right text-[10px] text-slate-400 tabular-nums">{{ s.value }}</span>
            </div>
          </div>

          <div class="col-span-3 min-w-0 flex flex-col gap-2">
            <button
              type="button"
              class="w-full border border-slate-200 rounded-full bg-white py-2 text-xs text-slate-700 font-medium shadow-2xs transition hover:border-sky-300 hover:bg-sky-50"
              :disabled="capturingUnity"
              @click="emit('captureUnity')"
            >
              拍一张
            </button>
            <button
              type="button"
              class="w-full rounded-full bg-gradient-to-r from-pink-400 to-sky-400 py-2 text-xs text-white font-semibold shadow-sm transition hover:brightness-105"
              :disabled="busy"
              @click="triggerAiSculpt()"
            >
              AI 照图捏
            </button>
          </div>
        </div>
      </div>
    </main>

    <!-- Right Column: Single Unified AIRI Modding Assistant (Mockup 2 Right) -->
    <aside class="w-80 flex shrink-0 flex-col overflow-hidden border border-white rounded-2xl bg-white/90 shadow-[0_8px_28px_rgba(148,163,184,0.12)] backdrop-blur-xl">
      <div class="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
        <span class="text-xs text-slate-800 font-semibold">AIRI 改模助手</span>
        <span class="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700">
          {{ busy ? phaseLabel : '就绪' }}
        </span>
      </div>

      <!-- Lightweight Mascot Avatar (avoids mounting a 2nd Live2D WebGL context that corrupts CubismShader_WebGL) -->
      <div class="relative mx-3 mt-3 h-44 shrink-0 flex items-center justify-center overflow-hidden border border-sky-100/80 rounded-2xl bg-gradient-to-b from-[#f0f7ff] to-[#e6f2ff] p-2">
        <img
          :src="vrcMascotChibiPng"
          alt="大肥鱼小姐"
          class="h-full w-full object-contain drop-shadow-[0_6px_12px_rgba(29,95,184,0.18)]"
        >
      </div>

      <!-- Assistant Transcript & Status Checklist -->
      <div ref="chatScrollEl" class="flex-1 overflow-y-auto px-3 py-2.5 space-y-2">
        <div v-if="error" class="border border-rose-200 rounded-xl bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">
          {{ error }}
        </div>

        <div
          v-if="entries.length === 0"
          class="space-y-1.5"
        >
          <div class="border border-slate-100 rounded-xl bg-slate-50/80 p-2.5 text-[11px] text-slate-700 leading-relaxed">
            已接入工程检查与形态键配置。上传参考图后点击「AI 照图捏」，或直接告诉我你想装配哪件衣服、排查什么报错～
          </div>
          <div class="border border-sky-100 rounded-xl bg-sky-50/60 p-2.5 text-[11px] text-slate-600 space-y-1">
            <div>✅ VPM 包与插件状态已挂载</div>
            <div>✅ Modular Avatar / VRCFury 诊断就绪</div>
            <div>✅ 单一 Live2D 伴侣形象已接管（已屏蔽冗余看板娘）</div>
          </div>
        </div>

        <div
          v-for="item in entries.slice(-18)"
          :key="item.id"
          class="border rounded-xl px-2.5 py-2 text-[11px] leading-relaxed"
          :class="item.role === 'user'
            ? 'ml-4 border-pink-200/80 bg-pink-50/70 text-slate-800'
            : 'mr-2 border-slate-100 bg-slate-50/90 text-slate-700'"
        >
          <div class="mb-0.5 text-[10px] text-slate-400 font-medium">
            {{ item.role === 'user' ? '主人' : '大肥鱼助手' }}
          </div>
          <div class="whitespace-pre-wrap break-words">
            {{ item.text }}
          </div>
        </div>
      </div>

      <!-- Bottom Composer (Mockup 2 Bottom-Right) -->
      <div class="flex items-center gap-1.5 border-t border-slate-100 bg-white/95 p-2.5">
        <input
          :value="draft"
          type="text"
          class="h-8 min-w-0 flex-1 border border-slate-200 rounded-xl bg-slate-50 px-2.5 text-[11px] text-slate-800 outline-none focus:border-sky-300 focus:bg-white placeholder-slate-400"
          placeholder="输入指令让大肥鱼修改或装配模型..."
          @input="emit('update:draft', ($event.target as HTMLInputElement).value)"
          @keydown.enter.prevent="sendChatMessage()"
        >
        <button
          v-if="busy"
          type="button"
          class="h-8 shrink-0 rounded-xl bg-rose-500 px-3 text-[11px] text-white font-medium"
          @click="emit('stop')"
        >
          停止
        </button>
        <button
          v-else
          type="button"
          class="h-8 shrink-0 rounded-xl bg-gradient-to-r from-pink-400 to-sky-400 px-3 text-[11px] text-white font-semibold shadow-2xs"
          @click="sendChatMessage()"
        >
          发送
        </button>
      </div>
    </aside>
  </div>
</template>
