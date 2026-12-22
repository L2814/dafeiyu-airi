/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref, toRaw, watch, onScopeDispose } from "vue";
import { refManualReset } from "@vueuse/shared";
import { storeToRefs, defineStore } from "pinia";
import { errorMessageFrom } from "@moeru/std";
import { streamTranscription as streamTranscription$1 } from "../../libs/providers/stream-transcription/index";
import { Pcm16Encoder } from "../../../../audio/dist/encoding/pcm-stream";
import { streamWebSpeechAPITranscription, executeSherpawStream, SHERPAW_TRANSCRIPTION_PROVIDER_ID } from "../../../../provider-inference/dist/index";
import { object, string, array } from "zod";
import { requestURL, requestHeaders, responseJSON, responseCatch } from "@xsai/shared";
import { trim, record } from "valibot";
import { useLocalStorageManualReset } from "../../../../stage-shared/src/composables/use-local-storage-manual-reset/index";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { useAudioContext } from "../audio";
import { toMediaStream } from "../../../../audio/dist/browser/media-stream";
import { encodeWav } from "../../../../audio/dist/encoding/media-file";
import { APPLE_SPEECH_TRANSCRIPTION_PROVIDER_ID, executeAppleSpeechStream } from "../../libs/providers/providers/apple-speech/index";
import { throwIfAborted } from "../../libs/inference/protocol";
import { OFFICIAL_TRANSCRIPTION_PROVIDER_ID } from "../../libs/providers/providers/official/constants";
import { useProviderConfigStore } from "../providers/config";
import { useProviderStore } from "../providers/provider";
import { useAnalytics } from "../../composables/use-analytics";
import { createHearingTranscriber } from "../../libs/audio/hearing-transcriber";

