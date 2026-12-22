/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { sampleLive2DBreath } from "../../stores/motion-control";
import { useLive2DIdleEyeFocus } from "./animation";
import { live2dIdleAnimationEnabled, live2dForceIdleEyeAnimation, live2dAutoBlinkEnabled, live2dForceAutoBlinkEnabled, live2dExpressionEnabled } from "./live2d";
import { live2DPoseAngleDegrees } from "./focus-bias";

var clamp01 = (value) => Math.min(1, Math.max(0, value));
/**
* Disables the periodic breath pass that the Cubism runtime applies after AIRI's motion plugins.
*/
function disableLive2DSdkBreath(internalModel) {
	delete internalModel.breath;
}
/**
* Applies AIRI's manual breath curve after normal motion updates.
*
* A release restores the configured static breath value once. Normal model
* motion can own the parameter again on later frames.
*/
function useMotionUpdatePluginBreathControl(control, nowMs = Date.now) {
	let activeOwnerId = null;
	return (ctx) => {
		const state = control.value;
		if (!state.active) {
			if (activeOwnerId !== null) ctx.model.setParameterValueById("ParamBreath", ctx.modelParameters.value.breath);
			activeOwnerId = null;
			return;
		}
		activeOwnerId = state.ownerId;
		const elapsedSeconds = Math.max(0, nowMs() - state.startedAtMs) / 1e3;
		const sample = sampleLive2DBreath(state.options, elapsedSeconds);
		ctx.model.setParameterValueById("ParamBreath", sample.value);
	};
}
function useLive2DMotionManagerUpdate(options) {
	const { internalModel, motionManager, modelParameters, live2dEyeTrackingEnabled, live2dEyeFocusSourceActive, live2dIdleAnimationEnabled, live2dForceIdleEyeAnimation, live2dAutoBlinkEnabled, live2dForceAutoBlinkEnabled, lastUpdateTime } = options;
	const prePlugins = [];
	const postPlugins = [];
	const finalPlugins = [];
	function register(plugin, stage = "pre") {
		if (stage === "pre") prePlugins.push(plugin);
		else if (stage === "final") finalPlugins.push(plugin);
		else postPlugins.push(plugin);
	}
	function runPlugins(plugins, ctx) {
		for (const plugin of plugins) {
			if (ctx.handled) break;
			plugin(ctx);
		}
	}
	function hookUpdate(model, now, hookedUpdate) {
		const timeDelta = lastUpdateTime.value ? now - lastUpdateTime.value : 0;
		const selectedMotionGroup = localStorage.getItem("selected-runtime-motion-group");
		const isIdleMotion = !motionManager.state.currentGroup || motionManager.state.currentGroup === motionManager.groups.idle || !!selectedMotionGroup && motionManager.state.currentGroup === selectedMotionGroup;
		const ctx = {
			model,
			now,
			timeDelta,
			hookedUpdate,
			internalModel,
			motionManager,
			modelParameters,
			live2dEyeTrackingEnabled,
			live2dEyeFocusSourceActive,
			live2dIdleAnimationEnabled,
			live2dForceIdleEyeAnimation,
			live2dAutoBlinkEnabled,
			live2dForceAutoBlinkEnabled,
			isIdleMotion,
			handled: false,
			markHandled: () => {
				ctx.handled = true;
			}
		};
		runPlugins(prePlugins, ctx);
		if (!ctx.handled && ctx.hookedUpdate) {
			if (ctx.hookedUpdate.call(motionManager, model, now)) ctx.handled = true;
		}
		runPlugins(postPlugins, ctx);
		for (const plugin of finalPlugins) plugin(ctx);
		lastUpdateTime.value = now;
		return ctx.handled;
	}
	return {
		register,
		hookUpdate
	};
}
var beatSyncStiffness = 120;
var beatSyncDamping = 16;
var beatSyncMass = 1;
var beatSyncMaximumFrameSeconds = .05;
var beatSyncMaximumStepSeconds = 1 / 120;
/** Moves `position` one frame toward `target`, and returns the new position. */
function stepBeatSyncSpring(position, target, velocity, timeDelta) {
	const frameSeconds = Math.min(Math.max(timeDelta, 0), beatSyncMaximumFrameSeconds);
	const stepCount = Math.max(1, Math.ceil(frameSeconds / beatSyncMaximumStepSeconds));
	const stepSeconds = frameSeconds / stepCount;
	let next = position;
	for (let step = 0; step < stepCount; step += 1) {
		const accel = (beatSyncStiffness * (target - next) - beatSyncDamping * velocity.value) / beatSyncMass;
		velocity.value = velocity.value + accel * stepSeconds;
		next = next + velocity.value * stepSeconds;
	}
	if (Math.abs(target - next) < .01 && Math.abs(velocity.value) < .01) {
		velocity.value = 0;
		return target;
	}
	return next;
}
/**
* Creates the two Beat Sync plugins. They decide once per frame who moves the head.
*
* - `pre` runs in the pre phase. Without a manual pose, it springs the head angles toward the Beat Sync targets.
* - `layer` runs in the final phase after the manual-control plugin. With a manual pose, for example from the
*   MAGIC driver, it springs the beat offset from the base angles and adds it, because the pose writes absolute
*   head angles and hides anything that the pre phase wrote.
*
* Only `pre` advances the springs, once per frame. It springs the beat offset on every frame, whoever owns the head.
* The manual-control plugin can start or end a pose between the two plugins. `layer` adds the offset when the pose
* wrote the head in this frame, or when `pre` left the head to a pose at the start of it.
*/
function useMotionUpdatePluginsBeatSync(beatSync, isLayered) {
	let layered = false;
	const offset = {
		y: 0,
		z: 0
	};
	const offsetVelocity = {
		y: { value: 0 },
		z: { value: 0 }
	};
	const pre = (ctx) => {
		layered = isLayered();
		beatSync.updateTargets();
		const targetOffset = beatSync.targetOffsets();
		offset.y = stepBeatSyncSpring(offset.y, targetOffset.y, offsetVelocity.y, ctx.timeDelta);
		offset.z = stepBeatSyncSpring(offset.z, targetOffset.z, offsetVelocity.z, ctx.timeDelta);
		if (layered) {
			beatSync.velocityX.value = 0;
			beatSync.velocityY.value = offsetVelocity.y.value;
			beatSync.velocityZ.value = offsetVelocity.z.value;
			return;
		}
		const paramAngleX = stepBeatSyncSpring(ctx.model.getParameterValueById("ParamAngleX"), beatSync.targetX.value, beatSync.velocityX, ctx.timeDelta);
		const paramAngleY = stepBeatSyncSpring(ctx.model.getParameterValueById("ParamAngleY"), beatSync.targetY.value, beatSync.velocityY, ctx.timeDelta);
		const paramAngleZ = stepBeatSyncSpring(ctx.model.getParameterValueById("ParamAngleZ"), beatSync.targetZ.value, beatSync.velocityZ, ctx.timeDelta);
		ctx.model.setParameterValueById("ParamAngleX", paramAngleX);
		ctx.model.setParameterValueById("ParamAngleY", paramAngleY);
		ctx.model.setParameterValueById("ParamAngleZ", paramAngleZ);
	};
	const layer = (ctx) => {
		if (!layered && !isLayered()) return;
		if (offset.y) ctx.model.addParameterValueById("ParamAngleY", offset.y);
		if (offset.z) ctx.model.addParameterValueById("ParamAngleZ", offset.z);
	};
	return {
		pre,
		layer
	};
}
function useMotionUpdatePluginIdleDisable(idleEyeFocus = useLive2DIdleEyeFocus()) {
	return (ctx) => {
		if (ctx.handled) return;
		if (!ctx.live2dIdleAnimationEnabled.value && ctx.isIdleMotion) {
			ctx.motionManager.stopAllMotions();
			if (ctx.live2dForceIdleEyeAnimation.value && (!ctx.live2dEyeTrackingEnabled.value || !ctx.live2dEyeFocusSourceActive.value)) idleEyeFocus.update(ctx.internalModel, ctx.now);
			if (ctx.internalModel.eyeBlink != null) ctx.internalModel.eyeBlink.updateParameters(ctx.model, ctx.timeDelta / 1e3);
			ctx.model.setParameterValueById("ParamEyeLOpen", ctx.modelParameters.value.leftEyeOpen);
			ctx.model.setParameterValueById("ParamEyeROpen", ctx.modelParameters.value.rightEyeOpen);
			ctx.markHandled();
		}
	};
}
function useMotionUpdatePluginIdleFocus(idleEyeFocus = useLive2DIdleEyeFocus()) {
	return (ctx) => {
		if (!ctx.isIdleMotion || ctx.handled) return;
		if (!ctx.live2dForceIdleEyeAnimation.value) return;
		if (ctx.live2dEyeTrackingEnabled.value && ctx.live2dEyeFocusSourceActive.value) return;
		idleEyeFocus.update(ctx.internalModel, ctx.now);
	};
}
function useMotionUpdatePluginAutoEyeBlink(live2dExpressionEnabled) {
	const blinkState = {
		phase: "idle",
		progress: 0,
		startLeft: 1,
		startRight: 1,
		delayMs: 0,
		openDurationMs: 300
	};
	let preBlinkLeft = 1;
	let preBlinkRight = 1;
	const blinkCloseDuration = 75;
	const minBlinkOpenDuration = 150;
	const minDelay = 3e3;
	const randomBlinkOpenDuration = () => minBlinkOpenDuration + Math.random() * 150;
	function resetBlinkState() {
		blinkState.phase = "idle";
		blinkState.progress = 0;
		blinkState.delayMs = minDelay + Math.random() * 5e3;
	}
	resetBlinkState();
	function easeOutQuad(t) {
		return 1 - (1 - t) * (1 - t);
	}
	function easeInQuad(t) {
		return t * t;
	}
	function updateForcedBlink(dt, baseLeft, baseRight) {
		if (blinkState.phase === "idle") {
			blinkState.delayMs = Math.max(0, blinkState.delayMs - dt);
			if (blinkState.delayMs === 0) {
				blinkState.phase = "closing";
				blinkState.progress = 0;
				blinkState.startLeft = baseLeft;
				blinkState.startRight = baseRight;
			}
			return {
				eyeLOpen: baseLeft,
				eyeROpen: baseRight
			};
		}
		if (blinkState.phase === "closing") {
			blinkState.progress = Math.min(1, blinkState.progress + dt / blinkCloseDuration);
			const eased = easeOutQuad(blinkState.progress);
			const eyeLOpen = clamp01(blinkState.startLeft * (1 - eased));
			const eyeROpen = clamp01(blinkState.startRight * (1 - eased));
			if (blinkState.progress >= 1) {
				blinkState.phase = "opening";
				blinkState.progress = 0;
				blinkState.openDurationMs = randomBlinkOpenDuration();
			}
			return {
				eyeLOpen,
				eyeROpen
			};
		}
		blinkState.progress = Math.min(1, blinkState.progress + dt / blinkState.openDurationMs);
		const eased = easeInQuad(blinkState.progress);
		const eyeLOpen = clamp01(blinkState.startLeft * eased);
		const eyeROpen = clamp01(blinkState.startRight * eased);
		if (blinkState.progress >= 1) resetBlinkState();
		return {
			eyeLOpen,
			eyeROpen
		};
	}
	return (ctx) => {
		if (!live2dExpressionEnabled?.value) {
			if (!ctx.isIdleMotion || ctx.handled && !ctx.live2dForceAutoBlinkEnabled.value) return;
			const baseLeft = clamp01(ctx.modelParameters.value.leftEyeOpen);
			const baseRight = clamp01(ctx.modelParameters.value.rightEyeOpen);
			if (!ctx.live2dAutoBlinkEnabled.value) {
				resetBlinkState();
				ctx.model.setParameterValueById("ParamEyeLOpen", baseLeft);
				ctx.model.setParameterValueById("ParamEyeROpen", baseRight);
				ctx.markHandled();
				return;
			}
			if (ctx.live2dForceAutoBlinkEnabled.value || !ctx.internalModel.eyeBlink) {
				const { eyeLOpen, eyeROpen } = updateForcedBlink(ctx.timeDelta * 1e3 || 16, baseLeft, baseRight);
				ctx.model.setParameterValueById("ParamEyeLOpen", eyeLOpen);
				ctx.model.setParameterValueById("ParamEyeROpen", eyeROpen);
				ctx.markHandled();
				return;
			}
			ctx.internalModel.eyeBlink.updateParameters(ctx.model, ctx.timeDelta / 1e3);
			const blinkLeft = ctx.model.getParameterValueById("ParamEyeLOpen");
			const blinkRight = ctx.model.getParameterValueById("ParamEyeROpen");
			ctx.model.setParameterValueById("ParamEyeLOpen", clamp01(blinkLeft * baseLeft));
			ctx.model.setParameterValueById("ParamEyeROpen", clamp01(blinkRight * baseRight));
			ctx.markHandled();
			return;
		}
		if (!ctx.isIdleMotion) return;
		const baseLeft = clamp01(ctx.modelParameters.value.leftEyeOpen);
		const baseRight = clamp01(ctx.modelParameters.value.rightEyeOpen);
		if (!ctx.live2dAutoBlinkEnabled.value) {
			resetBlinkState();
			const currentLeft = ctx.model.getParameterValueById("ParamEyeLOpen");
			const currentRight = ctx.model.getParameterValueById("ParamEyeROpen");
			ctx.model.setParameterValueById("ParamEyeLOpen", clamp01(currentLeft * baseLeft));
			ctx.model.setParameterValueById("ParamEyeROpen", clamp01(currentRight * baseRight));
			return;
		}
		if (!ctx.live2dForceAutoBlinkEnabled.value && ctx.internalModel.eyeBlink != null) {
			resetBlinkState();
			const currentLeft = ctx.model.getParameterValueById("ParamEyeLOpen");
			const currentRight = ctx.model.getParameterValueById("ParamEyeROpen");
			ctx.model.setParameterValueById("ParamEyeLOpen", clamp01(currentLeft * baseLeft));
			ctx.model.setParameterValueById("ParamEyeROpen", clamp01(currentRight * baseRight));
			return;
		}
		const currentLeft = ctx.model.getParameterValueById("ParamEyeLOpen");
		const currentRight = ctx.model.getParameterValueById("ParamEyeROpen");
		const BLINK_THRESHOLD = .15;
		if (blinkState.phase === "idle" && currentLeft <= BLINK_THRESHOLD && currentRight <= BLINK_THRESHOLD) {
			resetBlinkState();
			return;
		}
		if (blinkState.phase === "idle") {
			preBlinkLeft = currentLeft;
			preBlinkRight = currentRight;
		}
		const wasActive = blinkState.phase !== "idle";
		const { eyeLOpen: blinkFactorL, eyeROpen: blinkFactorR } = updateForcedBlink(ctx.timeDelta * 1e3 || 16, 1, 1);
		if (wasActive && blinkState.phase === "idle") {
			ctx.model.setParameterValueById("ParamEyeLOpen", clamp01(preBlinkLeft * baseLeft));
			ctx.model.setParameterValueById("ParamEyeROpen", clamp01(preBlinkRight * baseRight));
			return;
		}
		if (blinkState.phase === "idle") return;
		ctx.model.setParameterValueById("ParamEyeLOpen", clamp01(preBlinkLeft * blinkFactorL * baseLeft));
		ctx.model.setParameterValueById("ParamEyeROpen", clamp01(preBlinkRight * blinkFactorR * baseRight));
	};
}
/** Window placement, as one comparable string. Empty where there is no window. */
function windowPlacement() {
	if (typeof window === "undefined") return "";
	return `${window.screenX},${window.screenY},${window.outerWidth},${window.outerHeight}`;
}
/**
* Narrows the eyes while the screen brightens faster than the model has adapted
* to it.
*
* The signal is the gap between a fast and a slow follower of the measured
* screen level, never the level itself. A desktop that simply stays bright
* leaves both followers together and the eyes fully open, while a switch from a
* dark window to a bright one opens a gap that closes again over a few seconds.
* Driving this from the level instead would hold the eyes half shut for as long
* as a bright application sits in front, which is the ordinary case rather than
* a rare one.
*
* Register at `final` after the blink plugin. This one only multiplies, so a
* blink still closes the eyes completely and the squint lowers the value the
* blink returns to. The floor keeps the eyes clear of the blink plugin's
* `BLINK_THRESHOLD`, below which it stops blinking altogether.
*
* @param exposure - Perceptual level of the light near the character for this
* frame, from 0 to 1. A screen-wide mean would let a bright window far from
* the character reach its eyes.
* @param amount - How much of the gap reaches the eyes. 0 disables the effect.
*/
function useMotionUpdatePluginLightSquint(exposure, amount, placement = windowPlacement) {
	/**
	* Follower time constants, in seconds.
	*
	* `fast` is the light arriving now. `slow` is what the eye has adapted to,
	* and it moves at two different speeds because the eye does: getting used to
	* brighter surroundings takes seconds, while getting used to darker ones runs
	* for minutes. So a bright spell followed by a short dark one leaves the eye
	* still light-adapted, and the next brightening barely registers.
	*
	* The dark figure is compressed from the five to ten minutes a real cone
	* phase takes. A character that stayed unreactive that long would read as
	* broken, and ninety seconds already makes a few seconds of dark count for
	* almost nothing, which is the case this models.
	*/
	const fastSeconds = .15;
	const adaptToLightSeconds = 4;
	const adaptToDarkSeconds = 90;
	/**
	* Lifts small gaps. A light change reads by its ratio rather than its
	* difference, so an everyday window switch has to count for more than its
	* size or it never becomes visible.
	*/
	const gapExponent = .6;
	/**
	* The lowest value the eyes may reach. The blink plugin stops blinking once
	* both eyes sit at or below 0.15, so the squint has to stop above it.
	*/
	const minimumEyeOpen = .2;
	/**
	* Recovery speeds, in squint per second.
	*
	* The eyes open at a steady rate and then clear the last of it quickly. The
	* follower gap decays exponentially, and releasing on that curve instead left
	* the eyes a few percent short of open for the better part of ten seconds,
	* which reads as never quite recovering. The release ignores the gap for that
	* reason and runs on its own schedule, so it always arrives.
	*/
	const releasePerSecond = .25;
	const quickFinishBelow = .12;
	const quickFinishPerSecond = 1.2;
	/**
	* How long the eyes stay out of it after the window last moved, in seconds.
	* Long enough for both followers to take in the newly uncovered desktop.
	*/
	const settleSeconds = .4;
	let fast;
	let slow;
	/** Read on the first active frame, so an idle frame does not build the string. */
	let lastPlacement;
	let settleRemaining = 0;
	/** Current squint depth, from 0 to 1. The gap drives it up; the release brings it back. */
	let squintLevel = 0;
	let lastProposed = 0;
	const lastApplied = /* @__PURE__ */ new Map();
	/**
	* Hands the eyes back to whatever wrote them before this plugin did.
	*
	* Every other plugin rewrites these parameters each frame, but a model whose
	* motion carries no eye curves would otherwise keep the last narrowed value.
	* A value the plugin no longer recognizes was written by someone else since,
	* and is left alone.
	*/
	function releaseEyes(ctx) {
		for (const [id, applied] of lastApplied) if (ctx.model.getParameterValueById(id) === applied.written) ctx.model.setParameterValueById(id, applied.base);
		lastApplied.clear();
	}
	return (ctx) => {
		const level = clamp01(exposure());
		const strength = Math.max(0, amount());
		if (fast === void 0 || slow === void 0 || strength === 0) {
			fast = level;
			slow = level;
			squintLevel = 0;
			lastProposed = 0;
			lastPlacement = void 0;
			settleRemaining = 0;
			releaseEyes(ctx);
			return;
		}
		if (lastPlacement === void 0) lastPlacement = placement();
		const dt = Math.min(Math.max(ctx.timeDelta, 0), .1);
		const currentPlacement = placement();
		if (currentPlacement !== lastPlacement) {
			lastPlacement = currentPlacement;
			settleRemaining = settleSeconds;
		}
		const settling = settleRemaining > 0;
		if (settling) {
			settleRemaining -= dt;
			fast = level;
			slow = level;
		} else {
			fast += (level - fast) * (1 - Math.exp(-dt / fastSeconds));
			const adaptSeconds = level > slow ? adaptToLightSeconds : adaptToDarkSeconds;
			slow += (level - slow) * (1 - Math.exp(-dt / adaptSeconds));
		}
		const proposed = settling ? 0 : clamp01(Math.max(0, fast - slow) ** gapExponent * strength);
		const brightening = proposed > lastProposed;
		lastProposed = proposed;
		if (brightening && proposed > squintLevel) squintLevel = proposed;
		else squintLevel = Math.max(0, squintLevel - (squintLevel < quickFinishBelow ? quickFinishPerSecond : releasePerSecond) * dt);
		const squint = squintLevel;
		if (squint === 0) {
			releaseEyes(ctx);
			return;
		}
		const openness = 1 - squint;
		for (const id of ["ParamEyeLOpen", "ParamEyeROpen"]) {
			const base = baseFor(id, ctx);
			const written = Math.max(Math.min(base, minimumEyeOpen), clamp01(base * openness));
			ctx.model.setParameterValueById(id, written);
			lastApplied.set(id, {
				base,
				written
			});
		}
	};
	/**
	* The value to narrow, which is whatever the motion, blink and expression
	* plugins left on the parameter this frame.
	*
	* On a frame where none of them wrote, the parameter still holds this
	* plugin's own output from the previous frame. Narrowing that again would
	* compound every frame until the eyes shut, so a value this plugin recognizes
	* as its own resolves back to the base it came from.
	*/
	function baseFor(id, ctx) {
		const current = ctx.model.getParameterValueById(id);
		const applied = lastApplied.get(id);
		return applied && current === applied.written ? applied.base : current;
	}
}
/**
* Post-plugin that applies expression parameter overrides from the expression
* store onto the Live2D model every frame.
*
* This plugin intentionally ignores `ctx.handled` so that expression values
* are always applied on top of whatever the motion / blink plugins produced.
* It also does NOT call `ctx.markHandled()` so it never blocks other plugins.
*/
function useMotionUpdatePluginExpression(expressions) {
	return (ctx) => {
		expressions.apply(ctx.model);
	};
}
/**
* Applies the active manual pose after normal Live2D motion updates.
*
* The normalized joystick range maps to each standard parameter range. Models
* that omit one of these parameters ignore that write through the Cubism API.
*/
function useMotionUpdatePluginManualControl(control, spring, focusBias) {
	return (ctx) => {
		let state = control.value;
		if (focusBias) {
			focusBias.controller.step(state.active ? focusBias.target() : void 0, ctx.timeDelta);
			if (state.active) state = {
				...state,
				pose: focusBias.controller.apply(state.pose)
			};
		}
		const output = spring.step(state, ctx.timeDelta);
		if (!output.active) return;
		const { eyeX, eyeY, eyeSquint, headX, headY, headZ, bodyX, bodyY, bodyZ, mouthForm, mouthOpen } = output.pose;
		ctx.model.setParameterValueById("ParamEyeBallX", eyeX);
		ctx.model.setParameterValueById("ParamEyeBallY", eyeY);
		const remainingEyeOpen = 1 - eyeSquint;
		ctx.model.setParameterValueById("ParamEyeLOpen", ctx.model.getParameterValueById("ParamEyeLOpen") * remainingEyeOpen);
		ctx.model.setParameterValueById("ParamEyeROpen", ctx.model.getParameterValueById("ParamEyeROpen") * remainingEyeOpen);
		ctx.model.setParameterValueById("ParamAngleX", headX * live2DPoseAngleDegrees.head);
		ctx.model.setParameterValueById("ParamAngleY", headY * live2DPoseAngleDegrees.head);
		ctx.model.setParameterValueById("ParamAngleZ", headZ * live2DPoseAngleDegrees.head);
		ctx.model.setParameterValueById("ParamBodyAngleX", bodyX * live2DPoseAngleDegrees.body);
		ctx.model.setParameterValueById("ParamBodyAngleY", bodyY * live2DPoseAngleDegrees.body);
		ctx.model.setParameterValueById("ParamBodyAngleZ", bodyZ * live2DPoseAngleDegrees.body);
		ctx.model.setParameterValueById("ParamMouthForm", mouthForm);
		ctx.model.setParameterValueById("ParamMouthOpenY", mouthOpen);
	};
}
/**
* Final-phase plugin that owns ParamMouthOpenY while speech is active and
* smoothly cross-fades back to the motion-driven value when speech ends.
*
* `nowSpeaking` (not `mouthOpenSize > 0`) is the speech boundary, so silent
* gaps between phonemes write 0 directly instead of triggering the release.
*
* After the release tail elapses, the plugin keeps forcing ParamMouthOpenY to 0
* for a short handoff hold (HANDOFF_HOLD_MS) before handing control back to
* motion/expression plugins. This reliably closes the mouth after speech even
* when an idle motion curve leaves a non-zero resting value, while still
* letting idle mouth expressions take over shortly after speech ends (rather
* than overriding them forever).
*/
function useMotionUpdatePluginLipSync(mouthOpenSize, nowSpeaking) {
	const RELEASE_DURATION_MS = 200;
	const HANDOFF_HOLD_MS = 500;
	let releaseRemainingMs = 0;
	let handoffRemainingMs = 0;
	let lastForcedValue = 0;
	const smoothstep = (t) => t * t * (3 - 2 * t);
	return (ctx) => {
		if (nowSpeaking.value) {
			lastForcedValue = mouthOpenSize.value;
			releaseRemainingMs = RELEASE_DURATION_MS;
			handoffRemainingMs = HANDOFF_HOLD_MS;
			ctx.model.setParameterValueById("ParamMouthOpenY", mouthOpenSize.value);
			return;
		}
		if (releaseRemainingMs <= 0) {
			if (handoffRemainingMs > 0) {
				handoffRemainingMs = Math.max(0, handoffRemainingMs - ctx.timeDelta * 1e3);
				ctx.model.setParameterValueById("ParamMouthOpenY", 0);
			}
			return;
		}
		releaseRemainingMs = Math.max(0, releaseRemainingMs - ctx.timeDelta * 1e3);
		const blend = smoothstep(1 - releaseRemainingMs / RELEASE_DURATION_MS);
		const motionValue = ctx.model.getParameterValueById("ParamMouthOpenY");
		const blended = lastForcedValue * (1 - blend) + motionValue * blend;
		ctx.model.setParameterValueById("ParamMouthOpenY", blended);
	};
}
/**
* Additive parameter writer that does not drift.
*
* `addParameterValueById` adds to whatever the parameter currently holds. The idle motion resets the
* head/eye/breath curves every frame, but it does NOT touch the body-angle parameters — so a sustained
* additive offset (a gaze lean, a slow sway) would stack on its own previous output frame after frame
* until the body pins at the parameter limit and stays there. This remembers, per parameter, the base
* it started from and the value it wrote; when the next frame still holds exactly that written value
* (nothing else moved it), it resolves back to the base before adding the new offset. A motion that
* DID reset the parameter is detected (current !== last written) and its fresh value becomes the new
* base, so the offset always layers on top of the live motion instead of compounding.
*/
function createLive2DAdditiveParameterWriter() {
	const last = /* @__PURE__ */ new Map();
	return (model, id, offset) => {
		const current = model.getParameterValueById(id);
		const prev = last.get(id);
		const base = prev && current === prev.written ? prev.base : current;
		const written = base + offset;
		model.setParameterValueById(id, written);
		last.set(id, {
			base,
			written
		});
	};
}
/**
* Restores the body-angle parameters to rest at the start of the final phase while idle.
*
* The idle motion animates the head, eyes, breath and mouth but never the body angles, so those
* parameters keep whatever value they were left at. Several final-phase plugins (touch reaction,
* idle sway, gaze lean) each ADD their contribution every frame; without a reset the contributions
* stack on the previous frame's total and ratchet the body to the parameter limit, where it pins
* and reads as a frozen pose. Resetting to rest first means each frame's body pose is exactly the
* sum of the live contributions. Registered before the manual-control plugin so an active pose
* still writes its absolute body angles on top, and gated on idle so a motion that DOES animate the
* body keeps its curves.
*/
function useMotionUpdatePluginBodyRest() {
	return (ctx) => {
		if (!ctx.isIdleMotion) return;
		ctx.model.setParameterValueById("ParamBodyAngleX", 0);
		ctx.model.setParameterValueById("ParamBodyAngleY", 0);
		ctx.model.setParameterValueById("ParamBodyAngleZ", 0);
	};
}
/**
* Final-phase plugin that adds the touch reaction on top of all other motion.
*
* It adds to the parameters instead of writing them, so a pat tilts the head
* of an idle motion, a MAGIC pose, and a manual pose the same way.
*/
function useMotionUpdatePluginTouchReaction(sample) {
	const addBody = createLive2DAdditiveParameterWriter();
	return (ctx) => {
		const offsets = sample(ctx.now);
		if (offsets.angleX) ctx.model.addParameterValueById("ParamAngleX", offsets.angleX);
		if (offsets.angleY) ctx.model.addParameterValueById("ParamAngleY", offsets.angleY);
		if (offsets.angleZ) ctx.model.addParameterValueById("ParamAngleZ", offsets.angleZ);
		addBody(ctx.model, "ParamBodyAngleX", offsets.bodyAngleX ?? 0);
		addBody(ctx.model, "ParamBodyAngleY", offsets.bodyAngleY ?? 0);
		if (offsets.eyeSquint) {
			const remaining = 1 - offsets.eyeSquint;
			ctx.model.setParameterValueById("ParamEyeLOpen", ctx.model.getParameterValueById("ParamEyeLOpen") * remaining);
			ctx.model.setParameterValueById("ParamEyeROpen", ctx.model.getParameterValueById("ParamEyeROpen") * remaining);
		}
	};
}

export { clamp01, disableLive2DSdkBreath, useMotionUpdatePluginBreathControl, useLive2DMotionManagerUpdate, beatSyncStiffness, beatSyncDamping, beatSyncMass, beatSyncMaximumFrameSeconds, beatSyncMaximumStepSeconds, stepBeatSyncSpring, useMotionUpdatePluginsBeatSync, useMotionUpdatePluginIdleDisable, useMotionUpdatePluginIdleFocus, useMotionUpdatePluginAutoEyeBlink, windowPlacement, useMotionUpdatePluginLightSquint, useMotionUpdatePluginExpression, useMotionUpdatePluginManualControl, useMotionUpdatePluginLipSync, createLive2DAdditiveParameterWriter, useMotionUpdatePluginBodyRest, useMotionUpdatePluginTouchReaction };
