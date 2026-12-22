/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** localStorage key holding the owner's daily autonomous-spend ceiling, in USD. */
var DAILY_COST_CAP_STORAGE_KEY = "settings/agent/daily-cost-cap-usd";
/**
* Coerces an untrusted stored value into a usable ceiling.
*
* `undefined`/`null`/non-finite → the default (a fresh install is bounded). A value ≤ 0 → 0, i.e. explicitly
* disabled. Anything else is taken as a positive USD amount.
*/
function normalizeDailyCostCapUsd(value) {
	if (value == null || !Number.isFinite(value)) return 2;
	if (value <= 0) return 0;
	return value;
}
/**
* The single place that decides whether an autonomous turn may start.
*
* A disabled cap (≤ 0) always allows. Otherwise the turn is allowed while today's spend is strictly below the
* ceiling; reaching it stops further autonomous speech until the local day rolls over. Spend is compared as-is
* (no rounding) so a cap of 0.001 behaves predictably in tests.
*/
function costCapDecision(input) {
	const capUsd = input.capUsd;
	const spentUsd = Number.isFinite(input.spentUsd) ? input.spentUsd : 0;
	if (capUsd <= 0) return {
		allowed: true,
		capUsd,
		spentUsd
	};
	if (spentUsd >= capUsd) return {
		allowed: false,
		reason: "daily-cost-cap",
		capUsd,
		spentUsd
	};
	return {
		allowed: true,
		capUsd,
		spentUsd
	};
}

export { DAILY_COST_CAP_STORAGE_KEY, normalizeDailyCostCapUsd, costCapDecision };
