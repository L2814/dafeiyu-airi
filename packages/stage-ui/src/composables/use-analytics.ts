/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed } from "vue";
import { isStageTamagotchi, isStageCapacitor } from "../../../stage-shared/src/environment";
import { stringifyEntitiesLight } from "stringify-entities";
import { ccount } from "ccount/index";
import { useStoreI18n } from "../libs/i18n/fallback";
import { useSettingsAnalytics } from "../stores/settings/analytics";
import { isAnalyticsAvailableInBuild, captureAnalyticsEvent } from "../libs/product-signals/client";
import { captureTrackButtonEvent } from "../libs/product-signals/events/interaction";
import { getAnalyticsPrivacyPolicyUrl } from "../libs/product-signals/privacy-policy";
import { getAnalytics, enableAnalytics } from "../libs/product-signals/index";
import { useSettingsGeneral } from "../stores/settings/general";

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
* @typedef {import("./index").State} State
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
function getConversationAnalyticsSurface() {
	if (isStageTamagotchi()) return "electron";
	if (isStageCapacitor()) return "mobile";
	return "web";
}
function useAnalytics() {
	const analytics = getAnalytics();
	const settingsAnalytics = useSettingsAnalytics();
	const settingsGeneral = useSettingsGeneral();
	const { locale } = useStoreI18n();
	const privacyPolicyUrl = computed(() => getAnalyticsPrivacyPolicyUrl(locale.value || settingsGeneral.language));
	const isAnalyticsEnabled = computed(() => isAnalyticsAvailableInBuild() && settingsAnalytics.analyticsEnabled);
	function canCapture() {
		if (!isAnalyticsEnabled.value) return false;
		return enableAnalytics();
	}
	function trackProviderClick(providerId, module) {
		if (!canCapture()) return;
		captureAnalyticsEvent("provider_card_clicked", {
			provider_id: providerId,
			module,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: "provider_card",
			trigger_type: "user_action"
		});
	}
	function trackFirstMessage() {
		if (!canCapture()) return;
		analytics.recordFirstMessage();
	}
	/**
	* Pricing funnel — step 1.
	*
	* Use when:
	* - Any UI surface that shows Flux packages / subscription plans renders.
	*   Current surfaces: `settings_flux` (in-app billing settings). Future
	*   surfaces (a public pricing landing page, an upsell modal) just pass a
	*   different `entry_surface` so the funnel split stays clean.
	*
	* Expects:
	* - `entry_surface` is a stable identifier — don't rename without coordinating
	*   OpenPanel funnel definitions in `docs/ai-context/metrics-ownership.md`.
	*/
	function trackPricingViewed(entrySurface, planPeriod) {
		if (!canCapture()) return;
		captureAnalyticsEvent("pricing_page_viewed", {
			entry_surface: entrySurface,
			...planPeriod && { plan_period: planPeriod }
		});
	}
	/**
	* Pricing funnel — step 2. Fires when the user picks a plan/package but
	* hasn't yet kicked off the Stripe checkout redirect.
	*/
	function trackPlanSelected(planId, properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("plan_selected", {
			plan_id: planId,
			...properties
		});
	}
	/**
	* Pricing funnel — step 3. Fires right before redirecting to Stripe
	* checkout (i.e. the SPA has the `checkout_session_id` and is about to
	* `window.location.href = data.url`).
	*
	* Expects:
	* - Caller awaits or fire-and-forgets this call immediately before
	*   `window.location.href = ...`. `beforeNavigation` lets the installed
	*   adapter choose a delivery mechanism that survives document unload.
	*
	* The funnel terminator `payment_completed` is forwarded to OpenPanel
	* server-side by the product-events service, keyed by the Better Auth
	* user id.
	*/
	function trackCheckoutStarted(planId, properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("checkout_started", {
			plan_id: planId,
			...properties
		}, { beforeNavigation: true });
	}
	function trackPaywallSeen(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("paywall_seen", {
			entry_surface: properties.entry_surface,
			app_surface: getConversationAnalyticsSurface(),
			reason: properties.reason,
			flux_balance_bucket: properties.flux_balance_bucket
		});
	}
	/**
	* OAuth/OIDC callback landing failed before a session existed. Stage
	* values map 1:1 to the guard branches in `pages/auth/callback.vue` so
	* the funnel can tell a provider-side denial from a lost PKCE state.
	*/
	function trackOauthCallbackFailed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("oauth_callback_failed", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackPasswordChanged() {
		if (!canCapture()) return;
		captureAnalyticsEvent("password_changed", { app_surface: getConversationAnalyticsSurface() });
	}
	function trackPasswordResetRequested() {
		if (!canCapture()) return;
		captureAnalyticsEvent("password_reset_requested", { app_surface: getConversationAnalyticsSurface() });
	}
	function trackOauthProviderLinkStarted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("oauth_provider_link_started", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		}, { beforeNavigation: true });
	}
	function trackOauthProviderUnlinked(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("oauth_provider_unlinked", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	/** Records explicit deletion intent before the server accepts or rejects the request. */
	function trackAccountDeletionRequested() {
		if (!canCapture()) return;
		captureAnalyticsEvent("account_deletion_requested", { app_surface: getConversationAnalyticsSurface() });
	}
	/** Records server-confirmed deletion while honoring the same analytics consent as other events. */
	function trackAccountDeletionCompleted() {
		if (!canCapture()) return;
		captureAnalyticsEvent("account_deletion_completed", { app_surface: getConversationAnalyticsSurface() });
	}
	function trackOnboardingStarted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("onboarding_started", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackOnboardingCompleted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("onboarding_completed", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	/** Retention driver — character creation is a strong D7 retention predictor. */
	function trackCharacterCreated(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("character_created", properties);
	}
	/** Feature adoption — voice mode is a candidate retention lever; cohort comparisons live in OpenPanel. */
	function trackVoiceModeActivated(characterId) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_mode_activated", characterId ? { character_id: characterId } : {});
	}
	/**
	* Feature adoption — model switching frequency tells us whether
	* routing/auto-pick changes are needed. Reason discriminates manual UI
	* switch vs future auto-routing decisions.
	*/
	function trackModelSwitched(fromModel, toModel, reason = "manual") {
		if (!canCapture()) return;
		captureAnalyticsEvent("model_switched", {
			from_model: fromModel,
			to_model: toModel,
			reason,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: reason === "manual" ? "selection" : "automatic",
			trigger_type: reason === "manual" ? "user_action" : "user_flow_result"
		});
	}
	/**
	* Retention cohort denominator — every chat session start. Pair with
	* `payment_completed` cohort to compute "active paying user" retention
	* curves in OpenPanel.
	*/
	function trackChatSessionStarted(modelId, sessionIndex) {
		if (!canCapture()) return;
		captureAnalyticsEvent("chat_session_started", {
			model_id: modelId,
			...sessionIndex != null && { session_index: sessionIndex }
		});
	}
	/** Closing event for one full message round (user send → assistant render). */
	function trackMessageRound(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("message_round", properties);
	}
	/** Canonical failure event for every user-to-assistant round, including post-activation turns. */
	function trackMessageRoundFailed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("message_round_failed", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackMessageSent(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("message_sent", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: properties.mode === "voice" ? "voice" : "text_input",
			trigger_type: "user_action"
		});
	}
	function trackProviderConnectionTestStarted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("provider_connection_test_started", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: "button",
			trigger_type: "user_action"
		});
	}
	function trackProviderConnectionTestCompleted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("provider_connection_test_completed", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: "button",
			trigger_type: "user_flow_result"
		});
	}
	function trackTtsStopClicked(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("tts_stop_clicked", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackSpeechMuteToggled(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("speech_mute_toggled", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackChatSessionSelected(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("chat_session_selected", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackChatMessageDeleted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("chat_message_deleted", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackChatMessagesCleared(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("chat_messages_cleared", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackChatMessageRetried(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("chat_message_retried", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackConversationCreated(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("conversation_created", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackConversationRenamed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("conversation_renamed", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackConversationShared(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("conversation_shared", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackConversationDeleted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("conversation_deleted", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackSttSucceeded(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("stt_succeeded", properties);
	}
	function trackSttFailed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("stt_failed", properties);
	}
	function trackVoiceInputStarted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_input_started", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: "voice",
			trigger_type: "user_action"
		});
	}
	function trackMicrophonePermissionDenied(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("microphone_permission_denied", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: "voice",
			trigger_type: "user_flow_result"
		});
	}
	function trackVoiceInputCancelled(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_input_cancelled", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: "voice",
			trigger_type: "user_flow_result"
		});
	}
	function trackBugReportSubmitted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("bug_report_submitted", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackFeedbackSubmitted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("feedback_submitted", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackPttPressed() {
		if (!canCapture()) return;
		captureAnalyticsEvent("ptt_pressed", {});
	}
	function trackPttReleased(holdMs) {
		if (!canCapture()) return;
		captureAnalyticsEvent("ptt_released", { hold_ms: holdMs });
	}
	function trackTtsProviderSelected(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("tts_provider_selected", {
			...properties,
			app_surface: getConversationAnalyticsSurface(),
			trigger_method: properties.source === "chat_auto_tts" ? "automatic" : "selection",
			trigger_type: properties.source === "chat_auto_tts" ? "user_flow_result" : "user_action"
		});
	}
	function trackVoiceSelected(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_selected", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackVoicePreviewPlayed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_preview_played", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackVoicePackBound(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_pack_bound", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackAttachmentUploaded(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("attachment_uploaded", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackOfficialTtsExposed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("official_tts_exposed", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackPresetUsed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("preset_used", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackOfficialTtsPreviewStarted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("official_tts_preview_started", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackOfficialTtsPreviewSucceeded(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("official_tts_preview_succeeded", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackSettingsChanged(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("settings_changed", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackSupportContacted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("support_contacted", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackAutonomousGenerateText(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("autonomous_generate_text", properties);
	}
	function trackCardEdited(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("card_edited", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	/** Stage background switched on the active card. `cleared` = set to none. */
	function trackSceneBackgroundSet(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("scene_background_set", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackCharacterUpdated(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("character_updated", properties);
	}
	function trackAppLoaded(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("app_loaded", properties);
	}
	function trackCharacterDeleted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("character_deleted", properties);
	}
	function trackCharacterSwitched(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("character_switched", properties);
	}
	function trackChatSessionDeleted(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("chat_session_deleted", properties);
	}
	function trackOnboardingStepCompleted(step) {
		if (!canCapture()) return;
		captureAnalyticsEvent("onboarding_step_completed", { step });
	}
	function trackOnboardingSkipped(at_step) {
		if (!canCapture()) return;
		captureAnalyticsEvent("onboarding_skipped", { at_step });
	}
	function trackFluxLowWarningShown(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("flux_low_warning_shown", properties);
	}
	function trackFluxTopupClicked(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("flux_topup_clicked", properties);
	}
	function trackQuotaLimitReached(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("quota_limit_reached", properties);
	}
	function trackUpgradeClicked(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("upgrade_clicked", properties);
	}
	function trackFeatureUsed(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("feature_used", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	/**
	* One event for every destructive/exporting action on the data settings
	* page. Wipes and exports often precede churn, so cohorts built on this
	* event feed the at-risk-user list. Fires only after the action
	* succeeded — a failed wipe is not a churn signal.
	*/
	function trackDataAction(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("data_action", {
			...properties,
			app_surface: getConversationAnalyticsSurface()
		});
	}
	function trackControlsIslandAction(properties) {
		captureTrackButtonEvent({
			name: "controls_island_action",
			...properties
		});
	}
	function trackSpotlightUsed() {
		if (!canCapture()) return;
		captureAnalyticsEvent("spotlight_used", {});
	}
	function trackWidgetOpened(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("widget_opened", properties);
	}
	function trackUpdateCheckClicked(properties) {
		captureTrackButtonEvent({
			name: "update_check_clicked",
			...properties
		});
	}
	function trackUpdateDownloaded(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("update_downloaded", properties);
	}
	/** User confirmed restart-and-install; the app quits right after. */
	function trackUpdateInstallClicked(properties) {
		captureTrackButtonEvent({
			name: "update_install_clicked",
			...properties
		});
	}
	function trackMcpServerAdded() {
		captureTrackButtonEvent({
			name: "mcp_server_updated",
			action: "add"
		});
	}
	function trackMcpServerRemoved() {
		captureTrackButtonEvent({
			name: "mcp_server_updated",
			action: "remove"
		});
	}
	function trackMcpConnectionTestRun(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("mcp_connection_test_run", properties);
	}
	/** Pairing QR revealed — the funnel start for `device_channel_connected`. */
	function trackDevicePairingQrShown() {
		if (!canCapture()) return;
		captureAnalyticsEvent("device_pairing_qr_shown", {});
	}
	function trackVoiceCloneCreated(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("voice_clone_created", properties);
	}
	function trackDeviceChannelConnected(properties) {
		if (!canCapture()) return;
		captureAnalyticsEvent("device_channel_connected", properties);
	}
	return {
		privacyPolicyUrl,
		trackProviderClick,
		trackFirstMessage,
		trackPricingViewed,
		trackPlanSelected,
		trackCheckoutStarted,
		trackPaywallSeen,
		trackOauthCallbackFailed,
		trackPasswordChanged,
		trackPasswordResetRequested,
		trackOauthProviderLinkStarted,
		trackOauthProviderUnlinked,
		trackAccountDeletionRequested,
		trackAccountDeletionCompleted,
		trackOnboardingStarted,
		trackOnboardingCompleted,
		trackCharacterCreated,
		trackVoiceModeActivated,
		trackModelSwitched,
		trackChatSessionStarted,
		trackMessageRound,
		trackMessageRoundFailed,
		trackMessageSent,
		trackProviderConnectionTestStarted,
		trackProviderConnectionTestCompleted,
		trackTtsStopClicked,
		trackSpeechMuteToggled,
		trackChatSessionSelected,
		trackChatMessageDeleted,
		trackChatMessagesCleared,
		trackChatMessageRetried,
		trackConversationCreated,
		trackConversationRenamed,
		trackConversationShared,
		trackConversationDeleted,
		trackSttSucceeded,
		trackSttFailed,
		trackVoiceInputStarted,
		trackMicrophonePermissionDenied,
		trackVoiceInputCancelled,
		trackBugReportSubmitted,
		trackFeedbackSubmitted,
		trackPttPressed,
		trackPttReleased,
		trackTtsProviderSelected,
		trackVoiceSelected,
		trackVoicePreviewPlayed,
		trackVoicePackBound,
		trackAttachmentUploaded,
		trackPresetUsed,
		trackSettingsChanged,
		trackSupportContacted,
		trackOfficialTtsExposed,
		trackOfficialTtsPreviewStarted,
		trackOfficialTtsPreviewSucceeded,
		trackAutonomousGenerateText,
		trackAppLoaded,
		trackCardEdited,
		trackSceneBackgroundSet,
		trackCharacterUpdated,
		trackCharacterDeleted,
		trackCharacterSwitched,
		trackChatSessionDeleted,
		trackOnboardingStepCompleted,
		trackOnboardingSkipped,
		trackFluxLowWarningShown,
		trackFluxTopupClicked,
		trackQuotaLimitReached,
		trackUpgradeClicked,
		trackFeatureUsed,
		trackVoiceCloneCreated,
		trackDeviceChannelConnected,
		trackDataAction,
		trackControlsIslandAction,
		trackSpotlightUsed,
		trackWidgetOpened,
		trackUpdateCheckClicked,
		trackUpdateDownloaded,
		trackUpdateInstallClicked,
		trackMcpServerAdded,
		trackMcpServerRemoved,
		trackMcpConnectionTestRun,
		trackDevicePairingQrShown
	};
}

export { getConversationAnalyticsSurface, useAnalytics };
