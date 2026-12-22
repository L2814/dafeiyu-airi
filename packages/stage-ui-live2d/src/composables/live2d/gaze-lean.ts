/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var HEAD_GAIN_X = 12;
var HEAD_GAIN_Y = 6;
var BODY_GAIN_X = 3;
/** Gentle articulated lean (LeanInput spans -30..30); ~6 at full deflection is a soft incline. */
var LEAN_GAIN = 6;
var HEAD_ROLL = 3;
/** Head springs quick and lively; body springs slower so it follows the head rather than moving as a block. */
var HEAD_OMEGA = 8;
var HEAD_ZETA = .9;
var BODY_OMEGA = 4;
var BODY_ZETA = 1;
var clamp = (value) => Math.min(1, Math.max(-1, value));
/** Semi-implicit Euler step of a damped spring toward target. Stable for the small bounded dt below. */
function stepSpring(s, target, dt, omega, zeta) {
	const accel = -2 * zeta * omega * s.vel - omega * omega * (s.pos - target);
	s.vel += accel * dt;
	s.pos += s.vel * dt;
}
function createGazeLean(input) {
	const headX = {
		pos: 0,
		vel: 0
	};
	const headY = {
		pos: 0,
		vel: 0
	};
	const bodyX = {
		pos: 0,
		vel: 0
	};
	const bodyY = {
		pos: 0,
		vel: 0
	};
	let lastAt = NaN;
	return {
		sample: (nowSeconds) => {
			const point = input.point();
			const { width, height } = input.size();
			const targetX = point && width > 0 ? clamp((point.x - width / 2) / (width / 2)) : 0;
			const targetY = point && height > 0 ? clamp((point.y - height / 2) / (height / 2)) : 0;
			const dt = Number.isFinite(lastAt) ? Math.min(.033, Math.max(.001, nowSeconds - lastAt)) : .016;
			lastAt = nowSeconds;
			stepSpring(headX, targetX, dt, HEAD_OMEGA, HEAD_ZETA);
			stepSpring(headY, targetY, dt, HEAD_OMEGA, HEAD_ZETA);
			stepSpring(bodyX, targetX, dt, BODY_OMEGA, BODY_ZETA);
			stepSpring(bodyY, targetY, dt, BODY_OMEGA, BODY_ZETA);
			const hx = headX.pos;
			const hy = headY.pos;
			const bx = bodyX.pos;
			const by = bodyY.pos;
			return {
				angleX: hx * HEAD_GAIN_X,
				angleY: -hy * HEAD_GAIN_Y,
				angleZ: -hx * HEAD_ROLL,
				bodyAngleX: bx * BODY_GAIN_X,
				leanInput: by * LEAN_GAIN,
				eyeSquint: 0
			};
		},
		reset: () => {
			headX.pos = headX.vel = headY.pos = headY.vel = 0;
			bodyX.pos = bodyX.vel = bodyY.pos = bodyY.vel = 0;
			lastAt = NaN;
		}
	};
}

export { HEAD_GAIN_X, HEAD_GAIN_Y, BODY_GAIN_X, LEAN_GAIN, HEAD_ROLL, HEAD_OMEGA, HEAD_ZETA, BODY_OMEGA, BODY_ZETA, clamp, stepSpring, createGazeLean };
