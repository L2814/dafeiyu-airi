<script setup lang="ts">
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { defineInvoke } from '@moeru/eventa'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'

import { electronOpenChat, electronStartDraggingWindow, petAttention, petCursorAt, petDragHold, petInteractive, petPauseRoam, petRoamPhase, petSetRoam } from '../../../shared/eventa'
import { resolveRendererWindowContext } from '../../window-context'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { PET_IDLE_STATE, petTouchReply, selectPetChoice, setPetDragging, setPetListening, showPetQuestion, showPetSpeech, togglePetInput } from '@proj-airi/stage-ui/stores/modules/pet-interaction'
import { useEmotionContractStore } from '@proj-airi/stage-ui/stores/modules/emotion-contract'
import type { PetClip } from '@proj-airi/stage-ui/stores/modules/pet-animations'
import { IDLE_CLIPS, clipUrl, pickClickClip, pickIdleClip } from '@proj-airi/stage-ui/stores/modules/pet-animations'
import type { PetLifeConfig, PetLifeStage } from '@proj-airi/stage-ui/stores/modules/pet-life'
import { careIntervalMs, lifeStageFor, sanitizeLifeConfig, transitionClip } from '@proj-airi/stage-ui/stores/modules/pet-life'
import { PET_BUBBLE_CHANNEL, mutterLine, parsePetBubble, shouldMutter } from '@proj-airi/stage-ui/stores/modules/pet-chatter'

// The window may be opened without any query (component tests, or a plain preview): the
// component only needs to know whether the main process is walking it, so fail soft here.
const windowContext = (() => {
  try {
    return resolveRendererWindowContext(window.location.search)
  }
  catch {
    return { petRoam: false } as { petRoam?: boolean }
  }
})()
const state = ref({ ...PET_IDLE_STATE })
const touchCount = ref(0)
const draft = ref('')
const openChat = useElectronEventaInvoke(electronOpenChat)
const { context } = createContext(window.electron.ipcRenderer)
const beginWindowDrag = defineInvoke(context, electronStartDraggingWindow)
const pauseRoam = defineInvoke(context, petPauseRoam)
const reportInteractive = defineInvoke(context, petInteractive)
// Told to the main process for the length of the gesture: while a hand holds her, the click-through
// test must not be allowed to hand the button release to the desktop mid-press.
const holdDrag = defineInvoke(context, petDragHold)

// A bubble is a remark, not a panel: it shows up, it stays a few seconds, it goes away.
const BUBBLE_MS = 9_000
const bubbleVisible = ref(true)
let bubbleTimer: ReturnType<typeof setTimeout> | undefined

function keepBubble() {
  bubbleVisible.value = true
  if (bubbleTimer)
    clearTimeout(bubbleTimer)
  bubbleTimer = setTimeout(() => {
    bubbleVisible.value = false
  }, BUBBLE_MS)
}

function hideBubble() {
  bubbleVisible.value = false
  if (bubbleTimer)
    clearTimeout(bubbleTimer)
}

// Nothing but her stays on screen: the buttons live in a right-click menu.
const menuOpen = ref(false)

function openMenu() {
  menuOpen.value = true
  touchClocks()
}

function closeMenu() {
  menuOpen.value = false
}

/** Attribution is a legal obligation (CC BY-NC-SA), not decoration: it lives in the menu. */
const ATTRIBUTION = '形象：dsh-pet（PC2005-cloud）· 原型「溟月」@上善无形 · 女仆版 @ZipZipPipe · CC BY-NC-SA 4.0'

function showAttribution() {
  closeMenu()
  state.value = showPetSpeech(state.value, ATTRIBUTION)
  keepBubble()
}

// The clips are transparent VP9 webm rendered by Chromium; `./pet/` sits in the app's
// public directory, so file-URL loading works in the packaged build too.
const clip = ref<PetClip>('bow')
/** Main tells us when the window is actually moving, so she trots only while she walks. */
type RoamPhaseView = 'walking' | 'resting' | 'climbing' | 'descending' | 'watching' | 'perched'
const roamPhase = ref<RoamPhaseView>('resting')
const WALK_CLIP: PetClip = 'trot-side'
/** True while the person is working in another window: she keeps herself busy instead of idling. */
const personAway = ref(false)

/**
 * The side-view run faces left, so heading right means mirroring the frame. Doing it on the element
 * keeps one clip in the bundle instead of shipping the same walk twice.
 */
const facing = ref<1 | -1>(-1)
/** Whether the walk plan is running: the menu switch flips this at runtime. */
const roaming = ref(Boolean(windowContext.petRoam))
const setRoam = defineInvoke(context, petSetRoam)

