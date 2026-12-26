<script setup lang="ts">
import type { Live2DContext } from '@proj-airi/stage-ui-live2d'

import type {
  CapturedGameWindow,
  DanmakuItem,
  GiftDefinition,
  HeadSpeechBubble,
  StudioBackdropMode,
  TranscriptEntry,
} from './types'

import { useElectronRelativeMouse } from '@proj-airi/electron-vueuse'
import { ModelSettingsPreviewStage } from '@proj-airi/stage-ui/components/scenarios/settings/model-settings'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { BrainGameMilestoneState } from '../../utils/brainClient'
import type { ContinuousVoiceStatus, AudioDeviceOption } from './useContinuousVoiceCall'
import type { GiftComboBanner, GiftComboTier } from './useGiftComboBanners'
import { brainApi } from '../../utils/brainClient'
import { useGiftCollisionPhysics } from './useGiftCollisionPhysics'

const props = defineProps<{
  live2d: Live2DContext
  characterName: string
  backdrop: StudioBackdropMode
  gazeCursorPosition: { x: number, y: number } | null
  trackingEnabled: boolean
  trackingStatus?: 'idle' | 'starting' | 'eye' | 'error'
  trackingNote: string
  capturedGames: CapturedGameWindow[]
  danmakus: DanmakuItem[]
  headBubble: HeadSpeechBubble | null
  comboBanners?: GiftComboBanner[]
  giftSpotlight?: GiftComboBanner | null
  activeWorkerCount?: number
  entries: TranscriptEntry[]
  draft: string
  busy: boolean
  speaking: boolean
  recording: boolean
  phaseLabel: string
  error?: string
  autoSpeak: boolean
  gifts: GiftDefinition[]
  paused?: boolean
  voiceCallActive?: boolean
  voiceCallStatus?: ContinuousVoiceStatus
  voiceMicLevel?: number
  voicePartialTranscript?: string
  voiceStreamingConnected?: boolean
  voiceSelfPrintCount?: number
  audioInputs?: AudioDeviceOption[]
  audioOutputs?: AudioDeviceOption[]
  selectedMicId?: string
  selectedSpeakerId?: string
}>()

const emit = defineEmits<{
  'update:backdrop': [StudioBackdropMode]
  'update:draft': [string]
  'update:autoSpeak': [boolean]
  'toggleTracking': []
  'send': []
  'stop': []
  'toggleRecording': []
  'toggleVoiceCall': []
  'selectMicDevice': [string]
  'selectSpeakerDevice': [string]
  'refreshAudioDevices': []
  'resetSelfVoiceprint': []
  'sendGift': [GiftDefinition, { count?: number, isRain?: boolean, displayGift?: GiftDefinition }?]
  'openGamePicker': []
  'removeCapturedGame': [string]
  'captureScreenLook': []
  'dismissHeadBubble': []
  'openWorkspace': []
}>()

const SCENE_CLASS = ['h-full', 'w-full']
const showGiftPopover = ref(false)
const showAudioDevicePopover = ref(false)
const showMoreComposerMenu = ref(false)
const showBackdropMenu = ref(false)
const showQuickGifts = ref(false)
const showChatSidebar = ref(true)

