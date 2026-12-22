const globalThis_ = globalThis;
/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, toRaw, inject, watch, hasInjectionContext, onScopeDispose } from "vue";
import { refManualReset } from "@vueuse/shared";
import { storeToRefs, defineStore, getActivePinia } from "pinia";
import { errorMessageFrom } from "@moeru/std";
import { getDefinedProvider } from "../../libs/providers/providers/registry";
import { object, string, array } from "zod";
import { postJSON } from "@xsai/shared";
import { trim, record, is } from "valibot";
import { useLocalStorageManualReset } from "../../../../stage-shared/src/composables/use-local-storage-manual-reset/index";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { useStoreI18n } from "../../libs/i18n/fallback";
import { client } from "../../composables/api";
import { throwIfAborted } from "../../libs/inference/protocol";
import { OFFICIAL_SPEECH_PROVIDER_ID, OFFICIAL_SPEECH_STREAMING_PROVIDER_ID } from "../../libs/providers/providers/official/constants";
import { picksSpeechVoiceAutomatically, pickOfficialSpeechVoice } from "../../libs/providers/providers/official/index";
import { useProviderConfigStore } from "../providers/config";
import { useProviderStore } from "../providers/provider";
import { injectKeyPiniaSynced } from "../../libs/pinia/synced-context";
import { streamSpeech } from "../../libs/speech/streaming-pipeline";

