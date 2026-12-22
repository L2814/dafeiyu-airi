const DISCONNECT_RETRY_SAFE_TOOLS = new Set([
  'get_state',
  'get_guide',
  'get_board',
  'get_farm_layout',
  'get_monsters',
  'plan_sprinkler_grid',
  'item_index',
  'list_chests',
  'queue_status',
  'goals_list',
])

const WORLD_NOT_READY = /未就绪|标题画面|请先.*存档|没有进入存档|进入存档/

export function uniqueModelCandidates(primary, fallbacks) {
  return [...new Set([primary, ...fallbacks].map(value => String(value || '').trim()).filter(Boolean))]
}

export function hasLayoutPermit(gate) {
  return gate?.approved === true
    && typeof gate.planId === 'string'
    && gate.planId.trim().length > 0
    && Number.isInteger(gate.revision)
    && gate.revision >= 0
    // 审批必须绑定存档：没有 saveId 的旧审批一律不认（mod 侧同样 fail-closed）
    && typeof gate.saveId === 'string'
    && gate.saveId.trim().length > 0
}

export function isLayoutMutation(toolName) {
  return toolName === 'farm_work' || [
    'build', 'build_plot', 'place_item', 'clear_area', 'clear_zone', 'clear_farm', 'prepare_field',
    'place_sprinklers', 'recycle_sprinklers',
    'move_machine', 'rearrange_machines', 'pave_rect', 'pave_path', 'queue_add',
  ].includes(toolName)
}

export function canRetryAfterDisconnect(toolName) {
  return DISCONNECT_RETRY_SAFE_TOOLS.has(toolName)
}

export function worldReadyAction(result) {
  if (!result || result.isError) return 'failed'
  const text = String(result.text || '')
  if (WORLD_NOT_READY.test(text)) return 'owner-action-required'
  return text ? 'ready' : 'failed'
}
