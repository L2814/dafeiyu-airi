import type { Tool } from '@xsai/shared-chat'

import type { CameraLookConsent, CameraLookRequest } from '../../../../shared/eventa/camera-look'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { rawTool } from '@xsai/tool'

import { cameraLookConsent } from '../../../../shared/eventa/camera-look'

/** The name of the tool that looks through the camera once. */
export const CAMERA_LOOK_TOOL_NAME = 'camera_look'

/** One frame, already encoded. Small enough to hand to a vision model without a resize step. */
export interface CameraFrame {
  data: string
  mimeType: 'image/jpeg'
  width: number
  height: number
  /** Mean luminance of the frame, 0-255. A covered lens reads close to zero. */
  brightness: number
}

/** Turns the browser's camera errors into something the model can tell the human. */
export function describeCameraError(error: unknown): string {
  const name = (error as { name?: string } | undefined)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return '摄像头权限被拒绝了，主人得在系统或浏览器设置里允许一次。'
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return '这台机器上没有可用的摄像头。'
  if (name === 'NotReadableError')
    return '摄像头正被别的程序占用着（会议、录屏之类的）。'
  if (name === 'TimeoutError')
    return '摄像头打开了但一直没出画面。'
  return `打不开摄像头：${(error as { message?: string } | undefined)?.message || '未知原因'}`
}

/**
 * Mean luminance of the drawn frame, so a covered lens can be reported instead of hallucinated.
 *
 * The frame is sampled on a coarse grid: exactness does not matter, the only question is whether
 * anything reached the sensor at all.
 */
function meanLuminance(context: CanvasRenderingContext2D, width: number, height: number): number {
  const step = Math.max(1, Math.floor(Math.min(width, height) / 32))
  let total = 0
  let count = 0
  try {
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const [r, g, b] = context.getImageData(x, y, 1, 1).data
        total += 0.2126 * r + 0.7152 * g + 0.0722 * b
        count++
      }
    }
  }
  catch {
    return 128
  }
  return count ? Math.round(total / count) : 0
}

/**
 * Reads one frame from the default camera and closes the lens straight away.
 *
 * This lives in the renderer because `getUserMedia` does. The main process only answers the
 * consent question, so no stream and no device handle ever leaves this window.
 */
export async function grabCameraFrame(options: { timeoutMs?: number, attempts?: number } = {}): Promise<CameraFrame> {
  const attempts = options.attempts ?? 2
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await takeFrame(options.timeoutMs ?? 10_000)
    }
    catch (error) {
      lastError = error
      // A camera that just started feeding frames often needs one more go with a fresh stream.
      await new Promise(resolve => setTimeout(resolve, 700))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('camera unavailable')
}

async function takeFrame(timeoutMs: number): Promise<CameraFrame> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  })
  // Chromium only decodes frames for a video element that is in the document, so the element lives in
  // the page but is never seen: 1px, transparent, and behind everything.
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.autoplay = true
  video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1'
  video.srcObject = stream
  document.body.append(video)
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        if (error)
          reject(error)
        else
          resolve()
      }
      const timer = setTimeout(() => finish(Object.assign(new Error('camera frame timeout'), { name: 'TimeoutError' })), timeoutMs)
      const ready = () => {
        if (video.videoWidth > 0)
          finish()
      }
      video.addEventListener('loadeddata', ready, { once: true })
      video.addEventListener('canplay', ready, { once: true })
      video.addEventListener('resize', ready, { once: true })
      // `playing` fires once the pipeline produces frames even when `loadeddata` was missed earlier.
      video.addEventListener('playing', () => {
        if (typeof video.requestVideoFrameCallback === 'function')
          video.requestVideoFrameCallback(() => ready())
        else
          ready()
      }, { once: true })
      void video.play().catch((error: unknown) => finish(error as Error))
      ready()
    })
    // One extra beat so auto-exposure settles; without it the first frame is often black.
    await new Promise(resolve => setTimeout(resolve, 350))
    const width = video.videoWidth || 1280
    const height = video.videoHeight || 720
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context)
      throw new Error('canvas 2d context unavailable')
    context.drawImage(video, 0, 0, width, height)
    const data = canvas.toDataURL('image/jpeg', 0.8).split(',')[1] ?? ''
    if (!data)
      throw new Error('empty camera frame')
    return { data, mimeType: 'image/jpeg', width, height, brightness: meanLuminance(context, width, height) }
  }
  finally {
    for (const track of stream.getTracks())
      track.stop()
    video.srcObject = null
    video.remove()
  }
}

/**
 * Creates the camera tool. Like the screen tool, the model can only ask: the host puts a native
 * question in front of the human, and a refusal is returned to the model as text.
 */
export async function cameraLookTools(): Promise<Tool[]> {
  type ConsentFn = (request: CameraLookRequest) => Promise<CameraLookConsent>
  let consent: ConsentFn | undefined
  function client(): ConsentFn {
    if (!consent) {
      const { context } = createContext(window.electron.ipcRenderer)
      consent = defineInvoke(context, cameraLookConsent) as unknown as ConsentFn
    }
    return consent
  }

  return [
    rawTool({
      name: CAMERA_LOOK_TOOL_NAME,
      description: 'Look through the user\'s camera for one frame. Use it when the answer depends on what is physically in front of them (what they are holding, what the room looks like, who is there). The user is asked to allow it first, so say what you want to see. Never pretend you saw something: answer only after this tool returns an image.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'One short sentence, in the user\'s language, telling them what you want to see and why.' },
        },
        required: ['reason'],
        additionalProperties: false,
      },
      execute: async (input) => {
        const reason = (input as { reason?: string }).reason
        const answer = await client()({ reason })
        if (!answer.granted) {
          console.info('[camera-look] refused by the human')
          return [{ type: 'text' as const, text: answer.error || '主人没有同意这次看摄像头。' }]
        }
        try {
          const frame = await grabCameraFrame()
          console.info('[camera-look] captured', frame.width, frame.height, frame.data.length, 'brightness', frame.brightness)
          const covered = frame.brightness < 12
            ? ' The frame is almost completely dark, which usually means the lens is covered, the camera is off, or the room is pitch black — say that instead of guessing what is in it.'
            : ''
          return [
            { type: 'text' as const, text: `Camera frame ${frame.width}x${frame.height}, taken just now, mean brightness ${frame.brightness}/255.${covered}` },
            { type: 'image_url' as const, image_url: { url: `data:${frame.mimeType};base64,${frame.data}` } },
          ]
        }
        catch (error) {
          const message = describeCameraError(error)
          console.warn('[camera-look] capture failed', message)
          return [{ type: 'text' as const, text: message }]
        }
      },
    }),
  ]
}
