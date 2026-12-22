import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { DesktopProvider } from '@proj-airi/stage-ui/tools/desktop-snapshot/provider'
import type { DesktopSnapshotProbe } from '../../../../shared/eventa/desktop-snapshot'

import { defineInvokeHandler } from '@moeru/eventa'
import { createWindowsProvider } from '@proj-airi/stage-ui/tools/desktop-snapshot/windows-provider'

import { desktopSnapshotProbe } from '../../../../shared/eventa/desktop-snapshot'

/**
 * Reads the desktop once through the provider that can do it on this machine.
 *
 * `listWindows` runs before `screenBounds`: the provider fills the screen rectangle while it reads
 * the windows, so asking for the screen first answers `undefined` on the first call.
 */
export async function probeDesktop(provider: DesktopProvider): Promise<DesktopSnapshotProbe> {
  const capability = (provider as { capability?: { supported?: boolean, level?: string, mechanism?: string, detail?: string, reason?: string } }).capability
  if (capability?.supported === false) {
    return {
      supported: false,
      detail: capability.detail ?? 'Desktop capture is unavailable.',
      reason: capability.reason,
    }
  }

  const windows = await provider.listWindows()
  return {
    supported: true,
    level: capability?.level ?? 'top-level-windows',
    mechanism: capability?.mechanism ?? 'unknown',
    detail: capability?.detail ?? '',
    screenBounds: provider.screenBounds?.(),
    windows,
  }
}

/**
 * Registers the desktop snapshot capture of the host.
 *
 * The provider is created once and probed lazily: on a machine without the capture mechanism the
 * first call is the one that finds out, and every later call answers `supported: false` without
 * spawning anything.
 */
export function setupDesktopSnapshot(
  context: ReturnType<typeof createContext>['context'],
  options: { provider?: () => Promise<DesktopProvider> } = {},
) {
  const factory = options.provider ?? (async () => await createWindowsProvider())
  let providerPromise: Promise<DesktopProvider> | undefined

  defineInvokeHandler(context, desktopSnapshotProbe, async (): Promise<DesktopSnapshotProbe> => {
    providerPromise ??= factory()
    return await probeDesktop(await providerPromise)
  })
}
