/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref, toRaw, watch, onScopeDispose } from "vue";
import { useIntervalFn } from "@vueuse/shared";
import { useAsyncState, computedAsync } from "@vueuse/core";
import { defineStore, getActivePinia } from "pinia";
import { errorMessageFrom } from "@moeru/std";
import { listProviders } from "../../libs/providers/providers/registry";
import { isModelProvider, getValidatorsOfProvider, validateProvider, withReasoning, getProviderValidationIntervalMs, CHAT_COMPLETIONS_VALIDATOR_ID, getGenerationProvider } from "../../../../provider-inference/dist/index";
import { listModels } from "@xsai/model";
import { object, string, array } from "zod";
import { trim, record } from "valibot";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { isCustomProvidersDisabled } from "../../../../stage-shared/src/env-vars";
import { useStoreI18n } from "../../libs/i18n/fallback";
import { useAuthStore } from "../auth";
import { getSchemaDefault } from "../../libs/zod/index";
import { selectProviderMetadata, selectProvidersMetadata } from "../../libs/providers/metadata";
import { useProviderConfigStore } from "./config";
import { normalizeProviderConfigDefaults } from "./config-defaults";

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
* @typedef {import("../../../../agents/src/index").State} State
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
* @typedef {import("../../../../agents/src/index").State} State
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
* @typedef {import("../../../../agents/src/index").State} State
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
* @typedef {import("../../../../agents/src/index").State} State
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
* @typedef {import("../../../../agents/src/index").State} State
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
/** Stable fallback for reactive consumers when a provider has no cached catalog. */
var emptyProviderModels = [];
Object.freeze(emptyProviderModels);
var useProviderStateStore = defineStore("provider-state", () => {
	return {
		runtime: ref({}),
		availabilityOverrides: ref({}),
		simulatedValidationFailures: ref([])
	};
}, { synced: { state: true } });
/**
* Owns executable provider instances and inference-specific runtime state.
*
* Provider definitions remain in the static registry. Serializable provider
* configuration remains in {@link useProviderConfigStore}.
*/
var useProviderStore = defineStore("provider", () => {
	const pinia = getActivePinia();
	const authStore = useAuthStore();
	const providerConfigStore = useProviderConfigStore();
	const providerStateStore = useProviderStateStore();
	const providerCredentials = computed(() => providerConfigStore.configs);
	const addedProviders = computed(() => providerConfigStore.addedProviders);
	const providerInstanceCache = /* @__PURE__ */ new Map();
	const previousCredentialHashes = /* @__PURE__ */ new Map();
	const { t } = useStoreI18n();
	const VISION_PROVIDER_ID_PREFIX = "vision-";
	function getProviderDefinitionId(providerId) {
		const configuredProvider = providerConfigStore.providers[providerId];
		if (configuredProvider) return configuredProvider.definitionId;
		if (providerId.startsWith(VISION_PROVIDER_ID_PREFIX)) return providerId.slice(7);
		return providerId;
	}
	const definedProviders = listProviders();
	const providerDefinitions = Object.fromEntries(definedProviders.map((definition) => [definition.id, definition]));
	const catalogOwner = computed(() => JSON.stringify([
		authStore.isAuthenticated,
		authStore.session?.id,
		authStore.user?.id
	]));
	const voiceCatalogOwners = computed(() => Object.fromEntries(definedProviders.filter((definition) => definition.configuredBy === "authentication").map((definition) => [definition.id, catalogOwner.value])));
	const providerValidationIntervalMsById = /* @__PURE__ */ new Map();
	const providerMetadataState = useAsyncState(async () => {
		const metadata = await selectProvidersMetadata(definedProviders, t);
		await Promise.all(definedProviders.map(async (definition) => {
			const intervalMs = await getProviderValidationIntervalMs({
				definition,
				contextOptions: { t }
			});
			if (!intervalMs || intervalMs <= 0) return;
			providerValidationIntervalMsById.set(definition.id, intervalMs);
			providerValidationIntervalMsById.set(`${VISION_PROVIDER_ID_PREFIX}${definition.id}`, intervalMs);
		}));
		await Promise.all(definedProviders.filter((definition) => metadata[definition.id]?.category === "chat").map(async (definition) => {
			const id = `${VISION_PROVIDER_ID_PREFIX}${definition.id}`;
			metadata[id] = await selectProviderMetadata(definition, t, {
				id,
				to: `/settings/providers/vision/${definition.id}`,
				category: "vision",
				tasks: Array.from(/* @__PURE__ */ new Set([
					...definition.tasks,
					"vision",
					"image-understanding"
				]))
			});
		}));
		return metadata;
	}, {});
	const providerMetadata = providerMetadataState.state;
	async function waitForProviderMetadata() {
		await providerMetadataState;
		if (providerMetadataState.error.value) throw providerMetadataState.error.value;
	}
	const providerRuntimeState = computed({
		get: () => providerStateStore.runtime,
		set: (value) => providerStateStore.runtime = value
	});
	const providerValidationInFlight = /* @__PURE__ */ new Map();
	const providerVoiceListInFlight = /* @__PURE__ */ new Map();
	let voiceSessionEpoch = 0;
	let voiceOwnerEpoch = 0;
	const authenticatedVoiceControllers = /* @__PURE__ */ new Set();
	/** Ends authentication-owned requests before a new session can create replacements. */
	function invalidateVoiceSession() {
		voiceSessionEpoch++;
		for (const controller of authenticatedVoiceControllers) controller.abort();
		authenticatedVoiceControllers.clear();
	}
	watch([
		() => authStore.isAuthenticated,
		() => authStore.session?.id,
		() => authStore.user?.id,
		() => authStore.token
	], invalidateVoiceSession, { flush: "sync" });
	watch([
		() => authStore.isAuthenticated,
		() => authStore.session?.id,
		() => authStore.user?.id
	], () => {
		voiceOwnerEpoch++;
	}, { flush: "sync" });
	onScopeDispose(() => {
		voiceOwnerEpoch++;
		invalidateVoiceSession();
	});
	const providerRevalidationLoops = /* @__PURE__ */ new Map();
	const providerAvailabilityOverrides = computed({
		get: () => providerStateStore.availabilityOverrides,
		set: (value) => providerStateStore.availabilityOverrides = value
	});
	function setProviderAvailabilityOverride(providerId, available) {
		providerAvailabilityOverrides.value = {
			...providerAvailabilityOverrides.value,
			[providerId]: available
		};
	}
	function markProviderAdded(providerId) {
		providerConfigStore.markProviderAdded(providerId);
	}
	function unmarkProviderAdded(providerId) {
		providerConfigStore.unmarkProviderAdded(providerId);
	}
	function findProviderDefinition(providerId) {
		if (!providerId) return void 0;
		return providerDefinitions[getProviderDefinitionId(providerId)];
	}
	function getProviderDefinition(providerId) {
		const definition = findProviderDefinition(providerId);
		if (!definition) throw new Error(`Provider definition for ${providerId} not found`);
		return definition;
	}
	function appendUniqueReason(reasons, next) {
		if (next && !reasons.includes(next)) reasons.push(next);
	}
	function validationResultFromPlan(plan, configOnly) {
		const invalidSteps = plan.steps.filter((step) => step.status === "invalid" && (!configOnly || step.kind === "config"));
		return {
			errors: invalidSteps.map((step) => new Error(step.reason || `${step.id} is invalid`)),
			reason: invalidSteps.map((step) => step.reason).filter(Boolean).join("; "),
			valid: invalidSteps.length === 0
		};
	}
	async function validateProviderConfig(providerId, config, options = {}) {
		await waitForProviderMetadata();
		const definition = getProviderDefinition(providerId);
		const schemaDefaults = getDefaultProviderConfig(providerId);
		const plan = await getValidatorsOfProvider({
			definition,
			config,
			schemaDefaults,
			contextOptions: { t }
		});
		if (options.onlyChatPingCheck) {
			plan.configValidators = [];
			plan.providerValidators = plan.providerValidators.filter((validator) => validator.id.includes(CHAT_COMPLETIONS_VALIDATOR_ID));
			plan.steps = plan.steps.filter((step) => step.id.includes(CHAT_COMPLETIONS_VALIDATOR_ID));
		} else if (options.skipChatPingCheck) {
			plan.providerValidators = plan.providerValidators.filter((validator) => !validator.id.includes(CHAT_COMPLETIONS_VALIDATOR_ID));
			plan.steps = plan.steps.filter((step) => !step.id.includes(CHAT_COMPLETIONS_VALIDATOR_ID));
		}
		if (plan.providerValidators.length > 0 || plan.configValidators.length > 0) await validateProvider(plan, { t });
		const configOnly = !options.onlyChatPingCheck && !plan.shouldValidate;
		const result = {
			...validationResultFromPlan(plan, configOnly),
			validationRequired: plan.shouldValidate
		};
		if (result.valid) return result;
		const reasons = result.reason ? result.reason.split("; ") : [];
		const defaultBaseUrl = typeof schemaDefaults.baseUrl === "string" ? schemaDefaults.baseUrl.trim() : "";
		if (defaultBaseUrl && reasons.some((reason) => reason.includes("Base URL is required"))) appendUniqueReason(reasons, `Default to ${defaultBaseUrl}.`);
		if (!configOnly && plan.steps.some((step) => step.id === "openai-compatible:check-connectivity" && step.status === "invalid")) appendUniqueReason(reasons, definition.business?.({ t })?.troubleshooting?.validators?.openaiCompatibleCheckConnectivity?.content ?? "");
		return {
			...result,
			reason: reasons.join("; ")
		};
	}
	async function hasManualProviderValidators(providerId) {
		const definition = findProviderDefinition(providerId);
		if (!definition || definition.disableChatPingCheckUI) return false;
		return (await Promise.all((definition.validators?.validateProvider ?? []).map((createValidator) => createValidator({ t })))).some((validator) => validator.id.includes(CHAT_COMPLETIONS_VALIDATOR_ID));
	}
	function supportsModelListing(providerId) {
		return findProviderDefinition(providerId) !== void 0;
	}
	/**
	* A failed check for a provider that the developer tools mark, so the failure notices can be tested
	* without a broken config. Other providers get `undefined` and run their real check.
	*/
	function simulatedValidationFailure(providerId) {
		if (!providerStateStore.simulatedValidationFailures.includes(providerId)) return void 0;
		return {
			valid: false,
			reason: t("settings.pages.system.sections.section.developer.sections.section.needs-attention.simulated-reason"),
			errors: []
		};
	}
	async function recordValidationResult(providerId, result) {
		const runtimeState = providerRuntimeState.value[providerId];
		if (!runtimeState) return;
		let outcome = "invalid";
		if (result.valid) outcome = "configured";
		else if (result.validationRequired === false) outcome = "unconfigured";
		providerRuntimeState.value[providerId] = {
			...runtimeState,
			validationOutcome: outcome,
			validationReason: outcome === "invalid" ? result.reason : void 0,
			validationTimes: [...runtimeState.validationTimes ?? [], Date.now()].slice(-10)
		};
		await providerConfigStore.setProviderStatus(providerId, outcome);
	}
	/**
	* Records that the required fields of a provider are empty, without a check.
	* The settings page calls it when `validationRequiredWhen` rejects the edited config, so the settings home learns
	* that a provider in use lost its API key. The check history does not change, because no check ran.
	*/
	async function recordUnfinishedConfig(providerId) {
		const runtimeState = providerRuntimeState.value[providerId];
		if (runtimeState) providerRuntimeState.value[providerId] = {
			...runtimeState,
			validationOutcome: "unconfigured",
			validationReason: void 0
		};
		await providerConfigStore.setProviderStatus(providerId, "unconfigured");
	}
	/**
	* Checks an initialized provider's settings and records the result for failure notices and developer tools.
	* Settings pages and background checks share this entry. It skips the billable chat probe.
	* Candidate configs use `validateProviderConfig` without changing the current provider's status or check history.
	*/
	async function validateProviderSettings(providerId, config) {
		let result;
		try {
			result = simulatedValidationFailure(providerId) ?? await validateProviderConfig(providerId, config, { skipChatPingCheck: true });
		} catch (error) {
			await recordValidationResult(providerId, {
				valid: false,
				reason: errorMessageFrom(error) ?? ""
			});
			throw error;
		}
		await recordValidationResult(providerId, result);
		return result;
	}
	/**
	* Makes the check of a provider fail on purpose, or stop failing, and runs the check again.
	* The developer tools use it to test the failure notices. It lasts until the app quits.
	*/
	async function setSimulatedValidationFailure(providerId, simulated) {
		const rest = providerStateStore.simulatedValidationFailures.filter((id) => id !== providerId);
		providerStateStore.simulatedValidationFailures = simulated ? [...rest, providerId] : rest;
		return validateProvider$1(providerId, { force: true });
	}
	/** How often the provider checks itself in the background, in milliseconds. It is 0 when it has no periodic check. */
	function getValidationIntervalMs(providerId) {
		return providerValidationIntervalMsById.get(providerId) ?? 0;
	}
	async function validateProvider$1(providerId, options = {}) {
		await waitForProviderMetadata();
		if (!findProviderDefinition(providerId)) return false;
		if (providerId === "browser-web-speech-api") {
			if (!providerCredentials.value[providerId]) providerConfigStore.ensureProvider(providerId, providerId, getDefaultProviderConfig(providerId));
		}
		const config = providerCredentials.value[providerId];
		if (!config && providerId !== "browser-web-speech-api") return false;
		initializeProviderRuntimeState(providerId);
		const configString = JSON.stringify(config || {});
		const runtimeState = providerRuntimeState.value[providerId];
		const configuredProvider = providerConfigStore.providers[providerId];
		const cacheKey = `${providerId}:${configString}`;
		const forceValidation = options.force === true;
		if (!forceValidation && runtimeState?.validatedCredentialHash === configString && configuredProvider?.status !== "validating") return configuredProvider?.status === "configured";
		if (!forceValidation) {
			const pending = providerValidationInFlight.get(cacheKey);
			if (pending) return pending;
		}
		const runValidation = async () => {
			providerConfigStore.setProviderStatus(providerId, "validating");
			const validationResult = await validateProviderSettings(providerId, config || {});
			if (providerRuntimeState.value[providerId]) {
				providerRuntimeState.value[providerId].validatedCredentialHash = configString;
				if (validationResult.valid && ["browser-web-speech-api", "player2"].includes(providerId)) markProviderAdded(providerId);
			}
			return validationResult.valid;
		};
		if (forceValidation) return runValidation();
		const task = runValidation();
		providerValidationInFlight.set(cacheKey, task);
		return task.finally(() => {
			providerValidationInFlight.delete(cacheKey);
		});
	}
	function getDefaultProviderConfig(providerId) {
		const definitionId = getProviderDefinitionId(providerId);
		const defaultOptions = providerMetadata.value[providerId]?.defaultConfig ?? providerMetadata.value[definitionId]?.defaultConfig ?? {};
		return {
			...defaultOptions,
			...Object.hasOwn(defaultOptions, "baseUrl") ? {} : { baseUrl: "" }
		};
	}
	async function getInitialProviderConfig(providerId) {
		const defaultOptions = getSchemaDefault(await getProviderDefinition(providerId).createProviderConfig({ t }));
		return {
			...defaultOptions,
			...Object.hasOwn(defaultOptions, "baseUrl") ? {} : { baseUrl: "" }
		};
	}
	function initializeProviderRuntimeState(providerId) {
		if (!providerRuntimeState.value[providerId]) providerRuntimeState.value[providerId] = {
			models: [],
			defaultModel: null,
			modelStatus: "idle",
			modelError: null
		};
	}
	async function initializeProvider(providerId) {
		await waitForProviderMetadata();
		if (!providerConfigStore.getProvider(providerId)) {
			const definitionId = getProviderDefinitionId(providerId);
			await providerConfigStore.ensureProvider(providerId, definitionId, await getInitialProviderConfig(providerId));
		}
		initializeProviderRuntimeState(providerId);
	}
	function stopRevalidationLoop(providerId) {
		const loop = providerRevalidationLoops.get(providerId);
		if (!loop) return;
		loop.pause();
		providerRevalidationLoops.delete(providerId);
	}
	function reconcileUnlistedProviders() {
		for (const providerId of Object.keys(providerMetadata.value)) {
			if (shouldListProvider(providerId)) continue;
			stopRevalidationLoop(providerId);
			const runtimeState = providerRuntimeState.value[providerId];
			if (!runtimeState) continue;
			providerConfigStore.setProviderStatus(providerId, "unconfigured");
			runtimeState.validatedCredentialHash = void 0;
			runtimeState.validationOutcome = void 0;
			runtimeState.validationReason = void 0;
		}
	}
	function startPeriodicRuntimeValidation() {
		for (const [providerId, intervalMs] of providerValidationIntervalMsById.entries()) {
			if (!providerMetadata.value[providerId] || intervalMs <= 0) continue;
			if (!shouldListProvider(providerId)) continue;
			if (providerRevalidationLoops.has(providerId)) continue;
			const loop = useIntervalFn(() => {
				useProviderStore(pinia).validateProvider(providerId, { force: true });
			}, intervalMs, {
				immediate: false,
				immediateCallback: false
			});
			loop.resume();
			providerRevalidationLoops.set(providerId, loop);
		}
	}
	async function updateConfigurationStatus() {
		await waitForProviderMetadata();
		await Promise.all(Object.entries(providerMetadata.value).filter(([providerId]) => shouldListProvider(providerId) || providerId === "browser-web-speech-api").map(async ([providerId]) => {
			try {
				initializeProviderRuntimeState(providerId);
				await validateProvider$1(providerId);
			} catch {
				providerConfigStore.setProviderStatus(providerId, "invalid");
			}
		}));
	}
	async function refreshListedProviderValidation() {
		reconcileUnlistedProviders();
		await updateConfigurationStatus();
		startPeriodicRuntimeValidation();
	}
	providerConfigStore.onRemoteWorking(async (row) => {
		return (await validateProviderConfig(row.definitionId, row.config, { skipChatPingCheck: true })).valid;
	});
	watch(providerCredentials, () => {
		for (const providerId of [...providerInstanceCache.keys()]) {
			const current = providerCredentials.value[providerId];
			if (current && previousCredentialHashes.get(providerId) === JSON.stringify(current)) continue;
			disposeProviderInstance(providerId);
		}
	}, {
		deep: true,
		flush: "sync"
	});
	providerConfigStore.onAfterSync(refreshListedProviderValidation);
	const availableProviders = computed(() => Object.values(providerConfigStore.providers).filter((provider) => provider.status === "configured").map((provider) => provider.id));
	const isLoadingModels = computed(() => {
		const result = {};
		for (const [key, state] of Object.entries(providerRuntimeState.value)) result[key] = state.modelStatus === "loading";
		return result;
	});
	const modelLoadError = computed(() => {
		const result = {};
		for (const [key, state] of Object.entries(providerRuntimeState.value)) result[key] = state.modelError;
		return result;
	});
	function deleteProvider(providerId) {
		providerConfigStore.removeProvider(providerId);
		delete providerRuntimeState.value[providerId];
	}
	async function forceProviderConfigured(providerId) {
		if (providerRuntimeState.value[providerId]) {
			const config = providerCredentials.value[providerId];
			if (config) providerRuntimeState.value[providerId].validatedCredentialHash = JSON.stringify(config);
		}
		await providerConfigStore.setProviderStatus(providerId, "configured");
		await markProviderAdded(providerId);
	}
	async function setProviderUnconfigured(providerId) {
		if (providerRuntimeState.value[providerId]) {
			providerRuntimeState.value[providerId].validatedCredentialHash = void 0;
			providerRuntimeState.value[providerId].validationOutcome = void 0;
			providerRuntimeState.value[providerId].validationReason = void 0;
		}
		await providerConfigStore.setProviderStatus(providerId, "unconfigured");
		await unmarkProviderAdded(providerId);
	}
	async function resetProviderSettings() {
		await providerConfigStore.resetProviders();
		providerRuntimeState.value = {};
		providerRevalidationLoops.forEach((loop) => loop.pause());
		providerRevalidationLoops.clear();
		await refreshListedProviderValidation();
	}
	function normalizeProviderModels(providerId, models) {
		return models.map((model) => ({
			metadata: model.metadata,
			reasoning: model.reasoning,
			inputModalities: model.inputModalities ?? model.architecture?.input_modalities,
			id: model.id,
			name: model.name ?? model.display_name ?? model.id,
			provider: providerId,
			description: model.description ?? "",
			contextLength: model.contextLength ?? model.context_length ?? 0,
			deprecated: model.deprecated ?? false
		}));
	}
	async function disposeTemporaryProvider(provider) {
		await provider.dispose?.();
	}
	async function listProviderModels(providerId, config) {
		const definition = getProviderDefinition(providerId);
		const provider = await definition.createProvider(config);
		try {
			if (definition.extraMethods?.listModelCatalog) {
				const catalog = await definition.extraMethods.listModelCatalog(config, provider, { t });
				return {
					...catalog,
					models: normalizeProviderModels(providerId, catalog.models)
				};
			}
			if (definition.extraMethods?.listModels) return { models: normalizeProviderModels(providerId, await definition.extraMethods.listModels(config, provider, { t })) };
			if (isModelProvider(provider)) return { models: normalizeProviderModels(providerId, await listModels(provider.model())) };
			const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
			const apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
			if (!baseUrl) return { models: [] };
			return { models: normalizeProviderModels(providerId, await listModels({
				baseURL: baseUrl,
				...apiKey ? { apiKey } : {}
			})) };
		} finally {
			await disposeTemporaryProvider(provider);
		}
	}
	/** Captures caller configuration so voice RPCs do not depend on snapshot delivery order. */
	function getVoiceCatalogConfiguration(providerId) {
		return {
			definitionId: getProviderDefinition(providerId).id,
			config: structuredClone(toRaw(providerConfigStore.getProviderConfig(providerId) ?? {}))
		};
	}
	/** Captures ownership before hashing so a concurrent owner change cannot relabel an old request. */
	async function getVoiceCatalogIdentity(model, configuration) {
		const owner = voiceCatalogOwners.value[configuration.definitionId];
		const selectConfig = getProviderDefinition(configuration.definitionId).extraMethods?.voiceCatalogConfig;
		const catalogConfig = selectConfig ? selectConfig(configuration.config) : configuration.config;
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(catalogConfig)));
		return {
			definitionId: configuration.definitionId,
			model,
			configurationFingerprint: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
			owner
		};
	}
	/** Returns undefined when an authentication transition invalidates this request. */
	async function listProviderVoices(providerId, model, configuration) {
		const request = configuration ?? getVoiceCatalogConfiguration(providerId);
		const definition = getProviderDefinition(request.definitionId);
		if (!hasProviderVoiceCatalogAccess(request.definitionId)) return [];
		const listVoices = definition.extraMethods?.listVoices;
		if (!listVoices) return [];
		const config = request.config;
		const ownerEpoch = voiceOwnerEpoch;
		const sessionEpoch = definition.configuredBy === "authentication" ? voiceSessionEpoch : void 0;
		const requestKey = JSON.stringify([
			providerId,
			request.definitionId,
			model ?? null,
			config,
			sessionEpoch
		]);
		const pending = providerVoiceListInFlight.get(requestKey);
		if (pending) return pending;
		const result = (async () => {
			const controller = sessionEpoch === void 0 ? void 0 : new AbortController();
			if (controller) authenticatedVoiceControllers.add(controller);
			let provider;
			try {
				provider = await definition.createProvider(config);
				if (sessionEpoch !== void 0 && sessionEpoch !== voiceSessionEpoch) return void 0;
				const voices = await listVoices(config, provider, model, controller?.signal);
				if (sessionEpoch !== void 0 && sessionEpoch !== voiceSessionEpoch) return void 0;
				return voices;
			} catch (error) {
				if (sessionEpoch !== void 0 && sessionEpoch !== voiceSessionEpoch) return void 0;
				throw error;
			} finally {
				if (controller) authenticatedVoiceControllers.delete(controller);
				if (provider) await disposeTemporaryProvider(provider);
			}
		})().finally(() => {
			providerVoiceListInFlight.delete(requestKey);
		}).then((voices) => {
			if (voices === void 0 && ownerEpoch === voiceOwnerEpoch && hasProviderVoiceCatalogAccess(request.definitionId)) return listProviderVoices(providerId, model, request);
			return voices;
		});
		providerVoiceListInFlight.set(requestKey, result);
		return result;
	}
	async function loadProviderModel(providerId, config) {
		const definition = getProviderDefinition(providerId);
		const loadModel = definition.extraMethods?.loadModel;
		if (!loadModel) return;
		const provider = await definition.createProvider(config);
		try {
			await loadModel(config, provider);
		} finally {
			await disposeTemporaryProvider(provider);
		}
	}
	async function fetchModelsForProvider(providerId) {
		const definition = findProviderDefinition(providerId);
		if (!definition) return { models: [] };
		const config = providerCredentials.value[providerId];
		if (!config && definition.requiresCredentials !== false) return { models: [] };
		initializeProviderRuntimeState(providerId);
		providerRuntimeState.value = {
			...providerRuntimeState.value,
			[providerId]: {
				...providerRuntimeState.value[providerId],
				modelStatus: "loading",
				modelError: null
			}
		};
		try {
			const catalog = await listProviderModels(providerId, config || {});
			const normalizedModels = uniqBy(catalog.models.filter((model) => !!model.id), (m) => m.id).map((model) => ({
				metadata: model.metadata,
				reasoning: model.reasoning,
				inputModalities: model.inputModalities,
				id: model.id,
				name: model.name,
				description: model.description,
				contextLength: model.contextLength,
				deprecated: model.deprecated,
				provider: providerId
			}));
			const currentRuntimeState = providerRuntimeState.value[providerId];
			if (currentRuntimeState) {
				providerRuntimeState.value = {
					...providerRuntimeState.value,
					[providerId]: {
						...currentRuntimeState,
						models: normalizedModels,
						defaultModel: catalog.defaultModel ?? null,
						modelStatus: "ready",
						modelError: null
					}
				};
				return {
					...catalog,
					models: normalizedModels
				};
			}
			return { models: [] };
		} catch (error) {
			console.error(`Error fetching models for ${providerId}:`, error);
			const currentRuntimeState = providerRuntimeState.value[providerId];
			if (currentRuntimeState) providerRuntimeState.value = {
				...providerRuntimeState.value,
				[providerId]: {
					...currentRuntimeState,
					modelStatus: "error",
					modelError: errorMessageFrom(error) ?? "Unknown error"
				}
			};
			return {
				models: [],
				lastKnownAvailable: providerAvailabilityOverrides.value[providerId] ?? (providerConfigStore.configuredProviders[providerId] ? true : void 0)
			};
		}
	}
	function getModelsForProvider(providerId) {
		return providerRuntimeState.value[providerId]?.models ?? emptyProviderModels;
	}
	const getDefaultModelForProvider = computed(() => (providerId) => {
		return providerRuntimeState.value[providerId]?.defaultModel ?? null;
	});
	async function loadModelsForConfiguredProviders() {
		for (const providerId of availableProviders.value) if (supportsModelListing(providerId)) await fetchModelsForProvider(providerId);
	}
	async function refreshModelsForChangedCredentials() {
		const changedProviders = [];
		for (const [providerId, currentConfig] of Object.entries(providerCredentials.value)) {
			const currentHash = JSON.stringify(currentConfig);
			if (currentHash !== previousCredentialHashes.get(providerId)) {
				changedProviders.push(providerId);
				previousCredentialHashes.set(providerId, currentHash);
			}
		}
		for (const providerId of changedProviders) {
			await disposeProviderInstance(providerId);
			if (providerConfigStore.providers[providerId]?.status === "configured" && supportsModelListing(providerId)) await fetchModelsForProvider(providerId);
		}
	}
	function projectProvider(providerId) {
		const configuredProvider = providerConfigStore.providers[providerId];
		const metadata = providerMetadata.value[providerId] ?? providerMetadata.value[configuredProvider?.definitionId ?? ""];
		if (!metadata) return void 0;
		return {
			...metadata,
			id: providerId,
			localizedName: metadata.nameKey === metadata.name ? metadata.name : t(metadata.nameKey, metadata.name),
			localizedDescription: metadata.descriptionKey === metadata.description ? metadata.description : t(metadata.descriptionKey, metadata.description),
			configured: configuredProvider?.status === "configured"
		};
	}
	const allProvidersMetadata = computed(() => {
		const definitions = definedProviders.filter((d) => providerMetadata.value[d.id]).map((d) => projectProvider(d.id)).filter((metadata) => metadata !== void 0);
		const visionDefinitions = definedProviders.filter((definition) => providerMetadata.value[definition.id]?.category === "chat").map((definition) => projectProvider(`${VISION_PROVIDER_ID_PREFIX}${definition.id}`)).filter((metadata) => metadata !== void 0);
		const definitionIds = new Set([...definitions, ...visionDefinitions].map((metadata) => metadata.id));
		const configuredInstances = [];
		for (const providerId of Object.keys(providerConfigStore.providers)) {
			if (definitionIds.has(providerId)) continue;
			const metadata = projectProvider(providerId);
			if (metadata) configuredInstances.push(metadata);
		}
		return [
			...definitions,
			...visionDefinitions,
			...configuredInstances
		];
	});
	function getTranscriptionFeatures(providerId) {
		const features = findProviderDefinition(providerId)?.capabilities?.transcription;
		return {
			supportsGenerate: features?.generateOutput ?? true,
			supportsStreamOutput: features?.streamOutput ?? false,
			supportsStreamInput: features?.streamInput ?? false
		};
	}
	/**
	* Returns an instance owned by this renderer for the current configuration.
	* A replicated configuration invalidates the previous instance before reuse.
	*/
	async function getProviderInstance(providerId) {
		await waitForProviderMetadata();
		const definition = getProviderDefinition(providerId);
		let config = providerCredentials.value[providerId];
		const noCredentials = definition.requiresCredentials === false || providerId === "browser-web-speech-api";
		if (!config && noCredentials) {
			config = await getInitialProviderConfig(providerId);
			const definitionId = getProviderDefinitionId(providerId);
			providerConfigStore.ensureProvider(providerId, definitionId, config);
		}
		if (!config && !noCredentials && providerId !== "prompt-api") throw new Error(`Provider credentials for ${providerId} not found`);
		const configKey = JSON.stringify(config);
		const cached = providerInstanceCache.get(providerId);
		if (cached && cached.configKey === configKey) return cached.instance;
		if (cached) await disposeProviderInstance(providerId);
		try {
			const instance = await definition.createProvider(config || {});
			providerInstanceCache.set(providerId, {
				configKey,
				instance
			});
			previousCredentialHashes.set(providerId, JSON.stringify(config || {}));
			return instance;
		} catch (error) {
			console.error(`Error creating provider instance for ${providerId}:`, error);
			throw error;
		}
	}
	/**
	* Passes AIRI chat options to the provider that owns their wire representation.
	* The cached base instance remains unchanged for consumers that do not opt in.
	*/
	async function getChatProviderInstance(providerId, options) {
		const provider = getGenerationProvider(await getProviderInstance(providerId));
		if (!provider) throw new Error(`Provider ${providerId} does not support generation`);
		const reasoning = findProviderDefinition(providerId)?.capabilities?.chat?.reasoning;
		const requestOptions = options && reasoning?.modes.includes(options.reasoning) ? options : void 0;
		return withReasoning(provider, requestOptions);
	}
	/** Releases this renderer's transport; each window owns its own instance cache. */
	async function disposeProviderInstance(providerId) {
		const instance = providerInstanceCache.get(providerId)?.instance;
		providerInstanceCache.delete(providerId);
		previousCredentialHashes.delete(providerId);
		if (instance?.dispose) await instance.dispose();
	}
	const availableProvidersMetadata = computedAsync(async () => {
		const overrides = { ...providerAvailabilityOverrides.value };
		const providers = [];
		const candidates = allProvidersMetadata.value.map((provider) => ({
			provider,
			definition: getProviderDefinition(provider.id)
		}));
		for (const { provider, definition } of candidates) {
			if (overrides[provider.id] === false) continue;
			if (isCustomProvidersDisabled() && definition.requiresCredentials !== false) continue;
			if (await (definition.isAvailableBy || (() => true))()) providers.push(provider);
		}
		return providers;
	}, []);
	const allChatProvidersMetadata = computed(() => {
		return availableProvidersMetadata.value.filter((metadata) => metadata.category === "chat");
	});
	const allAudioSpeechProvidersMetadata = computed(() => {
		return availableProvidersMetadata.value.filter((metadata) => metadata.category === "speech");
	});
	const allAudioTranscriptionProvidersMetadata = computed(() => {
		return availableProvidersMetadata.value.filter((metadata) => metadata.category === "transcription");
	});
	const allVisionProvidersMetadata = computed(() => {
		return availableProvidersMetadata.value.filter((metadata) => metadata.category === "vision");
	});
	const configuredChatProvidersMetadata = computed(() => {
		return allChatProvidersMetadata.value.filter((metadata) => providerConfigStore.configuredProviders[metadata.id]);
	});
	const configuredSpeechProvidersMetadata = computed(() => {
		return allAudioSpeechProvidersMetadata.value.filter((metadata) => providerConfigStore.configuredProviders[metadata.id]);
	});
	const configuredTranscriptionProvidersMetadata = computed(() => {
		return allAudioTranscriptionProvidersMetadata.value.filter((metadata) => providerConfigStore.configuredProviders[metadata.id]);
	});
	const configuredVisionProvidersMetadata = computed(() => {
		return allVisionProvidersMetadata.value.filter((metadata) => providerConfigStore.configuredProviders[metadata.id]);
	});
	function isProviderConfigDirty(providerId) {
		const config = providerCredentials.value[providerId];
		if (!config) return false;
		const defaultOptions = getDefaultProviderConfig(providerId);
		return JSON.stringify(normalizeProviderConfigDefaults(config, defaultOptions)) !== JSON.stringify(defaultOptions);
	}
	function shouldListProvider(providerId) {
		return !!addedProviders.value[providerId] || isProviderConfigDirty(providerId);
	}
	function shouldListProviderForPromptApi(providerId) {
		return providerId === "prompt-api" && "LanguageModel" in globalThis;
	}
	/** Returns whether a known provider can remain selected after its stored settings are removed. Account-owned providers still require authentication settings. */
	function isProviderAvailableWithoutConfiguration(providerId) {
		const definition = findProviderDefinition(providerId);
		return definition !== void 0 && providerConfiguredBy(providerId) !== "authentication" && definition.requiresCredentials === false;
	}
	function providerConfiguredBy(providerId) {
		const configuredProvider = providerConfigStore.providers[providerId];
		if (configuredProvider) return configuredProvider.configuredBy;
		return getProviderDefinition(providerId).configuredBy ?? "user";
	}
	/** Returns whether this session can start a voice-catalog request. */
	function hasProviderVoiceCatalogAccess(providerId) {
		if (providerConfiguredBy(providerId) !== "authentication") return true;
		return authStore.isAuthenticated && !!authStore.token;
	}
	function isProviderConfiguredForModule(providerId) {
		return providerConfigStore.configuredProviders[providerId] && (providerConfiguredBy(providerId) !== "authentication" || authStore.isAuthenticated);
	}
	const moduleChatProvidersMetadata = computed(() => {
		return allChatProvidersMetadata.value.filter((metadata) => isProviderConfiguredForModule(metadata.id) || providerConfiguredBy(metadata.id) !== "authentication" && shouldListProvider(metadata.id) || isProviderAvailableWithoutConfiguration(metadata.id) || shouldListProviderForPromptApi(metadata.id));
	});
	const moduleSpeechProvidersMetadata = computed(() => {
		return allAudioSpeechProvidersMetadata.value.filter((metadata) => isProviderConfiguredForModule(metadata.id) || isProviderAvailableWithoutConfiguration(metadata.id));
	});
	const moduleTranscriptionProvidersMetadata = computed(() => {
		return allAudioTranscriptionProvidersMetadata.value.filter((metadata) => isProviderConfiguredForModule(metadata.id) || isProviderAvailableWithoutConfiguration(metadata.id));
	});
	const moduleVisionProvidersMetadata = computed(() => {
		return allVisionProvidersMetadata.value.filter((metadata) => isProviderConfiguredForModule(metadata.id) || providerConfiguredBy(metadata.id) !== "authentication" && shouldListProvider(metadata.id) || isProviderAvailableWithoutConfiguration(metadata.id));
	});
	const persistedProvidersMetadata = computed(() => {
		return availableProvidersMetadata.value.filter((metadata) => shouldListProvider(metadata.id));
	});
	const persistedChatProvidersMetadata = computed(() => {
		return persistedProvidersMetadata.value.filter((metadata) => metadata.category === "chat");
	});
	const persistedVisionProvidersMetadata = computed(() => {
		return persistedProvidersMetadata.value.filter((metadata) => metadata.category === "vision");
	});
	return {
		deleteProvider,
		providerRuntimeState,
		providerAvailabilityOverrides,
		getProviderDefinition,
		findProviderDefinition,
		getDefaultProviderConfig,
		validateProviderConfig,
		validateProviderSettings,
		recordUnfinishedConfig,
		hasManualProviderValidators,
		supportsModelListing,
		getTranscriptionFeatures,
		initializeProvider,
		validateProvider: validateProvider$1,
		getValidationIntervalMs,
		simulatedValidationFailures: computed(() => providerStateStore.simulatedValidationFailures),
		setSimulatedValidationFailure,
		refreshListedProviderValidation,
		refreshModelsForChangedCredentials,
		isLoadingModels,
		modelLoadError,
		fetchModelsForProvider,
		getModelsForProvider,
		getDefaultModelForProvider,
		listProviderVoices,
		getVoiceCatalogConfiguration,
		getVoiceCatalogIdentity,
		voiceCatalogOwners,
		loadProviderModel,
		loadModelsForConfiguredProviders,
		getProviderInstance,
		getChatProviderInstance,
		disposeProviderInstance,
		resetProviderSettings,
		isProviderAvailableWithoutConfiguration,
		forceProviderConfigured,
		setProviderUnconfigured,
		setProviderAvailabilityOverride,
		availableProvidersMetadata,
		allChatProvidersMetadata,
		allAudioSpeechProvidersMetadata,
		allAudioTranscriptionProvidersMetadata,
		allVisionProvidersMetadata,
		configuredChatProvidersMetadata,
		configuredSpeechProvidersMetadata,
		configuredTranscriptionProvidersMetadata,
		configuredVisionProvidersMetadata,
		moduleChatProvidersMetadata,
		moduleSpeechProvidersMetadata,
		moduleTranscriptionProvidersMetadata,
		moduleVisionProvidersMetadata,
		persistedChatProvidersMetadata,
		persistedVisionProvidersMetadata
	};
}, { synced: {
	actions: [
		"deleteProvider",
		"fetchModelsForProvider",
		"forceProviderConfigured",
		"initializeProvider",
		"listProviderVoices",
		"loadModelsForConfiguredProviders",
		"loadProviderModel",
		"recordUnfinishedConfig",
		"refreshListedProviderValidation",
		"refreshModelsForChangedCredentials",
		"resetProviderSettings",
		"setProviderAvailabilityOverride",
		"setProviderUnconfigured",
		"setSimulatedValidationFailure",
		"validateProvider",
		"validateProviderConfig",
		"validateProviderSettings"
	],
	state: false
} });

export { emptyProviderModels, useProviderStateStore, useProviderStore };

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
