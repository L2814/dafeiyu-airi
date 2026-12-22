<script setup lang="ts">
import type { Application } from '@pixi/app'
import type { Filter } from '@pixi/core'
import type {
  AmbientLightEnvironment,
  AmbientLightFilterOptions,
  NormalizedRectangle,
  ScreenAmbientLightMode,
} from '@proj-airi/stage-shared/screen-ambient-light'
import type { Cubism4ModelSettings } from 'pixi-live2d-display/cubism4'

import type { Live2DFocusTarget, Live2DTouch, PixiLive2DInternalModel } from '../../../composables/live2d'

import type { TouchLedgerMap, TouchZone } from '../../../composables/live2d/touch-zones'
import type { Live2DExpressionControl } from '../../../controls/manifest'

import { Point } from '@pixi/math'
import { listenBeatSyncBeatSignal } from '@proj-airi/stage-shared/beat-sync'
import { ambientLightDefaults, ambientLightNeutralEnvironment, ambientLightPerceptualLevel, wholeWindowRectangle } from '@proj-airi/stage-shared/screen-ambient-light'
import { useTheme } from '@proj-airi/ui'
import { until } from '@vueuse/core'
import { animate } from 'animejs'
import { formatHex } from 'culori'
import { Mutex } from 'es-toolkit'
import { storeToRefs } from 'pinia'
import { DropShadowFilter } from 'pixi-filters'
import { Live2DFactory, Live2DModel, MotionPriority } from 'pixi-live2d-display/cubism4'
import { computed, onMounted, onUnmounted, ref, shallowRef, toRef, watch } from 'vue'

import Live2DExpression from '../../live2d/expression.vue'

import {
  createBeatSyncController,
  createGazeLean,
  createLive2DFocusBias,
  createLive2DHeadTracker,
  createLive2DMotionSpring,
  createLive2DTouchReaction,
  disableLive2DSdkBreath,
  findLive2DTouchMotionGroup,
  installDrawableOverrides,
  isPointInLive2DMesh,
  live2DCanvasRectToParent,
  live2DFocusTargetFromModelPoint,
  resolveLive2DFocusTargetMode,
  resolveLive2DTouchRegion,
  parseLedger,
  recordTouch,
  serializeLedger,
  touchTolerance,
  zoneFromDrawableParts,
  zoneFromHeight,
  useLive2DMotionManagerUpdate,
  useMotionUpdatePluginAutoEyeBlink,
  useMotionUpdatePluginBodyRest,
  useMotionUpdatePluginBreathControl,
  useMotionUpdatePluginExpression,
  useMotionUpdatePluginIdleDisable,
  useMotionUpdatePluginIdleFocus,
  computeIdleSwayOffsets,
  computeSpeechSwayOffsets,
  useMotionUpdatePluginLightSquint,
  useMotionUpdatePluginLipSync,
  useMotionUpdatePluginManualControl,
  useMotionUpdatePluginsBeatSync,
  useMotionUpdatePluginTouchReaction,
  useSettingsLive2d,
} from '../../../composables/live2d'
import { useFitModel } from '../../../composables/live2d/fit-model'
import { Emotion, EmotionNeutralMotionName } from '../../../constants/emotions'
import { useLive2D } from '../../../contexts/live2d'
import { ScreenAmbientLightFilter } from '../../../filters/screen-ambient-light'
import { getLive2DMotionControlModelOffset, useL2dViewControl, useLive2DMotionControl, useLive2dParams } from '../../../stores'
import { isWarmLive2DTextureUrl } from '../../../utils/live2d-zip-loader'

const props = withDefaults(defineProps<{
  modelSrc?: string
  modelId?: string

  app?: Application
  mouthOpenSize?: number
  nowSpeaking?: boolean
  width: number
  height: number
  paused?: boolean
  focusAt?: { x: number, y: number }
  eyeTracking?: boolean
  eyeFocusSourceActive?: boolean
  /** Turns a manual pose, for example a MAGIC pose, toward `focusAt` while the focus source is active. */
  focusBias?: boolean
  themeColorsHue?: number
  themeColorsHueDynamic?: boolean
  live2dIdleAnimationEnabled?: boolean
  live2dForceIdleEyeAnimation?: boolean
  live2dAutoBlinkEnabled?: boolean
  live2dForceAutoBlinkEnabled?: boolean
  live2dExpressionEnabled?: boolean
  live2dShadowEnabled?: boolean
  live2dBodyTranslationEnabled?: boolean
  screenAmbientLightActive?: boolean
  screenAmbientLightFilterOptions?: AmbientLightFilterOptions
  screenAmbientLightEnvironment?: AmbientLightEnvironment
  screenAmbientLightSubject?: NormalizedRectangle
  screenAmbientLightMode?: ScreenAmbientLightMode
  screenAmbientLightStrength?: number
  screenAmbientLightSquint?: number
}>(), {
  mouthOpenSize: 0,
  nowSpeaking: false,
  paused: false,
  focusAt: () => ({ x: 0, y: 0 }),
  eyeTracking: false,
  eyeFocusSourceActive: false,
  focusBias: false,
  disableFocusAt: false,
  scale: 1,
  themeColorsHue: 220.44,
  themeColorsHueDynamic: false,
  live2dIdleAnimationEnabled: true,
  live2dForceIdleEyeAnimation: true,
  live2dAutoBlinkEnabled: true,
  live2dForceAutoBlinkEnabled: false,
  live2dBodyTranslationEnabled: true,
  live2dExpressionEnabled: true,
  live2dShadowEnabled: true,
  screenAmbientLightActive: false,
  screenAmbientLightFilterOptions: () => ({ ...ambientLightDefaults.filter }),
  screenAmbientLightEnvironment: () => ambientLightNeutralEnvironment,
  screenAmbientLightSubject: () => wholeWindowRectangle,
  screenAmbientLightMode: ambientLightDefaults.mode,
  screenAmbientLightStrength: ambientLightDefaults.strength,
  screenAmbientLightSquint: ambientLightDefaults.squint,
})

const emits = defineEmits<{
  (e: 'modelLoaded'): void
  (e: 'error', error: Error): void
}>()

const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })
const { position, scale } = useL2dViewControl()
const {
  breathControl: manualBreathControl,
  control: manualMotionControl,
  exclusiveOwnerId: manualExclusiveOwnerId,
} = storeToRefs(useLive2DMotionControl())

const modelSrcRef = toRef(() => props.modelSrc)

const modelLoading = ref(false)
// NOTICE: boolean is sufficient; this flag is only used inside loadModel to bail out if the component unmounts mid-load.
let isUnmounted = false

const modelLoadMutex = new Mutex()

const manualMotionSpring = createLive2DMotionSpring()
const manualFocusBias = createLive2DFocusBias()
const touchReaction = createLive2DTouchReaction()
/**
 * How used to being touched she is, per body zone.
 *
 * Persisted to localStorage under `settings/pet/touch-ledger`: a hundred touches should not be
 * forgotten by a reload, or she treats a familiar hand as a stranger's every time the page
 * reloads. Counts only — nothing about what was said.
 */
const TOUCH_LEDGER_KEY = 'settings/pet/touch-ledger'

function readTouchLedger(): TouchLedgerMap {
  try {
    if (typeof localStorage === 'undefined')
      return {}
    return parseLedger(localStorage.getItem(TOUCH_LEDGER_KEY))
  }
  catch {
    return {}
  }
}

let touchLedger: TouchLedgerMap = readTouchLedger()

/**
 * Written on every touch rather than on a timer: a touch is not worth batching, and a timer
 * means the last few are lost whenever the window goes away between two of them.
 */
function saveLedger() {
  try {
    if (typeof localStorage === 'undefined')
      return
    localStorage.setItem(TOUCH_LEDGER_KEY, serializeLedger(touchLedger))
  }
  catch {}
}
const manualControlOffset = computed(() => getLive2DMotionControlModelOffset(manualMotionSpring.output.value))
const offset = computed(() => ({
  x: (position.value.x / 100) * props.width + manualControlOffset.value.x,
  y: -(position.value.y / 100) * props.height + manualControlOffset.value.y,
}))

