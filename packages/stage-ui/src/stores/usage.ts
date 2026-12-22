/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";

/**
* Prices in USD per million tokens.
*
* These are hand-copied from public price pages and go stale; they exist so the panel shows a
* plausible number instead of a mystery. Edit this table, nothing else, when prices change.
* Longest matching prefix wins, so `deepseek-chat-2025-08` inherits `deepseek-chat`.
*/
var USAGE_RATES = {
	"deepseek-chat": {
		input: .27,
		output: 1.1
	},
	"deepseek-flash": {
		input: .27,
		output: 1.1
	},
	"deepseek-v4-pro": {
		input: .42,
		output: .83
	},
	"deepseek-reasoner": {
		input: .55,
		output: 2.19
	},
	"glm-4v-flash": {
		input: 0,
		output: 0
	},
	"glm-4.5-flash": {
		input: 0,
		output: 0
	},
	"glm-4.6": {
		input: .6,
		output: 2.2
	},
	"gpt-4o-mini": {
		input: .15,
		output: .6
	},
	"claude-3-5-haiku": {
		input: .8,
		output: 4
	}
};
/** How many rounds the ledger keeps in local storage. Older rounds fall off. */
var MAX_USAGE_RECORDS = 500;
/** Finds the rate card of a model by longest matching prefix. */
function rateFor(model) {
	const name = model.toLowerCase();
	let best;
	for (const [key, rate] of Object.entries(USAGE_RATES)) if (name.startsWith(key) && (!best || key.length > best.key.length)) best = {
		key,
		rate
	};
	return best?.rate;
}
/** Estimates one round's cost in USD. Unknown models cost nothing rather than a made-up number. */
function estimateCost(input) {
	const rate = rateFor(input.model);
	if (!rate) return 0;
	const cost = (input.inputTokens ?? 0) / 1e6 * rate.input + (input.outputTokens ?? 0) / 1e6 * rate.output;
	return Math.round(cost * 1e6) / 1e6;
}
/** Adds up the ledger. Pure, so the panel and the tests agree on the arithmetic. */
function summarizeUsage(records) {
	const summary = {
		rounds: records.length,
		inputTokens: 0,
		outputTokens: 0,
		totalTokens: 0,
		costUsd: 0,
		unreported: 0,
		byModel: {}
	};
	for (const record of records) {
		const input = record.inputTokens ?? 0;
		const output = record.outputTokens ?? 0;
		const entry = summary.byModel[record.model] ??= {
			rounds: 0,
			inputTokens: 0,
			outputTokens: 0,
			costUsd: 0
		};
		entry.rounds += 1;
		entry.inputTokens += input;
		entry.outputTokens += output;
		entry.costUsd += record.costUsd ?? estimateCost({
			model: record.model,
			inputTokens: input,
			outputTokens: output
		});
		summary.inputTokens += input;
		summary.outputTokens += output;
		summary.totalTokens += record.totalTokens ?? input + output;
		summary.costUsd += record.costUsd ?? estimateCost({
			model: record.model,
			inputTokens: input,
			outputTokens: output
		});
		if (record.inputTokens == null && record.outputTokens == null && record.totalTokens == null) summary.unreported += 1;
	}
	summary.costUsd = Math.round(summary.costUsd * 1e6) / 1e6;
	for (const entry of Object.values(summary.byModel)) entry.costUsd = Math.round(entry.costUsd * 1e6) / 1e6;
	return summary;
}
/**
* Where a finished round also gets written, when the desktop shell has somewhere durable to put it.
*
* The rolling list above is capped (`MAX_USAGE_RECORDS`), so past a few hundred rounds the oldest
* entries leave without a trace. The shell registers a sink here that writes the same round into a
* sqlite ledger (see `usage-ledger` in stage-tamagotchi), which is not capped. Stage UI stays free of
* Electron imports: it only knows that something may be listening.
*/
var ledgerSink;
function setUsageLedgerSink(sink) {
	ledgerSink = sink;
}
/** Keeps a rolling ledger of what the companion's thinking has cost. */
var useUsageStore = defineStore("usage", () => {
	const records = useLocalStorage("settings/usage/ledger", [], { listenToStorageChanges: true });
	const summary = computed(() => summarizeUsage(records.value));
	const today = computed(() => {
		const start = /* @__PURE__ */ new Date();
		start.setHours(0, 0, 0, 0);
		return summarizeUsage(records.value.filter((record) => record.at >= start.getTime()));
	});
	/** Records one round. Rounds without any token information are kept as evidence, not as cost. */
	function record(input) {
		const at = input.at ?? Date.now();
		const costUsd = estimateCost({
			model: input.model,
			inputTokens: input.inputTokens,
			outputTokens: input.outputTokens
		});
		const entry = {
			...input,
			at,
			costUsd
		};
		const next = [entry, ...records.value];
		records.value = next.slice(0, 500);
		try {
			ledgerSink?.(entry);
		} catch {}
	}
	function clear() {
		records.value = [];
	}
	return {
		records,
		summary,
		today,
		record,
		clear
	};
});

export { USAGE_RATES, MAX_USAGE_RECORDS, rateFor, estimateCost, summarizeUsage, setUsageLedgerSink, useUsageStore };
