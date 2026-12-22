/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { computed, ref } from "vue";
/**
* How an expression reaches the face.
*
* A cut reads as a different picture; a move reads as a feeling. Every expression is a set of
* parameter targets, so easing `currentValue` toward them over a couple of seconds turns the same
* table into a trajectory — no per-emotion keyframe tables to keep in sync with the art.
*/
var EXPRESSION_TRAIL_MS = 2400;
/** Ease-out cubic: quick off the mark, settles without overshoot. */
function trailProgress(elapsedMs, durationMs = EXPRESSION_TRAIL_MS) {
	if (!(durationMs > 0)) return 1;
	return 1 - (1 - Math.min(1, Math.max(0, elapsedMs / durationMs))) ** 3;
}
/** Value of one parameter at `progress` (0..1) of a trail from `from` to `to`. */
function trailValue(from, to, progress) {
	const p = Math.min(1, Math.max(0, progress));
	return from + (to - from) * p;
}
/**
* Creates the expression registry for one Live2D Root.
*
* Each Root receives a separate registry, executor, and timer lifecycle.
*/
function createLive2DExpressionsContext(options) {
	const definitions = ref(/* @__PURE__ */ new Map());
	const parameters = ref(/* @__PURE__ */ new Map());
	const activeLastFrame = /* @__PURE__ */ new Set();
	let previewExpressionNames = [];
	let previewParameters = /* @__PURE__ */ new Map();
	let executor;
	let executionResetTimer;
	let executionGeneration = 0;
	const available = computed(() => [...definitions.value.values()].map((definition) => ({
		name: definition.name,
		fileName: definition.fileName,
		parameters: definition.parameters
	})));
	const enabled = computed(() => available.value.filter(options.isEnabled));
	function cancelExecutionReset() {
		executionGeneration += 1;
		if (executionResetTimer === void 0) return;
		clearTimeout(executionResetTimer);
		executionResetTimer = void 0;
	}
	function rebuildParameters() {
		const previousParameters = parameters.value;
		const nextParameters = /* @__PURE__ */ new Map();
		for (const definition of definitions.value.values()) for (const parameter of definition.parameters) {
			if (nextParameters.has(parameter.parameterId)) continue;
			const previous = previousParameters.get(parameter.parameterId);
			const modelDefault = previous?.modelDefault ?? options.getParameterDefault(parameter.parameterId);
			const defaultValue = parameter.blend === "Add" ? 0 : parameter.blend === "Multiply" ? 1 : modelDefault;
			nextParameters.set(parameter.parameterId, {
				parameterId: parameter.parameterId,
				blend: parameter.blend,
				activeBlend: previous?.activeBlend ?? parameter.blend,
				currentValue: previous?.blend === parameter.blend ? previous.currentValue : defaultValue,
				defaultValue,
				modelDefault
			});
		}
		parameters.value = nextParameters;
	}
	function register(definition) {
		const currentDefinition = definitions.value.get(definition.name);
		const nextDefinitions = new Map(definitions.value);
		nextDefinitions.set(definition.name, {
			...definition,
			parameters: [...definition.parameters]
		});
		definitions.value = nextDefinitions;
		const registeredDefinition = definitions.value.get(definition.name);
		rebuildParameters();
		setPreviewExpressions(previewExpressionNames);
		return () => {
			if (definitions.value.get(definition.name) !== registeredDefinition) return;
			const definitionsAfterCleanup = new Map(definitions.value);
			if (currentDefinition) definitionsAfterCleanup.set(definition.name, currentDefinition);
			else definitionsAfterCleanup.delete(definition.name);
			definitions.value = definitionsAfterCleanup;
			rebuildParameters();
			setPreviewExpressions(previewExpressionNames);
		};
	}
	function setPreviewExpressions(names) {
		previewExpressionNames = [...names];
		previewParameters = /* @__PURE__ */ new Map();
		for (const name of names) for (const parameter of definitions.value.get(name)?.parameters ?? []) previewParameters.set(parameter.parameterId, parameter);
	}
	let trailFrame;
	function activate(name) {
		const definition = definitions.value.get(name);
		if (!definition) return false;
		const starts = /* @__PURE__ */ new Map();
		for (const definitionParameter of definition.parameters) {
			const parameter = parameters.value.get(definitionParameter.parameterId);
			if (!parameter) continue;
			parameter.activeBlend = definitionParameter.blend;
			starts.set(definitionParameter.parameterId, parameter.currentValue);
		}
		if (typeof requestAnimationFrame !== "function") {
			for (const definitionParameter of definition.parameters) {
				const parameter = parameters.value.get(definitionParameter.parameterId);
				if (parameter) parameter.currentValue = definitionParameter.value;
			}
			return true;
		}
		const begunAt = performance.now();
		cancelTrail();
		const step = () => {
			const progress = trailProgress(performance.now() - begunAt);
			for (const definitionParameter of definition.parameters) {
				const parameter = parameters.value.get(definitionParameter.parameterId);
				if (!parameter) continue;
				parameter.currentValue = trailValue(starts.get(definitionParameter.parameterId) ?? parameter.currentValue, definitionParameter.value, progress);
			}
			if (progress < 1) trailFrame = requestAnimationFrame(step);
			else trailFrame = void 0;
		};
		trailFrame = requestAnimationFrame(step);
		return true;
	}
	function cancelTrail() {
		if (trailFrame !== void 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(trailFrame);
		trailFrame = void 0;
	}
	function reset() {
		cancelTrail();
		for (const parameter of parameters.value.values()) {
			parameter.activeBlend = parameter.blend;
			parameter.currentValue = parameter.defaultValue;
		}
	}
	function setExecutor(nextExecutor) {
		cancelExecutionReset();
		executor = nextExecutor;
	}
	async function execute(request) {
		if (!enabled.value.some((expression) => expression.name === request.name) || !executor) return false;
		cancelExecutionReset();
		const generation = executionGeneration;
		const activeExecutor = executor;
		const activated = await activeExecutor.activate(request.name);
		if (!activated || generation !== executionGeneration || activeExecutor !== executor) return activated;
		if (request.duration !== void 0 && Number.isFinite(request.duration) && request.duration > 0) executionResetTimer = setTimeout(() => {
			if (generation !== executionGeneration || activeExecutor !== executor) return;
			executionResetTimer = void 0;
			executionGeneration += 1;
			activeExecutor.reset();
		}, request.duration * 1e3);
		return true;
	}
	async function resetExecution() {
		const activeExecutor = executor;
		cancelExecutionReset();
		return activeExecutor?.reset() ?? false;
	}
	function apply(coreModel) {
		const activeThisFrame = /* @__PURE__ */ new Set();
		for (const parameter of parameters.value.values()) {
			const preview = previewParameters.get(parameter.parameterId);
			if (!preview && parameter.currentValue === parameter.defaultValue) continue;
			let value = preview?.value ?? parameter.currentValue;
			const blend = preview?.blend ?? parameter.activeBlend;
			if (blend === "Add") value = parameter.modelDefault + value;
			else if (blend === "Multiply") value = coreModel.getParameterValueById(parameter.parameterId) * value;
			coreModel.setParameterValueById(parameter.parameterId, value);
			activeThisFrame.add(parameter.parameterId);
		}
		for (const parameterId of activeLastFrame) {
			if (activeThisFrame.has(parameterId)) continue;
			const parameter = parameters.value.get(parameterId);
			if (parameter) coreModel.setParameterValueById(parameterId, parameter.modelDefault);
		}
		activeLastFrame.clear();
		for (const parameterId of activeThisFrame) activeLastFrame.add(parameterId);
	}
	function clear() {
		cancelExecutionReset();
		activeLastFrame.clear();
		previewExpressionNames = [];
		previewParameters = /* @__PURE__ */ new Map();
		executor = void 0;
		definitions.value = /* @__PURE__ */ new Map();
		parameters.value = /* @__PURE__ */ new Map();
	}
	return {
		definitions,
		parameters,
		available,
		enabled,
		register,
		setExecutor,
		execute,
		resetExecution,
		setPreviewExpressions,
		activate,
		reset,
		apply,
		clear
	};
}
/** Parses one exp3 JSON resource into a registration definition. */
function parseLive2DExpression(name, fileName, source) {
	const value = JSON.parse(source);
	if (typeof value !== "object" || value === null || !("Parameters" in value) || !Array.isArray(value.Parameters)) throw new TypeError(`Expression file "${fileName}" does not contain a Parameters array.`);
	return {
		name,
		fileName,
		parameters: value.Parameters.map((parameter) => {
			if (typeof parameter !== "object" || parameter === null || !("Id" in parameter) || typeof parameter.Id !== "string" || !("Value" in parameter) || typeof parameter.Value !== "number") throw new TypeError(`Expression file "${fileName}" contains an invalid parameter.`);
			let blend = "Overwrite";
			if ("Blend" in parameter && parameter.Blend === "Add") blend = "Add";
			else if ("Blend" in parameter && parameter.Blend === "Multiply") blend = "Multiply";
			return {
				parameterId: parameter.Id,
				value: parameter.Value,
				blend
			};
		})
	};
}

export { EXPRESSION_TRAIL_MS, trailProgress, trailValue, createLive2DExpressionsContext, parseLive2DExpression };
