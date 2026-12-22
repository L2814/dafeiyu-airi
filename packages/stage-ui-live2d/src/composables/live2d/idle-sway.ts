/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var SWAY = {
	bodyX: {
		amp: 3.5,
		freq: 1.05,
		phase: .9
	},
	bodyZ: {
		amp: 2.5,
		freq: .85,
		phase: -.4
	},
	headX: {
		amp: 2,
		freq: 1.1,
		phase: 0
	},
	headY: {
		amp: 1.2,
		freq: 1.3,
		phase: .4
	},
	headZ: {
		amp: 1.5,
		freq: .9,
		phase: -.2
	}
};
/**
* The sway angles at time `t` (seconds), scaled by `k`. Pure so it can be applied either inside the
* motion update or — for models whose physics overwrite the body/head angles after the motion
* plugins — right before the model renders.
*/
function computeIdleSwayOffsets(t, k) {
	const wave = (s) => s.amp * k * Math.sin(t * s.freq + s.phase);
	return {
		bodyX: wave(SWAY.bodyX),
		bodyZ: wave(SWAY.bodyZ),
		headX: wave(SWAY.headX),
		headY: wave(SWAY.headY),
		headZ: wave(SWAY.headZ)
	};
}

var SPEECH_SWAY = {
	bodyX: {
		amp: 4.5,
		freq: 1.55,
		phase: .4
	},
	bodyZ: {
		amp: 3.4,
		freq: 1.25,
		phase: -.6
	},
	headX: {
		amp: 4.2,
		freq: 1.75,
		phase: .2
	},
	headY: {
		amp: 3.2,
		freq: 2.35,
		phase: .8
	},
	headZ: {
		amp: 4.8,
		freq: 1.45,
		phase: -.3
	}
};
/**
* Post-physics speech-cadence head nods, tilts, and shoulder rhythm scaled by `speechWeight`
* (0..1) and `mouthNorm` (0..1). Keeps the character visibly expressive during TTS playback even
* when Cubism physics overwrite ParamAngle/ParamBodyAngle from the motion phase.
*/
function computeSpeechSwayOffsets(t, speechWeight, mouthNorm = 0) {
	const k = Math.max(0, Math.min(1, Number(speechWeight) || 0));
	const m = Math.max(0, Math.min(1, Number(mouthNorm) || 0));
	const wave = (s, boost = 1) => s.amp * k * boost * Math.sin(t * s.freq + s.phase);
	const emphasis = 0.85 + 0.55 * m;
	const nodAccent = -2.4 * k * m * (0.5 + 0.5 * Math.sin(t * 5.2));
	return {
		bodyX: wave(SPEECH_SWAY.bodyX, 0.9 + 0.25 * m),
		bodyZ: wave(SPEECH_SWAY.bodyZ, 0.9 + 0.25 * m),
		headX: wave(SPEECH_SWAY.headX, emphasis),
		headY: wave(SPEECH_SWAY.headY, emphasis) + nodAccent,
		headZ: wave(SPEECH_SWAY.headZ, emphasis)
	};
}

export { SWAY, SPEECH_SWAY, computeIdleSwayOffsets, computeSpeechSwayOffsets };
