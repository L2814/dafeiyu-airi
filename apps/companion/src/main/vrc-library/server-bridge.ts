import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { createServer as createHttpServer, type IncomingMessage, request as httpRequest, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type {
  VrcAssetDetailResult,
  VrcAssetItem,
  VrcAssetListQuery,
  VrcAssetListResult,
  VrcLibraryStatus,
} from '../../../../stage-tamagotchi/src/shared/eventa/vrc-library'
import {
  getVrcDataDir,
  getVrcDownloadsDir,
  resolveVrcLibraryResourcesDir,
  type StoredVrcLibraryConfig,
} from './config'

export interface VrcDeskCallbacks {
  getActiveProjectState: () => { current: { name: string, path: string, avatar?: string } | null, exists: boolean }
  getProjectImportHistory: (projectPath: string) => { imports: Array<{ item: string, at?: number, files?: string[] }> }
}

const AIRI_PROXY_STYLE = `<style id="airi-vrc-embed-style">
  #companion, .companion, #desktopSwitchBtn, .companion-model-row, #companionModelChoice,
  label[for="companionToggle"], button[data-nav="about"], #noticeBarBtn, #startGuide {
    display: none !important;
  }
  html.desktop, body {
    background: linear-gradient(135deg, #fff8fc 0%, #ffffff 52%, #f0f8ff 100%) !important;
  }
</style>`

const AIRI_PROXY_SCRIPT = `<script id="airi-vrc-embed-script">
(function () {
  try {
    sessionStorage.setItem('vrc-desktop', '1');
    sessionStorage.setItem('vrc-tray-board', String(Date.now() + 86400000));
    document.documentElement.classList.add('desktop');
  } catch {}
  window.openStartGuide = function () {};
  window.maybeOpenStartGuide = async function () {};
  var ACTION_BTNS = {
    board: 'boardBtn',
    store: 'storeBrowserBtn',
    sources: 'sourceQueueBtn',
    partfind: 'partFindBtn',
    upload: 'uploadBtn',
    settings: 'settingsBtn',
    tags: 'tagPageBtn'
  };
  var params = new URLSearchParams(location.search);
  var openTarget = params.get('airi_open') || '';
  if (openTarget && ACTION_BTNS[openTarget]) {
    var attempts = 0;
    var timer = setInterval(function () {
      attempts++;
      var sg = document.getElementById('startGuide');
      if (sg && sg.open) {
        try { document.getElementById('guideSkip')?.click(); sg.close(); } catch {}
      }
      var btn = document.getElementById(ACTION_BTNS[openTarget]);
      if (btn && !btn.disabled) {
        clearInterval(timer);
        setTimeout(function () {
          var sg2 = document.getElementById('startGuide');
          if (sg2 && sg2.open) { try { sg2.close(); } catch {} }
          btn.click();
        }, 180);
      } else if (attempts > 40) {
        clearInterval(timer);
      }
    }, 150);
  }
  window.addEventListener('message', function (ev) {
    if (ev && ev.data && ev.data.type === 'airi-vrc-open' && ACTION_BTNS[ev.data.target]) {
      var btn = document.getElementById(ACTION_BTNS[ev.data.target]);
      if (btn) btn.click();
    }
    if (ev && ev.data && ev.data.type === 'airi-vrc-import-forward' && window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'airi-vrc-import', payload: ev.data.payload }, '*');
    }
  });
})();
</script>`

const AIRI_FLOW_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
body{margin:0;display:grid;place-items:center;height:100vh;font-family:system-ui,sans-serif;background:rgba(255,248,252,.92);color:#334155}
.box{padding:20px 26px;border-radius:18px;background:#fff;border:1px solid #f5d0fe;box-shadow:0 12px 32px rgba(244,114,182,.16);text-align:center}
</style></head><body><div class="box">正在移交至 AIRI Unity 导入管线…</div><script>
(function(){
  var origin = window.location.origin;
  window.addEventListener('message', function(ev){
    if (!ev.data || ev.data.type !== 'vrc-mod') return;
    try { window.top.postMessage({ type: 'airi-vrc-import', payload: ev.data }, '*'); } catch {}
    setTimeout(function(){ window.parent.postMessage({ type: 'vrc-mod-close' }, origin); }, 150);
  });
  window.parent.postMessage({ type: 'vrc-mod-ready' }, origin);
})();
</script></body></html>`

export function transformProxyHtml(html: string): string {
  const withoutCsp = html.replace(/<meta[^>]+http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, '')
  if (withoutCsp.includes('id="airi-vrc-embed-style"')) return withoutCsp
  if (withoutCsp.includes('</body>')) {
    return withoutCsp.replace('</body>', `${AIRI_PROXY_STYLE}\n${AIRI_PROXY_SCRIPT}\n</body>`)
  }
  return `${withoutCsp}\n${AIRI_PROXY_STYLE}\n${AIRI_PROXY_SCRIPT}`
}

export function transformProxyDesktopJs(js: string): string {
  return js.replace(/const\s+DESK_ORIGIN\s*=\s*['"][^'"]+['"]\s*;/, "const DESK_ORIGIN = window.location.origin + '/__airi_desk';")
}

export function transformProxyCompanionJs(): string {
  return "'use strict';\nfunction companionReact(){}\nfunction companionBusy(){}\nfunction companionNote(){}\nfunction companionViewing(){}\nfunction bindCompanion(){}\n"
}

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer()
    srv.unref()
    srv.on('error', rejectPort)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

function normalizeProxyAssetUrls(item: VrcAssetItem, proxyBase: string): VrcAssetItem {
  const coverUrl = item.cover
    ? `${proxyBase}/thumb?id=${encodeURIComponent(item.id)}&n=${encodeURIComponent(item.cover)}&w=480`
    : item.packagePreview
      ? `${proxyBase}/thumb?id=${encodeURIComponent(item.id)}&preview=${encodeURIComponent(item.packagePreview)}${item.archiveCover ? '&w=480' : ''}`
      : undefined
  const imageUrls = Array.isArray(item.images)
    ? item.images.map(name => `${proxyBase}/thumb?id=${encodeURIComponent(item.id)}&n=${encodeURIComponent(name)}&w=960`)
    : []
  return { ...item, coverUrl, imageUrls }
}

export class VrcLibraryBridge {
  private serverProc: ChildProcessWithoutNullStreams | null = null
  private embeddedPort = 0
  private proxyServer: Server | null = null
  private proxyPort = 0
  private sessionCookie = ''
  private lastError = ''
  private serverVersion = '0.163.0'
  private startingPromise: Promise<void> | null = null
  private activeConfigKey = ''

  constructor(
    private getConfig: () => StoredVrcLibraryConfig,
    private deskCallbacks: VrcDeskCallbacks,
    private profileDir?: string,
  ) {}

  private upstreamBase(cfg: StoredVrcLibraryConfig): string {
    if (cfg.serverMode === 'remote') return cfg.remoteUrl
    return this.embeddedPort > 0 ? `http://127.0.0.1:${this.embeddedPort}` : ''
  }

  private credentials(cfg: StoredVrcLibraryConfig): { name: string, password: string } {
    if (cfg.serverMode === 'remote') {
      return { name: cfg.username || 'admin', password: cfg.password || '' }
    }
    return { name: 'airi', password: cfg.embeddedPassword }
  }

  private async ensureProxy(): Promise<number> {
    if (this.proxyServer && this.proxyPort > 0) return this.proxyPort
    const port = await findFreePort()
    const srv = createHttpServer((req, res) => {
      void this.handleProxyHttp(req, res)
    })
    await new Promise<void>((resolveListen, rejectListen) => {
      srv.once('error', rejectListen)
      srv.listen(port, '127.0.0.1', () => resolveListen())
    })
    this.proxyServer = srv
    this.proxyPort = port
    return port
  }

  private async startEmbeddedServer(cfg: StoredVrcLibraryConfig): Promise<void> {
    await this.stopEmbeddedServer()
    if (cfg.libraryRoots.length === 0) {
      this.lastError = '请至少添加一个本地 VRC 素材目录（例如 E:\\改模用的素材），或切换到远程 NAS 模式'
      return
    }
    const existingRoots = cfg.libraryRoots.filter(r => existsSync(r))
    if (existingRoots.length === 0) {
      this.lastError = `配置的素材目录不存在：${cfg.libraryRoots.join('; ')}`
      return
    }
    const resDir = resolveVrcLibraryResourcesDir()
    const serverExe = join(resDir, 'bin', 'vrc-library-server.exe')
    if (!existsSync(serverExe)) {
      this.lastError = `缺少 vrc-library-server.exe：${serverExe}`
      return
    }

    const dataDir = getVrcDataDir(this.profileDir)
    mkdirSync(dataDir, { recursive: true })
    const port = await findFreePort()
    const args = [
      '-listen', `127.0.0.1:${port}`,
      '-data', dataDir,
      '-roots', existingRoots.join(';'),
      '-admin', `airi:${cfg.embeddedPassword}`,
    ]

    const child = spawn(serverExe, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: resDir,
    })
    let stderrTail = ''
    child.stderr.on('data', (chunk) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2000)
    })
    child.on('exit', (code) => {
      if (this.serverProc === child) {
        this.serverProc = null
        this.embeddedPort = 0
        if (code && code !== 0) {
          this.lastError = stderrTail.trim() || `vrc-library-server 退出 (${code})`
        }
      }
    })

    this.serverProc = child
    this.embeddedPort = port
    const deadline = Date.now() + 12_000
    while (Date.now() < deadline) {
      if (!this.serverProc) {
        throw new Error(this.lastError || 'vrc-library-server 启动后意外退出')
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/healthz`)
        if (res.ok || res.status === 401 || res.status === 200) {
          this.lastError = ''
          return
        }
      }
      catch {
        // Retry until ready
      }
      await new Promise(r => setTimeout(r, 150))
    }
    this.lastError = 'vrc-library-server 启动超时'
    throw new Error(this.lastError)
  }

  private async stopEmbeddedServer(): Promise<void> {
    const child = this.serverProc
    this.serverProc = null
    this.embeddedPort = 0
    this.sessionCookie = ''
    if (!child || child.pid === undefined) return
    try {
      child.kill()
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      }
    }
    catch {
      // Ignore already exited child
    }
  }

  async ensureStarted(forceRestart = false): Promise<VrcLibraryStatus> {
    await this.beginStartup(forceRestart)
    return await this.getStatus()
  }

  /**
   * Starts the sidecar without waiting for it to be usable.
   *
   * `ensureStarted` blocks until the child has answered /healthz, logged in and set the config key;
   * that is a full spawn plus a first scan, and the renderer used to sit on it before drawing
   * anything. Here the caller gets the current status immediately and polls `getStatus()` until
   * `ready`. Failures still surface in `lastError`; the startup promise is the same single-flight
   * one, so a later `ensureStarted` joins the running work instead of spawning a second sidecar.
   */
  async ensureStartedInBackground(forceRestart = false): Promise<VrcLibraryStatus> {
    this.beginStartup(forceRestart).catch((err) => {
      this.lastError = err instanceof Error ? err.message : String(err)
    })
    return await this.getStatus()
  }

  private beginStartup(forceRestart: boolean): Promise<void> {
    if (this.startingPromise && !forceRestart)
      return this.startingPromise

    const run = async () => {
      const cfg = this.getConfig()
      await this.ensureProxy()
      const cfgKey = JSON.stringify({
        mode: cfg.serverMode,
        roots: cfg.libraryRoots,
        remoteUrl: cfg.remoteUrl,
        username: cfg.username,
      })
      if (cfg.serverMode === 'remote') {
        await this.stopEmbeddedServer()
        if (!cfg.remoteUrl) {
          this.lastError = '请输入远程 NAS 素材库地址'
        }
        else {
          this.lastError = ''
          await this.loginUpstream(cfg).catch((err) => {
            this.lastError = err instanceof Error ? err.message : String(err)
          })
        }
        this.activeConfigKey = cfgKey
        return
      }

      if (forceRestart || !this.serverProc || cfgKey !== this.activeConfigKey) {
        this.activeConfigKey = cfgKey
        await this.startEmbeddedServer(cfg).catch((err) => {
          this.lastError = err instanceof Error ? err.message : String(err)
        })
        if (this.embeddedPort > 0) {
          await this.loginUpstream(cfg).catch((err) => {
            this.lastError = err instanceof Error ? err.message : String(err)
          })
        }
      }
    }

    const pending = run().finally(() => {
      this.startingPromise = null
    })
    this.startingPromise = pending
    return pending
  }

  private async loginUpstream(cfg: StoredVrcLibraryConfig): Promise<void> {
    const base = this.upstreamBase(cfg)
    if (!base) throw new Error('素材库服务尚未启动')
    const creds = this.credentials(cfg)
    if (!creds.password && cfg.serverMode === 'remote') {
      // Allow guest/no-password attempt on remote; fallback gracefully if required
    }
    const res = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VRC-Request': '1',
      },
      body: JSON.stringify(creds),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error((body as any).error || `登录素材库失败 (${res.status})`)
    }
    const getSetCookie = (res.headers as any).getSetCookie?.() as string[] | undefined
    const rawCookies = getSetCookie && getSetCookie.length
      ? getSetCookie
      : [res.headers.get('set-cookie') || ''].filter(Boolean)
    const pairs = rawCookies
      .map(c => c.split(';', 1)[0]?.trim())
      .filter(Boolean)
    if (pairs.length > 0) {
      this.sessionCookie = pairs.join('; ')
    }
  }

  private async apiJson<T>(path: string, init: RequestInit = {}, retryAuth = true): Promise<T> {
    const cfg = this.getConfig()
    const base = this.upstreamBase(cfg)
    if (!base) throw new Error(this.lastError || '素材库未启动')
    if (!this.sessionCookie) {
      await this.loginUpstream(cfg)
    }
    const headers = new Headers(init.headers || {})
    if (this.sessionCookie) headers.set('Cookie', this.sessionCookie)
    if (init.method && init.method.toUpperCase() !== 'GET') {
      headers.set('X-VRC-Request', '1')
    }
    const res = await fetch(`${base}${path}`, { ...init, headers })
    if (res.status === 401 && retryAuth) {
      this.sessionCookie = ''
      await this.loginUpstream(cfg)
      return await this.apiJson<T>(path, init, false)
    }
    const text = await res.text()
    const data = text ? JSON.parse(text) : {}
    if (!res.ok) {
      throw new Error((data as any).error || `API ${path} 返回 ${res.status}`)
    }
    return data as T
  }

  async getStatus(): Promise<VrcLibraryStatus> {
    const cfg = this.getConfig()
    const base = this.upstreamBase(cfg)
    const proxyUrl = this.proxyPort > 0 ? `http://127.0.0.1:${this.proxyPort}` : ''
    let ready = false
    let scanning = false
    let scanText = ''
    let totalItems = 0
    if (base) {
      try {
        const st = await this.apiJson<Record<string, any>>('/api/state')
        ready = true
        scanning = Boolean(st.scanning)
        scanText = String(st.scanPhase || st.scanStatus || (scanning ? '正在扫描素材…' : ''))
        totalItems = Number(st.total || st.count || 0)
        if (st.version) this.serverVersion = String(st.version)
      }
      catch (err) {
        if (!this.lastError) {
          this.lastError = err instanceof Error ? err.message : String(err)
        }
      }
    }
    return {
      ready,
      running: cfg.serverMode === 'remote' ? ready : Boolean(this.serverProc),
      mode: cfg.serverMode,
      serverUrl: base,
      proxyUrl,
      version: this.serverVersion,
      proxyPort: this.proxyPort,
      libraryRoots: [...cfg.libraryRoots],
      scanning,
      scanText,
      totalItems,
      lastError: this.lastError || undefined,
    }
  }

  async rescan(): Promise<{ ok: boolean, message: string }> {
    await this.ensureStarted()
    try {
      await this.apiJson('/api/rescan', { method: 'POST', body: '{}' })
      return { ok: true, message: '已触发后台扫描' }
    }
    catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  async listAssets(query: VrcAssetListQuery): Promise<VrcAssetListResult> {
    await this.ensureStarted()
    const cfg = this.getConfig()
    const base = this.upstreamBase(cfg)
    if (!base) {
      return {
        ok: false,
        total: 0,
        items: [],
        subdirs: [],
        avatars: [],
        importedIds: [],
        error: this.lastError || '素材库尚未配置',
      }
    }

    try {
      const params = new URLSearchParams()
      if (query.dir) params.set('dir', query.dir)
      if (query.q) params.set('q', query.q)
      if (query.kind) params.set('kind', query.kind)
      params.set('sort', query.sort || 'new')
      if (query.avatar) params.set('avatar', query.avatar)
      if (query.direct && query.dir) params.set('direct', '1')
      params.set('limit', String(Math.min(120, Math.max(1, query.limit ?? 60))))
      params.set('offset', String(Math.max(0, query.offset ?? 0)))

      const [itemsRes, treeRes, avatarsRes] = await Promise.all([
        this.apiJson<Record<string, any>>(`/api/items?${params.toString()}`),
        this.apiJson<Record<string, any>>('/api/tree').catch(() => null),
        this.apiJson<Record<string, any>>('/api/avatars').catch(() => null),
      ])

      const activeState = this.deskCallbacks.getActiveProjectState()
      const importedSet = new Set<string>(
        activeState.current?.path
          ? this.deskCallbacks.getProjectImportHistory(activeState.current.path).imports.map(r => r.item)
          : [],
      )
      const proxyBase = `http://127.0.0.1:${this.proxyPort}`
      const items = (Array.isArray(itemsRes.items) ? itemsRes.items : []).map((raw: any) => ({
        ...normalizeProxyAssetUrls(raw as VrcAssetItem, proxyBase),
        imported: importedSet.has(String(raw.id)),
      }))
      const tree = treeRes?.tree || treeRes || undefined
      const avatars = Array.isArray(avatarsRes?.avatars)
        ? avatarsRes.avatars
        : Array.isArray(avatarsRes) ? avatarsRes : []

      return {
        ok: true,
        total: Number(itemsRes.total || items.length),
        items,
        subdirs: Array.isArray(itemsRes.subdirs) ? itemsRes.subdirs : [],
        tree,
        avatars,
        importedIds: [...importedSet],
      }
    }
    catch (err) {
      return {
        ok: false,
        total: 0,
        items: [],
        subdirs: [],
        avatars: [],
        importedIds: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async getAssetDetail(id: string): Promise<VrcAssetDetailResult> {
    await this.ensureStarted()
    try {
      const data = await this.apiJson<Record<string, any>>(`/api/item?id=${encodeURIComponent(id)}`)
      const proxyBase = `http://127.0.0.1:${this.proxyPort}`
      const item = data.item ? normalizeProxyAssetUrls(data.item as VrcAssetItem, proxyBase) : undefined
      return {
        ok: true,
        item,
        intros: Array.isArray(data.intros) ? data.intros : [],
        note: typeof data.note === 'string' ? data.note : undefined,
        boothEnabled: Boolean(data.boothEnabled),
      }
    }
    catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async toggleFavorite(id: string, favorite: boolean): Promise<{ ok: boolean, favorite: boolean, error?: string }> {
    await this.ensureStarted()
    try {
      await this.apiJson('/api/favorite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, on: favorite }),
      })
      return { ok: true, favorite }
    }
    catch (err) {
      return { ok: false, favorite, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async downloadAssetFileToDisk(itemId: string, fileName: string): Promise<string> {
    await this.ensureStarted()
    const cfg = this.getConfig()
    const base = this.upstreamBase(cfg)
    if (!base) throw new Error('素材库未启动')
    if (!this.sessionCookie) await this.loginUpstream(cfg)

    const outDir = join(getVrcDownloadsDir(this.profileDir), itemId.replace(/[^\w.-]/g, '_'))
    mkdirSync(outDir, { recursive: true })
    const safeName = fileName.replace(/[\\/:*?"<>|]/g, '_')
    const outPath = join(outDir, safeName)

    const url = `${base}/raw?id=${encodeURIComponent(itemId)}&n=${encodeURIComponent(fileName)}&dl=1`
    let res = await fetch(url, { headers: this.sessionCookie ? { Cookie: this.sessionCookie } : {} })
    if (res.status === 401) {
      this.sessionCookie = ''
      await this.loginUpstream(cfg)
      res = await fetch(url, { headers: this.sessionCookie ? { Cookie: this.sessionCookie } : {} })
    }
    if (!res.ok || !res.body) {
      throw new Error(`下载素材文件失败 (${res.status})`)
    }
    await pipeline(res.body as any, createWriteStream(outPath))
    return outPath
  }

  private handleDeskRoute(req: IncomingMessage, res: ServerResponse, subPath: string): void {
    const url = new URL(subPath, 'http://127.0.0.1')
    const writeJson = (code: number, obj: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(obj))
    }

    if (url.pathname === '/flow') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(AIRI_FLOW_HTML)
      return
    }
    if (url.pathname === '/api/mod/state') {
      writeJson(200, this.deskCallbacks.getActiveProjectState())
      return
    }
    if (url.pathname === '/api/mod/history') {
      writeJson(200, this.deskCallbacks.getProjectImportHistory(url.searchParams.get('path') || ''))
      return
    }
    if (url.pathname === '/api/start-guide') {
      writeJson(200, { pending: false })
      return
    }
    if (url.pathname === '/api/mod/save-download') {
      writeJson(200, { supported: false })
      return
    }
    if (url.pathname === '/api/mod/window-theme') {
      writeJson(200, { ok: true })
      return
    }
    if (url.pathname === '/api/mod/match-token') {
      writeJson(200, { has: true, expires: Math.floor(Date.now() / 1000) + 30 * 86400 })
      return
    }
    writeJson(404, { error: 'Unknown AIRI desk bridge route' })
  }

  private async handleProxyHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url || '/'
    if (rawUrl === '/__airi_desk' || rawUrl.startsWith('/__airi_desk/')) {
      this.handleDeskRoute(req, res, rawUrl.slice('/__airi_desk'.length) || '/')
      return
    }

    const cfg = this.getConfig()
    const base = this.upstreamBase(cfg)
    if (!base) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<html><body style="font-family:sans-serif;padding:24px;color:#475569">VRC 素材库尚未启动或未配置素材目录。</body></html>')
      return
    }

    if (!this.sessionCookie) {
      try {
        await this.loginUpstream(cfg)
      }
      catch {
        // Proceed; upstream may still serve public routes or return 401
      }
    }

    const target = new URL(rawUrl, base)
    const isHttps = target.protocol === 'https:'
    const doRequest = isHttps ? httpsRequest : httpRequest
    const pathWithoutQuery = target.pathname
    const shouldTransformText =
      pathWithoutQuery === '/'
      || pathWithoutQuery === '/index.html'
      || pathWithoutQuery === '/static/js/desktop.js'
      || pathWithoutQuery === '/js/desktop.js'
      || pathWithoutQuery === '/static/js/companion.js'
      || pathWithoutQuery === '/js/companion.js'

    const headers: Record<string, string | string[]> = { ...req.headers as any }
    delete headers.host
    if (shouldTransformText) {
      delete headers['accept-encoding']
    }
    if (this.sessionCookie) {
      headers.cookie = this.sessionCookie
    }

    const proxyReq = doRequest(
      target,
      {
        method: req.method,
        headers,
      },
      (proxyRes) => {
        const resHeaders: Record<string, any> = { ...proxyRes.headers }
        delete resHeaders['x-frame-options']
        delete resHeaders['content-security-policy']
        delete resHeaders['content-security-policy-report-only']

        if (shouldTransformText && (proxyRes.statusCode === 200)) {
          const chunks: Buffer[] = []
          proxyRes.on('data', chunk => chunks.push(Buffer.from(chunk)))
          proxyRes.on('end', () => {
            let body = Buffer.concat(chunks).toString('utf8')
            if (pathWithoutQuery === '/' || pathWithoutQuery === '/index.html') {
              body = transformProxyHtml(body)
            }
            else if (pathWithoutQuery.endsWith('/desktop.js')) {
              body = transformProxyDesktopJs(body)
            }
            else if (pathWithoutQuery.endsWith('/companion.js')) {
              body = transformProxyCompanionJs()
            }
            const buf = Buffer.from(body, 'utf8')
            delete resHeaders['content-length']
            delete resHeaders['transfer-encoding']
            resHeaders['content-length'] = String(buf.length)
            res.writeHead(200, resHeaders)
            res.end(buf)
          })
          return
        }

        res.writeHead(proxyRes.statusCode || 200, resHeaders)
        proxyRes.pipe(res)
      },
    )

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      }
      res.end(`AIRI VRC Proxy Error: ${err.message}`)
    })

    req.pipe(proxyReq)
  }

  async dispose(): Promise<void> {
    await this.stopEmbeddedServer()
    if (this.proxyServer) {
      const srv = this.proxyServer
      this.proxyServer = null
      this.proxyPort = 0
      await new Promise<void>(resolveClose => srv.close(() => resolveClose()))
    }
  }
}
