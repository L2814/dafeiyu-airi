/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";

/**
* A conversation that runs for weeks cannot keep every turn in the prompt.
* Upstream has a hard cut (`getContextWindow`), and its default is `-1`: send
* everything. Measured on this machine a 40-turn chat cost 20k tokens in
* history alone, and the older half was mostly "嗯" and weather talk.
*
* So the older half is folded into a short first-person digest, and only the
* last `DIGEST_KEEP_TURNS` turns travel verbatim. The digest is written by her
* own model, in her own voice, because a bullet list of topics reads like a
* log file and she starts answering like one.
*/
var DIGEST_KEEP_TURNS = 24;
var DIGEST_MIN_NEW_TURNS = 4;
var MAX_DIGEST_CHARS = 800;
var MAX_DIGEST_SESSIONS = 20;
/** The text of a stored message, whether it arrives as a string, content parts, or slices. */
function textOfDigestMessage(message) {
	const content = message.content;
	if (typeof content === "string") return content.trim();
	if (Array.isArray(content)) return content.map((part) => part && typeof part === "object" && part.type === "text" ? String(part.text ?? "") : "").join("").trim();
	return "";
}
/** Counts the turns (one owner message each) a history holds. */
function countTurns(messages) {
	return messages.filter((message) => message.role === "user").length;
}
/**
* The messages older than the last `keepTurns` owner turns. Those are the ones
* the runtime stops sending, so they are exactly what a digest has to carry.
*/
function selectOlderMessages(messages, keepTurns = 24) {
	if (keepTurns <= 0) return [...messages];
	let seen = 0;
	for (let index = messages.length - 1; index >= 0; index--) {
		if (messages[index].role !== "user") continue;
		seen += 1;
		if (seen > keepTurns) {
			let end = index + 1;
			while (end < messages.length && messages[end].role !== "user") end += 1;
			return messages.slice(0, end);
		}
	}
	return [];
}
function composeDigestPrompt(lines, previousDigest) {
	const transcript = lines.map((line) => `${line.role === "user" ? "主人" : "你"}: ${line.text}`).join("\n");
	const carried = previousDigest?.trim();
	return [
		"把下面这段旧对话压成你自己的一段记忆，用第一人称、口语，像你回头想事情。",
		"",
		"规则：",
		"- 只留三类：他的事、你答应过的事、你们之间发生过的事。",
		"- 六行以内，每行一句，不要编号，不要标题，不要总结陈词。",
		"- 具体到能认出来（「他说咖啡豆快没了」而不是「聊了生活」）。",
		"- 用你平时说话的语气，像自己嘀咕，不像在写记录。",
		"- 别出现「对话」「聊天记录」「总结」「沟通」「互动」「用户」这些词——那是记录员的口吻，不是你。",
		"- 不确定的宁可不写。",
		carried ? "\n你之前已经记下的（把它一起压，别重复写两遍）：" : "",
		carried ?? "",
		"",
		"旧对话：",
		transcript,
		"",
		"只回这段记忆本身，不要开场白。"
	].filter((line) => line !== void 0).join("\n");
}
/** Accepts what a model actually returns: fences, a leading apology, a trailing question. */
/** Words only a note-taker uses; a real recollection never needs them. */
var REPORT_VOICE = /(?:对话中|聊天记录|本次对话|总结|沟通|互动|交流记录|用户)/;
function parseDigest(raw, maxChars = 800) {
	if (!raw) return "";
	let text = raw.trim();
	const fence = text.match(/```(?:[a-z]*)\n([\s\S]*?)```/i);
	if (fence?.[1]) text = fence[1].trim();
	const joined = text.split("\n").map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, "").trim()).filter((line) => line.length > 0).filter((line) => !/^(?:好的|下面是|这段记忆|希望|以上)/.test(line)).filter((line) => !REPORT_VOICE.test(line)).slice(0, 8).join("\n");
	return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}
function shouldDigest(input) {
	const keepTurns = input.keepTurns ?? 24;
	if (!input.enabled) return {
		digest: false,
		reason: "off"
	};
	if (input.turnCount <= keepTurns) return {
		digest: false,
		reason: "history still fits"
	};
	if (input.messageCount - input.coveredMessages < 8) return {
		digest: false,
		reason: "nothing new to fold in"
	};
	return { digest: true };
}
var useHistoryDigestStore = defineStore("history-digest", () => {
	const enabled = useLocalStorage("settings/history-digest/enabled", true);
	const entries = useLocalStorage("settings/history-digest/entries", {});
	const keepTurns = useLocalStorage("settings/history-digest/keep-turns", 24);
	function digestOf(sessionId) {
		return entries.value[sessionId]?.digest ?? "";
	}
	function coveredOf(sessionId) {
		return entries.value[sessionId]?.coveredMessages ?? 0;
	}
	/** The system-prompt block, or nothing when this session has no folded history yet. */
	function prompt(sessionId) {
		if (!enabled.value) return "";
		const digest = digestOf(sessionId);
		if (!digest) return "";
		return `\n## 更早的对话（你已经翻过一遍的，不是原话）\n${digest}\n`;
	}
	function remember(sessionId, digest, coveredMessages, at = Date.now()) {
		const next = {
			...entries.value,
			[sessionId]: {
				digest,
				coveredMessages,
				updatedAt: at
			}
		};
		const ordered = Object.entries(next).sort((left, right) => right[1].updatedAt - left[1].updatedAt);
		entries.value = Object.fromEntries(ordered.slice(0, 20));
	}
	function forget(sessionId) {
		const next = { ...entries.value };
		delete next[sessionId];
		entries.value = next;
	}
	return {
		enabled,
		entries,
		keepTurns,
		digestOf,
		coveredOf,
		prompt,
		remember,
		forget
	};
});
/** Normalise for comparison: no whitespace, no punctuation, no leading tone marker. */
function normalizeLine(text) {
	return text.replace(/^[\[【][^\]】]*[\]】]/, "").replace(/[\s。！？!?…~～，,、；;：:"'“”‘’]/g, "");
}
/**
* A digest is supposed to paraphrase. When the model copies a reply word for word instead, the digest becomes a
* script: it sits in the system prompt every turn, so the companion answers with that line forever. Lines that match
* an earlier reply exactly are therefore dropped — a verbatim copy carries no memory worth keeping.
*/
function dropVerbatimLines(digest, replies) {
	const originals = new Set(replies.map(normalizeLine).filter((line) => line.length >= 6));
	if (!originals.size) return digest;
	return digest.split("\n").filter((line) => {
		const key = normalizeLine(line);
		return key.length > 0 && !originals.has(key);
	}).join("\n");
}

export { DIGEST_KEEP_TURNS, DIGEST_MIN_NEW_TURNS, MAX_DIGEST_CHARS, MAX_DIGEST_SESSIONS, textOfDigestMessage, countTurns, selectOlderMessages, composeDigestPrompt, REPORT_VOICE, parseDigest, shouldDigest, useHistoryDigestStore, normalizeLine, dropVerbatimLines };
