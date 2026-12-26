/**
 * Stage B Step 7 — Shared deterministic Planning & Authorization policy (pure JS, zero side effects).
 *
 * Keeps Headless lite tool visibility strictly bounded (no privilege expansion)
 * and matches Companion QQ's P0-1/P0-2/P0-3 authorization rules for parity testing.
 */
import { buildAuthorizationDenial, validateAgentDecision } from './contracts.mjs'

/**
 * Tools restricted strictly to the owner's private chat (never exposed or runnable in
 * non-owner private chats or any group chat, even when `turnRole === 'owner'`).
 */
export const OWNER_PRIVATE_HIDDEN_TOOLS = Object.freeze([
  'engineer_pending',
  'tasks_list',
  'qq_read_engineer',
  'qq_report_to_engineer',
  'reminder_add',
  'reminder_list',
  'reminder_cancel',
  'ask_owner',
  'desktop_notify',
  'qq_list_groups',
  'qq_allow_group',
  'qq_manage_blacklist',
  'qq_get_unread',
  'qq_mark_read',
])

const OWNER_PRIVATE_HIDDEN_SET = new Set(OWNER_PRIVATE_HIDDEN_TOOLS)
const OWNER_PRIVATE_PREFIXES = ['smarthome_', 'okm_', 'cwagent_']

export function isOwnerPrivateToolName(toolName) {
  const name = String(toolName ?? '')
  if (OWNER_PRIVATE_HIDDEN_SET.has(name))
    return true
  return OWNER_PRIVATE_PREFIXES.some(prefix => name.startsWith(prefix))
}

/**
 * Deterministic authorization matching Companion QQ's Stage A security rules.
 * Accepts `{ tool, convo, ownerId, turnRole, risk?, allowWrite? }`.
 */
export function authorizeAgentToolCall(req) {
  const tool = String(req?.tool ?? '').trim()
  const convo = req?.convo || { key: '', type: 'group', id: 0 }
  const ownerId = Number(req?.ownerId ?? 0)
  const turnRole = req?.turnRole === 'owner' ? 'owner' : 'member'
  const isOwnerPrivate = convo.type === 'private' && ownerId > 0 && Number(convo.id) === ownerId

  if (req?.risk === 'danger' && req?.allowWrite === false) {
    return buildAuthorizationDenial('allowWrite_false', '当前策略不允许高风险写入操作')
  }

  if (!tool) {
    return buildAuthorizationDenial('not_owner', '缺少工具名')
  }

  if (isOwnerPrivate) {
    return { allowed: true }
  }

  if (OWNER_PRIVATE_PREFIXES.some(prefix => tool.startsWith(prefix))) {
    return buildAuthorizationDenial('not_owner', '该设备/脚本控制工具仅限主人私聊使用。')
  }

  if (OWNER_PRIVATE_HIDDEN_SET.has(tool)) {
    return buildAuthorizationDenial('owner-private-tool', '这类信息只在主人的私聊里可见，这里不能用。')
  }

  if (turnRole !== 'owner' && tool.startsWith('farm_')) {
    return buildAuthorizationDenial('group_member_restricted', '农场控制仅限主人使用。')
  }

  return { allowed: true }
}

/**
 * Deterministic Headless lite planning step:
 * returns a validated `AgentDecision` (`toolMode: 'auto'`) whose `tools` list matches the
 * existing channel allowlist + unlocked tools (never expands privileges).
 */
export function planLiteToolDecision({
  activeModel,
  candidates,
  availableTools = [],
  baseAllowed = new Set(),
  unlocked = new Set(),
  allowAllTools = false,
  maxSteps = 8,
}) {
  const visibleTools = allowAllTools
    ? availableTools
    : availableTools.filter(t => baseAllowed.has(t.name) || unlocked.has(t.name))
  const names = visibleTools.map(t => String(t?.name ?? '')).filter(Boolean)
  const modelActive = String(activeModel || 'headless-lite').trim() || 'headless-lite'
  const decision = {
    model: {
      active: modelActive,
      candidates: Array.isArray(candidates) && candidates.length ? candidates : [modelActive],
    },
    toolMode: names.length > 0 ? 'auto' : 'none',
    tools: names,
    maxSteps: names.length > 0 ? Math.max(1, Number(maxSteps) || 8) : 0,
  }
  const check = validateAgentDecision(decision)
  if (!check.ok) {
    throw new Error(`planLiteToolDecision: invalid decision (${check.error})`)
  }
  return { decision, visibleTools }
}

/**
 * Enforce that a Headless lite tool call is actually inside the planned tool set
 * (`baseAllowed ∪ unlocked`, unless `allowAllTools === true`).
 */
export function authorizeLitePlannedTool(toolName, allowedNames, allowAllTools = false) {
  if (allowAllTools)
    return { allowed: true }
  const name = String(toolName ?? '').trim()
  if (name && allowedNames instanceof Set && allowedNames.has(name))
    return { allowed: true }
  return buildAuthorizationDenial('group_member_restricted', `工具 ${name || '(empty)'} 未在当前会话允许或解锁列表内`)
}