const pixiApp = toRef(() => props.app)
const paused = toRef(() => props.paused)
const isDocumentHidden = ref(typeof document !== 'undefined' ? document.hidden : false)
const effectivelyPaused = computed(() => Boolean(paused.value || isDocumentHidden.value))
const focusAt = toRef(() => props.focusAt)

/** Keep Cubism's clipping-mask FBO proportional to the canvas pixel size so small pet windows do not redraw 49 masks into a 2048x2048 buffer every frame. */
function resolveClippingMaskBufferSize(width: number, height: number, renderScale: number) {
  const maxDim = Math.max(width || 0, height || 0) * Math.max(renderScale || 1, 1)
  if (maxDim <= 560)
    return 512
  if (maxDim <= 1150)
    return 1024
  return 2048
}
const model = shallowRef<Live2DModel<PixiLive2DInternalModel>>()
const initialModelWidth = ref<number>(0)
const initialModelHeight = ref<number>(0)
const mouthOpenSize = computed(() => Math.max(0, Math.min(100, props.mouthOpenSize)))
const nowSpeaking = toRef(() => props.nowSpeaking)
const lastUpdateTime = ref(0)

const { isDark: dark } = useTheme()

/**
 * Shadow opacity over a black screen, before the exposure fades it.
 *
 * The studio panel is white, and a 0.2 shadow tints the band beside the face and
 * chest a visible cyan (measured: the band went to red 242.3 while blue stayed
 * 252.7, and the semi-transparent chest drawables let the shadow through). 0.09
 * keeps the depth over a dark desktop without that wash over a light stage.
 */
const dropShadowBaseAlpha = 0.09

/**
 * Softness of the drop shadow, in pixels.
 *
 * At 0 the shadow is a hard copy of the silhouette, offset by its distance. A
 * dark desktop hides that copy at this opacity, but over a white window it
 * reads as a second character. It also carries the theme hue: measured over
 * white, the hard shadow took the band beside the character to red 242.3 while
 * blue stayed at 252.7, which shows as a cyan edge.
 */
const dropShadowBlur = 10

/**
 * How much a bright screen fades the drop shadow out.
 *
 * The shadow separates the character from the desktop, and the light wrap
 * blends the same edge. A bright desktop is where the shadow is most visible,
 * so it recedes there and keeps full strength over a dark desktop.
 */
const dropShadowExposureFalloff = 0.75

const dropShadowFilter = shallowRef(new DropShadowFilter({
  alpha: dropShadowBaseAlpha,
  blur: dropShadowBlur,
  distance: 20,
  quality: 2,
  rotation: 45,
}))
const screenAmbientLightFilter = shallowRef(new ScreenAmbientLightFilter())

let resizeAnimation: ReturnType<typeof animate> | undefined

const modelNormalizeParams = useFitModel(
  () => ({ width: props.width, height: props.height }),
  () => ({ width: initialModelWidth.value, height: initialModelHeight.value }),
)

watch([offset, scale, modelNormalizeParams], () => {
  setScaleAndPosition()
})

function setScaleAndPosition(animated = false) {
  if (!model.value)
    return

  const normalized = modelNormalizeParams.value

  if (!animated) {
    model.value.scale.set(normalized.scale * scale.value, normalized.scale * scale.value)
    model.value.x = normalized.x + offset.value.x
    model.value.y = normalized.y + offset.value.y
    return
  }

  resizeAnimation?.pause()

  const current = {
    scale: model.value.scale.x,
    x: model.value.x,
    y: model.value.y,
  }

  resizeAnimation = animate(current, {
    scale: normalized.scale * scale.value,
    x: normalized.x + offset.value.x,
    y: normalized.y + offset.value.y,
    duration: 200,
    ease: 'outQuad',
    onUpdate: () => {
      if (!model.value)
        return
      model.value.scale.set(current.scale, current.scale)
      model.value.x = current.x
      model.value.y = current.y
    },
  })
}

let modelUpdateTick: (() => void) | undefined
let disposeDrawableOverrides: (() => void) | undefined
let selectedMotionTimer: ReturnType<typeof setTimeout> | undefined
let restartMotionRafId: number | undefined

/**
 * Cubism 4 clears the clipping mask buffer on every frame but only repaints the mask sources whose
 * vertices moved (CubismClippingManager.setupClippingContext skips the rest). Any frame that paints a
 * subset leaves the other mask regions blank, and the drawables bound to them are clipped away — the
 * bodice and corset drop out and stay out, leaving the belt and its studs floating on bare skin.
 * Repainting every source every frame keeps the buffer complete; 49 clipping contexts are cheap next
 * to the 715 drawables in this rig.
 */
function paintClippingMasksEveryFrame(cmModel: { getDrawableDynamicFlagVertexPositionsDidChange?: () => boolean }) {
  cmModel.getDrawableDynamicFlagVertexPositionsDidChange = () => true
}
let lastShadowUpdateAt = 0
const lifecycleCleanups: Array<() => void> = []

function destroyRenderedModel() {
  disposeDrawableOverrides?.()
  disposeDrawableOverrides = undefined
  if (modelUpdateTick && pixiApp.value?.ticker) {
    try { pixiApp.value.ticker.remove(modelUpdateTick) } catch {}
    modelUpdateTick = undefined
  }
  const renderedModel = model.value
  if (!renderedModel)
    return

  try {
    pixiApp.value?.stage?.removeChild(renderedModel)
    destroyModel(renderedModel)
  }
  catch (error) {
    console.warn('Failed to destroy the rendered Live2D model:', error)
  }
  finally {
    model.value = undefined
    if ((globalThis as any).__stageL2D?.model === renderedModel)
      (globalThis as any).__stageL2D = undefined
  }
}

const live2dStore = useLive2dParams()
const live2d = useLive2D()
const {
  currentMotion,
  availableMotions,
  motionMap,
  modelParameters,
} = storeToRefs(live2dStore)

const themeColorsHue = toRef(() => props.themeColorsHue)
const themeColorsHueDynamic = toRef(() => props.themeColorsHueDynamic)
const live2dIdleAnimationEnabled = toRef(() => props.live2dIdleAnimationEnabled)
const live2dEyeTrackingEnabled = toRef(() => props.eyeTracking)
const live2dEyeFocusSourceActive = toRef(() => props.eyeFocusSourceActive)
const live2dForceIdleEyeAnimation = toRef(() => props.live2dForceIdleEyeAnimation)
const live2dAutoBlinkEnabled = toRef(() => props.live2dAutoBlinkEnabled)
const live2dForceAutoBlinkEnabled = toRef(() => props.live2dForceAutoBlinkEnabled)
const live2dExpressionEnabled = toRef(() => props.live2dExpressionEnabled)
const live2dShadowEnabled = toRef(() => props.live2dShadowEnabled)
const screenAmbientLightActive = toRef(() => props.screenAmbientLightActive)
const screenAmbientLightFilterOptions = toRef(() => props.screenAmbientLightFilterOptions)
const screenAmbientLightEnvironment = toRef(() => props.screenAmbientLightEnvironment)
const screenAmbientLightSubject = toRef(() => props.screenAmbientLightSubject)
const screenAmbientLightMode = toRef(() => props.screenAmbientLightMode)
const screenAmbientLightStrength = toRef(() => props.screenAmbientLightStrength)
const screenAmbientLightSquint = toRef(() => props.screenAmbientLightSquint)

// Any filter on the model renders her into an offscreen texture first, and Pixi takes that
// texture's size from `filter.resolution` alone (it ignores the renderer's own resolution).
// The stage renders at `live2dRenderScale` (2 by default), so the default of 1 put the whole
// character through a half-size buffer and scaled her back up: eyelashes, the lace trim of the
// bodice and the skin shading all came back soft, which is only visible when zoomed in.
const { live2dRenderScale } = storeToRefs(useSettingsLive2d())

