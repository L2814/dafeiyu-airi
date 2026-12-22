/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { relativeAge } from "./memory-age";

/**
* The memories that automatic cleanup is not allowed to touch.
*
* Dedupe answers one question — 「是不是同一件事又说了一遍」 — and the cleanup built on top of it ends up
* answering a second one by accident: 「是不是那件要紧的事」. The two are not the same. A promise made to him,
* a confession, the week the two of them stopped being polite with each other: those are the memories a
* companion is judged on keeping, and they are exactly the ones a similarity floor will fold into something
* shorter, or a ninety-day decay will push into 「很久以前的事」.
*
* Tsumu keeps a set of protected categories for this reason. This module is that set, in the vocabulary the
* extractor already writes, plus the two questions every cleanup path asks before it acts: `isProtectedEntry`
* to check, and `allowAutoDelete` to check against a reason. `enforceProtection` is the writer's half — it
* pins the entry so a later scoring pass cannot rank it into the cleanup set.
*
* Nothing here reads storage. It is a pure function over the entry shape, so a cleanup path can consult it
* without an IndexedDB round trip, and it is tested without one.
*/
/**
* Categories whose entries outlive every automatic cleanup.
*
* Lowercase snake case on purpose: that is the spelling the extraction already asks for and gets back —
* `fact_type` arrives as `user_fact`, `assistant_commitment`, `shared_event`, and QQ tags what it files as
* `statement`. A second convention next to those would be a second vocabulary for the same column, and the
* rows written before today would stop matching the day it shipped. Lookups also fold case and separators,
* so a row that says `relationshipTurningPoint` or `relationship-turning-point` is this same category.
*/
var PROTECTED_CATEGORIES = [
	"promise",
	"confession",
	"deep_hurt",
	"relationship_turning_point",
	"major_life_event",
	"first_time"
];
/**
* The names the extractor already uses for two of these.
*
* `assistant_commitment` is a promise she made him, `shared_event` is something the two of them went through.
* Both are already in the prompt the model answers, and rows filed under them predate this module, so leaving
* them out would make a promise written yesterday the only unprotected one.
*/
var CATEGORY_ALIASES = {
	assistantcommitment: "promise",
	sharedevent: "relationship_turning_point"
};
/** Case and separators do not make a different category: `deep-hurt`, `deep_hurt` and `DeepHurt` are one. */
function normalizeName(value) {
	return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]+/g, "") : "";
}
var PROTECTED_KEYS = new Set([...PROTECTED_CATEGORIES, ...Object.keys(CATEGORY_ALIASES)].map(normalizeName));
/**
* Whether a category value is one the cleanup paths must leave alone.
*
* Use when:
* - A writer knows the category before it knows the whole entry, and wants to pin the importance at creation
*
* Expects:
* - Anything: a number, an empty string or a name nobody uses is simply not protected
*
* Returns:
* - True for a protected category, in any spelling, or for one of its aliases
*/
function isProtectedCategory(value) {
	const key = normalizeName(value);
	return key !== "" && PROTECTED_KEYS.has(key);
}
/**
* Whether an entry is one automatic cleanup must never remove or absorb.
*
* Use when:
* - Deciding whether an old entry may fold into the 「很久以前的事」 line
* - Deciding whether an entry may be absorbed into another by a topic merge
* - Deciding whether a capacity cap may drop it
*
* Expects:
* - Anything the store holds: an entry from an older release has neither a category nor an importance
*
* Returns:
* - True when the entry is protected; unknown and malformed entries are ordinary entries, never errors
*/
function isProtectedEntry(entry) {
	if (!entry || typeof entry !== "object") return false;
	const record = entry;
	if (record.decayExempt === true) return true;
	return isProtectedCategory(record.category) || isProtectedCategory(record.factType);
}
/**
* Pins a protected entry so later passes keep treating it as protected.
*
* Use when:
* - Writing or re-writing an entry whose category is protected
* - Normalising the entries before a cleanup pass runs
*
* Expects:
* - Any entry; an unprotected one comes back as it was, because pinning everything protects nothing
*
* Returns:
* - A copy with `importance` at least `PROTECTED_MIN_IMPORTANCE` and `decayExempt` set, for a protected entry
*/
function enforceProtection(entry) {
	if (!entry || typeof entry !== "object") return entry;
	if (!isProtectedEntry(entry)) return entry;
	const record = entry;
	const current = typeof record.importance === "number" && Number.isFinite(record.importance) ? record.importance : 0;
	return {
		...entry,
		importance: Math.max(current, 5),
		decayExempt: true
	};
}
/** Three months without a mention: long enough that "he told me this" is no longer news. */
var DECAY_AFTER_MS = 7776e6;
/** Words that make an entry a rule rather than a report of something. */
var RULE_MARKERS = [
	"必须",
	"不能",
	"不许",
	"不要",
	"别",
	"一定"
];
/**
* The markers also live inside ordinary words, and folding 「特别喜欢下雨天」 into "a long time ago"
* because it contains 别 would be the wrong kind of clever. These are removed before the check.
*/
var NOT_RULE_WORDS = [
	"特别",
	"区别",
	"分别",
	"告别",
	"级别",
	"类别",
	"识别",
	"鉴别",
	"差别",
	"离别",
	"性别",
	"个别",
	"派别",
	"别墅",
	"别人",
	"别的",
	"别处",
	"别样"
];
/**
* Whether the entry states a rule rather than a fact.
*
* Use when:
* - Deciding whether an old entry may be folded away, or whether topic merging may absorb it
*
* Expects:
* - `body` may be missing: the description alone is what the index shows
*
* Returns:
* - True when the text states an obligation or a prohibition
*/
function isRuleLike(entry) {
	let text = `${entry.description}\n${entry.body ?? ""}`;
	for (const word of NOT_RULE_WORDS) text = text.split(word).join("");
	return RULE_MARKERS.some((marker) => text.includes(marker));
}
/**
* Whether an entry is old enough to stop taking a line of its own.
*
* Use when:
* - Building the index, once per entry
*
* Expects:
* - `updatedAt` is the last time the fact was written or mentioned; a missing or broken time is not stale
*
* Returns:
* - True for an entry nobody mentioned in `decayAfterMs` that neither states a rule nor is protected
*/
function isStale(entry, now = Date.now(), decayAfterMs = DECAY_AFTER_MS) {
	if (isProtectedEntry(entry)) return false;
	if (!entry.updatedAt || !Number.isFinite(entry.updatedAt)) return false;
	if (isRuleLike(entry)) return false;
	return now - entry.updatedAt >= decayAfterMs;
}
/**
* Splits the entries into the ones that keep their own line and the ones that fold away.
*
* The incoming order is kept on both sides: entries arrive oldest change first, which is the order the
* index has always shown. Rules and protected entries land on the active side whatever their age, because
* `isStale` is the only thing that decides, and it refuses them.
*/
function partitionByDecay(entries, now = Date.now(), decayAfterMs = DECAY_AFTER_MS) {
	const active = [];
	const stale = [];
	for (const entry of entries) if (isStale(entry, now, decayAfterMs)) stale.push(entry);
	else active.push(entry);
	return {
		active,
		stale
	};
}
/**
* One index line for everything that folded away.
*
* The ids stay in the line on purpose: retrieval still ranks these entries, and a run that wants one of
* them needs an id it can open. The count and the "long ago" wording are what tells her not to answer in
* the present tense.
*/
function staleIndexLine(entries, now = Date.now()) {
	if (!entries.length) return "";
	const shown = entries.slice(0, 12);
	const parts = shown.map((entry) => {
		const age = relativeAge(entry.updatedAt, now);
		return age ? `${entry.id} ${entry.description}（${age}）` : `${entry.id} ${entry.description}`;
	});
	const rest = entries.length - shown.length;
	const tail = rest > 0 ? `，另外 ${rest} 条没有列出` : "";
	return `- 很久以前的事（${entries.length} 条，最近一直没提到${tail}；要具体哪条就用它的 id 打开）：${parts.join("；")}`;
}

export { PROTECTED_CATEGORIES, CATEGORY_ALIASES, normalizeName, PROTECTED_KEYS, isProtectedCategory, isProtectedEntry, enforceProtection, DECAY_AFTER_MS, RULE_MARKERS, NOT_RULE_WORDS, isRuleLike, isStale, partitionByDecay, staleIndexLine };
