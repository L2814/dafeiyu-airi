/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** Below this, the whole index costs less than a network round trip. */
var RETRIEVAL_MIN_ENTRIES = 8;
/** How many entries reach the prompt once retrieval is worth doing. */
var RETRIEVAL_TOP_K = 6;
/**
* How close an entry has to be to count as related. Measured against the embedding backend the
* prototype uses: a message about a remembered fact scores 0.8, while unrelated facts sit at
* 0.33 to 0.43. Below this, an index line is noise that costs tokens and invites false recall.
*/
var RELEVANCE_FLOOR = .45;
/**
* Above this, two entries say the same thing. Measured on one card's entries: four wordings of one piano fact
* scored 0.74, 0.75, 0.81, 0.83, and 0.97 against each other, while unrelated facts scored 0.26-0.45. The
* floor sits in that empty band. It is a merge, not a delete: the entry that already holds the fact stays.
*/
var DUPLICATE_SIMILARITY = .78;
var embedder;
function setMemoryEmbedder(next) {
	embedder = next;
	cache.clear();
}
/** The injected embedder, for callers outside retrieval that need vectors of their own. */
function getMemoryEmbedder() {
	return embedder;
}
function hasMemoryEmbedder() {
	return Boolean(embedder);
}
/** Texts already embedded, keyed by entry id, invalidated when the text changes. */
var cache = /* @__PURE__ */ new Map();
/** A cheap fingerprint of the text an entry stands for, so an edit re-embeds it. */
function fingerprintOf(entry) {
	const text = `${entry.description}\u0000${entry.body}`;
	let hash = 2166136261;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return `${text.length}:${(hash >>> 0).toString(16)}`;
}
/** The text that stands for an entry: its description matters most, the body fills in the rest. */
function embeddingTextOf(entry) {
	const body = entry.body.trim();
	return body ? `${entry.description}\n${body}` : entry.description;
}
/**
* Whether an entry actually remembers anything.
*
* A few rows in the live library carry an empty description and an empty body — they take a slot in
* the index, spend tokens on a blank line, and can never answer a question. They are skipped rather
* than deleted: the store is the user's data, and a row that looks empty here may still be fixed by
* an import later.
*/
function hasMemoryContent(entry) {
	return Boolean((entry.description ?? "").trim() || (entry.body ?? "").trim());
}
function cosine(a, b) {
	const length = Math.min(a.length, b.length);
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let index = 0; index < length; index++) {
		dot += a[index] * b[index];
		normA += a[index] * a[index];
		normB += b[index] * b[index];
	}
	if (!normA || !normB) return 0;
	return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
/** Entry ids by relevance, best first. Ties keep the order they came in, which is newest first. */
function rankBySimilarity(entries, vectors, query, topK) {
	return rankEntriesBySimilarity(entries, vectors, query, topK).map((item) => item.id);
}
/**
* The same order as {@link rankBySimilarity}, keeping the cosine score. The send log uses the score to explain
* why one fact was listed and another was not; the prompt only ever needs the ids.
*/
function rankEntriesBySimilarity(entries, vectors, query, topK) {
	return entries.map((entry, index) => {
		const vector = vectors.get(entry.id);
		return {
			id: entry.id,
			index,
			score: vector ? cosine(query, vector) : Number.NEGATIVE_INFINITY
		};
	}).sort((left, right) => right.score - left.score || left.index - right.index).slice(0, Math.max(0, topK)).filter((item) => Number.isFinite(item.score)).map((item) => ({
		id: item.id,
		score: item.score
	}));
}
function forgetMemoryVectors(ids) {
	if (!ids) {
		cache.clear();
		return;
	}
	for (const id of ids) cache.delete(id);
}
/**
* Embeds whatever is missing, then ranks the entries against `query`.
*
* Returns undefined when retrieval cannot run — no embedder, a failed call, an
* empty query. The caller falls back to the whole index, which is what AIRI did
* before, so a broken embedding backend degrades instead of breaking memory.
*/
async function retrieveMemory(options) {
	const query = options.query.trim();
	if (!embedder || !query || !options.entries.length) return void 0;
	const topK = options.topK ?? 6;
	const pending = options.entries.filter((entry) => {
		const cached = cache.get(entry.id);
		return !cached || cached.fingerprint !== fingerprintOf(entry);
	});
	const texts = pending.map((entry) => embeddingTextOf(entry));
	texts.push(query);
	let vectors;
	try {
		vectors = await embedder(texts);
	} catch (error) {
		console.warn("[memory-retrieval] the embedder failed:", error);
		return;
	}
	if (!vectors || vectors.length !== texts.length) return void 0;
	pending.forEach((entry, index) => {
		cache.set(entry.id, {
			fingerprint: fingerprintOf(entry),
			vector: vectors[index]
		});
	});
	const queryVector = vectors[vectors.length - 1];
	const known = /* @__PURE__ */ new Map();
	for (const entry of options.entries) {
		const cached = cache.get(entry.id);
		if (cached) known.set(entry.id, cached.vector);
	}
	const ranked = rankEntriesBySimilarity(options.entries.filter((entry) => {
		const vector = known.get(entry.id);
		return vector ? cosine(vector, queryVector) >= RELEVANCE_FLOOR : false;
	}), known, queryVector, topK);
	return {
		ids: ranked.map((item) => item.id),
		ranked,
		total: options.entries.length,
		skipped: options.entries.length - known.size
	};
}

export { RETRIEVAL_MIN_ENTRIES, RETRIEVAL_TOP_K, RELEVANCE_FLOOR, DUPLICATE_SIMILARITY, setMemoryEmbedder, getMemoryEmbedder, hasMemoryEmbedder, cache, fingerprintOf, embeddingTextOf, hasMemoryContent, cosine, rankBySimilarity, rankEntriesBySimilarity, forgetMemoryVectors, retrieveMemory };
