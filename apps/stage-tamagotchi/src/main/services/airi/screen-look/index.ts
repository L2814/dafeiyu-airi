import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { ScreenLookCapture, ScreenLookRequest } from '../../../../shared/eventa/screen-look'
import type { ScreenVisionConfig } from '../../../../shared/eventa/screen-vision'

import { readFile } from 'node:fs/promises'

import { defineInvokeHandler } from '@moeru/eventa'
import { desktopCapturer, dialog, screen } from 'electron'

import { screenLookCapture, screenLookRevoke } from '../../../../shared/eventa/screen-look'
import { screenVisionConfig } from '../../../../shared/eventa/screen-vision'
import { createScreenConsent } from './consent'

/** Widest edge kept before the image goes to a vision model. Larger frames cost tokens without adding detail. */
const MAX_EDGE = 1600
/** Providers reject large payloads; JPEG at this size is still readable for screen text. */
const MAX_BYTES = 3 * 1024 * 1024

async function askHuman(reason: string) {
  console.log('[screen] consent dialog opened:', reason)
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['允许一次', '本次运行都允许', '不允许'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    title: '屏幕问答',
    message: 'AIRI 想截取一次当前屏幕',
    detail: `${reason}\n\n截图只交给视觉模型读取，不写磁盘，也不发到 QQ。`,
  })
  console.log('[screen] consent response:', response)
  if (response === 1)
    return 'session' as const
  if (response === 0)
    return 'once' as const
  return 'deny' as const
}

/** Captures the primary display, shrinking it to a size a vision model can actually use. */
export async function capturePrimaryDisplay() {
  const display = screen.getPrimaryDisplay()
  const scale = display.scaleFactor || 1
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    },
    fetchWindowIcons: false,
  })

  if (!sources.length)
    throw new Error('No screen is available to capture.')

  const source = sources.find(item => item.display_id === String(display.id)) ?? sources[0]
  const image = source.thumbnail
  if (image.isEmpty())
    throw new Error('The screen capture came back empty. Windows may be blocking desktop capture.')

  const { width, height } = image.getSize()
  const scaled = Math.max(width, height) > MAX_EDGE
    ? image.resize(width >= height
        ? { width: MAX_EDGE, quality: 'best' }
        : { height: MAX_EDGE, quality: 'best' })
    : image

  const png = scaled.toPNG()
  const payload = png.length <= MAX_BYTES
    ? { data: png, mimeType: 'image/png' as const }
    : { data: scaled.toJPEG(80), mimeType: 'image/jpeg' as const }

  const size = scaled.getSize()
  return {
    data: payload.data.toString('base64'),
    mimeType: payload.mimeType,
    width: size.width,
    height: size.height,
    displayName: source.name || `DISPLAY${display.id}`,
    capturedAt: Date.now(),
  }
}

/** Registers screen Q&A. Every model-requested capture goes through the human first. */
export function setupScreenLook(context: ReturnType<typeof createContext>['context']) {
  const consent = createScreenConsent(askHuman)

  defineInvokeHandler(context, screenLookCapture, async (request?: ScreenLookRequest): Promise<ScreenLookCapture> => {
    const normalized: ScreenLookRequest = { reason: request?.reason }
    const allowed = await consent.allow(normalized.reason)
    if (!allowed)
      throw new Error('Screen capture was denied. Ask the user to allow it when they want AIRI to look.')

    const shot = await capturePrimaryDisplay()
    return { ...shot, grantedForSession: consent.granted }
  })

  defineInvokeHandler(context, screenLookRevoke, async () => ({ revoked: consent.revoke() }))

  // The launcher exports the vision backend so the slice needs no manual provider setup in the UI.
  defineInvokeHandler(context, screenVisionConfig, async () => {
    const fromEnv = {
      baseUrl: process.env.AIRI_VISION_BASE_URL?.trim(),
      model: process.env.AIRI_VISION_MODEL?.trim(),
      apiKey: process.env.AIRI_VISION_API_KEY?.trim(),
    }
    if (fromEnv.baseUrl && fromEnv.model && fromEnv.apiKey)
      return { ...fromEnv, name: process.env.AIRI_VISION_NAME?.trim() || 'screen-vision' } as ScreenVisionConfig

    // Falls back to the model routing the QQ bridge already pays for, so screen Q&A works without new keys.
    const configFile = process.env.AIRI_VISION_CONFIG_FILE?.trim()
    if (!configFile)
      return null
    try {
      const raw = await readFile(configFile, 'utf8')
      const parsed = JSON.parse(raw) as { socialV2?: { zhipu?: { baseUrl?: string, model?: string, apiKey?: string } } }
      const zhipu = parsed.socialV2?.zhipu
      if (!zhipu?.baseUrl || !zhipu.model || !zhipu.apiKey)
        return null
      // A reasoning-heavy model spends the description budget on hidden tokens and returns empty text,
      // so the model stays overridable without touching the shared bridge config.
      const model = process.env.AIRI_VISION_MODEL?.trim() || zhipu.model
      return { baseUrl: zhipu.baseUrl, model, apiKey: zhipu.apiKey, name: 'zhipu' } satisfies ScreenVisionConfig
    }
    catch {
      return null
    }
  })

  return { consent }
}
