import type { BrowserWindow } from 'electron'

import { app, BrowserWindow as BrowserWindowCtor, ipcMain } from 'electron'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import JSZip from 'jszip'

import type { RoomServer } from './server'

import { normalizeHotspotPayload } from './hotspots'
import { startRoomServer } from './server'

/**
 * The room window and its data.
 *
 * The page itself stays a plain static site (`apps/stage-tamagotchi/room`) and is
 * served from a loopback-only server, so it runs unchanged under Electron, under
 * `python -m http.server`, or from any static host while you iterate on it.
 *
 * State comes from `{userData}/room-state.json`, written by whoever knows more
 * than the clock: the farm bridge in R2, the memory store later. Nothing here
 * interprets that file beyond shape-checking it, so a broken writer cannot take
 * the room down with it.
 */

export interface RoomServiceOptions {
  /** Overrides the static root; defaults to `<app>/room`. */
  root?: string
  /** Overrides the loopback port; defaults to `AIRI_ROOM_PORT` or an ephemeral one. */
  port?: number
  log?: (message: string) => void
  /** Test seam: skip Electron entirely. */
  openWindow?: (url: string) => Promise<void>
}

export interface RoomService {
  url: string
  port: number
  open: () => Promise<{ ok: boolean, url: string }>
  close: () => Promise<void>
}

const SNAPSHOT_FILE = 'room-state.json'
const HOTSPOTS_FILE = 'room-hotspots.json'

function snapshotPath(): string {
  return join(app.getPath('userData'), SNAPSHOT_FILE)
}

/** The state file is a patch, not the whole truth: the room merges it onto the clock. */
export async function readRoomSnapshotPatch(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(snapshotPath(), 'utf8'))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw error
  }
}

function hotspotsPath(): string {
  return join(app.getPath('userData'), HOTSPOTS_FILE)
}

export async function readSavedHotspots(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(hotspotsPath(), 'utf8'))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw error
  }
}

async function saveHotspots(raw: unknown): Promise<void> {
  const spots = normalizeHotspotPayload(raw)
  const file = hotspotsPath()
  const temp = `${file}.tmp`
  await writeFile(temp, `${JSON.stringify(spots, null, 2)}\n`, 'utf8')
  await rename(temp, file)
}

const AVATAR_DIR = 'room-avatar'
const AVATAR_MODEL = 'avatar.model3.json'

/** Where her model zip might be: dev tree first, then a packaged resources copy. */
function avatarZipCandidates(): string[] {
  const root = app.getAppPath()
  return [
    process.env.AIRI_AVATAR_ZIP,
    join(root, '..', '..', 'packages', 'stage-ui', 'src', 'assets', 'live2d', 'models', 'deepseek-chan.zip'),
    join(root, 'packages', 'stage-ui', 'src', 'assets', 'live2d', 'models', 'deepseek-chan.zip'),
  ].filter((value): value is string => Boolean(value))
}

/**
 * Extract her model once into `{userData}/room-avatar`.
 *
 * The model ships as a zip because the stage loader wants a single URL; the room
 * page instead wants plain files over HTTP (`avatar.model3.json` + textures),
 * so it gets its own copy rather than a second loader.
 *
 * Returns `undefined` when no zip is reachable — the room then draws the room
 * without her instead of failing to open.
 */
async function ensureAvatarDir(log: (message: string) => void): Promise<string | undefined> {
  const target = join(app.getPath('userData'), AVATAR_DIR)
  const already = await stat(join(target, AVATAR_MODEL)).then(info => info.isFile()).catch(() => false)
  if (already)
    return target

  let zipPath: string | undefined
  for (const candidate of avatarZipCandidates()) {
    if (await stat(candidate).then(info => info.isFile()).catch(() => false)) {
      zipPath = candidate
      break
    }
  }
  if (!zipPath) {
    log('[room] no avatar zip found — the room will open without her')
    return undefined
  }

  try {
    const zip = await JSZip.loadAsync(await readFile(zipPath))
    await mkdir(target, { recursive: true })
    let written = 0
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir || name.includes('..'))
        continue
      const destination = join(target, name)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, await entry.async('nodebuffer'))
      written += 1
    }
    log(`[room] extracted ${written} avatar files from ${zipPath}`)
    return target
  }
  catch (error) {
    log(`[room] could not extract the avatar: ${String(error)}`)
    return undefined
  }
}

function resolveRoomRoot(override?: string): string {
  if (override)
    return override
  return app.isPackaged
    ? join(process.resourcesPath, 'room')
    : join(app.getAppPath(), 'room')
}

let roomWindow: BrowserWindow | null = null
function openOrFocus(url: string, log: (message: string) => void): void {
  if (roomWindow && !roomWindow.isDestroyed()) {
    roomWindow.show()
    roomWindow.focus()
    return
  }
  roomWindow = new BrowserWindowCtor({
    width: 1180,
    height: 860,
    minWidth: 720,
    minHeight: 540,
    title: '小鲸鱼的房间',
    backgroundColor: '#1c1f22',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      // The room is untrusted-by-default static content: no node, no preload.
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  roomWindow.once('ready-to-show', () => roomWindow?.show())
  roomWindow.on('closed', () => {
    roomWindow = null
  })
  roomWindow.webContents.on('did-fail-load', (_event, code, description) => {
    log(`[room] window failed to load (${code} ${description}) for ${url}`)
  })
  void roomWindow.loadURL(url)
}

export async function setupRoom(options: RoomServiceOptions = {}): Promise<RoomService> {
  const log = options.log ?? ((message: string) => console.info(message))
  const root = resolveRoomRoot(options.root)
  const port = options.port ?? (Number(process.env.AIRI_ROOM_PORT) || 0)

  const server: RoomServer = await startRoomServer({
    root,
    port,
    log,
    readSnapshot: readRoomSnapshotPatch,
    avatarRoot: await ensureAvatarDir(log),
    vendorRoot: join(app.getAppPath(), 'public', 'assets', 'js', 'CubismSdkForWeb-5-r.3', 'Core'),
    readHotspots: readSavedHotspots,
    saveHotspots,
  })
  log(`[room] served ${root} at ${server.url}`)

  const open = async (): Promise<{ ok: boolean, url: string }> => {
    if (options.openWindow)
      await options.openWindow(server.url)
    else
      openOrFocus(server.url, log)
    return { ok: true, url: server.url }
  }

  // The standalone room window is offline. The handler stays so a caller that
  // still asks, such as an older renderer, gets a clear answer instead of an
  // unanswered channel.
  ipcMain.handle('airi:room:open', async () => ({ ok: false, error: '小屋已下线' }))

  // Read-only view of the snapshot for the renderer: the conversation needs to know
  // where she is, not that a room exists.
  ipcMain.handle('airi:room:snapshot', async () => await readRoomSnapshotPatch() ?? null)

  // The URL is what a view needs to embed the room; opening a window is a different
  // need (`airi:room:open`), and mixing them is how "just ask for the address" ends
  // up spawning a second window.
  ipcMain.handle('airi:room:url', async () => server.url)

  if (process.env.AIRI_ROOM_OPEN === '1')
    void open()

  return {
    url: server.url,
    port: server.port,
    open,
    close: async () => {
      ipcMain.removeHandler('airi:room:open')
      ipcMain.removeHandler('airi:room:url')
      if (roomWindow && !roomWindow.isDestroyed())
        roomWindow.destroy()
      roomWindow = null
      await server.close()
    },
  }
}
