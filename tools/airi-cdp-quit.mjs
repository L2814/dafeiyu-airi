// Ask the running companion shell to quit through its own IPC channel so the app
// shuts down the way the tray menu does:
//
//   tray "退出" -> quitCompanion() -> app.quit()
//   window.electron.ipcRenderer.invoke('eventa:invoke:electron:app:quit') -> app.quit()
//
// That path runs before-quit / will-quit, which dispose the companion brain and
// `taskkill /PID <headless> /T /F` the headless-server tree
// (apps/companion/src/main/index.ts:502,511 -> ipc/opencode.ts:186-197).
//
// A TerminateProcess (Stop-Process -Force) skips all of it and leaves the
// headless-server + MCP children orphaned on :18810, so this is tried first.
//
// Usage: node airi-cdp-quit.mjs [--port 9223] [--timeout 8000]
// Exit codes: 0 = quit requested (or the app was already gone), 1 = could not.

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) {
  const k = String(process.argv[i] || '').replace(/^--/, '')
  args.set(k, process.argv[i + 1])
}
const PORT = Number(args.get('port') || 9223)
const TIMEOUT = Number(args.get('timeout') || 8000)
const CHANNEL = 'eventa:invoke:electron:app:quit'

function log(msg) {
  process.stdout.write(`[cdp-quit] ${msg}\n`)
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

async function pickPage() {
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(1500) })
      const list = await res.json()
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
      log(`no page target yet (attempt ${i + 1})`)
    }
    catch (e) {
      log(`devtools endpoint not reachable: ${e.message}`)
    }
    await sleep(400)
  }
  return null
}

async function main() {
  if (typeof WebSocket === 'undefined') {
    log('this node has no global WebSocket; need node >= 22')
    process.exit(1)
  }

  const page = await pickPage()
  if (!page) {
    log('companion devtools endpoint is not up - app already gone?')
    process.exit(0)
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  const opened = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 3000)
    ws.addEventListener('open', () => { clearTimeout(t); resolve(true) })
    ws.addEventListener('error', () => { clearTimeout(t); resolve(false) })
  })
  if (!opened) {
    log('could not attach to the page websocket')
    process.exit(1)
  }

  const expression = `(async () => {
    try {
      await window.electron.ipcRenderer.invoke(${JSON.stringify(CHANNEL)})
      return 'invoked'
    }
    catch (e) { return 'error: ' + (e && e.message ? e.message : String(e)) }
  })()`

  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timeout: true }), TIMEOUT)
    ws.addEventListener('message', (ev) => {
      let msg
      try { msg = JSON.parse(String(ev.data)) } catch { return }
      if (msg.id !== 1) return
      clearTimeout(timer)
      resolve(msg.result || {})
    })
    ws.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true },
    }))
  })

  if (result.timeout) {
    // app.quit() tears the renderer down before the promise resolves - that is success.
    log('no reply before timeout (expected when the app exits mid-call)')
    process.exit(0)
  }
  const value = result.result ? result.result.value : undefined
  log(`result: ${JSON.stringify(value)}`)
  if (typeof value === 'string' && value.startsWith('error:')) process.exit(1)
  process.exit(0)
}

main().catch((e) => {
  log(`failed: ${e && e.stack ? e.stack : e}`)
  process.exit(1)
})
