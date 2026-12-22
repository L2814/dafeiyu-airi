import { defineInvokeEventa } from '@moeru/eventa'

/**
 * A rectangle on the virtual desktop. Negative origins are normal on a multi-monitor layout, where
 * the display to the left of the primary one starts at a negative x.
 */
export interface DesktopSnapshotBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * One window as the OS reported it, before the renderer filters or clips anything.
 *
 * The shape follows the raw element that the snapshot provider normalizes. Every field but
 * `bounds` may be missing, because a capture mechanism that cannot read a field should leave it out
 * rather than invent it.
 */
export interface DesktopSnapshotWindow {
  id?: string | number
  role?: string | null
  name?: string | null
  title?: string | null
  bounds?: DesktopSnapshotBounds | null
  interactive?: boolean
  enabled?: boolean
  focused?: boolean
}

/** What one capture attempt managed to read, and how. */
export type DesktopSnapshotProbe =
  | {
    supported: true
    /** `top-level-windows` today; there is no control-level tree yet. */
    level: string
    mechanism: string
    /** One sentence for a log line or a report, e.g. what the capture cannot see. */
    detail: string
    screenBounds?: DesktopSnapshotBounds
    windows: DesktopSnapshotWindow[]
  }
  | {
    supported: false
    detail: string
    reason?: string
  }

/**
 * Reads the desktop once, from the main process.
 *
 * The renderer cannot shell out, so it asks the host; the host owns the capture mechanism and
 * reports `supported: false` when it has none, instead of an empty list that would read as "the
 * desktop has no windows".
 */
export const desktopSnapshotProbe = defineInvokeEventa<DesktopSnapshotProbe, { reason?: string }>('eventa:invoke:desktop-snapshot:probe')
