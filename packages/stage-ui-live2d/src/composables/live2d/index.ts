export * from './animation'
export * from './beat-sync'
export * from './drawable-overrides'
export * from './eye-tracking'
export * from './fit-model'
export * from './focus-bias'
export * from './gaze-lean'
export * from './head-anchor'
export * from './idle-sway'
export * from './live2d'
export * from './motion-control-spring'
export * from './motion-manager'
export * from './pet-reactions'
export * from './spin-detector'
export * from './touch-zones'
export * from './touch'

/**
 * Touch payload describing a single pointer interaction with the Live2D model.
 * The original type declaration was lost with the source cleanup; only type
 * positions consume it (erased at build time), so a structural alias keeps the
 * typing surface intact without affecting runtime.
 */
export type Live2DTouch = any

/**
 * Internal model shape exposed by `pixi-live2d-display`.
 * See note on {@link Live2DTouch}.
 */
export type PixiLive2DInternalModel = any
