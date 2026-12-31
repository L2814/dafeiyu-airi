import { checkToolOutcome, readBusReceipt, verifyFileBytes } from './agent-core/outcome.mjs'
import { execFile } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  addMemoryItem,
  appendRotatingJsonl,
  listQqMessages,
  listQqSessions,
  loadMemories,
  readJsonSafe,
  sendQqMessage,
  writeJsonAtomic,
} from './memory-store.mjs'
import {
  getLive2dCoreInstallStatus,
  installLive2dCore,
  installOpenCodeEngine,
  resolveOpenCodeSdkEntry,
} from './runtime-bootstrap.mjs'
import { dailyToolDefs, handleDailyTool } from './daily-grind.mjs'
import { handleHelperTool, helperToolDefs } from './helper-tools.mjs'
import { createSchedule, deleteSchedule, listSchedules } from './scheduler.mjs'
import { queryToolCatalog } from './tool-catalog.mjs'
import { htmlToReadableText, webSearch } from './web-search.mjs'

const execFileAsync = promisify(execFile)

export function appendTeamMessage(cfg, msg) {
  mkdirSync(dirname(cfg.teamCommFile), { recursive: true })
  const existing = readTeamMessages(cfg, { limit: 1 })
  const nextId = (existing[existing.length - 1]?.id || 0) + 1
  const entry = {
    id: nextId,
    ts: new Date().toISOString(),
    from: String(msg.from || 'airi'),
    to: msg.to ? String(msg.to) : null,
    category: String(msg.category || 'status'),
    message: String(msg.message || ''),
    context: String(msg.context || ''),
  }
  appendRotatingJsonl(cfg.teamCommFile, JSON.stringify(entry))
  return entry
}

export function readTeamMessages(cfg, opts = {}) {
  if (!existsSync(cfg.teamCommFile)) return []
  const lines = readFileSync(cfg.teamCommFile, 'utf8').split('\n').filter(Boolean)
  let items = []
  for (const l of lines) {
    try { items.push(JSON.parse(l)) } catch {}
  }
  if (opts.after) items = items.filter(m => m.id > Number(opts.after))
  if (opts.to) items = items.filter(m => !m.to || m.to === opts.to)
  const limit = Math.max(1, Math.min(200, Number(opts.limit || 40)))
  return items.slice(-limit)
}

function safeResolveWorkspacePath(cfg, relOrAbs) {
  const raw = String(relOrAbs || '').trim()
  const target = resolve(cfg.workspaceDir, raw || '.')
  const wsRoot = resolve(cfg.workspaceDir)
  // Permit explicit read access inside workspace or dataDir cleanly
  if (target === wsRoot || target.startsWith(`${wsRoot}\\`) || target.startsWith(`${wsRoot}/`)) {
    return target
  }
  if (process.env.AIRI_ALLOW_HOST_FS === '1') return resolve(raw)
  throw new Error(`路径超出受限工作区 (${cfg.workspaceDir}): ${raw}`)
}

// --- screen_capture / browser_open helpers ---------------------------------
// The PowerShell bodies below receive every variable value through argv (`-File` + named
// params), never through string interpolation, so user input cannot become shell code.

const SCREEN_CAPTURE_PS1 = `param(
  [Parameter(Mandatory=$true)][string]$OutPath,
  [int]$X = 0,
  [int]$Y = 0,
  [int]$W = 0,
  [int]$H = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
if ($W -gt 0 -and $H -gt 0) {
  $left = $X; $top = $Y; $width = $W; $height = $H
} else {
  $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $left = $vs.Left; $top = $vs.Top; $width = $vs.Width; $height = $vs.Height
}
if ($width -le 0 -or $height -le 0) { throw "invalid capture size" }
$dir = Split-Path -Parent $OutPath
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$bmp = New-Object System.Drawing.Bitmap($width, $height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
try {
  $g.CopyFromScreen($left, $top, 0, 0, (New-Object System.Drawing.Size($width, $height)))
  $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $g.Dispose()
  $bmp.Dispose()
}
Write-Output ("OK {0}x{1}" -f $width, $height)
`

const BROWSER_OPEN_PS1 = `param([Parameter(Mandatory=$true)][string]$Url)
$ErrorActionPreference = 'Stop'
try {
  Start-Process -FilePath 'chrome' -ArgumentList $Url -ErrorAction Stop
  Write-Output 'chrome'
} catch {
  Start-Process -FilePath 'msedge' -ArgumentList $Url -ErrorAction Stop
  Write-Output 'msedge'
}
`

