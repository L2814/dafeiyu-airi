/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
var PET_IDLE_STATE = {
	mood: "idle",
	bubble: "我在这儿。点点我，或者来和我说说话吧。",
	choices: [],
	inputOpen: false,
	dragging: false
};
function showPetSpeech(state, text) {
	const bubble = text.trim().slice(0, 280);
	if (!bubble) return state;
	return {
		...state,
		mood: "speaking",
		bubble,
		choices: [],
		inputOpen: false
	};
}
function showPetQuestion(state, prompt, choices) {
	const bubble = prompt.trim().slice(0, 280);
	return {
		...state,
		mood: "curious",
		bubble: bubble || "你觉得呢？",
		choices: choices.slice(0, 4).map((choice) => ({
			...choice,
			label: choice.label.slice(0, 48)
		})),
		inputOpen: false
	};
}
function selectPetChoice(state, id) {
	return state.choices.find((choice) => choice.id === id);
}
function setPetListening(state, listening) {
	return {
		...state,
		mood: listening ? "listening" : "idle",
		bubble: listening ? "嗯？我在听。" : state.bubble
	};
}
function togglePetInput(state) {
	return {
		...state,
		inputOpen: !state.inputOpen,
		choices: [],
		mood: state.inputOpen ? "idle" : "curious"
	};
}
function setPetDragging(state, dragging) {
	return {
		...state,
		dragging
	};
}
function petTouchReply(state, count) {
	const bubbles = [
		"被你发现啦。",
		"嗯？我在呢。",
		"再摸摸头嘛。"
	];
	return {
		...state,
		mood: "happy",
		bubble: bubbles[Math.max(0, count - 1) % bubbles.length],
		choices: [],
		inputOpen: false
	};
}

export { PET_IDLE_STATE, showPetSpeech, showPetQuestion, selectPetChoice, setPetListening, togglePetInput, setPetDragging, petTouchReply };
