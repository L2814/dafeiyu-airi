import type { IncomingMessage, ServerResponse } from 'node:http'

import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'

import type { RoomSnapshot } from './state'

import { defaultSnapshot, mergeSnapshot } from './state'

/**
 * A local static server plus three read endpoints, bound to 127.0.0.1 only.
 *
 * Why a server at all instead of `file://`: the room page uses ES modules, and
 * browsers refuse module imports over `file://`. Serving it also makes the page
 * and its data same-origin, so the page needs no CORS handling and no auth
 * token — matching the room guide's advice to keep the page a plain static site.
 */

export interface RoomServerOptions {
  /** Directory holding index.html, app.js, room-base.svg … */
  root: string
  port?: number
  host?: string
  /** Raw, possibly stale snapshot written by another process. Never trusted blindly. */
  readSnapshot?: () => Promise<unknown>
  /** Extracted Live2D model (her). Served under /room/avatar/ when present. */
  avatarRoot?: string
  /** Directory holding live2dcubismcore.min.js, served as /room/vendor/cubismcore.js. */
  vendorRoot?: string
  /** Current hotspot set, if one has been edited on disk. Missing means "use the page's own". */
  readHotspots?: () => Promise<unknown>
  /** Persist hotspot edits from `?calib=1`. */
  saveHotspots?: (hotspots: unknown) => Promise<void>
  now?: () => Date
  log?: (message: string) => void
}

export interface RoomServer {
  url: string
  port: number
  close: () => Promise<void>
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

const MAX_BODY_BYTES = 1024 * 1024

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    // The floating pet window lives on file:// and still loads her model from here.
    'access-control-allow-origin': '*',
  })
  response.end(payload)
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  return await new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (!chunks.length) {
        resolveBody(undefined)
        return
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      }
      catch (error) {
        reject(error)
      }
    })
    request.on('error', reject)
  })
}

/**
 * Resolve a URL path inside the room directory.
 *
 * Returns null for anything that would escape it (`../`, absolute paths, `%2e%2e`
 * already decoded by the caller). A static server that can read outside its root
 * is the whole bug class, so this stays a whitelist, not a blacklist.
 */
export function resolveRoomFile(root: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/')
  }
  catch {
    return null
  }
  if (decoded.includes('\0'))
    return null
  const relative = decoded === '/' || decoded === '' ? 'index.html' : decoded.replace(/^\/+/, '')
  const absoluteRoot = resolve(root)
  const candidate = resolve(join(absoluteRoot, normalize(relative)))
  if (candidate !== absoluteRoot && !candidate.startsWith(absoluteRoot + sep))
    return null
  return candidate
}

export async function startRoomServer(options: RoomServerOptions): Promise<RoomServer> {
  const {
    root,
    port = 0,
    host = '127.0.0.1',
    readSnapshot,
    avatarRoot,
    vendorRoot,
    readHotspots,
    saveHotspots,
    now = () => new Date(),
    log = () => {},
  } = options

  const currentSnapshot = async (): Promise<RoomSnapshot> => {
    const base = defaultSnapshot(now())
    if (!readSnapshot)
      return base
    try {
      return mergeSnapshot(base, await readSnapshot())
    }
    catch (error) {
      log(`[room] snapshot unreadable, using the clock instead: ${String(error)}`)
      return base
    }
  }

  const server = createServer(async (request, response) => {
    const method = request.method ?? 'GET'
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')

    try {
      if (url.pathname === '/room/state') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(response, 405, { error: 'method not allowed' })
          return
        }
        sendJson(response, 200, await currentSnapshot())
        return
      }

      if (url.pathname === '/room/inspect') {
        const slot = url.searchParams.get('slot') ?? ''
        const snapshot = await currentSnapshot()
        const entry = slot ? snapshot.entries?.[slot] : undefined
        if (!entry) {
          // 404 rather than an empty drawer: the page keeps its own fixture instead
          // of showing a confidently wrong "nothing here".
          sendJson(response, 404, { error: 'unknown slot', slot })
          return
        }
        sendJson(response, 200, { title: entry.title ?? slot, lines: entry.lines ?? [] })
        return
      }

      if (url.pathname === '/room/hotspots' && (method === 'GET' || method === 'HEAD')) {
        // 404 rather than the built-in set: the page falls back to the module it
        // already imported, so an empty answer here never blanks the room.
        const hotspots = readHotspots ? await readHotspots().catch(() => undefined) : undefined
        if (!hotspots) {
          sendJson(response, 404, { error: 'no saved hotspots' })
          return
        }
        sendJson(response, 200, hotspots)
        return
      }

      if (url.pathname === '/room/hotspots' && method === 'POST') {
        if (!saveHotspots) {
          sendJson(response, 501, { error: 'hotspot saving is not enabled' })
          return
        }
        const body = await readBody(request)
        await saveHotspots(body)
        sendJson(response, 200, { ok: true })
        return
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(response, 405, { error: 'method not allowed' })
        return
      }

      // Two other trees hang off this server: her extracted model and the Cubism
      // core. They live outside `root` because neither belongs to the page.
      let file: string | null
      if (url.pathname.startsWith('/room/avatar/')) {
        if (!avatarRoot) {
          sendJson(response, 404, { error: 'no avatar extracted' })
          return
        }
        file = resolveRoomFile(avatarRoot, url.pathname.slice('/room/avatar/'.length))
      }
      else if (url.pathname === '/room/vendor/cubismcore.js') {
        if (!vendorRoot) {
          sendJson(response, 404, { error: 'cubism core not available' })
          return
        }
        file = resolveRoomFile(vendorRoot, 'live2dcubismcore.min.js')
      }
      else {
        // The raw target, not `url.pathname`: the WHATWG URL parser silently
        // normalises `%2e%2e` into a dot segment, which would hand the guard an
        // already-collapsed path and hide whatever it was asked to refuse.
        file = resolveRoomFile(root, request.url ?? '/')
      }
      if (!file) {
        sendJson(response, 400, { error: 'bad path' })
        return
      }

      const info = await stat(file).catch(() => null)
      if (!info || !info.isFile()) {
        sendJson(response, 404, { error: 'not found', path: url.pathname })
        return
      }

      const body = await readFile(file)
      response.writeHead(200, {
        'content-type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': body.byteLength,
        // The guide's most common trap: an edited room that still renders old code.
        'cache-control': 'no-store',
      })
      response.end(method === 'HEAD' ? undefined : body)
    }
    catch (error) {
      log(`[room] ${method} ${url.pathname} failed: ${String(error)}`)
      if (!response.headersSent)
        sendJson(response, 500, { error: 'internal error' })
      else
        response.end()
    }
  })

  await new Promise<void>((resolveListening, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolveListening()
    })
  })

  const address = server.address()
  const boundPort = typeof address === 'object' && address ? address.port : port

  return {
    port: boundPort,
    url: `http://${host}:${boundPort}`,
    close: () => new Promise<void>((resolveClose, reject) => {
      server.close(error => error ? reject(error) : resolveClose())
    }),
  }
}
