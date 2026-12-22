/* Recovered from the pre-cleanup renderer bundle (//#region preserved source); PetClip/clipUrl re-added for
   the current PetPrototype.vue, which imports them. */
export type PetClip =
  | 'bow' | 'click-shy' | 'click-tickle' | 'click-wave' | 'drag-hang' | 'fan'
  | 'idle-breath' | 'leap' | 'look-around' | 'pace' | 'perch-rest'
  | 'sleep-loop' | 'sleep-start' | 'sleep-wake' | 'squat' | 'startle-wake'
  | 'startled' | 'stretch' | 'trot' | 'trot-side' | 'typing' | 'yawn'

/** Clips live under the app's public directory, so a document-relative URL works in the packaged file:// build. */
export function clipUrl(clip: PetClip): string {
  return `./pet/${clip}.webm`
}

/** Clips she may drift into while nothing is happening, in no particular order. */
var IDLE_CLIPS = [
	"look-around",
	"stretch",
	"yawn",
	"fan",
	"pace"
];
/**
* Touch responses. The order matters: the first one is the ordinary reaction, the rest are
* rarer, so repeated taps feel like discovering something rather than a fixed animation.
*/
var CLICK_CLIPS = [
	"click-wave",
	"click-wave",
	"click-shy",
	"click-tickle",
	"startled"
];
/**
* Picks the next idle clip. `seed` is injected (normally `Date.now()`) so tests can be
* deterministic; `last` is skipped so she never plays the same filler twice in a row.
*/
function pickIdleClip(seed, last) {
	const pool = last ? IDLE_CLIPS.filter((clip) => clip !== last) : IDLE_CLIPS;
	const usable = pool.length > 0 ? pool : IDLE_CLIPS;
	return usable[Math.abs(Math.trunc(seed)) % usable.length] ?? "look-around";
}
/** Repeated taps walk further down `CLICK_CLIPS` before wrapping, which keeps the rarest ones rare. */
function pickClickClip(seed, taps) {
	return CLICK_CLIPS[(Math.abs(Math.trunc(seed)) % CLICK_CLIPS.length + Math.max(0, taps - 1)) % CLICK_CLIPS.length] ?? "click-wave";
}

export { IDLE_CLIPS, CLICK_CLIPS, pickIdleClip, pickClickClip };
