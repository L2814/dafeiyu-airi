const globalThis_ = globalThis;
/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref, toRaw, getCurrentScope, watch, shallowRef, onScopeDispose } from "vue";
import { StorageSerializers } from "@vueuse/core";
import { storeToRefs, defineStore, getActivePinia } from "pinia";
import { errorMessageFrom } from "@moeru/std";
import { object, array } from "zod";
import { parse as parse$1, string as string$1, safeParse, trim, record, is, looseObject, array as array$1, object as object$2, minValue } from "valibot";
import { useLocalStorageManualReset } from "../../../../stage-shared/src/composables/use-local-storage-manual-reset/index";
import { inspectLive2DModelControls } from "../../../../stage-ui-live2d/src/controls/manifest";
import { nanoid as nanoid$2 } from "nanoid";
import { toast } from "vue-sonner";
import { useSyncPreferencesStore } from "../sync-preferences";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { useArtistryStore } from "./artistry";
import { useStoreI18n } from "../../libs/i18n/fallback";
import { SERVER_URL } from "../../libs/server";
import { authedFetch } from "../../libs/auth-fetch";
import { client } from "../../composables/api";
import { useAuthStore } from "../auth";
import locales_default from "../../../../i18n/src/locales/index";
import { isLive2DControlEnabled, updateLive2DControlPolicy } from "../../../../stage-ui-live2d/src/controls/policy";
import { DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT } from "../../constants/prompts/character-defaults";
import { formatLive2DActPrompt } from "../../constants/prompts/live2d-act";
import { documentSyncRepo } from "../../database/repos/document-sync.repo";
import { splitCard, joinCard } from "../../libs/character-card-sync/card-fields";
import { createDocumentSyncClient } from "../../libs/document-sync/client";
import { syncedValues } from "../../libs/document-sync/reconcile";
import { synchronize } from "../../libs/document-sync/synchronize";
import { SyncRunner, watchSyncTriggers } from "../../libs/sync-runner/index";
import { wakeWordSchema } from "../../libs/voice/wake-words";
import { resolveModuleSelection, clearModuleSelections } from "../../services/airi-card-modules";
import { useDisplayModelsStore } from "../display-models";
import { createAvatarModelReference } from "../../services/avatar-model";
import { normalizeContextWindow } from "../../types/airiCard";
import { useProviderConfigStore } from "../providers/config";
import { useProviderStore } from "../providers/provider";
import { useSettingsStageModel } from "../settings/stage-model";
import { useConsciousnessStore } from "./consciousness";
import { useSpeechStore } from "./speech";
import { useVisionStore } from "./vision/store";
import { configureAsDefaultsIfEmpty, unconfigureAuthenticationProviders } from "./default";
import { captureAnalyticsEvent } from "../../libs/product-signals/client";

