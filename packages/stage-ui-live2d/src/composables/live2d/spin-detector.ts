/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var TAU = Math.PI * 2;
function createSpinDetector(options = {}) {
	const windowMs = options.windowMs ?? 2500;
	const needed = (options.turns ?? 1.5) * TAU;
	let centre;
	let previousAngle;
	let swept = 0;
	let windowStart = 0;
	let travelled = 0;
	function reset() {
		centre = void 0;
		previousAngle = void 0;
		swept = 0;
		windowStart = 0;
		travelled = 0;
	}
	return {
		add(point, nowMs) {
			if (!centre) {
				centre = { ...point };
				windowStart = nowMs;
				return false;
			}
			travelled += 1;
			const pull = 1 / Math.min(travelled, 24);
			centre = {
				x: centre.x + (point.x - centre.x) * pull,
				y: centre.y + (point.y - centre.y) * pull
			};
			const angle = Math.atan2(point.y - centre.y, point.x - centre.x);
			if (previousAngle !== void 0) {
				let delta = angle - previousAngle;
				while (delta > Math.PI) delta -= TAU;
				while (delta < -Math.PI) delta += TAU;
				swept += Math.abs(delta);
			}
			previousAngle = angle;
			if (nowMs - windowStart > windowMs) {
				swept = 0;
				windowStart = nowMs;
			}
			if (swept >= needed) {
				const turns = swept / TAU;
				reset();
				return turns > 0 && Number.isFinite(turns);
			}
			return false;
		},
		lastTurns: () => swept / TAU,
		reset
	};
}

export { TAU, createSpinDetector };