function syncFilterResolution() {
  const resolution = live2dRenderScale.value || 1
  // DropShadow has a wide blur radius so sampling its offscreen pass above 1x wastes 4x fill-rate.
  dropShadowFilter.value.resolution = Math.min(resolution, 1)
  screenAmbientLightFilter.value.resolution = resolution
}

const headTracker = createLive2DHeadTracker()
const expressionReferences = shallowRef<Live2DExpressionControl[]>([])
const expressionLoader = shallowRef<(fileName: string) => Promise<string>>()
// Saved SDK manager references for runtime expression toggle (restore on disable)
const savedEyeBlink = shallowRef<any>(null)
const savedExpressionManager = shallowRef<any>(null)

const localCurrentMotion = ref<{ group: string, index: number }>({ group: 'Idle', index: 0 })
const beatSync = createBeatSyncController({
  baseAngles: () => ({
    x: modelParameters.value.angleX,
    y: modelParameters.value.angleY,
    z: modelParameters.value.angleZ,
  }),
  initialStyle: 'sway-sine',
})
// A manual pose, for example from the MAGIC driver, writes the head angles in the final phase.
// Beat Sync then moves as a layer on top of that pose.
const beatSyncIsLayered = () => manualMotionSpring.output.value.active

// Listen for model reload requests (e.g., when runtime motion is uploaded)
const disposeShouldUpdateView = live2dStore.onShouldUpdateView(() => {
  loadModel()
})

// The textures sit in the global Pixi texture cache under the model's blob URLs.
// Each cached texture holds a listener into the renderer that uploaded it, so a
// texture left there keeps that renderer's WebGL context and GPU memory alive.
function destroyModel(target: Live2DModel) {
  target.destroy({ texture: true, baseTexture: true })
}

async function loadModel() {
  await until(modelLoading).not.toBeTruthy()

  await modelLoadMutex.acquire()
  try {
    await performModelLoad()
  }
  finally {
    modelLoadMutex.release()
  }
}

