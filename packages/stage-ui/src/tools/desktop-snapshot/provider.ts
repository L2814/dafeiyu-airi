/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { SnapshotError, formatRef, createSnapshotId } from "./types";

/**
* Collecting and normalizing are two separate things.
*
* A provider knows where the elements come from — a Windows process, a fake list in a test — and
* hands over raw rectangles. This file knows what a snapshot is: which elements survive, how they
* are numbered, what a name looks like. Nothing here spawns a process or touches a platform API,
* which is why the whole contract can be tested with a plain object.
*/
/** The most elements one capture keeps, so a runaway tree cannot fill memory. */
var MAX_CAPTURED_ELEMENTS = 1e3;
/** Deepest level of nesting kept. Real accessibility trees stay well under this. */
var MAX_DEPTH = 32;
/** Longest name kept. Longer ones are cut, so one dialog cannot flood the context. */
var MAX_NAME_LENGTH = 200;
var WINDOW_ROLE = "window";
var GROUP_ROLE = "group";
/**
* Roles that an action layer could act on. Kept in the ARIA vocabulary, plus the few names that
* Windows UIA uses for the same things, because a snapshot is read by a model, not by a framework.
*/
var INTERACTIVE_ROLES = /* @__PURE__ */ new Set([
	"button",
	"check box",
	"checkbox",
	"combo box",
	"combobox",
	"edit",
	"gridcell",
	"hyperlink",
	"link",
	"list item",
	"listbox",
	"menu item",
	"menuitem",
	"menuitemcheckbox",
	"menuitemradio",
	"option",
	"radio",
	"searchbox",
	"slider",
	"spin button",
	"spinbutton",
	"switch",
	"tab",
	"text box",
	"textbox",
	"tree item",
	"treeitem"
]);
/**
* The capture itself is not possible here — the platform is not Windows, PowerShell is missing,
* or both. The tool turns this into an explicit `UNSUPPORTED` answer instead of an empty
* snapshot, because an empty snapshot would read as "the desktop has nothing on it".
*/
var DesktopCaptureUnsupportedError = class extends Error {
	code = "UNSUPPORTED";
	reason;
	constructor(reason) {
		super(`Desktop capture is unavailable: ${reason}`);
		this.name = "DesktopCaptureUnsupportedError";
		this.reason = reason;
	}
	toJSON() {
		return {
			code: this.code,
			message: this.message,
			reason: this.reason
		};
	}
};
/**
* Takes one snapshot: reads the raw windows, then normalizes them.
*
* @throws {SnapshotError} `INVALID_ARGS` for a bad option or a provider without `listWindows`.
* @throws {DesktopCaptureUnsupportedError} when the provider cannot capture at all.
*/
async function collectSnapshot(provider, options = {}) {
	if (!provider || typeof provider.listWindows !== "function") throw new SnapshotError("INVALID_ARGS", "A desktop provider is an object with a listWindows() method.");
	const limit = resolveLimit(options.maxElements);
	const windows = await provider.listWindows();
	if (!Array.isArray(windows)) throw new SnapshotError("INVALID_ARGS", "listWindows() returns a list of windows.");
	const capturedAt = (options.now?.() ?? /* @__PURE__ */ new Date()).toISOString();
	const screen = sanitizeBounds(options.screenBounds) ?? sanitizeBounds(provider.screenBounds?.());
	const selected = selectWindows(windows, options.windowTitle);
	return {
		snapshotId: options.createId?.() ?? createSnapshotId(),
		capturedAt,
		focusWindow: focusWindowName(windows),
		elements: normalizeElements(selected, screen, limit)
	};
}
function resolveLimit(maxElements) {
	if (maxElements === void 0) return MAX_CAPTURED_ELEMENTS;
	if (!Number.isInteger(maxElements) || maxElements < 1) throw new SnapshotError("INVALID_ARGS", `maxElements is a positive integer, got ${String(maxElements)}.`);
	return Math.min(maxElements, MAX_CAPTURED_ELEMENTS);
}
/** A rectangle that is usable as-is, or nothing. Zero-area and non-finite rectangles are nothing. */
function sanitizeBounds(raw) {
	if (!raw) return null;
	if (![
		raw.x,
		raw.y,
		raw.width,
		raw.height
	].every((value) => typeof value === "number" && Number.isFinite(value))) return null;
	const bounds = {
		x: Math.trunc(raw.x),
		y: Math.trunc(raw.y),
		width: Math.trunc(raw.width),
		height: Math.trunc(raw.height)
	};
	return bounds.width > 0 && bounds.height > 0 ? bounds : null;
}
/**
* The part of a rectangle that is inside `clip`.
*
* This is what keeps a minimized window out of a snapshot: Windows reports one at
* `-32000,-32000,160,28`, which is off every screen and clips to nothing. It also trims the
* off-screen edges of a window that hangs over the side of the display, so every rectangle a
* snapshot prints is somewhere the user could actually see.
*/
function clipBounds(raw, clip) {
	const bounds = sanitizeBounds(raw);
	if (!bounds) return null;
	if (!clip) return bounds;
	const left = Math.max(bounds.x, clip.x);
	const top = Math.max(bounds.y, clip.y);
	const right = Math.min(bounds.x + bounds.width, clip.x + clip.width);
	const bottom = Math.min(bounds.y + bounds.height, clip.y + clip.height);
	if (right <= left || bottom <= top) return null;
	return {
		x: left,
		y: top,
		width: right - left,
		height: bottom - top
	};
}
/** One line, no runs of whitespace, cut at {@link MAX_NAME_LENGTH}. An absent name is an empty one. */
function normalizeName(value) {
	if (typeof value !== "string") return "";
	const collapsed = value.replace(/\s+/g, " ").trim();
	return collapsed.length > MAX_NAME_LENGTH ? `${collapsed.slice(0, MAX_NAME_LENGTH).trimEnd()}…` : collapsed;
}
function inferRole(role, depth) {
	const declared = typeof role === "string" ? role.trim().toLowerCase() : "";
	if (declared) return declared;
	return depth === 0 ? WINDOW_ROLE : GROUP_ROLE;
}
function focusWindowName(windows) {
	const focused = windows.find((window) => window.focused === true) ?? windows[0];
	return focused ? normalizeName(focused.name ?? focused.title) : "";
}
function selectWindows(windows, windowTitle) {
	const wanted = normalizeName(windowTitle).toLowerCase();
	if (!wanted) return windows;
	return windows.filter((window) => normalizeName(window.name ?? window.title).toLowerCase().includes(wanted));
}
/**
* Walks the tree in capture order — a window, then its children, then the next window — and
* numbers what survives. Numbering happens after the filter, so `@e1` is always the first element
* the caller can see.
*/
function normalizeElements(windows, screen, limit) {
	const elements = [];
	const walk = (raw, depth, clip) => {
		if (elements.length >= limit || depth > MAX_DEPTH) return;
		const children = Array.isArray(raw.children) ? raw.children : [];
		const bounds = clipBounds(raw.bounds, clip);
		if (!bounds) {
			for (const child of children) walk(child, depth + 1, clip);
			return;
		}
		const role = inferRole(raw.role, depth);
		elements.push({
			ref: formatRef(elements.length + 1),
			role,
			name: normalizeName(raw.name ?? raw.title),
			bounds,
			interactive: raw.interactive ?? INTERACTIVE_ROLES.has(role),
			enabled: raw.enabled ?? true
		});
		for (const child of children) walk(child, depth + 1, bounds);
	};
	for (const window of windows) walk(window, 0, screen);
	return elements;
}

export { MAX_CAPTURED_ELEMENTS, MAX_DEPTH, MAX_NAME_LENGTH, WINDOW_ROLE, GROUP_ROLE, INTERACTIVE_ROLES, DesktopCaptureUnsupportedError, collectSnapshot, resolveLimit, sanitizeBounds, clipBounds, normalizeName, inferRole, focusWindowName, selectWindows, normalizeElements };