async function toggleRoam() {
  const next = !roaming.value
  try {
    await setRoam({ on: next })
    roaming.value = next
    showPetSpeech(state.value, next ? '那我就在这附近走走。' : '好，我站这儿不动。')
    keepBubble()
    if (!next)
      void playClip('idle-breath')
  }
  catch {
    showPetSpeech(state.value, '这会儿走不动呢。')
    keepBubble()
  }
}
const videoStyle = computed(() => ({
  // Centering lives in the stylesheet; keep it here so mirroring does not undo it.
  transform: `translate(-50%, -50%)${facing.value === 1 ? ' scaleX(-1)' : ''}`,
}))
const videoFailed = ref(false)
const videoEl = ref<HTMLVideoElement | undefined>()
// A clip that fails to load once used to latch the fallback for the rest of the window's life:
// one transient 404 (a rebuild replacing the bundle under a running window) and she was a drawing
// until the app restarted. Retry the same clip a couple of times before giving up, and let a later
// good frame clear the flag.
const clipFailures = ref(0)
const clipRetry = ref(0)
const CLIP_RETRIES = 3

function onClipLoaded() {
  if (clipFailures.value > 0)
    clipFailures.value = 0
}

function onClipError() {
  clipFailures.value += 1
  const code = videoEl.value?.error?.code
  console.warn(`[pet] clip failed ${clip.value} attempt=${clipFailures.value} code=${code ?? '?'}`)
  if (clipFailures.value < CLIP_RETRIES) {
    // Re-mount the element with the same source: a stalled decode is per-element, not per-file.
    clipRetry.value += 1
    return
  }
  console.error(`[pet] clip keeps failing ${clip.value}; falling back to the drawing`)
  videoFailed.value = true
}
const stage = ref<PetLifeStage>('awake')
const lifeConfig = ref<PetLifeConfig>(sanitizeLifeConfig(undefined))
let tickTimer: ReturnType<typeof setInterval> | undefined
let awayTypingTimer: ReturnType<typeof setInterval> | undefined
let lastInteractionAt = Date.now()
let lastCareAt = Date.now()
let lastMutterAt = 0
let lastMutterText = ''
let bubbleChannel: BroadcastChannel | undefined

async function playClip(next: PetClip) {
  clip.value = next
  await nextTick()
  const element = videoEl.value
  if (!element)
    return
  try {
    element.currentTime = 0
    await element.play()
  }
  catch {
    // Autoplay can be refused while the window is hidden; the poster frame is enough.
  }
}

/** One-shot clips hand control back: rare fills return to the loop, fills themselves drift on. */
function onClipEnded() {
  if (clip.value === 'sleep-start' || clip.value === 'sleep-loop') {
    void playClip('sleep-loop')
    return
  }
  if (clip.value === 'drag-hang') {
    void playClip('idle-breath')
    return
  }
  if (stage.value === 'asleep')
    return
  if (clip.value === 'idle-breath')
    return
  if (IDLE_CLIPS.includes(clip.value))
    void playClip('idle-breath')
  else
    void playClip(nextIdleClip(Date.now()))
}

/** Any contact pushes the sleep clock back and wakes her if she had dozed off. */
function touchClocks() {
  lastInteractionAt = Date.now()
  if (stage.value === 'asleep') {
    stage.value = 'awake'
    lastCareAt = Date.now()
    state.value = showPetSpeech(state.value, '唔……我没睡着，就是闭一下眼睛。')
  }
  else if (stage.value === 'drowsy') {
    stage.value = 'awake'
  }
  lastCareAt = Date.now()
}

/** The idle rotation, with one standing preference: while they work elsewhere she types. */
function nextIdleClip(seed: number): PetClip {
  if (personAway.value && stage.value !== 'asleep')
    return 'typing'
  return pickIdleClip(seed, clip.value)
}

