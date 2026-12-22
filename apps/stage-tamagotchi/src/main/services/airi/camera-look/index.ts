import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { CameraLookConsent, CameraLookRequest } from '../../../../shared/eventa/camera-look'

import { defineInvokeHandler } from '@moeru/eventa'
import { dialog } from 'electron'

import { cameraLookConsent, cameraLookRevoke } from '../../../../shared/eventa/camera-look'
import { createScreenConsent } from '../screen-look/consent'

const CAMERA_ASK = '想透过摄像头看一眼你那边，好接上你现在的情况。'

/** How long a one-off grant keeps the lens usable, in milliseconds. */
const ONE_SHOT_GRANT_MS = 20_000

/**
 * Whether Chromium may open the camera right now.
 *
 * The permission handler in the main process reads this. It is true only while a session grant
 * stands or a one-shot grant is inside its window, so the lens is never available by default.
 */
let cameraAuthorizedUntil = 0

export function isCameraCaptureAuthorized(): boolean {
  return Date.now() < cameraAuthorizedUntil
}

/**
 * The consent half of the camera. The capture itself runs in the renderer, where `getUserMedia`
 * lives, so what this does is put the human in front of every look the model asks for.
 */
async function askHuman(reason: string): Promise<'once' | 'session' | 'deny'> {
  console.log('[camera] consent dialog opened:', reason)
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['允许一次', '本次运行都允许', '不允许'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    title: '摄像头问答',
    message: 'AIRI 想打开一次摄像头',
    detail: `${reason}\n\n画面只在本地读取，不写磁盘，也不发到 QQ。镜头一帧拍完就关。`,
  })
  console.log('[camera] consent response:', response)
  if (response === 1)
    return 'session'
  if (response === 0)
    return 'once'
  return 'deny'
}

/** Registers the camera consent handlers. Returns disposers for the app shutdown path. */
export function setupCameraLook(context: ReturnType<typeof createContext>['context']) {
  const consent = createScreenConsent(askHuman)

  const disposeConsent = defineInvokeHandler(context, cameraLookConsent, async (input?: CameraLookRequest): Promise<CameraLookConsent> => {
    const reason = input?.reason
    const granted = await consent.allow(reason)
    if (granted)
      cameraAuthorizedUntil = Date.now() + ONE_SHOT_GRANT_MS
    return {
      granted,
      grantedForSession: consent.granted,
      ...(granted ? {} : { error: '主人没有同意这次看摄像头。' }),
    }
  })

  const disposeRevoke = defineInvokeHandler(context, cameraLookRevoke, async () => {
    const revoked = consent.revoke()
    cameraAuthorizedUntil = 0
    return { revoked }
  })

  return {
    consent,
    dispose() {
      disposeConsent?.()
      disposeRevoke?.()
    },
  }
}

export { CAMERA_ASK }
