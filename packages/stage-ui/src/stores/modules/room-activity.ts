/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref } from "vue";
import { defineStore } from "pinia";

var useRoomActivityStore = defineStore("room-activity", () => {
	const activity = ref(null);
	function set(next) {
		activity.value = next;
	}
	return {
		activity,
		set,
		line: computed(() => {
			const now = activity.value;
			if (!now) return "";
			const minutes = Math.max(1, Math.round((Date.now() - now.since) / 6e4));
			return `你现在在房间里，${now.label}（已经 ${minutes} 分钟）。这是你自己在做的事，有人问起就照实说，不要装作在忙别的事情。`;
		})
	};
});

export { useRoomActivityStore };
