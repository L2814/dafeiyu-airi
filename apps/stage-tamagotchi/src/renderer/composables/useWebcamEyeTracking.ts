import type { GazeSmoothingState } from './eye-tracking-math'
import { onScopeDispose, ref, watch } from 'vue'
import { getBrainBase } from '../utils/brainClient'
import {
  computeBlendshapeGaze,
  computeFaceAnchor,
  computeIrisGaze,
  createGazeSmoothingState,
  fuseGaze,
  mapGazeToCursor,
  resolveGazeTargetRect,
  smoothGaze,
} from './eye-tracking-math'

interface MediaPipeLandmark {
  x: number
  y: number
  z: number
}

interface MediaPipeBlendshapeCategory {
  categoryName: string
  score: number
}

interface MediaPipeFaceLandmarkerResult {
  faceLandmarks?: MediaPipeLandmark[][]
  faceBlendshapes?: Array<{ categories: MediaPipeBlendshapeCategory[] }>
}

interface MediaPipeFaceLandmarker {
  detectForVideo: (video: HTMLVideoElement, timestamp: number) => MediaPipeFaceLandmarkerResult
  close?: () => void
}

interface MediaPipeFaceLandmarkerOptions {
  baseOptions: { modelAssetPath: string, delegate: 'GPU' | 'CPU' }
  runningMode: 'VIDEO'
  numFaces: number
  outputFaceBlendshapes: boolean
}

interface MediaPipeVisionModule {
  FilesetResolver: { forVisionTasks: (basePath: string) => Promise<unknown> }
  FaceLandmarker: {
    createFromOptions: (fileset: unknown, options: MediaPipeFaceLandmarkerOptions) => Promise<MediaPipeFaceLandmarker>
  }
}

const MODEL_FILE = 'face_landmarker.task'
const VISION_BUNDLE_FILE = 'vision_bundle.mjs'

// The landmarker needs iris landmarks, so a shorter face mesh means no usable face.
const MIN_LANDMARK_COUNT = 478

// 66 ms keeps the loop under the 15 fps budget and leaves room for a slow frame.
const FRAME_INTERVAL_MS = 66

// A face that stays lost this long drops the gaze target so the stage falls back to the pointer.
const NO_FACE_GRACE_MS = 1_500

// The face anchor moves with the head, which is slower than the eyes.
const ANCHOR_SMOOTHING = {
  deadzone: 0.004,
  minAlpha: 0.08,
  maxAlpha: 0.4,
  speedForMaxAlpha: 1.2,
}

