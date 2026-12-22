/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { ref } from "vue";
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";
import { composeExtractionPrompt } from "./memory-extraction";

/**
* One owner sentence is enough to hold a fact, which is why this does not reuse `EXTRACTION_MIN_LINES`:
* that rule exists because half an exchange says nothing, and a group message is a whole thought.
*/
var QQ_MIN_OWNER_LINES = 1;
/** How many of the owner's lines one request reads. A poll takes the oldest ones it has not read yet. */
var QQ_MAX_OWNER_LINES = 8;
/** How much of one conversation a poll reads. Small enough to stay one cheap bridge call. */
var QQ_RECENT_LIMIT = 20;
/** A short message is a reaction, not a fact. */
var QQ_MIN_TEXT_CHARS = 4;
/** Longer than this is a paste, not something he told her. */
var QQ_MAX_TEXT_CHARS = 800;
/**
* One soak per ten minutes. QQ chatter is continuous and most of it is not worth a model call, so the
* gate is on the pass, not on the conversation: the pass picks the one conversation with new owner lines.
*/
var DEFAULT_QQ_GAP_MS = 6e5;
/** Whether one message is something the owner typed. The owner's account is not the companion's own. */
function isOwnerOwnMessage(message) {
	if (!message.isOwner || message.isSelf) return false;
	const text = (message.text ?? "").trim();
	return text.length >= 4 && text.length <= 800;
}
/**
* Picks the owner's own messages out of a conversation page.
*
* Use when:
* - A poll read a conversation and must decide what, if anything, is worth a model call
*
* Expects:
* - `messages` is in the bridge's order, which is oldest first
* - `since` is the cursor the previous scan left; a message at or before it was already handled
*
* Returns:
* - The oldest new owner lines, up to `limit`, and a cursor just past them. A page that holds more of
*   his lines than one model call reads leaves the rest behind that cursor, so the next poll gets them.
*/
function scanOwnerLines(messages, since = 0, limit = 8) {
	const take = Math.max(1, Math.floor(limit));
	let newest = since;
	const seen = /* @__PURE__ */ new Set();
	const picked = [];
	for (const message of messages) {
		const at = typeof message.at === "number" && Number.isFinite(message.at) ? message.at : 0;
		if (at > newest) newest = at;
		if (!isOwnerOwnMessage(message)) continue;
		if (at <= since) continue;
		const text = message.text.trim().replace(/\s+/g, " ");
		const key = text.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		picked.push({
			at,
			line: {
				role: "user",
				text
			}
		});
	}
	picked.sort((left, right) => left.at - right.at);
	const handled = picked.slice(0, take);
	const cursor = picked.length > take ? handled[handled.length - 1].at : newest;
	return {
		lines: handled.map((item) => item.line),
		cursor,
		remaining: Math.max(0, picked.length - take)
	};
}
/**
* The source tag an entry written from QQ carries.
*
* The index shows descriptions, so the tag goes into the description: 「他上周在群里说过」 and 「他刚刚
* 对我说过」 must not read the same. The body carries it too, because a body is what a run opens when it
* needs the context of one fact.
*
* @example
* qqSourceTag({ key: 'group:123456', label: '工作群' })
* // => '[来自 QQ 群「工作群」]'
*/
function qqSourceTag(input) {
	const kind = input.key.startsWith("group:") ? "群" : input.key.startsWith("private:") ? "私聊" : "会话";
	const label = (input.label ?? "").trim();
	const id = input.key.slice(input.key.indexOf(":") + 1) || input.key;
	return label ? `[来自 QQ ${kind}「${label}」]` : `[来自 QQ ${kind} ${id}]`;
}
/** The same fact, marked with where it was said and who said it. */
function tagQqFact(fact, tag) {
	const room = Math.max(20, 150 - tag.length);
	const description = `${fact.description.trim().slice(0, room)}${tag}`;
	const body = fact.body.trim();
	return {
		...fact,
		description,
		body: body.startsWith(tag) ? body : `${tag} ${body}`,
		speaker: "owner",
		factType: "statement"
	};
}
/** The extraction prompt for a QQ conversation: the desktop rules plus the ones a group chat needs. */
function composeQqExtractionPrompt(lines, existing, where) {
	return composeExtractionPrompt(lines, existing, {
		channel: where,
		extraRules: [
			"这段对话里标着「主人」的行才是主人自己说的话。其他群成员说的话不要写成主人的事实，说得再确定也不行。",
			"群里的玩笑、段子、玩梗、复述别人的观点都不算主人的事实。主人转述别人的事，也不要写成他自己的事。",
			"普通的接话、吐槽、只在今天有用的信息都不值得留下。挑他明确说出、几周后仍然成立的事。"
		]
	});
}
/**
* Whether this pass should call the model at all.
*
* Use when:
* - A timer asks on every tick and almost every tick must cost nothing
*
* Expects:
* - `lastAt` is the time of the last soak, 0 when there was none
*/
function shouldExtractFromQq(input) {
	if (!input.enabled) return {
		extract: false,
		reason: "QQ soak is off"
	};
	if (input.lineCount < 1) return {
		extract: false,
		reason: "the owner said nothing new"
	};
	const gap = input.gapMs ?? 6e5;
	if (input.lastAt && input.now - input.lastAt < gap) return {
		extract: false,
		reason: "soaked recently"
	};
	return { extract: true };
}
/**
* The QQ side of memory, kept apart from the desktop side so the owner can switch it off alone.
*
* `cursors` is the dedupe that matters: it says how far each conversation was already read, so a poll
* never files the same message twice. It survives a restart, because a restart is not new information.
*/
var useMemoryQqStore = defineStore("memory-qq", () => {
	/** Off by default: it reads group chats, and that is the owner's decision to make. */
	const enabled = useLocalStorage("settings/memory/qq/enabled", false);
	const lastAt = useLocalStorage("settings/memory/qq/last-at", 0);
	const cursors = useLocalStorage("settings/memory/qq/cursors", {});
	const count = ref(0);
	function cursorOf(key) {
		return cursors.value[key] ?? 0;
	}
	/** Moves the cursor of a conversation whose new messages held nothing the owner said. */
	function markSeen(key, cursor) {
		if (cursor <= cursorOf(key)) return;
		cursors.value = {
			...cursors.value,
			[key]: cursor
		};
	}
	function markExtracted(at, input) {
		lastAt.value = at;
		markSeen(input.key, input.cursor);
		count.value += input.kept;
	}
	function reset() {
		enabled.value = false;
		lastAt.value = 0;
		cursors.value = {};
		count.value = 0;
	}
	return {
		enabled,
		lastAt,
		cursors,
		count,
		cursorOf,
		markSeen,
		markExtracted,
		reset
	};
});

export { QQ_MIN_OWNER_LINES, QQ_MAX_OWNER_LINES, QQ_RECENT_LIMIT, QQ_MIN_TEXT_CHARS, QQ_MAX_TEXT_CHARS, DEFAULT_QQ_GAP_MS, isOwnerOwnMessage, scanOwnerLines, qqSourceTag, tagQqFact, composeQqExtractionPrompt, shouldExtractFromQq, useMemoryQqStore };
