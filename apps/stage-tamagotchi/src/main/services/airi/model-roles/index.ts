import type { AgentModelRole, AgentModelRoleBinding, AgentModelRoleMap } from '../../../../shared/eventa'

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { app } from 'electron'

import { electronModelRolesList, electronModelRolesSet } from '../../../../shared/eventa'

/**
 * Role bindings live in one small JSON file so every consumer (QQ service, game
 * executor, memory extraction) reads the same source instead of its own env var.
 *
 * The file is intentionally dumb: it stores what the owner picked. Consumers
 * decide when to trust it, and each one keeps its own fallback for a missing role.
 */
const ROLES_VERSION = 1

const ROLE_IDS: AgentModelRole[] = ['surface', 'deep', 'reflection', 'memoryWrite', 'ops']

interface RolesFile {
  version: number
  roles: AgentModelRoleMap
}

function rolesPath(): string {
  return join(app.getPath('userData'), 'model-roles.json')
}

function emptyRoles(): RolesFile {
  return { version: ROLES_VERSION, roles: {} }
}

function readRoles(): RolesFile {
  try {
    const raw = readFileSync(rolesPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<RolesFile>
    const roles: AgentModelRoleMap = {}
    for (const id of ROLE_IDS) {
      const entry = parsed.roles?.[id]
      if (entry && typeof entry.model === 'string' && entry.model.length > 0)
        roles[id] = entry
    }
    return { version: ROLES_VERSION, roles }
  }
  catch {
    // A missing or broken file must never break a consumer that reads roles.
    return emptyRoles()
  }
}

function writeRoles(file: RolesFile) {
  const path = rolesPath()
  mkdirSync(app.getPath('userData'), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function normalizeBinding(input: unknown): AgentModelRoleBinding | null {
  if (!input || typeof input !== 'object')
    return null
  const raw = input as Record<string, unknown>
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!model)
    return null
  const binding: AgentModelRoleBinding = { model }
  if (typeof raw.provider === 'string' && raw.provider.trim())
    binding.provider = raw.provider.trim()
  if (raw.applyToQQ === true)
    binding.applyToQQ = true
  if (raw.applyToExecutor === true)
    binding.applyToExecutor = true
  return binding
}

/**
 * Model the owner bound to one executor role, but only when the executor is opted in.
 * `ops` drives the turn executor and `deep` drives the daily planner.
 * Returns an empty string when the file is missing, broken, or not opted in, so the
 * caller keeps whatever model `mcp.json` configures.
 */
export function executorRoleModel(role: 'ops' | 'deep' = 'ops'): string {
  const binding = readRoles().roles[role]
  if (!binding || binding.applyToExecutor !== true)
    return ''
  return binding.model
}

export interface ModelRolesServiceOptions {
  context: Parameters<typeof defineInvokeHandler>[0]
}

/**
 * Registers the model role RPC. The QQ service and the game executor read
 * `model-roles.json` directly, so this file is the single point of truth.
 */
export function createModelRolesService(options: ModelRolesServiceOptions) {
  defineInvokeHandler(options.context, electronModelRolesList, () => ({ roles: readRoles().roles }))

  defineInvokeHandler(options.context, electronModelRolesSet, (payload) => {
    const role = payload?.role
    if (!role || !ROLE_IDS.includes(role))
      throw new Error(`unknown model role: ${String(role)}`)
    const file = readRoles()
    if (payload?.binding == null) {
      delete file.roles[role]
    }
    else {
      const binding = normalizeBinding(payload.binding)
      if (!binding)
        throw new Error('model role needs a non-empty model id')
      file.roles[role] = binding
    }
    writeRoles(file)
    return { roles: file.roles }
  })

  if (!existsSync(rolesPath()))
    writeRoles(emptyRoles())
}
