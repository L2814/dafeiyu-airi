import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { airiProfileDir, readJsonFile } from './storage'
import type { IpcApi } from './types'

/**
 * Standalone 3D Voxel Cabin service for the companion host.
 *
 * Hosts the self-contained Three.js voxel room under `apps/stage-tamagotchi/room`
 * on a loopback HTTP server and opens it inside a dedicated sandboxed BrowserWindow,
 * while exposing `airi:room:open`, `airi:room:url`, and `airi:room:snapshot` for
 * the companion tray menu and renderer shell.
 */

interface QqFeedLine {
  who: string
  text: string
  at?: string
}

export interface RoomSnapshot {
  at: string
  pose: 'in' | 'out'
  weather: string
  lamp: 'day' | 'night'
  game: {
    where?: string
    clock?: string
    hour?: number
    action?: string
    guardSummary?: string
  }
  entries: unknown[]
  companion: {
    clockLabel: string
    work: boolean
    workTitle?: string
    brainModel?: string
    qqLines: QqFeedLine[]
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const QQ_HISTORY_FILE = 'C:\\tmp\\airi-qq-brain\\qq-history.jsonl'
const STARDEW_BOARD_FILE = 'C:\\tmp\\stardew-board\\board.md'
const STARDEW_GUARD_FILE = 'C:\\tmp\\exec-run\\stardew-guard.jsonl'
const ROOM_WINDOW_TITLE = '大肥鱼小姐 · 3D 体素陪伴小屋'

let roomServer: Server | null = null
let roomUrlCache: string | null = null
let roomWindow: BrowserWindow | null = null
let shutdownHooked = false

function resolveAvatarRoot(): string {
  const configured = process.env.AIRI_STAGE_USER_DATA?.trim() || process.env.AIRI_PROFILE_DIR?.trim()
  const root = configured || join(app.getPath('appData'), '@proj-airi', 'stage-tamagotchi')
  return normalize(join(root, 'room-avatar'))
}

function resolveRoomFile(root: string, pathname: string): string | null {
  let rel: string
  try { rel = decodeURIComponent(pathname) } catch { return null }
  if (rel.includes('\\0') || rel.startsWith('/') || rel.startsWith('\\')) return null
  const candidate = normalize(join(root, rel))
  if (candidate !== root && !candidate.startsWith(root + sep)) return null
  try {
    const resolvedRoot = realpathSync(root)
    const resolved = realpathSync(candidate)
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + sep)) return null
  } catch { return null }
  return candidate
}

function serveStaticFile(root: string, pathname: string, reqMethod: string, res: import('node:http').ServerResponse): void {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const candidate = resolveRoomFile(root, rel)
  if (!candidate) { res.writeHead(403); res.end('Forbidden'); return }
  if (!existsSync(candidate)) { res.writeHead(404); res.end('Not found'); return }
  let fd: number | undefined
  try {
    fd = openSync(candidate, 'r')
    const st = fstatSync(fd)
    if (!st.isFile()) { res.writeHead(404); res.end('Not a file'); return }
    const chunks: Buffer[] = []
    if (reqMethod !== 'HEAD') {
      const buffer = Buffer.allocUnsafe(st.size)
      let offset = 0
      while (offset < buffer.length) {
        const count = readSync(fd, buffer, offset, buffer.length - offset, null)
        if (!count) break
        offset += count
      }
      chunks.push(buffer.subarray(0, offset))
    }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(candidate).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' })
    res.end(Buffer.concat(chunks))
  } catch (err) { res.writeHead(500); res.end(String(err)) }
  finally { if (fd !== undefined) closeSync(fd) }
}

function resolveRoomRoot(): string {
  const candidates = [
    process.env.COMPANION_ROOM_ROOT?.trim(),
    process.env.COMPANION_RENDERER_ROOT
      ? resolve(dirname(process.env.COMPANION_RENDERER_ROOT), '../../room')
      : undefined,
    resolve(__dirname, '../../../stage-tamagotchi/room'),
    resolve(app.getAppPath(), '../stage-tamagotchi/room'),
    join(process.resourcesPath || '', 'app', 'room'),
    'E:\\airi\\apps\\stage-tamagotchi\\room',
  ].filter((p): p is string => Boolean(p))

  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html')))
      return normalize(dir)
  }
  return normalize('E:\\airi\\apps\\stage-tamagotchi\\room')
}

