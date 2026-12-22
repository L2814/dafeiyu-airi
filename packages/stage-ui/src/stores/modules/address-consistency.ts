/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/**
* How she addresses him.
*
* Two failure modes showed up in the transcripts: she slips into the third person ("用户"/"对方") that
* leaks from instruction-tuned habits, and she never uses his name, so every reply opens the same way.
* This module turns those into one short instruction, and stays silent when she is doing fine.
*/
/** Words that make a companion sound like a support bot. */
var FORBIDDEN_ADDRESS = [
	"用户",
	"该用户",
	"对方",
	"人类",
	"玩家"
];
/** If his name is real (not a placeholder), she may use it now and then. */
var PLACEHOLDER_NAMES = [
	"主人",
	"你",
	"user",
	"owner",
	"master"
];
function forbiddenWordsIn(text) {
	const found = [];
	for (const word of FORBIDDEN_ADDRESS) if (text.includes(word)) found.push(word);
	return found;
}
function isPlaceholder(name) {
	if (!name) return true;
	const trimmed = name.trim();
	return !trimmed || PLACEHOLDER_NAMES.includes(trimmed.toLowerCase());
}
/**
* Returns a short Chinese instruction, or '' when there is nothing to correct.
*/
function addressNote(situation) {
	const { ownerName, replies, settled = true } = situation;
	const recent = replies.slice(-6);
	const joined = recent.join("\n");
	const leaked = forbiddenWordsIn(joined);
	if (leaked.length > 0) return [`- 你刚说过「${leaked[0]}」这种词。别这么叫。跟他说话就是「你」，需要叫名字就叫${isPlaceholder(ownerName) ? "他" : ownerName}。`].join("\n");
	if (settled && !isPlaceholder(ownerName) && recent.length >= 3) {
		const name = ownerName.trim();
		if (!joined.includes(name)) return `- 你已经好几轮没叫过${name}的名字了。偶尔叫一声，比一直「你」更像认识很久的人。`;
	}
	return "";
}

export { FORBIDDEN_ADDRESS, PLACEHOLDER_NAMES, forbiddenWordsIn, isPlaceholder, addressNote };
