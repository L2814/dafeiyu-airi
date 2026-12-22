import { defineInvokeEventa } from '@moeru/eventa'

/**
 * Vision backend that the host hands to the renderer at startup.
 *
 * The screen Q&A slice keeps its provider out of the UI: the launcher passes base URL, model, and key as
 * environment variables, and the renderer registers an OpenAI-compatible provider from them.
 */
export interface ScreenVisionConfig {
  baseUrl: string
  model: string
  apiKey: string
  name: string
}

export const screenVisionConfig = defineInvokeEventa<ScreenVisionConfig | null, Record<string, never>>('eventa:invoke:screen-look:vision-config')
