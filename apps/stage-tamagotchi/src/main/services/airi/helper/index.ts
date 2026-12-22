import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { app } from 'electron'

/**
 * Seeds one MCP server into the app's `mcp.json` so a fresh installment of the
 * companion already has a helper she can call.
 *
 * Why this exists: AIRI speaks MCP out of the box, but nothing is configured, so
 * "she can hand work to a helper" only exists on paper. Seeding one entry is the
 * difference between a documented capability and a working one.
 *
 * Rules that keep this safe to run on every boot:
 * - An entry named `helper` that the human already wrote is never replaced.
 * - A config file we cannot parse is left alone (she gets no helper, the human
 *   keeps their file).
 * - The first write backs the previous file up, so removing the server is a
 *   matter of copying the backup back.
 */

export interface HelperServerSeed {
  /** Absolute path to the helper's entry script. */
  serverPath: string
  /** Where the helper keeps its notes; defaults to the app's userData folder. */
  notesPath?: string
  /** City handed to the weather tool when she does not pass one. */
  city?: string
  /** Node binary used to spawn the server. Electron's own execPath is not node. */
  nodeBinary?: string
}

export type HelperSeedStatus = 'added' | 'present' | 'skipped'

export interface HelperSeedOutcome {
  status: HelperSeedStatus
  configPath: string
  backupPath?: string
  reason?: string
}

export const HELPER_SERVER_NAME = 'helper'

interface McpConfigShape {
  mcpServers?: Record<string, unknown>
  [key: string]: unknown
}

/**
 * Builds the `helper` entry from the seed options.
 *
 * Use when:
 * - Writing the entry, and in tests that assert the exact shape
 *
 * Expects:
 * - `seed.serverPath` is an absolute path
 *
 * Returns:
 * - A stdio MCP server config, with only the env vars that were actually given
 */
export function helperServerEntry(seed: HelperServerSeed) {
  const env: Record<string, string> = {}
  if (seed.notesPath)
    env.AIRI_HELPER_NOTES = seed.notesPath
  if (seed.city)
    env.AIRI_HELPER_CITY = seed.city

  return {
    command: seed.nodeBinary || 'node',
    args: [seed.serverPath],
    ...(Object.keys(env).length ? { env } : {}),
    enabled: true,
  }
}

/**
 * Ensures `mcp.json` lists the helper server.
 *
 * Use when:
 * - At main-process boot, before the first window loads (the renderer lists MCP
 *   tools once, early; a config written later would only appear on the next run)
 *
 * Expects:
 * - `seed.serverPath` exists on disk; this function does not create scripts
 *
 * Returns:
 * - `added` when the entry was written, `present` when it was already there,
 *   `skipped` when the file is unreadable as JSON
 */
export async function ensureHelperServer(
  seed: HelperServerSeed,
  configPath: string = join(app.getPath('userData'), 'mcp.json'),
): Promise<HelperSeedOutcome> {
  if (!seed.serverPath)
    return { status: 'skipped', configPath, reason: 'no helper script path' }

  let raw = ''
  let exists = true
  try {
    raw = await readFile(configPath, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT')
      exists = false
    else
      return { status: 'skipped', configPath, reason: 'mcp.json is not readable' }
  }

  let config: McpConfigShape = { mcpServers: {} }
  if (exists) {
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return { status: 'skipped', configPath, reason: 'mcp.json is not an object' }
      config = parsed as McpConfigShape
    }
    catch {
      return { status: 'skipped', configPath, reason: 'mcp.json is not valid JSON' }
    }
  }

  const servers = config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers)
    ? config.mcpServers as Record<string, unknown>
    : {}

  if (servers[HELPER_SERVER_NAME])
    return { status: 'present', configPath }

  let backupPath: string | undefined
  if (exists) {
    backupPath = `${configPath}.bak-${Date.now()}`
    await copyFile(configPath, backupPath)
  }

  const next: McpConfigShape = {
    ...config,
    mcpServers: {
      ...servers,
      [HELPER_SERVER_NAME]: helperServerEntry(seed),
    },
  }

  await writeFile(configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return { status: 'added', configPath, backupPath }
}