function psScriptPath(fileName, body) {
  const p = join(tmpdir(), fileName)
  try {
    if (!existsSync(p) || readFileSync(p, 'utf8') !== body) writeFileSync(p, body, 'utf8')
  }
  catch {}
  return p
}

function timestampSlug(date = new Date()) {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** Read width/height straight from a PNG IHDR chunk (no image library needed). */
function readPngSize(filePath) {
  const fd = openSync(filePath, 'r')
  try {
    const head = Buffer.alloc(33)
    const read = readSync(fd, head, 0, head.length, 0)
    if (read < 24) return null
    if (head.readUInt32BE(0) !== 0x89504e47) return null
    if (head.toString('ascii', 12, 16) !== 'IHDR') return null
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
  }
  finally {
    closeSync(fd)
  }
}

function toIntOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : null
}

async function captureScreen(cfg, args = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, error: `screen_capture is Windows-only (current platform: ${process.platform})` }
  }
  try {
    let x = 0
    let y = 0
    let w = 0
    let h = 0
    const region = args?.region
    if (region && typeof region === 'object') {
      const rx = region.x === undefined ? 0 : toIntOrNull(region.x)
      const ry = region.y === undefined ? 0 : toIntOrNull(region.y)
      const rw = toIntOrNull(region.width)
      const rh = toIntOrNull(region.height)
      if (rx === null || ry === null || rw === null || rh === null) {
        return { ok: false, error: 'region must contain numeric x/y/width/height' }
      }
      if (rw <= 0 || rh <= 0) return { ok: false, error: 'region width/height must be positive' }
      x = rx
      y = ry
      w = rw
      h = rh
    }

    const outDir = join(cfg.workspaceDir, 'screenshots')
    mkdirSync(outDir, { recursive: true })
    const base = `screen-${timestampSlug()}`
    let outPath = join(outDir, `${base}.png`)
    for (let i = 2; existsSync(outPath) && i < 100; i += 1) outPath = join(outDir, `${base}-${i}.png`)

    const script = psScriptPath('airi-screen-capture.ps1', SCREEN_CAPTURE_PS1)
    await execFileAsync('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-OutPath',
      outPath,
      '-X',
      String(x),
      '-Y',
      String(y),
      '-W',
      String(w),
      '-H',
      String(h),
    ], { timeout: 30_000, windowsHide: true })

    if (!existsSync(outPath)) return { ok: false, error: 'capture produced no file' }
    const size = readPngSize(outPath)
    if (!size) return { ok: false, error: 'capture produced an unreadable PNG' }
    return {
      ok: true,
      path: outPath,
      width: size.width,
      height: size.height,
      bytes: statSync(outPath).size,
    }
  }
  catch (err) {
    const stderr = String(err?.stderr || '').trim()
    return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) }
  }
}

async function openBrowser(args = {}) {
  const url = String(args?.url || '').trim()
  if (!url) return { ok: false, error: 'url required' }
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'only http(s) urls' }
  // Reject control characters / whitespace that could break argv handling further down.
  if (/[\u0000-\u001f\u007f\s]/.test(url)) return { ok: false, error: 'url contains invalid characters' }
  if (process.platform !== 'win32') {
    return { ok: false, error: `browser_open is Windows-only (current platform: ${process.platform})` }
  }
  try {
    const script = psScriptPath('airi-browser-open.ps1', BROWSER_OPEN_PS1)
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-Url',
      url,
    ], { timeout: 20_000, windowsHide: true })
    const app = String(stdout).trim().split(/\r?\n/).filter(Boolean).pop() || 'chrome'
    return { ok: true, app, url }
  }
  catch (err) {
    const stderr = String(err?.stderr || '').trim()
    return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) }
  }
}

// --- camera_look helper -----------------------------------------------------
// Windows-only: list DirectShow video inputs with ffmpeg, then grab one JPEG frame.
// ffmpeg prints the device list on stderr, so stdout and stderr are merged and either exit code is accepted.

/** Extract video input names from `ffmpeg -list_devices true -f dshow -i dummy` output. */
export function parseDshowVideoDevices(output) {
  const names = []
  for (const line of String(output || '').split(/\r?\n/)) {
    const match = /"([^"]+)"\s+\(video\)/.exec(line)
    if (!match) continue
    const name = match[1].trim()
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

function resolveFfmpegBinary() {
  return String(process.env.AIRI_FFMPEG || '').trim() || 'ffmpeg'
}

const FFMPEG_MISSING_ERROR = ffmpeg => `ffmpeg not found (${ffmpeg}). Install ffmpeg and add it to PATH, or set AIRI_FFMPEG to the ffmpeg executable path.`

