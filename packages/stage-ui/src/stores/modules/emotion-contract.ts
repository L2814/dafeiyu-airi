/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref } from "vue";
import { defineStore } from "pinia";

/** Where each emotion sits in (valence, arousal). The state machine reads the
*  nearest one back out, so the label always agrees with the coordinates. */
var EMOTION_PROTOTYPES = {
	neutral: {
		valence: 0,
		arousal: .3
	},
	happy: {
		valence: .6,
		arousal: .5
	},
	excited: {
		valence: .7,
		arousal: .85
	},
	calm: {
		valence: .3,
		arousal: .15
	},
	affectionate: {
		valence: .7,
		arousal: .35
	},
	proud: {
		valence: .6,
		arousal: .55
	},
	curious: {
		valence: .2,
		arousal: .55
	},
	sad: {
		valence: -.6,
		arousal: .25
	},
	lonely: {
		valence: -.4,
		arousal: .2
	},
	anxious: {
		valence: -.5,
		arousal: .7
	},
	angry: {
		valence: -.7,
		arousal: .8
	},
	embarrassed: {
		valence: -.2,
		arousal: .6
	}
};
/** The contract itself: event → nudge. Positive valence pleasant, negative not;
*  arousal up = more activated; intensity up = felt more strongly. `leans` is the
*  emotion the event names — a praise IS happy, an insult IS angry — so the label
*  comes straight from the event rather than being guessed back out of coordinates
*  (a single small nudge from neutral sits nearer `curious` than `happy`, which
*  read wrong). The coordinates still carry strength and drive the fade. */
var EMOTION_CONTRACT = {
	pet: {
		valence: .3,
		arousal: .1,
		intensity: .3,
		leans: "affectionate"
	},
	praise: {
		valence: .35,
		arousal: .15,
		intensity: .3,
		leans: "happy"
	},
	thanks: {
		valence: .25,
		arousal: .05,
		intensity: .2,
		leans: "affectionate"
	},
	gift: {
		valence: .4,
		arousal: .25,
		intensity: .4,
		leans: "excited"
	},
	greeting: {
		valence: .15,
		arousal: .1,
		intensity: .15,
		leans: "happy"
	},
	shared_moment: {
		valence: .3,
		arousal: .1,
		intensity: .25,
		leans: "affectionate"
	},
	comfort: {
		valence: .2,
		arousal: -.1,
		intensity: .2,
		leans: "calm"
	},
	task_done: {
		valence: .3,
		arousal: .1,
		intensity: .3,
		leans: "proud"
	},
	question: {
		valence: .05,
		arousal: .15,
		intensity: .1,
		leans: "curious"
	},
	tease: {
		valence: .1,
		arousal: .2,
		intensity: .2,
		leans: "embarrassed"
	},
	farewell: {
		valence: -.1,
		arousal: -.1,
		intensity: .1,
		leans: "lonely"
	},
	ignored: {
		valence: -.25,
		arousal: -.1,
		intensity: .25,
		leans: "lonely"
	},
	task_fail: {
		valence: -.25,
		arousal: .1,
		intensity: .3,
		leans: "sad"
	},
	criticism: {
		valence: -.3,
		arousal: .15,
		intensity: .3,
		leans: "sad"
	},
	insult: {
		valence: -.45,
		arousal: .3,
		intensity: .45,
		leans: "angry"
	}
};
var EMOTION_LABEL_ZH = {
	neutral: "平静",
	happy: "开心",
	excited: "兴奋",
	calm: "安宁",
	affectionate: "亲昵",
	proud: "得意",
	curious: "好奇",
	sad: "难过",
	lonely: "有点孤单",
	anxious: "不安",
	angry: "生气",
	embarrassed: "不好意思"
};
var EMOTION_EVENT_ZH = {
	pet: "被摸了摸",
	praise: "被夸了",
	thanks: "被道谢",
	gift: "收到小心意",
	greeting: "有人打招呼",
	shared_moment: "一起经历了件事",
	comfort: "被安慰了",
	task_done: "做成了一件事",
	question: "被问到问题",
	tease: "被逗了",
	farewell: "有人要走了",
	ignored: "被冷落了",
	task_fail: "一件事没做成",
	criticism: "被说了",
	insult: "被冒犯了"
};
/** Below this intensity she reads as neutral — a feeling too faint to name. */
var EMOTION_NEUTRAL_FLOOR = .15;
var BASELINE_AROUSAL = .3;
var clamp = (value, low, high) => Math.min(high, Math.max(low, value));
function baselineEmotion(now) {
	return {
		primary: "neutral",
		valence: 0,
		arousal: BASELINE_AROUSAL,
		intensity: 0,
		reason: "",
		updatedAt: now
	};
}
/** Read a label back out of raw coordinates — the nearest prototype, or neutral
*  when the feeling is faint. The live state names its mood from the event (see
*  applyEvent); this is the coordinate reader for legacy persisted states and any
*  preview that only has numbers. */
function primaryOf(valence, arousal, intensity) {
	if (intensity < .15) return "neutral";
	let best = "neutral";
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const label of Object.keys(EMOTION_PROTOTYPES)) {
		if (label === "neutral") continue;
		const proto = EMOTION_PROTOTYPES[label];
		const distance = (proto.valence - valence) ** 2 + (proto.arousal - arousal) ** 2;
		if (distance < bestDistance) {
			bestDistance = distance;
			best = label;
		}
	}
	return best;
}
/** Relax the state toward the calm baseline by however much time has passed. Pure. */
function decayEmotion(state, now) {
	const elapsed = Math.max(0, (now - state.updatedAt) / 1e3);
	if (elapsed === 0) return state;
	const factor = .5 ** (elapsed / 120);
	const valence = clamp(state.valence * factor, -1, 1);
	const arousal = clamp(BASELINE_AROUSAL + (state.arousal - BASELINE_AROUSAL) * factor, 0, 1);
	const intensity = clamp(state.intensity * factor, 0, 1);
	return {
		primary: intensity < .15 ? "neutral" : state.primary,
		valence,
		arousal,
		intensity,
		reason: intensity < .15 ? "" : state.reason,
		updatedAt: now
	};
}
/** Fold one event into the state: decay to now, then apply the contract's nudge. Pure. */
function applyEvent(state, event, now, reason) {
	const decayed = decayEmotion(state, now);
	const nudge = EMOTION_CONTRACT[event];
	const valence = clamp(decayed.valence + nudge.valence, -1, 1);
	const arousal = clamp(decayed.arousal + nudge.arousal, 0, 1);
	const intensity = clamp(decayed.intensity + nudge.intensity, 0, 1);
	return {
		primary: intensity < .15 ? "neutral" : nudge.leans,
		valence,
		arousal,
		intensity,
		reason: reason?.trim() || EMOTION_EVENT_ZH[event],
		updatedAt: now
	};
}
/** The prompt line for the current mood, or empty when she is essentially neutral.
*  Factual and bounded: it tells her how she feels and why, and asks for a natural
*  rather than performed expression. */
function emotionPromptLine(state) {
	if (state.intensity < .15 || state.primary === "neutral") return "";
	const strength = Math.round(state.intensity * 100);
	const why = state.reason ? `起因：${state.reason}。` : "";
	return `【当前心情】${EMOTION_LABEL_ZH[state.primary]}（强度约 ${strength}%）。${why}让这份心情自然影响你的语气和用词，真实就好，别夸张表演，也别每句都提它。`;
}
var STORAGE_KEY = "settings/emotion-contract/state";
var EMOTION_STORAGE_KEY = STORAGE_KEY;
function loadState() {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return void 0;
		const parsed = JSON.parse(raw);
		if (typeof parsed.valence !== "number" || typeof parsed.arousal !== "number" || typeof parsed.intensity !== "number") return void 0;
		const now = Date.now();
		return decayEmotion({
			primary: parsed.primary ?? primaryOf(parsed.valence, parsed.arousal, parsed.intensity),
			valence: parsed.valence,
			arousal: parsed.arousal,
			intensity: parsed.intensity,
			reason: parsed.reason ?? "",
			updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : now
		}, now);
	} catch {
		return;
	}
}
var useEmotionContractStore = defineStore("emotion-contract", () => {
	const state = ref(loadState() ?? baselineEmotion(Date.now()));
	const enabled = ref(true);
	function persist() {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(state.value));
		} catch {}
	}
	/** Fold an event into her mood. `reason` overrides the default event wording. */
	function apply(event, reason) {
		state.value = applyEvent(state.value, event, Date.now(), reason);
		persist();
	}
	/** Let time pass. Call on a slow clock so a mood fades even when nothing happens. */
	function tick() {
		const next = decayEmotion(state.value, Date.now());
		if (next !== state.value) {
			state.value = next;
			persist();
		}
	}
	function reset() {
		state.value = baselineEmotion(Date.now());
		persist();
	}
	/** Re-read the persisted mood. The pet window and the main stage are separate
	*  renderers sharing one localStorage; this is how a feeling felt in one window
	*  reaches the other. */
	function reload() {
		const next = loadState();
		if (next) state.value = next;
	}
	return {
		state,
		enabled,
		apply,
		tick,
		reset,
		reload,
		line: computed(() => enabled.value ? emotionPromptLine(state.value) : "")
	};
});

export { EMOTION_PROTOTYPES, EMOTION_CONTRACT, EMOTION_LABEL_ZH, EMOTION_EVENT_ZH, EMOTION_NEUTRAL_FLOOR, BASELINE_AROUSAL, clamp, baselineEmotion, primaryOf, decayEmotion, applyEvent, emotionPromptLine, STORAGE_KEY, EMOTION_STORAGE_KEY, loadState, useEmotionContractStore };
