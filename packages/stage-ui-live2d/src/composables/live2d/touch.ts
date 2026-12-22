/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var headAreaPattern = /head|face/i;
/**
* Resolves the region of a touch.
*
* Author hit areas win when the model declares them. Many models declare
* none, so the head box of the head tracker and the drawable meshes are the
* fallback. The head box is a rectangle, so a point in it must also be on a
* drawable. Otherwise the empty corners beside the face are the head.
*/
function resolveLive2DTouchRegion(input) {
	if (input.hitAreaNames.some((name) => headAreaPattern.test(name))) return "head";
	if (input.hitAreaNames.length > 0) return "body";
	if (!input.insideDrawable) return void 0;
	return input.insideHead ? "head" : "body";
}
/**
* Tells whether a point is inside the mesh of one drawable.
*
* The bounds of a drawable are a box around all its vertices, so a box test
* counts the empty space between a raised arm and the body as the body. The
* mesh is the triangles that the drawable paints, and it follows the outline.
*
* `vertices` holds x, y pairs in the space of the point. `indices` holds three
* vertex indices for each triangle.
*/
function isPointInLive2DMesh(point, vertices, indices) {
	for (let index = 0; index + 2 < indices.length; index += 3) {
		const ax = vertices[indices[index] * 2];
		const ay = vertices[indices[index] * 2 + 1];
		const bx = vertices[indices[index + 1] * 2];
		const by = vertices[indices[index + 1] * 2 + 1];
		const cx = vertices[indices[index + 2] * 2];
		const cy = vertices[indices[index + 2] * 2 + 1];
		if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) === 0) continue;
		const ab = (bx - ax) * (point.y - ay) - (by - ay) * (point.x - ax);
		const bc = (cx - bx) * (point.y - by) - (cy - by) * (point.x - bx);
		const ca = (ax - cx) * (point.y - cy) - (ay - cy) * (point.x - cx);
		if (ab >= 0 && bc >= 0 && ca >= 0 || ab <= 0 && bc <= 0 && ca <= 0) return true;
	}
	return false;
}
var defaultLive2DTouchGestureOptions = Object.freeze({
	tapMaxTravel: 8,
	tapMaxDurationMs: 450,
	patTravel: 70,
	directionSegment: 8,
	turnBackCosine: -.5
});
/**
* Recognizes taps and pats from one pointer.
*
* A **tap** is a press and a release with at most `tapMaxTravel` of travel and
* at most `tapMaxDurationMs` between them. It belongs to the region under the
* press.
*
* A **pat** is a stroke over the head that turns back. Each `patTravel` of
* travel over the head gives one pat, so a longer stroke gives more pats. The
* shape of the stroke does not matter, with one exception: a straight stroke,
* for example a drag from the head down to the body, never turns back, so it
* gives no pat.
*
* How the turn back is found:
*
* 1. The travel over the head is cut into direction samples of
*    `directionSegment` pixels. A sample is the unit vector from its start
*    point to its end point.
* 2. The first sample is the first direction of the stroke.
* 3. Each later sample is compared with the first direction by their dot
*    product, which is the cosine of the angle between them. When the cosine
*    is at most `turnBackCosine`, the stroke turned back.
*
* The comparison is with the first direction, not with the previous sample.
* A circle turns only a few degrees between two samples, so two neighbors
* never look opposite. Against the first direction, a circle turns back after
* about half a turn, and a back-and-forth rub turns back at its first reverse.
*
* Travel before the turn back still counts, so the first pat can come right at
* the turn. The release of a press with a pat gives no tap.
*/
function createLive2DTouchGestureTracker(options = defaultLive2DTouchGestureOptions) {
	let press;
	function down(sample) {
		press = sample.hit ? {
			start: sample,
			last: sample,
			travel: 0,
			patTravel: 0,
			segmentStart: {
				x: sample.x,
				y: sample.y
			},
			firstDirection: void 0,
			turnedBack: false,
			patted: false
		} : void 0;
	}
	/** Closes a direction sample when it is long enough, and checks it against the first direction. */
	function sampleDirection(current, sample) {
		const dx = sample.x - current.segmentStart.x;
		const dy = sample.y - current.segmentStart.y;
		const length = Math.hypot(dx, dy);
		if (length < options.directionSegment) return;
		const direction = {
			x: dx / length,
			y: dy / length
		};
		current.segmentStart = {
			x: sample.x,
			y: sample.y
		};
		if (!current.firstDirection) {
			current.firstDirection = direction;
			return;
		}
		if (direction.x * current.firstDirection.x + direction.y * current.firstDirection.y <= options.turnBackCosine) current.turnedBack = true;
	}
	function move(sample) {
		if (!press) return void 0;
		const step = Math.hypot(sample.x - press.last.x, sample.y - press.last.y);
		press.travel += step;
		press.last = sample;
		if (sample.hit?.region !== "head") {
			press.segmentStart = {
				x: sample.x,
				y: sample.y
			};
			return;
		}
		press.patTravel += step;
		sampleDirection(press, sample);
		if (!press.turnedBack || press.patTravel < options.patTravel) return void 0;
		press.patTravel = 0;
		press.patted = true;
		return {
			...sample.hit,
			gesture: "pat"
		};
	}
	function up(sample) {
		const current = press;
		press = void 0;
		if (!current || current.patted || !current.start.hit) return void 0;
		if (current.travel + Math.hypot(sample.x - current.last.x, sample.y - current.last.y) > options.tapMaxTravel || sample.atMs - current.start.atMs > options.tapMaxDurationMs) return void 0;
		return {
			...current.start.hit,
			gesture: "tap"
		};
	}
	function cancel() {
		press = void 0;
	}
	return {
		down,
		move,
		up,
		cancel
	};
}
var zeroOffsets = Object.freeze({
	angleX: 0,
	angleY: 0,
	angleZ: 0,
	bodyAngleX: 0,
	bodyAngleY: 0,
	eyeSquint: 0
});
/**
* How much a spot reacts to being touched.
*
* Somewhere she can see it coming (shoulders, back of the head) barely registers; hair and the
* feet are jumpy. The weights are relative to the region defaults above, not absolute.
*/
var ZONE_WEIGHT = {
	hair: 1.25,
	head: 1,
	neck: .85,
	chest: .6,
	waist: .7,
	skirt: .5,
	legs: .45,
	feet: 1.1
};
function zoneWeight(touch) {
	return touch.zone && ZONE_WEIGHT[touch.zone] || 1;
}
function impulseFor(touch, startedAt) {
	const side = Math.min(1, Math.max(-1, touch.side));
	if (touch.region === "head" && touch.gesture === "pat") return {
		startedAt,
		attack: .15,
		decay: .7,
		peak: {
			...zeroOffsets,
			angleY: -5,
			angleZ: side * 9,
			eyeSquint: .65
		}
	};
	if (touch.region === "head") return {
		startedAt,
		attack: .05,
		decay: .35,
		peak: {
			...zeroOffsets,
			angleX: -side * 4,
			angleY: -7,
			angleZ: side * 6,
			eyeSquint: .45
		}
	};
	return {
		startedAt,
		attack: .05,
		decay: .3,
		peak: {
			...zeroOffsets,
			angleY: 6,
			bodyAngleX: -side * 4,
			bodyAngleY: -3
		}
	};
}
function scaleImpulse(impulse, weight) {
	if (weight === 1) return impulse;
	const peak = { ...impulse.peak };
	for (const key of Object.keys(peak)) peak[key] = peak[key] * weight;
	return {
		...impulse,
		peak
	};
}
function envelope(impulse, now) {
	const elapsed = now - impulse.startedAt;
	if (elapsed < 0) return 0;
	if (elapsed < impulse.attack) return Math.sin(elapsed / impulse.attack * Math.PI / 2);
	return Math.exp(-(elapsed - impulse.attack) / impulse.decay);
}
/**
* Creates the procedural reaction of one model to touches.
*
* Each touch adds an impulse with a short rise and an exponential decay.
* Repeated pats overlap, so a long stroke keeps the head tilted and the eyes
* narrowed. The sum is bounded, so many fast taps cannot twist the head.
*/
function createLive2DTouchReaction() {
	let impulses = [];
	function trigger(touch, nowSeconds) {
		impulses.push(scaleImpulse(impulseFor(touch, nowSeconds), zoneWeight(touch)));
		if (impulses.length > 8) impulses = impulses.slice(-8);
	}
	function sample(nowSeconds) {
		impulses = impulses.filter((impulse) => nowSeconds - impulse.startedAt < impulse.attack + impulse.decay * 6);
		if (impulses.length === 0) return zeroOffsets;
		const sum = { ...zeroOffsets };
		for (const impulse of impulses) {
			const weight = envelope(impulse, nowSeconds);
			for (const key of Object.keys(sum)) sum[key] += impulse.peak[key] * weight;
		}
		return {
			angleX: Math.min(10, Math.max(-10, sum.angleX)),
			angleY: Math.min(10, Math.max(-10, sum.angleY)),
			angleZ: Math.min(14, Math.max(-14, sum.angleZ)),
			bodyAngleX: Math.min(6, Math.max(-6, sum.bodyAngleX)),
			bodyAngleY: Math.min(6, Math.max(-6, sum.bodyAngleY)),
			eyeSquint: Math.min(.8, Math.max(0, sum.eyeSquint))
		};
	}
	function reset() {
		impulses = [];
	}
	return {
		trigger,
		sample,
		reset
	};
}
/**
* Finds the motion group that answers a touch, when the model has one.
*
* Cubism sample models name these groups `TapBody` or `tap_body`. The match
* ignores case and separators.
*/
function findLive2DTouchMotionGroup(groupNames, region) {
	const wanted = region === "head" ? [
		"taphead",
		"pathead",
		"flickhead"
	] : ["tapbody", "tap"];
	const normalized = groupNames.map((name) => ({
		name,
		key: name.toLowerCase().replace(/[^a-z]/g, "")
	}));
	for (const key of wanted) {
		const match = normalized.find((group) => group.key === key);
		if (match) return match.name;
	}
}

export { headAreaPattern, resolveLive2DTouchRegion, isPointInLive2DMesh, defaultLive2DTouchGestureOptions, createLive2DTouchGestureTracker, zeroOffsets, ZONE_WEIGHT, zoneWeight, impulseFor, scaleImpulse, envelope, createLive2DTouchReaction, findLive2DTouchMotionGroup };
