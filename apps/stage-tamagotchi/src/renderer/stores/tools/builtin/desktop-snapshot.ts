import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { createDesktopSnapshotTool, DesktopCaptureUnsupportedError } from '@proj-airi/stage-ui/tools/desktop-snapshot'

import type { DesktopProvider, RawBounds, RawWindow } from '@proj-airi/stage-ui/tools/desktop-snapshot/provider'
import type { DesktopSnapshotProbe } from '../../../../shared/eventa/desktop-snapshot'

import { desktopSnapshotProbe } from '../../../../shared/eventa/desktop-snapshot'

/** The tool the model sees. It reads the desktop; it cannot touch it. */
export const DESKTOP_SNAPSHOT_TOOL_NAME = 'desktop_snapshot'

/**
 * The desktop as seen from this process.
 *
 * The renderer cannot read a window list — `process` is not here, and neither is the OS API — so
 * every capture is one round trip to the host. The probe answers capability and windows together,
 * which is why the rectangle the tool needs afterwards comes from the same reply instead of a
 * second one.
 */
function ipcProvider(): DesktopProvider {
  type ProbeFn = (input: { reason?: string }, options?: { signal?: AbortSignal }) => Promise<DesktopSnapshotProbe>
  let probe: ProbeFn | undefined
  let last: Extract<DesktopSnapshotProbe, { supported: true }> | undefined

  function client(): ProbeFn {
    if (!probe) {
      const { context } = createContext(window.electron.ipcRenderer)
      probe = defineInvoke(context, desktopSnapshotProbe) as unknown as ProbeFn
    }
    return probe
  }

  return {
    async listWindows(): Promise<RawWindow[]> {
      const result = await client()({ reason: 'desktop_snapshot' })
      if (!result.supported) {
        // Not an empty list: an unsupported capture must not read as a desktop with no windows.
        throw new DesktopCaptureUnsupportedError(result.reason ?? result.detail)
      }
      last = result
      return result.windows as RawWindow[]
    },
    screenBounds(): RawBounds | undefined {
      return last?.screenBounds
    },
  }
}

/**
 * Creates the read-only desktop snapshot tool.
 *
 * Registered like the other built-ins but kept behind explicit selection, for the same reason as
 * `computer_use`: a snapshot carries window titles, which are as private as the screen itself.
 */
export async function desktopSnapshotTools(options: { provider?: DesktopProvider } = {}): Promise<Tool[]> {
  const provider = options.provider ?? ipcProvider()
  return [await createDesktopSnapshotTool({ provider })]
}
