/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var MERGE_LOG_KEY = "settings/memory/merge-log";
function read() {
	try {
		const raw = globalThis.localStorage?.getItem(MERGE_LOG_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((entry) => {
			const candidate = entry;
			return Boolean(candidate && typeof candidate.mergedId === "string" && Array.isArray(candidate.sources));
		});
	} catch {
		return [];
	}
}
function writeAll(entries) {
	try {
		globalThis.localStorage?.setItem(MERGE_LOG_KEY, JSON.stringify(entries.slice(0, 30)));
	} catch {}
}
/** Records one merge. Merging the same target again replaces the older snapshot, which is the newer truth. */
function recordMerge(mergedId, description, sources, at) {
	const keep = read().filter((entry) => entry.mergedId !== mergedId);
	writeAll([{
		mergedId,
		at,
		description,
		sources: [...sources]
	}, ...keep]);
}
function mergeLog() {
	return read();
}
function mergeLogOf(mergedId) {
	return read().find((entry) => entry.mergedId === mergedId);
}
function forgetMerge(mergedId) {
	writeAll(read().filter((entry) => entry.mergedId !== mergedId));
}
/** A copy, so a trace never shares an array with whoever handed it over. */
function copyOf(entry) {
	return {
		...entry,
		candidates: entry.candidates.map((candidate) => ({ ...candidate })),
		picked: [...entry.picked]
	};
}
/** A number the trace can show, or null. `-Infinity` and `NaN` are "no score", not scores. */
function finiteOrNull(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}
/**
* Creates a recall trace.
*
* Use when:
* - A recall has just decided which entries reach the prompt, and someone will later ask why
*
* Expects:
* - Nothing but the decisions themselves: no storage, no Vue, no clock of its own
*
* Returns:
* - `record`, `entries`, `clear`, and `serialize` over a ring buffer of at most `maxEntries` decisions
*/
function createRecallTrace(options = {}) {
	const limit = Math.max(0, Math.floor(options.maxEntries ?? 200));
	const now = options.now ?? (() => Date.now());
	/** Fixed size once full: `start` is the slot that holds the oldest decision. */
	const buffer = [];
	let start = 0;
	function record(decision) {
		const candidates = (decision.candidates ?? []).map((candidate) => ({
			id: candidate.id,
			score: finiteOrNull(candidate.score)
		}));
		const entry = {
			at: now(),
			query: decision.query,
			candidates,
			picked: [...decision.picked ?? []],
			threshold: finiteOrNull(decision.threshold),
			candidateCount: finiteOrNull(decision.candidateCount) ?? candidates.length
		};
		if (limit === 0) return copyOf(entry);
		if (buffer.length < limit) buffer.push(entry);
		else {
			buffer[start] = entry;
			start = (start + 1) % limit;
		}
		return copyOf(entry);
	}
	function entries() {
		return (buffer.length < limit ? buffer : [...buffer.slice(start), ...buffer.slice(0, start)]).map((entry) => copyOf(entry));
	}
	function clear() {
		buffer.length = 0;
		start = 0;
	}
	function serialize() {
		return entries().map((entry) => `${JSON.stringify(entry)}\n`).join("");
	}
	return {
		record,
		entries,
		clear,
		serialize
	};
}

export { MERGE_LOG_KEY, read, writeAll, recordMerge, mergeLog, mergeLogOf, forgetMerge, copyOf, finiteOrNull, createRecallTrace };
