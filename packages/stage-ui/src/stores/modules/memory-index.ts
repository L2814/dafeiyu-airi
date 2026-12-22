/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { hasMemoryContent } from "./memory-retrieval";
import { memoryIndexLine } from "./memory-age";
import { partitionByDecay, staleIndexLine } from "./memory-protect";

/**
* The whole index she reads at the start of a turn, as one string.
*
* It used to live inside the store, which made the one piece of text that decides how she talks about
* the past impossible to test without IndexedDB. The rules it encodes are small but real: her own
* memories come first, general ones after, each line carries its age, and anything that folded away
* becomes a single line at the end of its section.
*/
/** One line per entry, plus the folded line for whatever is too old to keep its own. */
function sectionOf(title, entries, now) {
	if (!entries.length) return void 0;
	const { active, stale } = partitionByDecay(entries, now);
	const lines = active.map((entry) => memoryIndexLine(entry, now));
	const folded = staleIndexLine(stale, now);
	if (folded) lines.push(folded);
	return `${title}:\n${lines.join("\n")}`;
}
/**
* The index for one card.
*
* Use when:
* - A run starts and needs to know what she already remembers
*
* Expects:
* - `entries` are the entries chosen for this turn, already narrowed by relevance if retrieval ran
*
* Returns:
* - The block the prompt carries: her own memories, then the general ones she can read
*/
function composeMemoryIndex(entries, personaId, now = Date.now()) {
	const visible = entries.filter((entry) => hasMemoryContent(entry)).filter((entry) => !entry.persona || entry.persona === personaId);
	return [sectionOf("Your own", visible.filter((entry) => entry.persona === personaId), now), sectionOf("General", visible.filter((entry) => !entry.persona), now)].filter((block) => Boolean(block)).join("\n");
}

export { sectionOf, composeMemoryIndex };