const CAMERA_LIST_ARGS = ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']
const CAMERA_LIST_OPTIONS = { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true }
const CAMERA_CAPTURE_OPTIONS = { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true }

/** Build the ffmpeg argv that grabs one JPEG frame from a DirectShow video input. */
export function buildCameraArgs(device, outPath) {
  // dshow parses ':' inside the input spec as an option separator, so escape it.
  const inputSpec = `video=${String(device).replace(/:/g, '\\:')}`
  return ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', inputSpec, '-frames:v', '1', '-y', String(outPath)]
}

/** Keep the last `max` characters of ffmpeg output for error messages. */
function truncateTail(text, max = 300) {
  const value = String(text || '').trim()
  if (value.length <= max) return value
  return `...${value.slice(-max)}`
}

/** Check the JPEG SOI marker (FF D8) straight from the first two bytes, like readPngSize does for PNG. */
function isJpegFile(filePath) {
  const fd = openSync(filePath, 'r')
  try {
    const head = Buffer.alloc(2)
    const read = readSync(fd, head, 0, head.length, 0)
    return read === 2 && head[0] === 0xff && head[1] === 0xd8
  }
  finally {
    closeSync(fd)
  }
}

function unlinkIfExists(filePath) {
  try {
    if (existsSync(filePath)) unlinkSync(filePath)
  }
  catch {}
}

async function listCameraDevices(exec, ffmpeg) {
  let output = ''
  try {
    const res = await exec(ffmpeg, CAMERA_LIST_ARGS, CAMERA_LIST_OPTIONS)
    output = `${res?.stdout || ''}\n${res?.stderr || ''}`
  }
  catch (err) {
    if (err?.code === 'ENOENT') return { error: FFMPEG_MISSING_ERROR(ffmpeg) }
    output = `${err?.stdout || ''}\n${err?.stderr || ''}`
  }
  return { output, devices: parseDshowVideoDevices(output) }
}

export async function captureCamera(cfg, args = {}, deps = {}) {
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') {
    return { ok: false, error: `camera_look is Windows-only (current platform: ${platform})` }
  }
  const ffmpeg = deps.ffmpeg ?? resolveFfmpegBinary()
  const exec = deps.execFile ?? execFileAsync
  try {
    const listed = await listCameraDevices(exec, ffmpeg)
    if (listed.error) return { ok: false, error: listed.error }
    const devices = listed.devices
    if (devices.length === 0) {
      const tail = truncateTail(listed.output, 300)
      const suffix = tail ? `; ffmpeg output: ${tail}` : ''
      return { ok: false, error: `no camera devices found (ffmpeg dshow reported no video inputs)${suffix}` }
    }
    const wanted = String(args?.device || '').trim().toLowerCase()
    const device = wanted ? devices.find(d => d.toLowerCase().includes(wanted)) : devices[0]
    if (!device) return { ok: false, error: `camera device not found: ${args.device}. Available: ${devices.join(', ')}` }

    const outDir = join(cfg.workspaceDir, 'camera')
    mkdirSync(outDir, { recursive: true })
    const base = `camera-${timestampSlug()}`
    let outPath = join(outDir, `${base}.jpg`)
    for (let i = 1; existsSync(outPath) && i < 100; i += 1) outPath = join(outDir, `${base}-${i}.jpg`)

    try {
      await exec(ffmpeg, buildCameraArgs(device, outPath), CAMERA_CAPTURE_OPTIONS)
    }
    catch (err) {
      // ffmpeg can leave a partial file behind when it fails or times out.
      unlinkIfExists(outPath)
      throw err
    }

    if (!existsSync(outPath)) return { ok: false, error: 'camera capture produced no file' }
    const bytes = statSync(outPath).size
    if (bytes <= 0) {
      unlinkIfExists(outPath)
      return { ok: false, error: 'camera capture produced an empty file' }
    }
    if (!isJpegFile(outPath)) {
      unlinkIfExists(outPath)
      return { ok: false, error: 'camera capture produced an unreadable JPEG (missing FF D8 header)' }
    }
    return { ok: true, path: outPath, device, bytes }
  }
  catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, error: FFMPEG_MISSING_ERROR(ffmpeg) }
    const stderr = String(err?.stderr || '').trim()
    return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) }
  }
}

export class RemoteNodeRegistry {
  constructor(cfg) {
    this.cfg = cfg
    const loaded = readJsonSafe(cfg.nodesFile, {})
    this.nodes = new Map(Object.entries(loaded && typeof loaded === 'object' ? loaded : {}))
  }

