import type { ProviderContext } from '../../../types'

import { z } from 'zod'

import { defineProvider } from '../../registry'

const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1/'
const DEFAULT_VOICE = 'stella'
const DEFAULT_FORMAT = 'wav'
const MAX_BILLED_CHARACTERS = 10_000

const deepSeekSpeechConfigSchema = z.object({
  apiKey: z.string(),
  baseUrl: z.string().default(DEFAULT_BASE_URL),
  voice: z.enum(['stella', 'tide']).default(DEFAULT_VOICE),
  format: z.enum(['wav', 'pcm']).default(DEFAULT_FORMAT),
  filterMarkdown: z.boolean().default(true),
})

type DeepSeekSpeechConfig = z.input<typeof deepSeekSpeechConfigSchema>

function normalizeBaseUrl(baseUrl: string | undefined) {
  const value = baseUrl?.trim() || DEFAULT_BASE_URL
  return value.endsWith('/') ? value : `${value}/`
}

/** DeepSeek bills CJK characters as two characters and other code points as one. */
export function deepSeekBilledCharacterCount(text: string) {
  let count = 0
  for (const character of text)
    count += /[\u3400-\u9fff\uF900-\uFAFF]/u.test(character) ? 2 : 1
  return count
}

function createDeepSeekSpeechProvider(config: DeepSeekSpeechConfig) {
  const apiKey = config.apiKey.trim()
  const baseUrl = normalizeBaseUrl(config.baseUrl)
  return {
    speech: (model?: string, options?: Record<string, unknown>) => ({
      baseURL: baseUrl,
      model: model || 'deepseek-tts',
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (!init?.body || typeof init.body !== 'string')
          throw new Error('Invalid DeepSeek TTS request body')
        const request = JSON.parse(init.body) as {
          input?: string
          voice?: string
          response_format?: string
          filter_markdown?: boolean
        }
        const text = request.input ?? ''
        if (!text.trim())
          throw new Error('DeepSeek TTS input text must not be empty')
        const billedCharacters = deepSeekBilledCharacterCount(text)
        if (billedCharacters > MAX_BILLED_CHARACTERS)
          throw new Error(`DeepSeek TTS input exceeds ${MAX_BILLED_CHARACTERS} billed characters (${billedCharacters})`)
        const voice = request.voice || config.voice
        if (voice !== 'stella' && voice !== 'tide')
          throw new Error(`Unsupported DeepSeek TTS voice: ${voice}`)
        const format = request.response_format || config.format
        if (format !== 'wav' && format !== 'pcm')
          throw new Error(`Unsupported DeepSeek TTS format: ${format}`)
        const response = await fetch(new URL('tools/tts', baseUrl), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            text,
            voice_id: voice,
            format,
            filter_markdown: request.filter_markdown ?? config.filterMarkdown,
          }),
        })
        if (!response.ok || !response.body)
          throw new Error(`DeepSeek TTS request failed: HTTP ${response.status} ${response.statusText}`)
        return new Response(response.body, {
          status: response.status,
          headers: { 'Content-Type': format === 'pcm' ? 'audio/pcm' : 'audio/wav' },
        })
      },
      ...options,
    }),
  }
}

export const providerDeepSeekAudioSpeech = defineProvider<DeepSeekSpeechConfig, 'deepseek-audio-speech'>({
  id: 'deepseek-audio-speech',
  name: 'DeepSeek TTS',
  description: 'api.deepseek.com/v1/tools/tts',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.deepseek.title'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-lobe-icons:deepseek',
  createProviderConfig: () => deepSeekSpeechConfigSchema,
  createProvider: createDeepSeekSpeechProvider,
  capabilities: { speech: { transport: 'rest' } },
  validationRequiredWhen: config => Boolean(config.apiKey?.trim()),
  validators: {
    validateConfig: [
      ({ t }: ProviderContext) => ({
        id: 'deepseek-audio-speech:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config: DeepSeekSpeechConfig) => {
          const errors: Array<{ error: unknown }> = []
          if (!config.apiKey?.trim())
            errors.push({ error: new Error('API Key is required.') })
          return {
            errors,
            reason: errors.map(item => (item.error as Error).message).join(', '),
            reasonKey: '',
            valid: errors.length === 0,
          }
        },
      }),
    ],
  },
  extraMethods: {
    listModels: async () => [{ id: 'deepseek-tts', name: 'DeepSeek TTS', provider: 'deepseek-audio-speech', description: 'DeepSeek official REST TTS', deprecated: false }],
    listVoices: async () => [
      { id: 'stella', name: 'Stella', provider: 'deepseek-audio-speech', compatibleModels: ['deepseek-tts'], languages: [] },
      { id: 'tide', name: 'Tide', provider: 'deepseek-audio-speech', compatibleModels: ['deepseek-tts'], languages: [] },
    ],
  },
})
