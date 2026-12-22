/**
 * Copies a few renderer log lines into a file.
 *
 * The renderer's `console.info` calls (`[budget]`, `[memory]`, `[prompt]`, `[tools]`) are the only record of what a
 * turn cost and which facts it recalled, and they live and die with the DevTools console. A restart wipes them, so
 * questions like "did the prompt cache break this morning" cannot be answered after the fact.
 *
 * Everything else in the renderer stays where it is: forwarding every warning would turn a debugging aid into a
 * second log file nobody reads.
 */

import type { WebContents } from 'electron'

import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { app } from 'electron'

/** The prefixes worth keeping. Add here when a new instrumented path starts logging. */
export const FORWARDED_PREFIXES = [
  '[turn]',
  '[budget]',
  '[memory]',
  '[prompt]',
  '[prompt-parts]',
  '[room-diary]',
  '[room]',
  '[touch]', '[usage]','[usage-raw]','[cache]',
  '[tools]',
  '[pet]',
  '[qq/speak]',
  '[farm-presence]',
  '[speak]',
  '[audio]',
  '[self-thoughts]',
  '[surface]',
  '[qq-attention]',
  '[dsh]',
] as const

export interface RendererLogOptions {
  /** Directory to write into. Defaults to `{userData}/logs`. */
  directory?: string
  /** Where the structured touch record goes. Defaults to `{userData}/data`. */
  dataDirectory?: string
  /** Prefixes to keep. Defaults to {@link FORWARDED_PREFIXES}. */
  prefixes?: readonly string[]
}

/** One line of `touch.jsonl`: what she was touched with, where, and whether she tolerated it. */
export interface TouchRecord {
  at: string
  gesture: string
  region: string
  zone: string
  tolerance: number
  allowed: boolean
}

/**
 * Reads the `[touch]` line the model writes.
 *
 * The line is ours and its shape is tested, so parsing it back is cheaper than threading a second channel
 * through the renderer for a record we already emit. Anything unexpected returns undefined and only the text
 * log keeps it.
 */
export function parseTouchLine(message: string): TouchRecord | undefined {
  const match = /^\[touch\]\s+(\S+)\s+(\S+)\s+(\S+)\s+tolerance=(\d+)\s+(ok|over)\b/.exec(message.trim())
  if (!match)
    return undefined
  return {
    at: new Date().toISOString(),
    gesture: match[1],
    region: match[2],
    zone: match[3],
    tolerance: Number.parseInt(match[4], 10),
    allowed: match[5] === 'ok',
  }
}

type ConsoleLevel = 'debug' | 'info' | 'warning' | 'error'

function tagOf(contents: { getURL: () => string }): string {
  // The renderer log is one file for every window, so each line carries the window it came from.
  const url = contents.getURL()
  if (url.includes('desktop-window=1'))
    return 'desktop'
  if (url.includes('fullscreen-host=main-window'))
    return 'main'
  if (url.includes('pet-window=1'))
    return 'pet'
  if (url.includes('qq-panel'))
    return 'qq-panel'
  if (url.includes('chat-floating'))
    return 'chat'
  return 'other'
}

function stamp(now: Date): string {
  return `renderer-${now.toISOString().slice(0, 10)}.log`
}

function line(now: Date, level: ConsoleLevel, message: string, from?: string): string {
  // Two renderers write to the same file; the tag is what traces a prompt line to its window.
  return `${now.toISOString()} [renderer:${level}]${from ? ` [${from}]` : ''} ${message}\n`
}

function shouldKeep(message: string, level: ConsoleLevel, prefixes: readonly string[]): boolean {
  // An error is worth a line whatever it starts with; the prefixes are for the noisy `info` traffic.
  if (level === 'error')
    return true
  const trimmed = message.trimStart()
  return prefixes.some(prefix => trimmed.startsWith(prefix))
}

/**
 * Attaches a `console-message` listener that appends the kept lines to `renderer-YYYY-MM-DD.log`.
 *
 * Returns a detach function. Writes are serialized so the file keeps the order the renderer logged in, and a failed
 * write is reported once on the main process log rather than per line.
 */
export function forwardRendererConsole(contents: WebContents, options: RendererLogOptions = {}): () => void {
  const prefixes = options.prefixes ?? FORWARDED_PREFIXES
  let directory = options.directory
  let queue: Promise<void> = Promise.resolve()
  let reportedFailure = false

  /**
   * Appends one JSON line. Kept separate from the text log so a reader can replay touches without a regex,
   * and so the file stays machine-appendable (one object per line, never a rewritten array).
   */
  async function writeTouch(record: TouchRecord): Promise<void> {
    try {
      const dataDirectory = options.dataDirectory ?? join(app.getPath('userData'), 'data')
      await mkdir(dataDirectory, { recursive: true })
      const recordLine = JSON.stringify(record)
      await appendFile(join(dataDirectory, 'touch.jsonl'), recordLine + String.fromCharCode(10), 'utf8')
    }
    catch (error) {
      if (!reportedFailure) {
        reportedFailure = true
        console.warn(`[RendererLog] 无法写入触摸记录：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  async function write(entry: string): Promise<void> {
    try {
      directory ??= join(app.getPath('userData'), 'logs')
      await mkdir(directory, { recursive: true })
      await appendFile(join(directory, stamp(new Date())), entry, 'utf8')
    }
    catch (error) {
      if (!reportedFailure) {
        reportedFailure = true
        console.warn(`[RendererLog] 无法写入渲染进程日志：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  // Electron changed this event's shape: the old listener took (event, level, message), the new one hands over a
  // single object. Handling both keeps the hook working across the version range the repository supports.
  const listener = (...args: unknown[]): void => {
    const first = args[0] as { message?: unknown, level?: unknown } | undefined
    const legacyLevel = args[1]
    const legacyMessage = args[2]

    const message = typeof first?.message === 'string' ? first.message : typeof legacyMessage === 'string' ? legacyMessage : ''
    const rawLevel = typeof first?.level === 'string' ? first.level : typeof legacyLevel === 'string' ? legacyLevel : 'info'
    if (!message)
      return

    const level = (['debug', 'info', 'warning', 'error'].includes(rawLevel) ? rawLevel : 'info') as ConsoleLevel
    if (!shouldKeep(message, level, prefixes))
      return

    const touch = message.trimStart().startsWith('[touch]') ? parseTouchLine(message) : undefined
    const from = tagOf(contents)
    queue = queue.then(() => write(line(new Date(), level, message, from)))
    if (touch)
      queue = queue.then(() => writeTouch(touch))
  }

  contents.on('console-message', listener as never)
  return () => contents.off('console-message', listener as never)
}
