/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { cosine, RELEVANCE_FLOOR } from "./memory-retrieval";
import { DUPLICATE_SIMILARITY } from "./memory-retrieval";
import { relativeAge } from "./memory-age";
import { isProtectedEntry, isRuleLike } from "./memory-protect";

/**
* The edges of "same topic, different fact".
*
* No new number is invented here: both edges are constants this project already measured against its
* embedding backend. Unrelated facts scored 0.26–0.45 against each other (`RELEVANCE_FLOOR`), wordings of
* one fact scored 0.74–0.97 (`DUPLICATE_SIMILARITY`). The gap between them is exactly the case that was
* never handled: related but not repeated.
*/
var TOPIC_MERGE_FLOOR = RELEVANCE_FLOOR;
var TOPIC_MERGE_CEILING = DUPLICATE_SIMILARITY;
/** Splits a body where a new sentence or a new line starts, keeping the punctuation with its sentence. */
var SENTENCE_BREAK = /(?<=[。！？!?；;\n])/u;
function compactOf(text) {
	return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}
/** One fact per sentence, so two wordings of it can be compared without comparing whole bodies. */
function splitFactUnits(body) {
	return body.split(SENTENCE_BREAK).map((unit) => unit.trim()).filter(Boolean);
}
/**
* Concatenates bodies without losing a fact.
*
* A sentence that already appears is dropped; a sentence that is only a fragment of one already kept is
* dropped too, because the longer one says it; a sentence that *contains* one already kept replaces it,
* because it says more. Nothing else is removed: this is a union, not a summary.
*/
function mergeFactBodies(bodies) {
	const kept = [];
	for (const body of bodies) for (const unit of splitFactUnits(body)) {
		const key = compactOf(unit);
		if (!key) continue;
		if (kept.some((other) => other.key === key || other.key.includes(key))) continue;
		const superset = kept.findIndex((other) => key.includes(other.key));
		if (superset >= 0) {
			kept[superset] = {
				key,
				text: unit
			};
			continue;
		}
		kept.push({
			key,
			text: unit
		});
	}
	return kept.map((item) => item.text).join("\n");
}
/** The longest prefix every description shares, cut back to a word boundary. */
function sharedPrefix(descriptions) {
	if (descriptions.length < 2) return "";
	const [first, ...rest] = descriptions.map((text) => [...text]);
	let length = 0;
	while (length < first.length && rest.every((chars) => chars[length] === first[length])) length += 1;
	const prefix = first.slice(0, length).join("").replace(/[\s，,：:。、；;！!？?]+$/u, "");
	return prefix.length >= 2 ? prefix : "";
}
/**
* One index line for the merged entry: the shared subject once, then what differs.
*
* 「橘猫叫豆浆」 + 「橘猫是捡来的」 + 「橘猫怕洗澡」 becomes 「橘猫：叫豆浆；是捡来的；怕洗澡」. When the
* descriptions share nothing worth calling a subject, they are joined as they are — the words of every
* entry survive either way, and the body still holds the whole of each fact.
*/
function composeTopicDescription(descriptions, max = 150) {
	const unique = descriptions.map((text) => text.trim()).filter((text, index, all) => Boolean(text) && all.indexOf(text) === index);
	if (!unique.length) return "";
	if (unique.length === 1) return unique[0].slice(0, max);
	const prefix = sharedPrefix(unique);
	if (!prefix) return unique.join("；").slice(0, max);
	const rest = unique.map((text) => text.slice(prefix.length).replace(/^[\s，,：:。、；;！!？?]+/u, "").trim()).filter(Boolean);
	if (!rest.length) return prefix.slice(0, max);
	return `${prefix}：${rest.join("；")}`.slice(0, max);
}
/**
* The body of the merged entry, with the passage of time made explicit and the merge traceable.
*
* The trailer keeps the ids and the one-line descriptions of what was absorbed. The bodies are not lost —
* they are in this body — but a reader who wants the entries apart again needs to know they were one.
*/
function composeTopicBody(input) {
	const merged = mergeFactBodies(input.bodies);
	const first = relativeAge(input.firstAt, input.now);
	const last = relativeAge(input.updatedAt, input.now);
	const lines = [merged];
	if (first && last && first !== last) lines.push(`（这件事最早是${first}提到的，最近一次提到是${last}。）`);
	if (input.absorbed?.length) {
		const sources = input.absorbed.map((entry) => `${entry.id}「${entry.description}」`).join("；");
		lines.push(`[合并自：${sources}]`);
	}
	return lines.filter(Boolean).join("\n");
}
/** Union-find over indices, because "about the same cat" is not pairwise in practice. */
function makeUnionFind(size) {
	const parent = Array.from({ length: size }, (_, index) => index);
	const find = (index) => {
		let root = index;
		while (parent[root] !== root) root = parent[root];
		let walk = index;
		while (parent[walk] !== root) {
			const next = parent[walk];
			parent[walk] = root;
			walk = next;
		}
		return root;
	};
	return {
		find,
		union(left, right) {
			const a = find(left);
			const b = find(right);
			if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
		}
	};
}
function byAge(left, right) {
	return left.updatedAt - right.updatedAt || left.id.localeCompare(right.id);
}
/**
* Decides which entries to merge, and how.
*
* Use when:
* - A card has been written to and its entries may now repeat the same subject in different sentences
*
* Expects:
* - `vectors` holds the embedding of `embeddingTextOf(entry)` for at least the entries to compare
* - all entries in one call belong to one persona; entries of different personas are never merged even so
*
* Returns:
* - One plan per cluster, in a stable order; an empty list when nothing is in the band. Rules and protected
*   entries are never planned, so no `mergeIds` and no `keepId` can name one.
*/
function planTopicMerges(entries, vectors, options = {}) {
	const floor = options.floor ?? TOPIC_MERGE_FLOOR;
	const ceiling = options.ceiling ?? TOPIC_MERGE_CEILING;
	const maxCluster = options.maxCluster ?? 4;
	const now = options.now ?? Date.now();
	const groups = /* @__PURE__ */ new Map();
	for (const entry of entries) {
		if (!vectors.get(entry.id)) continue;
		if (isRuleLike(entry)) continue;
		if (isProtectedEntry(entry)) continue;
		const key = entry.persona ?? "";
		const list = groups.get(key) ?? [];
		list.push(entry);
		groups.set(key, list);
	}
	const plans = [];
	for (const list of groups.values()) {
		if (list.length < 2) continue;
		const clusters = makeUnionFind(list.length);
		for (let left = 0; left < list.length; left++) for (let right = left + 1; right < list.length; right++) {
			const score = cosine(vectors.get(list[left].id), vectors.get(list[right].id));
			if (score >= floor && score < ceiling) clusters.union(left, right);
		}
		const members = /* @__PURE__ */ new Map();
		list.forEach((entry, index) => {
			const root = clusters.find(index);
			const cluster = members.get(root) ?? [];
			cluster.push(entry);
			members.set(root, cluster);
		});
		for (const cluster of members.values()) {
			if (cluster.length < 2 || cluster.length > maxCluster) continue;
			const ordered = [...cluster].sort(byAge);
			const keep = ordered[0];
			const firstAt = ordered[0].updatedAt;
			const updatedAt = ordered[ordered.length - 1].updatedAt;
			plans.push({
				keepId: keep.id,
				mergeIds: ordered.slice(1).map((entry) => entry.id),
				description: composeTopicDescription(ordered.map((entry) => entry.description)),
				body: composeTopicBody({
					bodies: ordered.map((entry) => entry.body),
					firstAt,
					updatedAt,
					now,
					absorbed: ordered.slice(1).map((entry) => ({
						id: entry.id,
						description: entry.description
					}))
				}),
				firstAt,
				updatedAt
			});
		}
	}
	return plans.sort((left, right) => left.keepId.localeCompare(right.keepId));
}

export { TOPIC_MERGE_FLOOR, TOPIC_MERGE_CEILING, SENTENCE_BREAK, compactOf, splitFactUnits, mergeFactBodies, sharedPrefix, composeTopicDescription, composeTopicBody, makeUnionFind, byAge, planTopicMerges };
