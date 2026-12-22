/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var DEFAULT_COOLDOWN_MS = 9e4;
var DEFAULT_CROWD_SENDERS = 3;
var DEFAULT_WINDOW_MS = 18e4;
/** Above this share of recent messages she is dominating the room and should back off. */
var DOMINANCE_SHARE = .6;
var ADDRESS_RE = /(?:^|[\s@])(?:伊喵|伊苗|一喵)/i;
var QUESTION_TO_ANYONE = /[?？]\s*$/;
function timeOf(message) {
	const raw = message.at;
	if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
	const parsed = Date.parse(String(raw ?? ""));
	return Number.isFinite(parsed) ? parsed : 0;
}
function textOf(message) {
	return String(message.text ?? "").trim();
}
function addressedToMe(message, names) {
	const text = textOf(message);
	if (!text) return false;
	if (names.some((name) => !!name && text.includes(name))) return true;
	return ADDRESS_RE.test(text);
}
/**
* Should she say something now?
*
* Order matters and mirrors how a person decides: being spoken to beats everything; an unanswered
* question is worth one helpful answer; but a crowded room, her own recent message, or a thread that
* has nothing to do with her all mean "not yet".
*/
function judgePresence(input) {
	const cooldownMs = Math.max(5e3, input.cooldownMs ?? 9e4);
	const crowdSenders = Math.max(2, input.crowdSenders ?? 3);
	const windowMs = Math.max(1e4, input.windowMs ?? 18e4);
	const names = (input.myNames ?? []).filter(Boolean);
	const messages = input.messages.filter((message) => textOf(message));
	const now = input.now;
	if (!messages.length) return {
		speak: false,
		reason: "quiet-room",
		note: "这里还没人说话"
	};
	const newest = messages[messages.length - 1];
	const recent = messages.filter((message) => now - timeOf(message) <= windowMs);
	const others = recent.filter((message) => !message.isSelf);
	if (newest.isSelf) {
		const since = now - timeOf(newest);
		return {
			speak: false,
			reason: "just-spoke",
			note: "我刚说完，先让别人接",
			waitMs: Math.max(1e3, cooldownMs - since)
		};
	}
	if (addressedToMe(newest, names)) return {
		speak: true,
		reason: "addressed",
		note: "这句话是对我说的"
	};
	const myLast = [...messages].reverse().find((message) => message.isSelf);
	if (myLast && now - timeOf(myLast) <= cooldownMs) return {
		speak: false,
		reason: "just-spoke",
		note: "我刚说过话，还没到再接一句的时候",
		waitMs: Math.max(1e3, cooldownMs - (now - timeOf(myLast)))
	};
	const asked = messages.filter((message) => !message.isSelf && QUESTION_TO_ANYONE.test(textOf(message)));
	const answeredSince = asked.length ? others.some((message) => timeOf(message) > timeOf(asked[asked.length - 1]) && !QUESTION_TO_ANYONE.test(textOf(message))) : false;
	if (asked.length && !answeredSince) return {
		speak: true,
		reason: "asked-nobody-answered",
		note: "有人在问，还没人答"
	};
	const senders = new Set(others.map((message) => message.sender ?? "某人"));
	if (senders.size >= crowdSenders) return {
		speak: false,
		reason: "crowd-busy",
		note: `${senders.size} 个人同时在说，我插不进去`,
		waitMs: cooldownMs
	};
	const mine = recent.filter((message) => message.isSelf).length;
	if (recent.length >= 4 && mine / recent.length >= .6) return {
		speak: false,
		reason: "just-spoke",
		note: "这轮我占的话太多了",
		waitMs: cooldownMs
	};
	if (messages.some((message) => !message.isSelf && addressedToMe(message, names))) return {
		speak: true,
		reason: "talking-about-her",
		note: "他们在说我，可以接一句"
	};
	return {
		speak: false,
		reason: "not-about-her",
		note: "这是别人之间的对话，我不插嘴",
		waitMs: cooldownMs
	};
}
/**
* The one line the model gets when something happens in QQ. The verdict decides whether she is being
* invited to answer or merely informed — a notice that always says "someone is talking to you" is how
* a companion starts answering questions nobody asked it.
*/
function composeAttentionNotice(body, verdict) {
	const where = body.label ? `「${body.label}」` : "一个会话";
	const what = body.preview ? `说：${body.preview}` : `${body.count ?? 0} 条新消息`;
	const why = body.reasonText ? `${body.reasonText}。` : "";
	if (!verdict) return `QQ${where}有新动静，${why}${what}。这是提醒，不是主人说的话：想接话就用 qq_get_recent_messages 看一眼，别在群里直接回。`;
	if (verdict.speak) return `QQ${where}有新动静，${why}${what}。${verdict.note}——想接就先用 qq_get_recent_messages 看清楚再说，别在群里直接回。`;
	const wait = verdict.waitMs ? `（大约 ${Math.max(1, Math.round(verdict.waitMs / 1e3))} 秒后再看）` : "";
	return `QQ${where}有新动静，${why}${what}。${verdict.note}${wait}，这一条你不一定需要开口；先看着，别打断他们。`;
}

export { DEFAULT_COOLDOWN_MS, DEFAULT_CROWD_SENDERS, DEFAULT_WINDOW_MS, DOMINANCE_SHARE, ADDRESS_RE, QUESTION_TO_ANYONE, timeOf, textOf, addressedToMe, judgePresence, composeAttentionNotice };
