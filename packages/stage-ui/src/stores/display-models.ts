/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref, getCurrentScope, watch } from "vue";
import { until, createEventHook } from "@vueuse/shared";
import { defineStore, getActivePinia } from "pinia";
import { errorMessageFrom } from "@moeru/std";
import { object, string, array } from "zod";
import { record } from "valibot";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { useAuthStore } from "./auth";
import { synchronize } from "../libs/document-sync/synchronize";
import { displayModelsRepo } from "../database/repos/display-models.repo";
import { downloadVerified } from "../libs/file-transfer/transfer";
import { requestDisplayModelDownload, deleteCloudDisplayModel } from "../services/display-model-sync";
import { resolveCloudOwnerId, useDisplayModelCloudStore } from "./display-model-cloud";
import { throwIfAborted } from "../libs/inference/protocol";
const __vite__mapDepsCompat = (deps: any[]) => deps;
import presetHiyoriProZip from '../assets/live2d/models/hiyori_pro_zh.zip?url'
import presetHiyoriFreeZip from '../assets/live2d/models/hiyori_free_zh.zip?url'
import presetHiyoriPreview from '../assets/live2d/models/hiyori/preview.png?url'
import presetChanZip from '../assets/live2d/models/deepseek-chan.zip?url'
import presetVrmAFile from '../assets/vrm/models/AvatarSample-A/AvatarSample_A.vrm?url'
import presetVrmAPreviewFile from '../assets/vrm/models/AvatarSample-A/preview.png?url'
import presetVrmBFile from '../assets/vrm/models/AvatarSample-B/AvatarSample_B.vrm?url'
import presetVrmBPreviewFile from '../assets/vrm/models/AvatarSample-B/preview.png?url'
const __vitePreloadCompat = (fn: any, _deps?: any, _url?: string) => (typeof fn === 'function' ? fn() : fn);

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
var DisplayModelFormat = /* @__PURE__ */ function(DisplayModelFormat) {
	DisplayModelFormat["Live2dZip"] = "live2d-zip";
	DisplayModelFormat["Live2dDirectory"] = "live2d-directory";
	DisplayModelFormat["VRM"] = "vrm";
	DisplayModelFormat["SpineZip"] = "spine-zip";
	DisplayModelFormat["TachieZip"] = "tachie-zip";
	DisplayModelFormat["PMXZip"] = "pmx-zip";
	DisplayModelFormat["PMXDirectory"] = "pmx-directory";
	DisplayModelFormat["PMD"] = "pmd";
	return DisplayModelFormat;
}({});
var presetLive2dProUrl = presetHiyoriProZip;
var presetLive2dFreeUrl = presetHiyoriFreeZip;
var presetLive2dPreview = presetHiyoriPreview;
var presetLive2dChanUrl = presetChanZip;
var presetVrmAvatarAUrl = presetVrmAFile;
var presetVrmAvatarAPreview = presetVrmAPreviewFile;
var presetVrmAvatarBUrl = presetVrmBFile;
var presetVrmAvatarBPreview = presetVrmBPreviewFile;
var syncableFormats = ["live2d-zip", "vrm"];
var displayModelsPresets = [
	{
		id: "preset-live2d-1",
		format: "live2d-zip",
		type: "url",
		url: presetLive2dProUrl,
		name: "Hiyori (Pro)",
		previewImage: presetLive2dPreview,
		importedAt: 1733113886840
	},
	{
		id: "preset-live2d-2",
		format: "live2d-zip",
		type: "url",
		url: presetLive2dFreeUrl,
		name: "Hiyori (Free)",
		previewImage: presetLive2dPreview,
		importedAt: 1733113886840
	},
	{
		id: "preset-live2d-chan",
		format: "live2d-zip",
		type: "url",
		url: presetLive2dChanUrl,
		name: "DeepSeek Chan",
		previewImage: presetLive2dPreview,
		importedAt: 1733113886840
	},
	{
		id: "preset-vrm-1",
		format: "vrm",
		type: "url",
		url: presetVrmAvatarAUrl,
		name: "AvatarSample_A",
		previewImage: presetVrmAvatarAPreview,
		importedAt: 1733113886840
	},
	{
		id: "preset-vrm-2",
		format: "vrm",
		type: "url",
		url: presetVrmAvatarBUrl,
		name: "AvatarSample_B",
		previewImage: presetVrmAvatarBPreview,
		importedAt: 1733113886840
	}
];
var useDisplayModelsStore = defineStore("display-models", () => {
	const displayModels = ref([]);
	const pinia = getActivePinia();
	const storeScope = getCurrentScope();
	const cloud = useDisplayModelCloudStore();
	const cloudModels = computed(() => cloud.models);
	const downloadingIds = ref([]);
	const pendingDownloads = /* @__PURE__ */ new Map();
	const downloadErrors = ref({});
	const syncErrors = computed(() => ({
		...cloud.errors,
		...downloadErrors.value
	}));
	const displayModelsDeleted = createEventHook();
	/** Increases when a model that this window could not load can have become available. */
	const availabilityRevision = computed(() => cloud.completedRuns + cloud.localRevision);
	let accountWatcherStarted = false;
	let generateLive2DPreview;
	let generateVrmPreview;
	let generateSpinePreview;
	let generateTachiePreview;
	let generateMMDPreview;
	const displayModelsFromIndexedDBLoading = ref(false);
	let displayModelsLoadPromise;
	/** Downloaded private models stay hidden from other signed-in accounts on this device. */
	function isVisibleToAccount(model) {
		const authStore = useAuthStore();
		return !model.cloudOwnerId || !authStore.isAuthenticated || authStore.userId === model.cloudOwnerId;
	}
	function loadDisplayModelsFromIndexedDB() {
		if (!displayModelsLoadPromise) displayModelsLoadPromise = (async () => {
			await until(displayModelsFromIndexedDBLoading).toBe(false);
			displayModelsFromIndexedDBLoading.value = true;
			const models = [...displayModelsPresets];
			try {
				for (const model of await displayModelsRepo.list()) if (isVisibleToAccount(model)) models.push(model);
			} catch (err) {
				console.error(err);
			}
			displayModels.value = models.sort((a, b) => b.importedAt - a.importedAt);
			displayModelsFromIndexedDBLoading.value = false;
		})().finally(() => {
			displayModelsLoadPromise = void 0;
		});
		return displayModelsLoadPromise;
	}
	watch(() => cloud.localRevision, async () => {
		await displayModelsLoadPromise;
		await loadDisplayModelsFromIndexedDB();
	});
	cloud.onModelsDeleted(async (deletedIds) => {
		await until(displayModelsFromIndexedDBLoading).toBe(false);
		if (displayModels.value.some((model) => deletedIds.includes(model.id))) displayModels.value = displayModels.value.filter((model) => !deletedIds.includes(model.id));
		await displayModelsDeleted.trigger(deletedIds);
	});
	/** Tells other windows to read the files again. A failure leaves them stale until the next change. */
	async function announceLocalChange() {
		await cloud.announceLocalChange().catch((err) => console.error("[display-models] failed to announce a local change:", err));
	}
	async function getDisplayModel(id) {
		await until(displayModelsFromIndexedDBLoading).toBe(false);
		const modelFromMemory = displayModels.value.find((model) => model.id === id);
		if (modelFromMemory?.type === "url" || modelFromMemory && isVisibleToAccount(modelFromMemory)) return modelFromMemory;
		const modelFromFile = await displayModelsRepo.get(id);
		if (modelFromFile) {
			if (!isVisibleToAccount(modelFromFile)) return void 0;
			if (!modelFromMemory) displayModels.value = [modelFromFile, ...displayModels.value].sort((a, b) => b.importedAt - a.importedAt);
			return modelFromFile;
		}
		return displayModelsPresets.find((model) => model.id === id);
	}
	const loadLive2DModelPreview = (file) => generateLive2DPreview(file);
	const loadVrmModelPreview = (file) => generateVrmPreview(file);
	const loadSpineModelPreview = (file) => generateSpinePreview(file);
	const loadTachieModelPreview = (file) => generateTachiePreview(file);
	const loadMMDModelPreview = (file) => generateMMDPreview(file);
	async function generatePreview(format, file) {
		if (format === "live2d-zip") return loadLive2DModelPreview(file);
		else if (format === "vrm") return loadVrmModelPreview(file);
		else if (format === "spine-zip") return loadSpineModelPreview(file);
		else if (format === "tachie-zip") return loadTachieModelPreview(file);
		else if (format === "pmx-zip" || format === "pmx-directory" || format === "pmd") try {
			if (!generateMMDPreview) throw new Error("MMD preview module not initialized");
			return await loadMMDModelPreview(file);
		} catch (err) {
			console.error("[display-models] MMD preview generation failed; importing without a thumbnail:", err);
		}
	}
	async function addDisplayModel(format, file) {
		await until(displayModelsFromIndexedDBLoading).toBe(false);
		const newDisplayModel = {
			id: `display-model-${nanoid$2()}`,
			format,
			type: "file",
			file,
			name: file.name,
			importedAt: Date.now()
		};
		newDisplayModel.previewImage = await generatePreview(format, file);
		displayModels.value.unshift(newDisplayModel);
		await displayModelsRepo.save(newDisplayModel).catch((err) => console.error(err));
		await announceLocalChange();
		if (resolveCloudOwnerId(pinia) && syncableFormats.includes(format)) await uploadDisplayModel(newDisplayModel.id).catch((err) => console.error("[display-models] failed to queue cloud upload:", err));
		return newDisplayModel;
	}
	async function renameDisplayModel(id, name) {
		await until(displayModelsFromIndexedDBLoading).toBe(false);
		const displayModel = id.startsWith("display-model-") ? await displayModelsRepo.get(id) : displayModels.value.find((m) => m.id === id);
		if (!displayModel) return;
		displayModel.name = name;
		const index = displayModels.value.findIndex((m) => m.id === id);
		if (index !== -1) displayModels.value[index].name = name;
		if (displayModel.type !== "file") return;
		await displayModelsRepo.save(displayModel);
		await announceLocalChange();
		if (displayModel.cloudOwnerId) await refreshCloudModels();
	}
	async function removeLocalCopy(id) {
		await until(displayModelsFromIndexedDBLoading).toBe(false);
		if (cloud.uploads[id]) await cloud.cancelUpload(id);
		await displayModelsRepo.remove(id);
		displayModels.value = displayModels.value.filter((model) => model.id !== id);
		await announceLocalChange();
	}
	/**
	* The account keeps a model when its directory lists it, or when this copy came from the account.
	* The second check holds while the directory is not loaded, or after sign-out or with sync off.
	*/
	function isKeptByAccount(model) {
		return !!model.cloudOwnerId || cloud.models.some((item) => item.id === model.id);
	}
	/** Removes the model from this device. A model that the account keeps stays available for download. */
	async function removeDisplayModel(id) {
		const record = await displayModelsRepo.get(id);
		await removeLocalCopy(id);
		if (!isKeptByAccount(record ?? { id })) await displayModelsDeleted.trigger([id]);
	}
	async function resetDisplayModels() {
		await loadDisplayModelsFromIndexedDB();
		const userModels = displayModels.value.filter((model) => model.type === "file");
		for (const model of userModels) await removeLocalCopy(model.id);
		displayModels.value = [...displayModelsPresets].sort((a, b) => b.importedAt - a.importedAt);
		const deleted = userModels.filter((model) => !isKeptByAccount(model)).map((model) => model.id);
		if (deleted.length > 0) await displayModelsDeleted.trigger(deleted);
	}
	/** Models that exist only in the account directory and have no local file on this device. */
	const cloudOnlyModels = computed(() => cloud.models.filter((item) => !displayModels.value.some((model) => model.id === item.id)));
	const syncStatuses = computed(() => {
		const statuses = {};
		const owner = cloud.ownerId;
		if (!owner) return statuses;
		const cloudIds = new Set(cloud.models.map((model) => model.id));
		for (const model of displayModels.value) {
			if (model.type !== "file" || !syncableFormats.includes(model.format)) continue;
			const queued = cloud.uploads[model.id];
			if (queued) statuses[model.id] = queued === "running" ? "uploading" : queued;
			else statuses[model.id] = cloudIds.has(model.id) || model.cloudOwnerId === owner ? "synced" : "local-only";
		}
		for (const item of cloudOnlyModels.value) statuses[item.id] = downloadingIds.value.includes(item.id) ? "downloading" : "cloud-only";
		return statuses;
	});
	/** Reads the account directory now, for example when a model list opens. A failure only logs. */
	async function refreshCloudModels() {
		await cloud.synchronize().catch((err) => console.error("[display-models] failed to refresh the cloud models:", err));
	}
	/** Queues a local model for upload. Calling it again after a failure retries the upload. */
	async function uploadDisplayModel(id) {
		const model = displayModels.value.find((item) => item.id === id);
		const ownerId = resolveCloudOwnerId(pinia);
		if (!ownerId || model?.type !== "file" || !syncableFormats.includes(model.format)) return;
		await cloud.queueUpload(id, ownerId);
	}
	/**
	* Resolves a model for rendering. Downloads and verifies a cloud-only model first.
	* Returns undefined when neither this device nor the account directory has the model.
	* Rejects when the download fails, so callers can keep the selection.
	*/
	async function ensureDisplayModelAvailable(id) {
		const local = await getDisplayModel(id);
		if (local) return local;
		const ownerId = resolveCloudOwnerId(pinia);
		if (!ownerId) return void 0;
		await until(() => cloud.ownerId === ownerId && cloud.directoryLoaded).toBe(true, {
			timeout: 15e3,
			throwOnTimeout: true
		});
		const cloudModel = cloud.models.find((model) => model.id === id);
		if (!cloudModel) return void 0;
		const key = `${ownerId}/${id}`;
		let download = pendingDownloads.get(key);
		if (!download) {
			const controller = new AbortController();
			const entry = {
				controller,
				promise: downloadCloudModel(cloudModel, ownerId, controller.signal).finally(() => {
					if (pendingDownloads.get(key) === entry) pendingDownloads.delete(key);
				})
			};
			pendingDownloads.set(key, entry);
			download = entry;
		}
		return await download.promise;
	}
	/** Downloads a model for the owner that was signed in when the download started. */
	async function downloadCloudModel(cloudModel, ownerId, signal) {
		const id = cloudModel.id;
		const { [id]: _previousError, ...otherErrors } = downloadErrors.value;
		downloadErrors.value = otherErrors;
		downloadingIds.value = [...downloadingIds.value, id];
		try {
			const blob = await downloadVerified(await requestDisplayModelDownload(id, signal), signal);
			const file = new File([blob], cloudModel.originalFilename);
			const model = {
				id,
				format: cloudModel.format,
				type: "file",
				file,
				name: cloudModel.name,
				importedAt: Date.parse(cloudModel.createdAt),
				cloudOwnerId: ownerId,
				syncedName: cloudModel.name
			};
			model.previewImage = await generatePreview(model.format, file).catch((err) => {
				console.error("[display-models] preview generation failed for a downloaded model:", err);
			});
			signal.throwIfAborted();
			await displayModelsRepo.save(model);
			displayModels.value = [model, ...displayModels.value.filter((item) => item.id !== id)].sort((a, b) => b.importedAt - a.importedAt);
			await announceLocalChange();
			return model;
		} catch (err) {
			if (!signal.aborted) downloadErrors.value = {
				...downloadErrors.value,
				[id]: errorMessageFrom(err) ?? "Download failed"
			};
			throw err;
		} finally {
			downloadingIds.value = downloadingIds.value.filter((item) => item !== id);
		}
	}
	/** Deletes the model from the account. Other devices drop their cached copy on their next sync. */
	async function deleteCloudDisplayModelById(id) {
		await cloud.deleteModel(id);
	}
	function abortDownloads() {
		for (const download of pendingDownloads.values()) download.controller.abort();
		pendingDownloads.clear();
		downloadErrors.value = {};
	}
	/** Follows the account in this window. The bytes and the list of the previous account must not stay. */
	function startAccountWatcher() {
		if (accountWatcherStarted) return;
		accountWatcherStarted = true;
		const authStore = useAuthStore();
		storeScope?.run(() => {
			watch(() => resolveCloudOwnerId(pinia), abortDownloads, { flush: "sync" });
			watch(() => authStore.isAuthenticated ? authStore.userId : void 0, () => loadDisplayModelsFromIndexedDB());
		});
	}
	async function initialize() {
		startAccountWatcher();
		cloud.start();
		await __vitePreloadCompat(() => import("../../../stage-ui-live2d/src/utils/live2d-zip-loader"), __vite__mapDepsCompat([0,1,2,3,4,5,6,7,8]), import.meta.url);
		await __vitePreloadCompat(() => import("../../../stage-ui-live2d/src/utils/live2d-opfs-registration"), __vite__mapDepsCompat([9,10,2,3,6,7,8]), import.meta.url);
		const { loadLive2DModelPreview } = await __vitePreloadCompat(async () => {
			const { loadLive2DModelPreview } = await import("../../../stage-ui-live2d/src/utils/live2d-preview");
			return { loadLive2DModelPreview };
		}, __vite__mapDepsCompat([11,12,8,2,13,7]), import.meta.url);
		const { loadVrmModelPreview } = await __vitePreloadCompat(async () => {
			const { loadVrmModelPreview } = await import("../../../stage-ui-three/src/utils/vrm-preview");
			return { loadVrmModelPreview };
		}, __vite__mapDepsCompat([14,15,5,2,16,17,18]), import.meta.url);
		const { loadSpineModelPreview } = await __vitePreloadCompat(async () => {
			const { loadSpineModelPreview } = await import("../../../stage-ui-spine/src/utils/spine-preview");
			return { loadSpineModelPreview };
		}, __vite__mapDepsCompat([19,20,2,21,3]), import.meta.url);
		const { loadTachieModelPreview } = await __vitePreloadCompat(async () => {
			const { loadTachieModelPreview } = await import("../../../stage-ui-tachie/src/utils/tachie-preview");
			return { loadTachieModelPreview };
		}, __vite__mapDepsCompat([22,23,24]), import.meta.url);
		generateLive2DPreview = loadLive2DModelPreview;
		generateVrmPreview = loadVrmModelPreview;
		generateSpinePreview = loadSpineModelPreview;
		generateTachiePreview = loadTachieModelPreview;
		try {
			const { loadMMDModelPreview } = await __vitePreloadCompat(async () => {
				const { loadMMDModelPreview } = await import("../../../stage-ui-mmd/src/utils/mmd-preview");
				return { loadMMDModelPreview };
			}, __vite__mapDepsCompat([25,26,2,16,17,3,27]), import.meta.url);
			generateMMDPreview = loadMMDModelPreview;
		} catch (err) {
			console.error("[display-models] failed to load MMD preview module:", err);
		}
	}
	return {
		displayModels,
		displayModelsFromIndexedDBLoading,
		cloudModels,
		availabilityRevision,
		cloudOnlyModels,
		syncStatuses,
		syncErrors,
		initialize,
		loadDisplayModelsFromIndexedDB,
		getDisplayModel,
		ensureDisplayModelAvailable,
		refreshCloudModels,
		uploadDisplayModel,
		deleteCloudDisplayModel: deleteCloudDisplayModelById,
		addDisplayModel,
		renameDisplayModel,
		removeDisplayModel,
		resetDisplayModels,
		onDisplayModelsDeleted: displayModelsDeleted.on
	};
});

export { DisplayModelFormat, presetLive2dProUrl, presetLive2dFreeUrl, presetLive2dPreview, presetLive2dChanUrl, presetVrmAvatarAUrl, presetVrmAvatarAPreview, presetVrmAvatarBUrl, presetVrmAvatarBPreview, syncableFormats, displayModelsPresets, useDisplayModelsStore };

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
