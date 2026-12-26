<script setup lang="ts">
import type { AgentOpenCodeWindowSource, ModelProviderHubSnapshot } from '../../shared/eventa'
import type {
  CapturedGameWindow,
  ConductorWorkerSnapshot,
  DanmakuItem,
  GiftDefinition,
  HeadSpeechBubble,
  StudioBackdropMode,
  TranscriptEntry,
} from '../components/opencode/types'
import type {
  BrainFleetSnapshot,
  BrainGameStatus,
  BrainHealth,
  BrainSessionMeta,
  BrainStreamEvent,
} from '../utils/brainClient'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { isElectronWindow } from '@proj-airi/stage-shared'
import { createLive2D } from '@proj-airi/stage-ui-live2d'
import { useAudioContext, useSpeakingStore } from '@proj-airi/stage-ui/stores/audio'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { useLocalStorage } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'

import ChatSpeechMuteButton from '../components/chat-window/chat-speech-mute-button.vue'
import DshWorkspaceView from '../components/opencode/DshWorkspaceView.vue'
import GameArcadeView from '../components/opencode/GameArcadeView.vue'
import LiveStudioView from '../components/opencode/LiveStudioView.vue'
import QqMessengerView from '../components/opencode/QqMessengerView.vue'
import SettingsCenterView from '../components/opencode/SettingsCenterView.vue'
import ToolboxView from '../components/opencode/ToolboxView.vue'
import VrcLibraryView from '../components/opencode/VrcLibraryView.vue'
import WindowTitleBar from '../components/Window/TitleBar.vue'
import ChatPageShell from './chat-page-shell.vue'

import appLogoPng from '../assets/brand/app-logo.png'
import giftBobaPng from '../assets/gifts/gift_boba.png'
import giftCharmPng from '../assets/gifts/gift_charm.png'
import giftFishPng from '../assets/gifts/gift_fish.png'
import giftRicePng from '../assets/gifts/gift_rice.png'
import giftStarPng from '../assets/gifts/gift_star.png'
import giftWhalePng from '../assets/gifts/gift_whale.png'

import { APP_WINDOW_TITLE } from '../app-display-name'
import { mapBrainMessagesToEntries } from '../components/opencode/historyOrder'
import {
  buildInterruptionPromptContext,
  createClauseStreamTracker,
  createStreamingSpeechQueue,
  isLikelySelfEcho,
  type SpeechInterruptSnapshot,
} from '../components/opencode/streaming-speech-queue'
import { useContinuousVoiceCall } from '../components/opencode/useContinuousVoiceCall'
import { useGiftComboBanners } from '../components/opencode/useGiftComboBanners'
import {
  electronOpenCodeCaptureScreen,
  electronOpenCodeGameLaunch,
  electronOpenCodeListWindows,
  electronSettingsGetProviders,
} from '../../shared/eventa'
import { useWebcamEyeTracking } from '../composables/useWebcamEyeTracking'
import { brainApi, getBrainBase } from '../utils/brainClient'
import { buildConductorAnnouncement, isSafeToAnnounceConductor } from '../utils/conductor-announcer'
import { createLive2DCommandRunner, estimateCommandHoldMs, listLive2DCatalog } from '../utils/live2d-command'
import { computeNormalizedSpeechMouth, createLive2DPerformanceController } from '../utils/live2d-performance'
import { cleanTextForSpeech } from '../utils/speech-clean'

type MainView = 'studio' | 'arcade' | 'qq' | 'workspace' | 'toolbox' | 'vrc' | 'settings'

const AVAILABLE_MODELS = [
  'deepseek-v4-flash',
  'hy4flash-free',
  'hy4flash',
  'deepseek-v4.1-flash',
]
const dynamicModels = ref<string[]>([...AVAILABLE_MODELS])

function handleProvidersUpdated(snap: ModelProviderHubSnapshot, applyPrimary = true) {
  const discovered: string[] = []
  for (const p of snap.providers || []) {
    if (!p.enabled)
      continue
    for (const m of p.models || [])
      discovered.push(`${p.slug}/${m}`)
  }
  dynamicModels.value = Array.from(new Set([...discovered, ...AVAILABLE_MODELS]))
  if (applyPrimary) {
    const nextPrimary = snap.assignments?.studioPrimary || snap.assignments?.workspacePrimary
    if (nextPrimary)
      selectedModel.value = nextPrimary
  }
}

const FREE_GIFTS: GiftDefinition[] = [
  { id: 'fish', name: '脆脆鱼干', emoji: '🐟', iconUrl: giftFishPng, badge: '免费', promptHint: '主人给你投喂了一包香脆小鱼干！' },
  { id: 'rice', name: '热乎白饭', emoji: '🍚', iconUrl: giftRicePng, badge: '免费', promptHint: '主人给你盛了一碗热腾腾的白米饭！' },
  { id: 'boba', name: '波波奶茶', emoji: '🧋', iconUrl: giftBobaPng, badge: '免费', promptHint: '主人请你喝半糖加料珍珠奶茶～' },
  { id: 'star', name: '许愿星星', emoji: '⭐', iconUrl: giftStarPng, badge: '免费', promptHint: '主人向你发射了一颗闪亮亮的许愿星星！' },
  { id: 'whale', name: '肥鱼抱枕', emoji: '🐳', iconUrl: giftWhalePng, badge: '免费', promptHint: '主人送了你一个软乎乎的大肥鱼同款抱枕！' },
  { id: 'charm', name: '不炸护符', emoji: '🎮', iconUrl: giftCharmPng, badge: '免费', promptHint: '主人给你贴了【游戏永不卡死加护】护身符！' },
]

const live2d = createLive2D()
const live2dCommandRunner = createLive2DCommandRunner(live2d)
let manualLive2dHoldUntil = 0
const live2dPerformer = createLive2DPerformanceController(live2d, {
  shouldHoldExternalPose: () => Date.now() < Math.max(manualLive2dHoldUntil, live2dCommandRunner.getActiveHoldUntil()),
})
let live2dSyncTimer: ReturnType<typeof setTimeout> | undefined
const live2dBridge = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('airi-opencode-live2d-bridge') : null

function pushLive2dCatalogToBrain() {
  const catalog = listLive2DCatalog(live2d)
  if (!catalog.expressions.length && !catalog.motions.length)
    return
  void brainApi.syncLive2dCatalog({
    modelName: activeCard.value?.name || '大肥鱼小姐',
    expressions: catalog.expressions,
    motions: catalog.motions,
  }).catch(() => {})
}

watch(
  [() => live2d.expressions.enabled.value, () => live2d.motions.enabled.value],
  () => {
    if (live2dSyncTimer)
      clearTimeout(live2dSyncTimer)
    live2dSyncTimer = setTimeout(pushLive2dCatalogToBrain, 250)
  },
  { immediate: true },
)

onScopeDispose(() => {
  if (live2dSyncTimer)
    clearTimeout(live2dSyncTimer)
  live2dCommandRunner.dispose()
  live2dPerformer.dispose()
  live2dBridge?.close()
  live2d.dispose()
})

const hasNativeControls = isElectronWindow(window) && window.platform === 'darwin'
const cardStore = useAiriCardStore()
const { activeCard } = storeToRefs(cardStore)
const speechStore = useSpeechStore()
const speakingStore = useSpeakingStore()
const audioContextStore = useAudioContext()

const invokeListWindows = useElectronEventaInvoke(electronOpenCodeListWindows)
const invokeLaunchGame = useElectronEventaInvoke(electronOpenCodeGameLaunch)
const invokeCaptureScreen = useElectronEventaInvoke(electronOpenCodeCaptureScreen)

const defaultToOpenCode = useLocalStorage('airi.opencode.default', true)
const autoSpeak = useLocalStorage('airi.opencode.autoSpeak', true)
const speechSpeed = useLocalStorage<number>('airi.opencode.speechSpeed', 1)
const backdrop = useLocalStorage<StudioBackdropMode>('airi.opencode.backdrop', 'dream')
const activeView = ref<MainView>('studio')

const {
  trackingEnabled,
  trackingStatus,
  trackingNote,
  gazeCursorPosition,
  toggleTracking,
} = useWebcamEyeTracking({
  // The camera closes when the studio goes off screen and reopens after the studio returns.
  active: () => activeView.value === 'studio',
})

const brainHealth = ref<BrainHealth>({ ok: false, model: 'deepseek-v4-flash' })
const sseConnected = ref(false)
const sessionID = ref<string | null>(null)
const sessions = ref<BrainSessionMeta[]>([])
// Port shown in the "brain offline" hint: follows the configured brain URL instead of a
// hardcoded 18800, so a shadow/prod brain on another port reports itself correctly.
const brainPortLabel = (() => {
  try { return new URL(getBrainBase()).port || '18800' }
  catch { return '18800' }
})()
const selectedModel = ref('deepseek-v4-flash')
const tokenStats = ref({ input: 0, output: 0, cacheRead: 0 })

type ChatChannel = 'studio' | 'workspace'
interface ChannelSessionBucket {
  sessionID: string | null
  entries: TranscriptEntry[]
  tokenStats: { input: number, output: number, cacheRead: number }
  model: string
}
const channelBuckets: Record<ChatChannel, ChannelSessionBucket> = {
  studio: { sessionID: null, entries: [], tokenStats: { input: 0, output: 0, cacheRead: 0 }, model: 'deepseek-chat' },
  workspace: { sessionID: null, entries: [], tokenStats: { input: 0, output: 0, cacheRead: 0 }, model: 'gpt-6.2-sol' },
}
let activeChatChannel: ChatChannel = 'studio'
const seenRotationKeys = new Set<string>()

