<script setup lang="ts">
import { Application } from '@pixi/app'
import { BatchRenderer, Texture } from '@pixi/core'
import { extensions } from '@pixi/extensions'
import { Sprite } from '@pixi/sprite'
import { Ticker, TickerPlugin } from '@pixi/ticker'
import { coverRect } from '@proj-airi/stage-shared'
import { Live2DModel } from 'pixi-live2d-display/cubism4'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

const props = withDefaults(defineProps<{
  width: number
  height: number
  /**
   * Scene painted behind the model, inside this canvas rather than under it, so one
   * readback answers for the whole stage.
   */
  backgroundUrl?: string | null
  resolution?: number
  maxFps?: number
  paused?: boolean
  preserveDrawingBuffer?: boolean
}>(), {
  resolution: 1,
  maxFps: 60,
  paused: false,
  preserveDrawingBuffer: false,
})

const emit = defineEmits<{
  error: [error: Error]
  contextRestored: []
}>()

const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

const containerRef = ref<HTMLDivElement>()
const isPixiCanvasReady = ref(false)
const pixiApp = shallowRef<Application>()
const pixiAppCanvas = ref<HTMLCanvasElement>()
const isDocumentHidden = ref(typeof document !== 'undefined' ? document.hidden : false)
const effectivelyPaused = computed(() => Boolean(props.paused || isDocumentHidden.value))

function syncTickerPausedState(app = pixiApp.value) {
  if (!app)
    return
  if (effectivelyPaused.value)
    app.ticker.stop()
  else
    app.ticker.start()
}

function resolveMaxFps(limit?: number) {
  if (!limit || limit <= 0)
    return 0

  const rounded = Math.max(1, Math.round(limit))
  // Pixi's ticker drops a frame whenever rAF fires even 0.1ms below 1000/maxFPS, causing
  // 55fps stutter on 60Hz/240Hz vsync boundaries. A 4% headroom avoids false drops while
  // still capping high-refresh monitors (e.g. 240Hz -> 60fps).
  return rounded >= 45 ? Math.round(rounded * 1.04 * 10) / 10 : rounded
}

/** Draws a frame the way the ticker does, so every caller shares one error path. */
let renderStage: (() => void) | undefined

function installRenderGuard(app: Application) {
  const guardedRender = () => {
    try {
      app.render()
    }
    catch (error) {
      const gl = (app.renderer as unknown as { gl?: WebGLRenderingContext }).gl
      if (gl?.isContextLost?.()) {
        // The context is gone; the webglcontextrestored listener rebuilds the stage.
        // Stopping the ticker here is the old "one error freezes her forever" path.
        console.warn('[Live2D] render failed because the WebGL context is lost')
        return
      }
      console.error('[Live2D] Pixi render error.', error)
      app.ticker.stop()
      emit('error', error instanceof Error ? error : new Error(String(error)))
    }
  }

  app.ticker.remove(app.render, app)
  app.ticker.add(guardedRender)
  app.ticker.maxFPS = resolveMaxFps(props.maxFps)
  renderStage = guardedRender
}

async function initLive2DPixiStage(parent: HTMLDivElement) {
  componentState.value = 'loading'
  isPixiCanvasReady.value = false

  // https://guansss.github.io/pixi-live2d-display/#package-importing
  Live2DModel.registerTicker(Ticker)
  extensions.add(TickerPlugin)
  // The Live2D model draws through its own pipeline, so nothing here needed the batch
  // renderer until the scene arrived as a sprite. Without it a sprite reaches a batch
  // system that was never installed.
  extensions.add(BatchRenderer)
  // We handle the interactions (e.g., mouse-based focusing at) manually
  // extensions.add(InteractionManager)

  pixiApp.value = new Application({
    width: props.width * props.resolution,
    height: props.height * props.resolution,
    backgroundAlpha: 0,
    preserveDrawingBuffer: props.preserveDrawingBuffer,
    autoDensity: false,
    resolution: 1,
  })

  installRenderGuard(pixiApp.value)
  syncTickerPausedState(pixiApp.value)
  ;(globalThis as any).__pixiApp = pixiApp.value
  pixiApp.value.stage.scale.set(props.resolution)
  // Children take their layer from zIndex. Equal values keep the order they were
  // added in, so the background and the model keep their places.
  pixiApp.value.stage.sortableChildren = true

  pixiAppCanvas.value = pixiApp.value.view

  // A GPU process exit or a driver reset takes the WebGL context with it. preventDefault is
  // the browser's precondition for offering a restore, and Pixi v7 does not rebuild its GPU
  // resources on its own — so on restore the whole Application is rebuilt below, and the
  // model re-loads onto the new stage (Model.vue watches the application it receives).
  const app = pixiApp.value
  const canvas = pixiAppCanvas.value
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault()
    console.warn('[Live2D] WebGL context lost; waiting for restore')
    app.ticker?.stop()
  }, false)
  canvas.addEventListener('webglcontextrestored', () => {
    // A stale canvas may report a restore after the stage was rebuilt; only the canvas of
    // the current application may trigger a rebuild.
    if (pixiApp.value !== app)
      return
    console.warn('[Live2D] WebGL context restored; rebuilding Pixi stage')
    void rebuildPixiStage()
  }, false)

  // Set CSS styles to make canvas responsive to container
  pixiAppCanvas.value.style.width = '100%'
  pixiAppCanvas.value.style.height = '100%'
  pixiAppCanvas.value.style.objectFit = 'cover'
  pixiAppCanvas.value.style.display = 'block'

  parent.appendChild(pixiApp.value.view)

  isPixiCanvasReady.value = true
  componentState.value = 'mounted'

  await syncBackground()
}