async function performModelLoad() {
  modelLoading.value = true
  componentState.value = 'loading'
  // Timing marks only — they never change what is rendered. `airi:l2d-first-frame` is what the
  // "how long until the character appears" measurement reads.
  try {
    performance.mark('airi:l2d-load-start')
  }
  catch {}
  const modelSource = modelSrcRef.value
  const modelId = props.modelId
  live2d.beginModelLoad()

  if (!pixiApp.value || !pixiApp.value.stage) {
    try {
      // NOTICE: shouldUpdateView can fire while the canvas (pixiApp) is being torn down/recreated.
      // Wait briefly for the new stage instead of bailing out, otherwise we keep a blank screen.
      await until(() => !!pixiApp.value && !!pixiApp.value.stage).toBeTruthy({ timeout: 1500 })
    }
    catch {
      modelLoading.value = false
      componentState.value = 'mounted'
      return
    }
  }

  // REVIEW: here as await until(...) guarded the pixiApp and stage to be valid.
  if (model.value) {
    expressionReferences.value = []
    expressionLoader.value = undefined
    destroyRenderedModel()
    headTracker.reset()
    // A touch on the previous model must not play on the next one.
    touchReaction.reset()
  }
  if (!modelSource) {
    console.warn('No Live2D model source provided.')
    modelLoading.value = false
    componentState.value = 'mounted'
    return
  }

  try {
    if (isUnmounted) {
      modelLoading.value = false
      componentState.value = 'mounted'
      return
    }

    const live2DModel = new Live2DModel<PixiLive2DInternalModel>({ autoUpdate: false })
    await Live2DFactory.setupLive2DModel(live2DModel, { url: modelSource, id: modelId }, { autoInteract: false, autoUpdate: false })
    try {
      performance.mark('airi:l2d-model-ready')
      // Evidence for the perf review: did this load reuse the idle prewarm's decoded textures?
      const textureUrls = (live2DModel.textures ?? []).map(texture => texture?.baseTexture?.resource?.url as string | undefined)
      ;(globalThis as any).__airiL2DLoad = {
        modelSource,
        textureCount: textureUrls.length,
        warmTextures: textureUrls.filter(url => isWarmLive2DTextureUrl(url)).length,
        applied: (globalThis as any).__airiWarmApplied || 0,
      }
    }
    catch {}
    // The unmount hook ran while the model was loading, so it had no model to destroy.
    // A newer source also replaces this load.
    if (isUnmounted || modelSource !== modelSrcRef.value) {
      destroyModel(live2DModel)
      return
    }

    availableMotions.value.forEach((motion) => {
      if (motion.motionName in Emotion) {
        motionMap.value[motion.fileName] = motion.motionName
      }
      else {
        motionMap.value[motion.fileName] = EmotionNeutralMotionName
      }
    })

    // --- Scene

    model.value = live2DModel
    // REVIEW: pixiApp and stage are guaranteed to be valid here due to the until(...) above.
    pixiApp.value!.stage.addChild(model.value)
    // Drive Live2D simulation strictly from app.ticker so maxFps and hidden/paused gates apply to both update and render.
    modelUpdateTick = () => {
      if (model.value && pixiApp.value)
        model.value.update(pixiApp.value.ticker.deltaMS)
    }
    pixiApp.value!.ticker.add(modelUpdateTick, undefined, 25)
    initialModelWidth.value = model.value.width
    initialModelHeight.value = model.value.height
    model.value.anchor.set(0.5, 0.5)
    setScaleAndPosition()
    // The stage can be paused here — the studio stays mounted behind another view — and a paused
    // ticker never renders, so paint one frame now so the buffer already holds her on return.
    if (effectivelyPaused.value) {
      try {
        pixiApp.value!.render()
      }
      catch {}
    }
    // The frame that actually shows her: two rAFs after the model joined the stage, the ticker has
    // rendered it once. Mark only; nothing here touches the render path.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try {
        performance.mark('airi:l2d-first-frame')
        performance.measure('airi:l2d-load-to-first-frame', 'airi:l2d-load-start', 'airi:l2d-first-frame')
      }
      catch {}
    }))

    // --- Motion

    const internalModel = model.value.internalModel
    const coreModel = internalModel.coreModel
    const motionManager = internalModel.motionManager
    ;(globalThis as any).__stageL2D = { model: model.value, internalModel, coreModel, renderer: (internalModel as any).renderer }
    disposeDrawableOverrides?.()
    disposeDrawableOverrides = installDrawableOverrides(coreModel, (internalModel.settings as any)?.url ?? props.modelId ?? modelSource)
    disableLive2DSdkBreath(internalModel)
    coreModel.setParameterValueById('ParamMouthOpenY', mouthOpenSize.value)

    availableMotions.value = Object
      .entries(motionManager.definitions)
      .flatMap(([motionName, definition]) => (definition?.map((motion: any, index: number) => ({
        motionName,
        motionIndex: index,
        fileName: motion.File,
      })) || []))
      .filter(Boolean)
    live2d.motions.register(availableMotions.value.map(motion => ({
      fileName: motion.fileName,
      group: motion.motionName,
      index: motion.motionIndex,
    })))
    live2d.motions.setExecutor({
      play: motion => setMotion(motion.group, motion.index),
    })

    // Check if user has selected a runtime motion to play as idle
    const selectedMotionGroup = localStorage.getItem('selected-runtime-motion-group')
    const selectedMotionIndex = localStorage.getItem('selected-runtime-motion-index')

    // Configure the selected motion to loop
    if (selectedMotionGroup !== null && selectedMotionIndex) {
      const groupIndex = (motionManager.groups as Record<string, any>)[selectedMotionGroup]
      if (groupIndex !== undefined && motionManager.motionGroups[groupIndex]) {
        const motionIndex = Number.parseInt(selectedMotionIndex)
        const motion = motionManager.motionGroups[groupIndex][motionIndex]
        if (motion && motion._looper) {
          // Force the motion to loop
          motion._looper.loopDuration = 0 // 0 means infinite loop
          console.info('Configured motion to loop infinitely:', selectedMotionGroup, motionIndex)
        }
      }
    }

    if (selectedMotionGroup !== null && selectedMotionIndex && live2dIdleAnimationEnabled.value) {
      if (selectedMotionTimer) clearTimeout(selectedMotionTimer)
      selectedMotionTimer = setTimeout(() => {
        selectedMotionTimer = undefined
        console.info('Playing selected runtime motion:', selectedMotionGroup, selectedMotionIndex)
        currentMotion.value = {
          group: selectedMotionGroup,
          index: Number.parseInt(selectedMotionIndex),
        }
      }, 300)
    }

    // Remove eye ball movements from idle motion group to prevent conflicts
    // This is too hacky
    // FIXME: it cannot blink if loading a model only have idle motion
    if (motionManager.groups.idle) {
      motionManager.motionGroups[motionManager.groups.idle]?.forEach((motion) => {
        motion._motionData.curves.forEach((curve: any) => {
        // TODO: After emotion mapper, stage editor, eye related parameters should be take cared to be dynamical instead of hardcoding
          if (curve.id === 'ParamEyeBallX' || curve.id === 'ParamEyeBallY') {
            curve.id = `_${curve.id}`
          }
        })
      })
    }

    // This is hacky too
    const motionManagerUpdate = useLive2DMotionManagerUpdate({
      internalModel,
      motionManager,
      modelParameters,
      live2dEyeTrackingEnabled,
      live2dEyeFocusSourceActive,
      live2dIdleAnimationEnabled,
      live2dForceIdleEyeAnimation,
      live2dAutoBlinkEnabled,
      live2dForceAutoBlinkEnabled,
      lastUpdateTime,
    })

    // focusAt arrives in canvas-internal pixels (the eye-focus mapping multiplies by the render
    // scale), so the lean must normalize against the internal size, not the CSS size — otherwise the
    // pointer reads as "always at the edge" and she leans full-lock even with the hand centred.
    const gazeLean = createGazeLean({
      point: () => (props.eyeFocusSourceActive ? props.focusAt : null),
      size: () => ({ width: props.width * live2dRenderScale.value, height: props.height * live2dRenderScale.value }),
    })
    const beatSyncPlugins = useMotionUpdatePluginsBeatSync(beatSync, beatSyncIsLayered)
    motionManagerUpdate.register(beatSyncPlugins.pre, 'pre')
    motionManagerUpdate.register(useMotionUpdatePluginIdleDisable(), 'pre')
    motionManagerUpdate.register(useMotionUpdatePluginIdleFocus(), 'post')
    // Both run in 'final' stage (ignores handled state).
    // Body rest first: the idle motion never resets the body angles, so clear them to rest before the
    // additive plugins (touch / sway / gaze) layer on, otherwise their contributions ratchet to the limit.
    motionManagerUpdate.register(useMotionUpdatePluginBodyRest(), 'final')
    // Expression first: sets desired parameter values (e.g. closed eyes = 0).
    // Blink second: reads post-expression eye values, Multiply-modulates on top.
    // This ensures blink respects expression state (0 × blinkFactor = 0).
    motionManagerUpdate.register(useMotionUpdatePluginExpression(live2d.expressions), 'final')
    motionManagerUpdate.register(useMotionUpdatePluginAutoEyeBlink(live2dExpressionEnabled), 'final')
    // After the blink plugin, so that it only narrows the value a blink returns
    // to. The signal is the light behind the character, not the screen level:
    // that is a mean over the whole capture, and a bright window opening in a
    // far corner would otherwise reach the eyes.
    motionManagerUpdate.register(
      useMotionUpdatePluginLightSquint(
        () => ambientLightPerceptualLevel(screenAmbientLightEnvironment.value.behindLuminance),
        () => (screenAmbientLightActive.value ? screenAmbientLightSquint.value : 0),
      ),
      'final',
    )
    motionManagerUpdate.register(useMotionUpdatePluginManualControl(manualMotionControl, manualMotionSpring, {
      controller: manualFocusBias,
      target: focusBiasTarget,
    }), 'final')
    motionManagerUpdate.register(beatSyncPlugins.layer, 'final')
    motionManagerUpdate.register(useMotionUpdatePluginLipSync(mouthOpenSize, nowSpeaking), 'final')
    motionManagerUpdate.register(useMotionUpdatePluginBreathControl(manualBreathControl), 'final')
    motionManagerUpdate.register(useMotionUpdatePluginTouchReaction(touchReaction.sample), 'final')

    const hookedUpdate = motionManager.update as (model: PixiLive2DInternalModel['coreModel'], now: number) => boolean
    motionManager.update = function (model: PixiLive2DInternalModel['coreModel'], now: number) {
      return motionManagerUpdate.hookUpdate(model, now, hookedUpdate)
    }

    // The gaze lean (head + shoulders following the pointer) and the idle weight-shift are applied
    // here, on 'beforeModelUpdate', rather than as motion-update plugins. This model's Cubism physics
    // evaluate AFTER the motion plugins and the SDK focus and overwrite ParamAngle*/ParamBodyAngle*
    // with their own output, so a lean written in the motion phase is wiped before the frame renders
    // — the pupils, which physics does not drive, were the only part that survived (she "only blinked
    // and stared"). Applying on the pre-render event lands the lean on top of the physics result, so
    // the head turn, the body pitch (俯仰) and the eyes all visibly follow the hand. Additive is safe
    // here because physics recomputes the base every frame, so nothing ratchets to the limit.
    // Raise Cubism 4 clipping mask buffer from 256px to 2048px (multi-mask rigs otherwise squeeze
    // into 64x64 bilinear cells and bleed chest/sleeve halos), restore gl (omitted by
    // pixi-live2d-display's setClippingMaskBufferSize), and keep masks drawn on static/paused frames.
    const cubismRenderer = (internalModel as {
      renderer?: {
        gl?: WebGLRenderingContext
        setClippingMaskBufferSize?: (size: number) => void
        getModel?: () => { getDrawableDynamicFlagVertexPositionsDidChange?: () => boolean }
        _clippingManager?: { setGL?: (gl: WebGLRenderingContext) => void }
      }
    }).renderer
    if (cubismRenderer?.setClippingMaskBufferSize) {
      const gl = cubismRenderer.gl
      cubismRenderer.setClippingMaskBufferSize(resolveClippingMaskBufferSize(props.width, props.height, live2dRenderScale.value))
      if (gl)
        cubismRenderer._clippingManager?.setGL?.(gl)
      const cmModel = cubismRenderer.getModel?.()
      if (cmModel && 'getDrawableDynamicFlagVertexPositionsDidChange' in cmModel)
        paintClippingMasksEveryFrame(cmModel)
    }

    // Desktop mode forbids cursor-driven torso translation while preserving eye + head focus.
    const origUpdateFocus = internalModel.updateFocus.bind(internalModel)
    internalModel.updateFocus = function () {
      if (!props.live2dBodyTranslationEnabled && 'idParamBodyAngleX' in internalModel && typeof internalModel.idParamBodyAngleX === 'string') {
        const bodyAngleBefore = coreModel.getParameterValueById(internalModel.idParamBodyAngleX)
        origUpdateFocus()
        coreModel.setParameterValueById(internalModel.idParamBodyAngleX, bodyAngleBefore)
        return
      }
      return origUpdateFocus()
    }

    let swayWeight = 0
    let speechSwayWeight = 0
    let swayLastAt = Number.NaN
    const applyPostPhysicsGaze = () => {
      const nowSeconds = performance.now() / 1000
      const lean = gazeLean.sample(nowSeconds)
      coreModel.addParameterValueById('ParamAngleX', lean.angleX)
      coreModel.addParameterValueById('ParamAngleY', lean.angleY)
      coreModel.addParameterValueById('ParamAngleZ', lean.angleZ)
      if (props.live2dBodyTranslationEnabled) {
        coreModel.addParameterValueById('ParamBodyAngleX', lean.bodyAngleX)
        // Natural articulated lean (the reference petbox's parameter). ParamBodyAngleY would translate
        // the whole mesh as a rigid block — the "instant whole-body displacement" — so it is not used.
        coreModel.addParameterValueById('LeanInput', lean.leanInput)
      }
      const selectedMotionGroup = localStorage.getItem('selected-runtime-motion-group')
      const idle = !motionManager.state.currentGroup
        || motionManager.state.currentGroup === motionManager.groups.idle
        || (!!selectedMotionGroup && motionManager.state.currentGroup === selectedMotionGroup)
      // Fade the idle weight-shift in/out instead of hard-gating it: a motion starting or stopping
      // (speaking, a touch reaction) would otherwise snap the body by the full sway amplitude in a
      // single frame — the "instant whole-body displacement" read. Ease toward the target over ~0.3s.
      const step = Number.isFinite(swayLastAt) ? Math.min(0.1, Math.max(0.001, nowSeconds - swayLastAt)) : 0.016
      swayLastAt = nowSeconds
      swayWeight += ((idle ? 1 : 0) - swayWeight) * Math.min(1, step * 3.5)
      if (swayWeight > 0.002) {
        const sway = computeIdleSwayOffsets(nowSeconds, swayWeight)
        if (props.live2dBodyTranslationEnabled) {
          coreModel.addParameterValueById('ParamBodyAngleX', sway.bodyX)
          coreModel.addParameterValueById('ParamBodyAngleZ', sway.bodyZ)
        }
        coreModel.addParameterValueById('ParamAngleX', sway.headX)
        coreModel.addParameterValueById('ParamAngleY', sway.headY)
        coreModel.addParameterValueById('ParamAngleZ', sway.headZ)
      }
      speechSwayWeight += ((nowSpeaking.value ? 1 : 0) - speechSwayWeight) * Math.min(1, step * 4.5)
      if (speechSwayWeight > 0.002) {
        const mouthNorm = Math.min(1, Math.max(0, Number(mouthOpenSize.value) / 2.2))
        const speech = computeSpeechSwayOffsets(nowSeconds, speechSwayWeight, mouthNorm)
        if (props.live2dBodyTranslationEnabled) {
          coreModel.addParameterValueById('ParamBodyAngleX', speech.bodyX)
          coreModel.addParameterValueById('ParamBodyAngleZ', speech.bodyZ)
        }
        coreModel.addParameterValueById('ParamAngleX', speech.headX)
        coreModel.addParameterValueById('ParamAngleY', speech.headY)
        coreModel.addParameterValueById('ParamAngleZ', speech.headZ)
      }
    }
    internalModel.on('beforeModelUpdate', applyPostPhysicsGaze)

    motionManager.on('motionStart', (group, index) => {
      localCurrentMotion.value = { group, index }
    })

    // Listen for motion finish to restart runtime motion for looping
    motionManager.on('motionFinish', () => {
      const selectedMotionGroup = localStorage.getItem('selected-runtime-motion-group')
      const selectedMotionIndex = localStorage.getItem('selected-runtime-motion-index')

      if (selectedMotionGroup !== null && selectedMotionIndex && live2dIdleAnimationEnabled.value) {
        // Restart the selected runtime motion at once, so the loop has no gap
        console.info('Motion finished, restarting runtime motion:', selectedMotionGroup, selectedMotionIndex)
        // Use requestAnimationFrame to restart on the next frame for smooth transition
        if (restartMotionRafId) cancelAnimationFrame(restartMotionRafId)
        restartMotionRafId = requestAnimationFrame(() => {
          restartMotionRafId = undefined
          currentMotion.value = {
            group: selectedMotionGroup,
            index: Number.parseInt(selectedMotionIndex),
          }
        })
      }
    })

    // Apply all stored parameters to the model
    coreModel.setParameterValueById('ParamAngleX', modelParameters.value.angleX)
    coreModel.setParameterValueById('ParamAngleY', modelParameters.value.angleY)
    coreModel.setParameterValueById('ParamAngleZ', modelParameters.value.angleZ)
    coreModel.setParameterValueById('ParamEyeLOpen', modelParameters.value.leftEyeOpen)
    coreModel.setParameterValueById('ParamEyeROpen', modelParameters.value.rightEyeOpen)
    coreModel.setParameterValueById('ParamEyeSmile', modelParameters.value.leftEyeSmile)
    coreModel.setParameterValueById('ParamBrowLX', modelParameters.value.leftEyebrowLR)
    coreModel.setParameterValueById('ParamBrowRX', modelParameters.value.rightEyebrowLR)
    coreModel.setParameterValueById('ParamBrowLY', modelParameters.value.leftEyebrowY)
    coreModel.setParameterValueById('ParamBrowRY', modelParameters.value.rightEyebrowY)
    coreModel.setParameterValueById('ParamBrowLAngle', modelParameters.value.leftEyebrowAngle)
    coreModel.setParameterValueById('ParamBrowRAngle', modelParameters.value.rightEyebrowAngle)
    coreModel.setParameterValueById('ParamBrowLForm', modelParameters.value.leftEyebrowForm)
    coreModel.setParameterValueById('ParamBrowRForm', modelParameters.value.rightEyebrowForm)
    coreModel.setParameterValueById('ParamMouthOpenY', modelParameters.value.mouthOpen)
    coreModel.setParameterValueById('ParamMouthForm', modelParameters.value.mouthForm)
    coreModel.setParameterValueById('ParamCheek', modelParameters.value.cheek)
    coreModel.setParameterValueById('ParamBodyAngleX', modelParameters.value.bodyAngleX)
    coreModel.setParameterValueById('ParamBodyAngleY', modelParameters.value.bodyAngleY)
    coreModel.setParameterValueById('ParamBodyAngleZ', modelParameters.value.bodyAngleZ)
    coreModel.setParameterValueById('ParamBreath', modelParameters.value.breath)

    // Save SDK manager references so they can be restored if expression is
    // toggled off at runtime.
    savedEyeBlink.value = internalModel.eyeBlink
    savedExpressionManager.value = motionManager.expressionManager

    // --- Expression context initialisation (conditional)
    if (live2dExpressionEnabled.value) {
      // Disable built-in Cubism expression manager — the Root expression context
      // replaces it. The SDK's manager runs after motionManager.update() and
      // would overwrite our final-plugin values every frame.
      if (motionManager.expressionManager) {
        ;(motionManager as any).expressionManager = null
      }
      // Disable SDK eyeBlink — it runs on frames where motionUpdated=false and
      // would conflict with expression eye parameter overrides. Our auto-blink
      // plugin (Force Auto Blink setting) provides the replacement for models
      // without idle-motion blink curves.
      if (internalModel.eyeBlink) {
        ;(internalModel as any).eyeBlink = null
      }
    }

    live2d.setModel(internalModel)
    emits('modelLoaded')
  }
  catch (error) {
    if (isUnmounted || modelSource !== modelSrcRef.value)
      return

    console.error('[Live2D] Failed to load model:', error)
    emits('error', error instanceof Error ? error : new Error(String(error)))
  }
  finally {
    modelLoading.value = false
    componentState.value = 'mounted'
    configureExpressions(model.value?.internalModel)
  }
}

