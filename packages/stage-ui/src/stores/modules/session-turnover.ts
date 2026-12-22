/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";

var DEFAULT_TURNOVER_LIMITS = {
	maxMessages: 200,
	maxAgeHours: 8,
	pressureRatio: .08,
	pressureMinTurns: 20
};
function limitsOf(limits) {
	return {
		...DEFAULT_TURNOVER_LIMITS,
		...limits ?? {}
	};
}
/**
* Decide whether this conversation should hand over. Pressure is checked before
* length and age because it is the one that costs money right now.
*/
function evaluateTurnover(situation) {
	const limits = limitsOf(situation.limits);
	if (situation.pressureRatio >= limits.pressureRatio && situation.turnCount >= limits.pressureMinTurns) return {
		rotate: true,
		reason: `context pressure ${(situation.pressureRatio * 100).toFixed(1)}% over ${limits.pressureRatio * 100}%`
	};
	if (situation.messageCount >= limits.maxMessages) return {
		rotate: true,
		reason: `${situation.messageCount} messages, limit ${limits.maxMessages}`
	};
	if (situation.ageMs >= limits.maxAgeHours * 60 * 6e4) return {
		rotate: true,
		reason: `${(situation.ageMs / 36e5).toFixed(1)}h old, limit ${limits.maxAgeHours}h`
	};
	return {
		rotate: false,
		reason: "the conversation still has room"
	};
}
var HANDOFF_MAX_CHARS = 900;
/**
* Ask for the handover note: what happened here that she should still know in
* the new conversation. Not a summary of the transcript — the transcript is
* gone; this is what would hurt to forget.
*/
function composeHandoffPrompt(lines) {
	return [
		"这段对话太长了，要换一个新的窗口继续聊。请把它里面「换过去之后还应该记得」的事写下来。",
		"用第一人称，像自己记在本子上，不要写成会议纪要。",
		"要写的：你们约好的事、他最近的状况、你们之间的称呼和梗、还没聊完的话题。",
		"不要写的：寒暄、重复过很多遍的话、你自己当时的语气。",
		"最多六行，一行一件事，不要编号，不要用「对话」「聊天记录」「总结」这类词。",
		"如果确实没什么值得带走的，就只回「嗯。」",
		"",
		"对话如下：",
		lines.map((line) => String(line ?? "").trim()).filter(Boolean).slice(-120).join("\n")
	].join("\n");
}
/** Take the model's answer and keep only lines that read like her own notes. */
function parseHandoff(raw) {
	const text = String(raw ?? "").replace(/```[a-z]*\n?/gi, "").replace(/^\s*(?:[-*+]\s+|\d+[.)、]\s*)/gm, "").trim();
	if (!text || /^嗯[。.]?$/.test(text)) return "";
	const dropped = /(?:对话中|聊天记录|本次对话|总结|沟通|互动|交流记录|用户)/;
	const kept = text.split("\n").map((line) => line.trim()).filter((line) => line && !dropped.test(line)).slice(0, 8);
	if (!kept.length) return "";
	const joined = kept.join("\n");
	return joined.length > 900 ? `${joined.slice(0, 899)}…` : joined;
}
/**
* Rotating a session is destructive (the old window stops being the one you talk
* in), so it stays off until someone turns it on. The switch lives in
* localStorage so it survives restarts and can be flipped without a rebuild.
*/
var useSessionTurnoverStore = defineStore("session-turnover", () => {
	const enabled = useLocalStorage("settings/session-turnover/enabled", false);
	const maxMessages = useLocalStorage("settings/session-turnover/max-messages", DEFAULT_TURNOVER_LIMITS.maxMessages);
	const maxAgeHours = useLocalStorage("settings/session-turnover/max-age-hours", DEFAULT_TURNOVER_LIMITS.maxAgeHours);
	const lastRotatedAt = useLocalStorage("settings/session-turnover/last-at", 0);
	const limits = computed(() => ({
		...DEFAULT_TURNOVER_LIMITS,
		maxMessages: Number(maxMessages.value) || DEFAULT_TURNOVER_LIMITS.maxMessages,
		maxAgeHours: Number(maxAgeHours.value) || DEFAULT_TURNOVER_LIMITS.maxAgeHours
	}));
	function markRotated(at = Date.now()) {
		lastRotatedAt.value = at;
	}
	return {
		enabled,
		limits,
		lastRotatedAt,
		markRotated
	};
});

export { DEFAULT_TURNOVER_LIMITS, limitsOf, evaluateTurnover, HANDOFF_MAX_CHARS, composeHandoffPrompt, parseHandoff, useSessionTurnoverStore };
