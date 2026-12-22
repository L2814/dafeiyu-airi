import type { WebcamEyeTrackingOptions } from './useWebcamEyeTracking'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

import { useWebcamEyeTracking } from './useWebcamEyeTracking'

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>
}

interface FakeStream {
  getTracks: () => FakeTrack[]
}

// The bundle loads through a blob URL that Node cannot import, so the loader receives a data URL
// with a tiny module that honors the same contract as @mediapipe/tasks-vision.
const MEDIAPIPE_SOURCE = [
  'export const FilesetResolver = { forVisionTasks: async () => ({}) }',
  'export const FaceLandmarker = {',
  '  createFromOptions: async () => {',
  '    globalThis.__eyeTrackingHarness.created += 1',
  '    return {',
  '      detectForVideo: () => ({ faceLandmarks: [], faceBlendshapes: [] }),',
  '      close: () => { globalThis.__eyeTrackingHarness.closed += 1 },',
  '    }',
  '  },',
  '}',
].join('\n')

const harness = { created: 0, closed: 0 }

const visibilityListeners = new Set<() => void>()
let visibility: DocumentVisibilityState = 'visible'

function createFakeVideo(play?: () => Promise<void>) {
  return {
    playsInline: false,
    muted: false,
    readyState: 0,
    srcObject: null as unknown,
    play: vi.fn(play ?? (async () => {})),
    pause: vi.fn(),
  }
}

