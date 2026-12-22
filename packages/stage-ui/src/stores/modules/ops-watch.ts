/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";

/** Hard bounds, so a hallucinating ops model cannot make her talk every second. */
var OPS_CADENCE_BOUNDS = {
	thoughtsMinGapMs: [3e5, 72e5],
	extractIntervalMs: [3e4, 6e5],
	digestIntervalMs: [6e4, 18e5],
	turnoverMaxMessages: [50, 500]
};
var OPS_CADENCE_KEYS = Object.keys(OPS_CADENCE_BOUNDS);
/**
* Which knobs actually move a timer in this build.
*
* A knob the prompt offers but nothing reads is a lie: the ops model "adjusts" it,
* the log says it adjusted it, and her behaviour does not change. So each key has
* to name its consumer, and the ones without one are recorded as `pending` by the
* runner instead of being reported as applied.
*
* - `thoughtsMinGapMs` → `useSelfThoughtStore().config.minGapMs` (planThought reads it
*   on every tick, so a write lands on the next decision, not on the next boot).
* - `turnoverMaxMessages` → `settings/session-turnover/max-messages`, the exact key
*   `useSessionTurnoverStore` builds its `limits` from.
* - `extractIntervalMs` / `digestIntervalMs` → nothing yet: `useMemoryExtraction` and
*   `useHistoryDigest` capture `options.intervalMs` at construction and never re-arm,
*   so writing a value here would not reach `setInterval`. Those two files belong to
*   the memory owners; until they read this store there is no honest way to honour them.
*/
var OPS_CADENCE_LIVE = {
	thoughtsMinGapMs: true,
	turnoverMaxMessages: true,
	extractIntervalMs: false,
	digestIntervalMs: false
};
/** The key `useSessionTurnoverStore` reads, so a turnover change lands on its `limits`. */
var TURNOVER_MAX_MESSAGES_KEY = "settings/session-turnover/max-messages";
/** Where the gap used to live before every knob moved into one object. */
var LEGACY_THOUGHT_GAP_KEY = "settings/ops/cadence/thoughts-min-gap-ms";
var DEFAULT_OPS_INTERVAL_MS = 9e5;
/** A check every ten seconds is a bill; a check once a day is a decoration. */
var OPS_INTERVAL_BOUNDS = [6e4, 864e5];
var DEFAULT_OPS_TIMEOUT_MS = 9e4;
/** Bounded so `running` cannot stay true for the rest of the session. */
var OPS_TIMEOUT_BOUNDS = [1e4, 6e5];
function clampOne(key, value) {
	if (value === null || value === void 0 || value === "") return void 0;
	const n = Number(value);
	if (!Number.isFinite(n)) return void 0;
	const [min, max] = OPS_CADENCE_BOUNDS[key];
	return Math.round(Math.min(max, Math.max(min, n)));
}
/** Keep only the knobs it is allowed to touch, and keep them inside the bounds. */
function clampCadence(raw) {
	if (!raw || typeof raw !== "object") return {};
	const input = raw;
	const out = {};
	for (const key of OPS_CADENCE_KEYS) {
		if (!(key in input)) continue;
		const value = clampOne(key, input[key]);
		if (value !== void 0) out[key] = value;
	}
	return out;
}
/**
* How often the check itself runs. The setting is user-editable, so it arrives as
* whatever localStorage held — a string, a zero, a NaN — and a timer built from that
* either fires on every frame or never fires at all.
*/
function clampOpsIntervalMs(value, fallback = DEFAULT_OPS_INTERVAL_MS) {
	if (value === null || value === void 0 || value === "") return fallback;
	const n = Number(value);
	if (!Number.isFinite(n) || n <= 0) return fallback;
	const [min, max] = OPS_INTERVAL_BOUNDS;
	return Math.round(Math.min(max, Math.max(min, n)));
}
/** How long one check may take before it is abandoned. */
function clampOpsTimeoutMs(value, fallback = DEFAULT_OPS_TIMEOUT_MS) {
	if (value === null || value === void 0 || value === "") return fallback;
	const n = Number(value);
	if (!Number.isFinite(n) || n <= 0) return fallback;
	const [min, max] = OPS_TIMEOUT_BOUNDS;
	return Math.round(Math.min(max, Math.max(min, n)));
}
/**
* Run `work` with a hard deadline.
*
* The ops track has one `running` flag. A model call that never settles leaves it
* stuck at true, and every later check returns "already checking" for the rest of
* the session — the track looks alive and is dead. So the deadline aborts the work
* and the caller releases the flag in `finally`, no matter what the promise does.
*/
async function withTimeout(work, timeoutMs = DEFAULT_OPS_TIMEOUT_MS) {
	const limit = clampOpsTimeoutMs(timeoutMs);
	const controller = new AbortController();
	let timer;
	const expiry = new Promise((resolve) => {
		timer = setTimeout(() => {
			try {
				controller.abort();
			} catch {}
			resolve({ timedOut: true });
		}, limit);
	});
	const running = Promise.resolve().then(() => work(controller.signal)).then((value) => ({
		timedOut: false,
		value
	}));
	try {
		return await Promise.race([running, expiry]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
/** Total unread across conversations, ignoring anything that is not a count. */
function sumUnreadCounts(list) {
	let total = 0;
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const n = Number(item.unreadCount);
		if (Number.isFinite(n) && n > 0) total += Math.floor(n);
	}
	return total;
}
/**
* Write a setting the way a VueUse `useLocalStorage` ref hears about it.
*
* `storage` events do not fire in the window that wrote them, so a ref created at
* boot keeps the old value until reload — which is exactly the "the ops model turned
* the knob and nothing happened" failure. A synthetic event carries the same payload
* to the listeners in this window, so a store that is already running picks it up.
*
* Returns false when there is no usable storage (server render, a test without a DOM).
*/
function applyLocalStorageKnob(key, value, host) {
	const target = host ?? globalThis;
	const storage = target?.localStorage;
	if (!storage || typeof storage.setItem !== "function" || typeof storage.getItem !== "function") return false;
	try {
		const next = String(value);
		const previous = storage.getItem(key);
		storage.setItem(key, next);
		const StorageEventCtor = target.StorageEvent ?? globalThis.StorageEvent;
		if (StorageEventCtor && typeof target.dispatchEvent === "function") target.dispatchEvent(new StorageEventCtor("storage", {
			key,
			newValue: next,
			oldValue: previous,
			storageArea: storage,
			url: globalThis.location?.href
		}));
		return true;
	} catch {
		return false;
	}
}
var NOTES_MAX = 4;
var NOTE_CHARS = 160;
/**
* Read its answer. Anything unusable comes back as `unknown` rather than throwing —
* a broken ops model must never take the app down with it.
*/
function parseOpsVerdict(raw) {
	const text = String(raw ?? "").replace(/```[a-z]*\n?/gi, "").trim();
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return {
		verdict: "unknown",
		notes: [],
		cadence: {}
	};
	let parsed;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return {
			verdict: "unknown",
			notes: [],
			cadence: {}
		};
	}
	const body = parsed;
	return {
		verdict: body.verdict === "ok" || body.verdict === "adjust" || body.verdict === "alert" ? body.verdict : "unknown",
		notes: Array.isArray(body.notes) ? body.notes.map((note) => String(note ?? "").trim()).filter(Boolean).slice(0, NOTES_MAX).map((note) => note.length > NOTE_CHARS ? `${note.slice(0, 159)}…` : note) : [],
		cadence: clampCadence(body.cadence)
	};
}
function composeOpsPrompt(snapshot) {
	const bounds = OPS_CADENCE_KEYS.map((key) => `- ${key}: ${OPS_CADENCE_BOUNDS[key][0]}…${OPS_CADENCE_BOUNDS[key][1]}（毫秒；turnoverMaxMessages 是条数）`).join("\n");
	const unread = snapshot.qqUnreadKnown === false ? `${snapshot.qqUnread}（QQ 桥接没应答，这个数不可信）` : String(snapshot.qqUnread);
	return [
		"你是这台机器上那个陪聊程序的运维。你不参与对话，也看不到对话内容，只能看到下面这些数字。",
		"你的工作：判断她现在的节奏是否合适，必要时只调下面这几个参数，别的都不许做。",
		"",
		"当前状态：",
		`- 已运行：${Math.round(snapshot.uptimeMinutes)} 分钟`,
		`- 会话数：${snapshot.sessions}，当前会话消息：${snapshot.activeSessionMessages}`,
		`- 记忆条数：${snapshot.memories}，图像记忆：${snapshot.memoryImages}`,
		`- 未读 QQ 会话数：${unread}`,
		`- 今天：${snapshot.todayTurns} 轮，${snapshot.todayTokens} token，约 $${snapshot.todayCostUsd.toFixed(4)}`,
		`- 上次换窗口：${snapshot.lastTurnover}`,
		`- 本地语音服务：${snapshot.speechLocalHealthy ? "正常" : "没应答"}`,
		"",
		"你可以调的参数（不填就是不动）：",
		bounds,
		"",
		"判断原则：",
		"- 花钱快（今天 token 很高）就先压节奏，别急着让人更频繁地说话。",
		"- 当前会话消息很多、又没换过窗口，就把 turnoverMaxMessages 调低一点。",
		"- 本地语音服务没应答不是你能修的，写进 notes 就行。",
		"- 没有明显问题时 verdict 给 ok，cadence 留空。",
		"",
		"只输出一个 JSON，不要解释，不要代码块：",
		"{\"verdict\":\"ok|adjust|alert\",\"notes\":[\"一句话\"],\"cadence\":{}}"
	].join("\n");
}
var OPS_LOG_MAX = 50;
/** Carry a gap set under the old single-key layout into the merged object, once. */
function seedCadence() {
	try {
		const legacy = globalThis.localStorage?.getItem(LEGACY_THOUGHT_GAP_KEY);
		const n = Number(legacy);
		if (Number.isFinite(n) && n > 0) return clampCadence({ thoughtsMinGapMs: n });
	} catch {}
	return {};
}
/**
* The switch. A runner that starts before anyone ever flipped it can tell "never
* decided" (key absent) from "turned off" (key present, false) — the difference
* between honouring the old always-on behaviour and resurrecting something the
* owner turned off on purpose.
*/
var OPS_ENABLED_KEY = "settings/ops/enabled";
var useOpsWatchStore = defineStore("ops-watch", () => {
	const enabled = useLocalStorage(OPS_ENABLED_KEY, false);
	const intervalMs = useLocalStorage("settings/ops/interval-ms", DEFAULT_OPS_INTERVAL_MS);
	const log = useLocalStorage("settings/ops/log", []);
	/** Every knob the ops model may have set, one object, already clamped. */
	const cadence = useLocalStorage("settings/ops/cadence", seedCadence());
	/** What the runner should arm its timer with, whatever the setting holds. */
	const effectiveIntervalMs = computed(() => clampOpsIntervalMs(intervalMs.value));
	const last = computed(() => log.value[log.value.length - 1]);
	/** Backwards-compatible view of the one knob that used to have its own key. */
	const thoughtsMinGapMs = computed({
		get: () => cadence.value.thoughtsMinGapMs ?? 0,
		set: (value) => {
			const next = clampCadence({ thoughtsMinGapMs: value });
			cadence.value = {
				...cadence.value,
				...next
			};
		}
	});
	function appendLog(entry) {
		log.value = [...log.value, entry].slice(-50);
	}
	/**
	* Store the whitelisted, bounded part of an answer. Returns the keys that were
	* accepted so the runner can say which of them reached a timer.
	*/
	function applyCadence(raw) {
		const next = clampCadence(raw);
		const accepted = Object.keys(next);
		if (accepted.length) cadence.value = {
			...cadence.value,
			...next
		};
		return accepted;
	}
	function resetCadence() {
		cadence.value = {};
	}
	function forget() {
		log.value = [];
	}
	return {
		enabled,
		intervalMs,
		effectiveIntervalMs,
		log,
		last,
		cadence,
		thoughtsMinGapMs,
		applyCadence,
		resetCadence,
		appendLog,
		forget
	};
});

export { OPS_CADENCE_BOUNDS, OPS_CADENCE_KEYS, OPS_CADENCE_LIVE, TURNOVER_MAX_MESSAGES_KEY, LEGACY_THOUGHT_GAP_KEY, DEFAULT_OPS_INTERVAL_MS, OPS_INTERVAL_BOUNDS, DEFAULT_OPS_TIMEOUT_MS, OPS_TIMEOUT_BOUNDS, clampOne, clampCadence, clampOpsIntervalMs, clampOpsTimeoutMs, withTimeout, sumUnreadCounts, applyLocalStorageKnob, NOTES_MAX, NOTE_CHARS, parseOpsVerdict, composeOpsPrompt, OPS_LOG_MAX, seedCadence, OPS_ENABLED_KEY, useOpsWatchStore };
