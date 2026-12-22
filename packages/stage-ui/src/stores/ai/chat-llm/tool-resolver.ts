/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { trim } from "valibot";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { tool } from "@xsai/tool";
import { useLlmToolsStore } from "./tools";
import { useImageMemoryStore } from "../../image-memory";
import { createSparkCommandTool } from "../../../../../core-agent/dist/agents/spark-command/index";
import { useSlimTools, useExtraHeavyToolNames, isHeavyTool } from "../../modules/tool-budget";
import { useToolDigestEnabled, digestTools, schemaChars } from "../../modules/tool-digest";
import { setBriefingTools } from "../../modules/briefing";
import { debug } from "../../../tools/debug";
import { mcp } from "../../../tools/mcp";
import { createWebSearchTools } from "../../../tools/web-search";
import { useModsServerChannelStore } from "../../mods/api/channel-server";
import { useWebSearchStore } from "../../modules/web-search";
import { withCallSummary } from "./tool-call-summary";
import { withDescribedImages } from "./tool-images";

/**
* Returns a new array containing only the unique elements from the original array,
* based on the values returned by the mapper function.
*
* When duplicates are found, the first occurrence is kept and the rest are discarded.
*
* @template T - The type of elements in the array.
* @template U - The type of mapped elements.
* @param arr - The array to process.
* @param mapper - The function used to convert the array elements.
* @returns A new array containing only the unique elements from the original array, based on the values returned by the mapper function.
*
* @example
* ```ts
* uniqBy([1.2, 1.5, 2.1, 3.2, 5.7, 5.3, 7.19], Math.floor);
* // [1.2, 2.1, 3.2, 5.7, 7.19]
* ```
*
* @example
* const array = [
*   { category: 'fruit', name: 'apple' },
*   { category: 'fruit', name: 'banana' },
*   { category: 'vegetable', name: 'carrot' },
* ];
* uniqBy(array, item => item.category).length
* // 2
* ```
*/
function uniqBy(arr, mapper) {
	const map = /* @__PURE__ */ new Map();
	for (let i = 0; i < arr.length; i++) {
		const item = arr[i];
		const key = mapper(item, i, arr);
		if (!map.has(key)) map.set(key, item);
	}
	return Array.from(map.values());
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
/**
* @typedef {import("../../../../../agents/src/index").State} State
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
* @typedef {import('xast').Nodes} Nodes
* @typedef {import('xast').Parents} Parents
* @typedef {import('xast').RootContent} RootContent
* @typedef {import("../../../../../agents/src/index").State} State
*/
var own = {}.hasOwnProperty;
var handlers = {
	cdata,
	comment,
	doctype,
	element,
	instruction,
	raw,
	root: all,
	text
};
/**
* Serialize a node.
*
* @param {Nodes} node
*   xast node.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized XML.
*/
function one(node, state) {
	const type = node && node.type;
	if (!type) throw new Error("Expected node, not `" + node + "`");
	if (!own.call(handlers, type)) throw new Error("Cannot compile unknown node `" + type + "`");
	const handle = handlers[type];
	return handle(node, state);
}
/**
* Serialize all children of `parent`.
*
* @param {Parents} parent
*   xast parent node.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized XML.
*/
function all(parent, state) {
	/** @type {Array<RootContent>} */
	const children = parent && parent.children || [];
	let index = -1;
	/** @type {Array<string>} */
	const results = [];
	while (++index < children.length) results[index] = one(children[index], state);
	return results.join("");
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
* @typedef {import('xast').Cdata} Cdata
*/
var unsafe$1 = /]]>/g;
var subset$3 = [">"];
/**
* Serialize a CDATA section.
*
* @param {Cdata} node
*   xast cdata node.
* @returns {string}
*   Serialized XML.
*/
function cdata(node) {
	return "<![CDATA[" + escape(node.value, subset$3, unsafe$1) + "]]>";
}
/**
* @typedef {import('xast').Comment} Comment
*/
/**
* Serialize a comment.
*
* @param {Comment} node
*   xast comment node.
* @returns {string}
*   Serialized XML.
*/
function comment(node) {
	return "<!--" + escape(node.value, ["-"]) + "-->";
}
/**
* @typedef {import('xast').Doctype} Doctype
* @typedef {import("../../../../../agents/src/index").State} State
*/
/**
* Serialize a doctype.
*
* @param {Doctype} node
*   xast doctype node.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized XML.
*/
function doctype(node, state) {
	const nodeName = name(node.name);
	const pub = node.public;
	const sys = node.system;
	let result = "<!DOCTYPE";
	if (nodeName !== "") result += " " + nodeName;
	if (pub) result += " PUBLIC " + value(pub, state);
	else if (sys) result += " SYSTEM";
	if (sys) result += " " + value(sys, state);
	return result + ">";
}
/**
* @typedef {import('xast').Element} Element
* @typedef {import("../../../../../agents/src/index").State} State
*/
var own$1 = {}.hasOwnProperty;
/**
* Serialize an element.
*
* @param {Element} node
*   xast element node.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized XML.
*/
function element(node, state) {
	const nodeName = name(node.name);
	const content = all(node, state);
	const attributes = node.attributes || {};
	const close = content ? false : state.options.closeEmptyElements;
	/** @type {Array<string>} */
	const attrs = [];
	/** @type {string} */
	let key;
	for (key in attributes) if (own$1.call(attributes, key)) {
		const result = attributes[key];
		if (result !== null && result !== void 0) attrs.push(name(key) + "=" + value(result, state));
	}
	return "<" + nodeName + (attrs.length === 0 ? "" : " " + attrs.join(" ")) + (close ? (state.options.tightClose ? "" : " ") + "/" : "") + ">" + content + (close ? "" : "</" + nodeName + ">");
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
* @typedef {import('../index.js').Raw} Raw
* @typedef {import("../../../../../agents/src/index").State} State
*/
/**
* Serialize a (non-standard) raw.
*
* @param {Raw} node
*   xast raw node.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized XML.
*/
function raw(node, state) {
	return state.options.allowDangerousXml ? node.value : text(node);
}
var lastDigestReport = "";
/** One line per distinct result, so the console stays readable across turns. */
function reportDigest(digested, kept) {
	const after = schemaChars(digested);
	const before = schemaChars(kept);
	const report = `${kept.length} tools ${before}→${after} chars`;
	if (report === lastDigestReport) return;
	lastDigestReport = report;
	globalThis.__airiToolDigest = {
		tools: kept.length,
		before,
		after
	};
	console.info("[tools] schema prose trimmed:", report);
}
/**
* Reads the provider-visible name from an xsai tool.
*/
function toolNameFrom(tool) {
	const candidate = tool;
	return candidate.function?.name ?? candidate.name;
}
async function resolveToolSource(source) {
	return typeof source === "function" ? await source() : source;
}
async function resolveCustomTools(customTools) {
	if (typeof customTools === "function") return await customTools() ?? [];
	return customTools ?? [];
}
async function resolveActiveTools(activeTools) {
	if (activeTools != null) return activeTools;
	return useLlmToolsStore().activeTools;
}
async function resolveSparkCommandTools(sparkCommandTools) {
	if (sparkCommandTools != null) return resolveToolSource(sparkCommandTools);
	const modsServerChannelStore = useModsServerChannelStore();
	const sendSparkCommand = (command) => {
		delete command.destinations;
		modsServerChannelStore.send({
			type: "spark:command",
			data: command
		});
	};
	return createSparkCommandTool({ sendSparkCommand });
}
async function resolveWebSearchTools(webSearchTools) {
	if (webSearchTools != null) return resolveToolSource(webSearchTools);
	const webSearchStore = useWebSearchStore();
	if (!webSearchStore.configured) return [];
	return createWebSearchTools({
		provider: webSearchStore.provider,
		apiKey: webSearchStore.activeApiKey.trim()
	});
}
/**
* Resolves every tool visible to an LLM request.
*
* Runtime tools are placed last before de-duplication. The reverse/uniq/reverse
* pass preserves the existing stable order while letting later runtime
* registrations win when names collide with built-in or custom tools.
*
* Every tool asks the model for a summary of each call. See {@link withCallSummary}.
*/
async function resolveLlmTools(options = {}) {
	const activeTools = await resolveActiveTools(options.activeTools);
	const [builtInTools, debugTools, sparkCommandTools, webSearchTools, customTools] = await Promise.all([
		resolveToolSource(options.builtInTools ?? mcp),
		resolveToolSource(options.debugTools ?? debug),
		resolveSparkCommandTools(options.sparkCommandTools),
		resolveWebSearchTools(options.webSearchTools),
		resolveCustomTools(options.customTools)
	]);
	const tools = uniqBy([
		...builtInTools,
		...debugTools,
		...sparkCommandTools,
		...webSearchTools,
		...customTools,
		...activeTools
	].toReversed(), (tool) => toolNameFrom(tool) ?? tool).toReversed().map(withCallSummary);
	const slim = useSlimTools();
	const extraHeavy = useExtraHeavyToolNames();
	const kept = slim.value ? tools.filter((tool) => !isHeavyTool(toolNameFrom(tool) ?? "", extraHeavy.value)) : tools;
	const digest = useToolDigestEnabled();
	const digested = digest.value ? digestTools(kept) : kept;
	setBriefingTools(digested.map((tool) => ({ name: tool.function.name })));
	if (digest.value && digested.length > 0) reportDigest(digested, kept);
	const describeImage = options.describeImage;
	if (!describeImage) return digested;
	const imageMemory = useImageMemoryStore();
	const remembering = async (url) => {
		const known = await imageMemory.recall(url).catch(() => void 0);
		if (known) return known;
		const description = await describeImage(url);
		imageMemory.remember(url, description).catch(() => void 0);
		return description;
	};
	return digested.map((tool) => withDescribedImages(tool, remembering));
}

export { lastDigestReport, reportDigest, toolNameFrom, resolveToolSource, resolveCustomTools, resolveActiveTools, resolveSparkCommandTools, resolveWebSearchTools, resolveLlmTools };
