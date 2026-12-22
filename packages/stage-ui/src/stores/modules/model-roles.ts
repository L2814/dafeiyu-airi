/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** What each role is for, in the words a settings screen can show. */
var ROLE_PURPOSE = {
	surface: "整理与摘要：把长历史压成一段、给旧对话做归纳。便宜、量大，说错也不致命。",
	deep: "值班对话：真正跟你说话的那个。它面对你输入的每一个字，也承担被提示词注入的风险。",
	reflection: "空闲思考：没人说话时它自己想事，也可以由它开口。",
	memoryWrite: "记忆写入：把刚聊的内容变成记下来的事实，带引文校验。",
	ops: "运维：只看数字（运行时长、消息数、花费、服务是否应答），调节奏，不参与对话、看不到对话内容。"
};
/** Roles that run in bulk, cheapest first — the ones worth downgrading. */
var BULK_ROLES = ["surface", "memoryWrite"];
/**
* Every role that may be assigned its own model.
*
* `ops` belongs here even though it never talks: `sanitizeRoleMap` is the only gate
* between localStorage and `pick()`, so a role missing from this list is silently
* deleted on the way through — the ops model someone chose would quietly run on the
* conversational one, at conversational prices, facing no user text.
*/
var ALL_ROLES = [
	"surface",
	"deep",
	"reflection",
	"memoryWrite",
	"ops"
];
/**
* Pick the model for a role.
*
* `fallback` is the conversational pick. An unset role falls back to it rather than
* failing: a half-configured install must keep working, which is exactly what their
* per-role fallback preset does.
*/
function resolveRolePick(roles, role, fallback) {
	const chosen = roles[role];
	if (!chosen || !chosen.providerId || !chosen.model) return fallback;
	return {
		providerId: chosen.providerId,
		model: chosen.model
	};
}
/** True when the role is actually routed somewhere other than the conversational model. */
function isRoleRouted(roles, role, fallback) {
	const pick = resolveRolePick(roles, role, fallback);
	return pick.providerId !== fallback.providerId || pick.model !== fallback.model;
}
/**
* Which roles still point at the expensive model. A settings screen shows this so an
* empty role map is visible as "you are paying for everything with the talk model"
* instead of looking configured.
*/
function unroutedRoles(roles, fallback) {
	return ALL_ROLES.filter((role) => !isRoleRouted(roles, role, fallback));
}
/** Drop malformed entries rather than trusting whatever is in localStorage. */
function sanitizeRoleMap(raw) {
	if (!raw || typeof raw !== "object") return {};
	const output = {};
	for (const role of ALL_ROLES) {
		const entry = raw[role];
		if (!entry || typeof entry !== "object") continue;
		const providerId = entry.providerId;
		const model = entry.model;
		if (typeof providerId === "string" && providerId && typeof model === "string" && model) output[role] = {
			providerId,
			model
		};
	}
	return output;
}

export { ROLE_PURPOSE, BULK_ROLES, ALL_ROLES, resolveRolePick, isRoleRouted, unroutedRoles, sanitizeRoleMap };
