/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { defineStore } from "pinia";
import { useLocalStorageManualReset } from "../../../stage-shared/src/composables/use-local-storage-manual-reset/index";

/**
* Whether the companion has been introduced to its owner yet.
*
* The app's own onboarding asks for a model provider. It never asks who the human is or where they
* live, so she had to either guess or stay vague. This is the small second introduction: one card,
* two questions, asked once.
*
* The flag is local storage, so an unanswered card returns on the next start and a finished one
* never comes back.
*/
var useCompanionIntroStore = defineStore("companion-intro", () => {
	const done = useLocalStorageManualReset("settings/companion-intro/done", false);
	function finish() {
		done.value = true;
	}
	function reset() {
		done.value = false;
	}
	return {
		done,
		finish,
		reset
	};
});

export { useCompanionIntroStore };