const backdropLabel = computed(() => {
  if (props.backdrop === 'clear')
    return '纯白极简'
  if (props.backdrop === 'dream')
    return '清透海蓝'
  return '樱粉晴空'
})

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatInlineMarkdown(escaped: string): string {
  return escaped
    .replace(/`([^`\n]+)`/g, '<code class="md-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*\*/g, '')
}

function renderLiteMarkdown(raw: string): string {
  const safe = escapeHtml(raw || '')
  const lines = safe.split(/\r?\n/)
  const out: string[] = []
  let inList = false
  for (const line of lines) {
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/)
    if (bullet) {
      if (!inList) {
        out.push('<ul class="md-list">')
        inList = true
      }
      out.push(`<li>${formatInlineMarkdown(bullet[1])}</li>`)
    }
    else {
      if (inList) {
        out.push('</ul>')
        inList = false
      }
      if (!line.trim()) {
        out.push('<div class="h-1.5"></div>')
      }
      else {
        out.push(`<div>${formatInlineMarkdown(line)}</div>`)
      }
    }
  }
  if (inList)
    out.push('</ul>')
  return out.join('')
}

const voiceCallBadge = computed(() => {
  if (!props.voiceCallActive) return '连麦'
  if (props.voiceCallStatus === 'recording') return '收音中'
  if (props.voiceCallStatus === 'ducking') return '分辨中'
  if (props.voiceCallStatus === 'transcribing') return '识别中'
  if (props.voiceCallStatus === 'error') return '重试'
  return '听话中'
})
const feedEl = ref<HTMLDivElement>()
const stageContainerEl = ref<HTMLElement | null>(null)
const isPipMode = computed(() => props.capturedGames.length > 0)
const activeComboBanners = computed(() => props.comboBanners ?? [])
const giftPhysics = useGiftCollisionPhysics(stageContainerEl, isPipMode)
const milestones = ref<Record<string, BrainGameMilestoneState>>({})
const { x: globalMouseX, y: globalMouseY } = useElectronRelativeMouse()
const globalCursorPosition = computed(() => ({
  x: globalMouseX.value,
  y: globalMouseY.value,
}))
// Camera gaze wins while tracking runs and the tracker has a face. The pointer keeps the stage
// alive when tracking is off or the face is lost.
const gazeCursor = computed(() => {
  if (!props.trackingEnabled) return null
  const gaze = props.gazeCursorPosition
  if (!gaze || !Number.isFinite(gaze.x) || !Number.isFinite(gaze.y)) return null
  return gaze
})
const stageCursorPosition = computed(() => gazeCursor.value ?? globalCursorPosition.value)
// The toggle shows the start notes as a loading state until the camera and the model are ready.
const trackingStarting = computed(() => props.trackingStatus === 'starting')
// A failed start keeps the reason visible so the user can read it and click to retry.
const trackingFailed = computed(() => props.trackingStatus === 'error')
// NOTICE:
// Debug hook for CDP verification of the stage cursor position.
// Follows the existing __gaze / __petDebug pattern in the renderer.
;(window as unknown as { __liveStudioCursor?: unknown }).__liveStudioCursor = stageCursorPosition

const activeMilestoneSummary = computed(() => {
  const list = Object.values(milestones.value)
  const running = list.find(m => m.executorRunning) || list[0]
  if (!running?.current)
    return null
  return running
})

function scrollFeedToBottom() {
  void nextTick(() => {
    const el = feedEl.value
    if (!el)
      return
    el.scrollTop = el.scrollHeight
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (feedEl.value)
          feedEl.value.scrollTop = feedEl.value.scrollHeight
      })
    }
  })
}

onMounted(async () => {
  scrollFeedToBottom()
  try {
    const res = await brainApi.gameMilestones()
    if (res?.milestones)
      milestones.value = res.milestones
  }
  catch {}
})

const gameGridClass = computed(() => {
  const n = props.capturedGames.length
  if (n <= 1)
    return 'grid-cols-1 grid-rows-1'
  if (n === 2)
    return 'grid-cols-2 grid-rows-1'
  if (n <= 4)
    return 'grid-cols-2 grid-rows-2'
  return 'grid-cols-3 grid-rows-2'
})

const backdropClass = computed(() => {
  if (props.backdrop === 'clear')
    return 'kawaii-pure-bg'
  if (props.backdrop === 'dream')
    return 'kawaii-sky-bg'
  return 'kawaii-sakura-bg'
})

watch(
  () => [props.entries.length, props.entries[props.entries.length - 1]?.text.length ?? 0, showChatSidebar.value] as const,
  () => {
    scrollFeedToBottom()
  },
  { immediate: true, flush: 'post' },
)

function attachStream(el: unknown, stream: MediaStream) {
  const video = el as HTMLVideoElement | null
  if (video && video.srcObject !== stream)
    video.srcObject = stream
}

function comboGradientClass(tier: GiftComboTier): string {
  if (tier === 'rain')
    return 'from-[#fb7185]/95 via-[#ec4899]/92 to-[#38bdf8]/92 border-pink-200/90 shadow-pink-400/35'
  if (tier === 'super')
    return 'from-[#f43f5e]/95 via-[#a855f7]/92 to-[#fbbf24]/92 border-amber-200/90 shadow-fuchsia-400/35'
  if (tier === 'combo')
    return 'from-[#fb7185]/92 via-[#f97316]/88 to-[#fbbf24]/90 border-amber-200/85 shadow-orange-400/30'
  return 'from-[#fb7299]/92 via-[#ff8fb3]/88 to-[#23ade5]/88 border-white/85 shadow-pink-300/30'
}

function comboTierLabel(tier: GiftComboTier): string {
  if (tier === 'rain')
    return '全屏礼物雨'
  if (tier === 'super')
    return '超级连击'
  if (tier === 'combo')
    return '火热连击'
  return ''
}

function handleSendGift(gift: GiftDefinition) {
  giftPhysics.spawnGiftDrops(gift)
  emit('sendGift', gift)
}

function handleGiftRain() {
  if (!props.gifts.length)
    return
  showGiftPopover.value = false
  for (const gift of props.gifts)
    giftPhysics.spawnGiftDrops(gift, 6)
  const leadGift = props.gifts[0]
  const rainCount = props.gifts.length * 6
  emit('sendGift', leadGift, {
    count: rainCount,
    isRain: true,
    displayGift: {
      ...leadGift,
      id: 'gift-rain',
      name: '豪华礼物雨',
      emoji: '🌧️',
      badge: '特效',
      promptHint: `主人召唤了「豪华礼物雨 ×${rainCount}」，全屏礼物堆满把你埋在下面啦`,
    },
  })
}

function onInputKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    emit('send')
  }
}
</script>

<template>
  <div data-airi-page="live" :class="['relative h-full min-h-0 w-full flex flex-1 overflow-hidden bg-[#f9fbfe] text-slate-800', backdropClass]">
    <!-- Cross-faded Gradient Layers on top of opaque #f9fbfe so switching to 纯白极简 never exposes transparent gap -->
    <div
      class="kawaii-sakura-layer pointer-events-none absolute inset-0 select-none transition-opacity duration-300 ease-out"
      :class="backdrop === 'sakura' ? 'opacity-100' : 'opacity-0'"
    />
    <div
      class="kawaii-sky-layer pointer-events-none absolute inset-0 select-none transition-opacity duration-300 ease-out"
      :class="backdrop === 'dream' ? 'opacity-100' : 'opacity-0'"
    />

    <!-- Subtle Luminous Bokeh Atmosphere (Keep mounted and crossfade opacity to avoid GPU blur layer tear) -->
    <div
      class="pointer-events-none absolute inset-0 select-none overflow-hidden transition-opacity duration-300 ease-out"
      :class="backdrop === 'sakura' ? 'opacity-100' : 'opacity-0'"
    >
      <div class="soft-halo halo-pink" />
      <div class="soft-halo halo-sky" />
      <div class="soft-halo halo-white" />
    </div>

    <!-- Main Stage + Bottom Floating Composer -->
    <div ref="stageContainerEl" class="relative min-w-0 flex flex-1 flex-col">
      <!-- Top Floating Controls -->
      <div class="pointer-events-none absolute left-4 right-4 top-3.5 z-20 flex flex-wrap items-center justify-between gap-2">
        <div class="pointer-events-auto flex items-center gap-2">
          <!-- Gaze Tracking Toggle -->
          <button
            class="h-[30px] flex items-center gap-1.5 border rounded-full px-3 text-xs font-medium shadow-[0_2px_8px_rgba(17,58,125,0.06)] backdrop-blur-xl transition-all"
            :class="trackingEnabled || trackingStarting
              ? 'border-[#9ec5f7] bg-[#eef5ff]/95 text-[#1d5fb8]'
              : trackingFailed
                ? 'border-[#f0b7b7] bg-[#fff4f4]/95 text-[#b42318]'
                : 'border-[#d5e1f0] bg-white/80 text-[#365070] hover:bg-white hover:text-[#122645]'"
            :aria-busy="trackingStarting"
            :title="trackingNote"
            @click="emit('toggleTracking')"
          >
            <span class="h-1.5 w-1.5 rounded-full" :class="trackingEnabled ? 'bg-[#14b886] animate-pulse' : trackingStarting ? 'bg-[#e6a23c] animate-pulse' : trackingFailed ? 'bg-[#d92d20]' : 'bg-[#94a3b8]'" />
            <span>{{ trackingEnabled || trackingStarting || trackingFailed ? trackingNote : '眼神跟随' }}</span>
          </button>
        </div>

        <div class="pointer-events-auto relative flex items-center gap-1.5">
          <!-- Compact Backdrop Dropdown -->
          <div class="relative">
            <button
              class="h-[30px] flex items-center gap-1.5 border border-[#d5e1f0] rounded-full bg-white/80 px-3 text-xs text-[#365070] font-medium shadow-[0_2px_8px_rgba(17,58,125,0.06)] backdrop-blur-xl transition hover:bg-white hover:text-[#122645]"
              @click="showBackdropMenu = !showBackdropMenu"
            >
              <span>{{ backdrop === 'sakura' ? '🌸' : backdrop === 'clear' ? '○' : '☀️' }}</span>
              <span>{{ backdropLabel }}</span>
              <span class="text-[10px] text-[#7c90aa]">▾</span>
            </button>
            <div
              v-if="showBackdropMenu"
              class="absolute right-0 top-9 z-40 w-32 border border-[#d5e1f0] rounded-xl bg-white/95 p-1 text-xs shadow-lg backdrop-blur-xl"
            >
              <button
                v-for="opt in [
                  { id: 'dream', label: '☀️ 清透海蓝' },
                  { id: 'sakura', label: '🌸 樱粉晴空' },
                  { id: 'clear', label: '○ 纯白极简' },
                ]"
                :key="opt.id"
                class="w-full rounded-lg px-2.5 py-1.5 text-left transition"
                :class="backdrop === opt.id ? 'bg-[#eef5ff] text-[#1d5fb8] font-semibold' : 'text-[#4f6380] hover:bg-[#f4f7fc]'"
                @click="emit('update:backdrop', opt.id as StudioBackdropMode); showBackdropMenu = false"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <button
            v-if="giftPhysics.drops.value.length > 0"
            data-testid="gift-pile-clear-btn"
            class="h-[30px] flex items-center gap-1.5 border border-[#f5c6cb] rounded-full bg-white/90 px-3 text-xs text-[#b84266] font-medium shadow-sm backdrop-blur-xl transition hover:bg-[#fff5f7]"
            :title="giftPhysics.isBuried.value ? '已被礼物堆暂时压在底下，点击立刻掀翻' : '掀翻并清空当前堆积的礼物'"
            @click="giftPhysics.eruptionClear()"
          >
            <span>
              {{
                giftPhysics.isScreenFull.value
                  ? (giftPhysics.queuedGiftCount.value > 0
                    ? `堆满 · 待落 +${giftPhysics.queuedGiftCount.value}`
                    : '堆满啦')
                  : giftPhysics.isBuried.value
                    ? '被埋住啦'
                    : `堆积 ${Math.round(giftPhysics.pileFillRatio.value * 100)}%`
              }}
            </span>
            <span class="rounded-full bg-[#ffe8ef] px-1.5 text-[10px]">清场</span>
          </button>
          <button
            class="h-[30px] flex items-center gap-1.5 border rounded-full px-3 text-xs font-medium shadow-[0_2px_8px_rgba(17,58,125,0.06)] backdrop-blur-xl transition"
            :class="isPipMode
              ? 'border-[#9ec5f7] bg-[#eef5ff]/95 text-[#1d5fb8]'
              : 'border-[#d5e1f0] bg-white/80 text-[#365070] hover:bg-white hover:text-[#122645]'"
            @click="emit('openGamePicker')"
          >
            <span class="h-1.5 w-1.5 rounded-full" :class="isPipMode ? 'bg-[#14b886] animate-pulse' : 'bg-[#64a5f5]'" />
            <span>{{ isPipMode ? `分屏 (${capturedGames.length})` : '投屏' }}</span>
          </button>
          <button
            class="h-[30px] border border-[#d5e1f0] rounded-full bg-white/80 px-3 text-xs text-[#365070] font-medium shadow-[0_2px_8px_rgba(17,58,125,0.06)] backdrop-blur-xl transition hover:bg-white hover:text-[#122645]"
            @click="showChatSidebar = !showChatSidebar"
          >
            {{ showChatSidebar ? '◧ 侧栏' : '展开侧栏' }}
          </button>
        </div>
      </div>

      <!-- Floating Victory Milestone & Dual-Brain Pill in Live Studio -->
      <div
        v-if="activeMilestoneSummary && isPipMode"
        class="pointer-events-none absolute left-1/2 top-14 z-20 flex items-center gap-2 border border-pink-200/80 rounded-full from-pink-50/90 via-white/95 to-sky-50/90 bg-gradient-to-r px-4 py-1 text-[11px] text-slate-700 shadow-sm backdrop-blur-xl -translate-x-1/2"
      >
        <span class="text-pink-600 font-semibold">
          🏆 {{ activeMilestoneSummary.current.id }} ({{ activeMilestoneSummary.current.stage }}/{{ activeMilestoneSummary.dag.length }})
        </span>
        <span class="max-w-72 truncate font-medium">{{ activeMilestoneSummary.current.title }}</span>
        <span class="border border-sky-200 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700">
          🧠 双脑分级路由
        </span>
      </div>

      <!-- Multi-Game Capture Grid (Active when playing 1+ captured games) -->
      <div
        v-if="isPipMode"
        class="relative z-0 min-h-0 flex-1 p-4 pb-2 pt-14"
      >
        <div :class="['grid h-full w-full gap-3 rounded-3xl', gameGridClass]">
          <div
            v-for="game in capturedGames"
            :key="game.id"
            class="group relative overflow-hidden border border-sky-200/80 rounded-2xl bg-white/80 shadow-lg shadow-sky-900/5"
          >
            <video
              :ref="el => attachStream(el, game.stream)"
              autoplay
              muted
              playsinline
              class="h-full w-full object-contain"
            />
            <div class="absolute left-3 top-3 flex items-center gap-1.5 border border-white/80 rounded-full bg-white/85 px-2.5 py-0.5 text-[11px] text-slate-700 shadow-sm backdrop-blur-md">
              <span class="h-2 w-2 animate-pulse rounded-full bg-sky-500" />
              <span class="max-w-44 truncate font-medium">{{ game.name }}</span>
            </div>
            <button
              class="absolute right-3 top-3 h-6 w-6 flex items-center justify-center rounded-full bg-white/90 text-xs text-slate-600 opacity-0 shadow-sm transition hover:bg-rose-500 hover:text-white group-hover:opacity-100"
              title="移出分屏"
              @click="emit('removeCapturedGame', game.id)"
            >
              ×
            </button>
          </div>
        </div>
      </div>

      <!-- Stage Floor Cushion -->
      <div v-if="!isPipMode" class="relative min-h-0 flex-1">
        <div class="pointer-events-none absolute inset-x-0 bottom-8 flex justify-center">
          <div class="h-12 w-80 rounded-full from-pink-200/45 via-white/75 to-sky-200/45 bg-gradient-to-r blur-2xl" />
        </div>
      </div>

      <!-- Subtle Conductor Worker Activity Pill -->
      <button
        v-if="(activeWorkerCount || 0) > 0"
        class="pointer-events-auto absolute left-4 top-14 z-30 flex items-center gap-1.5 border border-sky-200/90 rounded-full bg-white/90 px-3 py-1 text-[11px] text-sky-700 font-medium shadow-sm backdrop-blur-xl transition hover:border-sky-300 hover:bg-sky-50"
        title="查看后台总指挥工作子窗口"
        @click="emit('openWorkspace')"
      >
        <span class="h-2 w-2 animate-ping rounded-full bg-sky-500" />
        <span>总指挥分派 · {{ activeWorkerCount }} 个子窗口执行中</span>
      </button>

      <!-- Bilibili-Style Stage Ambient Aura & Starlight Sparkles -->
      <div
        v-if="activeComboBanners.length > 0 || giftSpotlight"
        data-testid="bilibili-stage-aura"
        class="pointer-events-none absolute inset-0 z-15 overflow-hidden transition-opacity duration-300"
      >
        <div class="bili-stage-glow-left absolute -left-20 top-1/4 h-72 w-72 rounded-full opacity-55 blur-3xl" />
        <div class="bili-stage-glow-right absolute -right-16 bottom-1/4 h-72 w-72 rounded-full opacity-55 blur-3xl" />
        <span class="bili-sparkle bili-sparkle-1">✦</span>
        <span class="bili-sparkle bili-sparkle-2">✧</span>
        <span class="bili-sparkle bili-sparkle-3">✦</span>
        <span class="bili-sparkle bili-sparkle-4">✧</span>
      </div>

      <!-- Bilibili-Style Milestone & Gift Rain Entrance Ribbon -->
      <Transition name="bili-spotlight">
        <div
          v-if="giftSpotlight"
          :key="`spot-${giftSpotlight.key}-${giftSpotlight.bumpTick}`"
          data-testid="bilibili-gift-spotlight"
          class="pointer-events-none absolute left-5 top-24 z-35 max-w-[min(360px,78vw)] overflow-hidden border border-amber-200/90 rounded-2xl from-[#ff6b9d]/95 via-[#fb7185]/92 to-[#fbbf24]/92 bg-gradient-to-r px-3.5 py-2 text-white shadow-[0_14px_34px_rgba(251,113,133,0.34)] backdrop-blur-xl"
        >
          <div class="bili-sheen pointer-events-none absolute inset-0" />
          <div class="relative flex items-center gap-2.5">
            <div class="relative h-11 w-11 flex shrink-0 items-center justify-center rounded-xl bg-white/25 ring-2 ring-amber-200/80">
              <img
                v-if="giftSpotlight.iconUrl"
                :src="giftSpotlight.iconUrl"
                :alt="giftSpotlight.giftName"
                class="bili-float-icon h-9 w-9 object-contain drop-shadow-[0_4px_8px_rgba(15,23,42,0.28)]"
              >
              <span v-else class="bili-float-icon text-2xl">{{ giftSpotlight.emoji }}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 text-[10px] font-bold text-amber-100">
                <span class="rounded-full bg-white/25 px-1.5 py-0.5 uppercase tracking-wider">
                  {{ giftSpotlight.tier === 'rain' ? '全屏礼赞 · 特效爆发' : '高能连击 · 感谢投喂' }}
                </span>
              </div>
              <div class="mt-0.5 flex items-baseline gap-1.5 truncate">
                <span class="text-xs font-bold text-white drop-shadow-xs">{{ giftSpotlight.sender }}</span>
                <span class="text-[11px] text-white/90">狂送</span>
                <span class="truncate text-xs font-extrabold text-white">{{ giftSpotlight.giftName }}</span>
              </div>
            </div>
            <div class="bili-num-pop flex shrink-0 items-baseline gap-0.5 pl-1 font-black italic text-amber-200 drop-shadow-[0_2px_8px_rgba(127,29,29,0.5)]">
              <span class="text-sm">×</span>
              <span class="text-2xl leading-none tabular-nums">{{ giftSpotlight.count }}</span>
            </div>
          </div>
        </div>
      </Transition>

      <!-- Head-Top Frosted Speech Bubble + Subtitle (replaces AIRI danmaku, pushes down with Live2D) -->
      <Transition name="bubble-pop">
        <div
          v-if="headBubble"
          data-testid="head-speech-bubble"
          class="pointer-events-none absolute z-35 flex"
          :class="isPipMode
            ? 'bottom-84 left-5 max-w-72 justify-start'
            : 'inset-x-0 top-14 justify-center px-6'"
          :style="giftPhysics.headBubbleOffsetStyle.value"
        >
          <button
            type="button"
            class="pointer-events-auto group relative max-w-[min(460px,78vw)] border border-pink-200/90 rounded-2xl bg-white/92 px-4 py-2.5 text-left text-slate-800 shadow-[0_12px_30px_rgba(244,114,182,0.18)] backdrop-blur-xl transition hover:border-pink-300"
            title="点击收起当前字幕气泡"
            @click="emit('dismissHeadBubble')"
          >
            <div class="mb-0.5 flex items-center justify-between gap-3 text-[10px]">
              <span class="inline-flex items-center gap-1 text-pink-600 font-semibold">
                <span class="h-1.5 w-1.5 rounded-full bg-pink-400" />
                {{ headBubble.speaker }}
              </span>
              <span class="text-slate-400 transition group-hover:text-slate-600">点击收起</span>
            </div>
            <div class="max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-[13px] font-medium leading-relaxed text-slate-800">
              {{ headBubble.text }}
            </div>
            <span
              class="absolute -bottom-1.5 h-3 w-3 rotate-45 border-b border-r border-pink-200/90 bg-white/95"
              :class="isPipMode ? 'left-8' : 'left-1/2 -translate-x-1/2'"
            />
          </button>
        </div>
      </Transition>

      <!-- Persistent Live2D / 3D Model Stage (Full Center <-> Bottom-Left PiP + Collision Physics) -->
      <div
        data-testid="live-model-stage"
        data-eye-tracking-stage
        :data-physics-offset-y="giftPhysics.offsetY.value.toFixed(1)"
        :data-gift-hits="giftPhysics.totalCollisionHits.value"
        :data-active-drops="giftPhysics.drops.value.length"
        :data-pile-fill="giftPhysics.pileFillRatio.value.toFixed(2)"
        :data-live2d-buried="giftPhysics.isBuried.value ? 'true' : 'false'"
        class="pointer-events-none transition-all duration-500 ease-out"
        :class="isPipMode
          ? 'absolute bottom-22 left-5 z-20 h-60 w-56 overflow-hidden bg-transparent'
          : 'absolute inset-0 z-10 flex items-center justify-center bg-transparent pt-7'"
      >
        <div class="relative h-full w-full" :style="giftPhysics.modelTransformStyle.value">
          <ModelSettingsPreviewStage
            :live2d-context="live2d"
            :cursor-position="stageCursorPosition"
            :paused="props.paused"
            :live2d-scene-class="SCENE_CLASS"
            :vrm-scene-class="SCENE_CLASS"
            :spine-scene-class="SCENE_CLASS"
            :tachie-scene-class="SCENE_CLASS"
            :mmd-scene-class="SCENE_CLASS"
          />
        </div>
      </div>

      <!-- PrprLive-style Falling Gift Physics & Collision Spark Overlay -->
      <div
        data-testid="gift-physics-layer"
        class="pointer-events-none absolute inset-0 z-25 overflow-hidden"
      >
        <div
          v-for="drop in giftPhysics.drops.value"
          :key="drop.id"
          data-testid="active-gift-drop"
          class="absolute left-0 top-0 select-none"
          :style="{
            width: `${drop.size}px`,
            height: `${drop.size}px`,
            opacity: drop.opacity,
            transform: `translate3d(${(drop.x - drop.size / 2).toFixed(1)}px, ${(drop.y - drop.size / 2).toFixed(1)}px, 0) rotate(${drop.rotation.toFixed(1)}deg)`,
            willChange: 'transform',
          }"
        >
          <img
            v-if="drop.iconUrl"
            :src="drop.iconUrl"
            :alt="drop.name"
            class="h-full w-full object-contain drop-shadow-[0_6px_12px_rgba(15,23,42,0.22)]"
          >
          <span v-else class="block text-center text-4xl leading-none">🎁</span>
        </div>

        <div
          v-for="spark in giftPhysics.particles.value"
          :key="spark.id"
          class="absolute left-0 top-0 rounded-full"
          :style="{
            width: `${spark.size}px`,
            height: `${spark.size}px`,
            backgroundColor: spark.color,
            opacity: spark.opacity,
            boxShadow: `0 0 8px ${spark.color}`,
            transform: `translate3d(${(spark.x - spark.size / 2).toFixed(1)}px, ${(spark.y - spark.size / 2).toFixed(1)}px, 0)`,
          }"
        />
      </div>

      <!-- Frosted Viewer & Gift Danmaku Layer (AIRI herself uses Head-Top Bubble instead) -->
      <div class="pointer-events-none absolute inset-x-0 bottom-24 top-14 z-30 overflow-hidden">
        <div
          v-for="dm in danmakus"
          :key="dm.id"
          class="danmaku-pill absolute right-0 whitespace-nowrap border rounded-full bg-white/90 px-3.5 py-1 text-xs font-medium shadow-md shadow-slate-900/5 backdrop-blur-md"
          :class="dm.kind === 'gift'
            ? 'border-pink-300 text-pink-700 bg-gradient-to-r from-pink-50/95 to-sky-50/95'
            : dm.kind === 'alert'
              ? 'border-rose-200 text-rose-700 bg-rose-50/95'
              : 'border-sky-200 text-slate-700'"
          :style="{
            top: `${dm.topPct}%`,
            animationDuration: `${dm.durationSec}s`,
          }"
        >
          <span class="mr-1.5 text-slate-400 font-normal">{{ dm.sender }}</span>
          <span>{{ dm.text }}</span>
        </div>
      </div>

      <!-- Bilibili-Style Multi-Gift Adjacent Combo Strip (one independent counter pill per gift beside sidebar) -->
      <div
        v-if="activeComboBanners.length > 0"
        data-testid="bilibili-gift-combos"
        class="pointer-events-none absolute bottom-22 right-4 z-35 max-w-[calc(100%-2rem)] flex justify-end"
      >
        <TransitionGroup
          name="bili-combo-slide"
          tag="div"
          class="flex flex-wrap-reverse items-end justify-end gap-3"
        >
          <div
            v-for="banner in activeComboBanners"
            :key="banner.key"
            :data-combo-gift-id="banner.giftId"
            :data-combo-count="banner.count"
            :class="[
              'relative min-w-44 overflow-hidden border rounded-full bg-gradient-to-r py-1.5 pl-3 pr-3.5 text-white shadow-lg backdrop-blur-xl transition-all duration-200',
              comboGradientClass(banner.tier),
            ]"
          >
            <div class="bili-sheen pointer-events-none absolute inset-0" />
            <div class="relative flex items-center gap-2">
              <div class="min-w-0 leading-tight">
                <div class="flex items-center gap-1 text-[10px] text-white/90">
                  <span class="font-semibold">{{ banner.sender }}</span>
                  <span>送出</span>
                  <span
                    v-if="comboTierLabel(banner.tier)"
                    class="rounded-full bg-white/25 px-1.5 py-0.2 text-[9px] font-bold text-amber-100"
                  >
                    {{ comboTierLabel(banner.tier) }}
                  </span>
                </div>
                <div class="max-w-28 truncate text-xs font-extrabold tracking-wide text-white drop-shadow-xs">
                  {{ banner.giftName }}
                </div>
              </div>

              <div class="relative -my-2 flex h-10 w-10 shrink-0 items-center justify-center">
                <img
                  v-if="banner.iconUrl"
                  :src="banner.iconUrl"
                  :alt="banner.giftName"
                  class="bili-float-icon h-10 w-10 object-contain drop-shadow-[0_4px_8px_rgba(15,23,42,0.3)]"
                >
                <span v-else class="bili-float-icon text-2xl">{{ banner.emoji }}</span>
              </div>

              <div
                :key="`${banner.key}-tick-${banner.bumpTick}`"
                class="bili-num-pop flex shrink-0 items-baseline gap-0.5 pl-0.5 font-black italic text-amber-200 drop-shadow-[0_2px_6px_rgba(127,29,29,0.5)]"
              >
                <span class="text-xs">×</span>
                <span class="text-xl leading-none tabular-nums">{{ banner.count }}</span>
              </div>
            </div>

            <!-- Combo linger timer bar -->
            <div class="absolute inset-x-3 bottom-0.5 h-0.5 overflow-hidden rounded-full bg-white/25">
              <div
                class="h-full rounded-full bg-amber-200 transition-[width] duration-75 ease-linear"
                :style="{ width: `${banner.progressPct}%` }"
              />
            </div>
          </div>
        </TransitionGroup>
      </div>

      <!-- Live Streaming ASR Subtitle + Subtle Status Pill -->
      <div
        v-if="(voiceCallActive && (voicePartialTranscript || voiceCallStatus === 'ducking' || voiceCallStatus === 'recording')) || phaseLabel || error"
        class="pointer-events-none absolute bottom-20 left-1/2 z-25 flex max-w-[82%] flex-col items-center gap-1.5 -translate-x-1/2"
      >
        <div
          v-if="voiceCallActive && voicePartialTranscript"
          class="border rounded-2xl px-4 py-1.5 text-xs font-medium shadow-md backdrop-blur-md transition-all"
          :class="voiceCallStatus === 'ducking'
            ? 'border-amber-300/90 bg-amber-50/95 text-amber-800'
            : 'border-emerald-300/90 bg-emerald-50/95 text-emerald-800'"
        >
          {{ voiceCallStatus === 'ducking' ? '👂 分辨中：' : '🎙️ 实时听写：' }}{{ voicePartialTranscript }}
        </div>
        <div
          v-if="error"
          class="border border-rose-200 rounded-full bg-rose-50/95 px-3.5 py-1 text-[11px] text-rose-700 shadow-sm backdrop-blur-md"
        >
          {{ error }}
        </div>
        <div
          v-else-if="phaseLabel"
          class="border border-sky-200/80 rounded-full bg-white/85 px-3.5 py-1 text-[11px] text-slate-600 shadow-sm backdrop-blur-md"
        >
          {{ phaseLabel }}
        </div>
      </div>

      <!-- Bottom Frosted Acrylic Composer Dock -->
      <div class="relative z-30 mx-4 mb-3.5 border border-[#d7e2f1] rounded-2xl bg-white/94 p-2 shadow-[0_8px_24px_rgba(18,52,102,0.10)] backdrop-blur-2xl">
        <!-- Audio Input/Output Device Popover -->
        <div
          v-if="showAudioDevicePopover"
          class="absolute bottom-16 left-0 z-40 w-80 border border-sky-100 rounded-2xl bg-white/95 p-3 shadow-slate-900/10 shadow-xl backdrop-blur-xl"
        >
          <div class="mb-2 flex items-center justify-between text-xs text-slate-700">
            <span class="font-semibold">语音通话 · 麦克风与音箱选择</span>
            <div class="flex items-center gap-2">
              <button class="text-sky-600 hover:text-sky-700" @click="emit('refreshAudioDevices')">
                刷新
              </button>
              <button class="text-slate-400 hover:text-slate-700" @click="showAudioDevicePopover = false">
                关闭
              </button>
            </div>
          </div>
          <div class="space-y-2 text-[11px]">
            <label class="block">
              <span class="mb-1 block text-slate-500">耳朵（输入麦克风 · 如 DJI Mic / C922）</span>
              <select
                :value="selectedMicId || 'default'"
                class="w-full border border-slate-200 rounded-lg bg-slate-50 px-2 py-1.5 text-slate-700 outline-none focus:border-sky-300"
                @change="emit('selectMicDevice', ($event.target as HTMLSelectElement).value)"
              >
                <option value="default">系统默认麦克风</option>
                <option v-for="d in audioInputs || []" :key="d.deviceId" :value="d.deviceId">
                  {{ d.label }}
                </option>
              </select>
            </label>
            <label class="block">
              <span class="mb-1 block text-slate-500">嘴巴（输出音箱 · 如 JBL GO / CL100 / 耳机）</span>
              <select
                :value="selectedSpeakerId || 'default'"
                class="w-full border border-slate-200 rounded-lg bg-slate-50 px-2 py-1.5 text-slate-700 outline-none focus:border-sky-300"
                @change="emit('selectSpeakerDevice', ($event.target as HTMLSelectElement).value)"
              >
                <option value="default">系统默认扬声器</option>
                <option v-for="d in audioOutputs || []" :key="d.deviceId" :value="d.deviceId">
                  {{ d.label }}
                </option>
              </select>
            </label>
            <div class="flex items-center justify-between rounded-lg bg-sky-50/80 px-2.5 py-1.5 text-[10px] text-slate-600">
              <span>🛡️ 自身声纹防打断：已记忆 <b>{{ voiceSelfPrintCount ?? 0 }}</b> 条</span>
              <button
                type="button"
                class="text-sky-600 font-medium hover:text-sky-800"
                @click="emit('resetSelfVoiceprint')"
              >
                重置重学
              </button>
            </div>
            <p class="text-[10px] text-slate-400 leading-relaxed">
              开启「连麦」后自动记住大肥鱼自己的声音并过滤回声；你轻声附和“嗯/对”不会打断她，开口下指令会立即接管。
            </p>
          </div>
        </div>
        <!-- Minimalist Gift Popover -->
        <div
          v-if="showGiftPopover"
          class="absolute bottom-16 right-0 z-40 w-80 border border-sky-100 rounded-2xl bg-white/95 p-3 shadow-slate-900/10 shadow-xl backdrop-blur-xl"
        >
          <div class="mb-2.5 flex items-center justify-between text-xs text-slate-700">
            <span class="font-semibold">免费虚拟礼物 · 弹幕互动</span>
            <button class="text-slate-400 hover:text-slate-700" @click="showGiftPopover = false">
              关闭
            </button>
          </div>
          <div class="grid grid-cols-3 gap-2">
            <button
              v-for="gift in gifts"
              :key="gift.id"
              :data-gift-popover-id="gift.id"
              class="flex flex-col items-center gap-1 border border-slate-100 rounded-xl bg-slate-50/70 px-2 py-2 text-center transition hover:border-pink-200 hover:bg-pink-50/70"
              @click="handleSendGift(gift)"
            >
              <img v-if="gift.iconUrl" :src="gift.iconUrl" :alt="gift.name" class="h-8 w-8 object-contain">
              <span v-else class="text-xl">{{ gift.emoji }}</span>
              <span class="text-[11px] text-slate-700 font-medium">{{ gift.name }}</span>
            </button>
          </div>
          <div class="mt-2.5 flex items-center gap-2 border-t border-slate-100 pt-2">
            <button
              data-testid="gift-rain-btn"
              class="flex-1 rounded-xl from-pink-400 to-sky-400 bg-gradient-to-r py-1.5 text-[11px] text-white font-semibold shadow-sm transition hover:brightness-105"
              @click="handleGiftRain()"
            >
              🌧️ 召唤全套礼物雨 ×36（堆满淹没）
            </button>
            <button
              v-if="giftPhysics.drops.value.length > 0"
              class="border border-slate-200 rounded-xl bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 transition hover:bg-rose-50 hover:text-rose-600"
              @click="giftPhysics.eruptionClear()"
            >
              🧹 清场
            </button>
          </div>
        </div>

        <!-- Overflow Menu for Secondary Voice/Audio Controls -->
        <div
          v-if="showMoreComposerMenu"
          class="absolute bottom-16 left-0 z-40 w-52 border border-[#d5e1f0] rounded-2xl bg-white/95 p-1.5 text-xs shadow-xl backdrop-blur-xl space-y-1"
        >
          <button
            class="w-full flex items-center justify-between rounded-xl px-3 py-2 text-left transition"
            :class="recording ? 'bg-rose-500 text-white' : 'text-[#344c6b] hover:bg-[#f2f6fc]'"
            @click="emit('toggleRecording'); showMoreComposerMenu = false"
          >
            <span>{{ recording ? '⏹ 停止单句录音' : '🎤 单句录音发送' }}</span>
          </button>
          <button
            data-testid="audio-devices-btn"
            class="w-full flex items-center justify-between rounded-xl px-3 py-2 text-left text-[#344c6b] transition hover:bg-[#f2f6fc]"
            @click="showMoreComposerMenu = false; showAudioDevicePopover = !showAudioDevicePopover; if (showAudioDevicePopover) emit('refreshAudioDevices')"
          >
            <span>🎧 麦克风与音箱…</span>
          </button>
          <button
            class="w-full flex items-center justify-between rounded-xl px-3 py-2 text-left transition"
            :class="autoSpeak ? 'bg-[#eef5ff] text-[#1d5fb8] font-medium' : 'text-[#647b99] hover:bg-[#f2f6fc]'"
            @click="emit('update:autoSpeak', !autoSpeak)"
          >
            <span>{{ autoSpeak ? '🔊 语音朗读已开' : '🔇 语音朗读已关' }}</span>
          </button>
        </div>

        <div class="flex items-center gap-2">
          <!-- Continuous VAD Voice Call Button -->
          <button
            data-testid="continuous-voice-call-btn"
            class="h-9 flex shrink-0 items-center gap-1.5 border rounded-[10px] px-3 text-xs font-medium transition"
            :class="voiceCallActive
              ? (voiceCallStatus === 'recording'
                ? 'border-emerald-300 bg-emerald-500 text-white shadow-sm'
                : voiceCallStatus === 'ducking'
                  ? 'border-amber-300 bg-amber-500 text-white shadow-sm'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700')
              : 'border-[#e1e9f4] bg-[#f2f6fc] text-[#344c6b] hover:border-[#9ec5f7] hover:bg-[#eef5ff] hover:text-[#1d5fb8]'"
            title="自动 VAD 连续语音通话（说完自动识别，开口即可打断）"
            @click="emit('toggleVoiceCall')"
          >
            <span>{{ voiceCallActive ? '📞' : '🎙️' }}</span>
            <span class="hidden sm:inline">{{ voiceCallBadge }}</span>
            <span
              v-if="voiceCallActive"
              class="h-2 w-2 rounded-full transition-transform duration-75"
              :class="voiceCallStatus === 'recording' ? 'bg-white' : 'bg-emerald-500'"
              :style="{ transform: `scale(${0.8 + Math.min(1, voiceMicLevel || 0) * 0.9})` }"
            />
          </button>

          <!-- Screen Look Button -->
          <button
            class="h-9 flex shrink-0 items-center gap-1.5 border border-[#e1e9f4] rounded-[10px] bg-[#f2f6fc] px-3 text-xs text-[#344c6b] font-medium transition hover:border-[#9ec5f7] hover:bg-[#eef5ff] hover:text-[#1d5fb8]"
            title="分享当前屏幕给大肥鱼看"
            @click="emit('captureScreenLook')"
          >
            <span>🖥</span>
            <span class="hidden md:inline">看屏</span>
          </button>

          <!-- Compact Overflow Trigger -->
          <button
            class="h-9 shrink-0 border rounded-[10px] px-2.5 text-xs font-bold transition"
            :class="showMoreComposerMenu || recording || showAudioDevicePopover
              ? 'border-[#9ec5f7] bg-[#eef5ff] text-[#1d5fb8]'
              : 'border-[#e1e9f4] bg-[#f2f6fc] text-[#5b6f8c] hover:border-[#9ec5f7] hover:text-[#1d5fb8]'"
            title="更多音视频设置（单句录音 / 设备 / 朗读开关）"
            @click="showMoreComposerMenu = !showMoreComposerMenu"
          >
            •••
          </button>

          <!-- Wide Clean Input Field -->
          <input
            :value="draft"
            type="text"
            class="h-9 min-w-0 flex-1 border border-[#dce6f4] rounded-[10px] bg-[#f7faff] px-3.5 text-[13px] text-[#16243b] outline-none transition focus:border-[#1d5fb8] focus:bg-white placeholder-[#7e91ab]"
            placeholder="输入想说的话，Enter 发送…"
            @input="emit('update:draft', ($event.target as HTMLInputElement).value)"
            @keydown="onInputKeydown"
          >

          <!-- Gift Popover Toggle -->
          <button
            class="h-9 flex shrink-0 items-center gap-1.5 border border-[#f7cdd8] rounded-[10px] bg-[#fff5f7] px-3.5 text-[12.5px] text-[#b84266] font-semibold transition hover:bg-[#ffe8ef]"
            @click="showGiftPopover = !showGiftPopover"
          >
            <span>🎁</span>
            <span>送礼</span>
          </button>

          <button
            v-if="busy"
            class="h-9 shrink-0 rounded-[10px] bg-rose-500 px-4 text-[12.5px] text-white font-semibold hover:bg-rose-400"
            @click="emit('stop')"
          >
            停止
          </button>
          <button
            v-else
            class="h-9 shrink-0 rounded-[10px] bg-[#1d5fb8] px-4.5 text-[12.5px] text-white font-semibold shadow-[0_2px_8px_rgba(29,95,184,0.28)] transition disabled:opacity-40 hover:bg-[#1953a1]"
            :disabled="!draft.trim()"
            @click="emit('send')"
          >
            发送
          </button>
        </div>
      </div>
    </div>

    <!-- Right Clean Sea-Blue Chat Sidebar (gifts collapsed by default for 2x timeline space) -->
    <aside
      v-if="showChatSidebar"
      class="z-20 w-[348px] flex shrink-0 flex-col border-l border-[#e1e9f4] bg-white"
    >
      <div class="h-[46px] flex items-center justify-between border-b border-[#edf2f8] px-4">
        <div class="flex items-center gap-2">
          <span class="text-[13px] text-[#193152] font-bold">互动记录</span>
          <span class="rounded-full bg-[#e8f1fd] px-2 py-0.5 text-[11px] text-[#1d5fb8] font-bold">{{ entries.length }}</span>
        </div>
        <span class="text-[11px] text-[#7a8da8]">Markdown</span>
      </div>

      <!-- Clean Scrollable Timeline -->
      <div ref="feedEl" class="flex-1 overflow-y-auto p-3.5 text-[12.5px] space-y-3">
        <div v-if="entries.length === 0" class="border border-[#e1ecfa] rounded-xl bg-[#f5f8fd] p-3.5 text-center text-[#647a98] leading-relaxed">
          {{ characterName }} 已就位 · 可以发消息、送免费小礼物，或开启「眼神跟随」。
        </div>

        <div
          v-for="item in entries"
          :key="item.id"
          class="border rounded-xl px-3 py-2.5 leading-[1.58]"
          :class="item.role === 'gift'
            ? 'border-[#f7cdd8] bg-[#fff5f7] text-[#8a2e4d]'
            : item.role === 'user'
              ? 'ml-auto max-w-[84%] border-[#c9dffb] bg-[#e8f2ff] text-[#143d75]'
              : 'border-[#e4ecf7] bg-[#f5f8fd] text-[#22354f]'"
        >
          <div class="mb-1 flex items-center justify-between text-[10.5px]">
            <span class="font-bold" :class="item.role === 'assistant' ? 'text-[#1d5fb8]' : item.role === 'user' ? 'text-[#17549f]' : 'text-[#b84266]'">
              {{ item.role === 'gift' ? `${item.giftEmoji} 礼物` : item.role === 'user' ? '我' : item.sender }}
            </span>
            <span v-if="item.tools?.length" class="rounded bg-[#e5eef9] px-1.5 py-0.5 text-[9.5px] text-[#154588]">
              {{ item.tools.length }} 工具
            </span>
          </div>
          <div
            v-if="item.text"
            class="md-body break-words"
            v-html="renderLiteMarkdown(item.text)"
          />
          <div v-else-if="item.role === 'assistant'" class="text-[#647a98]">
            {{
              item.tools?.some(t => t.status === 'running')
                ? `执行工具：${item.tools.find(t => t.status === 'running')?.displayName || item.tools.find(t => t.status === 'running')?.name}`
                : item.reasoning
                  ? '整理思路中…'
                  : '思考中…'
            }}
          </div>
        </div>
      </div>

      <!-- Collapsible Quick Gift Shelf (default collapsed) -->
      <div v-if="showQuickGifts" class="grid grid-cols-3 gap-1.5 border-t border-[#edf2f8] bg-[#fbfdff] px-3 py-2.5">
        <button
          v-for="gift in gifts"
          :key="`quick-${gift.id}`"
          :data-quick-gift-id="gift.id"
          class="flex items-center justify-center gap-1 truncate border border-[#e1e9f4] rounded-lg bg-white px-2 py-1 text-[11px] text-[#365070] transition hover:border-[#f7cdd8] hover:bg-[#fff5f7] hover:text-[#b84266]"
          :title="`免费赠送 ${gift.name}`"
          @click="handleSendGift(gift)"
        >
          <img v-if="gift.iconUrl" :src="gift.iconUrl" :alt="gift.name" class="h-4 w-4 shrink-0 object-contain">
          <span v-else>{{ gift.emoji }}</span>
          <span class="truncate">{{ gift.name }}</span>
        </button>
        <button
          data-testid="quick-gift-rain-btn"
          class="col-span-3 flex items-center justify-center gap-1.5 border border-[#f7cdd8] rounded-lg bg-[#fff5f7] py-1 text-[11px] text-[#b84266] font-semibold transition hover:bg-[#ffe8ef]"
          title="连续投喂全套礼物把大肥鱼暂时压在礼物堆底下"
          @click="handleGiftRain()"
        >
          <span>🌧️</span>
          <span>一键召唤礼物雨</span>
        </button>
      </div>

      <button
        type="button"
        class="mx-3.5 mb-3 mt-1.5 flex items-center justify-between border border-[#d5e1f0] rounded-[10px] border-dashed bg-[#f8fafd] px-3 py-2 text-[11.5px] text-[#647a98] transition hover:border-[#9ec5f7] hover:text-[#1d5fb8]"
        @click="showQuickGifts = !showQuickGifts"
      >
        <span>🎁 礼物栏{{ showQuickGifts ? '已展开' : '已折叠（点击「送礼」也可打开）' }}</span>
        <span class="text-[#1d5fb8] font-semibold">{{ showQuickGifts ? '收起 ▾' : '展开 ▴' }}</span>
      </button>
    </aside>
  </div>
</template>

<style scoped>
.kawaii-sakura-bg,
.kawaii-sky-bg,
.kawaii-pure-bg {
  background-color: #f9fbfe;
}

.kawaii-sakura-layer {
  background-image: linear-gradient(135deg, #fff5f9 0%, #ffffff 48%, #edf5ff 100%);
}

.kawaii-sky-layer {
  background-image: radial-gradient(ellipse 68% 58% at 50% 44%, #ffffff 0%, #e9f2fc 58%, #dce9f8 100%);
}

:deep(.md-body .md-list) {
  margin: 4px 0 4px 16px;
  list-style-type: disc;
}

:deep(.md-body .md-list li) {
  margin-bottom: 2px;
}

:deep(.md-body .md-code) {
  background: #e5eef9;
  color: #154588;
  padding: 1px 5px;
  border-radius: 4px;
  font-family: Consolas, monospace;
  font-size: 11px;
}

:deep(.md-body strong) {
  color: #102a4e;
  font-weight: 700;
}

.soft-halo {
  position: absolute;
  border-radius: 9999px;
  filter: blur(72px);
  animation: halo-float 16s ease-in-out infinite alternate;
}

.halo-pink {
  left: 6%;
  top: 12%;
  height: 280px;
  width: 280px;
  background: rgba(244, 114, 182, 0.16);
}

.halo-sky {
  right: 14%;
  top: 20%;
  height: 320px;
  width: 320px;
  background: rgba(56, 189, 248, 0.16);
  animation-delay: -6s;
}

.halo-white {
  left: 36%;
  bottom: 4%;
  height: 240px;
  width: 340px;
  background: rgba(255, 255, 255, 0.7);
  animation-delay: -10s;
}

@keyframes halo-float {
  from {
    transform: translate3d(0, 0, 0) scale(1);
  }
  to {
    transform: translate3d(20px, -16px, 0) scale(1.06);
  }
}

.danmaku-pill {
  animation-name: danmaku-fly;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}

@keyframes danmaku-fly {
  from {
    transform: translateX(100%);
  }
  to {
    transform: translateX(-115vw);
  }
}

.gift-pop-enter-active,
.gift-pop-leave-active {
  transition: all 0.3s ease;
}

.gift-pop-enter-from,
.gift-pop-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.95);
}

.bubble-pop-enter-active {
  transition: all 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.bubble-pop-leave-active {
  transition: all 0.2s ease;
}

.bubble-pop-enter-from,
.bubble-pop-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.96);
}

.bili-combo-slide-enter-active,
.bili-combo-slide-leave-active {
  transition: all 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.bili-combo-slide-enter-from {
  opacity: 0;
  transform: translateX(28px) scale(0.9);
}

.bili-combo-slide-leave-to {
  opacity: 0;
  transform: translateY(-10px) scale(0.92);
}

.bili-spotlight-enter-active,
.bili-spotlight-leave-active {
  transition: all 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}

.bili-spotlight-enter-from {
  opacity: 0;
  transform: translateX(-36px) scale(0.94);
}

.bili-spotlight-leave-to {
  opacity: 0;
  transform: translateY(-12px) scale(0.95);
}

.bili-num-pop {
  animation: bili-combo-pop 0.24s cubic-bezier(0.34, 1.56, 0.64, 1);
}

@keyframes bili-combo-pop {
  0% {
    transform: scale(1.45) rotate(-5deg);
  }
  100% {
    transform: scale(1) rotate(0deg);
  }
}

.bili-sheen {
  background: linear-gradient(115deg, transparent 22%, rgba(255, 255, 255, 0.38) 46%, transparent 70%);
  animation: bili-sheen-sweep 1.8s ease-in-out infinite;
}

@keyframes bili-sheen-sweep {
  0% {
    transform: translateX(-110%);
  }
  65%,
  100% {
    transform: translateX(130%);
  }
}

.bili-float-icon {
  animation: bili-float-icon 1.5s ease-in-out infinite alternate;
}

@keyframes bili-float-icon {
  from {
    transform: translateY(1px) rotate(-3deg) scale(1);
  }
  to {
    transform: translateY(-3px) rotate(4deg) scale(1.06);
  }
}

.bili-stage-glow-left {
  background: radial-gradient(circle, rgba(251, 114, 153, 0.28) 0%, rgba(251, 191, 36, 0.14) 48%, transparent 72%);
}

.bili-stage-glow-right {
  background: radial-gradient(circle, rgba(35, 173, 229, 0.28) 0%, rgba(251, 114, 153, 0.16) 50%, transparent 72%);
}

.bili-sparkle {
  position: absolute;
  font-size: 16px;
  color: #fbbf24;
  text-shadow: 0 0 10px rgba(251, 114, 153, 0.65);
  animation: bili-twinkle 1.6s ease-in-out infinite alternate;
}

.bili-sparkle-1 {
  left: 8%;
  top: 24%;
}

.bili-sparkle-2 {
  right: 12%;
  top: 22%;
  color: #fb7299;
  animation-delay: -0.4s;
}

.bili-sparkle-3 {
  left: 14%;
  bottom: 28%;
  color: #38bdf8;
  animation-delay: -0.9s;
}

.bili-sparkle-4 {
  right: 16%;
  bottom: 34%;
  animation-delay: -1.3s;
}

@keyframes bili-twinkle {
  from {
    opacity: 0.25;
    transform: scale(0.75) rotate(0deg);
  }
  to {
    opacity: 0.95;
    transform: scale(1.22) rotate(18deg);
  }
}
</style>