function tickLife() {
  const now = Date.now()
  const idleMs = now - lastInteractionAt
  const next = lifeStageFor(idleMs, lifeConfig.value)
  if (next !== stage.value) {
    const bridge = transitionClip(stage.value, next)
    stage.value = next
    if (bridge === 'sleep-start') {
      state.value = { ...state.value, mood: 'idle', bubble: '（她蜷起来睡着了，点点她就醒。）' }
      void playClip('sleep-start')
      return
    }
    if (bridge === 'sleep-wake') {
      void playClip('sleep-wake')
      return
    }
  }
  if (stage.value === 'asleep')
    return
  // Musing aloud is for an empty room; while they are busy elsewhere she keeps working instead.
  const due = personAway.value ? { mutter: false } : shouldMutter({ stage: stage.value, idleMs, lastMutterAt, now })
  if (due.mutter) {
    const line = mutterLine(now, new Date().getHours(), lastMutterText)
    lastMutterAt = now
    lastMutterText = line
    state.value = { ...state.value, mood: 'idle', bubble: line, choices: [], inputOpen: false }
    keepBubble()
    void playClip(stage.value === 'drowsy' ? 'yawn' : 'look-around')
    return
  }

  // Speaking is a moment, not a state: once the bubble has had its time she goes back to idling,
  // otherwise the pet would sit frozen in "speaking" forever and never do anything on its own.
  if (state.value.mood === 'speaking' && now - lastInteractionAt > 6_000)
    state.value = { ...state.value, mood: 'idle' }

  // While she is padding along the desktop, walking is the animation: idle clips would make the
  // window slide sideways in a stretch pose.
  if (roamPhase.value === 'walking') {
    if (clip.value !== WALK_CLIP)
      void playClip(WALK_CLIP)
    return
  }

  // Standing at the pointer looking at them: that pose is the point, so idle rotation stays out.
  if (roamPhase.value === 'watching' && clip.value === 'look-around')
    return

  const interval = careIntervalMs(stage.value, idleMs)
  if (interval <= 0 || now - lastCareAt < interval)
    return
  lastCareAt = now
  const idleish = clip.value === 'idle-breath' || clip.value === 'typing'
    || (personAway.value && clip.value === 'look-around')
  if (state.value.mood === 'idle' && (idleish || stage.value === 'drowsy')) {
    // Someone working in another window gets company, not a sleeping pet: typing wins over
    // dozing unless she is actually asleep.
    const stillUp = (stage.value as string) !== 'asleep'
    if (personAway.value && stillUp)
      void playClip('typing')
    else if (stage.value === 'drowsy')
      void playClip('yawn')
    // While they work elsewhere she mostly keeps typing at her own little keyboard, with the
    // occasional stretch so it does not look like a two-frame loop.
    else if (personAway.value && Math.random() < 0.7)
      void playClip('typing')
    else
      void playClip(nextIdleClip(now))
  }
}

function touch() {
  const wasAsleep = stage.value === 'asleep'
  touchClocks()
  touchCount.value += 1
  state.value = petTouchReply(state.value, touchCount.value)
  // The emotion contract: a gentle touch is affection; rapid poking past the
  // 翻脸 threshold is teasing. Persisted, so the main stage feels it too.
  useEmotionContractStore().apply(touchCount.value >= 3 ? 'tease' : 'pet')
  keepBubble()
  void playClip(wasAsleep ? 'sleep-wake' : pickClickClip(Date.now(), touchCount.value))
}

function offerQuestion() {
  if (state.value.inputOpen)
    state.value = { ...state.value, inputOpen: false }
  state.value = showPetQuestion(state.value, '现在想做什么？', [
    { id: 'chat', label: '聊聊天' },
    { id: 'rest', label: '陪我歇会儿' },
    { id: 'listen', label: '我想说句话' },
  ])
  state.value = { ...state.value, inputOpen: false }
}

async function choose(id: string) {
  const choice = selectPetChoice(state.value, id)
  if (!choice)
    return
  if (id === 'chat') {
    state.value = { ...state.value, choices: [], inputOpen: false }
    await openChat()
    return
  }
  if (id === 'listen') {
    state.value = { ...state.value, choices: [], inputOpen: false }
    state.value = setPetListening(state.value, true)
    return
  }
  state.value = showPetSpeech({ ...state.value, choices: [], inputOpen: false }, '好呀，我们一起安静一会儿。')
  keepBubble()
}

function toggleInput() {
  const opening = !state.value.inputOpen
  state.value = { ...togglePetInput(state.value), choices: [] }
  if (opening)
    state.value = { ...state.value, bubble: '想告诉我什么？' }
}

function onOutsidePointer(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('.pet-menu'))
    return
  closeMenu()
}

function onEscape(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    closeMenu()
    if (state.value.inputOpen)
      state.value = togglePetInput(state.value)
  }
}

let stopRoamPhase: (() => void) | undefined
let stopAttention: (() => void) | undefined
let cursorTimer: ReturnType<typeof setInterval> | undefined

let lastGaze: { x: number, y: number } | null = null
let lastLookAt: { x: number, y: number } | null = null

// A tiny window-scoped probe: the pet runs in its own renderer, so the only way to see its state
// while testing on a real desktop is to ask it directly through the debugger.
;(window as any).__petDebug = () => ({
  personAway: personAway.value,
  stage: stage.value,
  clip: clip.value,
  mood: state.value.mood,
  roamPhase: roamPhase.value,
  bubble: state.value.bubble,
  gaze: lastGaze,
  lookAt: lastLookAt,
  canvasSize: live2dCanvas.value
    ? { width: live2dCanvas.value.clientWidth, height: live2dCanvas.value.clientHeight }
    : null,
})

