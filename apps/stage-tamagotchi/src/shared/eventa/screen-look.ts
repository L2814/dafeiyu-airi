import { defineInvokeEventa } from '@moeru/eventa'

/** One desktop capture. The host decides whether the capture is allowed before it runs. */
export interface ScreenLookCapture {
  /** Base64 PNG/JPEG payload without the `data:` prefix. */
  data: string
  mimeType: 'image/png' | 'image/jpeg'
  width: number
  height: number
  /** Display name as Windows reports it, e.g. `\\.\DISPLAY1`. */
  displayName: string
  capturedAt: number
  /** True when the user granted capture for the rest of the app session. */
  grantedForSession: boolean
}

/** Optional explanation shown in the trusted main-process consent dialog. */
export interface ScreenLookRequest {
  reason?: string
}

export const screenLookCapture = defineInvokeEventa<ScreenLookCapture, ScreenLookRequest>('eventa:invoke:screen-look:capture')

/** Clears a session grant so the next tool capture asks again. */
export const screenLookRevoke = defineInvokeEventa<{ revoked: boolean }, Record<string, never>>('eventa:invoke:screen-look:revoke')
