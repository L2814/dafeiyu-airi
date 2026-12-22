/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";

var DEFAULT_THOUGHT_CONFIG = {
	enabled: true,
	minGapMs: 12e5,
	maxPerHour: 2,
	quietFromHour: 1,
	quietToHour: 7
};
var MAX_REMEMBERED_THOUGHTS = 50;
function hourOf(at) {
	return new Date(at).getHours();
}
/** Whether `hour` falls in the quiet window, which wraps midnight when `from > to`. */
function isQuietHour(hour, config) {
	const { quietFromHour: from, quietToHour: to } = config;
	if (from === to) return false;
	return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}
/**
* Whether she should say something now.
*
* The reasons are returned even when nothing happens: a log line saying why she
* stayed quiet is what makes "she never speaks up" and "she speaks too much"
* both debuggable.
*/
var EVENING_FROM_HOUR = 21;
var EVENING_QUIET_MS = 72e5;
var MORNING_FROM_HOUR = 6;
var MORNING_TO_HOUR = 10;
var ABSENCE_MS = 144e5;
/**
* Why now, if the moment is the reason. Morning counts only when the owner has not written yet today and she has not
* already spoken today — otherwise every morning starts with the same line.
*/
function pickOccasion(situation) {
	const hour = hourOf(situation.now);
	if (hour >= MORNING_FROM_HOUR && hour < MORNING_TO_HOUR) {
		const startOfDay = new Date(situation.now).setHours(0, 0, 0, 0);
		const ownerQuietToday = typeof situation.lastOwnerMessageAt !== "number" || situation.lastOwnerMessageAt < startOfDay;
		const alreadySpokeToday = situation.recentThoughts.some((at) => at >= startOfDay);
		if (ownerQuietToday && !alreadySpokeToday) return "morning";
	}
	if (hour >= EVENING_FROM_HOUR && hour < 25) {
		const sinceLast = typeof situation.lastMessageAt === "number" ? situation.now - situation.lastMessageAt : Number.POSITIVE_INFINITY;
		const alreadySpokeRecently = situation.recentThoughts.some((at) => situation.now - at < ABSENCE_MS);
		if (sinceLast >= EVENING_QUIET_MS && !alreadySpokeRecently) return "evening";
	}
	if (typeof situation.lastMessageAt === "number" && situation.now - situation.lastMessageAt >= ABSENCE_MS) return "absence";
}
function planThought(situation, config = DEFAULT_THOUGHT_CONFIG) {
	if (!config.enabled) return {
		think: false,
		reason: "off"
	};
	if (!situation.visible) return {
		think: false,
		reason: "nobody is looking at the window"
	};
	if (situation.busy) return {
		think: false,
		reason: "a turn is running"
	};
	if (!situation.hasModel) return {
		think: false,
		reason: "no model is selected"
	};
	if (isQuietHour(hourOf(situation.now), config)) return {
		think: false,
		reason: "quiet hours"
	};
	if (typeof situation.lastMessageAt === "number") {
		const sinceLast = situation.now - situation.lastMessageAt;
		if (sinceLast < config.minGapMs) return {
			think: false,
			reason: `the conversation moved ${Math.round(sinceLast / 1e3)}s ago`
		};
	}
	const withinHour = situation.recentThoughts.filter((at) => situation.now - at < 36e5).length;
	if (withinHour >= config.maxPerHour) return {
		think: false,
		reason: `she already spoke up ${withinHour}× this hour`
	};
	return {
		think: true,
		occasion: pickOccasion(situation)
	};
}
/** `凌晨四点十七分`, so the nudge reads like a moment rather than a timestamp. */
function clockWords(now) {
	const date = new Date(now);
	const hour = date.getHours();
	const minute = date.getMinutes();
	return `${hour < 5 ? "凌晨" : hour < 8 ? "早上" : hour < 11 ? "上午" : hour < 13 ? "中午" : hour < 17 ? "下午" : hour < 20 ? "傍晚" : "晚上"}${hour === 0 ? 12 : hour > 12 ? hour - 12 : hour}点${minute === 0 ? "整" : `${minute}分`}`;
}
/**
* The nudge that starts her own turn.
*
* It says plainly that the owner did not write it: a model that reads it as a
* message would answer the message instead of thinking for itself. It also asks
* for one short line — a thought that arrives as a report is not company.
*/
function composeThoughtPrompt(options) {
	const owner = options.ownerName?.trim() || "主人";
	const opening = options.occasion === "morning" ? `现在${clockWords(options.now)}，天亮了，${owner}还没说话。你想开口，但不是打招呼。` : options.occasion === "evening" ? `现在${clockWords(options.now)}，一天快过完了，${owner}有一阵没出声。你想说一句跟这一天的收尾有关的话，不是安排他睡觉。` : options.occasion === "absence" ? `现在${clockWords(options.now)}，屋子里安静了很久，${owner}一直没说话。你不想喊人，只是想说一句自己刚才在干什么。` : `现在${clockWords(options.now)}。你说不出为什么，就是忽然想跟${owner}说句话。`;
	const guard = options.occasion === "morning" ? `别提「早上好」这种客套，也别问要不要起床。` : options.occasion === "evening" ? `别说「早点睡」这种像家长的叮嘱，也别忽然变得深沉。` : options.occasion === "absence" ? `别问「你在吗」、别催、别要求陪。` : `别汇报、别列清单、别总结今天、别重复刚才聊过的。`;
	return [
		`（这不是${owner}说的话。）`,
		opening,
		`说一句就够了，像自言自语被听见那样：${guard}`,
		`要是真没什么想说的，就只回一句「嗯。」`
	].join("\n");
}
var useSelfThoughtStore = defineStore("self-thoughts", () => {
	const config = useLocalStorage("settings/self-thoughts/config", { ...DEFAULT_THOUGHT_CONFIG }, { mergeDefaults: true });
	const recentThoughts = useLocalStorage("settings/self-thoughts/history", [], { listenToStorageChanges: true });
	const lastThoughtAt = computed(() => recentThoughts.value.at(-1));
	function noteThought(at = Date.now()) {
		recentThoughts.value = [...recentThoughts.value, at].slice(-50);
	}
	function forgetThoughts() {
		recentThoughts.value = [];
	}
	return {
		config,
		recentThoughts,
		lastThoughtAt,
		noteThought,
		forgetThoughts
	};
});

export { DEFAULT_THOUGHT_CONFIG, MAX_REMEMBERED_THOUGHTS, hourOf, isQuietHour, EVENING_FROM_HOUR, EVENING_QUIET_MS, MORNING_FROM_HOUR, MORNING_TO_HOUR, ABSENCE_MS, pickOccasion, planThought, clockWords, composeThoughtPrompt, useSelfThoughtStore };
