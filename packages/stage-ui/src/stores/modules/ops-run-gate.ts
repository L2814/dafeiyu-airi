/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** Generation guard for timed and stoppable ops checks. Late work may finish, but cannot apply. */
function createOpsRunGate() {
	let generation = 0;
	let stopped = false;
	return {
		begin() {
			return ++generation;
		},
		owns(run) {
			return !stopped && run === generation;
		},
		isCurrent(run, enabled) {
			return !stopped && enabled && run === generation;
		},
		invalidate(run) {
			if (stopped || run !== void 0 && run !== generation) return false;
			generation += 1;
			return true;
		},
		stop() {
			if (stopped) return;
			stopped = true;
			generation += 1;
		},
		isStopped() {
			return stopped;
		}
	};
}

export { createOpsRunGate };
