/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";
import { resolveRolePick, sanitizeRoleMap } from "./modules/model-roles";

/**
* Per-role model choices, mirroring OpenAmika's `config/llm_roles.json` (`f_roles.py`
* calls it "validated model-role selections"). Empty means "use the conversational
* model for everything", which is the honest default: one model, one bill.
*/
var useModelRolesStore = defineStore("model-roles", () => {
	const roles = useLocalStorage("settings/model-roles", {}, { listenToStorageChanges: true });
	/** localStorage is user-editable; never trust it directly. */
	function sanitized() {
		return sanitizeRoleMap(roles.value);
	}
	function pick(role, fallback) {
		return resolveRolePick(sanitized(), role, fallback);
	}
	function setRole(role, next) {
		const current = { ...sanitized() };
		if (next && next.providerId && next.model) current[role] = {
			providerId: next.providerId,
			model: next.model
		};
		else delete current[role];
		roles.value = current;
	}
	function clear() {
		roles.value = {};
	}
	return {
		roles,
		sanitized,
		pick,
		setRole,
		clear
	};
});

export { useModelRolesStore };