function configureExpressions(internalModel?: PixiLive2DInternalModel) {
  const settings = internalModel?.settings as Cubism4ModelSettings | undefined
  if (!settings) {
    expressionReferences.value = []
    expressionLoader.value = undefined
    return
  }

  expressionReferences.value = (settings.expressions ?? []).map(expression => ({
    name: expression.Name,
    fileName: expression.File,
  }))
  expressionLoader.value = async (filePath: string) => {
    const resolvedUrl: string = settings.resolveURL?.(filePath) ?? filePath
    const response = await fetch(resolvedUrl)
    if (!response.ok)
      throw new Error(`Failed to fetch exp3 file: ${filePath} (${response.status})`)
    return response.text()
  }

  selectExpressionExecutor()
}

/** The Root blends expressions when the expression system is on. Otherwise the SDK manager applies them. */
function selectExpressionExecutor() {
  const sdkManager = savedExpressionManager.value
  live2d.expressions.setExecutor(live2dExpressionEnabled.value
    ? {
        activate: (name) => {
          live2d.expressions.reset()
          return live2d.expressions.activate(name)
        },
        reset: () => {
          live2d.expressions.reset()
          return true
        },
      }
    : {
        activate: name => sdkManager?.setExpression(name) ?? false,
        reset: () => {
          sdkManager?.resetExpression()
          return !!sdkManager
        },
      })
}

