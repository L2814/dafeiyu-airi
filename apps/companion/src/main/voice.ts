import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

// Voice services (STT 8932 / TTS 8931 / edge-tts worker 8933) are not part of this
// app: they belong to the long-lived supervise-airi.mjs supervisor, which also owns
// their watchdogs and restarts them. The companion only makes sure that supervisor
// is running, exactly like the old launcher did for the stage app.
//
// The launcher script is idempotent (it exits immediately when a supervisor is
// already running) and starts the supervisor detached, so quitting the companion
// leaves voice alone - the supervisor's lifetime is independent of the window.
const WORKSPACE_NAME = 'default-workspace'
const LOG_PATH = 'C:\\tmp\\companion-voice.log'

function log(line: string) {
  const message = `${new Date().toISOString()}  ${line}`
  console.log(`[companion] ${line}`)
  try {
    mkdirSync(dirname(LOG_PATH), { recursive: true })
    appendFileSync(LOG_PATH, `${message}\n`, 'utf8')
  }
  catch {}
}

function resolveLauncher(): string | null {
  const override = process.env.COMPANION_VOICE_LAUNCHER?.trim()
  if (override)
    return existsSync(override) ? override : null
  const candidates = [
    join(app.getPath('documents'), 'deepseek-harness', WORKSPACE_NAME, 'tools', 'start-voice-supervisor.ps1'),
    join(app.getPath('home'), 'Documents', 'deepseek-harness', WORKSPACE_NAME, 'tools', 'start-voice-supervisor.ps1'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate))
      return candidate
  }
  return null
}

/** Ensures the voice supervisor is running. Never throws: voice is optional for the shell. */
export function ensureVoiceSupervisor(): void {
  if (process.platform !== 'win32')
    return
  const launcher = resolveLauncher()
  if (!launcher) {
    log('voice supervisor launcher not found; voice services are not managed by this app')
    return
  }
  try {
    const env = { ...process.env }
    // An inherited ELECTRON_RUN_AS_NODE turns Electron (and any vendored copy of it)
    // into plain node; nothing started from here should carry it.
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      launcher,
    ], {
      cwd: dirname(dirname(launcher)),
      // Not detached: on this machine a detached (console-less) process exits
      // immediately without ever running the script, so the launcher stays a
      // short-lived child and starts the real supervisor itself, detached.
      stdio: 'ignore',
      windowsHide: true,
      env,
    })
    child.on('error', error => log(`voice supervisor launcher spawn error: ${String(error)}`))
    child.on('exit', (code, signal) => log(`voice supervisor launcher exited code=${code} signal=${signal}`))
    child.unref()
    log(`voice supervisor launcher pid=${child.pid ?? 'unknown'} script=${launcher}`)
  }
  catch (error) {
    log(`voice supervisor launcher failed: ${String(error)}`)
  }
}