onMounted(() => {
  scanSilhouette()
  silhouetteTimer = setInterval(scanSilhouette, SILHOUETTE_SCAN_MS)
  document.addEventListener('mousedown', onOutsidePointer)
  document.addEventListener('keydown', onEscape)
  // A roaming window should read as walking, not as a card sliding across the desktop, and it
  // should stand still when the window stops.
  const askCursor = defineInvoke(context, petCursorAt)
  cursorTimer = setInterval(() => {
    void askCursor().then((report) => {
      if (!report)
        return
      if (report.facing)
        facing.value = report.facing
      onCursorReport(report.x < 0 ? null : { x: report.x, y: report.y })
      // Her eyes follow the pointer across the whole desktop, not only while it is over her. The
      // main process keeps sampling the screen pointer, so this survives the pointer leaving the
      // window and the window turning click-through.
      if (report.gaze && live2dCanvas.value) {
        const horizon = live2dCanvas.value.getBoundingClientRect()
        lastGaze = { ...report.gaze }
        lastLookAt = { x: horizon.width * (report.gaze.x + 1) / 2, y: horizon.height * (1 - report.gaze.y) / 2 }
        avatar?.lookAt(lastLookAt)
      }
      if (typeof report.away === 'boolean')
        personAway.value = report.away
      if (report.phase)
        applyRoamPhase(report.phase as 'walking' | 'resting' | 'climbing' | 'watching')
    }).catch(() => {
      // The window may be closing; a missed report only costs one tick of hit testing.
    })
  }, 80)

  // Attention: she looks up when the person leaves for another app, greets when they come back.
  stopAttention = context.on(petAttention, ({ body }) => {
    if (!body)
      return
    personAway.value = body.kind === 'away'
    if (body.kind === 'away') {
      // Whatever she was idly doing, she stops and looks towards where the person went.
      // They are busy elsewhere: she stays put and keeps herself company instead of pacing about.
      void pauseRoam({ ms: 60_000 })
      if (state.value.mood === 'idle' && stage.value === 'awake' && clip.value !== 'look-around')
        void playClip('look-around')
      return
    }
    void pauseRoam({ ms: 5_000 })
    if (state.value.mood === 'idle' && Math.random() < 0.5) {
      state.value = { ...state.value, mood: 'happy', bubble: '回来啦。', choices: [], inputOpen: false }
      keepBubble()
      void playClip('click-wave')
    }
  })

  stopRoamPhase = context.on(petRoamPhase, ({ body }) => {
    if (!body || (body.phase !== 'walking' && body.phase !== 'resting' && body.phase !== 'climbing' && body.phase !== 'watching'))
      return
    applyRoamPhase(body.phase)
  })

  if (windowContext.petRoam)
    void playClip(WALK_CLIP)
  try {
    const stored = localStorage.getItem('settings/pet/life')
    if (stored)
      lifeConfig.value = sanitizeLifeConfig(JSON.parse(stored))
  }
  catch {
    // A broken setting must never keep her from showing up.
  }
  lastInteractionAt = Date.now()
  lastCareAt = Date.now()
  if (!windowContext.petRoam)
    void playClip('bow')
  tickTimer = setInterval(tickLife, 5_000)
  // A watchdog for the one pose that must not slip through the idle rotation: while the person
  // works in another window she keeps typing. tickLife runs on a cooldown that other interactions
  // keep resetting, so this is driven on its own short clock instead.
  awayTypingTimer = setInterval(() => {
    if (!personAway.value || stage.value === 'asleep')
      return
    if (roamPhase.value === 'walking')
      return
    if (clip.value === 'typing' || clip.value.startsWith('sleep-'))
      return
    void playClip('typing')
  }, 3_000)

  // The chat window mirrors what she actually says onto this channel, so her bubble is not
  // limited to the handful of scripted lines above.
  try {
    bubbleChannel = new BroadcastChannel(PET_BUBBLE_CHANNEL)
    bubbleChannel.onmessage = (event) => {
      const message = parsePetBubble(event.data)
      if (!message)
        return
      const wasAsleep = stage.value === 'asleep'
      state.value = { ...state.value, bubble: message.text, choices: [], inputOpen: false, mood: wasAsleep ? 'happy' : 'speaking' }
      keepBubble()
      lastInteractionAt = Date.now()
      lastCareAt = Date.now()
      stage.value = 'awake'
      void playClip(wasAsleep ? 'sleep-wake' : 'click-wave')
    }
  }
  catch {
    // No BroadcastChannel (older runtime): the scripted musings still work.
  }
})

/**
 * Walking or standing still? The main process knows (it moves the window) and reports it, so the
 * animation follows the movement instead of the other way round.
 */
function applyRoamPhase(phase: 'walking' | 'resting' | 'climbing' | 'descending' | 'watching' | 'perched') {
  // She walked over to the pointer and is standing there looking at them.
  if (phase === 'watching') {
    roamPhase.value = 'watching'
    if (clip.value !== 'look-around')
      void playClip('look-around')
    return
  }
  if (phase === 'perched') {
    // Sitting on a title bar: dozing, not standing at attention.
    roamPhase.value = 'perched'
    if (clip.value !== 'perch-rest')
      void playClip('perch-rest')
    return
  }
  if (phase === 'climbing' || phase === 'descending') {
    roamPhase.value = 'resting'
    const wanted = phase === 'climbing' ? 'leap' : 'squat'
    if (clip.value !== wanted)
      void playClip(wanted)
    return
  }
  roamPhase.value = phase
  if (phase === 'walking') {
    if (clip.value === WALK_CLIP)
      return
    // Sleeping beats walking; a bubble does not (she can talk while she pads around).
    if (clip.value.startsWith('sleep-'))
      return
    void playClip(WALK_CLIP)
    return
  }
  if (clip.value === WALK_CLIP)
    void playClip('idle-breath')
}

