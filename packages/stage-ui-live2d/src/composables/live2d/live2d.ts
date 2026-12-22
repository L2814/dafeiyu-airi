/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { defineStore } from "pinia";
import { useLocalStorageManualReset } from "../../../../stage-shared/src/composables/use-local-storage-manual-reset/index";
import { useVersionedLocalStorageManualReset } from "../../../../stage-shared/src/composables/use-versioned-local-storage-manual-reset/index";

var live2dMotionDriver = useLocalStorageManualReset("settings/live2d/motion-driver", "universal");
var live2dEyeTracking = useLocalStorageManualReset("settings/live2d/eye-tracking", true);
/** Offset from model center to the eyes of the model, in percentages of full model width/height */
var live2dModelEyeOffset = useLocalStorageManualReset("settings/live2d/model-eye-offset", {
	x: 0,
	y: 0
});
var live2dIdleAnimationEnabled = useLocalStorageManualReset("settings/live2d/idle-animation-enabled", true);
/** Let the avatar look around while no cursor tracking source is active. */
var live2dForceIdleEyeAnimation = useLocalStorageManualReset("settings/live2d/idle-eye-animation-enabled", true);
var live2dAutoBlinkEnabled = useVersionedLocalStorageManualReset("settings/live2d/auto-blink-enabled", true, {
	defaultVersion: "2.0.0",
	satisfiesVersionBy(beforeVersion, afterVersion) {
		if (beforeVersion === afterVersion) return true;
		return false;
	}
});
var live2dForceAutoBlinkEnabled = useVersionedLocalStorageManualReset("settings/live2d/force-auto-blink-enabled", true, {
	defaultVersion: "2.0.0",
	satisfiesVersionBy(beforeVersion, afterVersion) {
		if (beforeVersion === afterVersion) return true;
		return false;
	}
});
var live2dExpressionEnabled = useLocalStorageManualReset("settings/live2d/expression-enabled", true);
var live2dShadowEnabled = useLocalStorageManualReset("settings/live2d/shadow-enabled", true);
var live2dMaxFps = useLocalStorageManualReset("settings/live2d/max-fps", 60);
var live2dRenderScale = useLocalStorageManualReset("settings/live2d/render-scale", 1);

if (typeof localStorage !== "undefined") {
	try {
		const migratedKey = "settings/live2d/gpu-defaults-migrated-v1";
		if (!localStorage.getItem(migratedKey)) {
			if (live2dRenderScale.value > 1) live2dRenderScale.value = 1;
			if (live2dMaxFps.value === 0) live2dMaxFps.value = 60;
			localStorage.setItem(migratedKey, "1");
		}
	} catch {}
}
function resetState() {
	live2dMotionDriver.reset();
	live2dEyeTracking.reset();
	live2dModelEyeOffset.reset();
	live2dIdleAnimationEnabled.reset();
	live2dForceIdleEyeAnimation.reset();
	live2dAutoBlinkEnabled.reset();
	live2dForceAutoBlinkEnabled.reset();
	live2dExpressionEnabled.reset();
	live2dShadowEnabled.reset();
	live2dMaxFps.reset();
	live2dRenderScale.reset();
}
var useSettingsLive2d = defineStore("settings-live2d", () => {
	return {
		live2dMotionDriver,
		live2dEyeTracking,
		live2dModelEyeOffset,
		live2dIdleAnimationEnabled,
		live2dForceIdleEyeAnimation,
		live2dAutoBlinkEnabled,
		live2dForceAutoBlinkEnabled,
		live2dExpressionEnabled,
		live2dShadowEnabled,
		live2dMaxFps,
		live2dRenderScale,
		resetState
	};
});

export { live2dMotionDriver, live2dEyeTracking, live2dModelEyeOffset, live2dIdleAnimationEnabled, live2dForceIdleEyeAnimation, live2dAutoBlinkEnabled, live2dForceAutoBlinkEnabled, live2dExpressionEnabled, live2dShadowEnabled, live2dMaxFps, live2dRenderScale, resetState, useSettingsLive2d };
