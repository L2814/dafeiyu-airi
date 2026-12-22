/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** Build the clerk's reading prompt from one finished owner -> reply exchange. */
function composeClerkPrompt(userText, herReply) {
	return [
		"你是书记员。下面是主人这轮说的话，和她（AIRI）说出口的回答。",
		"只有当她在回答里明确答应要派一个任务给帮手 Agent（helper-agent）去查资料、算数或跑腿时，才提取那个任务。",
		"她只是聊天、安慰、自言自语，或提到帮手但没有答应派活，都不算。",
		"严格只输出 JSON：{\"task\":\"要派给帮手的具体任务\",\"quote\":\"她回答里逐字引用、证明她答应派活的那句话\"}。",
		"quote 必须是【她说出口的回答】的原文子串。若她没有答应派活，输出 {\"task\":null}。不要解释，不要代码块。",
		"",
		`【主人这轮说的话】\n${userText}`,
		"",
		`【她说出口的回答】\n${herReply}`
	].join("\n");
}
/**
* Parse the clerk's JSON and verify the consent quote. Returns null unless there
* is a non-empty task AND a non-empty quote that is a verbatim substring of her
* spoken reply. The quote check is the whole point: a promise she never made
* cannot dispatch a job.
*/
function parseClerkDecision(raw, herReply) {
	if (!raw) return null;
	const match = raw.match(/\{[\s\S]*\}/);
	if (!match) return null;
	let obj;
	try {
		obj = JSON.parse(match[0]);
	} catch {
		return null;
	}
	if (!obj || typeof obj !== "object") return null;
	const record = obj;
	const task = typeof record.task === "string" ? record.task.trim() : "";
	const quote = typeof record.quote === "string" ? record.quote.trim() : "";
	if (!task || !quote) return null;
	if (!herReply.includes(quote)) return null;
	return {
		task,
		quote
	};
}
/**
* True if any message in the exchange already invoked the helper tool inline.
* Scans tool records (slices / tool_results), not prose, so a verbal mention of
* the helper does not count — only an actual call does. The clerk skips these
* turns so a task is never dispatched twice.
*/
function exchangeUsedHelper(exchange) {
	return exchange.some((message) => {
		return JSON.stringify({
			slices: message.slices ?? [],
			tool_results: message.tool_results ?? []
		}).includes("helper-agent");
	});
}

export { composeClerkPrompt, parseClerkDecision, exchangeUsedHelper };
