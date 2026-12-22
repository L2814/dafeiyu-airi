/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { DesktopCaptureUnsupportedError } from "./provider";
const __vitePreloadCompat = (fn: any, _deps?: any, _url?: string) => (typeof fn === 'function' ? fn() : fn);

var DEFAULT_TIMEOUT_MS = 1e4;
var DEFAULT_MAX_WINDOWS = 200;
/**
* The capture script. P/Invoke declarations plus one `EnumWindows` pass, then JSON on stdout.
*
* - `IsWindowVisible` skips hidden windows; a title-less window is skipped too, because a model
*   cannot do anything with a window it cannot name.
* - `ConvertTo-Json` is wrapped in an object so a single window is still an array.
* - `OutputEncoding` is UTF-8: without it a Chinese or Japanese title reaches Node in the OEM code
*   page and the JSON does not parse.
*/
var POWERSHELL_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class AiriDesktop {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$foreground = [AiriDesktop]::GetForegroundWindow().ToInt64()
$shell = @(${[
	"Progman",
	"WorkerW",
	"Shell_TrayWnd",
	"Windows.UI.Core.CoreWindow"
].map((name) => `'${name}'`).join(", ")})
$windows = New-Object System.Collections.ArrayList
$callback = [AiriDesktop+EnumWindowsProc]{
  param($handle, $param)
  if (-not [AiriDesktop]::IsWindowVisible($handle)) { return $true }
  $className = New-Object System.Text.StringBuilder 256
  [void][AiriDesktop]::GetClassNameW($handle, $className, 256)
  if ($shell -contains $className.ToString()) { return $true }
  $title = New-Object System.Text.StringBuilder 1024
  [void][AiriDesktop]::GetWindowTextW($handle, $title, 1024)
  $text = $title.ToString().Trim()
  if ($text.Length -eq 0) { return $true }
  $rect = New-Object AiriDesktop+RECT
  [void][AiriDesktop]::GetWindowRect($handle, [ref]$rect)
  [void]$windows.Add([pscustomobject]@{
    id = $handle.ToInt64()
    title = $text
    x = $rect.Left
    y = $rect.Top
    width = $rect.Right - $rect.Left
    height = $rect.Bottom - $rect.Top
    focused = $handle.ToInt64() -eq $foreground
    enabled = [AiriDesktop]::IsWindowEnabled($handle)
  })
  return $true
}
[void][AiriDesktop]::EnumWindows($callback, [IntPtr]::Zero)
[pscustomobject]@{
  screen = [pscustomobject]@{
    x = [AiriDesktop]::GetSystemMetrics(76)
    y = [AiriDesktop]::GetSystemMetrics(77)
    width = [AiriDesktop]::GetSystemMetrics(78)
    height = [AiriDesktop]::GetSystemMetrics(79)
  }
  windows = @($windows)
} | ConvertTo-Json -Compress -Depth 4
`;
function nodeGlobals() {
	return globalThis;
}
async function loadChildProcess() {
	const specifier = "node:child_process";
	return await __vitePreloadCompat(() => import(
		/* @vite-ignore */
		specifier
), [], import.meta.url);
}
async function loadFileSystem() {
	const specifier = "node:fs";
	return await __vitePreloadCompat(() => import(
		/* @vite-ignore */
		specifier
), [], import.meta.url);
}
/** `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, when it is there. */
async function resolvePowershellPath() {
	const environment = nodeGlobals().process?.env;
	const systemRoot = environment?.SystemRoot ?? environment?.windir;
	if (!systemRoot) return void 0;
	const candidate = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
	try {
		const { existsSync } = await loadFileSystem();
		return existsSync(candidate) ? candidate : void 0;
	} catch {
		return;
	}
}
/**
* Answers "can this process capture the desktop at all, and at what level" without capturing.
*
* The tool's caller uses it to decide whether to mount the tool; the tool itself turns a capture
* that is not possible into an explicit `unsupported` answer.
*/
async function probeWindowsCapture() {
	const platform = nodeGlobals().process?.platform;
	if (platform !== "win32") {
		const reason = `this process runs on ${platform ?? "a runtime without Node globals"}, and the only capture mechanism available is Windows PowerShell`;
		return {
			supported: false,
			level: "unsupported",
			mechanism: "none",
			detail: `Desktop capture is unavailable: ${reason}.`,
			reason
		};
	}
	if (!await resolvePowershellPath()) {
		const reason = "Windows PowerShell 5.1 (powershell.exe) was not found under %SystemRoot%\\System32\\WindowsPowerShell\\v1.0";
		return {
			supported: false,
			level: "unsupported",
			mechanism: "none",
			detail: `Desktop capture is unavailable: ${reason}.`,
			reason
		};
	}
	return {
		supported: true,
		level: "top-level-windows",
		mechanism: "powershell",
		detail: "Top-level windows only: title, rectangle, focus and enabled state. There is no control-level accessibility tree, so buttons, fields and list rows inside a window are not in a snapshot."
	};
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finiteNumber(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function toRawWindow(value) {
	if (!isRecord(value)) return void 0;
	const captured = value;
	const title = typeof captured.title === "string" ? captured.title.trim() : "";
	if (!title) return void 0;
	const x = finiteNumber(captured.x);
	const y = finiteNumber(captured.y);
	const width = finiteNumber(captured.width);
	const height = finiteNumber(captured.height);
	const bounds = x === void 0 || y === void 0 || width === void 0 || height === void 0 ? null : {
		x,
		y,
		width,
		height
	};
	return {
		id: typeof captured.id === "number" ? captured.id : void 0,
		name: title,
		bounds,
		enabled: captured.enabled === true,
		focused: captured.focused === true
	};
}
function parseCapture(stdout) {
	const parsed = JSON.parse(stdout);
	if (!isRecord(parsed)) throw new Error("the capture returned no object");
	const rawWindows = parsed.windows;
	if (!Array.isArray(rawWindows)) throw new Error("the capture returned no window list");
	const rawScreen = isRecord(parsed.screen) ? parsed.screen : void 0;
	const screenNumbers = rawScreen ? [
		rawScreen.x,
		rawScreen.y,
		rawScreen.width,
		rawScreen.height
	].map(finiteNumber) : [];
	return {
		screen: screenNumbers.length === 4 && screenNumbers.every((value) => value !== void 0) ? {
			x: screenNumbers[0],
			y: screenNumbers[1],
			width: screenNumbers[2],
			height: screenNumbers[3]
		} : void 0,
		windows: rawWindows.flatMap((window) => toRawWindow(window) ?? [])
	};
}
async function runCapture(timeoutMs) {
	const executable = await resolvePowershellPath();
	if (!executable) throw new DesktopCaptureUnsupportedError("Windows PowerShell 5.1 was not found");
	const { execFile } = await loadChildProcess();
	const { Buffer } = await __vitePreloadCompat(async () => {
		const { Buffer } = await import(
			/* @vite-ignore */
			"node:buffer"
);
		return { Buffer };
	}, [], import.meta.url);
	const encoded = Buffer.from(POWERSHELL_SCRIPT, "utf16le").toString("base64");
	return parseCapture(await new Promise((resolve, reject) => {
		execFile(executable, [
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-EncodedCommand",
			encoded
		], {
			timeout: timeoutMs,
			maxBuffer: 8388608,
			windowsHide: true,
			encoding: "utf8"
		}, (error, output) => {
			if (error) {
				reject(/* @__PURE__ */ new Error(`the Windows capture did not finish: ${error.message}`));
				return;
			}
			resolve(output);
		});
	}));
}
/**
* A provider that reads the real desktop.
*
* A capture that is not possible does not produce an empty snapshot — `listWindows()` throws
* {@link DesktopCaptureUnsupportedError}, so the tool can answer `unsupported` and the model is
* not told that the desktop is empty.
*/
async function createWindowsProvider(options = {}) {
	const capability = await probeWindowsCapture();
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxWindows = options.maxWindows ?? DEFAULT_MAX_WINDOWS;
	let screen;
	return {
		capability,
		async listWindows() {
			if (!capability.supported) throw new DesktopCaptureUnsupportedError(capability.reason ?? capability.detail);
			const capture = await runCapture(timeoutMs);
			screen = capture.screen;
			return capture.windows.slice(0, maxWindows);
		},
		screenBounds: () => screen
	};
}

export { DEFAULT_TIMEOUT_MS, DEFAULT_MAX_WINDOWS, POWERSHELL_SCRIPT, nodeGlobals, loadChildProcess, loadFileSystem, resolvePowershellPath, probeWindowsCapture, isRecord, finiteNumber, toRawWindow, parseCapture, runCapture, createWindowsProvider };