// A stage first mounted inside a hidden column or a hidden window measures 0x0. A PIXI
// application born at that size keeps a degenerate drawing buffer, and the model fitted
// against it stays flat even after the box grows — the canvas only recovers on a manual
// resize. So initialization waits for the first real measurement instead of running at
// mount; the size watcher below calls this again once the stage is actually visible.
let initStarted = false
async function ensurePixiStage() {
  if (initStarted || !containerRef.value)
    return
  if (!(props.width > 0 && props.height > 0))
    return
  initStarted = true
  try {
    await initLive2DPixiStage(containerRef.value)
  }
  catch (error) {
    initStarted = false
    console.error('[Live2D] Failed to initialize Pixi stage.', error)
    emit('error', error instanceof Error ? error : new Error(String(error)))
  }
}

let isRebuilding = false
/**
 * Rebuilds the whole Pixi application after a WebGL context restore.
 *
 * Pixi v7 cannot re-upload its GPU resources into a fresh context, so the application is
 * torn down and created again. The slot does not unmount across the rebuild (the ready
 * flag drops and rises inside one tick), so Model.vue re-loads by watching the
 * application it receives through the slot. `contextRestored` announces the new stage
 * to parents.
 */
async function rebuildPixiStage() {
  if (isRebuilding)
    return
  const parent = containerRef.value
  if (!parent || !pixiApp.value)
    return
  isRebuilding = true
  try {
    const oldCanvas = pixiAppCanvas.value
    try {
      backgroundSprite.value?.destroy({ baseTexture: true, texture: true })
      backgroundSprite.value = undefined
      pixiApp.value.destroy()
    }
    catch (error) {
      console.warn('[Live2D] teardown before rebuild failed', error)
    }
    // Application.destroy leaves the view in the DOM; drop it so the rebuilt stage does
    // not stack over the dead canvas.
    oldCanvas?.remove()
    pixiApp.value = undefined
    pixiAppCanvas.value = undefined
    renderStage = undefined
    isPixiCanvasReady.value = false

    if (props.width > 0 && props.height > 0) {
      initStarted = true
      await initLive2DPixiStage(parent)
    }
    else {
      // A zero-sized stage cannot allocate a drawing buffer; the size watcher rebuilds
      // on the next real measurement.
      initStarted = false
    }
    emit('contextRestored')
  }
  catch (error) {
    initStarted = false
    console.error('[Live2D] Failed to rebuild Pixi stage.', error)
    emit('error', error instanceof Error ? error : new Error(String(error)))
  }
  finally {
    isRebuilding = false
  }
}

const backgroundSprite = shallowRef<Sprite>()

/** Fits the scene over the stage, matching the `cover` framing it had as a CSS layer. */
function layoutBackground() {
  const sprite = backgroundSprite.value
  if (!sprite || !props.width || !props.height)
    return

  const rect = coverRect({ width: props.width, height: props.height }, sprite.texture)
  sprite.x = rect.x
  sprite.y = rect.y
  sprite.width = rect.width
  sprite.height = rect.height
}

// Pixi keys its texture cache on the URL, so Texture.fromURL hands the same instance to
// every caller. Decoding here gives each sync a texture of its own, which is what lets
// the release below be unconditional.
async function loadBackgroundTexture(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()

  return Texture.from(image)
}