var generateTranscription = async (options) => {
	const body = new FormData();
	body.append("model", options.model);
	body.append("file", options.file, options.fileName);
	body.append("response_format", options.responseFormat ?? "json");
	if (options.responseFormat === "verbose_json") body.append("timestamp_granularities[]", options.timestampGranularities ?? "segment");
	if (options.language != null) body.append("language", options.language);
	if (options.prompt != null) body.append("prompt", options.prompt);
	if (options.temperature != null) body.append("temperature", options.temperature);
	return (options.fetch ?? globalThis.fetch)(requestURL("audio/transcriptions", options.baseURL), {
		body,
		headers: requestHeaders(options.headers, options.apiKey),
		method: "POST",
		signal: options.abortSignal
	}).then(responseCatch).then(responseJSON);
};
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
/**
* Normalizes transcription failures into bounded analytics error codes.
*/
function transcriptionAnalyticsErrorCode(err) {
	if (err instanceof DOMException) {
		if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") return "permission_denied";
		if (err.name === "NotFoundError" || err.name === "NotReadableError") return "device_unavailable";
	}
	const message = (errorMessageFrom(err) ?? "").toLowerCase();
	if (message.includes("permission") || message.includes("notallowed")) return "permission_denied";
	if (message.includes("microphone") || message.includes("audio track") || message.includes("device")) return "device_unavailable";
	if (message.includes("file input") || message.includes("compatible input")) return "input_unavailable";
	return message ? "provider_error" : "unknown";
}
var CONFIDENCE_THRESHOLD_DISABLED = -3;
function filterTranscriptionByConfidence(segments, threshold) {
	if (!segments.some((s) => s?.avg_logprob != null && s?.text != null)) return "";
	return segments.filter((s) => (s?.avg_logprob ?? -Infinity) >= threshold).map((s) => s?.text ?? "").join("").trim();
}
/**
* Reads a string field from an unknown response object.
*/
function stringField(value, key, options = {}) {
	if (!value || typeof value !== "object") return "";
	const field = value[key];
	if (typeof field !== "string") return "";
	return options.trim === false ? field : field.trim();
}
/**
* Reads a nested object field from an unknown response object.
*/
function objectField(value, key) {
	if (!value || typeof value !== "object") return void 0;
	const field = value[key];
	return field && typeof field === "object" ? field : void 0;
}
/**
* Normalizes generated transcription text from OpenAI-compatible response variants.
*
* Before:
* - `{ result: { text: "你好" } }`
* - `{ segments: [{ text: "你" }, { text: "好" }] }`
*
* After:
* - `"你好"`
*/
function normalizeGeneratedTranscriptionText(response) {
	const directText = stringField(response, "text");
	if (directText) return directText;
	for (const envelopeKey of [
		"result",
		"data",
		"output"
	]) {
		const nestedText = stringField(objectField(response, envelopeKey), "text");
		if (nestedText) return nestedText;
	}
	const segments = objectField(response, "segments") ?? (response && typeof response === "object" ? response.segments : void 0);
	if (Array.isArray(segments)) {
		const text = segments.map((segment) => stringField(segment, "text", { trim: false })).join("").trim();
		if (text) return text;
	}
	return "";
}
/**
* Builds a compact diagnostic summary for an empty transcription response.
*/
function describeEmptyTranscriptionResponse(response) {
	if (!response || typeof response !== "object") return `response=${String(response)}`;
	const keys = Object.keys(response);
	const nestedKeys = keys.map((key) => {
		const nested = objectField(response, key);
		return nested ? `${key}.{${Object.keys(nested).join(",")}}` : "";
	}).filter(Boolean);
	return [`keys=${keys.join(",") || "(none)"}`, ...nestedKeys.length ? [`nested=${nestedKeys.join(";")}`] : []].join(" ");
}
/**
* Resolves the upload filename for transcription requests.
*
* Use when:
* - OpenAI-compatible providers infer audio format from multipart filenames.
*
* Expects:
* - `file.name` may carry the recorder-generated extension.
*
* Returns:
* - A stable filename with an audio extension.
*/
function resolveTranscriptionFileName(file, explicitFileName) {
	const explicit = explicitFileName?.trim();
	if (explicit) return explicit;
	const fileName = file.name.trim();
	if (fileName) return fileName;
	return "recording.wav";
}
var STREAM_TRANSCRIPTION_EXECUTORS = {
	"aliyun-nls-transcription": streamTranscription$1,
	[SHERPAW_TRANSCRIPTION_PROVIDER_ID]: executeSherpawStream,
	[APPLE_SPEECH_TRANSCRIPTION_PROVIDER_ID]: executeAppleSpeechStream,
	[OFFICIAL_TRANSCRIPTION_PROVIDER_ID]: streamTranscription$1
};
function resolveStreamTranscriptionExecutor(providerId) {
	return STREAM_TRANSCRIPTION_EXECUTORS[providerId];
}
/**
* Resolves the setup error for the selected transcription provider.
*
* Use when:
* - A speech pipeline entry point needs to fail before provider instantiation.
* - User-facing diagnostics should explain the missing Hearing selection.
*
* Expects:
* - `providerId` is the current `settings/hearing/active-provider` value.
*
* Returns:
* - A setup error when no provider is selected, otherwise `undefined`.
*/
function resolveActiveTranscriptionProviderError(providerId) {
	if (providerId) return void 0;
	return "No active transcription provider selected. Select a provider in Settings > Hearing.";
}
/**
* Resolves the transcription model from Hearing state with provider config fallback.
*
* Use when:
* - OpenAI-compatible transcription stores the model in provider settings.
* - The Hearing module has not yet synchronized that model into its active model state.
*
* Expects:
* - `activeModel` is the current Hearing model value.
* - `providerConfig.model` may contain a provider-scoped model name.
*
* Returns:
* - The explicit Hearing model first, then the provider config model, otherwise an empty string.
*/
function resolveActiveTranscriptionModel(activeModel, providerConfig) {
	const modelFromHearing = activeModel.trim();
	if (modelFromHearing) return modelFromHearing;
	return typeof providerConfig?.model === "string" ? providerConfig.model.trim() : "";
}
/**
* Resolves extra transcription request options from provider config and UI locale.
*
* Use when:
* - Short ASR recordings need a language hint to avoid multilingual auto-detection drift.
* - Provider-specific transcription prompts are configured outside the Hearing active model field.
*
* Expects:
* - `uiLocale` uses a BCP-47-like language tag such as `zh-Hans` or `en-US`.
*
* Returns:
* - OpenAI-compatible transcription options that can be merged into the provider request.
*/
function resolveTranscriptionProviderOptions(providerConfig, uiLocale = globalThis.navigator?.language ?? "") {
	const configuredLanguage = typeof providerConfig?.language === "string" ? providerConfig.language.trim() : "";
	const localeLanguage = uiLocale.split(/[-_]/)[0]?.trim().toLowerCase() ?? "";
	const language = configuredLanguage || localeLanguage;
	const prompt = typeof providerConfig?.prompt === "string" ? providerConfig.prompt.trim() : "";
	return {
		...language ? { language } : {},
		...prompt ? { prompt } : {}
	};
}
/**
* Tells if a mode keeps the microphone open and runs voice activity detection.
* The microphone settings store and `useVoiceListening` both read this, so they open and close the microphone together.
*/
function listensContinuously(mode) {
	switch (mode) {
		case "always-on":
		case "wake-word": return true;
		case "push-to-talk": return false;
	}
}
/**
* Tells if speech that voice activity detection finds starts an input without a wake word.
* The voice store reads this on every window, so a mode change applies without restarting the listener.
* Wake word detection runs in every mode that {@link listensContinuously}. A wake always starts an input for its character.
*/
function startsInputOnSpeech(mode) {
	return mode === "always-on";
}
var useHearingStore = defineStore("hearing-store", () => {
	const providersStore = useProviderStore();
	const providerStore = useProviderConfigStore();
	const { allAudioTranscriptionProvidersMetadata } = storeToRefs(providersStore);
	const { trackMicrophonePermissionDenied, trackSttFailed, trackSttSucceeded, trackVoiceInputStarted } = useAnalytics();
	const persistenceOptions = { listenToStorageChanges: false };
	const enabled = useLocalStorageManualReset("settings/hearing/enabled", true, persistenceOptions);
	let recognition = new AbortController();
	watch(enabled, (value) => {
		if (value) recognition = new AbortController();
		else recognition.abort(new DOMException("Hearing is disabled", "AbortError"));
	}, {
		immediate: true,
		flush: "sync"
	});
	onScopeDispose(() => recognition.abort());
	const activeTranscriptionProvider = useLocalStorageManualReset("settings/hearing/active-provider", "", persistenceOptions);
	const activeTranscriptionModel = useLocalStorageManualReset("settings/hearing/active-model", "", persistenceOptions);
	const activeCustomModelName = useLocalStorageManualReset("settings/hearing/active-custom-model", "", persistenceOptions);
	const transcriptionModelSearchQuery = refManualReset("");
	const inputMode = useLocalStorageManualReset("settings/hearing/input-mode", "always-on", persistenceOptions);
	const autoSendEnabled = useLocalStorageManualReset("settings/hearing/auto-send-enabled", true, persistenceOptions);
	const autoSendDelay = useLocalStorageManualReset("settings/hearing/auto-send-delay", 2e3, persistenceOptions);
	const confidenceThreshold = useLocalStorageManualReset("settings/hearing/confidence-threshold", -3, persistenceOptions);
	const rephraseEnabled = useLocalStorageManualReset("settings/hearing/rephrase-enabled", true, persistenceOptions);
	const endJudgeEnabled = useLocalStorageManualReset("settings/hearing/end-judge-enabled", true, persistenceOptions);
	const speakerRecognitionEnabled = useLocalStorageManualReset("settings/hearing/speaker-recognition-enabled", false, persistenceOptions);
	const rephraseProvider = useLocalStorageManualReset("settings/hearing/rephrase-provider", "", persistenceOptions);
	const rephraseModel = useLocalStorageManualReset("settings/hearing/rephrase-model", "", persistenceOptions);
	const verboseJsonNotSupported = ref(false);
	watch(activeTranscriptionProvider, () => {
		verboseJsonNotSupported.value = false;
	});
	const availableProvidersMetadata = computed(() => allAudioTranscriptionProvidersMetadata.value);
	const supportsModelListing = computed(() => {
		return providersStore.supportsModelListing(activeTranscriptionProvider.value);
	});
	const providerModels = computed(() => {
		return providersStore.getModelsForProvider(activeTranscriptionProvider.value);
	});
	const isLoadingActiveProviderModels = computed(() => {
		return providersStore.isLoadingModels[activeTranscriptionProvider.value] || false;
	});
	const activeProviderModelError = computed(() => {
		return providersStore.modelLoadError[activeTranscriptionProvider.value] || null;
	});
	async function loadModelsForProvider(provider) {
		if (providersStore.findProviderDefinition(provider)?.requiresCredentials === false) await providersStore.initializeProvider(provider);
		if (providersStore.supportsModelListing(provider)) await providersStore.fetchModelsForProvider(provider);
	}
	async function getModelsForProvider(provider) {
		if (providersStore.supportsModelListing(provider)) return providersStore.getModelsForProvider(provider);
		return [];
	}
	const configured = computed(() => {
		if (!enabled.value || !activeTranscriptionProvider.value) return false;
		if (activeTranscriptionProvider.value === "browser-web-speech-api") return true;
		let hasProviderModel = false;
		if (activeTranscriptionProvider.value === "openai-compatible-audio-transcription") hasProviderModel = !!providerStore.getProviderConfig(activeTranscriptionProvider.value)?.model;
		return !!activeTranscriptionModel.value || hasProviderModel;
	});
	function resetState() {
		enabled.reset();
		activeTranscriptionProvider.reset();
		activeTranscriptionModel.reset();
		activeCustomModelName.reset();
		transcriptionModelSearchQuery.reset();
		inputMode.reset();
		autoSendEnabled.reset();
		autoSendDelay.reset();
		confidenceThreshold.reset();
		rephraseEnabled.reset();
		endJudgeEnabled.reset();
		speakerRecognitionEnabled.reset();
		rephraseProvider.reset();
		rephraseModel.reset();
	}
	/** Clears a selection whose provider settings were removed. Other hearing preferences stay unchanged. */
	async function clearUnavailableProviderSelection() {
		if (!activeTranscriptionProvider.value || providersStore.isProviderAvailableWithoutConfiguration(activeTranscriptionProvider.value)) return;
		activeTranscriptionProvider.value = "";
		activeTranscriptionModel.value = "";
		activeCustomModelName.value = "";
		transcriptionModelSearchQuery.value = "";
	}
	async function transcription(providerId, provider, model, input, format, options) {
		const signal = AbortSignal.any([recognition.signal, ...options?.signal ? [options.signal] : []]);
		signal.throwIfAborted();
		const normalizedInput = input instanceof File ? { file: input } : input ?? {};
		const features = providersStore.getTranscriptionFeatures(providerId);
		const streamExecutor = resolveStreamTranscriptionExecutor(providerId);
		const sttStartedAt = performance.now();
		trackVoiceInputStarted({ stt_provider_id: providerId });
		function emitSucceeded(charCount, stream) {
			trackSttSucceeded({
				provider: providerId,
				latency_ms: Math.round(performance.now() - sttStartedAt),
				char_count: charCount,
				stream
			});
		}
		function emitFailed(err) {
			const errorCode = transcriptionAnalyticsErrorCode(err);
			trackSttFailed({
				provider: providerId,
				error_code: errorCode
			});
			if (errorCode === "permission_denied") trackMicrophonePermissionDenied({
				stt_provider_id: providerId,
				error_code: errorCode
			});
		}
		try {
			if (features.supportsStreamOutput && streamExecutor) {
				const request = {
					...provider.transcription(model, options?.providerOptions),
					abortSignal: signal
				};
				if (providerId === "sherpaw-transcription" && normalizedInput.file && !normalizedInput.inputAudioStream) throw new Error("Sherpaw requires live microphone input. Recorded file input is not supported.");
				if (features.supportsStreamInput && normalizedInput.inputAudioStream) {
					const streamResult = streamExecutor({
						...request,
						inputAudioStream: normalizedInput.inputAudioStream
					});
					emitSucceeded(0, true);
					return {
						mode: "stream",
						...streamResult
					};
				}
				if (!features.supportsStreamInput && normalizedInput.file) {
					const streamResult = streamExecutor({
						...request,
						file: normalizedInput.file
					});
					emitSucceeded(0, true);
					return {
						mode: "stream",
						...streamResult
					};
				}
				if (features.supportsStreamInput && !normalizedInput.inputAudioStream && normalizedInput.file) {
					const streamResult = streamExecutor({
						...request,
						file: normalizedInput.file
					});
					emitSucceeded(0, true);
					return {
						mode: "stream",
						...streamResult
					};
				}
				if (!features.supportsGenerate || !normalizedInput.file) throw new Error("No compatible input provided for streaming transcription.");
			}
			if (!normalizedInput.file) throw new Error("File input is required for transcription.");
			const threshold = options?.confidenceThreshold ?? confidenceThreshold.value;
			const useVerboseJson = !format && threshold > -3;
			const response = await generateTranscription({
				...provider.transcription(model, options?.providerOptions),
				abortSignal: signal,
				file: normalizedInput.file,
				fileName: resolveTranscriptionFileName(normalizedInput.file, normalizedInput.fileName),
				responseFormat: useVerboseJson ? "verbose_json" : format
			});
			signal.throwIfAborted();
			if (useVerboseJson) {
				if (response.segments) {
					verboseJsonNotSupported.value = false;
					const filteredText = filterTranscriptionByConfidence(response.segments, threshold);
					emitSucceeded(filteredText.length, false);
					return {
						mode: "generate",
						...response,
						text: filteredText
					};
				} else {
					verboseJsonNotSupported.value = true;
					console.warn("[Hearing] Confidence filter is enabled but the provider did not return verbose_json segments. Filtering has no effect.");
				}
			}
			const fallbackText = normalizeGeneratedTranscriptionText(response);
			emitSucceeded(fallbackText.length, false);
			return {
				mode: "generate",
				...response,
				text: fallbackText
			};
		} catch (err) {
			emitFailed(err);
			throw err;
		}
	}
	/** Freezes Hearing settings for one request. The controller supplies media and owns cancellation. */
	function createTranscriber(providerId = activeTranscriptionProvider.value, trace = {}) {
		const recognitionSignal = recognition.signal;
		recognitionSignal.throwIfAborted();
		const config = structuredClone(toRaw(providerStore.getProviderConfig(providerId) ?? {}));
		const model = resolveActiveTranscriptionModel(activeTranscriptionModel.value, config);
		const threshold = confidenceThreshold.value;
		const providerOptions = resolveTranscriptionProviderOptions(config);
		const features = providersStore.getTranscriptionFeatures(providerId);
		const definition = providersStore.getProviderDefinition(providerId);
		let upload = "file";
		if (providerId === "browser-web-speech-api") upload = "media-stream";
		else if (providerId === "sherpaw-transcription" || features.supportsStreamInput) upload = "pcm";
		const transcriber = createHearingTranscriber(async (audio, signal) => {
			const setupError = resolveActiveTranscriptionProviderError(providerId);
			if (setupError) throw new Error(setupError);
			if (upload === "media-stream") {
				const media = toMediaStream(audio, useAudioContext().audioContext, signal);
				const result = streamWebSpeechAPITranscription(media.media, {
					...providerOptions,
					continuous: true,
					interimResults: true,
					abortSignal: signal
				});
				media.done.then(() => result.recognition?.stop(), () => {});
				return {
					mode: "stream",
					...result
				};
			}
			const provider = await definition.createProvider(config);
			let disposal;
			const dispose = () => {
				disposal ??= Promise.resolve().then(async () => {
					signal.removeEventListener("abort", abort);
					if ("dispose" in provider && typeof provider.dispose === "function") await provider.dispose();
				});
				return disposal;
			};
			function abort() {
				dispose().catch((error) => console.error("Failed to dispose transcription provider", error));
			}
			signal.addEventListener("abort", abort, { once: true });
			if (signal.aborted) {
				await dispose();
				signal.throwIfAborted();
			}
			if (!("transcription" in provider) || !provider.transcription) {
				await dispose();
				throw new Error("Provider does not support transcription");
			}
			const input = upload === "pcm" ? { inputAudioStream: new Pcm16Encoder(audio, {
				sampleRate: 16e3,
				signal
			}).stream } : new File([await encodeWav(audio, {
				sampleRate: 16e3,
				channels: 1
			}, signal)], "recording.wav", { type: "audio/wav" });
			try {
				const result = await transcription(providerId, provider, model, input, void 0, {
					signal,
					confidenceThreshold: threshold,
					providerOptions
				});
				if (result.mode === "stream") result.text.then(dispose, dispose).catch((error) => console.error("Failed to dispose transcription provider", error));
				else await dispose();
				return result;
			} catch (error) {
				await dispose();
				throw error;
			}
		}, trace);
		return { transcribe: (request) => transcriber.transcribe({
			...request,
			signal: AbortSignal.any([request.signal, recognitionSignal])
		}) };
	}
	return {
		enabled,
		activeTranscriptionProvider,
		activeTranscriptionModel,
		availableProvidersMetadata,
		activeCustomModelName,
		transcriptionModelSearchQuery,
		inputMode,
		autoSendEnabled,
		autoSendDelay,
		confidenceThreshold,
		rephraseEnabled,
		endJudgeEnabled,
		speakerRecognitionEnabled,
		rephraseProvider,
		rephraseModel,
		verboseJsonNotSupported,
		supportsModelListing,
		providerModels,
		isLoadingActiveProviderModels,
		activeProviderModelError,
		configured,
		transcription,
		createTranscriber,
		loadModelsForProvider,
		getModelsForProvider,
		clearUnavailableProviderSelection,
		resetState
	};
}, { synced: {
	actions: ["clearUnavailableProviderSelection"],
	state: true
} });

export { transcriptionAnalyticsErrorCode, CONFIDENCE_THRESHOLD_DISABLED, filterTranscriptionByConfidence, stringField, objectField, normalizeGeneratedTranscriptionText, describeEmptyTranscriptionResponse, resolveTranscriptionFileName, STREAM_TRANSCRIPTION_EXECUTORS, resolveStreamTranscriptionExecutor, resolveActiveTranscriptionProviderError, resolveActiveTranscriptionModel, resolveTranscriptionProviderOptions, listensContinuously, startsInputOnSpeech, useHearingStore };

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
