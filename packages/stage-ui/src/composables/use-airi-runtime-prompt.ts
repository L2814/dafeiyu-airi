/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { useStoreI18n } from "../libs/i18n/fallback";
import { EMOTION_VALUES } from "../constants/emotions";

var RUNTIME_PROMPT_KEYS = [
	"base.prompt.emotion",
	"base.prompt.emoji",
	"base.prompt.suffix"
];
/** Returns the localized emotion and emoji prompt for each model request. */
function useAiriRuntimePrompt() {
	const { locale, t, te } = useStoreI18n();
	return computed(() => {
		if (!RUNTIME_PROMPT_KEYS.every((key) => te(key, locale.value))) return "";
		return [
			t("base.prompt.emotion"),
			EMOTION_VALUES.map((emotion) => `- ${emotion} (Emotion for feeling ${EMOTION_EmotionMotionName_value[emotion]})`).join("\n"),
			t("base.prompt.suffix"),
			t("base.prompt.emoji")
		].join("\n\n");
	});
}

export { RUNTIME_PROMPT_KEYS, useAiriRuntimePrompt };
