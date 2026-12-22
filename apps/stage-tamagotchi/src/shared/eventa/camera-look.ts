import { defineInvokeEventa } from '@moeru/eventa'

/**
 * Asking the human whether the companion may look through the camera once.
 *
 * The pixels never leave the renderer through this contract: it only carries the question and
 * the answer. The capture itself happens where `getUserMedia` lives, so a granted request still
 * cannot hand a stream to the main process.
 */
export interface CameraLookRequest {
  /** What she wants to look at, in the user's language. */
  reason?: string
}

export interface CameraLookConsent {
  granted: boolean
  /** True when the answer covers the rest of the app session, so later looks do not ask again. */
  grantedForSession: boolean
  /** Why it was refused, in the user's language. */
  error?: string
}

export const cameraLookConsent = defineInvokeEventa<CameraLookConsent, CameraLookRequest>('eventa:invoke:camera-look:consent')

/** Clears a session grant so the next look asks again. */
export const cameraLookRevoke = defineInvokeEventa<{ revoked: boolean }, Record<string, never>>('eventa:invoke:camera-look:revoke')
