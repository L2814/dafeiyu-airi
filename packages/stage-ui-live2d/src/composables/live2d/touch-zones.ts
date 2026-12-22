/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/**
* The body is not one button.
*
* Until now a touch was either 'head' or 'body', which is enough to pick a motion but not
* enough to feel like a person: petting her hair and poking her waist got the same answer.
* This module turns the model's part names into eight regions and keeps the intimacy ledger
* that decides how much of it she tolerates.
*
* Pure on purpose: the renderer knows which part is under the cursor, this decides what it
* means. No model imports, no DOM, so it can be tested without a canvas.
*/
var TOUCH_ZONES = [
	"hair",
	"head",
	"neck",
	"chest",
	"waist",
	"skirt",
	"legs",
	"feet"
];
/**
* Part names come from the rigger's cdI3 file and are inconsistent between models
* (Chinese, Japanese, English, sometimes with a numeric suffix). Matching is therefore
* keyword based and ordered: the first rule that matches wins, so 'headband' is hair before
* it can be mistaken for the head.
*/
var ZONE_RULES = [
	{
		zone: "hair",
		patterns: [
			/hair/i,
			/髪/,
			/发/,
			/刘海/,
			/bangs/i,
			/ponytail/i
		]
	},
	{
		zone: "feet",
		patterns: [
			/foot/i,
			/feet/i,
			/shoe/i,
			/靴/,
			/脚/,
			/足/,
			/sock/i
		]
	},
	{
		zone: "legs",
		patterns: [
			/leg/i,
			/thigh/i,
			/knee/i,
			/腿/,
			/脚(?!底)/,
			/stocking/i
		]
	},
	{
		zone: "skirt",
		patterns: [
			/skirt/i,
			/裙/,
			/apron/i,
			/裙摆/,
			/dress/i
		]
	},
	{
		zone: "waist",
		patterns: [
			/waist/i,
			/hip/i,
			/腰/,
			/belt/i,
			/bust(?!.*top)/i
		]
	},
	{
		zone: "chest",
		patterns: [
			/chest/i,
			/胸/,
			/bodice/i,
			/top/i
		]
	},
	{
		zone: "neck",
		patterns: [
			/neck/i,
			/颈/,
			/脖/,
			/collar/i,
			/choker/i
		]
	},
	{
		zone: "head",
		patterns: [
			/head/i,
			/頭/,
			/头/,
			/face/i,
			/顔/,
			/eye/i,
			/mouth/i,
			/ear/i
		]
	}
];
function zoneFromPartName(name) {
	if (!name) return void 0;
	for (const rule of ZONE_RULES) if (rule.patterns.some((pattern) => pattern.test(name))) return rule.zone;
}
/**
* How she feels about being touched there.
*
* `comfort` is 1 for the places a friend may reach without asking and drops for the ones
* that need a relationship first: the ledger below multiplies the region's patience by it.
*/
var BASE_COMFORT = {
	hair: .9,
	head: 1,
	neck: .5,
	chest: .35,
	waist: .45,
	skirt: .3,
	legs: .5,
	feet: .3
};
Object.freeze({
	total: 0,
	today: 0
});
var DAY_MS = 864e5;
var SIX_HOURS_MS = 216e5;
/**
* Patience before she pulls away, in touches: she tolerates more the better she knows you,
* and a first touch after six quiet hours always startles her.
*/
function touchTolerance(zone, ledger, now = Date.now()) {
	const familiarity = Math.min(1, ledger.total / 40);
	const daily = Math.min(1, ledger.today / 15);
	const startled = ledger.lastAt !== void 0 && now - ledger.lastAt > SIX_HOURS_MS ? .5 : 1;
	const base = 3 + familiarity * 2 + daily;
	return Math.max(1, Math.round(base * BASE_COMFORT[zone] * startled));
}
/** `today` is only meaningful within one day, so a ledger from yesterday is reused with it cleared. */
function reviveLedger(stored, now = Date.now()) {
	const revived = {};
	for (const zone of TOUCH_ZONES) {
		const entry = stored[zone];
		if (!entry || typeof entry.total !== "number" || !Number.isFinite(entry.total)) continue;
		revived[zone] = {
			total: Math.max(0, Math.floor(entry.total)),
			today: entry.lastAt === void 0 || now - entry.lastAt >= DAY_MS ? 0 : Math.max(0, Math.floor(entry.today ?? 0)),
			...entry.lastAt === void 0 ? {} : { lastAt: entry.lastAt }
		};
	}
	return revived;
}
function serializeLedger(ledger) {
	return JSON.stringify(reviveLedger(ledger));
}
/**
* Reads a ledger back. Anything unreadable is an empty ledger rather than an exception: a
* damaged key must not stop her from loading, and losing familiarity is the smaller failure.
*/
function parseLedger(raw, now = Date.now()) {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object") return {};
		return reviveLedger(parsed, now);
	} catch {
		return {};
	}
}
function recordTouch(ledger, now = Date.now()) {
	const sameDay = ledger.lastAt !== void 0 && now - ledger.lastAt < DAY_MS;
	return {
		total: ledger.total + 1,
		today: sameDay ? ledger.today + 1 : 1,
		lastAt: now
	};
}
/**
* Picks the zone from the parts that own the drawables under the pointer.
*
* A model usually stacks several drawables at one point (outline, cloth, shading), and only the
* innermost one speaks for where the person actually touched. The caller passes them in draw order,
* so the last entry is the one drawn on top.
*/
function zoneFromDrawableParts(partNames) {
	for (let index = partNames.length - 1; index >= 0; index -= 1) {
		const name = partNames[index];
		if (!name) continue;
		const zone = zoneFromPartName(name);
		if (zone) return zone;
	}
}
/**
* Zones by height, for models whose parts are all named `Part12` and carry no meaning.
*
* The fractions come from the drawing itself: her head occupies the top ~22% of the canvas,
* the skirt sits around the middle, feet at the bottom. `fromTop` is 0 at the top of the canvas
* and 1 at the bottom.
*/
var HEIGHT_BANDS = [
	{
		until: .14,
		zone: "hair"
	},
	{
		until: .24,
		zone: "head"
	},
	{
		until: .32,
		zone: "neck"
	},
	{
		until: .46,
		zone: "chest"
	},
	{
		until: .56,
		zone: "waist"
	},
	{
		until: .72,
		zone: "skirt"
	},
	{
		until: .92,
		zone: "legs"
	}
];
function zoneFromHeight(fromTop) {
	if (!Number.isFinite(fromTop)) return void 0;
	const clamped = Math.min(1, Math.max(0, fromTop));
	return (HEIGHT_BANDS.find((band) => clamped < band.until) ?? { zone: "feet" }).zone;
}

export { TOUCH_ZONES, ZONE_RULES, zoneFromPartName, BASE_COMFORT, DAY_MS, SIX_HOURS_MS, touchTolerance, reviveLedger, serializeLedger, parseLedger, recordTouch, zoneFromDrawableParts, HEIGHT_BANDS, zoneFromHeight };
