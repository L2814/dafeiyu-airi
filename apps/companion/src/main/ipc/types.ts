import type { BrowserWindow, WebContents } from 'electron'

/** The second argument eventa passes to an invoke handler (`options.raw` is the
 * `{ ipcMainEvent, event }` envelope, which the main adapter needs to route a reply back to the
 * sender window). */
export interface InvokeHandlerOptions {
  raw?: unknown
}

export type IpcHandler = (payload: any, options?: InvokeHandlerOptions) => any

/**
 * Resolve the Electron `WebContents` sender across both `@moeru/eventa` invoke envelopes
 * (`raw.ipcMainEvent.sender`) and raw `ipcMain.handle` calls (`raw.sender`).
 */
export function senderWebContents(options?: InvokeHandlerOptions): WebContents | null {
  const raw = options?.raw as { ipcMainEvent?: { sender?: WebContents }, sender?: WebContents } | undefined
  return raw?.ipcMainEvent?.sender ?? raw?.sender ?? null
}

/** Build the emit target envelope expected by `@moeru/eventa/adapters/electron/main`. */
export function emitTargetOptions(sender: WebContents): InvokeHandlerOptions {
  return { raw: { ipcMainEvent: { sender } } }
}

/**
 * Registration surface handed to each feature module. `on` registers one
 * eventa invoke tag (and a raw `ipcMain.handle` twin for diagnostics);
 * `emit` pushes an event to the renderer of the caller.
 */
export interface IpcApi {
  on: (tag: string, handler: IpcHandler) => void
  emit: (tag: string, payload: unknown, options?: InvokeHandlerOptions) => void
  window: () => BrowserWindow | null
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