onUnmounted(() => {
  if (cursorTimer) clearInterval(cursorTimer)
  if (silhouetteTimer) clearInterval(silhouetteTimer)
  stopRoamPhase?.()
  stopAttention?.()
  document.removeEventListener('mousedown', onOutsidePointer)
  document.removeEventListener('keydown', onEscape)
  if (bubbleTimer)
    clearTimeout(bubbleTimer)
  if (tickTimer)
    clearInterval(tickTimer)
  if (awayTypingTimer)
    clearInterval(awayTypingTimer)
  bubbleChannel?.close()
  bubbleChannel = undefined
})

/**
 * Picking her up: anything that is not a button, input or option list drags the window.
 * `-webkit-app-region: drag` would swallow the mousedown event, and then the "held up"
 * animation could never start, so the native click-drag plugin runs from a real mousedown.
 */
let press: { x: number, y: number, dragging: boolean } | null = null

function onShellMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  // Her own body is a <button>; only the summoned UI keeps the press away from the gesture.
  const control = target?.closest('button, input, form, .choices, .pet-menu, .speech-bubble')
  if (event.button !== 0 || (control && !control.closest('.pet-stage')))
    return
  press = { x: event.screenX, y: event.screenY, dragging: false }
  console.info('[pet] down', event.button, Math.round(event.screenX), Math.round(event.screenY), (target?.className?.toString?.() ?? target?.tagName), control ? 'control' : 'body')
}

/**
 * A press that travels is a drag, a press that stays put is a pet. Starting the native drag on
 * mousedown would make every pat move the window, which is what "I cannot even drag her" felt like
 * from the other side: one gesture, two meanings, decided by distance.
 */
function onShellMouseMove(event: MouseEvent) {
  if (!press || press.dragging)
    return
  if (Math.hypot(event.screenX - press.x, event.screenY - press.y) < 4)
    return
  press.dragging = true
  console.info('[pet] drag started', Math.round(event.screenX - press.x), Math.round(event.screenY - press.y), 'from', Math.round(press.x), Math.round(press.y))
  void beginDrag()
}

function onShellMouseUp() {
  const released = press
  press = null
  console.info('[pet] up', released ? `dragging=${released.dragging}` : 'no-press')
  if (released?.dragging) {
    void holdDrag({ holding: false }).catch(() => undefined)
    return
  }
  if (released && !released.dragging)
    touch()
}

async function beginDrag() {
  touchClocks()
  // Ten seconds is longer than any drag: the plan resumes after she is let go, from the drop point.
  void pauseRoam({ ms: 10_000 }).catch(() => undefined)
  state.value = setPetDragging(state.value, true)
  void playClip('drag-hang')
  const dragStartedAt = Date.now()
  void holdDrag({ holding: true }).catch(error => console.warn('[pet] hold on failed', error))
  await beginWindowDrag()
    .then(() => console.info('[pet] drag invoke returned after', Date.now() - dragStartedAt, 'ms'))
    .catch(error => console.warn('[pet] drag invoke failed', error))
    .finally(() => void holdDrag({ holding: false }).catch(() => undefined))
  // The hand let go: she stands up again, and the walk plan picks her up from where she landed.
  state.value = setPetDragging(state.value, false)
  void playClip(roamPhase.value === 'walking' ? WALK_CLIP : 'idle-breath')
}

/**
 * Is this point hers? Her whole frame counts, not her silhouette.
 *
 * The alpha test ("is this pixel solid *in this frame*") was the reason a pet that is plainly on
 * screen could not be picked up: the answer flips with every animation frame and every clip swap,
 * and a press that lands on a transparent margin is handed to the desktop instead. The frame box is
 * 320×180 inside a 320×420 window — small enough that honouring all of it costs nothing, while the
 * empty space around it still passes clicks through.
 */
// Her silhouette, kept as a rectangle around the opaque pixels of the current frame. The window is
// one big rectangle and Windows has no idea which pixels inside it are empty, so a 320x180 frame
// with a 110x135 girl in it would otherwise swallow every click around her.
const SILHOUETTE_SCAN_MS = 500
const SILHOUETTE_PAD = 6
let silhouette: { left: number, top: number, right: number, bottom: number } | undefined
let silhouetteTimer: ReturnType<typeof setInterval> | undefined
let alphaCanvas: HTMLCanvasElement | undefined
let alphaCtx: CanvasRenderingContext2D | null = null

