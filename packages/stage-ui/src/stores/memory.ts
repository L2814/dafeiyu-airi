/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref, watch } from "vue";
import { useBroadcastChannel } from "@vueuse/core";
import { defineStore } from "pinia";
import { errorMessageFrom } from "@moeru/std";
import { useLocalStorageManualReset } from "../../../stage-shared/src/composables/use-local-storage-manual-reset/index";
import { v7 } from "uuid";
import { cosine, forgetMemoryVectors, hasMemoryEmbedder, getMemoryEmbedder, retrieveMemory, RELEVANCE_FLOOR, embeddingTextOf, hasMemoryContent } from "./modules/memory-retrieval";
import { write, memoryRepo } from "../database/repos/memory.repo";
import { enforceProtection } from "./modules/memory-protect";
import { composeMemoryIndex } from "./modules/memory-index";
import { planTopicMerges } from "./modules/memory-merge";
import { read, recordMerge, mergeLog, mergeLogOf, forgetMerge, createRecallTrace } from "./modules/memory-merge-log";

var LEGACY_ENTRIES_STORAGE_KEY = "memory/entries";
/**
* The recalls of this window, in memory only.
*
* A recall leaves nothing behind: the ranking is a `ref` that the next send overwrites, so 「她为什么提起那件事」
* has no answer after the reply lands. This keeps the last few hundred decisions — the query, what was picked,
* and the floor it cleared — so the question has one. `serialize()` writes it as JSONL when a future pass wants
* it on disk; nothing here touches IndexedDB or Vue.
*/
var recallTrace = createRecallTrace();
/** The words a fact can be found by, without the blanks and the repeats a model likes to add. */
function normalizeKeywords(values) {
	if (!Array.isArray(values)) return [];
	const words = [];
	for (const value of values) {
		if (typeof value !== "string") continue;
		const word = value.trim();
		if (word && !words.includes(word)) words.push(word);
	}
	return words;
}
/**
* `saidAt` as stored: an ISO time.
*
* A value no reader can parse is dropped rather than stored. `updatedAt` is a number every cleanup path already
* trusts, and a date that turns into `Invalid Date` under a future index line is worse than a date that is absent.
*/
function normalizeSaidAt(value) {
	const saidAt = value?.trim();
	return saidAt && Number.isFinite(Date.parse(saidAt)) ? saidAt : void 0;
}
async function moveLegacyEntries() {
	if (!globalThis.localStorage?.getItem(LEGACY_ENTRIES_STORAGE_KEY)) return;
	await navigator.locks.request("airi:memory-move", async () => {
		const stored = localStorage.getItem(LEGACY_ENTRIES_STORAGE_KEY);
		if (!stored) return;
		const legacy = JSON.parse(stored);
		await memoryRepo.add(legacy.map(({ description, body, persona, updatedAt }) => ({
			id: v7(),
			description,
			body,
			persona,
			updatedAt
		})));
		localStorage.removeItem(LEGACY_ENTRIES_STORAGE_KEY);
	});
}
/**
* Long-term memory as a small index and one entry per fact, kept by the character itself.
* IndexedDB keeps the entries. After each change, the other windows read them again.
*
* Use when:
* - A run reads the index or an entry, writes or forgets a fact, or Settings lists the memories by card.
*
* Expects:
* - Callers pass the character card of the run. It reads its own memories and the general ones.
* - Only the owner makes a memory general, in Settings. A run writes and forgets only its own card's memories.
*
* Returns:
* - Whether memory is on, entries, `ready` for the first read, the index for a card, and actions that change entries.
*/
var useMemoryStore = defineStore("memory", () => {
	const enabled = useLocalStorageManualReset("memory/enabled", true);
	const entries = ref([]);
	/** The last retrieval for a card, so the prompt lists what matters instead of everything. */
	const ranking = ref(null);
	const { data: changed, post } = useBroadcastChannel({ name: "airi:memory" });
	let pendingLoad = moveLegacyEntries().catch((error) => console.warn("[memory] Failed to move the entries from localStorage:", errorMessageFrom(error)));
	/** Reads the entries again, after the reads that started before. */
	function load() {
		pendingLoad = pendingLoad.catch(() => {}).then(async () => {
			entries.value = await memoryRepo.list();
		});
		return pendingLoad;
	}
	/**
	* Resolves after every read that started before the call, the first read and the move from localStorage included.
	* Until then, `entries` is empty because nothing is read yet, not because nothing is remembered.
	*/
	function ready() {
		return pendingLoad.catch(() => {});
	}
	/** Reads the entries again after a change, and tells the other windows. */
	async function publish(ids) {
		await load();
		post(ids);
	}
	/**
	* The index for a card: its own memories, then general ones, each as an id and its description.
	* A run reads it when it starts, from the entries that the window read last.
	*/
	function indexFor(personaId) {
		const visible = entries.value.filter((entry) => !entry.persona || entry.persona === personaId);
		const active = ranking.value?.personaId === personaId ? ranking.value : null;
		return composeMemoryIndex(active ? active.ids.map((id) => visible.find((entry) => entry.id === id)).filter((entry) => Boolean(entry)) : visible, personaId);
	}
	/** What the index left out, so the prompt can say it is a selection rather than everything. */
	function retrievalNote(personaId) {
		const active = ranking.value?.personaId === personaId ? ranking.value : null;
		if (!active) return "";
		if (!active.ids.length) return `${active.total} entries, none look related to this message`;
		if (active.ids.length >= active.total) return "";
		return `${active.ids.length} of ${active.total} entries, the ones that look related to this message`;
	}
	/**
	* Picks the entries that reach the prompt for one message.
	*
	* A small memory keeps the whole index: cheaper than a network call, and nothing
	* is left out. Past that, the message is embedded and only the closest entries
	* are listed; the model can still read any entry whose id it remembers.
	* Resolves to what happened, so a silent fallback is visible in the send log.
	*/
	async function prepareRetrieval(personaId, query) {
		ranking.value = null;
		if (!enabled.value) return { skipped: "memory is off" };
		const visible = entries.value.filter((entry) => hasMemoryContent(entry)).filter((entry) => !entry.persona || entry.persona === personaId);
		/**
		* The whole index goes to the prompt: small library, no embedder, or an embedder that failed. Nothing was
		* rejected and there is no score, so the trace says exactly that instead of inventing a ranking for it.
		*/
		const recordWholeIndex = () => recallTrace.record({
			query,
			candidates: [],
			picked: visible.map((entry) => entry.id),
			threshold: null,
			candidateCount: visible.length
		});
		if (visible.length <= 8) {
			recordWholeIndex();
			return { skipped: "few entries, the whole index fits" };
		}
		if (!hasMemoryEmbedder()) {
			recordWholeIndex();
			return { skipped: "no embedder" };
		}
		const result = await retrieveMemory({
			entries: visible,
			query
		});
		if (!result) {
			recordWholeIndex();
			return { skipped: "the embedder failed" };
		}
		ranking.value = {
			personaId,
			ids: result.ids,
			total: result.total
		};
		recallTrace.record({
			query,
			candidates: result.ranked.map((item) => ({
				id: item.id,
				score: item.score
			})),
			picked: result.ids,
			threshold: RELEVANCE_FLOOR,
			candidateCount: result.total
		});
		console.info(`[memory] picked=${result.ranked.length}/${result.total} floor=${RELEVANCE_FLOOR} scores=${result.ranked.map((item) => item.score.toFixed(2)).join(",")}`);
		return {
			selected: result.ids.length,
			total: result.total,
			skipped: result.skipped
		};
	}
	/** Reads an entry that the persona can see by its id: one of its own, or a general one. */
	function read(id, personaId) {
		return entries.value.find((entry) => entry.id === id && (!entry.persona || entry.persona === personaId));
	}
	/**
	* Saves a fact on the card. An id of the card's own entry replaces that entry. Any other id, for example of a general
	* entry that only the owner changes, adds a new entry. Resolves to the stored entry, or undefined for an empty body.
	*/
	async function write(input, personaId) {
		const body = input.body.trim();
		if (!body) return void 0;
		const description = input.description.trim() || body.slice(0, 24);
		if (!input.id && entries.value.length > 0) {
			const candidates = entries.value.filter((entry) => !entry.persona || entry.persona === personaId);
			const embed = getMemoryEmbedder();
			if (embed && candidates.length > 0) {
				const texts = [...candidates.map((entry) => embeddingTextOf(entry)), `${description} ${body}`];
				const vectors = await embed(texts).catch(() => void 0);
				if (vectors && vectors.length === texts.length) {
					const target = vectors[vectors.length - 1];
					let similar;
					let best = 0;
					candidates.forEach((entry, index) => {
						const score = cosine(target, vectors[index]);
						if (score > best) {
							best = score;
							similar = entry;
						}
					});
					if (similar && best >= .78) return similar;
				}
			}
		}
		const guarded = enforceProtection(input);
		const change = {
			id: input.id,
			description,
			body,
			category: guarded.category,
			importance: guarded.importance,
			decayExempt: guarded.decayExempt
		};
		const keywords = normalizeKeywords(input.keywords);
		if (keywords.length) change.keywords = keywords;
		const feeling = input.feeling?.trim();
		if (feeling) change.feeling = feeling;
		const saidAt = normalizeSaidAt(input.saidAt);
		if (saidAt) change.saidAt = saidAt;
		const entry = await memoryRepo.write(change, personaId, Date.now());
		await publish([entry.id]);
		return entry;
	}
	/**
	* Folds the entries of one card that are about the same thing into one entry that says all of it.
	*
	* Writing merges a fact that is repeated word for word. This merges the other half: three facts about one
	* cat are three lines of every index, and no duplicate check will ever see them. The plan is a pure
	* function; this only applies it, on the ids that already exist, so nothing is left behind.
	*
	* Expects:
	* - An embedder is set. Without vectors there is nothing to compare, and guessing would merge unrelated facts.
	*
	* Returns:
	* - How many entries went into another, and how many groups were formed
	*/
	async function compactTopics(personaId) {
		if (!enabled.value) return { skipped: "memory is off" };
		const embed = getMemoryEmbedder();
		if (!embed) return { skipped: "no embedder" };
		const candidates = entries.value.filter((entry) => entry.persona === personaId);
		if (candidates.length < 2) return { skipped: "few entries" };
		const vectors = await embed(candidates.map((entry) => embeddingTextOf(entry))).catch(() => void 0);
		if (!vectors || vectors.length !== candidates.length) return { skipped: "the embedder failed" };
		const plans = planTopicMerges(candidates, new Map(candidates.map((entry, index) => [entry.id, vectors[index]])));
		if (!plans.length) return {
			merged: 0,
			groups: 0
		};
		for (const plan of plans) {
			const group = [plan.keepId, ...plan.mergeIds].map((id) => candidates.find((entry) => entry.id === id)).filter((entry) => Boolean(entry)).map((entry) => ({
				id: entry.id,
				description: entry.description,
				body: entry.body,
				updatedAt: entry.updatedAt
			}));
			recordMerge(plan.keepId, plan.description, group, Date.now());
			const kept = candidates.find((entry) => entry.id === plan.keepId);
			const merged = {
				id: plan.keepId,
				description: plan.description,
				body: plan.body
			};
			if (kept?.keywords?.length) merged.keywords = kept.keywords;
			if (kept?.feeling) merged.feeling = kept.feeling;
			if (kept?.saidAt) merged.saidAt = kept.saidAt;
			await memoryRepo.write(merged, personaId, plan.updatedAt);
			await memoryRepo.remove(plan.mergeIds, Date.now());
			forgetMemoryVectors(plan.mergeIds);
		}
		await publish([...plans.map((plan) => plan.keepId), ...plans.flatMap((plan) => plan.mergeIds)]);
		return {
			merged: plans.reduce((sum, plan) => sum + plan.mergeIds.length, 0),
			groups: plans.length
		};
	}
	/**
	* Puts a merged group back the way it was.
	*
	* Writing the snapshot back restores the original descriptions, bodies and times; the merged text is
	* simply overwritten because it lives on the id of one of those entries. Nothing is deleted, so an undo
	* that is itself undone is just another merge.
	*/
	async function split(mergedId) {
		const record = mergeLogOf(mergedId);
		if (!record) return {
			ok: false,
			reason: "this entry was not merged by us"
		};
		const personaId = entries.value.find((entry) => entry.id === mergedId)?.persona;
		if (!personaId) return {
			ok: false,
			reason: "the merged entry is gone"
		};
		for (const source of record.sources) await memoryRepo.write({
			id: source.id,
			description: source.description,
			body: source.body
		}, personaId, source.updatedAt);
		forgetMerge(mergedId);
		forgetMemoryVectors(record.sources.map((source) => source.id));
		await publish(record.sources.map((source) => source.id));
		return {
			ok: true,
			restored: record.sources.length
		};
	}
	/** Makes a card's memory general, so every card reads it. */
	async function makeGeneral(entry) {
		if (await memoryRepo.makeGeneral(entry.id, Date.now())) await publish([entry.id]);
	}
	/** Removes one entry from Settings. */
	async function remove(entry) {
		forgetMemoryVectors([entry.id]);
		await memoryRepo.remove([entry.id], Date.now());
		await publish([entry.id]);
	}
	/** Forgets an entry of the card by its id. General memories belong to the owner, so a run cannot forget them. */
	async function forget(id, personaId) {
		if (!await memoryRepo.forget(id, personaId, Date.now())) return false;
		forgetMemoryVectors([id]);
		await publish([id]);
		return true;
	}
	async function resetState() {
		enabled.reset();
		forgetMemoryVectors();
		recallTrace.clear();
		await memoryRepo.clear();
		await publish([]);
	}
	function reload() {
		load().catch((error) => console.warn("[memory] Failed to read the entries:", errorMessageFrom(error)));
	}
	watch(changed, reload);
	reload();
	return {
		enabled,
		entries: computed(() => entries.value),
		ready,
		indexFor,
		retrievalNote,
		compactTopics,
		split,
		mergeLog: computed(() => mergeLog()),
		prepareRetrieval,
		recallTrace,
		read,
		write,
		makeGeneral,
		forget,
		remove,
		resetState
	};
});

export { LEGACY_ENTRIES_STORAGE_KEY, recallTrace, normalizeKeywords, normalizeSaidAt, moveLegacyEntries, useMemoryStore };
