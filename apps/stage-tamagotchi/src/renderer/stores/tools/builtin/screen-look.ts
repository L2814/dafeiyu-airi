import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { rawTool } from '@xsai/tool'

import type { ScreenLookCapture, ScreenLookRequest } from '../../../../shared/eventa/screen-look'

import { screenLookCapture } from '../../../../shared/eventa/screen-look'

/** The name of the tool that looks at the screen once. The chat shows the capture as the result. */
export const SCREEN_LOOK_TOOL_NAME = 'screen_look'

/**
 * Creates the screen Q&A tool.
 *
 * The model can only ask; the host puts a native question in front of the human before any pixels are
 * read, so an unattended turn cannot photograph the desktop.
 */
export async function screenLookTools(): Promise<Tool[]> {
  type CaptureFn = (request: ScreenLookRequest, options?: { signal?: AbortSignal }) => Promise<ScreenLookCapture>
  let capture: CaptureFn | undefined
  function client(): CaptureFn {
    if (!capture) {
      const { context } = createContext(window.electron.ipcRenderer)
      capture = defineInvoke(context, screenLookCapture) as unknown as CaptureFn
    }
    return capture
  }

  return [
    rawTool({
      name: SCREEN_LOOK_TOOL_NAME,
      description: 'Look at the user\'s screen right now, one capture. Use it when the question is about what is on screen (a game, an app, an error, a video). The user is asked to allow the capture before it happens, so explain what you want to see. Do not describe the screen from memory: only answer after this tool returns an image.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'One short sentence, in the user\'s language, telling them what you want to look at and why.' },
        },
        required: ['reason'],
        additionalProperties: false,
      },
      execute: async (input) => {
        const result: ScreenLookCapture = await client()({ reason: (input as { reason?: string }).reason })
        console.info('[screen-look] captured', result.width, result.height, result.mimeType, result.data.length)
        return [
          { type: 'text' as const, text: `Screen capture ${result.width}x${result.height} from ${result.displayName}.` },
          { type: 'image_url' as const, image_url: { url: `data:${result.mimeType};base64,${result.data}` } },
        ]
      },
    }),
  ]
}