function scanSilhouette(): void {
  const video = videoEl.value
  if (!video || !video.videoWidth || video.readyState < 2)
    return
  const box = video.getBoundingClientRect()
  if (!box.width || !box.height)
    return
  try {
    alphaCanvas ??= document.createElement('canvas')
    alphaCanvas.width = 64
    alphaCanvas.height = 36
    alphaCtx ??= alphaCanvas.getContext('2d', { willReadFrequently: true })
    if (!alphaCtx)
      return
    alphaCtx.clearRect(0, 0, 64, 36)
    alphaCtx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, 0, 0, 64, 36)
    const { data } = alphaCtx.getImageData(0, 0, 64, 36)
    let minX = 64; let minY = 36; let maxX = -1; let maxY = -1
    for (let gy = 0; gy < 36; gy++) {
      for (let gx = 0; gx < 64; gx++) {
        if (data[(gy * 64 + gx) * 4 + 3] <= 16)
          continue
        if (gx < minX) minX = gx
        if (gx > maxX) maxX = gx
        if (gy < minY) minY = gy
        if (gy > maxY) maxY = gy
      }
    }
    if (maxX < 0) {
      silhouette = undefined
      return
    }
    const sx = box.width / 64
    const sy = box.height / 36
    silhouette = {
      left: box.left + minX * sx - SILHOUETTE_PAD,
      top: box.top + minY * sy - SILHOUETTE_PAD,
      right: box.left + (maxX + 1) * sx + SILHOUETTE_PAD,
      bottom: box.top + (maxY + 1) * sy + SILHOUETTE_PAD,
    }
  }
  catch {
    silhouette = undefined
  }
}

function claimsPoint(x: number, y: number): boolean {
  const target = document.elementFromPoint(x, y) as HTMLElement | null
  if (target?.closest('.speech-bubble, .pet-menu, .choices, .composer'))
    return true
  const video = videoEl.value
  if (!video)
    return false
  const box = video.getBoundingClientRect()
  // Outside her frame there is nothing of hers to hit, so the click belongs to the desktop.
  if (x < box.left || x > box.right || y < box.top || y > box.bottom)
    return false
  // Inside the frame: her silhouette plus a small pad, not the whole rectangle. Until the first
  // scan lands, lean generous so a fresh reload never leaves her un-grabbable.
  if (!silhouette)
    return true
  return x >= silhouette.left && x <= silhouette.right && y >= silhouette.top && y <= silhouette.bottom
}

let lastInteractive: boolean | undefined

function onCursorReport(point: { x: number, y: number } | null) {
  // A press in flight owns the mouse until it is released. The frame under the pointer changes
  // mid-gesture (picking her up swaps the clip), and a hit test that honours that would hand the
  // button release to the desktop — the window then never travels.
  const on = press ? true : point ? claimsPoint(point.x, point.y) : false
  // Sent every tick, not only on change. The main process drops the window back to click-through on
  // its own timer when the pointer leaves, so a renderer that only speaks on changes can disagree
  // with it forever: it remembers "interactive" and stops saying so, and the pet becomes permanently
  // see-through to clicks with no way back. The handler on the other side already ignores repeats.
  if (on !== lastInteractive) {
    lastInteractive = on
    console.info('[pet] claims', on, point ? point.x + ',' + point.y : 'none')
  }
  void reportInteractive({ on }).catch(error => console.warn('[pet] report failed', error))
}

let lastRequestId = ''
function requestId(): string {
  lastRequestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  return lastRequestId
}

function requestChannel(): BroadcastChannel | undefined {
  return bubbleChannel
}

/**
 * Typing here is real speech: the message goes to the chat window, which sends it as an owner
 * turn (so it lands in the history and the model answers it), and what she answers comes back
 * through the same channel as a bubble.
 */
function sendDraft() {
  const text = draft.value.trim()
  if (!text)
    return
  draft.value = ''
  state.value = { ...showPetSpeech(state.value, `（我跟她说了：${text}）`), inputOpen: false, choices: [] }
  keepBubble()
  touchClocks()
  requestChannel()?.postMessage({ type: 'owner-say', text, id: requestId() })
}

/** Asking her to speak first: she answers in the chat, and that answer becomes a bubble. */
function callHer() {
  touchClocks()
  state.value = { ...showPetSpeech(state.value, '（我轻轻叫了她一声……）'), choices: [], inputOpen: false }
  keepBubble()
  requestChannel()?.postMessage({ type: 'call-her', id: requestId() })
}

// Her model comes from the room server (she is the same person in both places). The mount
// function is a plain script global — the pet window runs no stage store, so it cannot use
// WidgetStage. If anything fails the sticker clips take over, which is why they are still here.
const live2dCanvas = ref<HTMLCanvasElement>()
type FloatingAvatar = { destroy: () => void, resize: () => void, lookAt: (point: { x: number, y: number } | null) => void, react: (kind: 'head' | 'body') => void }
let avatar: FloatingAvatar | undefined

let windowListenersController: AbortController | null = null