async function setMotion(motionName: string, index?: number) {
  // TODO: motion? Not every Live2D model has motion, we do need to help users to set motion
  if (!model.value) {
    console.warn('Cannot set motion: model not loaded')
    return false
  }

  console.info('Setting motion:', motionName, 'index:', index)
  try {
    await model.value.motion(motionName, index, MotionPriority.FORCE)
    console.info('Motion started successfully:', motionName)
    return true
  }
  catch (error) {
    console.error('Failed to start motion:', motionName, error)
    return false
  }
}

const dropShadowColorComputer = ref<HTMLDivElement>()
const dropShadowAnimationId = ref(0)

function updateAmbientLightFilter() {
  if (!screenAmbientLightActive.value)
    return

  screenAmbientLightFilter.value.update({
    environment: screenAmbientLightEnvironment.value,
    // The measurement placed its maps around this rectangle, so the shader has
    // to read them from it rather than from the whole window.
    subject: screenAmbientLightSubject.value,
    mode: screenAmbientLightMode.value,
    strength: screenAmbientLightStrength.value,
    options: screenAmbientLightFilterOptions.value,
  })
}

function updateDropShadow() {
  // The measured screen level only applies while the ambient light is running.
  // Without it the shadow keeps one strength, which is the behavior for a stage
  // that never samples the screen.
  const exposure = screenAmbientLightActive.value
    ? screenAmbientLightEnvironment.value.exposure
    : 0
  dropShadowFilter.value.alpha = dropShadowBaseAlpha * (1 - dropShadowExposureFalloff * exposure)

  if (!dropShadowColorComputer.value)
    return

  const color = getComputedStyle(dropShadowColorComputer.value).backgroundColor
  dropShadowFilter.value.color = Number(formatHex(color)!.replace('#', '0x'))
}

// The filter array is replaced only when the set of filters changes. The
// shadow loop below runs every frame, and a fresh array per frame would make
// Pixi re-evaluate the filter stack for nothing.
function updateFilterStack() {
  if (!model.value)
    return

  syncFilterResolution()

  const filters: Filter[] = []
  if (screenAmbientLightActive.value)
    filters.push(screenAmbientLightFilter.value)
  if (live2dShadowEnabled.value)
    filters.push(dropShadowFilter.value)

  const current = model.value.filters ?? []
  const unchanged = current.length === filters.length
    && current.every((filter, index) => filter === filters[index])
  if (!unchanged)
    model.value.filters = filters
}

function updateModelFilters() {
  updateAmbientLightFilter()
  updateDropShadow()
  updateFilterStack()
}

watch(modelSrcRef, async () => await loadModel(), { immediate: true })
// A WebGL context restore makes Canvas.vue rebuild its whole Pixi application and hand a
// new Application through the same slot without unmounting this component. Re-load the
// model so she lands on the new stage; destroyRenderedModel releases the old model and
// its textures, which still hold the dead renderer's context.
watch(pixiApp, (app) => {
  if (app)
    void loadModel()
})
watch(dark, updateModelFilters, { immediate: true })
watch([model, themeColorsHue], updateModelFilters)
watch([live2dShadowEnabled, screenAmbientLightActive], updateFilterStack)
watch([() => props.width, () => props.height, live2dRenderScale], () => {
  const cubismRenderer = (model.value?.internalModel as any)?.renderer
  if (cubismRenderer?.setClippingMaskBufferSize) {
    const nextMaskSize = resolveClippingMaskBufferSize(props.width, props.height, live2dRenderScale.value)
    if (cubismRenderer._clippingManager?._clippingMaskBufferSize !== nextMaskSize) {
      cubismRenderer.setClippingMaskBufferSize(nextMaskSize)
      if (cubismRenderer.gl)
        cubismRenderer._clippingManager?.setGL?.(cubismRenderer.gl)
      const resizedModel = cubismRenderer.getModel?.() as { getDrawableDynamicFlagVertexPositionsDidChange?: () => boolean } | undefined
      if (resizedModel && 'getDrawableDynamicFlagVertexPositionsDidChange' in resizedModel)
        paintClippingMasksEveryFrame(resizedModel)
    }
  }
  syncFilterResolution()
  // Re-assign so Pixi rebuilds the filter stack against the new resolution.
  if (model.value)
    model.value.filters = [...(model.value.filters ?? [])]
})
watch(
  [
    screenAmbientLightActive,
    screenAmbientLightFilterOptions,
    screenAmbientLightEnvironment,
    screenAmbientLightMode,
    screenAmbientLightStrength,
  ],
  updateModelFilters,
)

// TODO: This is hacky!
// The theme hue animates, so the shadow color follows it once per frame. Only
// the shadow color belongs here. The ambient-light uniforms update on change,
// and the light maps would otherwise upload on every frame.
function updateDropShadowFilterLoop() {
  const now = performance.now()
  if (now - lastShadowUpdateAt >= 100) {
    lastShadowUpdateAt = now
    updateDropShadow()
  }
  if (effectivelyPaused.value || !live2dShadowEnabled.value || !props.themeColorsHueDynamic) {
    dropShadowAnimationId.value = 0
    return
  }

  dropShadowAnimationId.value = requestAnimationFrame(updateDropShadowFilterLoop)
}

watch([themeColorsHueDynamic, live2dShadowEnabled, effectivelyPaused], ([dynamic, shadowEnabled, hiddenOrPaused]) => {
  if (dynamic && shadowEnabled && !hiddenOrPaused) {
    if (!dropShadowAnimationId.value)
      dropShadowAnimationId.value = requestAnimationFrame(updateDropShadowFilterLoop)
  }
  else {
    cancelAnimationFrame(dropShadowAnimationId.value)
    dropShadowAnimationId.value = 0
  }
}, { immediate: true })

watch(currentMotion, value => setMotion(value.group, value.index))
watch(effectivelyPaused, (value) => {
  if (value) {
    if (dropShadowAnimationId.value) {
      cancelAnimationFrame(dropShadowAnimationId.value)
      dropShadowAnimationId.value = undefined
    }
    pixiApp.value?.stop()
  }
  else {
    pixiApp.value?.start()
    // The first ticker tick is a whole frame away and the stage is already on screen again, so
    // paint the kept-alive buffer right now instead of waiting for the ticker to come around.
    try {
      pixiApp.value?.render()
    }
    catch {}
    if (props.live2dShadowEnabled && props.themeColorsHueDynamic && !dropShadowAnimationId.value) {
      dropShadowAnimationId.value = requestAnimationFrame(updateDropShadowFilterLoop)
    }
  }
})

// Watch and apply model parameters
watch(() => modelParameters.value.angleX, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamAngleX', value)
  }
})

watch(() => modelParameters.value.angleY, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamAngleY', value)
  }
})

watch(() => modelParameters.value.angleZ, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamAngleZ', value)
  }
})

watch(() => modelParameters.value.leftEyeOpen, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamEyeLOpen', value)
  }
})

