/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/**
* A refusal that names its reason in a code the caller can branch on, rather than in prose.
*
* - `INVALID_ARGS`: the argument is not the shape the protocol asks for (a ref that is not a ref).
* - `STALE_REF`: the ref was valid once, but not in this snapshot — or the snapshot is gone.
* - `AMBIGUOUS_TARGET`: a prefix matched more than one element; guessing one would be a wrong answer.
*/
var SnapshotError = class extends Error {
	code;
	details;
	constructor(code, message, details = {}) {
		super(message);
		this.name = "SnapshotError";
		this.code = code;
		this.details = details;
	}
	/** Tool results are JSON text, and a plain `Error` would otherwise serialize to `{}`. */
	toJSON() {
		return Object.keys(this.details).length > 0 ? {
			code: this.code,
			message: this.message,
			details: this.details
		} : {
			code: this.code,
			message: this.message
		};
	}
};
/** `1` → `@e1`. Numbering starts at 1, so a ref never reads as "the element before the first". */
function formatRef(index) {
	return `@e${index}`;
}
/**
* `@e12` or `e12` → `12`. Anything else, including `@e0`, `@e` and `@e012`, → `null`.
* A leading `@` is optional because a model sometimes drops it when it copies a ref.
*/
function parseRef(ref) {
	if (typeof ref !== "string") return null;
	const match = /^@?e([1-9]\d*)$/.exec(ref.trim());
	return match ? Number(match[1]) : null;
}
/** Sequence suffix, so two snapshots taken in the same millisecond still get different ids. */
var snapshotSequence = 0;
/** An id that is unique within this process and readable in a log. A caller may pass its own. */
function createSnapshotId() {
	snapshotSequence = (snapshotSequence + 1) % 1e6;
	return `snap-${Date.now().toString(36)}-${snapshotSequence.toString(36)}`;
}

export { SnapshotError, formatRef, parseRef, snapshotSequence, createSnapshotId };