  persist() {
    writeJsonAtomic(this.cfg.nodesFile, Object.fromEntries(this.nodes))
  }

  register(node) {
    const id = String(node.id || node.name || '').trim()
    if (!id) throw new Error('node id required')
    const entry = {
      id,
      name: String(node.name || id),
      kind: String(node.kind || 'companion-windows'),
      callbackUrl: node.callbackUrl ? String(node.callbackUrl).replace(/\/+$/, '') : '',
      tools: Array.isArray(node.tools) ? node.tools : [],
      lastSeenAt: new Date().toISOString(),
    }
    this.nodes.set(id, entry)
    this.persist()
    return entry
  }

  list() {
    return [...this.nodes.values()]
  }

  findToolOwner(toolName) {
    for (const node of this.nodes.values()) {
      const hit = (node.tools || []).find(t => t?.name === toolName)
      if (hit) return { node, tool: hit }
    }
    return null
  }
}

/**
 * Static tool catalog. Exported so `memory-store.mjs` can build the persona capability list from
 * the same definitions `tools/list` serves, instead of a hand-maintained copy that drifts.
 */
export const BUILTIN_TOOLS = [
    {
      name: 'tool_index',
      description: 'Search the live AIRI tool catalog by keyword or category (call before using unfamiliar tools or claiming a capability/manager is missing). Leave query empty for category overview.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keyword such as live2d, 表情, 记忆, qq, schedule, weather, 日常, stardew, feyagate' },
          category: { type: 'string', description: 'Optional category filter (live2d, memory, schedule, qq, workspace, conductor, helper, daily_grind, comm, runtime)' },
          limit: { type: 'number', description: 'Max matched tools to return (default 20)' },
        },
      },
    },
    {
      name: 'live2d_perform',
      description: 'Query Live2D expressions/motions and play an expression, motion, sequential demo, or reset to IDLE on the desktop character.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'expression', 'motion', 'demo', 'reset'] },
          name: { type: 'string', description: 'Expression name or motion name/group' },
          group: { type: 'string', description: 'Optional motion group name' },
          index: { type: 'number', description: 'Optional motion index (default 0)' },
          durationSeconds: { type: 'number', description: 'Hold duration in seconds (expression default 15, max 120; pass 0 to hold pose/expression persistently until next command or reset. Motion default 10, max 120; demo interval default 1.8)' },
          mode: { type: 'string', enum: ['expressions', 'motions', 'all'], description: 'For demo: expressions, motions, or all' },
          limit: { type: 'number', description: 'Max demo steps (default 12)' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['expression', 'motion'] },
                name: { type: 'string' },
                durationSeconds: { type: 'number' },
              },
            },
          },
        },
        required: ['action'],
      },
    },
    {
      name: 'xiaoai_speak_custom',
      description: 'Speak on a Xiaomi XiaoAi speaker using AIRI own GPT-SoVITS/local TTS voice, inspect/authorize MiNA, or toggle XiaoAi voice-ears conversation mode (listen_on/listen_off/listen_status).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['speak', 'status', 'auth_qr', 'listen_on', 'listen_off', 'listen_status'], description: 'speak (default), status, auth_qr, listen_on, listen_off, listen_status' },
          text: { type: 'string', description: 'Line to synthesize in AIRI own voice and play on XiaoAi speaker' },
          device: { type: 'string', description: 'Optional speaker name/hardware/id (e.g. 小爱音箱Pro, 小爱音箱Play)' },
          voice: { type: 'string', description: 'Optional TTS voice id (default tribbie)' },
          speed: { type: 'number', description: 'Optional playback speed multiplier' },
          mode: { type: 'string', enum: ['prefix', 'all'], description: 'For listen_on: prefix (keyword trigger, default) or all (intercept every sentence)' },
          keywords: { type: 'array', items: { type: 'string' }, description: 'For listen_on: trigger words when mode=prefix' },
        },
      },
    },
    {
      name: 'memory_recall',
      description: 'Search AIRI long-term persistent memories. Single item description over 200 chars or body over 300 chars is truncated with "…" and truncated=true; use a more specific query if you need more detail.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Specific keywords to search memories' },
          limit: { type: 'number', description: 'Max results, default 8, max 8' },
        },
      },
    },
    {
      name: 'memory_save',
      description: 'Save a new persistent memory item.',
      inputSchema: {
        type: 'object',
        properties: { description: { type: 'string' }, body: { type: 'string' }, importance: { type: 'number' } },
        required: ['description'],
      },
    },
    {
      name: 'schedule_list',
      description: 'List active AIRI headless scheduled tasks/reminders.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'schedule_create',
      description: 'Create a one-shot scheduled reminder or command delivery.',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' }, prompt: { type: 'string' }, runAt: { type: 'string' }, target: { type: 'string' } },
        required: ['prompt', 'runAt'],
      },
    },
    {
      name: 'schedule_delete',
      description: 'Delete a scheduled task by id.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    {
      name: 'comm_agents',
      description: 'List active local and remote AIRI/DSH bus identities and attached capability nodes.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'comm_send',
      description: 'Send a message onto the multi-agent coordination bus (DSH-compatible).',
      inputSchema: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' }, category: { type: 'string' }, message: { type: 'string' } },
        required: ['message'],
      },
    },
    {
      name: 'comm_read',
      description: 'Read messages from the multi-agent coordination bus.',
      inputSchema: { type: 'object', properties: { after: { type: 'number' }, to: { type: 'string' }, limit: { type: 'number' } } },
    },
    {
      name: 'airi_runtime_status',
      description: 'Inspect AIRI headless engine mode, Live2D Cubism Core installation status, and connected Windows/edge nodes.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'airi_install_live2d_core',
      description: 'Download/extract Live2D Cubism SDK Core (live2dcubismcore.min.js) into the writable headless runtime-assets volume so Web Live2D works without bundling proprietary binaries in git.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Optional ZIP URL override for CubismSdkForWeb' },
          localZipPath: { type: 'string', description: 'Optional local ZIP file path' },
        },
      },
    },
    {
      name: 'airi_install_opencode_engine',
      description: 'Install @opencode/sdk into runtime-assets/engine and upgrade headless engine on demand.',
      inputSchema: { type: 'object', properties: { version: { type: 'string' } } },
    },
    {
      name: 'fs_read',
      description: 'Read a text file inside the AIRI headless workspace.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
    {
      name: 'fs_write',
      description: 'Write a text file inside the AIRI headless workspace.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
    {
      name: 'shell_exec',
      description: 'Run a shell command in the headless workspace (cross-platform Linux/Docker/Termux/Windows without node-pty).',
      inputSchema: { type: 'object', properties: { command: { type: 'string' }, timeoutMs: { type: 'number' } }, required: ['command'] },
    },
    {
      name: 'web_search',
      description: 'Search the public web for news, new AI models, unfamiliar proper nouns, or facts. Returns titles, URLs, snippets, and dates; pair with web_fetch for full pages.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Concise search keywords' },
          maxResults: { type: 'number', description: 'Max results to return (1-10, default 6)' },
        },
        required: ['query'],
      },
    },
    {
      name: 'web_fetch',
      description: 'Fetch an HTTP/HTTPS URL and return status + readable text preview.',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    },
    {
      name: 'screen_capture',
      description: 'Capture the current screen to a local PNG and return its absolute path (Windows). 截取当前屏幕，返回本地 PNG 绝对路径。',
      inputSchema: {
        type: 'object',
        properties: {
          region: {
            type: 'object',
            description: 'Optional capture rectangle in screen pixels; omit to capture every display.',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
            },
          },
        },
      },
    },
    {
      name: 'camera_look',
      description: 'Take one photo with the computer camera (Windows ffmpeg dshow) and return the absolute JPG path. Call this only when the user asks you to look through the camera. After it returns, open the path with the read tool to see the picture. 用电脑摄像头拍一张照片，返回 JPG 绝对路径；只在用户要求你看摄像头画面时调用；拿到路径后用 read 工具打开该路径查看画面。',
      inputSchema: {
        type: 'object',
        properties: {
          device: { type: 'string', description: '可选：摄像头名称子串（默认第一台）' },
        },
      },
    },
    {
      name: 'browser_open',
      description: 'Open an http(s) URL in Google Chrome (falls back to Microsoft Edge) and return which app was used. 用浏览器打开网页。',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Absolute http:// or https:// URL' } },
        required: ['url'],
      },
    },
    {
      name: 'qq_status',
      description: 'Check OneBot11 QQ connection status, self/owner QQ IDs, quiet mode, and recent conversations.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'qq_read',
      description: 'Read recent QQ chat messages from a conversation (e.g. private:100000004 or group:200000008).',
      inputSchema: { type: 'object', properties: { convo: { type: 'string' }, limit: { type: 'number' } } },
    },
    {
      name: 'qq_send',
      description: 'Send a text or [语音] message to a QQ private chat or group via OneBot11.',
      inputSchema: {
        type: 'object',
        properties: { convo: { type: 'string' }, text: { type: 'string' } },
        required: ['convo', 'text'],
      },
    },
    {
      name: 'conductor_dispatch',
      description: 'Dispatch a 9-field Task Pack to an isolated worker sub-session (Track 1 local OpenCode/Lite worker with full token capacity) or external DSH bus (`track: "dsh-bus"`). 作为总指挥派发结构化任务给下属工作子窗口，立即返回 workerId。',
      inputSchema: {
        type: 'object',
        properties: {
          role: { type: 'string', description: 'architect | implementer | reviewer | qa | custom' },
          roleLabel: { type: 'string' },
          title: { type: 'string', description: 'Short task title' },
          goal: { type: 'string', description: 'Concrete verifiable goal' },
          editableScope: { type: 'string' },
          forbiddenScope: { type: 'string' },
          acceptanceCmd: { type: 'string' },
          expectedOutput: { type: 'string' },
          context: { type: 'string' },
          cwd: { type: 'string' },
          model: { type: 'string' },
          track: { type: 'string', description: 'auto | opencode | lite | dsh-bus' },
          target: { type: 'string', description: 'For dsh-bus track, recipient agent id (default lead)' },
        },
        required: ['title', 'goal'],
      },
    },
    {
      name: 'conductor_list',
      description: 'List active and recent Conductor worker sub-sessions and their statuses/summaries.',
      inputSchema: { type: 'object', properties: { status: { type: 'string' } } },
    },
    {
      name: 'conductor_read',
      description: 'Read full output, tool traces, and final status of a specific Conductor worker sub-session.',
      inputSchema: { type: 'object', properties: { workerId: { type: 'string' } }, required: ['workerId'] },
    },
    {
      name: 'conductor_send',
      description: 'Send follow-up instructions to a Conductor worker sub-session.',
      inputSchema: {
        type: 'object',
        properties: { workerId: { type: 'string' }, message: { type: 'string' } },
        required: ['workerId', 'message'],
      },
    },
    {
      name: 'conductor_abort',
      description: 'Abort a running Conductor worker sub-session.',
      inputSchema: { type: 'object', properties: { workerId: { type: 'string' }, reason: { type: 'string' } }, required: ['workerId'] },
    },
    // Time / weather / notes helpers — self-contained module, see helper-tools.mjs
    ...helperToolDefs,
    // Genshin BetterGI & daily-grind tools — see daily-grind.mjs
    ...dailyToolDefs,
]

