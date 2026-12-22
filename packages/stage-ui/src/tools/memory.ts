/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { pipe, string, safeParse, strictObject, description, maxLength, array, minLength, nullable } from "valibot";
import { toJsonSchema } from "xsschema";
import { rawTool } from "@xsai/tool";

var READ_MEMORY_TOOL_NAME = "builtIn_readMemory";
var WRITE_MEMORY_TOOL_NAME = "builtIn_writeMemory";
var FORGET_MEMORY_TOOL_NAME = "builtIn_forgetMemory";
var idSchema = pipe(string(), minLength(1), description("The entry id, as the memory index shows it."));
var readParameters = strictObject({ ids: pipe(array(idSchema), minLength(1), description("Every entry that the reply needs, so one call reads them all.")) });
/** Forgetting an entry takes only its id. */
var forgetParameters = strictObject({ id: idSchema });
var entrySchema = strictObject({
	id: pipe(nullable(string()), description("The id of the entry to change, as the memory index shows it. Null for a new entry.")),
	description: pipe(string(), maxLength(150), description("One line for the index. When the fact fits in one line, write the fact itself. Otherwise write when the fact matters.")),
	body: pipe(string(), minLength(1), maxLength(2e3), description("The fact itself, with what makes it true or when it was said.")),
	category: pipe(nullable(string()), description("What kind of fact this is. A promise, a confession, a deep hurt, a relationship turning point, a major life event or a first time is protected: it is never cleaned up on its own. Use promise, confession, deep_hurt, relationship_turning_point, major_life_event, first_time. Null for an ordinary fact.")),
	keywords: pipe(nullable(array(string())), description("A few words the fact can be found by later: names, places, things. Null when none come to mind.")),
	feeling: pipe(nullable(string()), description("How it landed when it was said, in their own words. Null when the fact carries no feeling of its own.")),
	said_at: pipe(nullable(string()), description("When the fact was said, ISO 8601 such as 2026-11-01T21:30:00+08:00. This is when it happened, not when it is saved. Null when the message does not say."))
});
var writeParameters = strictObject({ entries: pipe(array(entrySchema), minLength(1), description("Every fact to save in this turn, one entry per fact.")) });
/**
* The memory part of a run's prompt: how to use memory, and the index of the run's persona.
* The index changes only when an entry changes, so it stays in the cacheable prefix.
*
* `note` says the index is a selection: once memory is large enough to retrieve
* from, the prompt lists the entries that look related, not every fact.
*/
function composeMemoryPrompt(index, note = "") {
	return [
		"",
		"",
		"Long-term memory. You keep it yourself. Each index line gives the id of one remembered fact, and states the fact or when it matters.",
		`Read entries with ${READ_MEMORY_TOOL_NAME} when they matter for your reply. An index line that already states the fact needs no read.`,
		`Save with ${WRITE_MEMORY_TOOL_NAME} only when someone asks you to remember something, or states a lasting fact. Most turns save nothing.`,
		"One fact per entry. To update an entry, write it with its id instead of adding a near copy. Never save what a recipe already holds, your own rules, codes, passwords, or secrets.",
		`Forget an entry by its id with ${FORGET_MEMORY_TOOL_NAME} when it turns out wrong or someone asks. General entries belong to the owner, so you cannot change or forget them.`,
		index ? `Memory index${note ? ` (${note})` : ""}:\n${index}` : note ? `Memory index (${note}):\nNothing is listed. Read an entry with ${READ_MEMORY_TOOL_NAME} only if the reply needs a fact you are unsure about.` : "The memory index is empty."
	].join("\n");
}
/** Creates the memory tools for one run. The run reads its card's memories and the general ones, and changes only its card's. */
async function createMemoryTools(options) {
	return [
		rawTool({
			name: READ_MEMORY_TOOL_NAME,
			description: "Read long-term memory entries by their index ids.",
			parameters: await toJsonSchema(readParameters),
			execute: async (rawInput) => {
				const parsed = safeParse(readParameters, rawInput);
				if (!parsed.success) return "Give at least one entry id from the memory index.";
				return parsed.output.ids.map((id) => {
					const entry = options.read(id);
					return entry ? `${entry.id} (${entry.persona ? "yours" : "general"}): ${entry.body}` : `No memory entry with id "${id}".`;
				}).join("\n");
			}
		}),
		rawTool({
			name: WRITE_MEMORY_TOOL_NAME,
			description: "Save or update lasting facts in long-term memory, one entry per fact.",
			parameters: await toJsonSchema(writeParameters),
			execute: async (rawInput) => {
				const parsed = safeParse(writeParameters, rawInput);
				if (!parsed.success) return "Memory not saved: each entry needs an id or null, and a body.";
				const lines = [];
				for (const input of parsed.output.entries) {
					const change = {
						id: input.id ?? void 0,
						description: input.description,
						body: input.body
					};
					if (input.category) change.category = input.category;
					if (input.feeling) change.feeling = input.feeling;
					if (input.said_at) change.saidAt = input.said_at;
					if (input.keywords?.length) change.keywords = input.keywords;
					const entry = await options.write(change);
					lines.push(entry ? `Saved memory "${entry.id}".` : "Memory not saved: it needs a body.");
				}
				return lines.join("\n");
			}
		}),
		rawTool({
			name: FORGET_MEMORY_TOOL_NAME,
			description: "Forget one long-term memory entry.",
			parameters: await toJsonSchema(forgetParameters),
			execute: async (rawInput) => {
				const parsed = safeParse(forgetParameters, rawInput);
				return parsed.success && await options.forget(parsed.output.id) ? `Forgot memory "${parsed.output.id}".` : "No memory entry with that id.";
			}
		})
	];
}

export { READ_MEMORY_TOOL_NAME, WRITE_MEMORY_TOOL_NAME, FORGET_MEMORY_TOOL_NAME, idSchema, readParameters, forgetParameters, entrySchema, writeParameters, composeMemoryPrompt, createMemoryTools };
