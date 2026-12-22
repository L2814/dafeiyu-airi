// Evaluate an expression in the companion renderer over CDP.
// Usage: node airi-cdp-eval.mjs "<expression>" [--port 9223] [--match opencode|pet]
const args = process.argv.slice(2)
let expr = args[0]
let port = 9223
let match = process.argv.includes('--match') ? process.argv[process.argv.indexOf('--match') + 1] : ''
for (let i = 1; i < args.length; i++) if (args[i] === '--port') port = Number(args[i + 1])
if (!expr) { console.error('usage: node airi-cdp-eval.mjs "<expression>" [--port 9223] [--match <substr>]'); process.exit(2) }

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pages = list.filter(t => t.type === 'page' && t.webSocketDebuggerUrl)
const page = match ? pages.find(t => (t.url + ' ' + t.title).includes(match)) : pages[0]
if (!page) { console.error('no page target; got: ' + pages.map(p => p.url).join(' | ')); process.exit(1) }

const ws = new WebSocket(page.webSocketDebuggerUrl)
const out = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('cdp timeout')), 15000)
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id === 1) { clearTimeout(timer); ws.close(); resolve(msg) }
  }
  ws.onerror = (e) => { clearTimeout(timer); reject(new Error('ws error')) }
})
const r = out.result?.result
console.log(JSON.stringify({ url: page.url, title: page.title, value: r?.value ?? null, type: r?.type ?? null, description: r?.description ?? null }, null, 2))
process.exit(0)