function readTailLines(filePath: string, maxLines: number): string[] {
  if (!existsSync(filePath)) return []
  try {
    const raw = readFileSync(filePath, 'utf-8').trim()
    if (!raw) return []
    const lines = raw.split(/\r?\n/).filter(Boolean)
    return lines.slice(-maxLines)
  }
  catch {
    return []
  }
}

function cleanQqSnippet(rawText: string): string {
  const withoutVlmTail = rawText.split(/\[图片内容\]/)[0]?.trim() || ''
  const noQuote = withoutVlmTail.replace(/^\[引用[^\]]*\]\s*/g, '').replace(/\s+/g, ' ').trim()
  const chosen = noQuote || (rawText.includes('[图片内容]') ? '[分享了一张图片]' : '')
  return chosen.length > 48 ? `${chosen.slice(0, 48)}…` : chosen
}

function summarizeRecentQq(): { qqLines: QqFeedLine[], recentActive: boolean, latestTopic?: string } {
  const rawLines = readTailLines(QQ_HISTORY_FILE, 12)
  const parsed: QqFeedLine[] = []
  let latestMs = 0

  for (const line of rawLines) {
    try {
      const obj = JSON.parse(line) as {
        role?: string
        kind?: string
        nick?: string
        senderName?: string
        text?: string
        ts?: number
        at?: string
        userId?: number
      }
      const cleaned = cleanQqSnippet(String(obj.text ?? ''))
      if (!cleaned) continue
      const ts = Number(obj.ts || (obj.at ? Date.parse(obj.at) : 0)) || 0
      if (ts > latestMs) latestMs = ts
      const isSelf = obj.role === 'assistant' || obj.kind === 'self' || obj.kind === 'reply' || obj.nick === '大肥鱼小姐'
      const who = isSelf
        ? '大肥鱼小姐'
        : String(obj.nick || obj.senderName || 'QQ 群友').slice(0, 14)
      parsed.push({ who, text: cleaned })
    }
    catch {
      // Skip malformed log rows without breaking room polling.
    }
  }

  const qqLines = parsed.slice(-5).reverse()
  const recentActive = latestMs > 0 && (Date.now() - latestMs) <= 20 * 60_000
  const lastAssistant = [...parsed].reverse().find(x => x.who === '大肥鱼小姐')
  return {
    qqLines,
    recentActive,
    latestTopic: lastAssistant ? `QQ · ${lastAssistant.text.slice(0, 26)}` : undefined,
  }
}

function readStardewSnapshot(): {
  where?: string
  clock?: string
  hour?: number
  action?: string
  guardSummary?: string
  active: boolean
} {
  const fromGuard = readTailLines(STARDEW_GUARD_FILE, 1)
  let guardSummary: string | undefined
  let guardActive = false

  if (fromGuard.length) {
    try {
      const entry = JSON.parse(fromGuard[0]) as { action?: string, detail?: string, at?: string, ok?: boolean }
      const ts = entry.at ? Date.parse(entry.at) : 0
      const fresh = ts > 0 && (Date.now() - ts) <= 3 * 60_000
      guardActive = fresh && entry.action !== 'idle' && entry.ok !== false
      guardSummary = [entry.action, entry.detail].filter(Boolean).join(' · ').slice(0, 80) || undefined
    }
    catch {
      // Ignore partial log line while writer flushes.
    }
  }

  let where: string | undefined
  let clock: string | undefined
  let action: string | undefined
  if (existsSync(STARDEW_BOARD_FILE)) {
    try {
      const st = statSync(STARDEW_BOARD_FILE)
      const freshBoard = (Date.now() - st.mtimeMs) <= 10 * 60_000
      if (freshBoard) {
        const md = readFileSync(STARDEW_BOARD_FILE, 'utf-8')
        const locMatch = md.match(/Location[:：]\s*([^\r\n]+)/i)
        const timeMatch = md.match(/Time[:：]\s*([^\r\n]+)/i)
        const actionMatch = md.match(/Current(?:Task|Action)?[:：]\s*([^\r\n]+)/i)
        where = locMatch?.[1]?.trim()
        clock = timeMatch?.[1]?.trim()
        action = actionMatch?.[1]?.trim()
      }
    }
    catch {
      // Ignore board read errors.
    }
  }

  return {
    where,
    clock,
    action,
    guardSummary,
    active: guardActive || Boolean(where),
  }
}