watch(() => modelParameters.value.rightEyeOpen, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamEyeROpen', value)
  }
})

watch(() => modelParameters.value.mouthOpen, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamMouthOpenY', value)
  }
})

watch(() => modelParameters.value.mouthForm, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamMouthForm', value)
  }
})

watch(() => modelParameters.value.cheek, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamCheek', value)
  }
})

watch(() => modelParameters.value.bodyAngleX, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBodyAngleX', value)
  }
})

watch(() => modelParameters.value.bodyAngleY, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBodyAngleY', value)
  }
})

watch(() => modelParameters.value.bodyAngleZ, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBodyAngleZ', value)
  }
})

watch(() => modelParameters.value.breath, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBreath', value)
  }
})

// Watch eyebrow parameters
watch(() => modelParameters.value.leftEyebrowLR, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowLX', value)
  }
})

watch(() => modelParameters.value.rightEyebrowLR, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowRX', value)
  }
})

watch(() => modelParameters.value.leftEyebrowY, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowLY', value)
  }
})

watch(() => modelParameters.value.rightEyebrowY, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowRY', value)
  }
})

watch(() => modelParameters.value.leftEyebrowAngle, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowLAngle', value)
  }
})

watch(() => modelParameters.value.rightEyebrowAngle, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowRAngle', value)
  }
})

watch(() => modelParameters.value.leftEyebrowForm, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowLForm', value)
  }
})

watch(() => modelParameters.value.rightEyebrowForm, (value) => {
  if (model.value) {
    const internalModel = model.value.internalModel
    internalModel.coreModel.setParameterValueById('ParamBrowRForm', value)
  }
})

// Watch for idle animation setting changes and stop motions if disabled
watch(live2dIdleAnimationEnabled, (enabled) => {
  if (!enabled && model.value) {
    const internalModel = model.value.internalModel
    if (internalModel?.motionManager) {
      internalModel.motionManager.stopAllMotions()
    }
  }
})

// Watch for expression system toggle — nullify/restore SDK managers at runtime
watch(live2dExpressionEnabled, (enabled) => {
  if (!model.value)
    return
  const im = model.value.internalModel
  const mm = im.motionManager
  if (enabled) {
    if (mm.expressionManager) {
      (mm as any).expressionManager = null
    }
    if (im.eyeBlink) {
      (im as any).eyeBlink = null
    }

    configureExpressions(im)
  }
  else {
    mm.expressionManager = savedExpressionManager.value
    im.eyeBlink = savedEyeBlink.value
    live2d.expressions.reset()
    selectExpressionExecutor()
  }
})

/**
 * Clamps a normalized focus component to the [-1, 1] range the focus controller expects.
 */
function clampFocusComponent(value: number) {
  return Math.min(1, Math.max(-1, value))
}

/**
 * Sets the target of the Pixi focus controller.
 *
 * Pixi keeps the last target and adds it to the head, body, and eye angles on
 * every frame. Without a reset, the model stays turned after tracking stops,
 * and the turn also adds to a MAGIC pose. The neutral target therefore has to
 * be set directly through `focusController.focus(0, 0)`.
 *
 * `Live2DModel.focus()` is intentionally not used for the follow mode: it
 * projects the point onto the unit circle with `atan2`, so the magnitude of the
 * target is always 1 and the direction is taken from the model's local canvas
 * origin instead of from the point the cursor is over. The stage shows the
 * character zoomed in, which means the visible canvas only ever covers a small
 * off-center part of the model's local canvas: the projected target barely
 * moves vertically and snaps to full sideways strength near the middle. Mapping
 * the cursor proportionally around the canvas centre keeps the head and the
 * eyes tracking the pointer, which is what the setting promises.
 */
function updateFocusTarget() {
  const current = model.value
  if (!current)
    return

  const mode = resolveLive2DFocusTargetMode({
    eyeTracking: props.eyeTracking,
    sourceActive: props.eyeFocusSourceActive,
    idleEyeFocus: props.live2dForceIdleEyeAnimation,
  })
  if (mode === 'follow') {
    // `focusAt` is in canvas-internal pixels (the eye-focus mapping multiplies the
    // viewport position by the render scale), so the canvas size is scaled to match.
    const renderScale = live2dRenderScale.value || 1
    const canvasWidth = Math.max(props.width * renderScale, 1)
    const canvasHeight = Math.max(props.height * renderScale, 1)
    const targetX = clampFocusComponent((focusAt.value.x / canvasWidth) * 2 - 1)
    const targetY = clampFocusComponent(1 - (focusAt.value.y / canvasHeight) * 2)
    current.internalModel.focusController.focus(targetX, targetY)
  }
  else if (mode === 'center') {
    current.internalModel.focusController.focus(0, 0)
  }
}

watch([model, focusAt, live2dEyeTrackingEnabled, live2dEyeFocusSourceActive, live2dForceIdleEyeAnimation], updateFocusTarget)

/**
 * The focus target that biases a manual pose in the current frame.
 *
 * A devtools window that owns the model exclusively drives the pose by hand,
 * so the bias stays off for it.
 */
// A devtools window that takes exclusive control gets the joystick pose without a fading cursor bias.
watch(manualExclusiveOwnerId, (owner) => {
  if (owner !== null)
    manualFocusBias.reset()
})

function focusBiasTarget(): Live2DFocusTarget | undefined {
  const current = model.value
  if (!current || !props.focusBias || !props.eyeFocusSourceActive || manualExclusiveOwnerId.value !== null)
    return undefined

  const internalModel = current.internalModel
  const point = current.toModelPosition(new Point(focusAt.value.x, focusAt.value.y))
  return live2DFocusTargetFromModelPoint(point, {
    width: internalModel.originalWidth,
    height: internalModel.originalHeight,
  })
}

// The count has already been written on each touch; this covers the one case where the
// browser is asked to drop the in-memory store before it ever reaches disk.
onMounted(() => {
  if (typeof window === 'undefined')
    return
  const syncDocumentVisibility = () => {
    isDocumentHidden.value = typeof document !== 'undefined' ? document.hidden : false
  }
  syncDocumentVisibility()
  document.addEventListener('visibilitychange', syncDocumentVisibility)
  window.addEventListener('pagehide', saveLedger)
  lifecycleCleanups.push(() => {
    document.removeEventListener('visibilitychange', syncDocumentVisibility)
    window.removeEventListener('pagehide', saveLedger)
  })
})
onMounted(() => {
  const removeListener = listenBeatSyncBeatSignal(() => beatSync.scheduleBeat())
  lifecycleCleanups.push(removeListener)
})

onMounted(async () => {
  updateModelFilters()
})

onUnmounted(() => {
  isUnmounted = true
  if (selectedMotionTimer) {
    clearTimeout(selectedMotionTimer)
    selectedMotionTimer = undefined
  }
  if (restartMotionRafId) {
    cancelAnimationFrame(restartMotionRafId)
    restartMotionRafId = undefined
  }
  if (dropShadowAnimationId.value) {
    cancelAnimationFrame(dropShadowAnimationId.value)
    dropShadowAnimationId.value = 0
  }
  while (lifecycleCleanups.length) {
    try { lifecycleCleanups.pop()?.() } catch {}
  }
  resizeAnimation?.pause()
  disposeShouldUpdateView?.()
  expressionReferences.value = []
  expressionLoader.value = undefined

  // Destroying a display object does not destroy its filters, and each mount
  // creates its own pair, so the light-map textures and the blur pass would
  // stay on the GPU for every renderer switch. The stack comes off the model
  // first so that nothing can reference a destroyed filter.
  if (model.value)
    model.value.filters = []
  screenAmbientLightFilter.value.destroy()
  dropShadowFilter.value.destroy()

  // The model registers on the global `Ticker.shared` when it is built, and only
  // `destroy()` removes it. Without this, each stage remount leaves the old model
  // updating every frame and holding its Cubism memory. This component unmounts
  // before the canvas, so the stage still exists here.
  destroyRenderedModel()
})

