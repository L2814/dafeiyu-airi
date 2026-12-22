'use strict'
/**
 * Cross-platform drop-in replacement for `@lydell/node-pty` consumed by `@opencode/core`
 * via `OPENCODE_NODE_PTY_PATH`.
 *
 * When running on Linux/Android Termux or architectures without prebuilt C++ `.node` PTY
 * binaries, it seamlessly degrades to standard Node `child_process.spawn` pipes while
 * implementing `.onData`, `.onExit`, `.write`, `.resize`, and `.kill`.
 */
const { execFile, spawn: cpSpawn } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')

function tryLoadNativePty() {
  if (process.env.AIRI_USE_NATIVE_PTY !== '1') return null
  if (process.platform === 'android') return null
  try {
    return require('@lydell/node-pty')
  }
  catch {
    return null
  }
}

const nativePty = tryLoadNativePty()

exports.usingFallback = !nativePty

exports.spawn = function spawn(file, args = [], opts = {}) {
  if (nativePty && typeof nativePty.spawn === 'function') {
    return nativePty.spawn(file, args, opts)
  }

  const dataListeners = new Set()
  const exitListeners = new Set()
  const child = cpSpawn(file, Array.isArray(args) ? args : [], {
    cwd: opts.cwd || process.cwd(),
    env: opts.env || process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  const stdoutDec = new StringDecoder('utf8')
  const stderrDec = new StringDecoder('utf8')
  const emitData = (chunk, dec) => {
    const str = Buffer.isBuffer(chunk) ? dec.write(chunk) : String(chunk)
    if (!str) return
    for (const fn of dataListeners) {
      try { fn(str) } catch {}
    }
  }

  child.stdout?.on('data', c => emitData(c, stdoutDec))
  child.stderr?.on('data', c => emitData(c, stderrDec))
  child.on('error', (err) => {
    emitData(`[pty-fallback error] ${err.message}\n`, stdoutDec)
  })
  child.on('exit', (code, signal) => {
    const tailOut = stdoutDec.end()
    const tailErr = stderrDec.end()
    if (tailOut) emitData(tailOut, stdoutDec)
    if (tailErr) emitData(tailErr, stderrDec)
    const payload = { exitCode: code ?? 1, signal }
    for (const fn of exitListeners) {
      try { fn(payload) } catch {}
    }
  })

  return {
    pid: child.pid ?? 0,
    onData(listener) {
      if (typeof listener === 'function') dataListeners.add(listener)
      return { dispose: () => dataListeners.delete(listener) }
    },
    onExit(listener) {
      if (typeof listener === 'function') exitListeners.add(listener)
      return { dispose: () => exitListeners.delete(listener) }
    },
    write(data) {
      try {
        if (child.stdin?.writable) child.stdin.write(data)
      }
      catch {}
    },
    resize() {
      // Pipe transport fallback intentionally ignores terminal window resize
    },
    kill(signal) {
      if (process.platform === 'win32' && child.pid) {
        try { execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {}) } catch {}
      }
      try { child.kill(signal) } catch {}
    },
  }
}