/**
* Checks if two values are equal, including support for `Date`, `RegExp`, and deep object comparison.
*
* @param a - The first value to compare.
* @param b - The second value to compare.
* @returns `true` if the values are equal, otherwise `false`.
*
* @example
* isEqual(1, 1); // true
* isEqual({ a: 1 }, { a: 1 }); // true
* isEqual(/abc/g, /abc/g); // true
* isEqual(new Date('2020-01-01'), new Date('2020-01-01')); // true
* isEqual([1, 2, 3], [1, 2, 3]); // true
*/
function isEqual(a, b) {
	return isEqualWith(a, b, noop);
}
var now = () => Math.floor(Date.now() / 1e3);
/**
* Rate limit: don't refetch on focus if a session request was made within this many seconds
*/
var FOCUS_REFETCH_RATE_LIMIT_SECONDS = 5;
function createSessionRefreshManager(opts) {
	const { fetchSession, shouldPollSession = () => true, sessionSignal, options = {} } = opts;
	const refetchInterval = options.sessionOptions?.refetchInterval ?? 0;
	const refetchOnWindowFocus = options.sessionOptions?.refetchOnWindowFocus ?? true;
	const refetchWhenOffline = options.sessionOptions?.refetchWhenOffline ?? false;
	const state = {
		isInitialized: false,
		lastSessionRequest: 0
	};
	const shouldRefetch = () => {
		return refetchWhenOffline || getGlobalOnlineManager().isOnline;
	};
	const triggerRefetch = (event) => {
		if (!shouldRefetch()) return;
		if (event?.event === "storage") {
			fetchSession();
			return;
		}
		if (event?.event === "poll") {
			state.lastSessionRequest = now();
			fetchSession();
			return;
		}
		if (event?.event === "visibilitychange") {
			if (now() - state.lastSessionRequest < FOCUS_REFETCH_RATE_LIMIT_SECONDS) return;
			state.lastSessionRequest = now();
			fetchSession();
			return;
		}
		fetchSession();
	};
	const broadcastSessionUpdate = (trigger) => {
		getGlobalBroadcastChannel().post({
			event: "session",
			data: { trigger },
			clientId: Math.random().toString(36).substring(7)
		});
	};
	const setupPolling = () => {
		if (refetchInterval && refetchInterval > 0) state.pollInterval = setInterval(() => {
			if (shouldPollSession()) triggerRefetch({ event: "poll" });
		}, refetchInterval * 1e3);
	};
	const setupBroadcast = () => {
		state.unsubscribeBroadcast = getGlobalBroadcastChannel().subscribe(() => {
			triggerRefetch({ event: "storage" });
		});
	};
	const setupFocusRefetch = () => {
		if (!refetchOnWindowFocus) return;
		state.unsubscribeFocus = getGlobalFocusManager().subscribe(() => {
			triggerRefetch({ event: "visibilitychange" });
		});
	};
	const setupOnlineRefetch = () => {
		state.unsubscribeOnline = getGlobalOnlineManager().subscribe((online) => {
			if (online) triggerRefetch({ event: "visibilitychange" });
		});
	};
	const setupSignalSubscription = () => {
		state.unsubscribeSignal = sessionSignal.listen(() => {
			fetchSession();
		});
	};
	const init = () => {
		if (state.isInitialized) return;
		state.isInitialized = true;
		setupPolling();
		setupBroadcast();
		setupFocusRefetch();
		setupOnlineRefetch();
		setupSignalSubscription();
		state.cleanupBroadcastSetup = getGlobalBroadcastChannel().setup();
		state.cleanupFocusSetup = getGlobalFocusManager().setup();
		state.cleanupOnlineSetup = getGlobalOnlineManager().setup();
	};
	const cleanup = () => {
		if (!state.isInitialized) return;
		if (state.pollInterval) {
			clearInterval(state.pollInterval);
			state.pollInterval = void 0;
		}
		if (state.unsubscribeBroadcast) {
			state.unsubscribeBroadcast();
			state.unsubscribeBroadcast = void 0;
		}
		if (state.unsubscribeFocus) {
			state.unsubscribeFocus();
			state.unsubscribeFocus = void 0;
		}
		if (state.unsubscribeOnline) {
			state.unsubscribeOnline();
			state.unsubscribeOnline = void 0;
		}
		if (state.unsubscribeSignal) {
			state.unsubscribeSignal();
			state.unsubscribeSignal = void 0;
		}
		if (state.cleanupBroadcastSetup) {
			state.cleanupBroadcastSetup();
			state.cleanupBroadcastSetup = void 0;
		}
		if (state.cleanupFocusSetup) {
			state.cleanupFocusSetup();
			state.cleanupFocusSetup = void 0;
		}
		if (state.cleanupOnlineSetup) {
			state.cleanupOnlineSetup();
			state.cleanupOnlineSetup = void 0;
		}
		state.isInitialized = false;
		state.lastSessionRequest = 0;
	};
	return {
		init,
		cleanup,
		triggerRefetch,
		broadcastSessionUpdate
	};
}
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
var generateSpeech = async (options) => postJSON("audio/speech", options).then(async (res) => res.arrayBuffer());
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
* @typedef {import('xast').Literal} Literal
* @typedef {import('xast').Nodes} Nodes
*/
/**
* @typedef Options
*   Configuration.
* @property {boolean | null | undefined} [allowDangerousXml=false]
*   Allow `raw` nodes and insert them as raw XML (default: `false`).
*
*   When `false`, `Raw` nodes are encoded.
*
*   > ⚠️ **Danger**: only set this if you completely trust the content.
* @property {boolean | null | undefined} [closeEmptyElements=false]
*   Close elements without any content with slash (`/`) on the opening tag
*   instead of an end tag: `<circle />` instead of `<circle></circle>`
*   (default: `false`).
*
*   See `tightClose` to control whether a space is used before the slash.
* @property {Quote | null | undefined} [quote='"']
*   Preferred quote to use (default: `'"'`).
* @property {boolean | null | undefined} [quoteSmart=false]
*   Use the other quote if that results in less bytes (default: `false`).
* @property {boolean | null | undefined} [tightClose=false]
*   Do not use an extra space when closing self-closing elements: `<circle/>`
*   instead of `<circle />` (default: `false`).
*
*   > 👉 **Note**: only used if `closeEmptyElements: true`.
*
* @typedef {'"' | "'"} Quote
*   XML quotes for attribute values.
*
* @typedef State
*   Info passed around about the current state.
* @property {Options} options
*   Configuration.
*/
/**
* Serialize a xast tree to XML.
*
* @param {Array<Nodes> | Nodes} tree
*   xast node(s) to serialize.
* @param {Options | null | undefined} [options]
*   Configuration (optional).
* @returns {string}
*   Serialized XML.
*/
function toXml(tree, options) {
	/** @type {State} */
	const state = { options: options || {} };
	if (typeof state.options.quote === "string" && state.options.quote !== "\"" && state.options.quote !== "'") throw new Error("Invalid quote `" + state.options.quote + "`, expected `'` or `\"`");
	return one(Array.isArray(tree) ? {
		type: "root",
		children: tree
	} : tree, state);
}
/**
* @typedef {import('xast').Element} Element
* @typedef {import('xast').Nodes} Nodes
* @typedef {import('xast').Root} Root
*/
/**
* @typedef {Element | Root} Result
*   Result from a `x` call.
*
* @typedef {boolean | number | string | null | undefined} Value
*   Attribute value
*
* @typedef {{[attribute: string]: Value}} Attributes
*   Acceptable value for element properties.
*
* @typedef {boolean | number | string | null | undefined} PrimitiveChild
*   Primitive children, either ignored (nullish), or turned into text nodes.
* @typedef {Array<Nodes | PrimitiveChild>} ArrayChild
*   List of children.
* @typedef {Nodes | PrimitiveChild | ArrayChild} Child
*   Acceptable child value.
*/
/**
* @typedef {import('./jsx-classic.js').Element} x.JSX.Element
* @typedef {import('./jsx-classic.js').IntrinsicAttributes} x.JSX.IntrinsicAttributes
* @typedef {import('./jsx-classic.js').IntrinsicElements} x.JSX.IntrinsicElements
* @typedef {import('./jsx-classic.js').ElementChildrenAttribute} x.JSX.ElementChildrenAttribute
*/
/**
* Create XML trees in xast.
*
* @param name
*   Qualified name.
*
*   Case sensitive and can contain a namespace prefix (such as `rdf:RDF`).
*   When string, an `Element` is built.
*   When nullish, a `Root` is built instead.
* @param attributes
*   Attributes of the element or first child.
* @param children
*   Children of the node.
* @returns
*   `Element` or `Root`.
*/
var x = (
/**
* @param {string | null | undefined} [name]
* @param {Attributes | Child | null | undefined} [attributes]
* @param {Array<Child>} children
* @returns {Result}
*/
function(name, attributes, ...children) {
	let index = -1;
	/** @type {Result} */
	let node;
	if (name === void 0 || name === null) {
		node = {
			type: "root",
			children: []
		};
		children.unshift(attributes);
	} else if (typeof name === "string") {
		node = {
			type: "element",
			name,
			attributes: {},
			children: []
		};
		if (isAttributes(attributes)) {
			/** @type {string} */
			let key;
			for (key in attributes) if (attributes[key] !== void 0 && attributes[key] !== null && (typeof attributes[key] !== "number" || !Number.isNaN(attributes[key]))) node.attributes[key] = String(attributes[key]);
		} else children.unshift(attributes);
	} else throw new TypeError("Expected element name, got `" + name + "`");
	while (++index < children.length) addChild(node.children, children[index]);
	return node;
});
/**
* Add children.
*
* @param {Array<Child>} nodes
*   List of nodes.
* @param {Child} value
*   Child.
* @returns {undefined}
*   Nothing.
*/
function addChild(nodes, value) {
	let index = -1;
	if (value === void 0 || value === null) {} else if (typeof value === "string" || typeof value === "number") nodes.push({
		type: "text",
		value: String(value)
	});
	else if (Array.isArray(value)) while (++index < value.length) addChild(nodes, value[index]);
	else if (typeof value === "object" && "type" in value) {
		if (value.type === "root") addChild(nodes, value.children);
		else nodes.push(value);
	} else throw new TypeError("Expected node, nodes, string, got `" + value + "`");
}
/**
* Check if `value` is `Attributes`.
*
* @param {Attributes | Child} value
*   Value.
* @returns {value is Attributes}
*   Whether `value` is `Attributes`.
*/
function isAttributes(value) {
	if (value === null || value === void 0 || typeof value !== "object" || Array.isArray(value)) return false;
	return true;
}
/**
* A no-operation function that does nothing.
* This can be used as a placeholder or default function.
*
* @example
* noop(); // Does nothing
*
* @returns This function does not return anything.
*/
function noop() {}
/**
* Compares two values for equality using a custom comparison function.
*
* The custom function allows for fine-tuned control over the comparison process. If it returns a boolean, that result determines the equality. If it returns undefined, the function falls back to the default equality comparison.
*
* This function also uses the custom equality function to compare values inside objects,
* arrays, maps, sets, and other complex structures, ensuring a deep comparison.
*
* This approach provides flexibility in handling complex comparisons while maintaining efficient default behavior for simpler cases.
*
* The custom comparison function can take up to six parameters:
* - `x`: The value from the first object `a`.
* - `y`: The value from the second object `b`.
* - `property`: The property key used to get `x` and `y`.
* - `xParent`: The parent of the first value `x`.
* - `yParent`: The parent of the second value `y`.
* - `stack`: An internal stack (Map) to handle circular references.
*
* @param a - The first value to compare.
* @param b - The second value to compare.
* @param areValuesEqual - A function to customize the comparison.
*   If it returns a boolean, that result will be used. If it returns undefined,
*   the default equality comparison will be used.
* @returns `true` if the values are equal according to the customizer, otherwise `false`.
*
* @example
* const customizer = (a, b) => {
*   if (typeof a === 'string' && typeof b === 'string') {
*     return a.toLowerCase() === b.toLowerCase();
*   }
* };
* isEqualWith('Hello', 'hello', customizer); // true
* isEqualWith({ a: 'Hello' }, { a: 'hello' }, customizer); // true
* isEqualWith([1, 2, 3], [1, 2, 3], customizer); // true
*/
function isEqualWith(a, b, areValuesEqual) {
	return isEqualWithImpl(a, b, void 0, void 0, void 0, void 0, areValuesEqual);
}
function isEqualWithImpl(a, b, property, aParent, bParent, stack, areValuesEqual) {
	const result = areValuesEqual(a, b, property, aParent, bParent, stack);
	if (result !== void 0) return result;
	if (typeof a === typeof b) switch (typeof a) {
		case "bigint":
		case "string":
		case "boolean":
		case "symbol":
		case "undefined": return a === b;
		case "number": return a === b || Object.is(a, b);
		case "function": return a === b;
		case "object": return areObjectsEqual(a, b, stack, areValuesEqual);
	}
	return areObjectsEqual(a, b, stack, areValuesEqual);
}
function areObjectsEqual(a, b, stack, areValuesEqual) {
	if (Object.is(a, b)) return true;
	let aTag = getTag(a);
	let bTag = getTag(b);
	if (aTag === "[object Arguments]") aTag = objectTag;
	if (bTag === "[object Arguments]") bTag = objectTag;
	if (aTag !== bTag) return false;
	switch (aTag) {
		case stringTag: return a.toString() === b.toString();
		case numberTag: return eq(a.valueOf(), b.valueOf());
		case booleanTag:
		case dateTag:
		case symbolTag: return Object.is(a.valueOf(), b.valueOf());
		case regexpTag: return a.source === b.source && a.flags === b.flags;
		case functionTag: return a === b;
	}
	stack = stack ?? /* @__PURE__ */ new Map();
	const aStack = stack.get(a);
	const bStack = stack.get(b);
	if (aStack != null && bStack != null) return aStack === b;
	stack.set(a, b);
	stack.set(b, a);
	try {
		switch (aTag) {
			case mapTag:
				if (a.size !== b.size) return false;
				for (const [key, value] of a.entries()) if (!b.has(key) || !isEqualWithImpl(value, b.get(key), key, a, b, stack, areValuesEqual)) return false;
				return true;
			case setTag: {
				if (a.size !== b.size) return false;
				const aValues = Array.from(a.values());
				const bValues = Array.from(b.values());
				for (let i = 0; i < aValues.length; i++) {
					const aValue = aValues[i];
					const index = bValues.findIndex((bValue) => {
						return isEqualWithImpl(aValue, bValue, void 0, a, b, stack, areValuesEqual);
					});
					if (index === -1) return false;
					bValues.splice(index, 1);
				}
				return true;
			}
			case arrayTag:
			case uint8ArrayTag:
			case uint8ClampedArrayTag:
			case uint16ArrayTag:
			case uint32ArrayTag:
			case bigUint64ArrayTag:
			case int8ArrayTag:
			case int16ArrayTag:
			case int32ArrayTag:
			case bigInt64ArrayTag:
			case float32ArrayTag:
			case float64ArrayTag:
				if (isBuffer(a) !== isBuffer(b)) return false;
				if (a.length !== b.length) return false;
				for (let i = 0; i < a.length; i++) if (!isEqualWithImpl(a[i], b[i], i, a, b, stack, areValuesEqual)) return false;
				return true;
			case arrayBufferTag:
				if (a.byteLength !== b.byteLength) return false;
				return areObjectsEqual(new Uint8Array(a), new Uint8Array(b), stack, areValuesEqual);
			case dataViewTag:
				if (a.byteLength !== b.byteLength || a.byteOffset !== b.byteOffset) return false;
				return areObjectsEqual(new Uint8Array(a), new Uint8Array(b), stack, areValuesEqual);
			case errorTag: return a.name === b.name && a.message === b.message;
			case objectTag: {
				if (!(areObjectsEqual(a.constructor, b.constructor, stack, areValuesEqual) || isPlainObject$3(a) && isPlainObject$3(b))) return false;
				const aKeys = [...Object.keys(a), ...getSymbols(a)];
				const bKeys = [...Object.keys(b), ...getSymbols(b)];
				if (aKeys.length !== bKeys.length) return false;
				for (let i = 0; i < aKeys.length; i++) {
					const propKey = aKeys[i];
					const aProp = a[propKey];
					if (!Object.hasOwn(b, propKey)) return false;
					const bProp = b[propKey];
					if (!isEqualWithImpl(aProp, bProp, propKey, a, b, stack, areValuesEqual)) return false;
				}
				return true;
			}
			default: return false;
		}
	} finally {
		stack.delete(a);
		stack.delete(b);
	}
}
var kBroadcastChannel = Symbol.for("better-auth:broadcast-channel");
var now$1 = () => Math.floor(Date.now() / 1e3);
var WindowBroadcastChannel = class {
	listeners = /* @__PURE__ */ new Set();
	name;
	constructor(name = "better-auth.message") {
		this.name = name;
	}
	subscribe(listener) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
	post(message) {
		if (typeof window === "undefined") return;
		try {
			localStorage.setItem(this.name, JSON.stringify({
				...message,
				timestamp: now$1()
			}));
		} catch {}
	}
	setup() {
		if (typeof window === "undefined" || typeof window.addEventListener === "undefined") return () => {};
		const handler = (event) => {
			if (event.key !== this.name) return;
			const message = JSON.parse(event.newValue ?? "{}");
			if (message?.event !== "session" || !message?.data) return;
			this.listeners.forEach((listener) => listener(message));
		};
		window.addEventListener("storage", handler);
		return () => {
			window.removeEventListener("storage", handler);
		};
	}
};
function getGlobalBroadcastChannel(name = "better-auth.message") {
	if (!globalThis[kBroadcastChannel]) globalThis[kBroadcastChannel] = new WindowBroadcastChannel(name);
	return globalThis[kBroadcastChannel];
}
var kFocusManager = Symbol.for("better-auth:focus-manager");
var WindowFocusManager = class {
	listeners = /* @__PURE__ */ new Set();
	subscribe(listener) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
	setFocused(focused) {
		this.listeners.forEach((listener) => listener(focused));
	}
	setup() {
		if (typeof window === "undefined" || typeof document === "undefined" || typeof window.addEventListener === "undefined") return () => {};
		const visibilityHandler = () => {
			if (document.visibilityState === "visible") this.setFocused(true);
		};
		document.addEventListener("visibilitychange", visibilityHandler, false);
		return () => {
			document.removeEventListener("visibilitychange", visibilityHandler, false);
		};
	}
};
function getGlobalFocusManager() {
	if (!globalThis[kFocusManager]) globalThis[kFocusManager] = new WindowFocusManager();
	return globalThis[kFocusManager];
}
var kOnlineManager = Symbol.for("better-auth:online-manager");
var WindowOnlineManager = class {
	listeners = /* @__PURE__ */ new Set();
	isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
	subscribe(listener) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
	setOnline(online) {
		this.isOnline = online;
		this.listeners.forEach((listener) => listener(online));
	}
	setup() {
		if (typeof window === "undefined" || typeof window.addEventListener === "undefined") return () => {};
		const onOnline = () => this.setOnline(true);
		const onOffline = () => this.setOnline(false);
		window.addEventListener("online", onOnline, false);
		window.addEventListener("offline", onOffline, false);
		return () => {
			window.removeEventListener("online", onOnline, false);
			window.removeEventListener("offline", onOffline, false);
		};
	}
};
function getGlobalOnlineManager() {
	if (!globalThis[kOnlineManager]) globalThis[kOnlineManager] = new WindowOnlineManager();
	return globalThis[kOnlineManager];
}
var getType = (payload) => Object.prototype.toString.call(payload).slice(8, -1);
var isUndefined = (payload) => typeof payload === "undefined";
var isNull = (payload) => payload === null;
var isPlainObject$1 = (payload) => {
	if (typeof payload !== "object" || payload === null) return false;
	if (payload === Object.prototype) return false;
	if (Object.getPrototypeOf(payload) === null) return true;
	return Object.getPrototypeOf(payload) === Object.prototype;
};
var isEmptyObject = (payload) => isPlainObject$1(payload) && Object.keys(payload).length === 0;
var isArray = (payload) => Array.isArray(payload);
var isString = (payload) => typeof payload === "string";
var isNumber = (payload) => typeof payload === "number" && !isNaN(payload);
var isBoolean = (payload) => typeof payload === "boolean";
var isRegExp = (payload) => payload instanceof RegExp;
var isMap = (payload) => payload instanceof Map;
var isSet = (payload) => payload instanceof Set;
var isSymbol = (payload) => getType(payload) === "Symbol";
var isDate = (payload) => payload instanceof Date && !isNaN(payload.valueOf());
var isError = (payload) => payload instanceof Error;
var isNaNValue = (payload) => typeof payload === "number" && isNaN(payload);
var isPrimitive = (payload) => isBoolean(payload) || isNull(payload) || isUndefined(payload) || isNumber(payload) || isString(payload) || isSymbol(payload);
var isBigint = (payload) => typeof payload === "bigint";
var isInfinite = (payload) => payload === Infinity || payload === -Infinity;
var isTypedArray = (payload) => ArrayBuffer.isView(payload) && !(payload instanceof DataView);
var isURL = (payload) => payload instanceof URL;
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
* @typedef {import('xast').Nodes} Nodes
* @typedef {import('xast').Parents} Parents
* @typedef {import('xast').RootContent} RootContent
* @typedef {import("./index").State} State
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
/**
* Checks if the given value is a Buffer instance.
*
* This function tests whether the provided value is an instance of Buffer.
* It returns `true` if the value is a Buffer, and `false` otherwise.
*
* This function can also serve as a type predicate in TypeScript, narrowing the type of the argument to `Buffer`.
*
* @param x - The value to check if it is a Buffer.
* @returns Returns `true` if `x` is a Buffer, else `false`.
*
* @example
* const buffer = Buffer.from("test");
* console.log(isBuffer(buffer)); // true
*
* const notBuffer = "not a buffer";
* console.log(isBuffer(notBuffer)); // false
*/
function isBuffer(x) {
	return typeof globalThis_.Buffer !== "undefined" && globalThis_.Buffer.isBuffer(x);
}
function getSymbols(object) {
	return Object.getOwnPropertySymbols(object).filter((symbol) => Object.prototype.propertyIsEnumerable.call(object, symbol));
}
/**
* Gets the `toStringTag` of `value`.
*
* @private
* @param {T} value The value to query.
* @returns {string} Returns the `Object.prototype.toString.call` result.
*/
function getTag(value) {
	if (value == null) return value === void 0 ? "[object Undefined]" : "[object Null]";
	return Object.prototype.toString.call(value);
}
var regexpTag = "[object RegExp]";
var stringTag = "[object String]";
var numberTag = "[object Number]";
var booleanTag = "[object Boolean]";
var argumentsTag = "[object Arguments]";
var symbolTag = "[object Symbol]";
var dateTag = "[object Date]";
var mapTag = "[object Map]";
var setTag = "[object Set]";
var arrayTag = "[object Array]";
var functionTag = "[object Function]";
var arrayBufferTag = "[object ArrayBuffer]";
var objectTag = "[object Object]";
var errorTag = "[object Error]";
var dataViewTag = "[object DataView]";
var uint8ArrayTag = "[object Uint8Array]";
var uint8ClampedArrayTag = "[object Uint8ClampedArray]";
var uint16ArrayTag = "[object Uint16Array]";
var uint32ArrayTag = "[object Uint32Array]";
var bigUint64ArrayTag = "[object BigUint64Array]";
var int8ArrayTag = "[object Int8Array]";
var int16ArrayTag = "[object Int16Array]";
var int32ArrayTag = "[object Int32Array]";
var bigInt64ArrayTag = "[object BigInt64Array]";
var float32ArrayTag = "[object Float32Array]";
var float64ArrayTag = "[object Float64Array]";
/**
* Checks if a given value is a plain object.
*
* @param value - The value to check.
* @returns True if the value is a plain object, otherwise false.
*
* @example
* ```typescript
* // ✅👇 True
*
* isPlainObject({ });                       // ✅
* isPlainObject({ key: 'value' });          // ✅
* isPlainObject({ key: new Date() });       // ✅
* isPlainObject(new Object());              // ✅
* isPlainObject(Object.create(null));       // ✅
* isPlainObject({ nested: { key: true} });  // ✅
* isPlainObject(new Proxy({}, {}));         // ✅
* isPlainObject({ [Symbol('tag')]: 'A' });  // ✅
*
* // ✅👇 (cross-realms, node context, workers, ...)
* const runInNewContext = await import('node:vm').then(
*     (mod) => mod.runInNewContext
* );
* isPlainObject(runInNewContext('({})'));   // ✅
*
* // ❌👇 False
*
* class Test { };
* isPlainObject(new Test())           // ❌
* isPlainObject(10);                  // ❌
* isPlainObject(null);                // ❌
* isPlainObject('hello');             // ❌
* isPlainObject([]);                  // ❌
* isPlainObject(new Date());          // ❌
* isPlainObject(new Uint8Array([1])); // ❌
* isPlainObject(Buffer.from('ABC'));  // ❌
* isPlainObject(Promise.resolve({})); // ❌
* isPlainObject(Object.create({}));   // ❌
* isPlainObject(new (class Cls {}));  // ❌
* isPlainObject(globalThis);          // ❌,
* ```
*/
function isPlainObject$3(value) {
	if (!value || typeof value !== "object") return false;
	const proto = Object.getPrototypeOf(value);
	if (!(proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null)) return false;
	return Object.prototype.toString.call(value) === "[object Object]";
}
/**
* Performs a `SameValueZero` comparison between two values to determine if they are equivalent.
*
* @param value The value to compare.
* @param other The other value to compare.
* @returns Returns `true` if the values are equivalent, else `false`.
*
* @example
* eq(1, 1); // true
* eq(0, -0); // true
* eq(NaN, NaN); // true
* eq('a', Object('a')); // false
*/
function eq(value, other) {
	return value === other || Number.isNaN(value) && Number.isNaN(other);
}
var SuperJSON = class {
	/**
	* @param dedupeReferentialEqualities  If true, SuperJSON will make sure only one instance of referentially equal objects are serialized and the rest are replaced with `null`.
	*/
	constructor({ dedupe = false } = {}) {
		this.classRegistry = new ClassRegistry();
		this.symbolRegistry = new Registry((s) => s.description ?? "");
		this.customTransformerRegistry = new CustomTransformerRegistry();
		this.allowedErrorProps = [];
		this.dedupe = dedupe;
	}
	serialize(object) {
		const identities = /* @__PURE__ */ new Map();
		const output = walker(object, identities, this, this.dedupe);
		const res = { json: output.transformedValue };
		if (output.annotations) res.meta = {
			...res.meta,
			values: output.annotations
		};
		const equalityAnnotations = generateReferentialEqualityAnnotations(identities, this.dedupe);
		if (equalityAnnotations) res.meta = {
			...res.meta,
			referentialEqualities: equalityAnnotations
		};
		if (res.meta) res.meta.v = 1;
		return res;
	}
	deserialize(payload, options) {
		const { json, meta } = payload;
		let result = options?.inPlace ? json : copy(json);
		if (meta?.values) result = applyValueAnnotations(result, meta.values, meta.v ?? 0, this);
		if (meta?.referentialEqualities) result = applyReferentialEqualityAnnotations(result, meta.referentialEqualities, meta.v ?? 0);
		return result;
	}
	stringify(object) {
		return JSON.stringify(this.serialize(object));
	}
	parse(string) {
		return this.deserialize(JSON.parse(string), { inPlace: true });
	}
	registerClass(v, options) {
		this.classRegistry.register(v, options);
	}
	registerSymbol(v, identifier) {
		this.symbolRegistry.register(v, identifier);
	}
	registerCustom(transformer, name) {
		this.customTransformerRegistry.register({
			name,
			...transformer
		});
	}
	allowErrorProps(...props) {
		this.allowedErrorProps.push(...props);
	}
};
SuperJSON.registerClass;
SuperJSON.registerCustom;
SuperJSON.registerSymbol;
SuperJSON.allowErrorProps;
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
* @typedef {import("./index").State} State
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
* @typedef {import("./index").State} State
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
* @typedef {import('../index.js').Raw} Raw
* @typedef {import("./index").State} State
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
var Registry = class {
	constructor(generateIdentifier) {
		this.generateIdentifier = generateIdentifier;
		this.kv = new DoubleIndexedKV();
	}
	register(value, identifier) {
		if (this.kv.getByValue(value)) return;
		if (!identifier) identifier = this.generateIdentifier(value);
		this.kv.set(identifier, value);
	}
	clear() {
		this.kv.clear();
	}
	getIdentifier(value) {
		return this.kv.getByValue(value);
	}
	getValue(identifier) {
		return this.kv.getByKey(identifier);
	}
};
var ClassRegistry = class extends Registry {
	constructor() {
		super((c) => c.name);
		this.classToAllowedProps = /* @__PURE__ */ new Map();
	}
	register(value, options) {
		if (typeof options === "object") {
			if (options.allowProps) this.classToAllowedProps.set(value, options.allowProps);
			super.register(value, options.identifier);
		} else super.register(value, options);
	}
	getAllowedProps(value) {
		return this.classToAllowedProps.get(value);
	}
};
var CustomTransformerRegistry = class {
	constructor() {
		this.transfomers = {};
	}
	register(transformer) {
		this.transfomers[transformer.name] = transformer;
	}
	findApplicable(v) {
		return find(this.transfomers, (transformer) => transformer.isApplicable(v));
	}
	findByName(name) {
		return this.transfomers[name];
	}
};
var enableLegacyPaths = (version) => version < 1;
function traverse(tree, walker, version, origin = []) {
	if (!tree) return;
	const legacyPaths = enableLegacyPaths(version);
	if (!isArray(tree)) {
		forEach(tree, (subtree, key) => traverse(subtree, walker, version, [...origin, ...parsePath(key, legacyPaths)]));
		return;
	}
	const [nodeValue, children] = tree;
	if (children) forEach(children, (child, key) => {
		traverse(child, walker, version, [...origin, ...parsePath(key, legacyPaths)]);
	});
	walker(nodeValue, origin);
}
function applyValueAnnotations(plain, annotations, version, superJson) {
	traverse(annotations, (type, path) => {
		plain = setDeep(plain, path, (v) => untransformValue(v, type, superJson));
	}, version);
	return plain;
}
function applyReferentialEqualityAnnotations(plain, annotations, version) {
	const legacyPaths = enableLegacyPaths(version);
	function apply(identicalPaths, path) {
		const object = getDeep(plain, parsePath(path, legacyPaths));
		identicalPaths.map((path) => parsePath(path, legacyPaths)).forEach((identicalObjectPath) => {
			plain = setDeep(plain, identicalObjectPath, () => object);
		});
	}
	if (isArray(annotations)) {
		const [root, other] = annotations;
		root.forEach((identicalPath) => {
			plain = setDeep(plain, parsePath(identicalPath, legacyPaths), () => plain);
		});
		if (other) forEach(other, apply);
	} else forEach(annotations, apply);
	return plain;
}
var isDeep = (object, superJson) => isPlainObject$1(object) || isArray(object) || isMap(object) || isSet(object) || isError(object) || isInstanceOfRegisteredClass(object, superJson);
function addIdentity(object, path, identities) {
	const existingSet = identities.get(object);
	if (existingSet) existingSet.push(path);
	else identities.set(object, [path]);
}
function generateReferentialEqualityAnnotations(identitites, dedupe) {
	const result = {};
	let rootEqualityPaths = void 0;
	identitites.forEach((paths) => {
		if (paths.length <= 1) return;
		if (!dedupe) paths = paths.map((path) => path.map(String)).sort((a, b) => a.length - b.length);
		const [representativePath, ...identicalPaths] = paths;
		if (representativePath.length === 0) rootEqualityPaths = identicalPaths.map(stringifyPath);
		else result[stringifyPath(representativePath)] = identicalPaths.map(stringifyPath);
	});
	if (rootEqualityPaths) {
		if (isEmptyObject(result)) return [rootEqualityPaths];
		else return [rootEqualityPaths, result];
	} else return isEmptyObject(result) ? void 0 : result;
}
var walker = (object, identities, superJson, dedupe, path = [], objectsInThisPath = [], seenObjects = /* @__PURE__ */ new Map()) => {
	const primitive = isPrimitive(object);
	if (!primitive) {
		addIdentity(object, path, identities);
		const seen = seenObjects.get(object);
		if (seen) return dedupe ? { transformedValue: null } : seen;
	}
	if (!isDeep(object, superJson)) {
		const transformed = transformValue(object, superJson);
		const result = transformed ? {
			transformedValue: transformed.value,
			annotations: [transformed.type]
		} : { transformedValue: object };
		if (!primitive) seenObjects.set(object, result);
		return result;
	}
	if (includes(objectsInThisPath, object)) return { transformedValue: null };
	const transformationResult = transformValue(object, superJson);
	const transformed = transformationResult?.value ?? object;
	const transformedValue = isArray(transformed) ? [] : {};
	const innerAnnotations = {};
	forEach(transformed, (value, index) => {
		if (index === "__proto__" || index === "constructor" || index === "prototype") throw new Error(`Detected property ${index}. This is a prototype pollution risk, please remove it from your object.`);
		const recursiveResult = walker(value, identities, superJson, dedupe, [...path, index], [...objectsInThisPath, object], seenObjects);
		transformedValue[index] = recursiveResult.transformedValue;
		if (isArray(recursiveResult.annotations)) innerAnnotations[escapeKey(index)] = recursiveResult.annotations;
		else if (isPlainObject$1(recursiveResult.annotations)) forEach(recursiveResult.annotations, (tree, key) => {
			innerAnnotations[escapeKey(index) + "." + key] = tree;
		});
	});
	const result = isEmptyObject(innerAnnotations) ? {
		transformedValue,
		annotations: !!transformationResult ? [transformationResult.type] : void 0
	} : {
		transformedValue,
		annotations: !!transformationResult ? [transformationResult.type, innerAnnotations] : innerAnnotations
	};
	if (!primitive) seenObjects.set(object, result);
	return result;
};
/**
* Assigns a prop the copy is keeping, preserving whether it was enumerable. Callers decide *whether*
* to keep a non-enumerable prop before getting here, so by this point the answer is always yes.
*/
function assignProp(carry, key, newVal, originalObject) {
	if (Object.prototype.propertyIsEnumerable.call(originalObject, key)) {
		carry[key] = newVal;
		return;
	}
	Object.defineProperty(carry, key, {
		value: newVal,
		enumerable: false,
		writable: true,
		configurable: true
	});
}
/**
* Whether `value` is an object literal, as opposed to a class instance, a built-in like `Date`, an
* `arguments` object, or an object with a null prototype.
*
* The prototype check comes first because it is cheap and rejects almost everything; the tag check
* is only reached by values that are about to be cloned anyway.
*/
function isPlainObject(value) {
	return Object.getPrototypeOf(value) === Object.prototype && Object.prototype.toString.call(value) === "[object Object]";
}
/**
* Returns the clone that `value` should be replaced with, and queues it to be filled in later.
* Anything that isn't an array or a plain object is returned untouched.
*
* Reusing the clone already registered in `clones` is what makes circular and shared references
* work: the placeholder is registered before its contents exist, so a reference back to an ancestor
* resolves to it rather than walking forever.
*/
function cloneRef(value, clones, sources, dests) {
	if (typeof value !== "object" || value === null) return value;
	const array = Array.isArray(value);
	if (!array && !isPlainObject(value)) return value;
	const existing = clones.get(value);
	if (existing !== void 0) return existing;
	const clone = array ? new Array(value.length) : {};
	clones.set(value, clone);
	sources.push(value);
	dests.push(clone);
	return clone;
}
/**
* Copy (clone) an object and all its props recursively to get rid of any prop referenced of the
* original object. Arrays and the objects inside them are cloned as well.
*
* Nesting depth is limited only by available memory, and circular references are reproduced in the
* copy rather than followed forever. Two props pointing at the same object still point at one
* shared copy afterwards.
*
* @param target Target can be anything
* @param [options={}] See type {@link Options} for more details.
*
*   - `{ props: ['key1'] }` will only copy the `key1` property. When using this you will need to cast
*       the return type manually (in order to keep the TS implementation in here simple I didn't
*       built a complex auto resolved type for those few cases people want to use this option)
*   - `{ nonenumerable: true }` will copy all non-enumerable properties. Default is `{}`
*
* @returns The target with replaced values
*/
function copy(target, options = {}) {
	if (typeof target !== "object" || target === null) return target;
	const clones = /* @__PURE__ */ new Map();
	const sources = [];
	const dests = [];
	const result = cloneRef(target, clones, sources, dests);
	const onlyProps = Array.isArray(options.props) ? options.props : void 0;
	const nonenumerable = options.nonenumerable === true;
	while (sources.length) {
		const source = sources.pop();
		const dest = dests.pop();
		if (Array.isArray(source)) {
			for (let i = 0; i < source.length; i++) if (i in source) dest[i] = cloneRef(source[i], clones, sources, dests);
			continue;
		}
		if (nonenumerable) for (const key of Object.getOwnPropertyNames(source)) {
			if (key === "__proto__") continue;
			if (onlyProps && !onlyProps.includes(key)) continue;
			assignProp(dest, key, cloneRef(source[key], clones, sources, dests), source);
		}
		else for (const key in source) {
			if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
			if (key === "__proto__") continue;
			if (onlyProps && !onlyProps.includes(key)) continue;
			dest[key] = cloneRef(source[key], clones, sources, dests);
		}
		for (const key of Object.getOwnPropertySymbols(source)) {
			if (onlyProps && !onlyProps.includes(key)) continue;
			if (!nonenumerable && !Object.prototype.propertyIsEnumerable.call(source, key)) continue;
			assignProp(dest, key, cloneRef(source[key], clones, sources, dests), source);
		}
	}
	return result;
}
var DoubleIndexedKV = class {
	constructor() {
		this.keyToValue = /* @__PURE__ */ new Map();
		this.valueToKey = /* @__PURE__ */ new Map();
	}
	set(key, value) {
		this.keyToValue.set(key, value);
		this.valueToKey.set(value, key);
	}
	getByKey(key) {
		return this.keyToValue.get(key);
	}
	getByValue(value) {
		return this.valueToKey.get(value);
	}
	clear() {
		this.keyToValue.clear();
		this.valueToKey.clear();
	}
};
var escapeKey = (key) => key.replace(/\\/g, "\\\\").replace(/\./g, "\\.");
var stringifyPath = (path) => path.map(String).map(escapeKey).join(".");
var parsePath = (string, legacyPaths) => {
	const result = [];
	let segment = "";
	for (let i = 0; i < string.length; i++) {
		let char = string.charAt(i);
		if (!legacyPaths && char === "\\") {
			const escaped = string.charAt(i + 1);
			if (escaped === "\\") {
				segment += "\\";
				i++;
				continue;
			} else if (escaped !== ".") throw Error("invalid path");
		}
		if (char === "\\" && string.charAt(i + 1) === ".") {
			segment += ".";
			i++;
			continue;
		}
		if (char === ".") {
			result.push(segment);
			segment = "";
			continue;
		}
		segment += char;
	}
	const lastSegment = segment;
	result.push(lastSegment);
	return result;
};
function simpleTransformation(isApplicable, annotation, transform, untransform) {
	return {
		isApplicable,
		annotation,
		transform,
		untransform
	};
}
var simpleRules = [
	simpleTransformation(isUndefined, "undefined", () => null, () => void 0),
	simpleTransformation(isBigint, "bigint", (v) => v.toString(), (v) => {
		if (typeof BigInt !== "undefined") return BigInt(v);
		console.error("Please add a BigInt polyfill.");
		return v;
	}),
	simpleTransformation(isDate, "Date", (v) => v.toISOString(), (v) => new Date(v)),
	simpleTransformation(isError, "Error", (v, superJson) => {
		const baseError = {
			name: v.name,
			message: v.message
		};
		if ("cause" in v) baseError.cause = v.cause;
		superJson.allowedErrorProps.forEach((prop) => {
			baseError[prop] = v[prop];
		});
		return baseError;
	}, (v, superJson) => {
		const e = new Error(v.message, { cause: v.cause });
		e.name = v.name;
		e.stack = v.stack;
		superJson.allowedErrorProps.forEach((prop) => {
			e[prop] = v[prop];
		});
		return e;
	}),
	simpleTransformation(isRegExp, "regexp", (v) => "" + v, (regex) => {
		const body = regex.slice(1, regex.lastIndexOf("/"));
		const flags = regex.slice(regex.lastIndexOf("/") + 1);
		return new RegExp(body, flags);
	}),
	simpleTransformation(isSet, "set", (v) => [...v.values()], (v) => new Set(v)),
	simpleTransformation(isMap, "map", (v) => [...v.entries()], (v) => new Map(v)),
	simpleTransformation((v) => isNaNValue(v) || isInfinite(v), "number", (v) => {
		if (isNaNValue(v)) return "NaN";
		if (v > 0) return "Infinity";
		else return "-Infinity";
	}, Number),
	simpleTransformation((v) => v === 0 && 1 / v === -Infinity, "number", () => {
		return "-0";
	}, Number),
	simpleTransformation(isURL, "URL", (v) => v.toString(), (v) => new URL(v))
];
function compositeTransformation(isApplicable, annotation, transform, untransform) {
	return {
		isApplicable,
		annotation,
		transform,
		untransform
	};
}
var symbolRule = compositeTransformation((s, superJson) => {
	if (isSymbol(s)) return !!superJson.symbolRegistry.getIdentifier(s);
	return false;
}, (s, superJson) => {
	return ["symbol", superJson.symbolRegistry.getIdentifier(s)];
}, (v) => v.description, (_, a, superJson) => {
	const value = superJson.symbolRegistry.getValue(a[1]);
	if (!value) throw new Error("Trying to deserialize unknown symbol");
	return value;
});
var constructorToName = [
	Int8Array,
	Uint8Array,
	Int16Array,
	Uint16Array,
	Int32Array,
	Uint32Array,
	Float32Array,
	Float64Array,
	Uint8ClampedArray
].reduce((obj, ctor) => {
	obj[ctor.name] = ctor;
	return obj;
}, {});
var typedArrayRule = compositeTransformation(isTypedArray, (v) => ["typed-array", v.constructor.name], (v) => [...v], (v, a) => {
	const ctor = constructorToName[a[1]];
	if (!ctor) throw new Error("Trying to deserialize unknown typed array");
	return new ctor(v);
});
function isInstanceOfRegisteredClass(potentialClass, superJson) {
	if (potentialClass?.constructor) return !!superJson.classRegistry.getIdentifier(potentialClass.constructor);
	return false;
}
var classRule = compositeTransformation(isInstanceOfRegisteredClass, (clazz, superJson) => {
	return ["class", superJson.classRegistry.getIdentifier(clazz.constructor)];
}, (clazz, superJson) => {
	const allowedProps = superJson.classRegistry.getAllowedProps(clazz.constructor);
	if (!allowedProps) return { ...clazz };
	const result = {};
	allowedProps.forEach((prop) => {
		result[prop] = clazz[prop];
	});
	return result;
}, (v, a, superJson) => {
	const clazz = superJson.classRegistry.getValue(a[1]);
	if (!clazz) throw new Error(`Trying to deserialize unknown class '${a[1]}' - check https://github.com/blitz-js/superjson/issues/116#issuecomment-773996564`);
	return Object.assign(Object.create(clazz.prototype), v);
});
var customRule = compositeTransformation((value, superJson) => {
	return !!superJson.customTransformerRegistry.findApplicable(value);
}, (value, superJson) => {
	return ["custom", superJson.customTransformerRegistry.findApplicable(value).name];
}, (value, superJson) => {
	return superJson.customTransformerRegistry.findApplicable(value).serialize(value);
}, (v, a, superJson) => {
	const transformer = superJson.customTransformerRegistry.findByName(a[1]);
	if (!transformer) throw new Error("Trying to deserialize unknown custom value");
	return transformer.deserialize(v);
});
var compositeRules = [
	classRule,
	symbolRule,
	customRule,
	typedArrayRule
];
var transformValue = (value, superJson) => {
	const applicableCompositeRule = findArr(compositeRules, (rule) => rule.isApplicable(value, superJson));
	if (applicableCompositeRule) return {
		value: applicableCompositeRule.transform(value, superJson),
		type: applicableCompositeRule.annotation(value, superJson)
	};
	const applicableSimpleRule = findArr(simpleRules, (rule) => rule.isApplicable(value, superJson));
	if (applicableSimpleRule) return {
		value: applicableSimpleRule.transform(value, superJson),
		type: applicableSimpleRule.annotation
	};
};
var simpleRulesByAnnotation = {};
simpleRules.forEach((rule) => {
	simpleRulesByAnnotation[rule.annotation] = rule;
});
var untransformValue = (json, type, superJson) => {
	if (isArray(type)) switch (type[0]) {
		case "symbol": return symbolRule.untransform(json, type, superJson);
		case "class": return classRule.untransform(json, type, superJson);
		case "custom": return customRule.untransform(json, type, superJson);
		case "typed-array": return typedArrayRule.untransform(json, type, superJson);
		default: throw new Error("Unknown transformation: " + type);
	}
	else {
		const transformation = simpleRulesByAnnotation[type];
		if (!transformation) throw new Error("Unknown transformation: " + type);
		return transformation.untransform(json, superJson);
	}
};
var getNthKey = (value, n) => {
	if (n > value.size) throw new Error("index out of bounds");
	const keys = value.keys();
	while (n > 0) {
		keys.next();
		n--;
	}
	return keys.next().value;
};
function validatePath(path) {
	if (includes(path, "__proto__")) throw new Error("__proto__ is not allowed as a property");
	if (includes(path, "prototype")) throw new Error("prototype is not allowed as a property");
	if (includes(path, "constructor")) throw new Error("constructor is not allowed as a property");
}
var getDeep = (object, path) => {
	validatePath(path);
	for (let i = 0; i < path.length; i++) {
		const key = path[i];
		if (isSet(object)) object = getNthKey(object, +key);
		else if (isMap(object)) {
			const row = +key;
			const type = +path[++i] === 0 ? "key" : "value";
			const keyOfRow = getNthKey(object, row);
			switch (type) {
				case "key":
					object = keyOfRow;
					break;
				case "value": object = object.get(keyOfRow);
			}
		} else object = object[key];
	}
	return object;
};
var setDeep = (object, path, mapper) => {
	validatePath(path);
	if (path.length === 0) return mapper(object);
	let parent = object;
	for (let i = 0; i < path.length - 1; i++) {
		const key = path[i];
		if (isArray(parent)) {
			const index = +key;
			parent = parent[index];
		} else if (isPlainObject$1(parent)) parent = parent[key];
		else if (isSet(parent)) {
			const row = +key;
			parent = getNthKey(parent, row);
		} else if (isMap(parent)) {
			if (i === path.length - 2) break;
			const row = +key;
			const type = +path[++i] === 0 ? "key" : "value";
			const keyOfRow = getNthKey(parent, row);
			switch (type) {
				case "key":
					parent = keyOfRow;
					break;
				case "value": parent = parent.get(keyOfRow);
			}
		}
	}
	const lastKey = path[path.length - 1];
	if (isArray(parent)) parent[+lastKey] = mapper(parent[+lastKey]);
	else if (isPlainObject$1(parent)) parent[lastKey] = mapper(parent[lastKey]);
	if (isSet(parent)) {
		const oldValue = getNthKey(parent, +lastKey);
		const newValue = mapper(oldValue);
		if (oldValue !== newValue) {
			parent.delete(oldValue);
			parent.add(newValue);
		}
	}
	if (isMap(parent)) {
		const row = +path[path.length - 2];
		const keyToRow = getNthKey(parent, row);
		switch (+lastKey === 0 ? "key" : "value") {
			case "key": {
				const newKey = mapper(keyToRow);
				parent.set(newKey, parent.get(keyToRow));
				if (newKey !== keyToRow) parent.delete(keyToRow);
				break;
			}
			case "value": parent.set(keyToRow, mapper(parent.get(keyToRow)));
		}
	}
	return object;
};
function toSignedPercent(value) {
	if (value > 0) return `+${value}%`;
	if (value < 0) return `-${Math.abs(value)}%`;
	return "0%";
}
/**
* Resolves the model and the voice that a speech selection speaks with.
* The provider config can supply them, for example for an OpenAI-compatible provider.
* A streaming provider needs a model with a resource path. Without one, it uses `defaultModel`, the default model of the provider.
*/
function resolveSpeechSelection(selection, config, defaultModel) {
	const model = selection.model || (typeof config.model === "string" ? config.model : "");
	const voiceId = selection.voice_id || (typeof config.voice === "string" ? config.voice : "");
	const streaming = getDefinedProvider(selection.provider)?.capabilities?.speech?.transport === "bidirectional-ws";
	return {
		model,
		voiceId,
		streaming,
		streamingModel: streaming ? model.includes("/") ? model : defaultModel() : void 0
	};
}
/**
* Tells which fields a speech selection lacks before it can speak. Both lists are empty when speech is off, or when it can speak.
* The store picks a voice for an official provider from its voice catalog, and a streaming provider uses the default model of
* its model catalog. While these catalogs load, their empty fields are pending, not missing.
* A catalog that failed, that came back empty, or that nobody requested fills nothing, so its empty fields are missing.
*
* @param config The config of the selected provider.
* @param defaultModel Gives the default model of the selected provider. It gives `null` when there is none, and `undefined` while the model catalog loads.
* @param voiceCatalogLoading Whether the voice catalog of the selected provider is loading now.
*/
function speechFieldStatus(selection, config, defaultModel, voiceCatalogLoading) {
	const status = {
		missing: [],
		pending: []
	};
	if (!selection.provider || selection.provider === "speech-noop") return status;
	const { model, voiceId, streaming, streamingModel } = resolveSpeechSelection(selection, config, defaultModel);
	if (streaming ? !streamingModel?.includes("/") : !model) status[streaming && streamingModel === void 0 ? "pending" : "missing"].push("model");
	if (!voiceId) status[picksSpeechVoiceAutomatically(selection.provider) && voiceCatalogLoading ? "pending" : "missing"].push("voice");
	return status;
}
/** One key for a set of speech fields, for the strings that name them. It is `undefined` for no fields. */
function speechFieldsKeyOf(fields) {
	const model = fields.includes("model");
	const voice = fields.includes("voice");
	if (model && voice) return "model-voice";
	if (model) return "model";
	if (voice) return "voice";
}
var useSpeechCatalogRequests = defineStore("speech-catalog-requests", () => {
	return { status: refManualReset(() => ({})) };
});
var useSpeechCatalog = defineStore("speech-catalog", () => {
	return {
		availableVoices: refManualReset(() => ({})),
		voiceCatalogIdentities: refManualReset(() => ({})),
		resetGeneration: refManualReset(0)
	};
}, { synced: { state: true } });
var useSpeechStore = defineStore("speech", () => {
	const pinia = getActivePinia();
	const runtime = hasInjectionContext() ? inject(injectKeyPiniaSynced, void 0) : void 0;
	const catalog = useSpeechCatalog();
	const { availableVoices, voiceCatalogIdentities, resetGeneration } = storeToRefs(catalog);
	const catalogRequests = useSpeechCatalogRequests();
	const { status: voiceCatalogStatus } = storeToRefs(catalogRequests);
	const providersStore = useProviderStore();
	const providerStore = useProviderConfigStore();
	const { allAudioSpeechProvidersMetadata } = storeToRefs(providersStore);
	const { locale } = useStoreI18n();
	const persistenceOptions = { listenToStorageChanges: false };
	const activeSpeechProvider = useLocalStorageManualReset("settings/speech/active-provider", "speech-noop", persistenceOptions);
	const enabled = useLocalStorageManualReset("settings/speech/enabled", true, persistenceOptions);
	let synthesis = new AbortController();
	watch(enabled, (value) => {
		if (value) synthesis = new AbortController();
		else synthesis.abort(new DOMException("Speech is disabled", "AbortError"));
	}, {
		immediate: true,
		flush: "sync"
	});
	onScopeDispose(() => synthesis.abort());
	const activeSpeechModel = useLocalStorageManualReset("settings/speech/active-model", "", persistenceOptions);
	const activeSpeechVoiceId = useLocalStorageManualReset("settings/speech/voice", "", persistenceOptions);
	const activeSpeechVoice = refManualReset(void 0);
	const pitch = useLocalStorageManualReset("settings/speech/pitch", 0, persistenceOptions);
	const rate = useLocalStorageManualReset("settings/speech/rate", 1, persistenceOptions);
	const ssmlEnabled = useLocalStorageManualReset("settings/speech/ssml-enabled", false, persistenceOptions);
	const isLoadingSpeechProviderVoices = computed(() => voiceCatalogStatus.value[activeSpeechProvider.value]?.loading ?? false);
	const speechProviderError = computed(() => voiceCatalogStatus.value[activeSpeechProvider.value]?.error ?? null);
	const modelSearchQuery = refManualReset("");
	const availableSpeechProvidersMetadata = computed(() => allAudioSpeechProvidersMetadata.value);
	const supportsModelListing = computed(() => {
		return providersStore.supportsModelListing(activeSpeechProvider.value);
	});
	const providerModels = computed(() => {
		return providersStore.getModelsForProvider(activeSpeechProvider.value);
	});
	const isLoadingActiveProviderModels = computed(() => {
		return providersStore.isLoadingModels[activeSpeechProvider.value] || false;
	});
	const activeProviderModelError = computed(() => {
		return providersStore.modelLoadError[activeSpeechProvider.value] || null;
	});
	const filteredModels = computed(() => {
		if (!modelSearchQuery.value.trim()) return providerModels.value;
		const query = modelSearchQuery.value.toLowerCase().trim();
		return providerModels.value.filter((model) => model.name.toLowerCase().includes(query) || model.id.toLowerCase().includes(query) || model.description && model.description.toLowerCase().includes(query));
	});
	const supportsSSML = computed(() => {
		if (activeSpeechProvider.value === "alibaba-cloud-model-studio" && activeSpeechModel.value === "cosyvoice-v2") return true;
		return [
			"elevenlabs",
			"microsoft-speech",
			"azure-speech"
		].includes(activeSpeechProvider.value);
	});
	let voiceLoadSequence = 0;
	const latestVoiceLoads = /* @__PURE__ */ new Map();
	let localRequestSequence = 0;
	let disposed = false;
	const localRequests = /* @__PURE__ */ new Map();
	const cancelPending = /* @__PURE__ */ new Set();
	/** Captures configuration and tracks this renderer's cancelable RPC wait. */
	async function loadVoicesForProvider(provider, model) {
		if (!provider || disposed) return [];
		const sequence = ++localRequestSequence;
		localRequests.set(provider, {
			sequence,
			model
		});
		voiceCatalogStatus.value = {
			...voiceCatalogStatus.value,
			[provider]: {
				loading: true,
				error: null
			}
		};
		let cancel;
		const interrupted = new Promise((resolve) => {
			cancel = () => resolve([]);
		});
		cancelPending.add(cancel);
		let errorMessage = null;
		try {
			const configuration = providersStore.getVoiceCatalogConfiguration(provider);
			return await Promise.race([useSpeechStore(pinia).loadVoiceCatalog(provider, model, configuration, resetGeneration.value), interrupted]);
		} catch (error) {
			if (localRequests.get(provider)?.sequence === sequence) {
				errorMessage = errorMessageFrom(error) ?? "Unknown error";
				console.error("Failed to load speech voice catalog:", errorMessage);
			}
			return [];
		} finally {
			cancelPending.delete(cancel);
			if (localRequests.get(provider)?.sequence === sequence) {
				localRequests.delete(provider);
				voiceCatalogStatus.value = {
					...voiceCatalogStatus.value,
					[provider]: {
						loading: false,
						error: errorMessage
					}
				};
			}
		}
	}
	/** Releases local waiters and invalidates results owned by the outgoing leader. */
	function cancelCatalogRequests() {
		localRequests.clear();
		latestVoiceLoads.clear();
		for (const cancel of cancelPending) cancel();
		cancelPending.clear();
		voiceCatalogStatus.value = {};
	}
	watch(resetGeneration, cancelCatalogRequests, { flush: "sync" });
	let observedLeader = runtime?.getLeaderId();
	const stopCoordination = runtime?.onCoordinationChange(({ leaderId }) => {
		if (!leaderId || leaderId === observedLeader) return;
		if (!observedLeader) {
			observedLeader = leaderId;
			return;
		}
		observedLeader = leaderId;
		const reloads = new Map(Array.from(localRequests, ([provider, request]) => [provider, request.model]));
		if (activeSpeechProvider.value) reloads.set(activeSpeechProvider.value, activeSpeechModel.value || void 0);
		cancelCatalogRequests();
		Promise.resolve().then(() => {
			if (disposed || observedLeader !== leaderId) return;
			for (const [provider, model] of reloads) loadVoicesForProvider(provider, model);
		});
	});
	onScopeDispose(() => {
		disposed = true;
		stopCoordination?.();
		cancelCatalogRequests();
	});
	/** Executes a caller's immutable catalog request in the synchronization leader. */
	async function loadVoiceCatalog(provider, model, configuration, generation = resetGeneration.value) {
		if (!provider || disposed || generation !== resetGeneration.value) return [];
		if (provider === "official-provider-speech-streaming" && !providerStore.configuredProviders[provider]) return [];
		if (provider === activeSpeechProvider.value) {
			ensureActiveSpeechModel();
			model ??= activeSpeechModel.value || void 0;
		}
		const loadSequence = ++voiceLoadSequence;
		latestVoiceLoads.set(provider, loadSequence);
		if (voiceCatalogIdentities.value[provider]?.model !== model) discardVoiceCatalog(provider);
		const identity = await providersStore.getVoiceCatalogIdentity(model, configuration);
		if (latestVoiceLoads.get(provider) !== loadSequence || identity.owner !== providersStore.voiceCatalogOwners[identity.definitionId]) return [];
		if (!isEqual(voiceCatalogIdentities.value[provider], identity)) discardVoiceCatalog(provider);
		const voices = await providersStore.listProviderVoices(provider, model, configuration);
		if (latestVoiceLoads.get(provider) !== loadSequence || identity.owner !== providersStore.voiceCatalogOwners[identity.definitionId]) return [];
		if (voices === void 0) {
			if (!voiceCatalogIdentities.value[provider] && activeSpeechProvider.value === provider) clearVoiceSelection();
			discardVoiceCatalog(provider);
			return [];
		}
		voiceCatalogIdentities.value = {
			...voiceCatalogIdentities.value,
			[provider]: identity
		};
		availableVoices.value = {
			...availableVoices.value,
			[provider]: voices
		};
		return voices;
	}
	function getVoicesForProvider(provider) {
		return availableVoices.value[provider] || [];
	}
	function clearVoiceSelection() {
		activeSpeechVoiceId.value = "";
		activeSpeechVoice.value = void 0;
	}
	/** Drops catalog metadata and its selected voice together; initial discovery preserves unverified persisted choices. */
	function discardVoiceCatalog(provider) {
		if (voiceCatalogIdentities.value[provider] && activeSpeechProvider.value === provider) clearVoiceSelection();
		delete voiceCatalogIdentities.value[provider];
		availableVoices.value = {
			...availableVoices.value,
			[provider]: []
		};
	}
	/** Rejects expired recommendations synchronously before any leader consumer can select them. */
	function discardExpiredVoiceCatalogs() {
		if (disposed) return;
		for (const [provider, identity] of Object.entries(voiceCatalogIdentities.value)) {
			if (identity.owner === providersStore.voiceCatalogOwners[identity.definitionId]) continue;
			latestVoiceLoads.delete(provider);
			discardVoiceCatalog(provider);
		}
	}
	/** Routes provider ownership notifications to the leader's synchronous invalidation. */
	async function invalidateVoiceCatalogs() {
		discardExpiredVoiceCatalogs();
	}
	watch(() => providersStore.voiceCatalogOwners, async () => {
		await Promise.resolve();
		if (disposed) return;
		try {
			await useSpeechStore(pinia).invalidateVoiceCatalogs();
		} catch (error) {
			console.error("Failed to invalidate speech catalogs:", errorMessageFrom(error));
		}
	}, { immediate: true });
	function ensureStreamingDefaultModel() {
		if (activeSpeechProvider.value !== "official-provider-speech-streaming") return;
		const streamingModels = providersStore.getModelsForProvider(OFFICIAL_SPEECH_STREAMING_PROVIDER_ID);
		if (!!activeSpeechModel.value && streamingModels.some((m) => m.id === activeSpeechModel.value)) return;
		const nextModel = providersStore.getDefaultModelForProvider("official-provider-speech-streaming") ?? streamingModels[0]?.id ?? "";
		if (activeSpeechModel.value === nextModel) return;
		activeSpeechModel.value = nextModel;
		clearVoiceSelection();
	}
	function ensureSingleOptionSpeechModel() {
		if (activeSpeechModel.value) return;
		const models = providersStore.getModelsForProvider(activeSpeechProvider.value);
		if (models.length !== 1) return;
		const onlyModelId = models[0]?.id ?? "";
		if (!onlyModelId || activeSpeechModel.value === onlyModelId) return;
		activeSpeechModel.value = onlyModelId;
	}
	function ensureActiveSpeechModel() {
		ensureStreamingDefaultModel();
		if (activeSpeechProvider.value !== "official-provider-speech") {
			ensureSingleOptionSpeechModel();
			return;
		}
		const models = providersStore.getModelsForProvider(OFFICIAL_SPEECH_PROVIDER_ID);
		if (!models.length) return;
		if (!!activeSpeechModel.value && models.some((m) => m.id === activeSpeechModel.value)) return;
		const defaultModel = providersStore.getDefaultModelForProvider(OFFICIAL_SPEECH_PROVIDER_ID);
		activeSpeechModel.value = defaultModel && models.some((m) => m.id === defaultModel) ? defaultModel : models[0]?.id ?? "";
		clearVoiceSelection();
	}
	/** Selects a source in the leader. None disables speech, and selecting the saved source restores its model and voice. */
	async function selectSource(provider) {
		enabled.value = provider !== "speech-noop";
		if (!enabled.value) return;
		const restoresStreamingSource = provider === "official-provider-speech" && activeSpeechProvider.value === "official-provider-speech-streaming";
		if (activeSpeechProvider.value !== provider && !restoresStreamingSource) await selectProviderModel(provider, "");
		return {
			provider: activeSpeechProvider.value,
			model: activeSpeechModel.value,
			voice_id: activeSpeechVoiceId.value
		};
	}
	/** Commits an explicit selection in the leader before watchers request its catalog. An omitted voice preserves an unchanged selection. */
	async function selectProviderModel(provider, model, voiceId) {
		if (disposed) return;
		const changed = activeSpeechProvider.value !== provider || activeSpeechModel.value !== model;
		activeSpeechProvider.value = provider;
		activeSpeechModel.value = model;
		if (changed) clearVoiceSelection();
		ensureActiveSpeechModel();
		if (voiceCatalogIdentities.value[provider]?.model !== (activeSpeechModel.value || void 0)) discardVoiceCatalog(provider);
		if (voiceId !== void 0) activeSpeechVoiceId.value = voiceId;
		return {
			provider: activeSpeechProvider.value,
			model: activeSpeechModel.value
		};
	}
	watch([activeSpeechProvider, activeSpeechModel], async ([newProvider, newModel], _, onCleanup) => {
		if (!newProvider) return;
		let stale = false;
		onCleanup(() => {
			stale = true;
		});
		await Promise.resolve();
		if (stale) return;
		await useSpeechStore(pinia).loadVoicesForProvider(newProvider, newModel || void 0);
	}, { immediate: true });
	if (!activeSpeechProvider.value) activeSpeechProvider.value = "speech-noop";
	watch([
		activeSpeechProvider,
		activeSpeechVoiceId,
		availableVoices
	], async () => {
		await Promise.resolve();
		try {
			await useSpeechStore(pinia).ensureActiveSpeechVoice();
		} catch (error) {
			console.error("Failed to route speech voice selection:", errorMessageFrom(error));
		}
	}, {
		immediate: true,
		deep: true
	});
	/** Applies official recommendations and the matching voice object in the leader. */
	async function ensureActiveSpeechVoice() {
		if (disposed) return;
		discardExpiredVoiceCatalogs();
		const selected = pickOfficialSpeechVoice({
			activeSpeechProvider: activeSpeechProvider.value,
			activeSpeechVoiceId: activeSpeechVoiceId.value,
			availableVoices: availableVoices.value,
			uiLocale: locale.value
		});
		if (selected) activeSpeechVoiceId.value = selected;
		const voiceId = activeSpeechVoiceId.value;
		const voices = availableVoices.value;
		if (!voiceId) return;
		let nextVoice;
		if (activeSpeechProvider.value === "openai-compatible-audio-speech") nextVoice = {
			id: voiceId,
			name: voiceId,
			description: voiceId,
			previewURL: "",
			languages: [{
				code: "en",
				title: "English"
			}],
			provider: activeSpeechProvider.value,
			gender: "neutral"
		};
		else nextVoice = voices[activeSpeechProvider.value]?.find((voice) => voice.id === voiceId);
		if (!nextVoice || isEqual(activeSpeechVoice.value, nextVoice)) return;
		activeSpeechVoice.value = nextVoice;
	}
	/**
	* Generate speech using the specified provider and settings
	*
	* @param provider The speech provider instance
	* @param model The model to use
	* @param input The text input to convert to speech
	* @param voice The voice ID to use
	* @param providerConfig Additional provider configuration
	* @returns ArrayBuffer containing the audio data
	*/
	async function speech(provider, model, input, voice, providerConfig = {}, analytics = {
		trigger: "manual",
		source: "manual_preview",
		voice_type: resolveVoiceType(voice)
	}) {
		const signal = synthesis.signal;
		signal.throwIfAborted();
		const requestProviderConfig = activeSpeechProvider.value === "official-provider-speech" || activeSpeechProvider.value === "official-provider-speech-streaming" ? withAiriTtsAnalytics(providerConfig, analytics) : providerConfig;
		const response = await generateSpeech({
			...provider.speech(model, requestProviderConfig),
			input,
			voice,
			abortSignal: signal
		});
		signal.throwIfAborted();
		return response;
	}
	/**
	* When the first sentence of the current reply was handed to the provider. The gap between this and the
	* first playback is the number people actually feel, so both ends log against it.
	*/
	let firstRequestAt = 0;
	/** Captures one response's provider, voice, model, and settings before any asynchronous work. */
	function createOutput(turn, selection, output, audioContext) {
		const latencyWatch = globalThis.__airiLatency;
		if (output.onPlaybackStart) {
			const inner = output.onPlaybackStart;
			output = {
				...output,
				onPlaybackStart: (clip) => {
					if (firstRequestAt) console.info(`[speak] first audio after ${Math.round(performance.now() - firstRequestAt)} ms`);
					firstRequestAt = 0;
					inner(clip);
				}
			};
		}
		if (latencyWatch && output.onPlaybackStart) {
			const inner = output.onPlaybackStart;
			output = {
				...output,
				onPlaybackStart: (clip) => {
					if (!latencyWatch.playbackAt) latencyWatch.playbackAt = performance.now();
					inner(clip);
				}
			};
		}
		if (!enabled.value) return {
			...output,
			synthesize: async () => null
		};
		const synthesisSignal = synthesis.signal;
		const providerId = selection.provider;
		const config = structuredClone(toRaw(providerStore.getProviderConfig(providerId) ?? {}));
		const selectedVoice = availableVoices.value[providerId]?.find((voice) => voice.id === selection.voice_id);
		const voice = selectedVoice ? structuredClone(toRaw(selectedVoice)) : void 0;
		const { model, voiceId, streaming, streamingModel } = resolveSpeechSelection(selection, config, () => providersStore.getDefaultModelForProvider(providerId));
		const useSSML = ssmlEnabled.value;
		const canUseSSML = [
			"elevenlabs",
			"microsoft-speech",
			"azure-speech"
		].includes(providerId) || providerId === "alibaba-cloud-model-studio" && model === "cosyvoice-v2";
		const pitchValue = pitch.value;
		const language = voice?.languages[0]?.code;
		const voiceType = providerId === "official-provider-speech" || providerId === "official-provider-speech-streaming" ? "official_selected" : "custom_configured";
		if (!providerId || providerId === "speech-noop") return {
			...output,
			synthesize: async () => null
		};
		if (streaming) {
			if (!streamingModel?.includes("/") || !voiceId) throw new Error("Streaming speech requires a model and voice");
			const resource = streamingModel.split("/", 2)[1];
			return {
				...output,
				language,
				stream: async (text, signal) => streamSpeech({
					audioContext,
					model: streamingModel,
					voice: voiceId,
					turnId: turn.turnId,
					ttsVoiceType: voiceType,
					bufferEntireSession: resource.startsWith("seed-tts-2.0") || resource.startsWith("seed-icl-2.0"),
					extraBody: {
						api_resource_id: resource,
						audio: {
							sample_rate: 24e3,
							bit_rate: 64e3
						}
					}
				}, text, AbortSignal.any([signal, synthesisSignal]))
			};
		}
		if (!model || !voiceId) throw new Error("Speech requires a model and voice");
		const provider = providersStore.getProviderInstance(providerId);
		return {
			...output,
			language,
			synthesize: async (request, signal) => {
				const watch = globalThis.__airiLatency;
				if (watch && !watch.speechReqAt) watch.speechReqAt = performance.now();
				signal = AbortSignal.any([signal, synthesisSignal]);
				signal.throwIfAborted();
				const client = await provider;
				signal.throwIfAborted();
				const input = voice && useSSML && canUseSSML ? generateSSML(request.text, voice, {
					...config,
					pitch: pitchValue
				}) : request.text;
				const settings = providerId === "official-provider-speech" ? {
					...config,
					extraBody: {
						...config.extraBody,
						airi_analytics: {
							trigger: "auto",
							source: "chat_auto_tts",
							voice_type: voiceType,
							turn_id: turn.turnId
						}
					}
				} : config;
				if (!firstRequestAt) firstRequestAt = performance.now();
				const askedAt = performance.now();
				const audio = await generateSpeech({
					...client.speech(model, settings),
					input,
					voice: voiceId,
					abortSignal: signal
				});
				console.info(`[speak] tts chars=${request.text.length} ms=${Math.round(performance.now() - askedAt)} turn=${String(turn.turnId ?? "-")}`);
				signal.throwIfAborted();
				if (watch && !watch.speechReadyAt) watch.speechReadyAt = performance.now();
				return new Blob([audio]);
			}
		};
	}
	/**
	* Speaks one line that belongs to no turn.
	*
	* `createOutput` binds its synthesiser to a turn and to the active synthesis signal, so it dies when
	* the reply is interrupted — and an opener is spoken exactly while the reply is still being written.
	* This is the same provider, model and voice resolution without the turn bookkeeping, with the
	* caller's own signal. It returns `null` when nothing here can speak (speech off, a noop provider, a
	* streaming-only provider, or a selection without a model or voice); callers report that as silence
	* rather than as an error.
	*/
	async function synthesizeLine(text, signal) {
		if (!enabled.value) return null;
		const providerId = activeSpeechProvider.value;
		if (!providerId || providerId === "speech-noop") return null;
		const config = structuredClone(toRaw(providerStore.getProviderConfig(providerId) ?? {}));
		const { model, voiceId, streaming } = resolveSpeechSelection({
			provider: providerId,
			model: activeSpeechModel.value,
			voice_id: activeSpeechVoiceId.value
		}, config, () => providersStore.getDefaultModelForProvider(providerId));
		if (streaming || !model || !voiceId) return null;
		signal.throwIfAborted();
		const client = await providersStore.getProviderInstance(providerId);
		signal.throwIfAborted();
		const audio = await generateSpeech({
			...client.speech(model, config),
			input: text,
			voice: voiceId,
			abortSignal: signal
		});
		signal.throwIfAborted();
		return new Blob([audio]);
	}
	function withAiriTtsAnalytics(providerConfig, analytics) {
		return {
			...providerConfig,
			extraBody: {
				...providerConfig.extraBody,
				airi_analytics: analytics
			}
		};
	}
	/**
	* Classifies the active speech voice before forwarding analytics to the server.
	*/
	function resolveVoiceType(voiceId) {
		const catalogVoice = availableVoices.value[activeSpeechProvider.value]?.some((voice) => voice.id === voiceId);
		return activeSpeechProvider.value === "official-provider-speech" && catalogVoice ? "official_selected" : "custom_configured";
	}
	function generateSSML(text, voice, providerConfig) {
		const pitch = providerConfig?.pitch;
		const speed = providerConfig?.speed;
		const volume = providerConfig?.volume;
		const prosody = {
			pitch: typeof pitch === "number" ? toSignedPercent(pitch) : void 0,
			rate: typeof speed === "number" ? speed !== 1 ? `${speed}` : "1" : void 0,
			volume: typeof volume === "number" ? toSignedPercent(volume) : void 0
		};
		const hasProsody = Object.values(prosody).some((value) => value != null);
		return toXml(x("speak", {
			"version": "1.0",
			"xmlns": "http://www.w3.org/2001/10/synthesis",
			"xml:lang": voice.languages[0]?.code || "en-US"
		}, [x("voice", {
			name: voice.id,
			gender: voice.gender || "neutral"
		}, [hasProsody ? x("prosody", {
			pitch: prosody.pitch,
			rate: prosody.rate,
			volume: prosody.volume
		}, [text]) : text])]));
	}
	function resolveSpeechInput(options) {
		const providerConfig = { ...options.providerConfig };
		const canUseSSML = options.supportsSSML === true;
		return {
			input: options.forceSSML === true && canUseSSML ? generateSSML(options.text, options.voice, providerConfig) : options.text,
			providerConfig
		};
	}
	const configured = computed(() => {
		if (!enabled.value) return false;
		if (activeSpeechProvider.value === "speech-noop") return false;
		if (!activeSpeechProvider.value) return false;
		let hasModel = !!activeSpeechModel.value;
		let hasVoice = !!activeSpeechVoiceId.value;
		if (activeSpeechProvider.value === "openai-compatible-audio-speech") {
			const providerConfig = providerStore.getProviderConfig(activeSpeechProvider.value);
			hasModel ||= !!providerConfig?.model;
			hasVoice ||= !!providerConfig?.voice;
		}
		return hasModel && hasVoice;
	});
	/** Releases this caller's waits, then awaits the leader's shared reset. Transport failures propagate to the caller. */
	async function resetState() {
		cancelCatalogRequests();
		await useSpeechStore(pinia).resetSettings();
	}
	/** Resets shared settings in the leader and rejects catalog results started before this reset. */
	async function resetSettings() {
		enabled.reset();
		cancelCatalogRequests();
		activeSpeechProvider.reset();
		activeSpeechModel.reset();
		activeSpeechVoiceId.reset();
		activeSpeechVoice.reset();
		pitch.reset();
		rate.reset();
		ssmlEnabled.reset();
		modelSearchQuery.reset();
		catalog.$patch((state) => {
			state.availableVoices = {};
			state.voiceCatalogIdentities = {};
			state.resetGeneration++;
		});
	}
	return {
		configured,
		enabled,
		activeSpeechProvider,
		activeSpeechModel,
		activeSpeechVoice,
		activeSpeechVoiceId,
		pitch,
		rate,
		ssmlEnabled,
		voiceCatalogStatus: computed(() => voiceCatalogStatus.value),
		isLoadingSpeechProviderVoices,
		speechProviderError,
		availableVoices: computed(() => availableVoices.value),
		voiceCatalogIdentities: computed(() => voiceCatalogIdentities.value),
		modelSearchQuery,
		availableSpeechProvidersMetadata,
		supportsSSML,
		supportsModelListing,
		providerModels,
		isLoadingActiveProviderModels,
		activeProviderModelError,
		filteredModels,
		speech,
		loadVoicesForProvider,
		loadVoiceCatalog,
		invalidateVoiceCatalogs,
		selectProviderModel,
		selectSource,
		ensureActiveSpeechVoice,
		getVoicesForProvider,
		ensureStreamingDefaultModel,
		ensureActiveSpeechModel,
		generateSSML,
		resolveSpeechInput,
		createOutput,
		synthesizeLine,
		resetState,
		resetSettings
	};
}, { synced: {
	actions: [
		"loadVoiceCatalog",
		"invalidateVoiceCatalogs",
		"selectProviderModel",
		"selectSource",
		"ensureActiveSpeechVoice",
		"resetSettings"
	],
	state: true
} });

