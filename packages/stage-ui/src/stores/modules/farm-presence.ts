/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref } from "vue";
import { defineStore } from "pinia";

var useFarmPresenceStore = defineStore("farm-presence", () => {
	const presence = ref({ playing: false });
	function set(next) {
		presence.value = next && next.playing ? {
			playing: true,
			where: next.where?.trim() || void 0,
			clock: next.clock?.trim() || void 0,
			action: next.action?.trim() || void 0,
			updatedAt: next.updatedAt ?? (/* @__PURE__ */ new Date()).toISOString()
		} : {
			playing: false,
			updatedAt: next?.updatedAt
		};
	}
	return {
		presence,
		set,
		line: computed(() => {
			if (!presence.value.playing) return "";
			return `你正在星露谷${presence.value.where ? `：${presence.value.where}` : ""}${presence.value.clock ? `（游戏里 ${presence.value.clock}）` : ""}，刚才是你自己在玩；有人问起就说你在游戏里，别装作在屋里。`;
		})
	};
});

export { useFarmPresenceStore };
