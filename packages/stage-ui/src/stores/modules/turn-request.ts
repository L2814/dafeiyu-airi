/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** Trims the text and settles the notice flag. Throws on an empty turn rather than spending a request. */
function normalizeTurn(request) {
	const text = String(request.text ?? "").trim();
	if (!text) throw new Error("A turn needs something to answer");
	if (!request.sessionId) throw new Error("A turn needs a session");
	const tools = Array.isArray(request.tools) ? [...new Set(request.tools.filter(Boolean))] : void 0;
	return {
		sessionId: request.sessionId,
		source: request.source || "owner",
		text,
		...tools && tools.length ? { tools } : {},
		notice: request.notice ?? request.source !== "owner"
	};
}
/** One line per turn: enough to attribute a request in `renderer-YYYY-MM-DD.log`, nothing that costs tokens. */
function describeTurn(turn) {
	const tools = turn.tools?.length ? turn.tools.join(",") : "-";
	return `[turn] source=${turn.source} session=${turn.sessionId.slice(0, 8)} chars=${turn.text.length} notice=${turn.notice} tools=${tools}`;
}
/**
* Same line, but never throws. A send can legitimately carry no text (an attachment or a voice clip), and
* an unattributable turn must not fail the send it was only meant to describe.
*/
function describeTurnSafely(request) {
	try {
		return describeTurn(normalizeTurn(request));
	} catch {
		return;
	}
}

export { normalizeTurn, describeTurn, describeTurnSafely };