export { toSignedPercent, resolveSpeechSelection, speechFieldStatus, speechFieldsKeyOf, useSpeechCatalogRequests, useSpeechCatalog, useSpeechStore };

// moved to the end so all inlined helper classes (Registry/ClassRegistry/DoubleIndexedKV) are assigned first

// moved to the end so all inlined helper classes (Registry/ClassRegistry/DoubleIndexedKV) are assigned first
SuperJSON.defaultInstance = new SuperJSON();
SuperJSON.serialize = SuperJSON.defaultInstance.serialize.bind(SuperJSON.defaultInstance);
SuperJSON.deserialize = SuperJSON.defaultInstance.deserialize.bind(SuperJSON.defaultInstance);
SuperJSON.stringify = SuperJSON.defaultInstance.stringify.bind(SuperJSON.defaultInstance);
SuperJSON.parse = SuperJSON.defaultInstance.parse.bind(SuperJSON.defaultInstance);
SuperJSON.registerClass = SuperJSON.defaultInstance.registerClass.bind(SuperJSON.defaultInstance);
SuperJSON.registerSymbol = SuperJSON.defaultInstance.registerSymbol.bind(SuperJSON.defaultInstance);
SuperJSON.registerCustom = SuperJSON.defaultInstance.registerCustom.bind(SuperJSON.defaultInstance);
SuperJSON.allowErrorProps = SuperJSON.defaultInstance.allowErrorProps.bind(SuperJSON.defaultInstance);
SuperJSON.serialize;
SuperJSON.deserialize;
var stringify = SuperJSON.stringify;
var parse = SuperJSON.parse;
