/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { string } from "valibot";
import { dedupeSentences } from "../stores/modules/speech-habits";

/**
* Chat bubbles, not documents.
*
* The model keeps answering in two or three markdown paragraphs, one sentence each, with a
* blank line between them. Rules in the prompt did not stop it (measured after adding the rule:
* 4.67 lines and a blank gap in 100% of replies), so the shape is normalised where it is shown
* instead. Nothing is dropped: the sentences are joined with a space, which is how a person
* types a two-sentence message.
*
* Code and lists are left untouched — collapsing those would destroy meaning, and a companion
* that occasionally pastes a snippet still deserves working formatting.
*/
var FENCE_OR_LIST = /```|^\s*(?:[-*+]|\d+[.)、])\s/m;
/**
* Planning lines the model leaks into the reply instead of the reasoning channel: "Keep short: ...",
* "Or just ...", "He wants me to ...". They read as the model talking to itself, in a language the
* conversation is not in, and the TTS speaks them out loud. Narrow on purpose - only lines that
* start with a planning phrase are dropped, so a quoted English sentence survives.
*/
var PLANNING_LINE = /^\s*(?:keep (?:it )?short|or just|he wants|she wants|the user wants|user wants|i should|let me)\b/i;
function stripPlanningLines(input) {
	if (!PLANNING_LINE.test(input)) return input;
	return input.split("\n").filter((line) => !PLANNING_LINE.test(line)).join("\n").trim();
}
/**
* Some models write their plan into the answer itself: a paragraph of English about what to say,
* then the line they settled on. `stripPlanningLines` catches plan *lines*; this catches plan text
* that got merged into the same paragraph. It is narrow on purpose - there has to be a CJK answer
* after the preamble, the preamble has to be almost pure ASCII, and it has to contain at least two
* planning phrases, otherwise a bilingual or purely English reply would be cut.
*/
function hasCjk(text) {
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index);
		if (code >= 19968 && code <= 40959) return true;
	}
	return false;
}
/** A leading sentence that is almost entirely Latin text inside a Chinese conversation. */
function looksForeign(sentence) {
	let ascii = 0;
	for (let index = 0; index < sentence.length; index += 1) if (sentence.charCodeAt(index) < 128) ascii += 1;
	return sentence.length > 0 && ascii / sentence.length >= .8;
}
/**
* Some models write their plan into the answer itself: a few English sentences about what to say,
* then the line they settled on. They read as the model talking to itself, in a language the
* conversation is not in, and the TTS would speak them aloud. Only the leading Latin sentences are
* dropped, and only when a Chinese answer follows - an English conversation keeps its English.
*/
function cjkRatio(text) {
	const visible = text.replace(/[\s\p{P}\p{S}]/gu, "");
	if (!visible) return 0;
	return (visible.match(/[㐀-鿿]/g)?.length ?? 0) / visible.length;
}
function stripPlanningPreamble(text) {
	let trimmed = text.trim();
	if (!trimmed || !hasCjk(trimmed)) return trimmed;
	const lines = trimmed.split(/\r?\n/);
	let firstLine = 0;
	while (firstLine < lines.length - 1 && cjkRatio(lines[firstLine]) < .8) firstLine += 1;
	if (firstLine > 0) trimmed = lines.slice(firstLine).join(" ").trim();
	const sentences = trimmed.split(/(?<=[。！？.!?])\s*/).filter((part) => part.length > 0);
	if (sentences.length < 2) return trimmed;
	let firstKept = 0;
	while (firstKept < sentences.length - 1 && looksForeign(sentences[firstKept])) firstKept += 1;
	if (firstKept === 0) return trimmed;
	const rest = sentences.slice(firstKept).join("").trim();
	if (!hasCjk(rest)) return trimmed;
	return rest.replace(/^["'“「『(\s]+/, "");
}
/**
* A tone marker she may put at the front of a reply, e.g. "[小声] 我在这呢". It is a hint for the
* voice and the avatar, never something to read out loud, so it is removed where the reply is
* shown. The speech backend (speech-text.mjs) knows the same vocabulary and turns it into speed
* and pitch, and the voice style prompt asks her to use at most one.
*/
var TONE_MARKER = /^\s*[\[【]\s*(?:小声|困|笑|累|急|惊讶|得意|谢|难过|认真|正经)\s*[\]】]\s*/;
function extractToneMarker(input) {
	const match = input.match(TONE_MARKER);
	if (!match) return { text: input };
	return {
		text: input.slice(match[0].length),
		tone: match[0].replace(/[\s\[\]【】]/g, "")
	};
}
/**
* Cleans an assistant message the moment it is stored, so every consumer (bubble, danmaku feed,
* speech, history, cloud sync) sees the same text. The planning preamble is stripped from the
* content and from every text slice; tool-call slices are left untouched.
*/
function cleanText(text) {
	return text.replace(/^[\s　]+/, "");
}
function sanitizeAssistantMessage(message) {
	if (typeof message.content === "string") message.content = cleanText(stripPlanningPreamble(message.content));
	if (Array.isArray(message.slices)) {
		for (const slice of message.slices) if (slice && slice.type === "text" && typeof slice.text === "string") slice.text = cleanText(stripPlanningPreamble(slice.text));
	}
	return message;
}
function tidyReplyText(input) {
	if (!input) return "";
	const { text: marked } = extractToneMarker(stripPlanningLines(input));
	const text = stripPlanningPreamble(marked);
	if (FENCE_OR_LIST.test(text)) return text.trim();
	return dedupeSentences(text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0).reduce((joined, line) => {
		if (!joined) return line;
		return /[!?.,:;…]$/.test(joined) && !/[。！？…]$/.test(joined) ? `${joined} ${line}` : `${joined}${line}`;
	}, ""));
}

export { FENCE_OR_LIST, PLANNING_LINE, stripPlanningLines, hasCjk, looksForeign, cjkRatio, stripPlanningPreamble, TONE_MARKER, extractToneMarker, cleanText, sanitizeAssistantMessage, tidyReplyText };