async function mountHer() {
  const canvas = live2dCanvas.value
  if (!canvas)
    return
  try {
    const base = await window.electron.ipcRenderer.invoke('airi:room:url') as string
    const cleanBase = base.replace(/\/+$/, '')
    const mount = (window as unknown as { mountRoomAvatar?: (options: { canvas: HTMLCanvasElement, modelUrl: string, share?: number }) => Promise<FloatingAvatar> }).mountRoomAvatar
    if (!mount)
      throw new Error('avatar bundle missing')
    avatar = await mount({ canvas, modelUrl: `${cleanBase}/room/avatar/avatar.model3.json`, share: 0.94 })
    windowListenersController?.abort()
    windowListenersController = new AbortController()
    const { signal } = windowListenersController
    // Her eyes should follow the pointer outside this window too: the room copies her, not the other way.
    window.addEventListener('pointermove', (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect()
      avatar?.lookAt({ x: event.clientX - box.x, y: event.clientY - box.y })
    }, { signal })
    // Touching the floating window answers her here as well, not only in the integrated views.
    // Poking the same spot over and over is a different thing from a touch: the third one in a
    // row gets a rebuke instead of a reaction, otherwise the only way to make her stop is to stop.
    let lastTouch = { x: -999, y: -999, at: 0, streak: 0 }
    window.addEventListener('pointerdown', (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect()
      const fromTop = (event.clientY - box.y) / Math.max(1, box.height)
      const local = { x: event.clientX - box.x, y: event.clientY - box.y }
      const now = Date.now()
      const same = Math.abs(local.x - lastTouch.x) < 24 && Math.abs(local.y - lastTouch.y) < 24 && now - lastTouch.at < 2_400
      lastTouch = { ...local, at: now, streak: same ? lastTouch.streak + 1 : 1 }
      const kind = fromTop < 0.45 ? 'head' : 'body'
      if (lastTouch.streak >= 3) {
        lastTouch.streak = 0
        state.value = { ...state.value, mood: 'idle', bubble: '别一直戳…', choices: [], inputOpen: false }
        avatar?.react(kind)
        console.info('[pet] touched same spot three times; she has had enough')
        return
      }
      avatar?.react(kind)
      console.info(`[pet] touched zone=${kind} streak=${lastTouch.streak}`)
    }, { signal })
    // The canvas has no layout size during mount, so the first fit is against 800x600 defaults.
    requestAnimationFrame(() => {
      if (signal.aborted) return
      avatar?.resize()
      window.addEventListener('resize', () => avatar?.resize(), { signal })
    })
  }
  catch (error) {
    console.warn('[pet] she could not be drawn live, falling back to the clips', error)
    videoFailed.value = true
  }
}

onMounted(() => { void mountHer() })
onUnmounted(() => {
  windowListenersController?.abort()
  windowListenersController = null
  avatar?.destroy()
})
</script>

<template>
  <main
    class="pet-shell"
    data-testid="pet-prototype"
    @mousedown="onShellMouseDown"
    @mousemove="onShellMouseMove"
    @mouseup="onShellMouseUp"
    @contextmenu.prevent="openMenu"
  >
    <section v-if="bubbleVisible" class="speech-bubble" aria-live="polite" @click="hideBubble">
      {{ state.bubble }}
    </section>

    <button
      class="pet-stage"
      :class="`mood-${state.mood}`"
      aria-label="摸摸桌宠"
      @dblclick="toggleInput"
    >
      <canvas
        v-show="!videoFailed"
        ref="live2dCanvas"
        class="pet-live2d"
        style="position:absolute;inset:0;width:100%;height:100%"
        aria-hidden="true"
      />
      <video
        v-if="false"
        :key="`${clip}:${clipRetry}`"
        ref="videoEl"
        class="pet-video" hidden
        :style="videoStyle"
        :src="clipUrl(clip)"
        :loop="clip === 'idle-breath' || clip === 'sleep-loop' || clip === 'drag-hang'"
        muted
        autoplay
        playsinline
        preload="auto"
        @ended="onClipEnded"
        @loadeddata="onClipLoaded"
        @error="onClipError"
      />
      <div v-if="videoFailed" class="whale-mark" aria-hidden="true">
        <span class="fin fin-left" />
        <span class="fin fin-right" />
        <span class="body-shape"><i class="eye eye-left" /><i class="eye eye-right" /><i class="cheek cheek-left" /><i class="cheek cheek-right" /><i class="mouth" /></span>
        <span class="belly" />
      </div>
    </button>

    <div v-if="state.choices.length" class="choices" role="group" aria-label="对话选项">
      <button v-for="choice in state.choices" :key="choice.id" @click="choose(choice.id)">{{ choice.label }}</button>
    </div>

    <form v-if="state.inputOpen" class="composer" @submit.prevent="sendDraft">
      <input v-model="draft" autofocus maxlength="300" aria-label="输入消息" placeholder="说点什么…" @keydown.esc="toggleInput">
      <button type="submit" :disabled="!draft.trim()">发送</button>
    </form>

    <nav v-if="menuOpen" class="pet-menu" aria-label="桌宠操作" @mousedown.stop>
      <button aria-label="打开聊天" @click="closeMenu(); openChat()">聊聊天</button>
      <button aria-label="打开互动选项" @click="closeMenu(); offerQuestion()">互动</button>
      <button aria-label="输入消息" @click="closeMenu(); toggleInput()">打字</button>
      <button aria-label="叫她一声" @click="closeMenu(); callHer()">叫她</button>
      <button aria-label="倾听状态" @click="closeMenu(); state = setPetListening(state, state.mood !== 'listening')">
        {{ state.mood === 'listening' ? '别听了' : '听我说' }}
      </button>
      <button aria-label="让她走走或停下" @click="closeMenu(); toggleRoam()">
        {{ roaming ? '让她停下' : '让她走走' }}
      </button>
      <button aria-label="署名" @click="showAttribution">署名</button>
    </nav>
  </main>
