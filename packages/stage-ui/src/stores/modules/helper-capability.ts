/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref } from "vue";
import { defineStore } from "pinia";

var useHelperCapabilityStore = defineStore("helper-capability", () => {
	const capability = ref({ available: false });
	function set(next) {
		capability.value = next?.available ? {
			available: true,
			detail: next.detail?.trim() || void 0,
			updatedAt: next.updatedAt ?? (/* @__PURE__ */ new Date()).toISOString()
		} : {
			available: false,
			updatedAt: next?.updatedAt
		};
	}
	return {
		capability,
		set,
		line: computed(() => {
			if (!capability.value.available) return "";
			return [
				"你手边有个帮手 Agent（helper-agent），可以把查资料、算数、跑腿这类活委托给它干，你负责跟主人说话和把关。",
				"委托规矩（重要）：你只需要先开口答应主人、说清楚要让帮手做什么任务；你说完之后，书记员会自动校验你这句话的原话、再把活派给帮手，纸娃娃会演它干活的过程。所以你不必自己调 helper-agent::ask，开口承诺即可，别替它承诺它做不到的事。",
				"若你确实要手动派活：调工具 builtIn_mcpCallTool，name=\"helper-agent::ask\"，arguments={\"task\":\"要它做的事\",\"context\":\"背景\"}，拿到 job 后用 name=\"helper-agent::status\"、arguments={\"job\":\"…\",\"cursor\":0} 轮询进度与结果；它提问就用 helper-agent::answer 回它，要停就 helper-agent::stop。同一轮里你手动派过，书记员就不会再派一次。",
				"帮手用便宜模型，只有 fetch_url / calculate / current_time 几个安全工具，最多 8 步、120 秒超时，别指望它做超出这些的事。"
			].join("\n");
		})
	};
});

export { useHelperCapabilityStore };
