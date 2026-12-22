/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { useLocalStorage } from "@vueuse/core";
import { record } from "valibot";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";

function valuesOfObj(record) {
	if ("values" in Object) return Object.values(record);
	const values = [];
	for (const key in record) if (record.hasOwnProperty(key)) values.push(record[key]);
	return values;
}
function find(record, predicate) {
	const values = valuesOfObj(record);
	if ("find" in values) return values.find(predicate);
	const valuesNotNever = values;
	for (let i = 0; i < valuesNotNever.length; i++) {
		const value = valuesNotNever[i];
		if (predicate(value)) return value;
	}
}
function forEach(record, run) {
	Object.entries(record).forEach(([key, value]) => run(value, key));
}
function includes(arr, value) {
	return arr.indexOf(value) !== -1;
}
function findArr(record, predicate) {
	for (let i = 0; i < record.length; i++) {
		const value = record[i];
		if (predicate(value)) return value;
	}
}
var subset$2 = [
	"	",
	"\n",
	" ",
	"\"",
	"&",
	"'",
	"/",
	"<",
	"=",
	">"
];
/**
* Encode a node name.
*
* @param {string} value
*   Raw name.
* @returns {string}
*   Escaped name.
*/
function name(value) {
	return escape(value, subset$2);
}
var noncharacter = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
/**
* Escape a string.
*
* @param {string} value
*   Raw string.
* @param {Array<string>} subset
*   Characters to escape.
* @param {RegExp | null | undefined} [unsafe]
*   Regex to scope `subset` to (optional).
* @returns {string}
*   Escaped string.
*/
function escape(value, subset, unsafe) {
	const result = clean(value);
	return unsafe ? result.replace(unsafe, encode) : encode(result);
	/**
	* Actually escape characters.
	*
	* @param {string} value
	*   Raw value.
	* @returns {string}
	*   Copy of `value`, escaped.
	*/
	function encode(value) {
		return stringifyEntitiesLight(value, { subset });
	}
}
/**
* Remove non-characters.
*
* @param {string} value
*   Raw value.
* @returns {string}
*   Copy of `value` with non-characters removed.
*/
function clean(value) {
	return String(value || "").replace(noncharacter, "");
}
/**
* @typedef {import("./index").State} State
*/
/**
* Serialize an attribute value.
*
* @param {string} value
*   Raw attribute value.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized attribute value.
*/
function value(value, state) {
	const result = String(value);
	let quote = state.options.quote || "\"";
	if (state.options.quoteSmart) {
		const other = quote === "\"" ? "'" : "\"";
		if (ccount(result, quote) > ccount(result, other)) quote = other;
	}
	return quote + escape(result, [
		"<",
		"&",
		quote
	]) + quote;
}
/**
* @typedef {import('xast').Instruction} Instruction
*/
var unsafe = /\?>/g;
var subset$1 = [">"];
/**
* Serialize an instruction.
*
* @param {Instruction} node
*   xast instruction node.
* @returns {string}
*   Serialized XML.
*/
function instruction(node) {
	const nodeName = name(node.name) || "x";
	const result = escape(node.value, subset$1, unsafe);
	return "<?" + nodeName + (result ? " " + result : "") + "?>";
}
/**
* @typedef {import('xast').Text} Text
* @typedef {import('../index.js').Raw} Raw
*/
var subset = ["&", "<"];
/**
* Serialize a text.
*
* @param {Raw | Text} node
*   xast text node (or raw).
* @returns {string}
*   Serialized XML.
*/
function text(node) {
	return escape(node.value, subset);
}
/**
* Keeps the tool list a chat turn carries to what a conversation actually uses.
*
* Measured on this machine (see AIRI-QQ-PROTOTYPE.md §26): one ordinary turn carried 18 tool
* definitions, 35,254 characters of schema — about 16k tokens, 79% of the whole request. Three of
* them alone cost 6k: `builtIn_emitSparkCommand` (2,720), `builtIn_proposeRecipe` (1,793) and
* `configure_wake_words` (1,539). A chat that says "下雨了吗" pays for all of it.
*
* The model can only call tools that are present in the request, so the lever is to send fewer of
* them. The heavy ones stay available: the owner turns `settings/tools/slim` off, and nothing is
* removed from the registry.
*/
/**
* Tools kept out of the default turn: character command scripting, recipe authoring, wake-word
* editing, card drawing and icon search. Each is a large schema and a rare need.
*/
var HEAVY_TOOL_NAMES = [
	"builtIn_emitSparkCommand",
	"builtIn_proposeRecipe",
	"builtIn_useRecipe",
	"builtIn_drawCard",
	"builtIn_searchIcons",
	"builtIn_debugRandomNumber",
	"configure_wake_words",
	"image_journal"
];
/**
* Reads the owner's preference. Default on: the measurement above is the reason, and turning it
* off restores the upstream list exactly.
*/
function useSlimTools() {
	return useLocalStorage("settings/tools/slim", true, { listenToStorageChanges: true });
}
/** Extra names the owner wants treated as heavy, from `settings/tools/heavy`. */
function useExtraHeavyToolNames() {
	return useLocalStorage("settings/tools/heavy", [], { listenToStorageChanges: true });
}
function isHeavyTool(name, extra = []) {
	const normalized = name.startsWith("mcp:") ? name.slice(4) : name;
	return HEAVY_TOOL_NAMES.includes(normalized) || extra.includes(normalized);
}
/**
* Drops heavy references when slimming is on. Order is preserved, and an unknown name is never
* dropped — only the names this module knows to be expensive.
*/
function slimToolReferences(references, options) {
	if (!options.slim) return [...references];
	return references.filter((reference) => !isHeavyTool(reference.name, options.extraHeavy ?? []));
}

export { HEAVY_TOOL_NAMES, useSlimTools, useExtraHeavyToolNames, isHeavyTool, slimToolReferences };