function createFakeStream() {
  const track: FakeTrack = { stop: vi.fn() }
  const stream: FakeStream = { getTracks: () => [track] }
  return { stream, track }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function setVisibility(next: DocumentVisibilityState) {
  visibility = next
  for (const listener of [...visibilityListeners])
    listener()
}

const getUserMedia = vi.fn<() => Promise<FakeStream>>()
const fetchMock = vi.fn<() => Promise<Response>>()

function runComposable(options?: WebcamEyeTrackingOptions) {
  const scope = effectScope()
  const api = scope.run(() => useWebcamEyeTracking(options))!
  return { scope, api }
}

function stubBrowser(play?: () => Promise<void>) {
  visibility = 'visible'
  visibilityListeners.clear()
  vi.stubGlobal('__eyeTrackingHarness', harness)
  vi.stubGlobal('document', {
    get visibilityState() { return visibility },
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'visibilitychange')
        visibilityListeners.add(listener)
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === 'visibilitychange')
        visibilityListeners.delete(listener)
    },
    createElement: () => createFakeVideo(play),
  })
  vi.stubGlobal('window', {
    innerWidth: 1180,
    innerHeight: 780,
    location: { search: `?brainUrl=${encodeURIComponent('http://127.0.0.1:18810')}`, protocol: 'file:' },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(async () => new Response(MEDIAPIPE_SOURCE, { status: 200 }))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(`data:text/javascript,${encodeURIComponent(MEDIAPIPE_SOURCE)}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
}

describe('useWebcamEyeTracking lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    harness.created = 0
    harness.closed = 0
    getUserMedia.mockReset()
    fetchMock.mockReset()
    visibilityListeners.clear()
  })

  it('cancels a start when the toggle is clicked again while the camera opens', async () => {
    stubBrowser()
    const pending = userMediaPending()
    const { stream, track } = createFakeStream()
    const { scope, api } = runComposable()

    const first = api.toggleTracking()
    expect(api.trackingStatus.value).toBe('starting')
    const second = api.toggleTracking()
    expect(api.trackingStatus.value).toBe('idle')
    expect(api.trackingNote.value).toBe('未开启摄像头追踪')
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    pending.resolve(stream)
    await Promise.all([first, second])
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(api.trackingEnabled.value).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    scope.stop()
  })

  it('cancels a pending model load when the toggle is clicked again', async () => {
    stubBrowser()
    const pending = deferred<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
    getUserMedia.mockImplementation(async () => createFakeStream().stream)
    const { scope, api } = runComposable()

    const first = api.toggleTracking()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const second = api.toggleTracking()
    expect(api.trackingStatus.value).toBe('idle')

    pending.resolve(new Response(MEDIAPIPE_SOURCE, { status: 200 }))
    await Promise.all([first, second])
    expect(harness.created).toBe(1)
    expect(harness.closed).toBe(1)
    expect(api.trackingEnabled.value).toBe(false)
    expect(api.trackingStatus.value).toBe('idle')
    scope.stop()
  })

  it('releases the camera while video.play() is pending and ignores the late play', async () => {
    const play = deferred<void>()
    let playCalled = false
    stubBrowser(() => {
      playCalled = true
      return play.promise
    })
    const first = createFakeStream()
    getUserMedia.mockResolvedValueOnce(first.stream)
    const { scope, api } = runComposable()

    const start = api.toggleTracking()
    await vi.waitFor(() => expect(playCalled).toBe(true))
    setVisibility('hidden')
    expect(first.track.stop).toHaveBeenCalledTimes(1)

    play.resolve()
    await start
    expect(api.trackingEnabled.value).toBe(false)
    expect(api.trackingStatus.value).toBe('idle')
    expect(harness.created).toBe(0)
    scope.stop()
  })

  it('ignores a late camera from an older resume after a hidden-visible race', async () => {
    stubBrowser()
    const firstStream = createFakeStream()
    getUserMedia.mockResolvedValueOnce(firstStream.stream)
    const { scope, api } = runComposable()
    await api.toggleTracking()
    expect(api.trackingEnabled.value).toBe(true)

    setVisibility('hidden')
    const stale = deferred<FakeStream>()
    const latest = deferred<FakeStream>()
    getUserMedia.mockReturnValueOnce(stale.promise)
    getUserMedia.mockReturnValueOnce(latest.promise)
    setVisibility('visible')
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    setVisibility('hidden')
    setVisibility('visible')
    expect(getUserMedia).toHaveBeenCalledTimes(3)

    const staleStream = createFakeStream()
    stale.resolve(staleStream.stream)
    await vi.waitFor(() => expect(staleStream.track.stop).toHaveBeenCalledTimes(1))

    const latestStream = createFakeStream()
    latest.resolve(latestStream.stream)
    await vi.waitFor(() => expect(api.trackingNote.value).toBe('没看到你的脸'))
    expect(latestStream.track.stop).not.toHaveBeenCalled()
    expect(api.trackingEnabled.value).toBe(true)
    scope.stop()
  })

  it('stops a stream that arrives after the page turned hidden during a start', async () => {
    stubBrowser()
    const pending = deferred<FakeStream>()
    getUserMedia.mockReturnValueOnce(pending.promise)
    const { scope, api } = runComposable()

    const start = api.toggleTracking()
    setVisibility('hidden')
    const { stream, track } = createFakeStream()
    pending.resolve(stream)
    await start

    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(api.trackingEnabled.value).toBe(false)
    expect(api.trackingStatus.value).toBe('idle')
    expect(api.gazeCursorPosition.value).toBeNull()
    expect(harness.created).toBe(0)
    scope.stop()
  })

  it('stops a stream that arrives after the scope was disposed during a start', async () => {
    stubBrowser()
    const pending = deferred<FakeStream>()
    getUserMedia.mockReturnValueOnce(pending.promise)
    const { scope, api } = runComposable()

    const start = api.toggleTracking()
    scope.stop()
    const { stream, track } = createFakeStream()
    pending.resolve(stream)
    await start

    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(api.trackingEnabled.value).toBe(false)
    expect(harness.created).toBe(0)
  })

  it('closes a landmarker that finishes loading after the page turned hidden', async () => {
    stubBrowser()
    const pending = deferred<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
    getUserMedia.mockImplementation(async () => createFakeStream().stream)
    const { scope, api } = runComposable()

    const start = api.toggleTracking()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    setVisibility('hidden')
    pending.resolve(new Response(MEDIAPIPE_SOURCE, { status: 200 }))
    await start

    expect(harness.created).toBe(1)
    expect(harness.closed).toBe(1)
    expect(api.trackingEnabled.value).toBe(false)
    expect(api.trackingStatus.value).toBe('idle')
    scope.stop()
  })

  it('releases the camera on hidden and resumes only after the page is visible again', async () => {
    stubBrowser()
    const first = createFakeStream()
    getUserMedia.mockResolvedValueOnce(first.stream)
    const { scope, api } = runComposable()

    await api.toggleTracking()
    expect(api.trackingEnabled.value).toBe(true)
    expect(api.trackingNote.value).toBe('没看到你的脸')

    setVisibility('hidden')
    expect(first.track.stop).toHaveBeenCalledTimes(1)
    expect(api.gazeCursorPosition.value).toBeNull()
    expect(api.trackingEnabled.value).toBe(true)
    expect(api.trackingNote.value).toBe('已暂停：页面不可见')

    const second = deferred<FakeStream>()
    getUserMedia.mockReturnValueOnce(second.promise)
    setVisibility('visible')
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    second.resolve(createFakeStream().stream)
    await vi.waitFor(() => expect(api.trackingNote.value).toBe('没看到你的脸'))
    expect(harness.created).toBe(1)
    scope.stop()
  })

  it('pauses while the stage is off screen and resumes after it returns', async () => {
    stubBrowser()
    getUserMedia.mockImplementation(async () => createFakeStream().stream)
    const active = ref(true)
    const { scope, api } = runComposable({ active: () => active.value })

    await api.toggleTracking()
    expect(api.trackingEnabled.value).toBe(true)

    active.value = false
    await vi.waitFor(() => expect(api.trackingNote.value).toBe('已暂停：不在直播画面'))
    expect(api.gazeCursorPosition.value).toBeNull()
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    active.value = true
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(api.trackingNote.value).toBe('没看到你的脸'))
    scope.stop()
  })
})

function userMediaPending() {
  const pending = deferred<FakeStream>()
  getUserMedia.mockReturnValueOnce(pending.promise)
  return pending
}
