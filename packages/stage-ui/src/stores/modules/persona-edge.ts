/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** Ordered by how often they actually show up in her replies. */
var CANNED_TELLS = [
	{
		id: "empathy-template",
		pattern: /我(?:能)?理解你的(?:感受|心情|意思)/,
		label: "背共情模板（\"我理解你的感受\"）"
	},
	{
		id: "sounds-like",
		pattern: /听起来(?:你|这)(?:真的)?(?:很|有点|挺)/,
		label: "替对方总结情绪（\"听起来你很…\"）"
	},
	{
		id: "as-an-ai",
		pattern: /作为(?:一个)?(?:AI|人工智能|语言模型)/i,
		label: "自称是 AI"
	},
	{
		id: "let-me-help",
		pattern: /让我(?:来)?帮(?:你|您)/,
		label: "主动请缨（\"让我来帮你\"）"
	},
	{
		id: "hope-helps",
		pattern: /希望(?:对你|这)(?:有|能)(?:所)?帮助/,
		label: "客服收尾（\"希望对你有帮助\"）"
	},
	{
		id: "anything-else",
		pattern: /还有什么(?:可以|需要)(?:帮|问)/,
		label: "客服收尾（\"还有什么可以帮你\"）"
	},
	{
		id: "summarising-you",
		pattern: /(?:总之|总的来说|总结一下|简单来说)/,
		label: "总结对方的话"
	},
	{
		id: "restating",
		pattern: /(?:你的意思是|也就是说你)/,
		label: "复述对方（\"你的意思是…\"）"
	},
	{
		id: "no-opinion",
		pattern: /(?:这(?:取决于|要看)你|看你自己的(?:选择|想法))/,
		label: "把话推回去（\"看你自己的选择\"）"
	}
];
var CITED_LIMIT = 12;
/** Every tell found in one line, in the order they appear. */
function findCannedTells(text) {
	const source = String(text ?? "");
	if (!source.trim()) return [];
	return CANNED_TELLS.filter((tell) => tell.pattern.test(source)).sort((left, right) => {
		const leftAt = source.search(left.pattern);
		const rightAt = source.search(right.pattern);
		return (leftAt < 0 ? Number.MAX_SAFE_INTEGER : leftAt) - (rightAt < 0 ? Number.MAX_SAFE_INTEGER : rightAt);
	});
}
/**
* A prompt block naming what she actually did. Silence would be worse: a rule she cannot see herself
* breaking is a rule she will keep breaking.
*/
function cannedNote(replies, limit = 3) {
	const recent = replies.filter((text) => !!text && !!text.trim()).slice(-limit);
	if (!recent.length) return "";
	const seen = /* @__PURE__ */ new Map();
	for (const reply of recent) for (const tell of findCannedTells(reply)) {
		if (seen.has(tell.id)) continue;
		seen.set(tell.id, {
			label: tell.label,
			evidence: reply.trim().slice(0, CITED_LIMIT)
		});
	}
	if (!seen.size) return "";
	return `\n## 你刚才说话像客服\n${[...seen.values()].map((entry) => `- ${entry.label}：你刚说「${entry.evidence}…」`).join("\n")}\n不是在汇报错误，是提醒：跟她说话不用总结她、不用背安慰模板、也不用把自己说成 AI。有不同意见就直接说。\n`;
}

export { CANNED_TELLS, CITED_LIMIT, findCannedTells, cannedNote };