async function syncBackground() {
  const current = pixiApp.value
  if (!current)
    return

  const url = props.backgroundUrl
  if (!url) {
    if (backgroundSprite.value) {
      current.stage.removeChild(backgroundSprite.value)
      backgroundSprite.value.destroy({ baseTexture: true, texture: true })
      backgroundSprite.value = undefined
    }
    return
  }

  // A scene that cannot decode leaves the stage as it is. Letting it throw would reach
  // the stage error surface and take a working model down with it.
  let texture: Texture
  try {
    texture = await loadBackgroundTexture(url)
  }
  catch {
    return
  }

  // A later scene wins, and so does a later app: both the source and the stage can be
  // replaced while the texture loads.
  if (props.backgroundUrl !== url || pixiApp.value !== current) {
    texture.destroy(true)
    return
  }

  if (backgroundSprite.value) {
    const previous = backgroundSprite.value.texture
    backgroundSprite.value.texture = texture
    previous.destroy(true)
  }
  else {
    const sprite = new Sprite(texture)
    backgroundSprite.value = sprite
    // Index 0 keeps it under the model, wherever the model lands in the stage.
    current.stage.addChildAt(sprite, 0)
  }

  layoutBackground()
}

function handleResize() {
  // First real measurement after a hidden mount: build the stage now, at the right size.
  void ensurePixiStage()
  if (pixiApp.value) {
    // Update the internal rendering resolution
    pixiApp.value.renderer.resize(props.width * props.resolution, props.height * props.resolution)
    pixiApp.value.stage.scale.set(props.resolution)
  }

  layoutBackground()

  // The compositor takes whatever the drawing buffer holds when the frame paints, and
  // resizing it reallocates it empty. The ticker repaints only on its next frame, which
  // `settings/live2d/max-fps` makes it skip, so the resized frame is drawn here instead.
  renderStage?.()

  // The CSS styles handle the display size, so we don't need to manually set view dimensions
}

// The model reads the same size change through its own watcher, and a child flushes after
// its parent. Running after the flush draws it where the new size puts it.
watch([() => props.width, () => props.height, () => props.resolution], handleResize, { flush: 'post' })
watch(() => props.backgroundUrl, () => void syncBackground())
watch(() => props.maxFps, (limit) => {
  if (pixiApp.value)
    pixiApp.value.ticker.maxFPS = resolveMaxFps(limit)
})
watch(effectivelyPaused, () => {
  syncTickerPausedState()
}, { immediate: true })

const syncDocumentVisibility = () => {
  isDocumentHidden.value = typeof document !== 'undefined' ? document.hidden : false
}

onMounted(() => {
  syncDocumentVisibility()
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', syncDocumentVisibility)
  // Initializes only if the box already has a size; otherwise the size watcher builds it
  // on the first non-zero measurement (see ensurePixiStage).
  void ensurePixiStage()
})
onUnmounted(() => {
  if (typeof document !== 'undefined')
    document.removeEventListener('visibilitychange', syncDocumentVisibility)
  // Destroying the application detaches its children without freeing them, so the
  // scene texture is released before the stage it hangs from disappears.
  backgroundSprite.value?.destroy({ baseTexture: true, texture: true })
  backgroundSprite.value = undefined
  const app = pixiApp.value
  app?.destroy(true)
  if ((globalThis as any).__pixiApp === app)
    (globalThis as any).__pixiApp = undefined
  pixiApp.value = undefined
  renderStage = undefined
})

async function captureFrame() {
  const frame = new Promise<Blob | null>((resolve) => {
    if (!pixiAppCanvas.value || !pixiApp.value)
      return resolve(null)

    try {
      pixiApp.value.render()
    }
    catch (error) {
      console.error('[Live2D] Pixi render error during capture.', error)
      emit('error', error instanceof Error ? error : new Error(String(error)))
      return resolve(null)
    }

    pixiAppCanvas.value.toBlob(resolve)
  })

  return frame
}

function canvasElement() {
  return pixiAppCanvas.value
}

defineExpose({
  captureFrame,
  canvasElement,
})

import.meta.hot?.dispose(() => {
  console.warn('[Dev] Reload on HMR dispose is active for this component. Performing a full reload.')
  window.location.reload()
})
</script>

<template>
  <div
    ref="containerRef"
    class="w-full"
    :style="{ height: `${props.height}px` }"
  >
    <slot v-if="isPixiCanvasReady" :app="pixiApp" />
  </div>
</template>