const ops = ref<BrainFleetSnapshot>({
  updatedAt: '',
  games: [],
  teamMessages: [],
  pendingJobs: 0,
  memoryCount: 927,
  watchdog: { enabled: true, lastAt: '', summary: 'OpenCode 本体哨兵初始化中…' },
})
const fleetNotice = ref<string>()
let fleetNoticeTimer: ReturnType<typeof setTimeout> | undefined
watch(fleetNotice, (val) => {
  if (fleetNoticeTimer) {
    clearTimeout(fleetNoticeTimer)
    fleetNoticeTimer = undefined
  }
  if (val) {
    fleetNoticeTimer = setTimeout(() => {
      fleetNotice.value = undefined
    }, 3500)
  }
})
onScopeDispose(() => {
  if (fleetNoticeTimer)
    clearTimeout(fleetNoticeTimer)
})
const activeGamePill = computed(() => {
  const shortNames: Record<string, string> = {
    stardew: '星露谷',
    factorio: '异星工厂',
    rimworld: '环世界',
    minecraft: 'MC',
  }
  const list = ops.value.games || []
  const running = list.find(g => g.executorRunning)
  if (running) {
    const label = shortNames[running.id] || running.name.split(' ')[0]
    return { text: `${label} · 托管中`, running: true }
  }
  const online = list.find(g => g.online)
  if (online) {
    const label = shortNames[online.id] || online.name.split(' ')[0]
    return { text: `${label} · 在线`, running: false }
  }
  return null
})
const windows = ref<AgentOpenCodeWindowSource[]>([])
const loadingWindows = ref(false)
const capturedGames = ref<CapturedGameWindow[]>([])

const entries = ref<TranscriptEntry[]>([])
const danmakus = ref<DanmakuItem[]>([])
const headBubble = ref<HeadSpeechBubble | null>(null)
const giftCombos = useGiftComboBanners({
  lingerMs: 5500,
  reactionDebounceMs: 2400,
  onSettledReaction(items) {
    if (busy.value || items.length === 0)
      return
    if (items.length === 1) {
      const [only] = items
      const countNote = only.count > 1 ? ` 连续 ×${only.count}` : ''
      void sendText(`${only.promptHint}${countNote}（请用一句可爱自然的话简短开心地回应）`, { silentEcho: true })
      return
    }
    const summary = items.map(i => `${i.giftName} ×${i.count}`).join('、')
    void sendText(`主人刚刚连续投喂了：${summary}！（请用一句可爱开心地统合回应主人的投喂）`, { silentEcho: true })
  },
})
const conductorWorkers = ref<ConductorWorkerSnapshot[]>([])
const conductorDispatching = ref(false)
const conductorError = ref<string>()
const runningConductorCount = computed(() =>
  conductorWorkers.value.filter(w => w.status === 'queued' || w.status === 'running').length,
)
const draft = ref('')
const teamTarget = ref<'engineer' | 'resident-1' | 'resident-2' | 'all'>('engineer')
const teamDraft = ref('')
const teamFeedback = ref<string>()
const error = ref<string>()
const busy = ref(false)
const speaking = ref(false)
const recording = ref(false)
const phaseLabel = ref('')

let assistantEntry: TranscriptEntry | undefined
// A turn is finished once `done` arrives; late `text` frames must not stretch or recreate the bubble.
let turnDone = false
let turnStreamSpoken = false
let turnLive2dPerformed = false
let pendingInterruptSnapshot: SpeechInterruptSnapshot | null = null
let pendingBargeStop: Promise<void> | null = null
let stoppingSpeech = false
let conductorAnnounceTimer: ReturnType<typeof setTimeout> | undefined
const pendingConductorAnnouncements: ConductorWorkerSnapshot[] = []
const announcedConductorIds = new Set<string>()
const clauseStream = createClauseStreamTracker()
const MAX_ASSISTANT_TEXT = 20000
let stopSse: (() => void) | undefined
let currentAudio: HTMLAudioElement | undefined
let ttsAbort: AbortController | undefined
let lipSyncRaf = 0
let danmakuLane = 0
let headBubbleTimer: ReturnType<typeof setTimeout> | undefined
let mediaRecorder: MediaRecorder | null = null
let recChunks: BlobPart[] = []
let speechRec: { stop?: () => void } | null = null

function clearHeadBubble() {
  if (headBubbleTimer) {
    clearTimeout(headBubbleTimer)
    headBubbleTimer = undefined
  }
  headBubble.value = null
}

function showHeadBubble(speaker: string, text: string) {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean)
    return
  if (headBubbleTimer) {
    clearTimeout(headBubbleTimer)
    headBubbleTimer = undefined
  }
  const bubbleId = `hb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  headBubble.value = { id: bubbleId, speaker, text: clean }
  // Hold proportional to subtitle length (5.5s-15s), auto-clear when idle or immediately replaced by next utterance
  const durationMs = Math.min(15000, Math.max(5500, clean.length * 220))
  headBubbleTimer = setTimeout(() => {
    if (headBubble.value?.id === bubbleId)
      headBubble.value = null
  }, durationMs)
}

onScopeDispose(clearHeadBubble)

function pushDanmaku(sender: string, text: string, kind: DanmakuItem['kind'] = 'chat') {
  if (kind === 'reply') {
    showHeadBubble(sender, text)
    return
  }
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 64)
  if (!clean)
    return
  const lane = (danmakuLane++ % 4)
  // Float viewer/gift danmaku across lower waist band (60%-81%) so her face and head-top speech bubble remain unobstructed
  const topPct = 60 + lane * 7
  const durationSec = kind === 'gift' ? 8.5 : 9.5
  const colorMap: Record<DanmakuItem['kind'], string> = {
    chat: 'border-sky-300/60 bg-sky-500/35 text-white',
    reply: 'border-pink-300/65 bg-pink-500/40 text-pink-50',
    gift: 'border-amber-200/80 bg-gradient-to-r from-amber-500/80 to-pink-500/80 text-white',
    alert: 'border-rose-300/70 bg-rose-500/55 text-white',
  }
  const id = `dm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  danmakus.value.push({
    id,
    sender,
    text: clean,
    kind,
    topPct,
    durationSec,
    colorClass: colorMap[kind],
  })
  setTimeout(() => {
    danmakus.value = danmakus.value.filter(d => d.id !== id)
  }, durationSec * 1000 + 300)
}

function setSpeakingState(next: boolean) {
  speaking.value = next
  speakingStore.nowSpeaking = next
  if (!next)
    speakingStore.mouthOpenSize = 0
  live2dPerformer.onSpeakingChange(next)
  live2dBridge?.postMessage({ type: 'speaking', nowSpeaking: next, mouthOpenSize: next ? speakingStore.mouthOpenSize : 0 })
}

let autoEnrolledSelfClips = 0
let autoEnrolledRoomClips = 0
const speakerVoiceprintStatus = ref<{ selfCount: number, roomCount: number, available: boolean }>({
  selfCount: 0,
  roomCount: 0,
  available: false,
})

async function refreshSpeakerVoiceprintStatus() {
  try {
    const r = await fetch('http://127.0.0.1:8932/v1/speaker/status')
    if (!r.ok)
      return
    const data = await r.json()
    speakerVoiceprintStatus.value = {
      selfCount: Number(data.selfCount || 0),
      roomCount: Number(data.roomCount || 0),
      available: Boolean(data.available),
    }
    autoEnrolledSelfClips = speakerVoiceprintStatus.value.selfCount
    autoEnrolledRoomClips = speakerVoiceprintStatus.value.roomCount
  }
  catch {}
}

