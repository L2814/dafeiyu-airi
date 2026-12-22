/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/**
* Stopping her own playback before the microphone opens.
*
* The window that records is not always the window that plays: the chat window owns the microphone, the
* stage window owns the speaker. Without this, pressing the talk key while she is mid-sentence records her
* own voice into the transcription. The two windows already share a BroadcastChannel speech bus, so this is
* a request over that bus rather than new IPC.
*
* The logic lives here, apart from the composable, so it can be tested without a browser.
*/
/** The cause shown to the interrupt handler; also what shows up in its logs. */
var RECORDING_CAUSE = "user-recording";
/**
* Never throws: a failing bus must not stop the user from talking. The worst case is the old behaviour,
* where her voice ends up in the recording.
*/
async function hushOwnVoiceForRecording(deps) {
	let turns;
	try {
		turns = await deps.getTurns();
	} catch {
		return { hushed: 0 };
	}
	if (!turns || turns.length === 0) return { hushed: 0 };
	try {
		const status = (await deps.interrupt(turns, RECORDING_CAUSE))?.status;
		deps.log?.("hushed her own speech before recording", {
			turns: turns.length,
			status
		});
		return status === void 0 ? { hushed: turns.length } : {
			hushed: turns.length,
			status
		};
	} catch {
		return { hushed: turns.length };
	}
}

export { RECORDING_CAUSE, hushOwnVoiceForRecording };