export function buildRoomSnapshot(): RoomSnapshot {
  const now = new Date()
  const hour = now.getHours()
  const clockLabel = now.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })

  const stored = readJsonFile<Partial<RoomSnapshot>>(join(airiProfileDir(), 'room-state.json'), {})
  const stardew = readStardewSnapshot()
  const qq = summarizeRecentQq()

  const storedOut = stored.pose === 'out'
  const outPlaying = stardew.active || storedOut
  const where = stardew.where || stored.game?.where
  const clock = stardew.clock || stored.game?.clock
  const action = stardew.action || stored.game?.action

  return {
    at: now.toISOString(),
    pose: outPlaying ? 'out' : 'in',
    weather: typeof stored.weather === 'string' ? stored.weather : 'clear',
    lamp: (hour >= 20 || hour < 5) ? 'night' : 'day',
    game: {
      where,
      clock,
      hour: stored.game?.hour,
      action,
      guardSummary: stardew.guardSummary,
    },
    entries: Array.isArray(stored.entries) ? stored.entries : [],
    companion: {
      clockLabel,
      work: qq.recentActive,
      workTitle: qq.latestTopic,
      qqLines: qq.qqLines,
    },
  }
}

async function ensureRoomServer(): Promise<string> {
  if (roomUrlCache && roomServer?.listening)
    return roomUrlCache

  const roomRoot = resolveRoomRoot()
  if (!existsSync(join(roomRoot, 'index.html')))
    throw new Error(`3D 小屋静态资源缺失: ${roomRoot}`)

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = reqUrl.pathname.replace(/\/{2,}/g, '/')

    if (pathname === '/room/state') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end('Method Not Allowed'); return }
      const payload = JSON.stringify(buildRoomSnapshot())
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(req.method === 'HEAD' ? undefined : payload)
      return
    }

    if (pathname.startsWith('/room/avatar/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end('Method Not Allowed'); return }
      serveStaticFile(resolveAvatarRoot(), pathname.slice('/room/avatar/'.length), req.method, res)
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end('Method Not Allowed'); return }
    serveStaticFile(roomRoot, pathname, req.method, res)
  })

  await new Promise<void>((resolveReady, rejectReady) => {
    server.once('error', rejectReady)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectReady)
      server.unref()
      resolveReady()
    })
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    server.close()
    throw new Error('Failed to bind 3D room loopback server')
  }

  roomServer = server
  roomUrlCache = `http://127.0.0.1:${addr.port}/`
  return roomUrlCache
}

export async function openRoomWindow(): Promise<{ ok: boolean, url?: string, error?: string }> {
  try {
    const url = await ensureRoomServer()
    if (roomWindow && !roomWindow.isDestroyed()) {
      if (roomWindow.isMinimized()) roomWindow.restore()
      roomWindow.show()
      roomWindow.focus()
      return { ok: true, url }
    }

    const win = new BrowserWindow({
      width: 1160,
      height: 780,
      minWidth: 880,
      minHeight: 620,
      title: ROOM_WINDOW_TITLE,
      autoHideMenuBar: true,
      backgroundColor: '#cadbd2',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    })

    win.on('closed', () => {
      if (roomWindow === win) roomWindow = null
    })

    roomWindow = win
    await win.loadURL(url)
    return { ok: true, url }
  }
  catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function disposeRoom(): void {
  if (roomWindow && !roomWindow.isDestroyed()) {
    roomWindow.destroy()
    roomWindow = null
  }
  if (roomServer) {
    roomServer.close()
    roomServer = null
    roomUrlCache = null
  }
}

export function registerRoom(api: IpcApi): void {
  if (!shutdownHooked) {
    shutdownHooked = true
    app.once('before-quit', () => {
      disposeRoom()
    })
  }

  // Companion owns the main window and pet window; never spawn the legacy standalone room window.
  api.on('airi:room:open', async () => {
    try { return { ok: true, url: await ensureRoomServer() } }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) } }
  })
  api.on('airi:room:url', async () => await ensureRoomServer())
  api.on('airi:room:snapshot', () => buildRoomSnapshot())
}