</template>

<style scoped>
/* The window is a hole in the desktop: the page itself has to be transparent too, otherwise
   the browser's default white fills the frame around her. */
:global(html), :global(body) { background: transparent !important; }
/* The window is a hole in the desktop with a pet standing in it: no background, no chrome,
   no permanent buttons. Everything else is summoned. */
.pet-shell{position:relative;width:100vw;height:100vh;overflow:hidden;background:transparent;color:#17212b;font:13px/1.4 "Nunito","Microsoft YaHei",sans-serif;user-select:none;cursor:grab}
.speech-bubble{position:absolute;z-index:3;top:10px;left:16px;right:16px;padding:10px 13px;border:1px solid #d5e5e9;border-radius:15px 15px 15px 4px;background:#fffffff2;box-shadow:0 6px 18px #243b4626;color:#263b44;cursor:pointer;animation:pop .18s ease-out}
.pet-stage{position:absolute;inset:0;width:100%;border:0;background:transparent;cursor:pointer}
.pet-video{position:absolute;left:50%;top:50%;width:320px;height:180px;transform:translate(-50%,-50%);object-fit:contain;filter:drop-shadow(0 8px 10px #274d6026)}
.whale-mark{position:absolute;width:170px;height:196px;left:50%;top:50%;transform:translate(-50%,-50%);animation:bob 2.5s ease-in-out infinite}
.body-shape{position:absolute;left:13px;top:22px;width:144px;height:153px;border:3px solid #21546b;border-radius:48% 48% 46% 46%;background:linear-gradient(145deg,#9ce4e8,#56afc8 76%);box-shadow:inset -12px -8px #2b7d9a24,0 10px 0 #274d6020}
.fin{position:absolute;z-index:1;top:96px;width:38px;height:52px;border:3px solid #21546b;background:#61b9ce}
.fin-left{left:0;border-radius:90% 15% 80% 35%;transform:rotate(23deg)}
.fin-right{right:0;border-radius:15% 90% 35% 80%;transform:rotate(-23deg)}
.belly{position:absolute;left:44px;top:108px;width:80px;height:62px;border-radius:50%;background:#e9f8f6}
.eye{position:absolute;top:64px;width:9px;height:13px;border-radius:50%;background:#173949}
.eye-left{left:40px}
.eye-right{right:40px}
.cheek{position:absolute;top:86px;width:20px;height:8px;border-radius:50%;background:#ed8d91aa}
.cheek-left{left:20px}
.cheek-right{right:20px}
.mouth{position:absolute;left:66px;top:84px;width:12px;height:7px;border-bottom:2px solid #173949;border-radius:50%}
.mood-happy .body-shape{filter:saturate(1.2);transform:rotate(-4deg)}
.mood-listening .eye{height:7px;top:67px}
.mood-speaking .mouth{height:12px;background:#f18a99}
/* Summoned UI: small, floating, near the pointer's side of the pet. */
.choices{position:absolute;z-index:4;bottom:14px;left:12px;right:12px;display:flex;justify-content:center;gap:6px;animation:pop .16s ease-out}
.pet-menu{position:absolute;z-index:5;bottom:12px;left:50%;transform:translateX(-50%);display:flex;flex-wrap:wrap;justify-content:center;gap:5px;padding:7px;border:1px solid #cfdfe4;border-radius:14px;background:#ffffffeb;box-shadow:0 8px 22px #1d354026;animation:pop .16s ease-out}
.choices button,.pet-menu button,.composer button{border:1px solid #ccdde0;border-radius:12px;background:#fff;color:#244552;padding:6px 10px;cursor:pointer;font-size:12px}
.pet-menu button:hover,.choices button:hover{background:#eaf7f8}
.composer{position:absolute;z-index:6;left:12px;right:12px;bottom:14px;display:flex;gap:6px;animation:pop .16s ease-out}
.composer input{min-width:0;flex:1;border:1px solid #ccdfe2;border-radius:12px;padding:8px;background:#fff9}
@keyframes pop{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){.whale-mark{animation:none}}
</style>
