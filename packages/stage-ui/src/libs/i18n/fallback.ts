/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, getCurrentInstance } from "vue";
import { useI18n } from "vue-i18n";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";

var subset$2 = [
	"	",
	"\n",
	" ",
	"\"",
	"&",
	"'",
	"/",
	"<",
	"=",
	">"
];
/**
* Encode a node name.
*
* @param {string} value
*   Raw name.
* @returns {string}
*   Escaped name.
*/
function name(value) {
	return escape(value, subset$2);
}
/**
* @typedef {import("../../../../agents/src/index").State} State
*/
/**
* Serialize an attribute value.
*
* @param {string} value
*   Raw attribute value.
* @param {State} state
*   Info passed around about the current state.
* @returns {string}
*   Serialized attribute value.
*/
function value(value, state) {
	const result = String(value);
	let quote = state.options.quote || "\"";
	if (state.options.quoteSmart) {
		const other = quote === "\"" ? "'" : "\"";
		if (ccount(result, quote) > ccount(result, other)) quote = other;
	}
	return quote + escape(result, [
		"<",
		"&",
		quote
	]) + quote;
}
var noncharacter = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
/**
* Escape a string.
*
* @param {string} value
*   Raw string.
* @param {Array<string>} subset
*   Characters to escape.
* @param {RegExp | null | undefined} [unsafe]
*   Regex to scope `subset` to (optional).
* @returns {string}
*   Escaped string.
*/
function escape(value, subset, unsafe) {
	const result = clean(value);
	return unsafe ? result.replace(unsafe, encode) : encode(result);
	/**
	* Actually escape characters.
	*
	* @param {string} value
	*   Raw value.
	* @returns {string}
	*   Copy of `value`, escaped.
	*/
	function encode(value) {
		return stringifyEntitiesLight(value, { subset });
	}
}
/**
* Remove non-characters.
*
* @param {string} value
*   Raw value.
* @returns {string}
*   Copy of `value` with non-characters removed.
*/
function clean(value) {
	return String(value || "").replace(noncharacter, "");
}
/**
* @typedef {import('xast').Instruction} Instruction
*/
var unsafe = /\?>/g;
var subset$1 = [">"];
/**
* Serialize an instruction.
*
* @param {Instruction} node
*   xast instruction node.
* @returns {string}
*   Serialized XML.
*/
function instruction(node) {
	const nodeName = name(node.name) || "x";
	const result = escape(node.value, subset$1, unsafe);
	return "<?" + nodeName + (result ? " " + result : "") + "?>";
}
/**
* @typedef {import('xast').Text} Text
* @typedef {import('../index.js').Raw} Raw
*/
var subset = ["&", "<"];
/**
* Serialize a text.
*
* @param {Raw | Text} node
*   xast text node (or raw).
* @returns {string}
*   Serialized XML.
*/
function text(node) {
	return escape(node.value, subset);
}
var fallback;
function setStoreI18nFallback(instance) {
	const global = instance?.global;
	const translate = global?.t;
	if (!global || !translate) return;
	fallback = {
		locale: () => String(global.locale?.value ?? "en"),
		te: (key, locale) => {
			try {
				return global.te ? global.te(key, locale) : false;
			} catch {
				return false;
			}
		},
		t: (key, ...args) => {
			try {
				return String(translate(key, ...args));
			} catch {
				return key;
			}
		}
	};
}
function useStoreI18n() {
	if (getCurrentInstance()) {
		const { locale, t, te } = useI18n();
		return {
			locale,
			te: (key, target) => target ? te(key, target) : te(key),
			t: (key, ...args) => {
				try {
					return String(t(key, ...args));
				} catch {
					return key;
				}
			}
		};
	}
	return {
		locale: computed(() => fallback?.locale() ?? "en"),
		te: (key, target) => fallback?.te(key, target) ?? false,
		t: (key, ...args) => fallback ? fallback.t(key, ...args) : key
	};
}
var package_default = {
	name: "@proj-airi/stage-ui",
	type: "module",
	version: "0.15.1",
	"private": true,
	description: "Shared core for stage",
	author: {
		"name": "Moeru AI Project AIRI Team",
		"email": "airi@moeru.ai",
		"url": "https://github.com/moeru-ai"
	},
	license: "MIT",
	repository: {
		"type": "git",
		"url": "https://github.com/moeru-ai/airi.git",
		"directory": "packages/stage-ui"
	},
	exports: {
		".": "./src/components/index.ts",
		"./components/scenarios/chat": "./src/components/scenarios/chat/index.ts",
		"./components/scenarios/home-assistant": "./src/components/scenarios/home-assistant/index.ts",
		"./components/scenarios/settings/model-settings": "./src/components/scenarios/settings/model-settings/index.ts",
		"./components/scenes": "./src/components/scenes/index.ts",
		"./components/*": "./src/components/*.ts",
		"./components": "./src/components/index.ts",
		"./composables/*": "./src/composables/*.ts",
		"./composables": "./src/composables/index.ts",
		"./constants/*": "./src/constants/*.ts",
		"./constants": "./src/constants/index.ts",
		"./database/storage": "./src/database/storage.ts",
		"./directives/*": "./src/directives/*.ts",
		"./features/devtools/motion/live2d": "./src/features/devtools/motion/live2d/index.ts",
		"./features/trace/io-tracer": "./src/features/trace/io-tracer/index.ts",
		"./features/motions/live2d": "./src/features/motions/live2d/index.ts",
		"./libs/inference/adapters/*": "./src/libs/inference/adapters/*.ts",
		"./libs/inference": "./src/libs/inference/index.ts",
		"./libs/product-signals": "./src/libs/product-signals/index.ts",
		"./libs/cards": "./src/libs/cards/index.ts",
		"./libs/product-signals/*": "./src/libs/product-signals/*.ts",
		"./libs/pinia": "./src/libs/pinia/index.ts",
		"./libs/providers/stream-transcription": "./src/libs/providers/stream-transcription/index.ts",
		"./libs/providers/providers/aliyun-nls": "./src/libs/providers/providers/aliyun-nls/index.ts",
		"./libs/providers/providers/official": "./src/libs/providers/providers/official/index.ts",
		"./libs/providers/providers/sherpaw/model-assets": "./src/libs/providers/providers/sherpaw/model-assets.ts",
		"./libs/*": "./src/libs/*.ts",
		"./libs": "./src/libs/index.ts",
		"./models/*": "./src/models/*.ts",
		"./services/*": "./src/services/*.ts",
		"./tools/mcp": "./src/tools/mcp.ts",
		"./tools/home-assistant": "./src/tools/home-assistant.ts",
		"./tools/icons": "./src/tools/icons.ts",
		"./tools/desktop-snapshot": "./src/tools/desktop-snapshot/index.ts",
		"./tools/desktop-snapshot/*": "./src/tools/desktop-snapshot/*.ts",
		"./stores/character": "./src/stores/character/index.ts",
		"./stores/settings/analytics": "./src/stores/settings/analytics.ts",
		"./stores/settings/stage-model": "./src/stores/settings/stage-model.ts",
		"./stores/settings": "./src/stores/settings/index.ts",
		"./stores/modules/vision": "./src/stores/modules/vision/index.ts",
		"./stores/mcp-tool-bridge": "./src/stores/mcp-tool-bridge.ts",
		"./stores/ai/chat-llm/*": "./src/stores/ai/chat-llm/*.ts",
		"./stores/*": "./src/stores/*.ts",
		"./stores": "./src/stores/index.ts",
		"./workers/vad": "./src/workers/vad/index.ts",
		"./workers/*": "./src/workers/*.ts",
		"./workers": "./src/workers/index.ts",
		"./utils": "./src/utils/index.ts",
		"./types/*": "./src/types/*.ts",
		"./types": "./src/types/index.ts"
	},
	scripts: {
		"typecheck": "vue-tsc --noEmit",
		"story:dev": "histoire dev",
		"story:build": "histoire build",
		"story:build-base": "histoire build --base /ui",
		"story:preview": "histoire preview",
		"build": "echo \"No build step required\"",
		"test": "vitest",
		"test:run": "vitest run"
	},
	dependencies: {
		"@date-fns/utc": "catalog:",
		"@formkit/auto-animate": "catalog:",
		"@huggingface/transformers": "catalog:",
		"@iconify-json/mingcute": "catalog:",
		"@iconify-json/tabler": "catalog:",
		"@iconify/utils": "catalog:",
		"@moeru/eventa": "catalog:",
		"@moeru/std": "catalog:",
		"@openpanel/web": "catalog:",
		"@openuidev/lang-core": "catalog:",
		"@pinia/colada": "catalog:",
		"@proj-airi/agents": "workspace:^",
		"@proj-airi/audio": "workspace:^",
		"@proj-airi/ccc": "workspace:^",
		"@proj-airi/chromatic": "catalog:",
		"@proj-airi/cloud-client": "workspace:^",
		"@proj-airi/core-agent": "workspace:^",
		"@proj-airi/core-character": "workspace:^",
		"@proj-airi/drizzle-duckdb-wasm": "catalog:",
		"@proj-airi/font-chillroundm": "catalog:",
		"@proj-airi/font-cjkfonts-allseto": "catalog:",
		"@proj-airi/font-xiaolai": "catalog:",
		"@proj-airi/i18n": "workspace:^",
		"@proj-airi/input-gamepad": "workspace:^",
		"@proj-airi/model-driver-lipsync": "workspace:^",
		"@proj-airi/model-driver-magic-live2d": "workspace:^",
		"@proj-airi/motion-driver-magic": "workspace:^",
		"@proj-airi/pipelines-audio": "workspace:^",
		"@proj-airi/provider-inference": "workspace:^",
		"@proj-airi/server-sdk": "workspace:^",
		"@proj-airi/server-sdk-shared": "workspace:^",
		"@proj-airi/stage-shared": "workspace:^",
		"@proj-airi/stage-ui-live2d": "workspace:^",
		"@proj-airi/stage-ui-mmd": "workspace:^",
		"@proj-airi/stage-ui-spine": "workspace:^",
		"@proj-airi/stage-ui-tachie": "workspace:^",
		"@proj-airi/stage-ui-three": "workspace:^",
		"@proj-airi/timeline-canvas": "workspace:^",
		"@proj-airi/trace-kit": "workspace:^",
		"@proj-airi/ui": "workspace:^",
		"@proj-airi/ui-loading-screens": "workspace:^",
		"@proj-airi/ui-panes": "workspace:^",
		"@proj-airi/ui-timeline": "workspace:^",
		"@proj-airi/ui-trace": "workspace:^",
		"@proj-airi/vite-plugin-sherpaw": "workspace:^",
		"@revenuecat/purchases-js": "catalog:",
		"@sherpaw/kws": "catalog:",
		"@sherpaw/speaker-diarization": "catalog:",
		"@sherpaw/xsai-transcription": "catalog:",
		"@shikijs/rehype": "catalog:",
		"@shopify/draggable": "catalog:",
		"@vueuse/core": "catalog:",
		"@vueuse/motion": "catalog:",
		"@vueuse/shared": "catalog:",
		"@xsai-apple-speech/transcription": "catalog:",
		"@xsai-apple-speech/transcription-electron-plugin": "catalog:",
		"@xsai-apple-vision/vision-electron-plugin": "catalog:",
		"@xsai-ext/providers": "catalog:",
		"@xsai-transformers/embed": "catalog:",
		"@xsai-transformers/shared": "catalog:",
		"@xsai/embed": "catalog:",
		"@xsai/generate-speech": "catalog:",
		"@xsai/generate-text": "catalog:",
		"@xsai/generate-transcription": "catalog:",
		"@xsai/model": "catalog:",
		"@xsai/shared": "catalog:",
		"@xsai/shared-chat": "catalog:",
		"@xsai/stream-text": "catalog:",
		"@xsai/stream-transcription": "catalog:",
		"@xsai/tool": "catalog:",
		"@xsai/utils-chat": "catalog:",
		"animejs": "catalog:",
		"async-mutex": "catalog:",
		"better-auth": "catalog:",
		"culori": "catalog:",
		"d3": "catalog:",
		"date-fns": "catalog:",
		"dockview-vue": "catalog:",
		"dompurify": "catalog:",
		"embla-carousel-autoplay": "catalog:",
		"embla-carousel-vue": "catalog:",
		"es-toolkit": "catalog:",
		"gpuu": "catalog:",
		"hono": "catalog:",
		"html2canvas": "catalog:",
		"idb-keyval": "catalog:",
		"jszip": "catalog:",
		"kokoro-js": "catalog:",
		"mediabunny": "catalog:",
		"nanoid": "catalog:",
		"node-vibrant": "catalog:",
		"ofetch": "catalog:",
		"pinia": "catalog:",
		"pinia-plugin-synced": "catalog:",
		"rehype-katex": "catalog:",
		"rehype-parse": "catalog:",
		"rehype-stringify": "catalog:",
		"reka-ui": "catalog:",
		"remark-cjk-friendly": "catalog:",
		"remark-math": "catalog:",
		"remark-parse": "catalog:",
		"remark-rehype": "catalog:",
		"shiki": "catalog:",
		"splitpanes": "catalog:",
		"unified": "catalog:",
		"unist-builder": "catalog:",
		"unist-util-visit": "catalog:",
		"unspeech": "catalog:xsai",
		"unstorage": "catalog:",
		"uuid": "catalog:",
		"valibot": "catalog:",
		"vaul-vue": "catalog:",
		"virtua": "catalog:",
		"vue-i18n": "catalog:",
		"vue-json-pretty": "catalog:",
		"vue-router": "catalog:",
		"vue-sonner": "catalog:",
		"web-haptics": "catalog:",
		"wheel-gestures": "catalog:",
		"xast-util-to-xml": "catalog:",
		"xastscript": "catalog:",
		"xsai-chromium-prompt": "catalog:",
		"xsschema": "catalog:",
		"zod": "catalog:"
	},
	devDependencies: {
		"@fontsource-variable/comfortaa": "catalog:",
		"@fontsource-variable/dm-sans": "catalog:",
		"@fontsource-variable/jura": "catalog:",
		"@fontsource-variable/nunito": "catalog:",
		"@fontsource-variable/quicksand": "catalog:",
		"@fontsource-variable/urbanist": "catalog:",
		"@fontsource/dm-serif-display": "catalog:",
		"@fontsource/gugi": "catalog:",
		"@fontsource/kiwi-maru": "catalog:",
		"@fontsource/m-plus-rounded-1c": "catalog:",
		"@fontsource/maple-mono": "catalog:",
		"@histoire/plugin-vue": "catalog:",
		"@iconify-json/carbon": "catalog:",
		"@iconify-json/eos-icons": "catalog:",
		"@iconify-json/lucide": "catalog:",
		"@iconify-json/ph": "catalog:",
		"@iconify-json/simple-icons": "catalog:",
		"@iconify-json/solar": "catalog:",
		"@iconify-json/svg-spinners": "catalog:",
		"@iconify-json/vscode-icons": "catalog:",
		"@moeru/std": "catalog:",
		"@pinia/testing": "catalog:",
		"@proj-airi/api-server": "workspace:*",
		"@proj-airi/lobe-icons": "catalog:",
		"@proj-airi/stream-kit": "workspace:*",
		"@types/audioworklet": "catalog:",
		"@types/culori": "catalog:",
		"@types/d3": "catalog:",
		"@types/hast": "catalog:",
		"@types/mdast": "catalog:",
		"@types/splitpanes": "catalog:",
		"@types/unist": "catalog:",
		"@types/ws": "catalog:",
		"@unocss/reset": "catalog:",
		"@vitejs/plugin-vue": "catalog:",
		"clustr": "catalog:",
		"csstype": "catalog:",
		"histoire": "catalog:",
		"is-network-error": "catalog:",
		"localforage": "catalog:",
		"unocss": "catalog:",
		"unplugin-basemove": "catalog:",
		"unplugin-info": "catalog:",
		"unplugin-yaml": "catalog:",
		"vite": "catalog:",
		"vitest-browser-vue": "catalog:",
		"vue": "catalog:",
		"vue-tsc": "catalog:",
		"ws": "catalog:"
	}
};

export { setStoreI18nFallback, useStoreI18n, package_default };
