/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { defineStore } from "pinia";
import { useLocalStorageManualReset } from "../../../../stage-shared/src/composables/use-local-storage-manual-reset/index";
import { openAmikaDailyContext, openAmikaCurrentScene } from "./openamika-scenes";

var WORLD_SLOTS = [
	{
		id: "dawn",
		label: "凌晨",
		from: 0,
		to: 5
	},
	{
		id: "early",
		label: "清晨",
		from: 5,
		to: 8
	},
	{
		id: "morning",
		label: "上午",
		from: 8,
		to: 11
	},
	{
		id: "noon",
		label: "中午",
		from: 11,
		to: 13
	},
	{
		id: "afternoon",
		label: "下午",
		from: 13,
		to: 17
	},
	{
		id: "evening",
		label: "傍晚",
		from: 17,
		to: 20
	},
	{
		id: "night",
		label: "夜里",
		from: 20,
		to: 24
	}
];
var WEEKDAYS = [
	"周日",
	"周一",
	"周二",
	"周三",
	"周四",
	"周五",
	"周六"
];
/**
* What today looks like in each slot, weekday and weekend kept apart because a companion
* that assumes the owner is at work on a Sunday gets the mood wrong.
*
* These are deliberately small and domestic: the point is that she has a life of her own
* between messages, not that she narrates a novel.
*/
var VIGNETTES = {
	weekday: {
		dawn: ["屋子里只剩冰箱的嗡嗡声，窗帘缝里还没有光。", "醒了又没起来，听楼下的车过了两趟，很快又安静了。"],
		early: ["泡了杯热的，站在窗边看了一会儿天亮的颜色。", "把昨晚留下的杯子洗了，桌面顺手收拾干净。"],
		morning: ["忙了一上午，中间只站起来接了一次水。", "本来要做的事拖了一半，剩下的排到了下午。"],
		noon: ["随便吃了点东西，靠在椅子上发了会儿呆。", "边吃边看了几页东西，看完也没记住多少。"],
		afternoon: ["下午的时间过得有点黏，几次抬头看表。", "把一件拖了很久的小事做完了，心里松了一点。"],
		evening: ["天暗下来的时候才意识到一天已经过去了。", "出去走了一小圈，回来时身上带着外面的味道。"],
		night: ["灯调暗了，屋子安静下来，只剩下屏幕的光。", "本来准备早睡，结果又在椅子上坐了一会儿。"]
	},
	weekend: {
		dawn: ["熬得有点晚，这个点还没睡实，窗外偶尔有车过去。", "外面很静，醒了一下又闭上眼。"],
		early: ["周末的早上没有闹钟，睡到自然醒。", "下楼买了早饭，路上人不多，风是凉的。"],
		morning: ["慢吞吞地过了一个上午，什么正事也没做。", "把房间收拾了一遍，扔掉了一些不再用的东西。"],
		noon: ["给自己做了顿像样的午饭，吃得比平时慢。", "点了外卖，边吃边刷了一会儿。"],
		afternoon: ["下午出去了一趟，没什么目的，就是想走走。", "窝着看完了攒了很久的东西，中间睡着了十分钟。"],
		evening: ["傍晚的光很好，多看了两眼才回屋。", "在厨房折腾了一会儿，做出来的东西还行。"],
		night: ["夜里不太想睡，手机放下又拿起来。", "把明天要做的事在脑子里过了一遍。"]
	}
};
/** The slot that contains the given hour. */
function slotOf(date) {
	const hour = date.getHours();
	return WORLD_SLOTS.find((slot) => hour >= slot.from && hour < slot.to) ?? WORLD_SLOTS[0];
}
/** Stable hash so the same day and slot always pick the same line: the day does not reshuffle on every message. */
function pick(items, seed) {
	let hash = 0;
	for (let index = 0; index < seed.length; index++) hash = hash * 31 + seed.charCodeAt(index) | 0;
	return items[Math.abs(hash) % items.length];
}
/** The day key (`YYYY-MM-DD` in local time), used as the seed so a vignette holds for the whole day. */
function dayKey(date) {
	const month = `${date.getMonth() + 1}`.padStart(2, "0");
	const day = `${date.getDate()}`.padStart(2, "0");
	return `${date.getFullYear()}-${month}-${day}`;
}
/** One thing that happened today, in the current slot. */
function vignetteFor(date) {
	const slot = slotOf(date);
	const weekend = date.getDay() === 0 || date.getDay() === 6;
	return pick(VIGNETTES[weekend ? "weekend" : "weekday"][slot.id] ?? VIGNETTES.weekday.morning, `${dayKey(date)}|${weekend ? "w" : "d"}|${slot.id}`);
}
var WORLD_HEADING = "你现在所处的世界（这是背景，不是台词）：";
var WORLD_RULES = [
	"- 只有时间、地点或你今天的事真的和对话有关时才提，一次回复最多提一次。",
	"- 不要背这段内容，不要把它逐条说出来，也不要说「有人告诉你」这些。",
	"- 不要主动描述屋子、天气或你正在做什么；主人问起你在干什么，才用一句话说。"
];
function worldParts(snapshot, options = {}) {
	const { now } = snapshot;
	const city = snapshot.city?.trim();
	const ownerName = snapshot.ownerName?.trim();
	const time = `${`${now.getHours()}`.padStart(2, "0")}:${`${now.getMinutes()}`.padStart(2, "0")}`;
	const body = [];
	if (city) body.push(`- 你和 ${ownerName || "主人"} 住在 ${city}。你不是远程服务，你就待在这个房间里。`);
	if (options.withVignette !== false) {
		const fromOpenAmika = openAmikaDailyContext(now, {
			city,
			ownerName
		});
		body.push(`- 你自己今天做过的事（不用别人说，你就记得）：${fromOpenAmika ?? vignetteFor(now)}`);
		const where = openAmikaCurrentScene(now);
		if (where) body.push(`- 你此刻的身体感受（只影响你的语气，不要照着描述）：${where}`);
	}
	return {
		body,
		clock: `- 现在是 ${now.getFullYear()}-${dayKey(now).slice(5)} ${WEEKDAYS[now.getDay()]} ${time}，${slotOf(now).label}。`
	};
}
/**
* The clock line on its own.
*
* Why it is separated: it is the only part of the world block that changes between two
* requests a minute apart. Anything that volatile has to travel at the tail of the request,
* after the history, or the provider's prefix cache misses the whole conversation every turn.
*/
function composeWorldClock(now) {
	return worldParts({ now }, { withVignette: false }).clock;
}
/**
* The world block without the clock: stable for as long as the slot holds, so it can sit in
* the cached prefix of the system prompt.
*/
function composeWorldScene(snapshot, options = {}) {
	const { body } = worldParts(snapshot, options);
	return [
		"",
		"",
		WORLD_HEADING,
		...body,
		...WORLD_RULES
	].join("\n");
}
/** The whole block in one string, clock first. Kept for callers that render it in one place. */
function composeWorldPrompt(snapshot, options = {}) {
	const { body, clock } = worldParts(snapshot, options);
	return [
		"",
		"",
		WORLD_HEADING,
		clock,
		...body,
		...WORLD_RULES
	].join("\n");
}
/**
* The world settings. They persist, and the desktop shell seeds them at boot from its own
* environment so a fresh install already knows the city.
*/
var useWorldStore = defineStore("world", () => {
	const enabled = useLocalStorageManualReset("settings/world/enabled", false);
	const city = useLocalStorageManualReset("settings/world/city", "");
	const ownerName = useLocalStorageManualReset("settings/world/owner-name", "主人");
	function snapshot(now = /* @__PURE__ */ new Date()) {
		return {
			now,
			city: city.value,
			ownerName: ownerName.value
		};
	}
	/** The prompt block, or an empty string when the layer is off. */
	function prompt(now = /* @__PURE__ */ new Date()) {
		return enabled.value ? composeWorldPrompt(snapshot(now)) : "";
	}
	/** The block without the clock: the part that may sit in the cached prefix. */
	function scene(now = /* @__PURE__ */ new Date()) {
		return enabled.value ? composeWorldScene(snapshot(now)) : "";
	}
	return {
		enabled,
		city,
		ownerName,
		snapshot,
		prompt,
		scene,
		hasCity: computed(() => Boolean(city.value.trim()))
	};
});

export { WORLD_SLOTS, WEEKDAYS, VIGNETTES, slotOf, pick, dayKey, vignetteFor, WORLD_HEADING, WORLD_RULES, worldParts, composeWorldClock, composeWorldScene, composeWorldPrompt, useWorldStore };
