import type { ArtistryJob, ArtistryJobStatus, ArtistryProvider, ArtistryRequest } from './base'

import { Buffer } from 'node:buffer'

import { useLogg } from '@guiiai/logg'
import { errorMessageFrom } from '@moeru/std'

const log = useLogg('providers-zhipu').useGlobalConfig()

const ZHIPU_IMAGES_URL = 'https://open.bigmodel.cn/api/paas/v4/images/generations'
const DEFAULT_MODEL = 'cogview-3-flash'
const DEFAULT_SIZE = '1024x1024'
// cogview-3-flash only accepts a fixed set of sizes; anything else is rejected by the API.
const SUPPORTED_SIZES = new Set([
  '1024x1024',
  '768x1344',
  '864x1152',
  '1344x768',
  '1152x864',
  '1440x720',
  '720x1440',
])

/**
 * Zhipu (智谱) CogView image generation provider.
 *
 * Uses the free cogview-3-flash model via the OpenAI-compatible images API.
 * The API returns a hosted image URL; we download it and hand the bridge a
 * data URL (same shape as NanoBanana) so the widget renderer can display it
 * without hotlink/CORS concerns. Errors are surfaced as a 'failed' status so
 * the bridge shows an error state instead of spinning in 'generating' forever.
 */
export class ZhipuProvider implements ArtistryProvider {
  readonly id = 'zhipu'
  readonly name = 'Zhipu CogView (智谱清言)'
  private apiKey = ''
  private defaultModel = DEFAULT_MODEL
  private defaultSize = DEFAULT_SIZE

  private jobResults = new Map<string, ArtistryJobStatus>()
  private callbacks = new Map<string, (status: ArtistryJobStatus) => void>()

  setJobCallback(jobId: string, callback: (status: ArtistryJobStatus) => void) {
    this.callbacks.set(jobId, callback)
    const result = this.jobResults.get(jobId)
    if (result)
      callback(result)
  }

  private updateStatus(jobId: string, status: ArtistryJobStatus) {
    this.jobResults.set(jobId, status)
    const callback = this.callbacks.get(jobId)
    if (callback)
      callback(status)
  }

  async initialize(config: any) {
    this.apiKey = config?.zhipuApiKey || config?.apiKey || process.env.ZHIPU_API_KEY || ''
    if (config?.zhipuModel)
      this.defaultModel = config.zhipuModel
    if (config?.zhipuSize && SUPPORTED_SIZES.has(config.zhipuSize))
      this.defaultSize = config.zhipuSize
    log.log(`[Zhipu] Initialized. Model: ${this.defaultModel}. API Key present: ${!!this.apiKey} (len ${this.apiKey.length})`)
  }

  async generate(request: ArtistryRequest): Promise<ArtistryJob> {
    if (!this.apiKey)
      throw new Error('Zhipu API Key not configured (set artistry-zhipu-api-key)')

    const jobId = request.extra?.internalJobId || `zhipu-${Date.now()}`
    const model = request.model || this.defaultModel
    const requestedSize = request.extra?.size
      || (request.width && request.height ? `${request.width}x${request.height}` : '')
    const size = SUPPORTED_SIZES.has(requestedSize) ? requestedSize : this.defaultSize

    // Fire-and-forget: status is delivered via callback / getStatus polling.
    this.runGeneration(jobId, model, size, request.prompt)

    return { jobId, providerJobId: jobId }
  }

  private async runGeneration(jobId: string, model: string, size: string, prompt: string) {
    this.updateStatus(jobId, { status: 'running', progress: 10, actionLabel: 'Painting with Zhipu CogView...' })

    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 120_000)
      let response: Response
      try {
        response = await fetch(ZHIPU_IMAGES_URL, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ model, prompt, size }),
          signal: controller.signal,
        })
      }
      finally {
        clearTimeout(timer)
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new Error(`Zhipu API HTTP ${response.status}: ${body.slice(0, 300)}`)
      }

      const data = await response.json() as { data?: Array<{ url?: string, b64_json?: string }> }
      const first = data?.data?.[0]
      const remoteUrl = first?.url
      const b64 = first?.b64_json

      let imageUrl: string
      if (b64) {
        imageUrl = `data:image/png;base64,${b64}`
      }
      else if (remoteUrl) {
        log.log(`[Zhipu] Job ${jobId} generated image URL: ${remoteUrl}`)
        imageUrl = await this.downloadAsDataUrl(remoteUrl)
      }
      else {
        throw new Error('Zhipu API returned no image (empty data[0])')
      }

      this.updateStatus(jobId, { status: 'succeeded', progress: 100, imageUrl })
    }
    catch (error: unknown) {
      const message = errorMessageFrom(error)
      log.error(`[Zhipu] Generation failed: ${message}`)
      this.updateStatus(jobId, { status: 'failed', error: message })
    }
    finally {
      // Clean up callback and job result after completion to prevent memory leaks.
      setTimeout(() => {
        this.callbacks.delete(jobId)
        this.jobResults.delete(jobId)
      }, 10_000)
    }
  }

  private async downloadAsDataUrl(url: string): Promise<string> {
    const response = await fetch(url)
    if (!response.ok)
      throw new Error(`Failed to download generated image: HTTP ${response.status}`)
    const contentType = response.headers.get('content-type') || 'image/png'
    const buffer = await response.arrayBuffer()
    const base64 = Buffer.from(buffer).toString('base64')
    return `data:${contentType};base64,${base64}`
  }

  async getStatus(jobId: string): Promise<ArtistryJobStatus> {
    return this.jobResults.get(jobId) || { status: 'queued' }
  }
}