export function createBuiltinMcpHandler(cfg, { nodeRegistry, getEngineInfo, getQqStatus, getConductor, onEngineReload, live2dController, xiaoaiController, getXiaoaiVoiceLoop, getBroadcast, getMcpServers }) {
  const staticTools = BUILTIN_TOOLS

  function listAllTools() {
    const remote = []
    for (const node of nodeRegistry.list()) {
      for (const tool of node.tools || []) {
        remote.push({
          name: tool.name,
          description: `[Node:${node.name}] ${tool.description || tool.name}`,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        })
      }
    }
    return [...staticTools, ...remote]
  }

  async function callTool(name, args = {}, runtimeContext = null) {
    if (name === 'tool_index') {
      return queryToolCatalog(cfg, args, {
        builtinTools: staticTools,
        remoteNodes: nodeRegistry.list(),
        mcpServers: getMcpServers?.() || {},
      })
    }
    if (name === 'live2d_perform') {
      if (!live2dController) throw new Error('Live2D controller unavailable')
      return live2dController.perform(args, { broadcast: getBroadcast?.() })
    }
    if (name === 'xiaoai_speak_custom') {
      if (!xiaoaiController) throw new Error('XiaoAi controller unavailable')
      const action = String(args.action || 'speak').trim().toLowerCase()
      if (action === 'status') return { ...xiaoaiController.getStatus(), voiceLoop: getXiaoaiVoiceLoop?.()?.getStatus?.() || null }
      if (action === 'auth_qr') return await xiaoaiController.startQrLogin()
      if (action === 'listen_status') return getXiaoaiVoiceLoop?.()?.getStatus?.() || { ok: false, error: 'voice loop unavailable' }
      if (action === 'listen_on') {
        const vl = getXiaoaiVoiceLoop?.()
        if (!vl) throw new Error('voice loop unavailable')
        return vl.configure({
          enabled: true,
          ...(args.mode ? { mode: args.mode } : {}),
          ...(Array.isArray(args.keywords) ? { keywords: args.keywords } : {}),
        })
      }
      if (action === 'listen_off') {
        const vl = getXiaoaiVoiceLoop?.()
        if (!vl) throw new Error('voice loop unavailable')
        return vl.configure({ enabled: false })
      }
      return await xiaoaiController.speakCustom(args)
    }
    if (name === 'memory_recall') {
      const requested = args.limit == null || args.limit === '' ? 8 : Number(args.limit)
      const limit = Number.isFinite(requested) ? Math.min(8, Math.max(1, Math.trunc(requested))) : 8
      const result = loadMemories(cfg, args.query || '', limit)
      return {
        ...result,
        items: result.items.map((item) => {
          const description = String(item.description ?? item.title ?? '')
          const body = String(item.body ?? item.content ?? '')
          const out = {
            id: item.id,
            description: description.length > 200 ? `${description.slice(0, 199)}…` : description,
            body: body.length > 300 ? `${body.slice(0, 299)}…` : body,
            importance: item.importance,
            createdAt: item.createdAt,
            source: item.source,
            truncated: description.length > 200 || body.length > 300,
          }
          for (const key of Object.keys(out)) {
            if (out[key] === undefined) delete out[key]
          }
          return out
        }),
      }
    }
    if (name === 'memory_save') {
      // FIX-01-H: Build provenance strictly from separate runtimeContext — NEVER from model-supplied args!
      const safeArgs = args && typeof args === 'object' ? args : {}
      const trustedCtx = runtimeContext && typeof runtimeContext === 'object' && runtimeContext.sourceConvo && runtimeContext.sourceActor
        ? {
            scope: runtimeContext.scope || 'owner',
            sourceConvo: String(runtimeContext.sourceConvo),
            sourceActor: String(runtimeContext.sourceActor),
            sourceRuntime: String(runtimeContext.sourceRuntime || 'headless-mcp'),
            sourceEventId: runtimeContext.sourceEventId ? String(runtimeContext.sourceEventId) : null,
          }
        : null
      const meta = safeArgs.layer ? { layer: safeArgs.layer } : {}
      return { ok: true, item: addMemoryItem(cfg, safeArgs.description, safeArgs.body || '', safeArgs.importance || 5, 'headless', meta, trustedCtx) }
    }
    if (name === 'schedule_list') return { schedules: listSchedules(cfg) }
    if (name === 'schedule_create') return { ok: true, schedule: createSchedule(cfg, args) }
    if (name === 'schedule_delete') return { ok: deleteSchedule(cfg, args.id) }

    if (name === 'comm_agents') {
      return {
        agents: ['airi', 'lead', 'engineer', ...nodeRegistry.list().map(n => `node:${n.id}`)],
        nodes: nodeRegistry.list(),
      }
    }
    if (name === 'comm_send') {
      const saved = appendTeamMessage(cfg, args)
      if (cfg.externalCommUrl) {
        const forwarded = await fetch(cfg.externalCommUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: 'comm_send', arguments: args } }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => null)
        try {
          if (!forwarded?.ok) throw new Error('No bus response')
          readBusReceipt(await forwarded.text())
        }
        catch {
          return { ...saved, ok: false, localSaved: true, error: 'Saved locally. External delivery unconfirmed. Do not resend automatically.' }
        }
      }
      return saved
    }
    if (name === 'comm_read') {
      return { messages: readTeamMessages(cfg, args) }
    }

    if (name === 'airi_runtime_status') {
      return {
        platform: process.platform,
        arch: process.arch,
        dataDir: cfg.dataDir,
        engine: getEngineInfo?.() || { mode: cfg.engineMode, opencodeSdkPresent: Boolean(resolveOpenCodeSdkEntry(cfg)) },
        live2dCore: getLive2dCoreInstallStatus(cfg),
        nodes: nodeRegistry.list(),
      }
    }
    if (name === 'airi_install_live2d_core') {
      return await installLive2dCore(cfg, args)
    }
    if (name === 'airi_install_opencode_engine') {
      const res = installOpenCodeEngine(cfg, args.version || '2.3.2')
      await onEngineReload?.()
      return res
    }

    if (name === 'fs_read') {
      const p = safeResolveWorkspacePath(cfg, args.path)
      const text = readFileSync(p, 'utf8')
      return { path: p, content: text.slice(0, 64_000), truncated: text.length > 64_000, totalChars: text.length }
    }
    if (name === 'fs_write') {
      const p = safeResolveWorkspacePath(cfg, args.path)
      mkdirSync(dirname(p), { recursive: true })
      const bytes = Buffer.from(String(args.content ?? ''), 'utf8')
      writeFileSync(p, bytes)
      return { path: p, ...verifyFileBytes(bytes, readFileSync(p)) }
    }
    if (name === 'shell_exec') {
      const cmd = String(args.command || '').trim()
      if (!cmd) throw new Error('command required')
      const shellBin = process.platform === 'win32' ? 'powershell' : '/bin/sh'
      const shellArgs = process.platform === 'win32'
        ? ['-NoProfile', '-Command', cmd]
        : ['-c', cmd]
      const { stdout, stderr } = await execFileAsync(shellBin, shellArgs, {
        cwd: cfg.workspaceDir,
        timeout: Math.min(120_000, Number(args.timeoutMs || 30_000)),
        windowsHide: true,
      })
      return { stdout: String(stdout).slice(0, 16_000), stderr: String(stderr).slice(0, 8_000) }
    }
    if (name === 'web_search') {
      return await webSearch(args.query, { maxResults: args.maxResults })
    }
    if (name === 'web_fetch') {
      const target = String(args.url || '').trim()
      if (!/^https?:\/\//i.test(target)) throw new Error('Only http/https URLs supported')
      const res = await fetch(target, { signal: AbortSignal.timeout(15_000) })
      const contentType = res.headers.get('content-type') || ''
      const rawText = await res.text()
      const body = /text\/html/i.test(contentType) ? htmlToReadableText(rawText, 24_000) : rawText.slice(0, 24_000)
      return { status: res.status, ok: res.ok, contentType, body }
    }
    if (name === 'screen_capture') return await captureScreen(cfg, args)
    if (name === 'camera_look') return await captureCamera(cfg, args)
    if (name === 'browser_open') return await openBrowser(args)
    if (name === 'qq_status') {
      const sessions = listQqSessions(cfg)
      return {
        status: getQqStatus?.() || {},
        selfId: sessions.selfId,
        ownerId: sessions.ownerId,
        quietAll: sessions.quietAll,
        sessionsCount: sessions.sessions.length,
        recentSessions: sessions.sessions.slice(0, 8),
      }
    }
    if (name === 'qq_read') {
      const sessions = listQqSessions(cfg)
      const convo = String(args.convo || (sessions.ownerId ? `private:${sessions.ownerId}` : '')).trim()
      return { convo, messages: listQqMessages(cfg, convo, Number(args.limit || 20)) }
    }
    if (name === 'qq_send') {
      return await sendQqMessage(cfg, String(args.convo || '').trim(), String(args.text || ''))
    }
    if (name === 'conductor_dispatch') {
      const c = getConductor?.()
      if (!c) throw new Error('Conductor manager unavailable')
      return await c.dispatch(args)
    }
    if (name === 'conductor_list') {
      const c = getConductor?.()
      if (!c) throw new Error('Conductor manager unavailable')
      return { workers: c.listWorkers(args.status || '') }
    }
    if (name === 'conductor_read') {
      const c = getConductor?.()
      if (!c) throw new Error('Conductor manager unavailable')
      const w = c.getWorker(args.workerId)
      if (!w) throw new Error(`Unknown worker: ${args.workerId}`)
      return w
    }
    if (name === 'conductor_send') {
      const c = getConductor?.()
      if (!c) throw new Error('Conductor manager unavailable')
      return await c.sendToWorker(args.workerId, args.message)
    }
    if (name === 'conductor_abort') {
      const c = getConductor?.()
      if (!c) throw new Error('Conductor manager unavailable')
      return await c.abortWorker(args.workerId, args.reason)
    }

    if (name.startsWith('helper_')) return await handleHelperTool(name, args, { cfg })
    if (name.startsWith('bgi_') || name.startsWith('daily_')) return await handleDailyTool(name, args, { cfg })

    // Remote companion/node tool proxy
    const owned = nodeRegistry.findToolOwner(name)
    if (owned && owned.node.callbackUrl) {
      const res = await fetch(`${owned.node.callbackUrl}/mcp-tool`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, arguments: args }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) throw new Error('Remote tool HTTP ' + res.status)
      return await res.json()
    }

    throw new Error(`Unknown MCP tool: ${name}`)
  }

  async function handleRpc(rpc) {
    const id = rpc?.id ?? null
    const method = rpc?.method
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'airi-headless-mcp', version: '0.1.0' },
        },
      }
    }
    if (method === 'notifications/initialized') {
      return null
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: listAllTools() } }
    }
    if (method === 'tools/call') {
      const toolName = rpc.params?.name
      const toolArgs = rpc.params?.arguments || {}
      try {
        const result = checkToolOutcome(toolName, await callTool(toolName, toolArgs))
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        }
      }
      catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          },
        }
      }
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unsupported MCP method: ${method}` },
    }
  }

  return {
    listAllTools,
    callTool,
    handleRpc,
  }
}