async function enrollSelfVoiceprint(role: 'self' | 'self_room', blob: Blob) {
  if (!blob || blob.size < 2000)
    return
  if (role === 'self' && autoEnrolledSelfClips >= 5)
    return
  if (role === 'self_room' && autoEnrolledRoomClips >= 6)
    return
  if (role === 'self')
    autoEnrolledSelfClips++
  else
    autoEnrolledRoomClips++
  try {
    const r = await fetch(`http://127.0.0.1:8932/v1/speaker/enroll?role=${role}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/wav' },
      body: blob,
    })
    if (r.ok) {
      const data = await r.json()
      speakerVoiceprintStatus.value = {
        selfCount: Number(data.selfCount || 0),
        roomCount: Number(data.roomCount || 0),
        available: Boolean(data.available),
      }
    }
  }
  catch {}
}

async function resetSelfVoiceprint() {
  autoEnrolledSelfClips = 0
  autoEnrolledRoomClips = 0
  try {
    const r = await fetch('http://127.0.0.1:8932/v1/speaker/reset?role=all', { method: 'POST' })
    if (r.ok) {
      const data = await r.json()
      speakerVoiceprintStatus.value = {
        selfCount: Number(data.selfCount || 0),
        roomCount: Number(data.roomCount || 0),
        available: Boolean(data.available),
      }
      phaseLabel.value = '🔄 已清空自身声纹，将在接下来的对话中重新记忆'
    }
  }
  catch {}
}

// Apply mild slowdowns (< 1.0) client-side with pitch preservation so GPT-SoVITS synthesizes
// cleanly at 1.0 (avoiding ffmpeg atempo temp files, SSL latent stretching, and disabled streaming).
function resolveTtsSpeedPair(rawSpeed: number): { serverSpeed: number, clientPlaybackRate: number } {
  const clamped = Math.max(0.65, Math.min(1.45, Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 1))
  if (clamped < 1)
    return { serverSpeed: 1, clientPlaybackRate: clamped }
  return { serverSpeed: clamped, clientPlaybackRate: 1 }
}

function applyClientPlaybackRate(audio: HTMLAudioElement, rate: number) {
  if (!Number.isFinite(rate) || rate === 1)
    return
  try {
    audio.preservesPitch = true
    ;(audio as any).webkitPreservesPitch = true
    audio.playbackRate = rate
  }
  catch {}
}

const speechQueue = createStreamingSpeechQueue({
  maxPrefetch: 3,
  onClausePlaying: text => showHeadBubble(activeCard.value?.name || '大肥鱼小姐', text),
  synthesizeBlob: async (forBrain, plain, signal) => {
    const channel = activeView.value === 'workspace' ? 'workspace' : 'studio'
    const { serverSpeed } = resolveTtsSpeedPair(speechSpeed.value)
    let blob: Blob | undefined
    try {
      blob = await brainApi.tts(forBrain, undefined, channel, serverSpeed, signal)
    }
    catch (err) {
      if (signal.aborted)
        return undefined
      blob = await speechStore.synthesizeLine(plain, signal) ?? undefined
    }
    if (blob && blob.size > 2000 && autoEnrolledSelfClips < 5)
      void enrollSelfVoiceprint('self', blob)
    return blob
  },
  playAudio: async (audio, blobUrl, signal) => {
    const { clientPlaybackRate } = resolveTtsSpeedPair(speechSpeed.value)
    applyClientPlaybackRate(audio, clientPlaybackRate)
    await applyAudioOutputSinkToElement(audio)
    if (signal.aborted)
      return
    await playSpeechAudio(audio, blobUrl, undefined, undefined, true, signal)
  },
  onSpeakingChange: setSpeakingState,
  onError: (err) => {
    console.warn('[tts] streaming queue error:', err)
  },
})

function stopSpeech() {
  if (stoppingSpeech)
    return
  stoppingSpeech = true
  try {
    if (lipSyncRaf) {
      cancelAnimationFrame(lipSyncRaf)
      lipSyncRaf = 0
    }
    ttsAbort?.abort()
    ttsAbort = undefined
    speechQueue.setVolume(1.0)
    speechQueue.clear()
    if (currentAudio) {
      currentAudio.pause()
      // `src=''` re-resolves to the page URL and can make the element re-fetch; drop the
      // attribute and reset the media element instead.
      currentAudio.removeAttribute('src')
      try {
        currentAudio.load()
      }
      catch {}
      currentAudio = undefined
    }
    setSpeakingState(false)
  }
  finally {
    stoppingSpeech = false
  }
}

// Speech sanitization lives in `../utils/speech-clean`.

/** `?legacyTts=1` keeps the old blob()-only path around for A/B measurement. */
function useLegacyTts(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('legacyTts') === '1'
  }
  catch {
    return false
  }
}

/**
 * Route one audio element through the WebAudio analyser (lip sync), start playback and
 * drive the mouth until it ends. Shared by the streaming path and the blob fallback, so
 * the two only differ in how the bytes arrive.
 * `startGuardMs` bounds how long a streamed element may stay silent before it is
 * considered broken and handed back to the caller for a blob fallback.
 */
async function playSpeechAudio(
  audio: HTMLAudioElement,
  objectUrl?: string,
  startGuardMs?: number,
  onInterrupted?: () => void,
  waitUntilEnded = false,
  signal?: AbortSignal,
) {
  currentAudio = audio
  let resolveEnded: (() => void) | undefined
  const endedPromise = waitUntilEnded
    ? new Promise<void>((resolve) => {
        resolveEnded = resolve
      })
    : undefined

  let sourceNode: MediaElementAudioSourceNode | undefined
  let analyserNode: AnalyserNode | undefined
  try {
    const ctx = audioContextStore.audioContext
    if (ctx.state === 'suspended')
      await ctx.resume()
    if (signal?.aborted) {
      if (currentAudio === audio)
        currentAudio = undefined
      resolveEnded?.()
      return
    }
    analyserNode = ctx.createAnalyser()
    analyserNode.fftSize = 1024
    analyserNode.smoothingTimeConstant = 0.72
    sourceNode = ctx.createMediaElementSource(audio)
    sourceNode.connect(analyserNode)
    analyserNode.connect(ctx.destination)
  }
  catch {}

  const timeDomainBuf = analyserNode ? new Uint8Array(analyserNode.fftSize) : undefined
  const freqDataBuf = analyserNode ? new Uint8Array(analyserNode.frequencyBinCount) : undefined
  const emptyFreq = new Uint8Array(0)
  const emptyTime = new Uint8Array(0)
  let smoothedMouth = 0
  const startedAtMs = performance.now()
  let lastTickMs = startedAtMs
  const tickLipSync = () => {
    if (!speaking.value || currentAudio !== audio)
      return
    const nowMs = performance.now()
    const dtSec = (nowMs - lastTickMs) / 1000
    lastTickMs = nowMs
    if (analyserNode && timeDomainBuf && freqDataBuf) {
      analyserNode.getByteTimeDomainData(timeDomainBuf)
      analyserNode.getByteFrequencyData(freqDataBuf)
      smoothedMouth = computeNormalizedSpeechMouth({
        timeDomain: timeDomainBuf,
        freqData: freqDataBuf,
        sampleRate: audioContextStore.audioContext.sampleRate,
        prevMouth: smoothedMouth,
        dtSec,
        fallbackElapsedSec: (nowMs - startedAtMs) / 1000,
      })
    }
    else {
      smoothedMouth = computeNormalizedSpeechMouth({
        timeDomain: emptyTime,
        freqData: emptyFreq,
        sampleRate: 0,
        prevMouth: smoothedMouth,
        dtSec,
        fallbackElapsedSec: (nowMs - startedAtMs) / 1000,
      })
    }
    speakingStore.mouthOpenSize = smoothedMouth
    live2dBridge?.postMessage({ type: 'speaking', nowSpeaking: true, mouthOpenSize: smoothedMouth })
    lipSyncRaf = requestAnimationFrame(tickLipSync)
  }

  const releaseNodes = () => {
    try {
      sourceNode?.disconnect()
    }
    catch {}
    try {
      analyserNode?.disconnect()
    }
    catch {}
  }
  const cleanup = () => {
    signal?.removeEventListener('abort', onAbort)
    // Only blob: URLs are ours to revoke; a streamed /tts URL must just be dropped.
    if (!waitUntilEnded && objectUrl)
      URL.revokeObjectURL(objectUrl)
    releaseNodes()
    if (waitUntilEnded) {
      try {
        audio.pause()
      }
      catch {}
      if (currentAudio === audio)
        currentAudio = undefined
      resolveEnded?.()
      return
    }
    if (currentAudio === audio)
      stopSpeech()
  }
  const onAbort = () => cleanup()
  signal?.addEventListener('abort', onAbort, { once: true })
  audio.onended = cleanup
  audio.onpause = () => {
    if (waitUntilEnded && !audio.ended) {
      cleanup()
    }
  }
  // A streamed wave can die half-way (upstream killed, sidecar restarted). `error` while the
  // element has not finished is a truncation, not an ending: hand it back to the caller so the
  // same utterance can be re-played from a byte-complete blob. One shot, no retry loops.
  audio.onerror = () => {
    const truncated = !audio.ended
    if (truncated && onInterrupted) {
      audio.onended = null
      audio.onerror = null
      releaseNodes()
      try {
        audio.pause()
      }
      catch {}
      if (currentAudio === audio)
        currentAudio = undefined
      if (objectUrl)
        URL.revokeObjectURL(objectUrl)
      try {
        onInterrupted()
      }
      catch {}
      resolveEnded?.()
      return
    }
    cleanup()
  }

  const playPromise = audio.play()
  try {
    if (typeof startGuardMs === 'number' && startGuardMs > 0) {
      await Promise.race([
        playPromise,
        new Promise<void>((_, reject) => {
          setTimeout(() => reject(new Error(`no audio start within ${startGuardMs}ms`)), startGuardMs)
        }),
      ])
    }
    else {
      await playPromise
    }
  }
  catch (err) {
    // Detach a failed element without clearing `speaking`, so the caller may still
    // fall back to the blob path within the same utterance.
    playPromise.catch(() => {})
    signal?.removeEventListener('abort', onAbort)
    audio.onended = null
    audio.onpause = null
    audio.onerror = null
    releaseNodes()
    if (!waitUntilEnded && objectUrl)
      URL.revokeObjectURL(objectUrl)
    try {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    catch {}
    if (currentAudio === audio)
      currentAudio = undefined
    resolveEnded?.()
    throw err
  }
  lipSyncRaf = requestAnimationFrame(tickLipSync)
  if (endedPromise)
    await endedPromise
}

async function speakText(raw: string) {
  if (!useLegacyTts()) {
    const clauses = clauseStream.splitFinalText(raw)
    if (!clauses.length)
      return
    stopSpeech()
    speechQueue.startTurn()
    speechQueue.enqueue(clauses)
    return
  }
  const { forBrain, plain } = cleanTextForSpeech(raw)
  if (!plain)
    return
  stopSpeech()
  const controller = new AbortController()
  ttsAbort = controller
  setSpeakingState(true)
  const channel = activeView.value === 'workspace' ? 'workspace' : 'studio'
  let fallbackStarted = false
  let blobUrl: string | undefined
  // Shared by "stream never started" and "stream died half-way": both end up here exactly once.
  const playBlobFallback = async (reason: string) => {
    if (fallbackStarted || controller.signal.aborted)
      return
    fallbackStarted = true
    console.warn(`[tts] ${reason}; falling back to blob()`)
    let blob: Blob | undefined
    const { serverSpeed, clientPlaybackRate } = resolveTtsSpeedPair(speechSpeed.value)
    try {
      blob = await brainApi.tts(forBrain, undefined, channel, serverSpeed)
    }
    catch {
      blob = await speechStore.synthesizeLine(plain, controller.signal) ?? undefined
    }
    if (!blob || controller.signal.aborted) {
      stopSpeech()
      return
    }
    blobUrl = URL.createObjectURL(blob)
    // `<audio>` cannot read response headers, but the blob can: a non-wav body means the
    // bridge fell back to edge-tts (`audio/mpeg`), which is slow and not the local voice.
    if (blob.type && !blob.type.includes('wav'))
      console.warn(`[tts] degraded-source: fallback body is "${blob.type}" (not audio/wav) — bridge fell back to a remote engine`)
    const fallbackAudio = new Audio(blobUrl)
    applyClientPlaybackRate(fallbackAudio, clientPlaybackRate)
    await playSpeechAudio(fallbackAudio, blobUrl)
  }
  try {
    if (!useLegacyTts()) {
      // A plan: let <audio> pull /tts directly, so the first PCM frames play while the
      // model is still generating the rest of the sentence.
      const { serverSpeed, clientPlaybackRate } = resolveTtsSpeedPair(speechSpeed.value)
      const streamAudio = new Audio()
      applyClientPlaybackRate(streamAudio, clientPlaybackRate)
      // The analyser needs a CORS-clean element: the file:// page sends Origin "null"
      // and the brain echoes it back, so anonymous mode keeps lip sync alive.
      streamAudio.crossOrigin = 'anonymous'
      streamAudio.preload = 'auto'
      streamAudio.src = brainApi.ttsUrl(forBrain, undefined, serverSpeed, channel)
      // Degraded-source watch. `<audio>` cannot read response headers, so silence alone cannot
      // tell "the bridge fell back to edge-tts (audio/mpeg, ~10 s to first byte)" from "this is
      // a 2000-char line and its first byte legitimately takes >100 s". Ask the bridge what it
      // answered and judge on content-type only. The status table is written when the upstream
      // headers arrive, so an early `known:false` is normal — keep polling instead of deciding.
      const startedAt = performance.now()
      let yieldedToFallback = false
      // One flat guard for every line length: the sidecar needs up to 540 s for 2000 chars, but
      // waiting that long in silence is worse than a second blob attempt. 30 s sits above the
      // measured first-sound p90 (3.9 s) and worst case (4.2 s) with room for a busy stack.
      const streamGuardMs = 30_000
      const probeFirstAtMs = 5000
      const probeEveryMs = 2000
      const probeUntilMs = 25_000
      let lastProbeAt = Number.NEGATIVE_INFINITY
      let probeInFlight = false
      const stallWatch = setInterval(() => {
        if (streamAudio.currentTime > 0 || !speaking.value) {
          clearInterval(stallWatch)
          return
        }
        const elapsed = performance.now() - startedAt
        if (elapsed < probeFirstAtMs || probeInFlight || elapsed - lastProbeAt < probeEveryMs)
          return
        lastProbeAt = elapsed
        probeInFlight = true
        void (async () => {
          try {
            const status = await brainApi.ttsStatus(forBrain)
            const contentType = String(status?.contentType || '')
            if (status?.known && contentType.includes('mpeg')) {
              yieldedToFallback = true
              console.warn(`[tts] degraded-source: bridge answered "${contentType}" (${status.backend}) — remote engine fallback, switching to blob() now`)
              clearInterval(stallWatch)
              try {
                streamAudio.pause()
                streamAudio.removeAttribute('src')
                streamAudio.load()
              }
              catch {}
              void playBlobFallback('degraded-source: bridge answered non-wav audio').catch(() => stopSpeech())
              return
            }
            if (status?.known) {
              console.info(`[tts] bridge answered "${contentType}" (${status.backend}) — still streaming, not judging`)
              clearInterval(stallWatch)
              return
            }
            // Not in the table yet: the upstream headers have not arrived. Silence is expected.
            if (performance.now() - startedAt >= probeUntilMs) {
              console.info(`[tts] bridge reported no status within ${probeUntilMs} ms — keeping the stream alive until the guard`)
              clearInterval(stallWatch)
            }
          }
          finally {
            probeInFlight = false
          }
        })()
      }, 500)
      try {
        await playSpeechAudio(
          streamAudio,
          undefined,
           streamGuardMs,
          // Truncated mid-playback: the promise already resolved, so this is the only place
          // that can still rescue the utterance.
          () => { void playBlobFallback('stream died mid-playback').catch(() => stopSpeech()) },
        )
        return
      }
      catch (err) {
        // Expected when the stall watch already tore the element down for the blob handover.
        if (!yieldedToFallback)
          console.warn(`[tts] stream <audio src> failed to start (${err instanceof Error ? err.message : String(err)})`)
      }
      finally {
        clearInterval(stallWatch)
      }
    }
    // Fallback (also the `?legacyTts=1` path): wait for the whole wave, then play a blob.
    await playBlobFallback(useLegacyTts() ? 'legacyTts=1' : 'stream unavailable')
  }
  catch {
    if (blobUrl)
      URL.revokeObjectURL(blobUrl)
    stopSpeech()
  }
}

function adoptTrailingAssistantEntry() {
  const last = entries.value[entries.value.length - 1]
  if (last && last.role === 'assistant' && !last.text)
    assistantEntry = last
}

function upsertConductorWorker(next: ConductorWorkerSnapshot) {
  const idx = conductorWorkers.value.findIndex(w => w.id === next.id)
  if (idx >= 0) {
    conductorWorkers.value = [
      ...conductorWorkers.value.slice(0, idx),
      next,
      ...conductorWorkers.value.slice(idx + 1),
    ]
  }
  else {
    conductorWorkers.value = [next, ...conductorWorkers.value].slice(0, 40)
  }
}

function scheduleConductorAnnounceFlush(delayMs = 450) {
  if (conductorAnnounceTimer || pendingConductorAnnouncements.length === 0)
    return
  conductorAnnounceTimer = setTimeout(() => {
    conductorAnnounceTimer = undefined
    flushConductorAnnouncements()
  }, delayMs)
}

function enqueueConductorAnnouncement(worker: ConductorWorkerSnapshot) {
  if ((worker.status !== 'completed' && worker.status !== 'failed') || announcedConductorIds.has(worker.id))
    return
  announcedConductorIds.add(worker.id)
  if (announcedConductorIds.size > 100) {
    const first = announcedConductorIds.values().next().value
    if (first)
      announcedConductorIds.delete(first)
  }
  pendingConductorAnnouncements.push(worker)
  scheduleConductorAnnounceFlush(200)
}

function flushConductorAnnouncements() {
  if (pendingConductorAnnouncements.length === 0)
    return
  const safe = isSafeToAnnounceConductor({
    busy: busy.value,
    speaking: speaking.value,
    recording: recording.value,
    voiceStatus: voiceCall.status.value,
  })
  if (!safe) {
    scheduleConductorAnnounceFlush(450)
    return
  }
  const worker = pendingConductorAnnouncements.shift()
  if (!worker)
    return
  const announcement = buildConductorAnnouncement(worker)
  if (!announcement) {
    scheduleConductorAnnounceFlush(100)
    return
  }
  const sender = activeCard.value?.name || '大肥鱼小姐'
  entries.value.push({
    id: `cond-${worker.id}-${Date.now()}`,
    role: 'assistant',
    sender,
    text: announcement.chatText,
  })
  channelBuckets[activeChatChannel].entries = [...entries.value]
  pushDanmaku('后台助手', announcement.danmakuText, worker.status === 'failed' ? 'alert' : 'gift')
  showHeadBubble(sender, announcement.spokenText)
  if (autoSpeak.value)
    void speakText(announcement.spokenText)
  if (pendingConductorAnnouncements.length > 0)
    scheduleConductorAnnounceFlush(800)
}

function applySessionRotation(nextId: string, prevId?: string, message?: string, evtChannel?: 'studio' | 'workspace') {
  const ch: ChatChannel = evtChannel === 'workspace' ? 'workspace' : activeChatChannel
  const key = `${prevId || ''}->${nextId}`
  if (!nextId || seenRotationKeys.has(key))
    return
  seenRotationKeys.add(key)
  if (seenRotationKeys.size > 40)
    seenRotationKeys.clear()
  channelBuckets[ch].sessionID = nextId
  if (ch === activeChatChannel) {
    sessionID.value = nextId
    connectSse(nextId)
    const hint = message || '已自动切分新会话并保留衔接要点'
    pushDanmaku('会话管理', `🔄 ${hint}`, 'alert')
    if (entries.value.length > 0) {
      const insertAt = Math.max(0, entries.value.length - (assistantEntry ? 2 : 0))
      entries.value.splice(insertAt, 0, {
        id: `rot-${Date.now()}`,
        role: 'assistant',
        sender: '会话自动切分',
        text: `🔄 ${hint}（旧对话已归档在历史记录）`,
      })
    }
  }
  void refreshSessions()
}

async function switchMainView(next: MainView) {
  const nextChannel: ChatChannel = next === 'workspace' ? 'workspace' : 'studio'
  if (nextChannel === activeChatChannel) {
    activeView.value = next
    return
  }
  // Keep each channel's live conversation state isolated so 90k chat filler never bleeds into workspace.
  channelBuckets[activeChatChannel] = {
    sessionID: sessionID.value,
    entries: [...entries.value],
    tokenStats: { ...tokenStats.value },
    model: selectedModel.value,
  }
  activeView.value = next
  activeChatChannel = nextChannel
  const targetBucket = channelBuckets[nextChannel]
  sessionID.value = targetBucket.sessionID
  entries.value = [...targetBucket.entries]
  tokenStats.value = { ...targetBucket.tokenStats }
  selectedModel.value = targetBucket.model

  if (!targetBucket.sessionID) {
    try {
      const s = await brainApi.ensureSession(false, nextChannel, nextChannel === 'workspace' ? '大肥鱼工作舱' : '大肥鱼 OpenCode')
      targetBucket.sessionID = s.sessionID
      sessionID.value = s.sessionID
      if (s.model) {
        selectedModel.value = s.model
        targetBucket.model = s.model
      }
      connectSse(s.sessionID)
      const st = await brainApi.state(s.sessionID, nextChannel)
      entries.value = mapBrainMessagesToEntries(st.messages || [], activeCard.value?.name || '大肥鱼小姐')
      targetBucket.entries = [...entries.value]
      void refreshSessions()
    }
    catch {}
  }
  else {
    connectSse(targetBucket.sessionID)
  }
}

function handleBrainEvent(evt: BrainStreamEvent) {
  if (evt.type === 'live2d.perform') {
    manualLive2dHoldUntil = Date.now() + estimateCommandHoldMs(evt)
    void live2dCommandRunner.execute(evt)
    live2dBridge?.postMessage({ type: 'perform', command: evt })
    return
  }
  if (evt.type === 'session') {
    applySessionRotation(evt.sessionID, evt.previousSessionID, evt.message, evt.channel)
    return
  }
  if (evt.type === 'conductor.worker.update') {
    upsertConductorWorker(evt.worker)
    return
  }
  if (evt.type === 'conductor.worker.done') {
    upsertConductorWorker(evt.worker)
    enqueueConductorAnnouncement(evt.worker)
    void refreshOps()
    return
  }
  if (evt.type === 'conductor.worker.text') {
    const target = conductorWorkers.value.find(w => w.id === evt.workerId)
    if (target) {
      target.outputText = `${target.outputText || ''}${evt.delta || ''}`.slice(-60_000)
      if (evt.summary)
        target.summary = evt.summary
    }
    return
  }
  if (evt.type === 'conductor.worker.tool') {
    const target = conductorWorkers.value.find(w => w.id === evt.workerId)
    if (target) {
      const list = target.tools || (target.tools = [])
      const idx = list.findIndex(t => (evt.tool.id && t.id === evt.tool.id) || (t.name === evt.tool.name && t.status === 'running'))
      if (idx >= 0)
        list[idx] = { ...list[idx], ...evt.tool }
      else
        list.push(evt.tool)
    }
    return
  }
  if (evt.type === 'text') {
    if (turnDone) {
      // Late trailing deltas (if any arrive right after early done): append to current assistant bubble cleanly instead of discarding.
      const last = entries.value[entries.value.length - 1]
      if (last && last.role === 'assistant') {
        assistantEntry = last
        turnDone = false
      }
      else {
        return
      }
    }
    if (!assistantEntry)
      adoptTrailingAssistantEntry()
    if (!assistantEntry) {
      assistantEntry = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        sender: activeCard.value?.name || '大肥鱼小姐',
        text: '',
        tools: [],
      }
      entries.value.push(assistantEntry)
    }
    assistantEntry.text += evt.text
    if (assistantEntry.text.length > MAX_ASSISTANT_TEXT)
      assistantEntry.text = `…（已截断）${assistantEntry.text.slice(-MAX_ASSISTANT_TEXT)}`
    phaseLabel.value = '正在回答…'
    if (autoSpeak.value && !useLegacyTts()) {
      const readyClauses = clauseStream.pushText(assistantEntry.text, false)
      if (readyClauses.length > 0) {
        if (!turnStreamSpoken) {
          turnStreamSpoken = true
          speechQueue.startTurn()
        }
        if (!turnLive2dPerformed && Date.now() >= manualLive2dHoldUntil) {
          turnLive2dPerformed = true
          void live2dPerformer.performReply(assistantEntry.text, true)
          live2dBridge?.postMessage({ type: 'cue', text: assistantEntry.text, speaking: true })
        }
        speechQueue.enqueue(readyClauses)
      }
    }
  }
  else if (evt.type === 'reasoning' && assistantEntry) {
    assistantEntry.reasoning = `${assistantEntry.reasoning ?? ''}${evt.text}`
    phaseLabel.value = 'OpenCode 思考中…'
  }
  else if (evt.type === 'status') {
    phaseLabel.value = evt.text
    if (evt.model)
      selectedModel.value = evt.model
  }
  else if (evt.type === 'tool.start') {
    if (!assistantEntry)
      adoptTrailingAssistantEntry()
    if (!assistantEntry) {
      assistantEntry = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        sender: activeCard.value?.name || '大肥鱼小姐',
        text: '',
        tools: [],
      }
      entries.value.push(assistantEntry)
    }
    const list = assistantEntry.tools ?? (assistantEntry.tools = [])
    list.push({
      id: evt.id,
      name: evt.name,
      displayName: evt.displayName,
      source: evt.source,
      status: 'running',
      args: evt.input !== undefined ? JSON.stringify(evt.input, null, 2).slice(0, 600) : undefined,
      expanded: false,
    })
    phaseLabel.value = `执行工具: ${evt.displayName || evt.name}`
  }
  else if (evt.type === 'tool.end' && assistantEntry) {
    const list = assistantEntry.tools ?? (assistantEntry.tools = [])
    const target = (evt.id && list.find(t => t.id === evt.id))
      || list.find(t => t.name === evt.name && t.status === 'running')
    if (target) {
      target.status = evt.ok ? 'done' : 'error'
      target.output = (evt.text || '').slice(0, 900)
      if (evt.displayName)
        target.displayName = evt.displayName
    }
    else {
      list.push({
        id: evt.id,
        name: evt.name,
        displayName: evt.displayName,
        source: evt.source,
        status: evt.ok ? 'done' : 'error',
        output: (evt.text || '').slice(0, 900),
      })
    }
  }
  else if (evt.type === 'usage') {
    tokenStats.value = {
      input: evt.input || 0,
      output: evt.output || 0,
      cacheRead: evt.cacheRead || 0,
    }
  }
  else if (evt.type === 'error') {
    error.value = evt.message || 'OpenCode 报错'
    busy.value = false
    phaseLabel.value = ''
    turnDone = true
    assistantEntry = undefined
  }
  else if (evt.type === 'done') {
    turnDone = true
    if (evt.model)
      selectedModel.value = evt.model
    const settledEntry = assistantEntry
    const streamedRawText = settledEntry?.text || ''
    const serverCleaned = typeof evt.text === 'string' && evt.text.trim() ? evt.text : ''
    let spokenTarget = serverCleaned || settledEntry?.text
    if (settledEntry && serverCleaned)
      settledEntry.text = serverCleaned
    if (settledEntry && !settledEntry.text && !(settledEntry.tools?.length))
      settledEntry.text = '（这一轮没有返回内容，可以再叫我一次）'
    busy.value = false
    phaseLabel.value = ''
    assistantEntry = undefined
    void refreshSessions()
    if (spokenTarget) {
      const channel = (evt.channel === 'workspace' || activeView.value === 'workspace') ? 'workspace' : 'studio'
      const finishPresentation = (cleanText: string) => {
        if (settledEntry && cleanText)
          settledEntry.text = cleanText
        const display = cleanText || spokenTarget!
        if (!autoSpeak.value || useLegacyTts())
          showHeadBubble(activeCard.value?.name || '大肥鱼小姐', display)
        if (!turnLive2dPerformed && Date.now() >= manualLive2dHoldUntil) {
          turnLive2dPerformed = true
          void live2dPerformer.performReply(display, autoSpeak.value)
          live2dBridge?.postMessage({ type: 'cue', text: display, speaking: autoSpeak.value })
        }
        if (autoSpeak.value) {
          if (turnStreamSpoken) {
            const tailClauses = clauseStream.pushText(streamedRawText || display, true)
            if (tailClauses.length > 0)
              speechQueue.enqueue(tailClauses)
          }
          else {
            void speakText(display)
          }
        }
      }
      if (serverCleaned) {
        finishPresentation(serverCleaned)
      }
      else {
        void brainApi.transformOutput(spokenTarget, 'output', channel)
          .then(res => finishPresentation(res?.text?.trim() || spokenTarget!))
          .catch(() => finishPresentation(spokenTarget!))
      }
    }
  }
}

function connectSse(sid: string | null) {
  stopSse?.()
  stopSse = brainApi.subscribeEvents(sid, handleBrainEvent, (open) => {
    sseConnected.value = open
    // The brain clears its Live2D catalog on restart. Send it again when the event stream opens.
    if (open)
      pushLive2dCatalogToBrain()
  })
}

async function refreshSessions() {
  try {
    const res = await brainApi.sessions()
    sessions.value = [...res.sessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }
  catch {}
}

async function syncFromBrain() {
  try {
    const h = await brainApi.health()
    brainHealth.value = h
    if (h.model)
      selectedModel.value = h.model
    if (h.sessionID)
      sessionID.value = h.sessionID
    connectSse(sessionID.value)

    const st = await brainApi.state(sessionID.value ?? undefined, activeView.value === 'workspace' ? 'workspace' : 'studio')
    if (st.sessionID && st.sessionID !== sessionID.value) {
      sessionID.value = st.sessionID
      connectSse(sessionID.value)
    }
    if (st.messages?.length && entries.value.length === 0) {
      entries.value = mapBrainMessagesToEntries(
        st.messages,
        activeCard.value?.name || '大肥鱼小姐',
      )
    }
    channelBuckets[activeChatChannel] = {
      sessionID: sessionID.value,
      entries: [...entries.value],
      tokenStats: { ...tokenStats.value },
      model: selectedModel.value,
    }
    await refreshSessions()
    // 首次进入且还没有选中会话时才落到最近一次对话（列表已按 updatedAt 倒序）；
    // 已经选中会话就不再自动改投，否则别的请求新建的会话会把主人正在看的会话顶掉。
    const newest = sessions.value[0]
    if (!sessionID.value && newest)
      await switchSession(newest.id)
  }
  catch (caught) {
    error.value = `OpenCode 大脑(:${brainPortLabel})未连接: ${errorMessageFrom(caught) ?? '请稍候重试'}`
  }
}

async function refreshOps() {
  try {
    ops.value = await brainApi.fleetStatus()
  }
  catch {}
}

async function refreshWindows() {
  loadingWindows.value = true
  try {
    windows.value = await invokeListWindows()
  }
  catch {
    windows.value = []
  }
  finally {
    loadingWindows.value = false
  }
}

function removeCapturedGame(windowId: string) {
  const existing = capturedGames.value.find(g => g.id === windowId)
  existing?.stream.getTracks().forEach(t => t.stop())
  capturedGames.value = capturedGames.value.filter(g => g.id !== windowId)
}

async function toggleCaptureWindow(win: AgentOpenCodeWindowSource) {
  if (capturedGames.value.some(g => g.id === win.id)) {
    removeCapturedGame(win.id)
    return
  }
  try {
    const videoConstraints: MediaTrackConstraints & {
      mandatory: {
        chromeMediaSource: string
        chromeMediaSourceId: string
        maxWidth: number
        maxHeight: number
        maxFrameRate: number
      }
    } = {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: win.id,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFrameRate: 30,
      },
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints,
    })
    capturedGames.value.push({
      id: win.id,
      name: win.name,
      gameHint: win.gameHint,
      stream,
    })
    pushDanmaku('直播间', `📺 已将《${win.name}》接入主屏分屏`, 'alert')
  }
  catch (err) {
    fleetNotice.value = `投屏窗口失败: ${errorMessageFrom(err) ?? '无法捕获窗口'}`
  }
}

async function sendText(customText?: string, opts?: { silentEcho?: boolean, screenshotDataUrl?: string, screenTitle?: string, promptText?: string }) {
  const text = (customText ?? draft.value).trim()
  if (!text || busy.value)
    return
  error.value = undefined
  turnDone = false
  turnStreamSpoken = false
  turnLive2dPerformed = false
  clauseStream.reset()
  if (!opts?.promptText)
    pendingInterruptSnapshot = null
  stopSpeech()
  if (!customText)
    draft.value = ''
  if (!opts?.silentEcho) {
    pushDanmaku('主人', text, 'chat')
    entries.value.push({ id: `u-${Date.now()}`, role: 'user', sender: '主人', text })
  }
  assistantEntry = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    sender: activeCard.value?.name || '大肥鱼小姐',
    text: '',
    tools: [],
  }
  entries.value.push(assistantEntry)
  busy.value = true
  phaseLabel.value = 'OpenCode 本体推理中…'
  try {
    const res = await brainApi.chat(opts?.promptText || text, sessionID.value ?? undefined, {
      screenshotDataUrl: opts?.screenshotDataUrl,
      screenTitle: opts?.screenTitle,
      channel: activeView.value === 'workspace' ? 'workspace' : 'studio',
    })
    if (res.rotatedFrom && res.sessionID) {
      applySessionRotation(res.sessionID, res.rotatedFrom, res.rotateMessage, activeView.value === 'workspace' ? 'workspace' : 'studio')
    }
    else if (res.sessionID && res.sessionID !== sessionID.value) {
      sessionID.value = res.sessionID
      channelBuckets[activeChatChannel].sessionID = res.sessionID
      connectSse(sessionID.value)
    }
    if (res.model) {
      selectedModel.value = res.model
      channelBuckets[activeChatChannel].model = res.model
    }
  }
  catch (caught) {
    const msg = errorMessageFrom(caught) ?? '发送给 OpenCode 大脑失败'
    error.value = msg
    if (assistantEntry && !assistantEntry.text && !(assistantEntry.tools?.length))
      assistantEntry.text = `（请求失败：${msg}）`
    busy.value = false
    phaseLabel.value = ''
    assistantEntry = undefined
  }
}

async function captureAndAskScreenLook() {
  if (busy.value)
    return
  phaseLabel.value = '正在截取桌面画面…'
  try {
    const cap = await invokeCaptureScreen(undefined)
    if (!cap.ok || !cap.dataUrl) {
      phaseLabel.value = ''
      error.value = '未能截取桌面画面，请检查录屏权限'
      return
    }
    pushDanmaku('主人', '📸 给大肥鱼看一眼我现在的屏幕', 'chat')
    entries.value.push({ id: `s-${Date.now()}`, role: 'user', sender: '主人', text: '📸 给大肥鱼看一眼我现在的屏幕画面' })
    await sendText('看看我现在的屏幕截图（latest-screen.png），结合你眼里看到的内容和我聊两句～', {
      silentEcho: true,
      screenshotDataUrl: cap.dataUrl,
      screenTitle: cap.activeTitle,
    })
  }
  catch (caught) {
    phaseLabel.value = ''
    error.value = `屏幕截取失败: ${errorMessageFrom(caught) ?? '未知错误'}`
  }
}

function sendGift(gift: GiftDefinition, meta?: { count?: number, isRain?: boolean, displayGift?: GiftDefinition }) {
  giftCombos.pushGift(meta?.displayGift ?? gift, {
    sender: '主人',
    increment: meta?.count ?? 1,
    isRain: meta?.isRain,
  })
  const cueText = `喜欢！谢谢主人的${gift.name} 💕`
  void live2dPerformer.performReply(cueText, speaking.value)
  live2dBridge?.postMessage({ type: 'cue', text: cueText, speaking: speaking.value })
}

async function applyAudioOutputSinkToElement(el: HTMLAudioElement | undefined) {
  const deviceId = voiceCall.selectedSpeakerId.value
  const sinkId = !deviceId || deviceId === 'default' ? '' : deviceId
  const sinkEl = el as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | undefined
  if (sinkEl && typeof sinkEl.setSinkId === 'function')
    await sinkEl.setSinkId(sinkId).catch(() => {})
}

async function applyAudioOutputSink(deviceId: string) {
  const sinkId = !deviceId || deviceId === 'default' ? '' : deviceId
  const ctx = audioContextStore.audioContext as AudioContext & { setSinkId?: (id: string) => Promise<void> }
  if (typeof ctx?.setSinkId === 'function')
    await ctx.setSinkId(sinkId).catch(() => {})
  const el = currentAudio as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | undefined
  if (el && typeof el.setSinkId === 'function')
    await el.setSinkId(sinkId).catch(() => {})
}

const voiceCall = useContinuousVoiceCall({
  isAssistantSpeaking: () => speaking.value,
  isAssistantBusy: () => busy.value,
  getAssistantOutputLevel: () => speakingStore.mouthOpenSize,
  streamingUrl: 'ws://127.0.0.1:8932/v1/audio/stream',
  vadOptions: {
    silenceEndMs: 900,
    streamingSilenceEndMs: 720,
    minSpeechThreshold: 0.018,
    minBargeInThreshold: 0.052,
    bargeInHoldMs: 160,
    speakerBoost: 0.12,
  },
  postTtsCooldownMs: 850,
  maxDuckHoldMs: 1100,
  transcribeWav: blob => brainApi.sttDetailed(blob, 'vad.wav'),
  shouldIgnoreTranscript: recognized => isLikelySelfEcho(recognized, speechQueue.getRecentSpoken()),
  onSelfEchoDetected: (wavBlob) => {
    void enrollSelfVoiceprint('self_room', wavBlob)
  },
  onDuckChange: (ducked) => {
    speechQueue.setVolume(ducked ? 0.2 : 1.0)
  },
  onRecognized: async (recognized) => {
    if (isLikelySelfEcho(recognized, speechQueue.getRecentSpoken())) {
      pendingInterruptSnapshot = null
      phaseLabel.value = '🔇 已过滤大肥鱼自身回声，继续听你说…'
      return
    }
    if (pendingBargeStop) {
      await pendingBargeStop.catch(() => {})
      pendingBargeStop = null
    }
    if (busy.value)
      await stop()
    draft.value = recognized
    const snap = pendingInterruptSnapshot
    pendingInterruptSnapshot = null
    const promptText = buildInterruptionPromptContext(recognized, snap)
    await sendText(recognized, { promptText })
  },
  onBargeIn: () => {
    const snap = speechQueue.interruptAndSnapshot()
    if (snap)
      pendingInterruptSnapshot = snap
    pendingBargeStop = stop()
  },
  onApplyOutputDevice: applyAudioOutputSink,
  onError: (msg) => {
    error.value = msg
  },
  onStatusHint: (hint) => {
    if (!busy.value)
      phaseLabel.value = hint
  },
})

async function handleToggleVoiceCall() {
  if (!voiceCall.active.value) {
    void refreshSpeakerVoiceprintStatus()
    if (recording.value)
      await toggleRecording()
    if (!autoSpeak.value)
      autoSpeak.value = true
  }
  await voiceCall.toggle()
}

async function toggleRecording() {
  if (voiceCall.active.value)
    voiceCall.stop()
  if (recording.value) {
    recording.value = false
    try {
      speechRec?.stop?.()
    }
    catch {}
    speechRec = null
    if (mediaRecorder && mediaRecorder.state !== 'inactive')
      mediaRecorder.stop()
    return
  }

  error.value = undefined
  recording.value = true
  phaseLabel.value = '正在录音… 再点「停止」开始识别'

  // Prefer local Whisper STT (:8932 via integrated/oc brain)
  try {
    const preferredMicId = localStorage.getItem('settings/audio/input')?.trim()
    let micStream: MediaStream
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: preferredMicId && preferredMicId !== 'default'
          ? { deviceId: { exact: preferredMicId } }
          : true,
      })
    }
    catch {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true })
    }
    const micLabel = micStream.getAudioTracks()[0]?.label || '默认麦克风'
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      .find(t => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)) || ''
    recChunks = []
    const mr = mimeType ? new MediaRecorder(micStream, { mimeType }) : new MediaRecorder(micStream)
    mediaRecorder = mr
    mr.ondataavailable = (e) => {
      if (e.data.size > 0)
        recChunks.push(e.data)
    }
    mr.onstop = async () => {
      micStream.getTracks().forEach(t => t.stop())
      const effectiveMime = mr.mimeType || mimeType || 'audio/webm'
      const blob = new Blob(recChunks, { type: effectiveMime })
      if (blob.size < 400) {
        phaseLabel.value = ''
        error.value = '录音时间太短，请说一句完整的话后再点停止～'
        return
      }
      phaseLabel.value = '语音识别中…'
      try {
        const res = await brainApi.sttDetailed(blob, effectiveMime.includes('mp4') ? 'mic.mp4' : 'mic.webm')
        const recognized = res.text.trim()
        if (recognized) {
          draft.value = recognized
          await sendText(recognized)
        }
        else {
          phaseLabel.value = ''
          error.value = res.level && (res.level.peak ?? 0) < 20
            ? `当前麦克风「${micLabel}」未采集到声音，请检查是否静音或在「百宝箱」切换真实麦克风。`
            : '未识别到清晰语音，请靠近麦克风再试一次～'
        }
      }
      catch (err) {
        phaseLabel.value = ''
        error.value = `语音识别失败: ${errorMessageFrom(err) ?? '请确认语音识别服务(:8932)已启动'}`
      }
    }
    mr.start()
  }
  catch (err) {
    recording.value = false
    phaseLabel.value = ''
    error.value = `麦克风不可用: ${errorMessageFrom(err) ?? '请检查麦克风权限'}`
  }
}

async function stop() {
  stopSpeech()
  try {
    await brainApi.abort(sessionID.value ?? undefined)
  }
  catch {}
  finally {
    busy.value = false
    phaseLabel.value = ''
    turnDone = true
    assistantEntry = undefined
  }
}

async function resetSession() {
  await stop()
  clearHeadBubble()
  turnDone = false
  const s = await brainApi.ensureSession(true, activeChatChannel, activeChatChannel === 'workspace' ? '大肥鱼工作舱' : '大肥鱼 OpenCode')
  sessionID.value = s.sessionID
  channelBuckets[activeChatChannel].sessionID = s.sessionID
  selectedModel.value = s.model
  channelBuckets[activeChatChannel].model = s.model
  entries.value = []
  channelBuckets[activeChatChannel].entries = []
  tokenStats.value = { input: 0, output: 0, cacheRead: 0 }
  channelBuckets[activeChatChannel].tokenStats = { input: 0, output: 0, cacheRead: 0 }
  error.value = undefined
  connectSse(sessionID.value)
  await refreshSessions()
}

async function switchSession(id: string) {
  await stop()
  clearHeadBubble()
  turnDone = false
  const s = await brainApi.switchSession(id)
  sessionID.value = s.sessionID
  channelBuckets[activeChatChannel].sessionID = s.sessionID
  selectedModel.value = s.model
  channelBuckets[activeChatChannel].model = s.model
  connectSse(sessionID.value)
  const st = await brainApi.state(s.sessionID, activeView.value === 'workspace' ? 'workspace' : 'studio')
  if (st.sessionID && st.sessionID !== sessionID.value) {
    sessionID.value = st.sessionID
    channelBuckets[activeChatChannel].sessionID = st.sessionID
    connectSse(sessionID.value)
    void refreshSessions()
  }
  entries.value = mapBrainMessagesToEntries(
    st.messages || [],
    activeCard.value?.name || '大肥鱼小姐',
  )
  channelBuckets[activeChatChannel].entries = [...entries.value]
}

async function onModelChange() {
  try {
    const r = await brainApi.switchModel(selectedModel.value)
    selectedModel.value = r.model
  }
  catch (caught) {
    error.value = errorMessageFrom(caught) ?? '切换模型失败'
  }
}

async function toggleExecutor(gameId: BrainGameStatus['id'], action: 'start' | 'stop' | 'restart') {
  fleetNotice.value = undefined
  try {
    const res = await brainApi.fleetControl(gameId, action)
    fleetNotice.value = res.message
    await refreshOps()
  }
  catch (caught) {
    fleetNotice.value = errorMessageFrom(caught) ?? '操作执行器失败'
  }
}

async function launchGameClient(gameId: BrainGameStatus['id']) {
  fleetNotice.value = undefined
  try {
    const res = await invokeLaunchGame({ gameId })
    fleetNotice.value = res.message
    setTimeout(() => {
      void refreshWindows()
      void refreshOps()
    }, 2200)
  }
  catch (caught) {
    fleetNotice.value = errorMessageFrom(caught) ?? '启动游戏失败'
  }
}

async function triggerWatchdog(payload: { enabled?: boolean, runNow?: boolean }) {
  try {
    ops.value.watchdog = await brainApi.watchdog(payload)
    if (payload.runNow)
      await refreshOps()
  }
  catch {}
}

async function dispatchTeamMessage() {
  const msg = teamDraft.value.trim()
  if (!msg)
    return
  teamFeedback.value = undefined
  try {
    const res = await brainApi.teamSend(teamTarget.value, msg)
    if (res.ok) {
      teamDraft.value = ''
      teamFeedback.value = `已派发到团队总线 (#${res.busId}) -> ${teamTarget.value}`
      await refreshOps()
    }
  }
  catch (caught) {
    teamFeedback.value = errorMessageFrom(caught) ?? '派发失败'
  }
}

async function refreshConductorWorkers() {
  try {
    const res = await brainApi.conductorWorkers()
    if (Array.isArray(res?.workers))
      conductorWorkers.value = res.workers
  }
  catch {}
}

async function dispatchConductorTask(payload: {
  role?: 'architect' | 'implementer' | 'reviewer' | 'qa' | 'custom'
  title: string
  goal: string
  editableScope?: string
  forbiddenScope?: string
  acceptanceCmd?: string
  track?: 'auto' | 'opencode' | 'lite' | 'dsh-bus'
  target?: string
}) {
  conductorError.value = undefined
  conductorDispatching.value = true
  try {
    const res = await brainApi.conductorDispatch(payload)
    if (res?.worker)
      upsertConductorWorker(res.worker)
  }
  catch (caught) {
    conductorError.value = errorMessageFrom(caught) ?? '派发子窗口失败'
  }
  finally {
    conductorDispatching.value = false
  }
}

async function sendConductorFollowup(workerId: string, message: string) {
  conductorError.value = undefined
  try {
    const res = await brainApi.conductorSend(workerId, message)
    if (res?.worker)
      upsertConductorWorker(res.worker)
  }
  catch (caught) {
    conductorError.value = errorMessageFrom(caught) ?? '追加指令失败'
  }
}

async function abortConductorTask(workerId: string) {
  conductorError.value = undefined
  try {
    const res = await brainApi.conductorAbort(workerId)
    if (res?.worker)
      upsertConductorWorker(res.worker)
  }
  catch (caught) {
    conductorError.value = errorMessageFrom(caught) ?? '中止子窗口失败'
  }
}

function quickMissionFromArcade(mission: string) {
  activeView.value = 'studio'
  void sendText(mission)
}

function openGamePicker() {
  activeView.value = 'arcade'
  void refreshWindows()
}

let opsTimer: ReturnType<typeof setInterval> | undefined
const isDocumentHidden = ref(typeof document !== 'undefined' ? document.hidden : false)

const invokeGetProviders = useElectronEventaInvoke(electronSettingsGetProviders)

onMounted(async () => {
  const syncVisibility = () => {
    isDocumentHidden.value = typeof document !== 'undefined' ? document.hidden : false
  }
  syncVisibility()
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', syncVisibility)

  void invokeGetProviders().then(snap => handleProvidersUpdated(snap, false)).catch(() => {})
  void voiceCall.refreshDevices()
  void applyAudioOutputSink(voiceCall.selectedSpeakerId.value)
  await Promise.all([syncFromBrain(), refreshOps(), refreshWindows(), refreshConductorWorkers()])
  opsTimer = setInterval(() => {
    if (isDocumentHidden.value)
      return
    void refreshOps()
    void refreshConductorWorkers()
  }, 10_000)

  const liveStateBridge = {
    version: '1.0.0',
    getSnapshot: () => ({
      activeView: activeView.value,
      speaking: speaking.value,
      busy: busy.value,
      recording: recording.value,
      voiceCallActive: voiceCall.active.value,
      autoSpeak: autoSpeak.value,
      phaseLabel: phaseLabel.value,
      error: error.value || '',
    }),
    stopSpeech: () => stopSpeech(),
  }
  if (typeof window !== 'undefined')
    (window as unknown as { __airiLiveState?: typeof liveStateBridge }).__airiLiveState = liveStateBridge

  onScopeDispose(() => {
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', syncVisibility)
    if (typeof window !== 'undefined' && (window as unknown as { __airiLiveState?: typeof liveStateBridge }).__airiLiveState === liveStateBridge)
      delete (window as unknown as { __airiLiveState?: typeof liveStateBridge }).__airiLiveState
  })
})

onScopeDispose(() => {
  if (conductorAnnounceTimer) {
    clearTimeout(conductorAnnounceTimer)
    conductorAnnounceTimer = undefined
  }
  voiceCall.dispose()
  stopSse?.()
  stopSpeech()
  capturedGames.value.forEach(g => g.stream.getTracks().forEach(t => t.stop()))
  if (opsTimer)
    clearInterval(opsTimer)
})
</script>

<template>
  <ChatPageShell force-light-surface>
    <WindowTitleBar
      :title="APP_WINDOW_TITLE"
      :class="[hasNativeControls ? 'pl-20!' : '', 'border-b border-[#e1e9f4] bg-white/95! text-[#122645]! backdrop-blur-xl']"
      :icon-src="appLogoPng"
    >
      <template #actions>
        <div class="flex items-center gap-0.5 rounded-[10px] bg-[#edf2f9] p-[3px] text-[12px]">
          <button
            type="button"
            class="h-8 flex items-center rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'studio' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('studio')"
          >
            直播间
          </button>
          <button
            type="button"
            class="h-8 flex items-center gap-1 rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'arcade' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('arcade'); void openGamePicker()"
          >
            <span>游戏库</span>
            <span v-if="capturedGames.length" class="rounded-full bg-white/25 px-1.5 text-[10px]">{{ capturedGames.length }}</span>
          </button>
          <button
            type="button"
            class="h-8 flex items-center rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'qq' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('qq')"
          >
            QQ栏
          </button>
          <button
            type="button"
            class="h-8 flex items-center gap-1 rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'workspace' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('workspace')"
          >
            <span>工作舱</span>
            <span v-if="runningConductorCount > 0" class="rounded-full bg-[#14b886] px-1.5 text-[10px] text-white">{{ runningConductorCount }}</span>
          </button>
          <button
            type="button"
            class="h-8 flex items-center rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'toolbox' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('toolbox')"
          >
            百宝箱
          </button>
          <button
            type="button"
            class="h-8 flex items-center rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'vrc' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('vrc')"
          >
            VRC素材库
          </button>
          <button
            type="button"
            data-testid="nav-settings-btn"
            class="h-8 flex items-center rounded-[7px] px-3 font-medium transition"
            :class="activeView === 'settings' ? 'bg-[#1d5fb8] text-white font-semibold shadow-[0_2px_6px_rgba(29,95,184,0.25)]' : 'text-[#4f6380] hover:text-[#122645]'"
            @click="void switchMainView('settings')"
          >
            设置
          </button>
        </div>

        <button
          v-if="activeGamePill"
          type="button"
          class="hidden h-7 items-center gap-1.5 border border-[#cfe0f7] rounded-full bg-[#eef5ff] px-2.5 text-[11px] text-[#1a4f96] font-medium transition md:inline-flex hover:bg-[#e1eeff]"
          title="点击查看游戏库实况"
          @click="void switchMainView('arcade'); void openGamePicker()"
        >
          <span class="h-1.5 w-1.5 rounded-full" :class="activeGamePill.running ? 'bg-[#14b886]' : 'bg-[#64a5f5]'" />
          <span>{{ activeGamePill.text }}</span>
        </button>

        <span
          class="hidden h-7 w-7 items-center justify-center rounded-full lg:inline-flex"
          :title="sseConnected ? 'OpenCode 大脑在线' : '正在重连 OpenCode…'"
        >
          <span
            class="h-2 w-2 rounded-full"
            :class="sseConnected ? 'bg-[#14b886] shadow-[0_0_0_3px_rgba(20,184,134,0.18)]' : 'bg-amber-400 animate-pulse'"
          />
        </span>

        <button
          type="button"
          class="h-7 w-7 flex items-center justify-center border rounded-lg text-[12px] transition"
          :class="defaultToOpenCode ? 'border-[#cfe0f7] bg-[#eef5ff] text-[#1d5fb8]' : 'border-[#e4ebf5] bg-[#f8fafd] text-slate-400 hover:text-slate-600'"
          :title="defaultToOpenCode ? '已设为默认启动页（点击取消）' : '设为默认启动页'"
          @click="defaultToOpenCode = !defaultToOpenCode"
        >
          📌
        </button>
        <ChatSpeechMuteButton class="text-[#536885]!" />
      </template>
    </WindowTitleBar>

    <div class="opencode-page relative h-full min-h-0 w-full flex flex-1 flex-col overflow-hidden bg-[#f9fbfe]">
      <!--
        View 1: PrprLive Kawaii Live Studio — mounted for the whole session, hidden when another
        view is on screen. Tearing this down used to drop the Pixi/WebGL stage and every Live2D
        texture, so coming back rebuilt the model and re-uploaded ~592 MB of textures (1.7 s).
        The layer stays laid out at full size (visibility, never display:none) so the canvas keeps
        its measured size and never resizes; `paused` stops the ticker instead of burning GPU.
      -->
      <div
        class="absolute inset-0 transition-none"
        :class="activeView === 'studio' ? 'z-10 opacity-100 visible' : 'z-0 opacity-0 invisible pointer-events-none'"
        :style="activeView === 'studio' ? undefined : { visibility: 'hidden', opacity: 0, zIndex: 0 }"
        :aria-hidden="activeView !== 'studio'"
      >
        <LiveStudioView
          :paused="isDocumentHidden || activeView !== 'studio'"
          :live2d="live2d"
          :character-name="activeCard?.name || '大肥鱼小姐'"
          :backdrop="backdrop"
          :gaze-cursor-position="gazeCursorPosition"
          :tracking-enabled="trackingEnabled"
          :tracking-status="trackingStatus"
          :tracking-note="trackingNote"
          :captured-games="capturedGames"
          :danmakus="danmakus"
          :head-bubble="headBubble"
          :combo-banners="giftCombos.banners.value"
          :gift-spotlight="giftCombos.spotlightBanner.value"
          :active-worker-count="runningConductorCount"
          :entries="entries"
          :draft="draft"
          :busy="busy"
          :speaking="speaking"
          :recording="recording"
          :phase-label="phaseLabel"
          :error="error"
          :auto-speak="autoSpeak"
          :gifts="FREE_GIFTS"
          :voice-call-active="voiceCall.active.value"
          :voice-call-status="voiceCall.status.value"
          :voice-mic-level="voiceCall.micLevel.value"
          :voice-partial-transcript="voiceCall.partialTranscript.value"
          :voice-streaming-connected="voiceCall.streamingConnected.value"
          :voice-self-print-count="speakerVoiceprintStatus.selfCount + speakerVoiceprintStatus.roomCount"
          :audio-inputs="voiceCall.audioInputs.value"
          :audio-outputs="voiceCall.audioOutputs.value"
          :selected-mic-id="voiceCall.selectedMicId.value"
          :selected-speaker-id="voiceCall.selectedSpeakerId.value"
          @update:backdrop="backdrop = $event"
          @update:draft="draft = $event"
          @update:auto-speak="autoSpeak = $event; if (!$event) stopSpeech()"
          @toggle-tracking="void toggleTracking()"
          @send="void sendText()"
          @stop="void stop()"
          @toggle-recording="void toggleRecording()"
          @toggle-voice-call="void handleToggleVoiceCall()"
          @select-mic-device="void voiceCall.setMicDevice($event)"
          @select-speaker-device="void voiceCall.setSpeakerDevice($event)"
          @refresh-audio-devices="void voiceCall.refreshDevices(); void refreshSpeakerVoiceprintStatus()"
          @reset-self-voiceprint="void resetSelfVoiceprint()"
          @send-gift="sendGift"
          @open-game-picker="openGamePicker"
          @remove-captured-game="removeCapturedGame"
          @capture-screen-look="void captureAndAskScreenLook()"
          @dismiss-head-bubble="clearHeadBubble()"
          @open-workspace="void switchMainView('workspace')"
        />
      </div>

      <!-- View 2: Playable Games & Window Capture Grid -->
      <div v-if="activeView !== 'studio'" class="relative z-20 min-h-0 flex flex-1 flex-col bg-[#f4f7fc]">
      <GameArcadeView
        v-if="activeView === 'arcade'"
        :games="ops.games"
        :windows="windows"
        :loading-windows="loadingWindows"
        :captured-games="capturedGames"
        :fleet-notice="fleetNotice"
        @refresh-fleet="void refreshOps()"
        @refresh-windows="void refreshWindows()"
        @toggle-capture="void toggleCaptureWindow($event)"
        @toggle-executor="(id, action) => void toggleExecutor(id, action)"
        @launch-client="void launchGameClient($event)"
        @quick-mission="quickMissionFromArcade"
        @jump-live-studio="activeView = 'studio'"
      />

      <!-- View 3: QQ Multi-Session Messenger -->
      <QqMessengerView v-else-if="activeView === 'qq'" />

      <!-- View 4: Toolbox (Cards, Original Settings, Memories, WholeHomeWorld) -->
      <ToolboxView v-else-if="activeView === 'toolbox'" @open-settings-tab="void switchMainView('settings')" />

      <!-- View 4.5: Embedded VRC Library & AI Modding Workbench -->
      <VrcLibraryView
        v-else-if="activeView === 'vrc'"
        :live2d="live2d"
        :entries="entries"
        :draft="draft"
        :busy="busy"
        :phase-label="phaseLabel"
        :error="error || undefined"
        @update:draft="draft = $event"
        @send="void sendText($event)"
        @stop="void stop()"
      />

      <!-- View 4.8: Option 2 Unified AIRI Settings Center + QQ Bot & Provider Hub -->
      <SettingsCenterView
        v-else-if="activeView === 'settings'"
        :auto-speak="autoSpeak"
        :speech-speed="speechSpeed"
        :backdrop="backdrop"
        :default-to-open-code="defaultToOpenCode"
        :active-model="selectedModel"
        @update:auto-speak="autoSpeak = $event; if (!$event) stopSpeech()"
        @update:speech-speed="speechSpeed = $event"
        @update:backdrop="backdrop = $event"
        @update:default-to-open-code="defaultToOpenCode = $event"
        @providers-updated="handleProvidersUpdated"
        @sync-brain="void syncFromBrain()"
      />

      <!-- View 5: DSH-style OpenCode Workspace + Persisted History + Conductor Subsessions -->
      <DshWorkspaceView
        v-else-if="activeView === 'workspace'"
        :health="brainHealth"
        :sse-connected="sseConnected"
        :session-i-d="sessionID"
        :sessions="sessions"
        :entries="entries"
        :selected-model="selectedModel"
        :available-models="dynamicModels"
        :token-stats="tokenStats"
        :ops="ops"
        :draft="draft"
        :busy="busy"
        :team-target="teamTarget"
        :team-draft="teamDraft"
        :team-feedback="teamFeedback"
        :workers="conductorWorkers"
        :conductor-dispatching="conductorDispatching"
        :conductor-error="conductorError"
        @update:selected-model="selectedModel = $event"
        @update:draft="draft = $event"
        @update:team-target="teamTarget = $event"
        @update:team-draft="teamDraft = $event"
        @model-change="void onModelChange()"
        @switch-session="void switchSession($event)"
        @reset-session="void resetSession()"
        @refresh-sessions="void refreshSessions()"
        @send="void sendText()"
        @stop="void stop()"
        @trigger-watchdog="void triggerWatchdog($event)"
        @dispatch-team="void dispatchTeamMessage()"
        @dispatch-conductor="void dispatchConductorTask($event)"
        @send-conductor="void sendConductorFollowup($event.workerId, $event.message)"
        @abort-conductor="void abortConductorTask($event)"
        @refresh-conductors="void refreshConductorWorkers()"
      />
      </div>
    </div>
  </ChatPageShell>
</template>

<route lang="yaml">
meta:
  layout: stage
</route>

<style scoped>
:deep([data-testid='window-controls'] button) {
  color: #475569 !important;
}
</style>

<style>
/* 滚动条收敛成一条细线，别再在三个栏里戳出三根黑杠 */
.opencode-page::-webkit-scrollbar,
.opencode-page *::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.opencode-page::-webkit-scrollbar-track,
.opencode-page *::-webkit-scrollbar-track {
  background: transparent;
}

.opencode-page::-webkit-scrollbar-thumb,
.opencode-page *::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: rgba(100, 116, 139, 0.24);
}

.opencode-page::-webkit-scrollbar-thumb:hover,
.opencode-page *::-webkit-scrollbar-thumb:hover {
  background: rgba(51, 65, 85, 0.42);
}

.opencode-page * {
  scrollbar-width: thin;
  scrollbar-color: rgba(100, 116, 139, 0.24) transparent;
}
</style>