/**
 * Finds the part of the character under a point of the Pixi stage.
 *
 * Hit areas of the author come first. Most models have none, so the head box
 * of the head tracker and the meshes of the visible drawables are the fallback.
 *
 * A hit area is a drawable that the author draws with a transparent texture,
 * so it is tested by its mesh and never counts as a painted part.
 */
function touchAt(stagePoint: { x: number, y: number }): Omit<Live2DTouch, 'gesture'> | undefined {
  const current = model.value
  if (!current)
    return undefined

  const internalModel = current.internalModel
  const coreModel = internalModel.coreModel
  const point = current.toModelPosition(new Point(stagePoint.x, stagePoint.y))

  function insideMesh(index: number) {
    // The box is a cheap first test. The mesh decides, so the empty space inside the box does not count.
    const bounds = internalModel.getDrawableBounds(index)
    if (point.x < bounds.x || point.x > bounds.x + bounds.width || point.y < bounds.y || point.y > bounds.y + bounds.height)
      return false
    return isPointInLive2DMesh(point, internalModel.getDrawableVertices(index), coreModel.getDrawableVertexIndices(index))
  }

  const hitAreas = Object.values(internalModel.hitAreas)
  const hitAreaIndices = new Set(hitAreas.map(area => area.index))
  const headRect = headTracker.bounds(internalModel)
  const insideHead = !!headRect
    && point.x >= headRect.x && point.x <= headRect.x + headRect.width
    && point.y >= headRect.y && point.y <= headRect.y + headRect.height
  let insideDrawable = false
  // Where inside her the finger landed: the first thing that reads as a zone wins, and later
  // (more specifically drawn) parts override it.
  const underPointer: Array<string | undefined> = []
  const drawableCount = coreModel.getDrawableCount()
  for (let index = 0; index < drawableCount; index += 1) {
    if (hitAreaIndices.has(index) || !coreModel.getDrawableDynamicFlagIsVisible(index) || coreModel.getDrawableOpacity(index) <= 0)
      continue
    if (!insideMesh(index))
      continue
    insideDrawable = true
    underPointer.push(partNameOfDrawable(coreModel, index))
  }
  // Her parts are all called Part12/Part46: names cannot say what was touched, so fall back to
  // where on the canvas the finger landed. The name lookup still wins when a model does name parts.
  // Screen space is the honest measure here: the model's own coordinates are scaled and offset by
  // the fit, and the story we want is "which part of her body on screen did the finger hit".
  const drawn = current.getBounds()
  const fromTop = drawn.height > 0 ? (stagePoint.y - drawn.y) / drawn.height : 0.5
  const zone = zoneFromDrawableParts(underPointer) ?? zoneFromHeight(fromTop)

  const region = resolveLive2DTouchRegion({
    hitAreaNames: hitAreas.filter(area => insideMesh(area.index)).map(area => area.name),
    insideHead,
    insideDrawable,
  })
  // A touch has to land on her, not on the empty box around her. The head hit area is a
  // generous rectangle, so without this a click beside her ear still read as "you patted my head".
  if (!region || !insideDrawable)
    return undefined

  return {
    region,
    side: Math.min(1, Math.max(-1, point.x / internalModel.originalWidth * 2 - 1)),
    zone,
  }
}


/**
 * The author name of the part a drawable belongs to.
 *
 * Cubism keeps the mapping in the raw core arrays (drawable → parent part index → part id), and
 * the wrapper exposes no name lookup, so this reads the arrays directly and returns undefined
 * rather than guessing when the shape is not what we expect.
 */
function partNameOfDrawable(coreModel: unknown, index: number): string | undefined {
  const raw = (coreModel as { _model?: { drawables?: { parentPartIndices?: ArrayLike<number> }, parts?: { ids?: string[] } } })._model
  const parent = raw?.drawables?.parentPartIndices?.[index]
  if (typeof parent !== 'number' || parent < 0)
    return undefined
  return raw?.parts?.ids?.[parent]
}
/**
 * Plays the procedural reaction of the model to one touch, at once.
 *
 * The reaction plugin samples with the motion clock, `ctx.now`, which comes
 * from `Live2DModel.elapsedTime`. That clock falls behind `performance.now()`
 * whenever the Pixi ticker clamps a long frame, for example after the tab was
 * hidden. The trigger uses the same clock as the samples, so the reaction
 * starts on the next frame and not after the drift.
 */
/** She has been spun around: one short wobble, then back to whatever she was doing. */
/** Play a named expression (they are Chinese names in this model: 圈圈眼, 黑脸, …). */
function express(name: string) {
  try {
    const ok = live2d.expressions.activate(name)
    console.info(`[pet] expression ${name} -> ${ok ? 'ok' : 'not found'}`)
    return ok
  }
  catch {
    return false
  }
}

function dizzy() {
  console.info('[touch] dizzy — too many circles around her head')
  const current = model.value
  if (!current)
    return
  void current.motion('Awkward', 0, MotionPriority.FORCE).catch(() => {})
}

function react(touch: Live2DTouch) {
  const zone = touch.zone as TouchZone | undefined
  let tolerance: number | undefined
  let overTolerance = false
  if (zone) {
    const entry = touchLedger[zone] ?? { total: 0, today: 0 }
    tolerance = touchTolerance(zone, entry, Date.now())
    overTolerance = entry.total >= tolerance
    touchLedger = { ...touchLedger, [zone]: recordTouch(entry, Date.now()) }
    saveLedger()
  }
  // Part names are model-specific: this line is how a new model's zones get checked.
  console.info('[touch]', touch.gesture, touch.region, touch.zone ?? 'no-zone', `tolerance=${tolerance ?? '-'}`, overTolerance ? 'over' : 'ok', zone ? `total=${touchLedger[zone]?.total ?? 0}` : '')
  if (model.value)
    touchReaction.trigger(touch, lastUpdateTime.value)
}

/** Plays the touch motion group of the model, for example `TapBody`, when the model has one. */
function playTouchMotion(region: Live2DTouch['region']) {
  const current = model.value
  if (!current)
    return

  const group = findLive2DTouchMotionGroup(Object.keys(current.internalModel.motionManager.definitions), region)
  if (group)
    void current.motion(group, undefined, MotionPriority.NORMAL)
}

function listMotionGroups() {
  return availableMotions.value
}

/**
 * The head's box in the space the stage draws in, or `undefined` while no model
 * is loaded.
 *
 * The model owns where its head is; a consumer that draws beside the character
 * reads this rather than reaching into the internal model itself.
 */
function headAnchor() {
  const current = model.value
  if (!current)
    return undefined

  const internalModel = current.internalModel

  // Pixi refreshes a local transform while it renders. A caller running ahead of
  // the render would otherwise place against the previous scale and position,
  // which is visible on the frame a resize or a fit lands on.
  current.transform.updateLocalTransform()

  const headRect = headTracker.bounds(internalModel)
  if (!headRect)
    return undefined

  return live2DCanvasRectToParent(
    headRect,
    internalModel.localTransform,
    current.transform.localTransform,
  )
}

defineExpose({
  setMotion,
  listMotionGroups,
  modelNormalizeParams,
  initialModelHeight,
  initialModelWidth,
  headAnchor,
  touchAt,
  react,
  dizzy,
  express,
  playTouchMotion,
})

import.meta.hot?.dispose(() => {
  console.warn('[Dev] Reload on HMR dispose is active for this component. Performing a full reload.')
  window.location.reload()
})
</script>

<template>
  <Live2DExpression
    v-for="expression in expressionReferences"
    :key="expression.name"
    :name="expression.name"
    :file-name="expression.fileName"
    :load="expressionLoader!"
  />
  <div ref="dropShadowColorComputer" hidden bg="primary-400 dark:primary-500" />
  <slot />
</template>