function mediapipeBase(): string {
  return `${getBrainBase().replace(/\/+$/, '')}/models/_sdk/mediapipe`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface WebcamEyeTrackingOptions {
  /**
   * Whether the stage that shows the gaze is on screen.
   *
   * The camera closes at once when this turns false. It reopens only when this turns true
   * again and the page is visible.
   */
  active?: () => boolean
}

/**
 * Camera driven eye tracking for the live stage.
 *
 * MediaPipe FaceLandmarker runs on the local brain server, so the renderer bundle stays small.
 * The landmarker measures the iris inside both eye openings and the eye look blendshapes, then
 * the pure math in `eye-tracking-math` fuses, smooths and maps the result to a client position
 * that the Live2D eye focus reads.
 *
 * The camera stream opens only while tracking is on, the stage is active and the page is visible.
 */
export function useWebcamEyeTracking(options: WebcamEyeTrackingOptions = {}) {
  const trackingEnabled = ref(false)
  const trackingStatus = ref<'idle' | 'starting' | 'eye' | 'error'>('idle')
  const trackingNote = ref('未开启摄像头追踪')
  const gazeCursorPosition = ref<{ x: number, y: number } | null>(null)
  const normalizedFace = ref<{ x: number, y: number }>({ x: 0.5, y: 0.45 })
  const gazeVector = ref<{ x: number, y: number }>({ x: 0, y: 0 })

  let stream: MediaStream | null = null
  let videoEl: HTMLVideoElement | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let landmarker: MediaPipeFaceLandmarker | null = null
  let gazeSmoothing: GazeSmoothingState = createGazeSmoothingState()
  let anchorSmoothing: GazeSmoothingState = createGazeSmoothingState()
  let lastFrameAt = 0
  let lastFaceAt = 0
  // True while a running session has its camera closed because the page is hidden or the stage
  // is off screen. The user toggle stays on, so the camera reopens when the stage returns.
  let paused = false
  // Increments on every start and stop, so a late async step can tell it is stale.
  let session = 0

  function canTrack(): boolean {
    const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
    return visible && (options.active?.() ?? true)
  }

  function stopLoop() {
    if (!timer)
      return
    clearTimeout(timer)
    timer = null
  }

  function releaseCamera() {
    stream?.getTracks().forEach(track => track.stop())
    stream = null
    if (videoEl) {
      videoEl.pause()
      videoEl.srcObject = null
      videoEl = null
    }
  }

  function resetGaze() {
    gazeSmoothing = createGazeSmoothingState()
    anchorSmoothing = createGazeSmoothingState()
    lastFrameAt = 0
    lastFaceAt = 0
    gazeCursorPosition.value = null
    gazeVector.value = { x: 0, y: 0 }
    normalizedFace.value = { x: 0.5, y: 0.45 }
  }

  function schedule() {
    if (timer || !trackingEnabled.value || paused)
      return
    timer = setTimeout(() => {
      timer = null
      void step()
    }, FRAME_INTERVAL_MS)
  }

  // The rendered model canvas rect inside the stage marker. The outer container includes
  // padding and the wrapper can be transformed, so the canvas rect is the only correct target
  // for the picture-in-picture stage. When no canvas is drawn, return null and fall back to the
  // viewport mapping instead of using the outer container rect.
  function stageRect() {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function')
      return null
    const stage = document.querySelector<HTMLElement>('[data-eye-tracking-stage]')
    const rect = resolveGazeTargetRect(stage)
    if (!rect)
      return null
    return rect
  }

  function pushFace(points: readonly MediaPipeLandmark[], blendshapes: readonly MediaPipeBlendshapeCategory[]) {
    const now = performance.now()
    const dtSeconds = lastFrameAt > 0 ? Math.min(0.5, Math.max(1 / 120, (now - lastFrameAt) / 1000)) : FRAME_INTERVAL_MS / 1000
    lastFrameAt = now

    const gaze = fuseGaze(computeIrisGaze(points), computeBlendshapeGaze(blendshapes))
    gazeSmoothing = smoothGaze(gazeSmoothing, gaze, dtSeconds)

    const anchor = computeFaceAnchor(points)
    if (!anchor)
      return
    anchorSmoothing = smoothGaze(anchorSmoothing, anchor, dtSeconds, ANCHOR_SMOOTHING)

    const cursor = mapGazeToCursor({
      anchor: { x: anchorSmoothing.x, y: anchorSmoothing.y },
      gaze: { x: gazeSmoothing.x, y: gazeSmoothing.y },
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      rect: stageRect() ?? undefined,
    })

    normalizedFace.value = { x: anchorSmoothing.x, y: anchorSmoothing.y }
    gazeVector.value = { x: gazeSmoothing.x, y: gazeSmoothing.y }
    gazeCursorPosition.value = cursor
    lastFaceAt = Date.now()
    trackingNote.value = '眼动追踪中'
  }

  function loseFace() {
    trackingNote.value = '没看到你的脸'
    if (lastFaceAt > 0 && Date.now() - lastFaceAt > NO_FACE_GRACE_MS) {
      resetGaze()
      trackingNote.value = '没看到你的脸'
    }
  }

  async function step() {
    if (!trackingEnabled.value || paused)
      return
    const video = videoEl
    const active = landmarker
    if (!video || !active || video.readyState < 2) {
      schedule()
      return
    }

    try {
      const result = active.detectForVideo(video, performance.now())
      const points = result.faceLandmarks?.[0]
      if (points && points.length >= MIN_LANDMARK_COUNT)
        pushFace(points, result.faceBlendshapes?.[0]?.categories ?? [])
      else
        loseFace()
    }
    catch (error) {
      console.warn('[eye-tracking] face landmark detection failed', error)
      trackingNote.value = '眼动追踪出错'
    }

    schedule()
  }

  async function loadMediaPipeModule(): Promise<MediaPipeVisionModule> {
    // The stage page runs from file://, where a direct dynamic import() of an
    // http module is rejected ("Failed to fetch"). Fetching the bundle and
    // importing it as a blob module keeps the same code path and works.
    const res = await fetch(`${mediapipeBase()}/${VISION_BUNDLE_FILE}`)
    if (!res.ok)
      throw new Error(`vision bundle ${res.status}`)
    const code = await res.text()
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    try {
      const loaded: unknown = await import(/* @vite-ignore */ url)
      return loaded as MediaPipeVisionModule
    }
    finally {
      setTimeout(() => URL.revokeObjectURL(url), 30_000)
    }
  }

  async function createLandmarker(vision: MediaPipeVisionModule): Promise<MediaPipeFaceLandmarker> {
    const fileset = await vision.FilesetResolver.forVisionTasks(`${mediapipeBase()}/wasm`)
    const base = {
      modelAssetPath: `${mediapipeBase()}/${MODEL_FILE}`,
      runningMode: 'VIDEO' as const,
      numFaces: 1,
      outputFaceBlendshapes: true,
    }

    try {
      return await vision.FaceLandmarker.createFromOptions(fileset, {
        ...base,
        baseOptions: { modelAssetPath: base.modelAssetPath, delegate: 'GPU' },
      })
    }
    catch (gpuError) {
      console.warn('[eye-tracking] MediaPipe GPU delegate failed, retrying on CPU', gpuError)
      return await vision.FaceLandmarker.createFromOptions(fileset, {
        ...base,
        baseOptions: { modelAssetPath: base.modelAssetPath, delegate: 'CPU' },
      })
    }
  }

  async function loadLandmarker(): Promise<MediaPipeFaceLandmarker | null> {
    try {
      const vision = await loadMediaPipeModule()
      return await createLandmarker(vision)
    }
    catch (error) {
      console.warn('[eye-tracking] MediaPipe face landmarker unavailable', error)
      return null
    }
  }

  async function openCamera(token: number): Promise<boolean> {
    const media = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    })
    if (token !== session) {
      media.getTracks().forEach(track => track.stop())
      return false
    }

    // Register the stream and video as soon as they exist, so a pause or dispose that arrives
    // while video.play() is pending can stop the tracks immediately.
    const video = document.createElement('video')
    video.playsInline = true
    video.muted = true
    video.srcObject = media
    stream = media
    videoEl = video
    try {
      await video.play()
    }
    catch (error) {
      if (token !== session)
        return false
      releaseCamera()
      throw error
    }
    if (token !== session) {
      // A pause or dispose already released the stream; stop any track that is still live.
      media.getTracks().forEach(track => track.stop())
      video.srcObject = null
      return false
    }
    return true
  }

  function cancelStart() {
    session += 1
    trackingStatus.value = 'idle'
    trackingNote.value = '未开启摄像头追踪'
    paused = false
    stopLoop()
    releaseCamera()
    resetGaze()
  }

  function stopTracking() {
    session += 1
    trackingEnabled.value = false
    paused = false
    stopLoop()
    releaseCamera()
    landmarker?.close?.()
    landmarker = null
    resetGaze()
    trackingStatus.value = 'idle'
    trackingNote.value = '未开启摄像头追踪'
  }

  /**
   * Closes the camera and stops the loop while the page is hidden or the stage is off screen.
   *
   * A start or resume that still waits for the camera or the model is cancelled, so its
   * late result cannot keep a camera stream or a landmarker alive.
   */
  function pauseTracking(reason: string) {
    if (trackingStatus.value === 'starting') {
      cancelStart()
      return
    }
    if (!trackingEnabled.value)
      return
    session += 1
    paused = true
    stopLoop()
    releaseCamera()
    resetGaze()
    trackingNote.value = reason
  }

  async function loadLandmarkerFor(token: number): Promise<boolean> {
    if (landmarker)
      return true
    trackingNote.value = '正在加载眼动模型'
    const loaded = await loadLandmarker()
    if (token !== session) {
      loaded?.close?.()
      return false
    }
    if (!loaded) {
      stopTracking()
      trackingStatus.value = 'error'
      trackingNote.value = '眼动模型不可用'
      return false
    }
    landmarker = loaded
    return true
  }

  async function startTracking() {
    if (trackingEnabled.value || trackingStatus.value === 'starting')
      return
    if (!canTrack())
      return
    const token = ++session
    trackingStatus.value = 'starting'
    trackingNote.value = '正在打开摄像头'

    try {
      if (!await openCamera(token))
        return
      if (token !== session) {
        releaseCamera()
        return
      }
      if (!await loadLandmarkerFor(token))
        return

      trackingEnabled.value = true
      paused = false
      trackingStatus.value = 'eye'
      trackingNote.value = '没看到你的脸'
      schedule()
    }
    catch (error) {
      if (token !== session)
        return
      stopTracking()
      trackingStatus.value = 'error'
      trackingNote.value = `摄像头不可用: ${errorText(error)}`
    }
  }

  async function resumeTracking() {
    if (!trackingEnabled.value || !paused || !canTrack())
      return
    paused = false
    const token = ++session
    trackingNote.value = '正在恢复摄像头'
    try {
      if (!await openCamera(token))
        return
      if (token !== session) {
        releaseCamera()
        return
      }
      if (!await loadLandmarkerFor(token))
        return
      trackingNote.value = '没看到你的脸'
      schedule()
    }
    catch (error) {
      if (token !== session)
        return
      stopTracking()
      trackingStatus.value = 'error'
      trackingNote.value = `摄像头不可用: ${errorText(error)}`
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      pauseTracking('已暂停：页面不可见')
      return
    }
    void resumeTracking()
  }

  function handlePageHide() {
    pauseTracking('已暂停：页面不可见')
  }

  async function toggleTracking() {
    if (trackingEnabled.value) {
      stopTracking()
      return
    }
    if (trackingStatus.value === 'starting') {
      cancelStart()
      return
    }
    await startTracking()
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', handlePageHide)
  }

  const stopActiveWatch = options.active
    ? watch(() => options.active?.(), (active) => {
        if (active)
          void resumeTracking()
        else
          pauseTracking('已暂停：不在直播画面')
      })
    : null

  onScopeDispose(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pagehide', handlePageHide)
    }
    stopActiveWatch?.()
    stopTracking()
  })

  return {
    trackingEnabled,
    trackingStatus,
    trackingNote,
    gazeCursorPosition,
    gazeVector,
    normalizedFace,
    startTracking,
    stopTracking,
    toggleTracking,
  }
}
