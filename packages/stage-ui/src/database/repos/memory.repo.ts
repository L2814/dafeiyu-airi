/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { prefixStorage } from "unstorage";
import { storage, listRawItems } from "../storage";
import { v7 } from "uuid";

var records = prefixStorage(storage, "memory");
/**
* Runs one write. Every write of every window takes this lock, so a write that reads the stored records sees every
* write before it, and no other write lands between its read and its save.
*/
function write(run) {
	return navigator.locks.request("airi:memory", run);
}
/** The stored entry with this id, or undefined when it is missing or removed. */
async function storedEntry(id) {
	const stored = await records.getItemRaw(id);
	return stored && !("deleted" in stored) ? stored : void 0;
}
/** Long-term memory on this device, one record for each entry, keyed by the entry id. */
var memoryRepo = {
	/** The entries that are not removed, oldest change first. */
	async list() {
		return (await listRawItems(records, "")).map(([, record]) => record).filter((record) => !("deleted" in record)).sort((left, right) => left.updatedAt - right.updatedAt);
	},
	/** Adds entries as they are, with their ids. Only the move from localStorage uses it. */
	async add(entries) {
		await write(() => Promise.all(entries.map((entry) => records.setItemRaw(entry.id, entry))));
	},
	/**
	* Saves a fact on the card of `persona`, on the stored records. An id of the card's own stored entry replaces that
	* entry. Any other id, for example of a general or a removed entry, adds a new entry with a new id.
	* Resolves to the stored entry.
	*/
	async write(input, persona, updatedAt) {
		return write(async () => {
			const own = input.id ? await storedEntry(input.id) : void 0;
			const entry = {
				id: own?.persona === persona ? own.id : v7(),
				description: input.description,
				body: input.body,
				persona,
				updatedAt
			};
			if (input.category) entry.category = input.category;
			if (typeof input.importance === "number" && Number.isFinite(input.importance)) entry.importance = input.importance;
			if (input.decayExempt) entry.decayExempt = true;
			if (Array.isArray(input.keywords) && input.keywords.length) entry.keywords = [...input.keywords];
			if (input.feeling) entry.feeling = input.feeling;
			if (input.saidAt) entry.saidAt = input.saidAt;
			await records.setItemRaw(entry.id, entry);
			return entry;
		});
	},
	/** Makes a card's stored entry general. Resolves to whether it changed. */
	async makeGeneral(id, updatedAt) {
		return write(async () => {
			const stored = await storedEntry(id);
			if (!stored?.persona) return false;
			const { persona: _card, ...general } = stored;
			await records.setItemRaw(id, {
				...general,
				updatedAt
			});
			return true;
		});
	},
	/**
	* Replaces the entry with a tombstone when it still belongs to the card of `persona`. General memories belong to the
	* owner, so a run cannot forget them. Resolves to whether it removed the entry.
	*/
	async forget(id, persona, updatedAt) {
		return write(async () => {
			if ((await storedEntry(id))?.persona !== persona) return false;
			await records.setItemRaw(id, {
				id,
				updatedAt,
				deleted: true
			});
			return true;
		});
	},
	/** Replaces each entry with a tombstone, whoever owns it. Only the owner removes entries this way, in Settings. */
	async remove(ids, updatedAt) {
		await write(() => Promise.all(ids.map((id) => records.setItemRaw(id, {
			id,
			updatedAt,
			deleted: true
		}))));
	},
	/** Deletes every record, tombstones too. Only deleting all data uses it. */
	async clear() {
		await write(() => records.clear());
	}
};

export { records, write, storedEntry, memoryRepo };