/*!
* Copyright (c) 2026-present, Vanilagy and contributors
*
* This Source Code Form is subject to the terms of the Mozilla Public
* License, v. 2.0. If a copy of the MPL was not distributed with this
* file, You can obtain one at https://mozilla.org/MPL/2.0/.
*/
function assert(x) {
	if (!x) throw new Error("Assertion failed.");
}
var normalizeRotation = (rotation) => {
	const mappedRotation = (rotation % 360 + 360) % 360;
	if (mappedRotation === 0 || mappedRotation === 90 || mappedRotation === 180 || mappedRotation === 270) return mappedRotation;
	else throw new Error(`Invalid rotation ${rotation}.`);
};
var last = (arr) => {
	return arr && arr[arr.length - 1];
};
/** Reads an exponential-Golomb universal code from a Bitstream.  */
var readExpGolomb = (bitstream) => {
	let leadingZeroBits = 0;
	while (bitstream.readBits(1) === 0 && leadingZeroBits < 32) leadingZeroBits++;
	if (leadingZeroBits >= 32) throw new Error("Invalid exponential-Golomb code.");
	return (1 << leadingZeroBits) - 1 + bitstream.readBits(leadingZeroBits);
};
/** Reads a signed exponential-Golomb universal code from a Bitstream. */
var readSignedExpGolomb = (bitstream) => {
	const codeNum = readExpGolomb(bitstream);
	return (codeNum & 1) === 0 ? -(codeNum >> 1) : codeNum + 1 >> 1;
};
var toUint8Array = (source) => {
	if (source.constructor === Uint8Array) return source;
	else if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
	else return new Uint8Array(source);
};
var toDataView = (source) => {
	if (source.constructor === DataView) return source;
	else if (ArrayBuffer.isView(source)) return new DataView(source.buffer, source.byteOffset, source.byteLength);
	else return new DataView(source);
};
var textDecoder = /* #__PURE__ */ new TextDecoder();
var textEncoder = /* #__PURE__ */ new TextEncoder();
var isIso88591Compatible = (text) => {
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 255) return false;
	return true;
};
var invertObject = (object) => {
	return Object.fromEntries(Object.entries(object).map(([key, value]) => [value, key]));
};
var COLOR_PRIMARIES_MAP = {
	bt709: 1,
	bt470bg: 5,
	smpte170m: 6,
	bt2020: 9,
	smpte432: 12
};
var COLOR_PRIMARIES_MAP_INVERSE = /* #__PURE__ */ invertObject(COLOR_PRIMARIES_MAP);
var TRANSFER_CHARACTERISTICS_MAP = {
	"bt709": 1,
	"smpte170m": 6,
	"linear": 8,
	"iec61966-2-1": 13,
	"pq": 16,
	"hlg": 18
};
var TRANSFER_CHARACTERISTICS_MAP_INVERSE = /* #__PURE__ */ invertObject(TRANSFER_CHARACTERISTICS_MAP);
var MATRIX_COEFFICIENTS_MAP = {
	"rgb": 0,
	"bt709": 1,
	"bt470bg": 5,
	"smpte170m": 6,
	"bt2020-ncl": 9
};
var MATRIX_COEFFICIENTS_MAP_INVERSE = /* #__PURE__ */ invertObject(MATRIX_COEFFICIENTS_MAP);
var isAllowSharedBufferSource = (x) => {
	return x instanceof ArrayBuffer || typeof SharedArrayBuffer !== "undefined" && x instanceof SharedArrayBuffer || ArrayBuffer.isView(x);
};
var AsyncMutex = class {
	constructor() {
		this.currentPromise = Promise.resolve();
		this.pending = 0;
	}
	async acquire() {
		let resolver;
		const nextPromise = new Promise((resolve) => {
			let resolved = false;
			resolver = () => {
				if (resolved) return;
				resolve();
				this.pending--;
				resolved = true;
			};
		});
		const currentPromiseAlias = this.currentPromise;
		this.currentPromise = nextPromise;
		this.pending++;
		await currentPromiseAlias;
		return resolver;
	}
};
var HEX_STRING_REGEX = /^[0-9a-fA-F]+$/;
var bytesToHexString = (bytes) => {
	return [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
};
var hexStringToBytes = (hexString) => {
	assert(hexString.length % 2 === 0);
	const bytes = new Uint8Array(hexString.length / 2);
	for (let i = 0; i < hexString.length; i += 2) bytes[i / 2] = parseInt(hexString.slice(i, i + 2), 16);
	return bytes;
};
var reverseBitsU32 = (x) => {
	x = x >> 1 & 1431655765 | (x & 1431655765) << 1;
	x = x >> 2 & 858993459 | (x & 858993459) << 2;
	x = x >> 4 & 252645135 | (x & 252645135) << 4;
	x = x >> 8 & 16711935 | (x & 16711935) << 8;
	x = x >> 16 & 65535 | (x & 65535) << 16;
	return x >>> 0;
};
/** Returns the smallest index i such that val[i] === key, or -1 if no such index exists. */
var binarySearchExact = (arr, key, valueGetter) => {
	let low = 0;
	let high = arr.length - 1;
	let ans = -1;
	while (low <= high) {
		const mid = low + high >> 1;
		const midVal = valueGetter(arr[mid]);
		if (midVal === key) {
			ans = mid;
			high = mid - 1;
		} else if (midVal < key) low = mid + 1;
		else high = mid - 1;
	}
	return ans;
};
/** Returns the largest index i such that val[i] <= key, or -1 if no such index exists. */
var binarySearchLessOrEqual = (arr, key, valueGetter) => {
	let low = 0;
	let high = arr.length - 1;
	let ans = -1;
	while (low <= high) {
		const mid = low + (high - low + 1) / 2 | 0;
		if (valueGetter(arr[mid]) <= key) {
			ans = mid;
			low = mid + 1;
		} else high = mid - 1;
	}
	return ans;
};
var promiseWithResolvers = () => {
	let resolve;
	let reject;
	return {
		promise: new Promise((res, rej) => {
			resolve = res;
			reject = rej;
		}),
		resolve,
		reject
	};
};
var removeItem = (arr, item) => {
	const index = arr.indexOf(item);
	if (index !== -1) arr.splice(index, 1);
};
var findLast = (arr, predicate) => {
	for (let i = arr.length - 1; i >= 0; i--) if (predicate(arr[i])) return arr[i];
};
var findLastIndex = (arr, predicate) => {
	for (let i = arr.length - 1; i >= 0; i--) if (predicate(arr[i])) return i;
	return -1;
};
var toAsyncIterator = async function* (source) {
	if (Symbol.iterator in source) yield* source[Symbol.iterator]();
	else yield* source[Symbol.asyncIterator]();
};
var validateAnyIterable = (iterable) => {
	if (!(Symbol.iterator in iterable) && !(Symbol.asyncIterator in iterable)) throw new TypeError("Argument must be an iterable or async iterable.");
};
var assertNever = (x) => {
	throw new Error(`Unexpected value: ${x}`);
};
var getUint24 = (view, byteOffset, littleEndian) => {
	const byte1 = view.getUint8(byteOffset);
	const byte2 = view.getUint8(byteOffset + 1);
	const byte3 = view.getUint8(byteOffset + 2);
	if (littleEndian) return byte1 | byte2 << 8 | byte3 << 16;
	else return byte1 << 16 | byte2 << 8 | byte3;
};
var getInt24 = (view, byteOffset, littleEndian) => {
	return getUint24(view, byteOffset, littleEndian) << 8 >> 8;
};
var setUint24 = (view, byteOffset, value, littleEndian) => {
	value = value >>> 0;
	value = value & 16777215;
	if (littleEndian) {
		view.setUint8(byteOffset, value & 255);
		view.setUint8(byteOffset + 1, value >>> 8 & 255);
		view.setUint8(byteOffset + 2, value >>> 16 & 255);
	} else {
		view.setUint8(byteOffset, value >>> 16 & 255);
		view.setUint8(byteOffset + 1, value >>> 8 & 255);
		view.setUint8(byteOffset + 2, value & 255);
	}
};
var setInt24 = (view, byteOffset, value, littleEndian) => {
	value = clamp(value, -8388608, 8388607);
	if (value < 0) value = value + 16777216 & 16777215;
	setUint24(view, byteOffset, value, littleEndian);
};
var clamp = (value, min, max) => {
	return Math.max(min, Math.min(max, value));
};
var lerp = (from, to, t) => {
	return from + (to - from) * t;
};
var roundIfAlmostInteger = (value) => {
	const rounded = Math.round(value);
	if (Math.abs(value / rounded - 1) < 10 * Number.EPSILON) return rounded;
	else return value;
};
var roundToMultiple = (value, multiple) => {
	return Math.round(value / multiple) * multiple;
};
var roundToDivisor = (value, multiple) => {
	return Math.round(value * multiple) / multiple;
};
var floorToMultiple = (value, multiple) => {
	return Math.floor(value / multiple) * multiple;
};
var ilog = (x) => {
	let ret = 0;
	while (x) {
		ret++;
		x >>= 1;
	}
	return ret;
};
var popcount = (value) => {
	let count = 0;
	while (value !== 0) {
		value &= value - 1;
		count++;
	}
	return count;
};
var ISO_639_2_REGEX = /^[a-z]{3}$/;
var isIso639Dash2LanguageCode = (x) => {
	return ISO_639_2_REGEX.test(x);
};
var SECOND_TO_MICROSECOND_FACTOR = 1e6 * (1 + Number.EPSILON);
var CallSerializer = class {
	constructor() {
		this.currentPromise = Promise.resolve();
	}
	call(fn) {
		return this.currentPromise = this.currentPromise.then(fn);
	}
};
var isWebKitCache = null;
var isWebKit = () => {
	if (isWebKitCache !== null) return isWebKitCache;
	return isWebKitCache = !!(typeof navigator !== "undefined" && (navigator.vendor?.match(/apple/i) || /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent) || /\b(iPad|iPhone|iPod)\b/.test(navigator.userAgent)));
};
var isChromiumCache = null;
var isChromium = () => {
	if (isChromiumCache !== null) return isChromiumCache;
	return isChromiumCache = !!(typeof navigator !== "undefined" && (navigator.vendor?.includes("Google Inc") || /Chrome/.test(navigator.userAgent)));
};
var chromiumVersionCache = null;
var getChromiumVersion = () => {
	if (chromiumVersionCache !== null) return chromiumVersionCache;
	if (typeof navigator === "undefined") return null;
	const match = /\bChrome\/(\d+)/.exec(navigator.userAgent);
	if (!match) return null;
	return chromiumVersionCache = Number(match[1]);
};
var missingWebCodecsClassMessage = (className) => {
	if (typeof globalThis.isSecureContext !== "undefined" && !globalThis.isSecureContext) return `${className} is not available in this environment; this may be because this page is running in an insecure context. Try serving your page over HTTPS or use localhost.`;
	return `${className} is not available in this environment.`;
};
/** Acts like `??` except the condition is -1 and not null/undefined. */
var coalesceIndex = (a, b) => {
	return a !== -1 ? a : b;
};
var closedIntervalsOverlap = (startA, endA, startB, endB) => {
	return startA <= endB && startB <= endA;
};
var keyValueIterator = function* (object) {
	for (const key in object) {
		const value = object[key];
		if (value === void 0) continue;
		yield {
			key,
			value
		};
	}
};
var base64ToBytes = (base64) => {
	const decoded = atob(base64);
	const bytes = new Uint8Array(decoded.length);
	for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
	return bytes;
};
var uint8ArraysAreEqual = (a, b) => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};
var polyfillSymbolDispose = () => {
	Symbol.dispose ??= Symbol("Symbol.dispose");
};
var isNumber$1 = (x) => {
	return typeof x === "number" && !Number.isNaN(x);
};
var joinPaths = (basePath, relativePath) => {
	if (relativePath.includes("://")) return relativePath;
	if (basePath.includes("://")) {
		const queryIndex = basePath.indexOf("?");
		if (queryIndex !== -1) basePath = basePath.slice(0, queryIndex);
	}
	let result;
	if (relativePath.startsWith("/")) {
		const protocolIndex = basePath.indexOf("://");
		if (protocolIndex === -1) result = relativePath;
		else {
			const pathStart = basePath.indexOf("/", protocolIndex + 3);
			if (pathStart === -1) result = basePath + relativePath;
			else result = basePath.slice(0, pathStart) + relativePath;
		}
	} else {
		const lastSlash = basePath.lastIndexOf("/");
		if (lastSlash === -1) result = relativePath;
		else result = basePath.slice(0, lastSlash + 1) + relativePath;
	}
	let prefix = "";
	const protocolIndex = result.indexOf("://");
	if (protocolIndex !== -1) {
		const pathStart = result.indexOf("/", protocolIndex + 3);
		if (pathStart !== -1) {
			prefix = result.slice(0, pathStart);
			result = result.slice(pathStart);
		}
	}
	const segments = result.split("/");
	const normalized = [];
	for (const segment of segments) if (segment === "..") normalized.pop();
	else if (segment !== ".") normalized.push(segment);
	return prefix + normalized.join("/");
};
var arrayCount = (array, predicate) => {
	let count = 0;
	for (let i = 0; i < array.length; i++) if (predicate(array[i])) count++;
	return count;
};
var arrayArgmin = (array, getValue) => {
	let minIndex = -1;
	let minValue = Infinity;
	for (let i = 0; i < array.length; i++) {
		const value = getValue(array[i]);
		if (value < minValue) {
			minValue = value;
			minIndex = i;
		}
	}
	return minIndex;
};
var simplifyRational = (rational) => {
	assert(Number.isInteger(rational.num));
	assert(Number.isInteger(rational.den));
	assert(rational.den !== 0);
	let a = Math.abs(rational.num);
	let b = Math.abs(rational.den);
	while (b !== 0) {
		const t = a % b;
		a = b;
		b = t;
	}
	const gcd = a || 1;
	return {
		num: rational.num / gcd,
		den: rational.den / gcd
	};
};
var wait = (ms) => {
	return new Promise((resolve) => setTimeout(resolve, ms));
};
var toArray = (x) => {
	if (Array.isArray(x)) return x;
	else return [x];
};
/**
* A class that manages event listeners and dispatches events to them.
*
* @group Miscellaneous
* @public
*/
var EventEmitter = class {
	constructor() {
		/** @internal */
		this._listeners = /* @__PURE__ */ new Map();
	}
	/** Registers a listener for the given event. Returns a function that, when called, removes the listener again. */
	on(event, listener, options) {
		if (!this._listeners.has(event)) this._listeners.set(event, /* @__PURE__ */ new Set());
		const entry = {
			fn: listener,
			once: options?.once ?? false
		};
		this._listeners.get(event).add(entry);
		return () => {
			this._listeners.get(event)?.delete(entry);
		};
	}
	/** @internal */
	_emit(...args) {
		const [event, data] = args;
		const listeners = this._listeners.get(event);
		if (!listeners) return;
		for (const entry of listeners) {
			try {
				entry.fn(data);
			} catch (error) {
				console.error(error);
			}
			if (entry.once) listeners.delete(entry);
		}
	}
};
var isRecordStringString = (value) => {
	return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every((x) => typeof x === "string");
};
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
var SET = 2;
var MOUNT = 5;
var UNMOUNT = 6;
var REVERT_MUTATION = 10;
var on = (object, listener, eventKey, mutateStore) => {
	object.events = object.events || {};
	if (!object.events[eventKey + REVERT_MUTATION]) object.events[eventKey + REVERT_MUTATION] = mutateStore((eventProps) => {
		object.events[eventKey].reduceRight((event, l) => (l(event), event), {
			shared: {},
			...eventProps
		});
	});
	object.events[eventKey] = object.events[eventKey] || [];
	object.events[eventKey].push(listener);
	return () => {
		let currentListeners = object.events[eventKey];
		let index = currentListeners.indexOf(listener);
		currentListeners.splice(index, 1);
		if (!currentListeners.length) {
			delete object.events[eventKey];
			object.events[eventKey + REVERT_MUTATION]();
			delete object.events[eventKey + REVERT_MUTATION];
		}
	};
};
var onSet = ($store, listener) => on($store, listener, SET, (runListeners) => {
	let originSet = $store.set;
	let originSetKey = $store.setKey;
	if ($store.setKey) $store.setKey = (changed, changedValue) => {
		let isAborted;
		let abort = () => {
			isAborted = true;
		};
		runListeners({
			abort,
			changed,
			newValue: {
				...$store.value,
				[changed]: changedValue
			}
		});
		if (!isAborted) return originSetKey(changed, changedValue);
	};
	$store.set = (newValue) => {
		let isAborted;
		let abort = () => {
			isAborted = true;
		};
		runListeners({
			abort,
			newValue
		});
		if (!isAborted) return originSet(newValue);
	};
	return () => {
		$store.set = originSet;
		$store.setKey = originSetKey;
	};
});
var STORE_UNMOUNT_DELAY = 1e3;
var onMount = ($store, initialize) => {
	let listener = (payload) => {
		let destroy = initialize(payload);
		if (destroy) $store.events[UNMOUNT].push(destroy);
	};
	return on($store, listener, MOUNT, (runListeners) => {
		let originListen = $store.listen;
		$store.listen = (...args) => {
			if (!$store.lc && !$store.active) {
				$store.active = true;
				runListeners();
			}
			return originListen(...args);
		};
		let originOff = $store.off;
		$store.events[UNMOUNT] = [];
		$store.off = () => {
			originOff();
			setTimeout(() => {
				if ($store.active && !$store.lc) {
					$store.active = false;
					for (let destroy of $store.events[UNMOUNT]) destroy();
					$store.events[UNMOUNT] = [];
				}
			}, STORE_UNMOUNT_DELAY);
		};
		return () => {
			$store.listen = originListen;
			$store.off = originOff;
		};
	});
};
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
/** The route of the server that stores the cards. */
var CARDS_PATH = "/api/v1/character-cards";
/** Names the sync state of the cards in the local storage. */
var SYNC_STATE_NAME = "character-cards";
/**
* The text of the built-in description in every language. A device creates the
* built-in card once, in its language at that time. The language can change
* later, so a stored description can come from another language than the
* current one. None of these texts is an edit by the user.
*/
var builtInDescriptions = Object.values(locales_default).flatMap((messages) => {
	const parsed = safeParse(object$2({ base: object$2({ prompt: object$2({ prefix: string$1() }) }) }), messages);
	return parsed.success ? [parsed.output.base.prompt.prefix] : [];
});
/**
* SHA-256 of the built-in description in each language before the built-in character changed from ReLU to Iru.
* A stored `default` card with one of these descriptions has no description edit, so `initialize` gives it the current text.
* Each hash is of the text that `t('base.prompt.prefix')` returned. It differs from the raw message where the message has
* literal interpolations such as `{'|'}`.
*/
var preIruBuiltInDescriptionHashes = /* @__PURE__ */ new Set([
	"2a371f367e4330f4cec6b615ea6ea5e7d910d98dd5a14800a805f1c5d84d2ea5",
	"47db7cdf33e9e15f9f90f3343ee74207e840a772a7fabe4257d885f7496a7617",
	"1013da06f671c9e87fe5e68fbe196d53c30d3b2fcd50d8c7e90548482b9c5ae1",
	"616be7ae1d5355326964f2b80bbade01b75c74738a0db1ef134e084bf93a4bf3",
	"62487a8739eddca4d52e3c5be4aed3915040e49cb0c10a60905e9db4ace5d9e9",
	"bf1bc35154aabe38048ad356485c451bf55d6964e7ec022c321a3d6a9244306e",
	"8247a1cb7013a289a578f5e18e037f0d9bd9a38f607ddec838224769b5671aaa",
	"229ca59d6e5c49af637c8b870024de987645f56d02969bacb9d0b66e2267acdb",
	"9df316e297f4cbac131c42eb79ab2177cd31232cb8f3229f47d9888ca80476a9",
	"97cbaec5ee5ad2589a16499385ca61044c6e9f69d17adf435b14d73be6299e85"
]);
async function sha256Hex(text) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
/** The members that every card needs before `newAiriCard` can normalize it. */
var synchronizedCardSchema = looseObject({
	name: string$1(),
	version: string$1()
});
/** Every device can load this Display Model, because it is bundled and not stored. */
var BUILT_IN_DISPLAY_MODEL_ID = "preset-live2d-chan";
/** Global Stage model choice that versions before PR #2458 stored outside any card. */
var LEGACY_STAGE_MODEL_STORAGE_KEY = "settings/stage/model";
var ACTIVE_CARD_ID_STORAGE_KEY = "airi-card-active-id";
var emptyAvatarModels = Object.freeze([]);
var emptyLive2DExpressions = Object.freeze([]);
var emptyLive2DMotions = Object.freeze([]);
var emptyLive2DModelControls = {
	expressions: [],
	motions: []
};
var emptyCharacterModules = /* @__PURE__ */ new Map();
/**
* Returns the Display Model ID that a card stored before Avatar Models existed.
*
* Use it before `newAiriCard` normalizes the card, because normalization deletes
* the old `modules.displayModelId` field.
*/
function legacyDisplayModelIdOf(card) {
	const extension = card.extensions?.airi;
	if (!extension?.modules || extension.avatarModels?.length) return void 0;
	const value = Reflect.get(extension.modules, "displayModelId");
	return typeof value === "string" && value.length > 0 ? value : void 0;
}
function resolveSystemPrompt(card, expressions, motions) {
	if (!card) return "";
	return [
		card.systemPrompt,
		card.description,
		card.personality,
		card.scenario,
		card.extensions.airi.modules.artistry?.widgetInstruction,
		formatLive2DActPrompt(expressions, motions)
	].filter((part) => typeof part === "string" && part.trim().length > 0).join("\n\n");
}
function readPersistedActiveCardId() {
	try {
		return globalThis.localStorage?.getItem(ACTIVE_CARD_ID_STORAGE_KEY) || "default";
	} catch {
		return "default";
	}
}
function persistActiveCardId(id) {
	try {
		globalThis.localStorage?.setItem(ACTIVE_CARD_ID_STORAGE_KEY, id);
		return true;
	} catch {
		return false;
	}
}
function clearPersistedActiveCardId() {
	try {
		globalThis.localStorage?.removeItem(ACTIVE_CARD_ID_STORAGE_KEY);
		return true;
	} catch {
		return false;
	}
}
var useAiriCardStore = defineStore("airi-card", () => {
	const pinia = getActivePinia();
	const { t } = useStoreI18n();
	const authStore = useAuthStore();
	const { userId } = storeToRefs(authStore);
	const syncPreferences = useSyncPreferencesStore();
	/** Cloud sync is a device choice, on by default. The sync section of the account settings owns it. */
	const cloudSyncEnabled = computed(() => syncPreferences.isEnabled("character-cards"));
	const displayModels = useDisplayModelsStore();
	const cards = useLocalStorageManualReset("airi-cards", /* @__PURE__ */ new Map(), { listenToStorageChanges: false });
	const activeCardId = shallowRef(readPersistedActiveCardId());
	const selectedAvatarModelId = shallowRef();
	const activeLive2DModelControls = shallowRef(emptyLive2DModelControls);
	let live2DControlLoadGeneration = 0;
	let initialized = false;
	/** True after `initialize` applied the active card. Before that, no card owns the Stage. */
	const ready = shallowRef(false);
	const moduleDefaults = useLocalStorageManualReset("airi-card-module-defaults", null, {
		listenToStorageChanges: false,
		serializer: StorageSerializers.object
	});
	let appliedModules;
	let followingInheritedSettings = false;
	const storeScope = getCurrentScope();
	let pendingAuthenticationSetup;
	const activeCard = computed(() => cards.value.get(activeCardId.value));
	const activeAvatarModels = computed(() => activeCard.value?.extensions.airi.avatarModels ?? emptyAvatarModels);
	const selectedAvatarModel = computed(() => activeAvatarModels.value.find((model) => model.id === selectedAvatarModelId.value));
	const enabledLive2DExpressions = computed(() => {
		const avatarModel = selectedAvatarModel.value;
		if (avatarModel?.type !== "live2d") return emptyLive2DExpressions;
		return activeLive2DModelControls.value.expressions.filter((expression) => isLive2DControlEnabled(avatarModel.config.controls, {
			kind: "expression",
			id: expression.name
		}));
	});
	const enabledLive2DMotions = computed(() => {
		const avatarModel = selectedAvatarModel.value;
		if (avatarModel?.type !== "live2d") return emptyLive2DMotions;
		return activeLive2DModelControls.value.motions.filter((motion) => isLive2DControlEnabled(avatarModel.config.controls, {
			kind: "motion",
			id: motion.fileName
		}));
	});
	function resolveDefaultAvatarModelId(card = activeCard.value) {
		const defaultAvatarModelId = card?.extensions.airi.defaultAvatarModelId;
		if (!defaultAvatarModelId) return;
		return card.extensions.airi.avatarModels.some((model) => model.id === defaultAvatarModelId) ? defaultAvatarModelId : void 0;
	}
	function useRuntimeModuleStores() {
		return {
			artistry: useArtistryStore(pinia),
			consciousness: useConsciousnessStore(pinia),
			speech: useSpeechStore(pinia),
			vision: useVisionStore(pinia)
		};
	}
	function readRuntimeModules() {
		const { consciousness, vision, speech } = useRuntimeModuleStores();
		return {
			consciousness: {
				provider: consciousness.activeProvider,
				model: consciousness.activeModel
			},
			vision: {
				provider: vision.activeProvider,
				model: vision.activeModel
			},
			speech: {
				provider: speech.activeSpeechProvider,
				model: speech.activeSpeechModel,
				voice_id: speech.activeSpeechVoiceId
			}
		};
	}
	function rememberInheritedSettings() {
		const runtime = readRuntimeModules();
		const defaults = moduleDefaults.value;
		if (!defaults) {
			moduleDefaults.value = runtime;
			return;
		}
		if (!appliedModules) return;
		const next = structuredClone(toRaw(defaults));
		for (const module of [
			"consciousness",
			"vision",
			"speech"
		]) {
			const previous = appliedModules[module];
			if (previous.provider) continue;
			if (next[module].provider !== runtime[module].provider) next[module].model = "";
			next[module].provider = runtime[module].provider;
			if (!previous.model) next[module].model = runtime[module].model;
		}
		if (!appliedModules.speech.provider && !appliedModules.speech.model && !appliedModules.speech.voice_id) next.speech.voice_id = runtime.speech.voice_id;
		if (!isEqual(next, toRaw(defaults))) moduleDefaults.value = next;
	}
	/**
	* Keeps inherited defaults in step with the runtime modules after a card applies.
	* A module store can change an inherited selection later, for example when the official voice catalog picks a voice.
	* Replies resolve speech from the card and the defaults, so the defaults must follow.
	* The watcher starts at the first application, because metadata-only consumers must not create the module stores.
	*/
	function followInheritedSettings() {
		if (followingInheritedSettings) return;
		followingInheritedSettings = true;
		storeScope?.run(() => watch(readRuntimeModules, () => {
			if (appliedModules) rememberInheritedSettings();
		}, { deep: true }));
	}
	/** Applies card speech through the leader command so catalog invalidation precedes its saved voice. */
	async function writeRuntimeModules(modules) {
		const { consciousness, vision, speech } = useRuntimeModuleStores();
		consciousness.activeProvider = modules.consciousness.provider;
		consciousness.activeModel = modules.consciousness.model;
		if (vision.activeProvider !== modules.vision.provider) vision.resetModelSelection();
		vision.activeProvider = modules.vision.provider;
		vision.activeModel = modules.vision.model;
		await speech.selectProviderModel(modules.speech.provider, modules.speech.model, modules.speech.voice_id);
	}
	/**
	* Updates authenticated defaults without changing any card's stored overrides.
	* The synchronization leader owns provider setup, persistence, and reapplication.
	*/
	async function configureForAuthentication(authenticated) {
		const previous = pendingAuthenticationSetup;
		const operation = (async () => {
			if (previous) await previous.catch(() => {});
			await applyAuthenticationDefaults(authenticated);
			if (authenticated) loadAuthenticatedSpeechVoices().catch((error) => {
				console.error("Failed to refresh authenticated speech voices:", errorMessageFrom(error));
			});
		})();
		pendingAuthenticationSetup = operation;
		try {
			await operation;
		} finally {
			if (pendingAuthenticationSetup === operation) pendingAuthenticationSetup = void 0;
		}
	}
	async function applyAuthenticationDefaults(authenticated) {
		rememberInheritedSettings();
		appliedModules = void 0;
		if (!moduleDefaults.value) return;
		await writeRuntimeModules(moduleDefaults.value);
		try {
			if (authenticated) await configureAsDefaultsIfEmpty();
			else await unconfigureAuthenticationProviders();
			moduleDefaults.value = readRuntimeModules();
		} finally {
			appliedModules = void 0;
			await applyActiveCardSettings();
		}
	}
	/** Loads the effective auth-owned voice catalog after card setup finishes. */
	async function loadAuthenticatedSpeechVoices() {
		const { speech } = useRuntimeModuleStores();
		if (useProviderConfigStore(pinia).providers[speech.activeSpeechProvider]?.configuredBy !== "authentication") return;
		speech.ensureActiveSpeechModel();
		await speech.loadVoicesForProvider(speech.activeSpeechProvider, speech.activeSpeechModel || void 0);
	}
	/**
	* `source` feeds the `card_created` analytics event: `scratch` = built in
	* the creation dialog, `import` = ccv3 JSON upload, `duplicate` = cloned
	* from an existing card (profile switcher). Required so a new call site
	* can't silently degrade creation attribution.
	*/
	const addCard = async (card, source, displayModelId) => {
		const newCardId = nanoid$2();
		const newCard = newAiriCard(toRaw(card));
		cards.value.set(newCardId, newCard);
		if (displayModelId) await setCharacterDefaultAvatarModelFromDisplayModel(newCardId, displayModelId);
		captureAnalyticsEvent("card_created", {
			card_id: newCardId,
			source
		});
		return newCardId;
	};
	const removeCard = async (id) => {
		await pendingAuthenticationSetup;
		if (id === "default") return false;
		if (!cards.value.delete(id)) return false;
		if (activeCardId.value === id) {
			activeCardId.value = "default";
			persistActiveCardId(activeCardId.value);
			selectedAvatarModelId.value = resolveDefaultAvatarModelId();
			await applyActiveCardSettings();
		}
		captureAnalyticsEvent("character_deleted", { character_id: id });
		return true;
	};
	const updateCard = async (id, updates, displayModelId) => {
		await pendingAuthenticationSetup;
		const existingCard = toRaw(cards.value.get(id));
		if (!existingCard) return false;
		const card = newAiriCard({
			...existingCard,
			...updates
		});
		cards.value.set(id, card);
		let editedAvatarModelId;
		if (displayModelId !== void 0) editedAvatarModelId = await setCharacterDefaultAvatarModelFromDisplayModel(id, displayModelId);
		if (id === activeCardId.value) {
			if (displayModelId !== void 0) selectedAvatarModelId.value = editedAvatarModelId;
			await applyActiveCardSettings();
		}
		return true;
	};
	const getCard = (id) => {
		return cards.value.get(id);
	};
	async function ensureAvatarModel(characterId, displayModelId) {
		const card = toRaw(cards.value.get(characterId));
		if (!card) return;
		const existing = card.extensions.airi.avatarModels.find((model) => model.displayModelId === displayModelId);
		if (existing) return existing.id;
		const displayModel = await displayModels.getDisplayModel(displayModelId);
		if (!displayModel) return;
		const avatarModel = createAvatarModelReference(displayModelId, displayModel.format);
		cards.value.set(characterId, {
			...card,
			extensions: {
				...card.extensions,
				airi: {
					...card.extensions.airi,
					avatarModels: [...card.extensions.airi.avatarModels, avatarModel]
				}
			}
		});
		return avatarModel.id;
	}
	function setCharacterDefaultAvatarModel(characterId, avatarModelId) {
		const card = toRaw(cards.value.get(characterId));
		if (!card) return false;
		const avatarModel = avatarModelId ? card.extensions.airi.avatarModels.find((model) => model.id === avatarModelId) : void 0;
		if (avatarModelId && !avatarModel) return false;
		cards.value.set(characterId, {
			...card,
			extensions: {
				...card.extensions,
				airi: {
					...card.extensions.airi,
					defaultAvatarModelId: avatarModelId
				}
			}
		});
		return true;
	}
	async function setCharacterDefaultAvatarModelFromDisplayModel(characterId, displayModelId) {
		const avatarModelId = displayModelId ? await ensureAvatarModel(characterId, displayModelId) : void 0;
		if (displayModelId && !avatarModelId) return;
		setCharacterDefaultAvatarModel(characterId, avatarModelId);
		return avatarModelId;
	}
	async function updateLive2DControlPolicy(characterId, avatarModelId, policy) {
		const card = toRaw(cards.value.get(characterId));
		if (!card) return false;
		const avatarModelIndex = card.extensions.airi.avatarModels.findIndex((model) => model.id === avatarModelId);
		const avatarModel = card.extensions.airi.avatarModels[avatarModelIndex];
		if (!avatarModel || avatarModel.type !== "live2d") return false;
		const avatarModels = [...card.extensions.airi.avatarModels];
		avatarModels[avatarModelIndex] = {
			...avatarModel,
			config: {
				...avatarModel.config,
				controls: {
					disabledExpressions: [...policy.disabledExpressions],
					disabledMotions: [...policy.disabledMotions]
				}
			}
		};
		cards.value.set(characterId, {
			...card,
			extensions: {
				...card.extensions,
				airi: {
					...card.extensions.airi,
					avatarModels
				}
			}
		});
		return true;
	}
	function updateActiveCardModules(patch) {
		const cardId = activeCardId.value;
		const card = toRaw(cards.value.get(cardId));
		if (!card) return false;
		const extension = resolveAiriExtension(card);
		cards.value.set(cardId, {
			...card,
			extensions: {
				...card.extensions,
				airi: {
					...extension,
					modules: {
						...extension.modules,
						...patch(extension)
					}
				}
			}
		});
		return true;
	}
	async function setActiveCardDefaultAvatarModel(displayModelId) {
		await pendingAuthenticationSetup;
		const avatarModelId = await setCharacterDefaultAvatarModelFromDisplayModel(activeCardId.value, displayModelId ?? "");
		if (displayModelId && !avatarModelId) return false;
		return selectAvatarModel(avatarModelId);
	}
	/**
	* Removes the references to deleted Display Models from every Character and
	* selects an available default.
	*
	* Only the deleted IDs are removed. A synchronized card can reference a
	* Display Model that only another device stores. That reference must stay,
	* or the removal syncs to that device and deletes its link to the model.
	*/
	async function removeDeletedAvatarModels(deletedDisplayModelIds, availableDisplayModelIds) {
		const deleted = new Set(deletedDisplayModelIds);
		for (const [characterId, storedCard] of cards.value) {
			const card = toRaw(storedCard);
			const extension = card.extensions.airi;
			const avatarModels = extension.avatarModels.filter((model) => !deleted.has(model.displayModelId));
			if (avatarModels.length === extension.avatarModels.length) continue;
			let defaultAvatarModelId = extension.defaultAvatarModelId;
			if (defaultAvatarModelId && !avatarModels.some((model) => model.id === defaultAvatarModelId)) {
				let fallback = avatarModels.find((model) => model.displayModelId === BUILT_IN_DISPLAY_MODEL_ID) ?? avatarModels[0];
				if (!fallback) for (const displayModelId of availableDisplayModelIds) {
					const displayModel = await displayModels.getDisplayModel(displayModelId);
					if (!displayModel) continue;
					fallback = createAvatarModelReference(displayModel.id, displayModel.format);
					avatarModels.push(fallback);
					break;
				}
				defaultAvatarModelId = fallback?.id;
			}
			cards.value.set(characterId, {
				...card,
				extensions: {
					...card.extensions,
					airi: {
						...extension,
						avatarModels,
						defaultAvatarModelId
					}
				}
			});
		}
		if (!activeAvatarModels.value.some((model) => model.id === selectedAvatarModelId.value)) {
			selectedAvatarModelId.value = resolveDefaultAvatarModelId();
			await applyActiveAvatarModel();
		}
	}
	displayModels.onDisplayModelsDeleted(async (ids) => {
		await useAiriCardStore(pinia).removeDeletedAvatarModels(ids, displayModels.displayModels.map((model) => model.id));
	});
	async function updateActiveCardConsciousness(consciousness) {
		await pendingAuthenticationSetup;
		const updated = updateActiveCardModules(() => ({ consciousness }));
		if (updated) await applyActiveCardSettings();
		return updated;
	}
	async function updateActiveCardVision(vision) {
		await pendingAuthenticationSetup;
		const updated = updateActiveCardModules(() => ({ vision }));
		if (updated) await applyActiveCardSettings();
		return updated;
	}
	/**
	* Selects a vision provider for the active card with its catalog default.
	*
	* Only this explicit selection applies the default, and the card stores it,
	* so the runtime and the card keep the same model. A provider without a
	* default keeps an empty model until the user selects one.
	*/
	async function selectActiveCardVisionProvider(provider) {
		await pendingAuthenticationSetup;
		const vision = useVisionStore(pinia);
		vision.enabled = true;
		if (vision.activeProvider === provider) return true;
		vision.activeProvider = provider;
		vision.resetModelSelection();
		await vision.loadModelsForProvider(provider);
		return await updateActiveCardVision({
			provider,
			model: useProviderStore(pinia).getDefaultModelForProvider(provider) ?? ""
		});
	}
	async function updateActiveCardSpeech(speech) {
		await pendingAuthenticationSetup;
		const updated = updateActiveCardModules(({ modules }) => ({ speech: {
			...modules.speech,
			...speech
		} }));
		if (updated) await applyActiveCardSettings();
		return updated;
	}
	/** Clears matching selections from defaults and every card, then reapplies the active card. */
	async function clearModuleProviders(modules, shouldClear) {
		await pendingAuthenticationSetup;
		rememberInheritedSettings();
		const defaults = moduleDefaults.value;
		if (defaults) {
			const next = clearModuleSelections(defaults, modules, shouldClear);
			if (next !== defaults) moduleDefaults.value = next;
		}
		for (const [id, storedCard] of cards.value) {
			const card = toRaw(storedCard);
			const extension = card.extensions.airi;
			const next = clearModuleSelections(extension.modules, modules, shouldClear, defaults ?? void 0);
			if (next === extension.modules) continue;
			cards.value.set(id, {
				...card,
				extensions: {
					...card.extensions,
					airi: {
						...extension,
						modules: next
					}
				}
			});
		}
		appliedModules = void 0;
		if (activeCard.value) await applyActiveCardSettings();
		else if (moduleDefaults.value) await writeRuntimeModules(moduleDefaults.value);
	}
	/** Clears a deleted provider from defaults and every card. */
	async function clearProviderSelections(providerId) {
		await clearModuleProviders([
			"consciousness",
			"vision",
			"speech"
		], (id) => id === providerId);
	}
	/** Clears vision and speech selections whose provider lost its settings in a reset. Consciousness stays unchanged. */
	async function clearUnavailableProviderSelections() {
		const providers = useProviderStore(pinia);
		await clearModuleProviders(["vision", "speech"], (id) => !providers.isProviderAvailableWithoutConfiguration(id));
	}
	function resolveAiriExtension(card) {
		const existingExtension = "data" in card ? card.data?.extensions?.airi : card.extensions?.airi;
		const defaultModules = {
			consciousness: {
				provider: "",
				model: ""
			},
			vision: {
				provider: "",
				model: ""
			},
			speech: {
				provider: "",
				model: "",
				voice_id: ""
			},
			artistry: {
				enabled: false,
				provider: "",
				model: "",
				promptPrefix: "",
				widgetInstruction: DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT,
				spawnMode: "bg_widget",
				options: void 0,
				autonomousEnabled: false,
				autonomousThreshold: 70,
				autonomousTarget: "assistant"
			}
		};
		if (!existingExtension) return {
			contextWindow: -1,
			avatarModels: [],
			modules: defaultModules,
			agents: {}
		};
		const avatarModels = existingExtension.avatarModels ? [...existingExtension.avatarModels] : [];
		const defaultAvatarModelId = existingExtension.defaultAvatarModelId;
		const hasDefaultAvatarModel = avatarModels.some((model) => model.id === defaultAvatarModelId);
		const existingModules = { ...existingExtension.modules };
		Reflect.deleteProperty(existingModules, "displayModelId");
		return {
			...existingExtension,
			contextWindow: normalizeContextWindow(existingExtension.contextWindow),
			...existingExtension.wakeWords === void 0 ? {} : { wakeWords: parse$1(array$1(wakeWordSchema), existingExtension.wakeWords) },
			avatarModels,
			defaultAvatarModelId: hasDefaultAvatarModel ? defaultAvatarModelId : void 0,
			modules: {
				...existingModules,
				consciousness: {
					...existingExtension.modules?.consciousness,
					provider: existingExtension.modules?.consciousness?.provider ?? defaultModules.consciousness.provider,
					model: existingExtension.modules?.consciousness?.model ?? defaultModules.consciousness.model
				},
				vision: {
					...existingExtension.modules?.vision,
					provider: existingExtension.modules?.vision?.provider ?? defaultModules.vision.provider,
					model: existingExtension.modules?.vision?.model ?? defaultModules.vision.model
				},
				speech: {
					...existingExtension.modules?.speech,
					provider: existingExtension.modules?.speech?.provider ?? defaultModules.speech.provider,
					model: existingExtension.modules?.speech?.model ?? defaultModules.speech.model,
					voice_id: existingExtension.modules?.speech?.voice_id ?? defaultModules.speech.voice_id,
					pitch: existingExtension.modules?.speech?.pitch,
					rate: existingExtension.modules?.speech?.rate,
					ssml: existingExtension.modules?.speech?.ssml,
					language: existingExtension.modules?.speech?.language
				},
				vrm: existingExtension.modules?.vrm,
				live2d: existingExtension.modules?.live2d,
				activeBackgroundId: existingExtension.modules?.activeBackgroundId,
				artistry: {
					...existingExtension.modules?.artistry,
					enabled: existingExtension.modules?.artistry?.enabled ?? existingExtension.artistry?.enabled ?? defaultModules.artistry.enabled,
					provider: existingExtension.modules?.artistry?.provider ?? existingExtension.artistry?.provider ?? defaultModules.artistry.provider,
					model: existingExtension.modules?.artistry?.model ?? existingExtension.artistry?.model ?? defaultModules.artistry.model,
					promptPrefix: existingExtension.modules?.artistry?.promptPrefix ?? existingExtension.artistry?.promptPrefix ?? existingExtension.artistry?.prompt_prefix ?? defaultModules.artistry.promptPrefix,
					workflowId: existingExtension.modules?.artistry?.workflowId ?? existingExtension.artistry?.workflowId ?? existingExtension.artistry?.remixId,
					widgetInstruction: existingExtension.modules?.artistry?.widgetInstruction ?? existingExtension.artistry?.widgetInstruction ?? defaultModules.artistry.widgetInstruction,
					spawnMode: existingExtension.modules?.artistry?.spawnMode ?? existingExtension.artistry?.spawnMode ?? defaultModules.artistry.spawnMode,
					options: existingExtension.modules?.artistry?.options ?? existingExtension.artistry?.options ?? defaultModules.artistry.options,
					autonomousEnabled: existingExtension.modules?.artistry?.autonomousEnabled ?? existingExtension.artistry?.autonomousEnabled ?? defaultModules.artistry.autonomousEnabled,
					autonomousThreshold: existingExtension.modules?.artistry?.autonomousThreshold ?? existingExtension.artistry?.autonomousThreshold ?? defaultModules.artistry.autonomousThreshold,
					autonomousTarget: existingExtension.modules?.artistry?.autonomousTarget ?? existingExtension.artistry?.autonomousTarget ?? defaultModules.artistry.autonomousTarget
				}
			},
			agents: existingExtension.agents ?? {}
		};
	}
	function newAiriCard(card) {
		if ("data" in card) {
			const ccv3Card = card;
			return {
				name: ccv3Card.data.name,
				version: ccv3Card.data.character_version ?? "1.0.0",
				description: ccv3Card.data.description ?? "",
				creator: ccv3Card.data.creator ?? "",
				notes: ccv3Card.data.creator_notes ?? "",
				notesMultilingual: ccv3Card.data.creator_notes_multilingual,
				personality: ccv3Card.data.personality ?? "",
				scenario: ccv3Card.data.scenario ?? "",
				greetings: [ccv3Card.data.first_mes, ...ccv3Card.data.alternate_greetings ?? []],
				greetingsGroupOnly: ccv3Card.data.group_only_greetings ?? [],
				systemPrompt: ccv3Card.data.system_prompt ?? "",
				postHistoryInstructions: ccv3Card.data.post_history_instructions ?? "",
				messageExample: ccv3Card.data.mes_example ? ccv3Card.data.mes_example.split("<START>\n").filter(Boolean).map((example) => example.split("\n").map((line) => {
					if (line.startsWith("{{char}}:") || line.startsWith("{{user}}:")) return line;
					throw new Error(`Invalid message example format: ${line}`);
				})) : [],
				tags: ccv3Card.data.tags ?? [],
				extensions: {
					...ccv3Card.data.extensions,
					airi: resolveAiriExtension(ccv3Card)
				}
			};
		}
		return {
			...card,
			extensions: {
				...card.extensions,
				airi: resolveAiriExtension(card)
			}
		};
	}
	/**
	* The `default` card before the user edits it. Each device creates this card
	* with the same id, so synchronization compares a device's card with it to
	* find the edits of the user.
	*/
	const builtInCard = computed(() => newAiriCard({
		name: "Iru",
		version: "1.0.0",
		description: t("base.prompt.prefix"),
		extensions: { airi: {
			defaultAvatarModelId: "default-live2d-avatar-model",
			avatarModels: [{
				id: "default-live2d-avatar-model",
				displayModelId: BUILT_IN_DISPLAY_MODEL_ID,
				type: "live2d",
				config: { controls: {
					disabledExpressions: [],
					disabledMotions: []
				} }
			}],
			modules: {
				consciousness: {
					provider: "",
					model: ""
				},
				speech: {
					provider: "",
					model: "",
					voice_id: ""
				},
				vision: {
					provider: "",
					model: ""
				}
			},
			agents: {}
		} }
	}));
	/** The built-in card in every language. Only its parts that differ from all of them are edits. */
	const builtInVariants = computed(() => {
		const current = builtInCard.value;
		return [.../* @__PURE__ */ new Set([current.description, ...builtInDescriptions])].map((description) => ({
			...current,
			description
		}));
	});
	/** The parts that the server accepted, by card id. */
	const syncedCardFields = ref({});
	/** The cards that the server refused in the last run. */
	const refusedCardIds = ref([]);
	/**
	* The cloud state of each card. It is empty without an account, and empty
	* while cloud sync is off, because nothing leaves the device then. Before
	* the first run ends, every card with content to send is `pending`.
	*/
	const cardSyncStates = computed(() => {
		const states = {};
		if (userId.value === "local" || !cloudSyncEnabled.value) return states;
		for (const [id, card] of cards.value) if (refusedCardIds.value.includes(id)) states[id] = "refused";
		else states[id] = isEqual(splitCard(toRaw(card), id === "default" ? builtInVariants.value : []), syncedCardFields.value[id] ?? {}) ? "synced" : "pending";
		return states;
	});
	/** The built-in content that `joinCard` lays a card's synchronized fields over. Only the `default` card has one. */
	function builtInFor(id) {
		return id === "default" ? builtInCard.value : void 0;
	}
	/** Turns the field list of a snapshot into the keyed shape that `joinCard` reads. */
	function fieldsOfSnapshot(snapshot) {
		return Object.fromEntries(snapshot.fields.map((field) => [field.key, field.value]));
	}
	/**
	* Applies the card changes of one synchronization run to this renderer.
	*
	* The function changes the cards without an `await`. The caller computes the
	* changes from the same cards in the same task, so a local edit cannot occur
	* between the comparison and this write. Only the synchronization leader
	* calls it.
	*
	* The built-in card is the only card that synchronization keeps as its edits
	* alone. The parts that the changes lack come from the built-in card.
	*
	* @returns `activeCardChanged` is `true` when the content of the selected card changed, or another device deleted it. The caller must then call `activateCard`. `rejected` lists the cards that this device cannot read, from the server or from the local side of a conflict. A rejected card keeps its local content and gets no conflict copy.
	*/
	function applySynchronizedCards(changes) {
		const previousActiveCardId = activeCardId.value;
		const rejected = /* @__PURE__ */ new Set();
		let activeCardChanged = false;
		function readCard(id, fields) {
			try {
				return newAiriCard(parse$1(synchronizedCardSchema, joinCard(fields, builtInFor(id))));
			} catch (error) {
				console.warn("[character-card-sync] Ignored a card that this device cannot read:", id, errorMessageFrom(error));
				rejected.add(id);
			}
		}
		const upserts = Object.entries(changes.upserts).map(([id, fields]) => ({
			id,
			card: readCard(id, fields)
		}));
		const copies = changes.conflictCopies.map(({ documentId, fields }) => ({
			id: documentId,
			card: readCard(documentId, fields)
		}));
		for (const { id, card } of upserts) {
			if (!card || rejected.has(id)) continue;
			cards.value.set(id, card);
			activeCardChanged ||= id === previousActiveCardId;
		}
		for (const { id, card } of copies) {
			if (!card || rejected.has(id)) continue;
			cards.value.set(nanoid$2(), newAiriCard({
				...card,
				name: t("settings.pages.card.sync.conflict_copy_name", { name: card.name })
			}));
		}
		for (const id of changes.removals) if (id !== "default") cards.value.delete(id);
		if (!cards.value.has(activeCardId.value)) activeCardId.value = "default";
		persistActiveCardId(activeCardId.value);
		return {
			activeCardChanged: activeCardChanged || activeCardId.value !== previousActiveCardId,
			rejected: [...rejected]
		};
	}
	let syncClient;
	/** The account that `syncedCardFields` belongs to. Only the leader sets it. */
	let syncedOwnerId;
	const cardSyncRunner = new SyncRunner(() => runCardSynchronization(userId.value), { onError: (error) => console.error("[character-card-sync] Synchronization failed:", errorMessageFrom(error)) });
	onScopeDispose(() => cardSyncRunner.dispose());
	/**
	* Compares the local cards with the server and exchanges the changes. The
	* selected card is not synchronized, so each device keeps its own selection.
	*
	* A failed run sends the same changes again on the next request or retry.
	* A user without an account never sends a request.
	*
	* This synchronized action executes in the leader, one run at a time.
	*/
	async function synchronizeCards() {
		await cardSyncRunner.request();
	}
	async function runCardSynchronization(ownerId) {
		if (ownerId === "local" || !cloudSyncEnabled.value || !authStore.isSessionVerified) return;
		const sessionVersion = authStore.sessionVersion;
		await migratePreIruCard();
		syncClient ??= createDocumentSyncClient({
			serverUrl: SERVER_URL,
			path: CARDS_PATH,
			fetch: authedFetch
		});
		if (syncedOwnerId !== ownerId) {
			syncedOwnerId = ownerId;
			syncedCardFields.value = {};
			refusedCardIds.value = [];
		}
		const { state, refused } = await synchronize({
			client: syncClient,
			state: await documentSyncRepo.getState(SYNC_STATE_NAME, ownerId) ?? { documents: {} },
			isCurrent: () => userId.value === ownerId && authStore.sessionVersion === sessionVersion,
			saveState: (state) => documentSyncRepo.saveState(SYNC_STATE_NAME, ownerId, state),
			readLocal: () => Object.fromEntries([...toRaw(cards.value)].map(([id, card]) => [id, splitCard(toRaw(card), id === "default" ? builtInVariants.value : [])])),
			async applyLocal(changes) {
				const { activeCardChanged, rejected } = applySynchronizedCards(changes);
				if (changes.conflictCopies.length > 0) toast.warning(t("settings.pages.card.sync.conflict_notice"));
				if (activeCardChanged) await activateCard(activeCardId.value);
				return { rejected };
			}
		});
		if (userId.value !== ownerId) return;
		const syncedFields = syncedValues(state);
		if (!isEqual(syncedFields, syncedCardFields.value)) syncedCardFields.value = syncedFields;
		if (!isEqual(refused, refusedCardIds.value)) refusedCardIds.value = refused;
		if (refused.length > 0) console.warn("[character-card-sync] The server refused these cards. They stay on this device:", refused);
	}
	/**
	* Replaces a card's content with the content it had at a past revision.
	*
	* The restore is an ordinary edit, not a special write. The next
	* synchronization run uploads it, and a field that another device changed
	* since the restore can still conflict, the same as any other edit.
	*
	* @returns `false` when the account has no cloud history, the card has no
	* local copy to update, or the server no longer has that revision.
	*/
	async function restoreCardVersion(id, revision) {
		if (userId.value === "local" || !cloudSyncEnabled.value) return false;
		syncClient ??= createDocumentSyncClient({
			serverUrl: SERVER_URL,
			path: CARDS_PATH,
			fetch: authedFetch
		});
		const snapshot = await syncClient.snapshot(id, revision);
		if (!snapshot) return false;
		await pendingAuthenticationSetup;
		if (!cards.value.has(id)) return false;
		const card = newAiriCard(parse$1(synchronizedCardSchema, joinCard(fieldsOfSnapshot(snapshot), builtInFor(id))));
		cards.value.set(id, card);
		if (id === activeCardId.value) {
			if (!activeAvatarModels.value.some((model) => model.id === selectedAvatarModelId.value)) selectedAvatarModelId.value = resolveDefaultAvatarModelId();
			await applyActiveCardSettings(card);
		}
		return true;
	}
	/**
	* Brings back a card that synchronization removed from this device because
	* another device deleted it. The content comes from the server's record of
	* the card just before that deletion.
	*
	* The device has no synchronized state for this id anymore, so the next
	* run treats the restored card as new and uploads all of its content.
	*
	* @returns `false` when the account has no cloud history, the card is not
	* deleted on the server, or the content before the deletion is gone.
	*/
	async function restoreDeletedCard(id) {
		if (userId.value === "local" || !cloudSyncEnabled.value) return false;
		syncClient ??= createDocumentSyncClient({
			serverUrl: SERVER_URL,
			path: CARDS_PATH,
			fetch: authedFetch
		});
		const { documents } = await syncClient.list();
		const deleted = documents.find((document) => document.id === id && document.deletedAt !== null);
		if (!deleted) return false;
		const snapshot = await syncClient.snapshot(id, deleted.revision - 1);
		if (!snapshot) return false;
		const card = parse$1(synchronizedCardSchema, joinCard(fieldsOfSnapshot(snapshot), builtInFor(id)));
		cards.value.set(id, newAiriCard(card));
		if (!cards.value.has(activeCardId.value)) activeCardId.value = "default";
		persistActiveCardId(activeCardId.value);
		return true;
	}
	/**
	* Lists the past revisions of a card, newest first, for a history view.
	*
	* This reads only. It does not change a card or its sync state, so every
	* window can call it directly without going through the leader.
	*
	* @returns `null` when the account has no cloud history for this card.
	*/
	async function cardHistory(id, options) {
		if (userId.value === "local" || !cloudSyncEnabled.value) return null;
		syncClient ??= createDocumentSyncClient({
			serverUrl: SERVER_URL,
			path: CARDS_PATH,
			fetch: authedFetch
		});
		return syncClient.history(id, options);
	}
	/**
	* Lists the cards that the server has as deleted for this account, each
	* with the name it had just before the deletion, for a "recently deleted" view.
	*
	* This reads only, the same as {@link cardHistory}.
	*/
	async function deletedCards() {
		if (userId.value === "local" || !cloudSyncEnabled.value) return [];
		syncClient ??= createDocumentSyncClient({
			serverUrl: SERVER_URL,
			path: CARDS_PATH,
			fetch: authedFetch
		});
		const client = syncClient;
		const { documents } = await client.list();
		const deleted = documents.filter((document) => document.deletedAt !== null).slice(0, 20);
		return Promise.all(deleted.map(async (document) => {
			const name = (await client.snapshot(document.id, document.revision - 1))?.fields.find((field) => field.key === "/name")?.value;
			return {
				id: document.id,
				name: typeof name === "string" ? name : document.id,
				deletedAt: document.deletedAt
			};
		}));
	}
	async function requestCardSynchronization() {
		if (userId.value === "local") return;
		try {
			await useAiriCardStore(pinia).synchronizeCards();
		} catch (error) {
			console.error("[character-card-sync] Failed to request synchronization:", errorMessageFrom(error));
		}
	}
	watchSyncTriggers(requestCardSynchronization, {
		sources: [
			userId,
			cloudSyncEnabled,
			() => authStore.isSessionVerified
		],
		changes: cards
	});
	/**
	* Runs in the leader at the end of `initialize` and before each card sync run.
	* Sync can run before `initialize`, and an unmigrated card sends `ReLU` as a name edit.
	* A second call changes nothing.
	*/
	async function migratePreIruCard() {
		const description = cards.value.get("default")?.description ?? "";
		const builtInDescription = preIruBuiltInDescriptionHashes.has(await sha256Hex(description));
		const card = toRaw(cards.value.get("default"));
		if (!card) return;
		const renamed = card.name === "ReLU";
		const describedBuiltIn = builtInDescription && (card.description ?? "") === description;
		if (!renamed && !describedBuiltIn) return;
		cards.value.set("default", {
			...card,
			name: renamed ? builtInCard.value.name : card.name,
			description: describedBuiltIn ? builtInCard.value.description : card.description
		});
	}
	/** Applies the initial card while preserving setup context when no auth work is pending. */
	async function initialize() {
		if (pendingAuthenticationSetup) await pendingAuthenticationSetup;
		if (initialized) return;
		initialized = true;
		const legacyDisplayModelIds = /* @__PURE__ */ new Map();
		for (const [id, card] of cards.value) {
			const legacyDisplayModelId = legacyDisplayModelIdOf(toRaw(card));
			if (legacyDisplayModelId && (id !== "default" || legacyDisplayModelId !== BUILT_IN_DISPLAY_MODEL_ID)) legacyDisplayModelIds.set(id, legacyDisplayModelId);
			const normalizedCard = newAiriCard(toRaw(card));
			cards.value.set(id, normalizedCard);
		}
		for (const [id, displayModelId] of legacyDisplayModelIds) await setCharacterDefaultAvatarModelFromDisplayModel(id, displayModelId);
		if (!cards.value.has("default")) cards.value.set("default", structuredClone(toRaw(builtInCard.value)));
		if (!cards.value.has(activeCardId.value)) activeCardId.value = "default";
		persistActiveCardId(activeCardId.value);
		const defaultCard = toRaw(cards.value.get("default"));
		if (defaultCard && defaultCard.extensions.airi.avatarModels.length === 0) cards.value.set("default", {
			...defaultCard,
			extensions: {
				...defaultCard.extensions,
				airi: {
					...defaultCard.extensions.airi,
					defaultAvatarModelId: builtInCard.value.extensions.airi.defaultAvatarModelId,
					avatarModels: structuredClone(toRaw(builtInCard.value.extensions.airi.avatarModels))
				}
			}
		});
		const legacyStageModelId = globalThis.localStorage?.getItem(LEGACY_STAGE_MODEL_STORAGE_KEY);
		if (legacyStageModelId) {
			const card = toRaw(cards.value.get(activeCardId.value));
			const cardDefaultAvatarModelId = card?.extensions.airi.defaultAvatarModelId;
			const cardDisplayModelId = card?.extensions.airi.avatarModels.find((model) => model.id === cardDefaultAvatarModelId)?.displayModelId;
			if (legacyStageModelId !== BUILT_IN_DISPLAY_MODEL_ID && (!cardDisplayModelId || cardDisplayModelId === BUILT_IN_DISPLAY_MODEL_ID)) await setCharacterDefaultAvatarModelFromDisplayModel(activeCardId.value, legacyStageModelId);
			localStorage.removeItem(LEGACY_STAGE_MODEL_STORAGE_KEY);
		}
		if (!activeAvatarModels.value.some((model) => model.id === selectedAvatarModelId.value)) selectedAvatarModelId.value = resolveDefaultAvatarModelId();
		await applyActiveCardSettings();
		await migratePreIruCard();
		ready.value = true;
	}
	/**
	* Selects a card and applies its module settings in the synchronization
	* leader. Replicated state snapshots never invoke this command.
	*/
	async function activateCard(id) {
		await pendingAuthenticationSetup;
		if (!cards.value.has(id)) return false;
		activeCardId.value = id;
		persistActiveCardId(id);
		selectedAvatarModelId.value = resolveDefaultAvatarModelId();
		await applyActiveCardSettings();
		return true;
	}
	async function selectAvatarModel(id) {
		if (id && !activeAvatarModels.value.some((model) => model.id === id)) return false;
		selectedAvatarModelId.value = id;
		await applyActiveAvatarModel();
		return true;
	}
	async function applyActiveAvatarModel() {
		useSettingsStageModel(pinia).stageModelSelected = selectedAvatarModel.value?.displayModelId ?? "";
		await loadActiveLive2DModelControls();
	}
	async function loadActiveLive2DModelControls() {
		const generation = ++live2DControlLoadGeneration;
		activeLive2DModelControls.value = emptyLive2DModelControls;
		const avatarModel = selectedAvatarModel.value;
		if (avatarModel?.type !== "live2d") return;
		try {
			const displayModel = await displayModels.getDisplayModel(avatarModel.displayModelId);
			if (!displayModel || generation !== live2DControlLoadGeneration) return;
			let archive;
			if (displayModel.type === "file") archive = displayModel.file;
			else {
				const response = await fetch(displayModel.url);
				if (!response.ok) throw new Error(`Failed to load the Live2D archive (${response.status} ${response.statusText}).`);
				archive = await response.blob();
			}
			const controls = await inspectLive2DModelControls(archive);
			if (generation === live2DControlLoadGeneration) activeLive2DModelControls.value = controls;
		} catch (error) {
			if (generation === live2DControlLoadGeneration) console.warn("[AiriCard] Failed to inspect Live2D controls.", errorMessageFrom(error));
		}
	}
	/** Resolve the named character without changing the character selected by any window. */
	function getModules(characterId) {
		const card = cards.value.get(characterId);
		if (!card) throw new Error("The session character is unavailable");
		const defaults = moduleDefaults.value;
		if (!defaults) throw new Error("Character defaults are not initialized");
		return resolveModules(card.extensions.airi.modules, defaults);
	}
	function resolveModules(modules, defaults) {
		const speechSelection = resolveModuleSelection(modules.speech, defaults.speech);
		const resolved = {
			consciousness: resolveModuleSelection(modules.consciousness, defaults.consciousness),
			vision: resolveModuleSelection(modules.vision, defaults.vision),
			speech: {
				...speechSelection,
				voice_id: modules.speech.voice_id || (speechSelection.provider === defaults.speech.provider && speechSelection.model === defaults.speech.model ? defaults.speech.voice_id : "")
			}
		};
		const providers = useProviderConfigStore(pinia).providers;
		for (const module of [
			"consciousness",
			"vision",
			"speech"
		]) {
			const provider = providers[resolved[module].provider];
			if (provider?.configuredBy === "authentication" && provider.status === "unconfigured") {
				resolved[module].provider = module === "speech" ? "speech-noop" : "";
				resolved[module].model = "";
				if (module === "speech") resolved.speech.voice_id = "";
			}
		}
		return resolved;
	}
	/**
	* The module selections of every character, resolved against the defaults, by character id.
	* A chat session resolves its own character through `getModules`, so a provider can be in use without the active card.
	* The settings home reads it to find the providers in use, and the characters that cannot speak.
	*/
	const characterModules = computed(() => {
		const defaults = moduleDefaults.value;
		if (!defaults) return emptyCharacterModules;
		return new Map([...cards.value].map(([id, card]) => [id, resolveModules(card.extensions.airi.modules, defaults)]));
	});
	function getSystemPrompt(characterId) {
		if (characterId === activeCardId.value) return resolveSystemPrompt(cards.value.get(characterId), enabledLive2DExpressions.value, enabledLive2DMotions.value);
		return resolveSystemPrompt(cards.value.get(characterId), emptyLive2DExpressions, emptyLive2DMotions);
	}
	async function applyActiveCardSettings(newCard = activeCard.value) {
		rememberInheritedSettings();
		appliedModules = void 0;
		const artistry = useArtistryStore(pinia);
		artistry.resetToGlobal();
		if (!newCard) return;
		const extension = resolveAiriExtension(newCard);
		if (!extension) return;
		const defaults = moduleDefaults.value;
		if (!defaults) return;
		const modules = extension.modules;
		await writeRuntimeModules(resolveModules(modules, defaults));
		appliedModules = modules;
		followInheritedSettings();
		await applyActiveAvatarModel();
		if (extension.modules?.artistry) {
			const selection = resolveModuleSelection({
				provider: extension.modules.artistry.provider ?? "",
				model: extension.modules.artistry.model ?? ""
			}, {
				provider: artistry.globalProvider,
				model: artistry.globalModel
			});
			artistry.activeProvider = selection.provider;
			artistry.activeModel = selection.model;
			if (selection.provider !== artistry.globalProvider) artistry.providerOptions = void 0;
			if (extension.modules.artistry.promptPrefix) artistry.defaultPromptPrefix = extension.modules.artistry.promptPrefix;
			if (extension.modules.artistry.options) artistry.providerOptions = extension.modules.artistry.options;
		}
	}
	function resetState() {
		initialized = false;
		ready.value = false;
		appliedModules = void 0;
		moduleDefaults.reset();
		cards.reset();
		activeCardId.value = "default";
		selectedAvatarModelId.value = void 0;
		clearPersistedActiveCardId();
	}
	return {
		cards,
		moduleDefaults,
		characterModules,
		activeCard,
		activeCardId,
		builtInCard,
		syncedCardFields,
		refusedCardIds,
		cardSyncStates,
		cloudSyncEnabled,
		applySynchronizedCards,
		synchronizeCards,
		ready,
		selectedAvatarModel,
		selectedAvatarModelId,
		activeLive2DModelControls,
		addCard,
		removeCard,
		updateCard,
		restoreCardVersion,
		restoreDeletedCard,
		cardHistory,
		deletedCards,
		updateActiveCardConsciousness,
		setActiveCardDefaultAvatarModel,
		removeDeletedAvatarModels,
		updateActiveCardSpeech,
		updateActiveCardVision,
		selectActiveCardVisionProvider,
		getCard,
		getModules,
		getSystemPrompt,
		resetState,
		selectAvatarModel,
		updateLive2DControlPolicy,
		initialize,
		activateCard,
		configureForAuthentication,
		clearProviderSelections,
		clearUnavailableProviderSelections,
		currentModels: computed(() => {
			const { consciousness, speech, vision } = useRuntimeModuleStores();
			return {
				consciousness: {
					provider: consciousness.activeProvider,
					model: consciousness.activeModel
				},
				vision: {
					provider: vision.activeProvider,
					model: vision.activeModel
				},
				speech: {
					provider: speech.activeSpeechProvider,
					model: speech.activeSpeechModel,
					voice_id: speech.activeSpeechVoiceId
				},
				activeBackgroundId: activeCard.value?.extensions?.airi?.modules?.activeBackgroundId
			};
		}),
		systemPrompt: computed(() => resolveSystemPrompt(activeCard.value, enabledLive2DExpressions.value, enabledLive2DMotions.value))
	};
}, { synced: {
	actions: [
		"activateCard",
		"addCard",
		"initialize",
		"configureForAuthentication",
		"clearProviderSelections",
		"clearUnavailableProviderSelections",
		"removeCard",
		"selectAvatarModel",
		"updateActiveCardConsciousness",
		"setActiveCardDefaultAvatarModel",
		"removeDeletedAvatarModels",
		"updateActiveCardSpeech",
		"updateActiveCardVision",
		"selectActiveCardVisionProvider",
		"updateCard",
		"restoreCardVersion",
		"restoreDeletedCard",
		"synchronizeCards",
		"updateLive2DControlPolicy"
	],
	state: true
} });

export { CARDS_PATH, SYNC_STATE_NAME, builtInDescriptions, preIruBuiltInDescriptionHashes, sha256Hex, synchronizedCardSchema, BUILT_IN_DISPLAY_MODEL_ID, LEGACY_STAGE_MODEL_STORAGE_KEY, ACTIVE_CARD_ID_STORAGE_KEY, emptyAvatarModels, emptyLive2DExpressions, emptyLive2DMotions, emptyLive2DModelControls, emptyCharacterModules, legacyDisplayModelIdOf, resolveSystemPrompt, readPersistedActiveCardId, persistActiveCardId, clearPersistedActiveCardId, useAiriCardStore };
