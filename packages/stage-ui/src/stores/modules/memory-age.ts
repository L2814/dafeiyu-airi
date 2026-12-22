/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/**
* How old a memory is, in the words she would actually use.
*
* The index used to be a flat list of facts, so she could not tell "他说咖啡豆快没了"
* (yesterday) from the same sentence (three weeks ago) — and would answer both with the
* same present tense. A short age tag costs a handful of characters and fixes that.
*/
var HOUR = 36e5;
var DAY$1 = 24 * HOUR;
/**
* Returns an empty string when the entry is fresh enough that saying "just now" would be
* noise in the prompt, otherwise a coarse Chinese age such as `3 天前` or `2 个月前`.
*/
function relativeAge(updatedAt, now = Date.now()) {
	if (!updatedAt || !Number.isFinite(updatedAt)) return "";
	const age = now - updatedAt;
	if (age < 0) return "";
	if (age < HOUR) return "";
	if (age < DAY$1) return `${Math.floor(age / HOUR)} 小时前`;
	if (age < 30 * DAY$1) return `${Math.floor(age / DAY$1)} 天前`;
	if (age < 365 * DAY$1) return `${Math.floor(age / (30 * DAY$1))} 个月前`;
	return `${Math.floor(age / (365 * DAY$1))} 年前`;
}
/** One line of the memory index: id, description, and how long ago it was written. */
function memoryIndexLine(entry, now = Date.now()) {
	const age = relativeAge(entry.updatedAt, now);
	return age ? `- ${entry.id}: ${entry.description}（${age}）` : `- ${entry.id}: ${entry.description}`;
}

export { HOUR, DAY$1, relativeAge, memoryIndexLine };
