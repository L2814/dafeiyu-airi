import { describe, expect, it } from 'vitest'
import { QQ_CORE_TOOL_NAMES, queryQqToolCatalog, selectActiveQqTools } from './qq-tool-catalog'

const SAMPLE_TOOLS = [
  { type: 'function', function: { name: 'qq_send_message', description: '发送消息', parameters: { type: 'object', properties: { text: {} } } } },
  { type: 'function', function: { name: 'qq_stay_silent', description: '静默不回', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'qq_tool_index', description: '查工具目录', parameters: { type: 'object', properties: { query: {} } } } },
  { type: 'function', function: { name: 'smarthome_list_devices', description: '列出智能家居设备', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'smarthome_control', description: '控制小米家电开关', parameters: { type: 'object', properties: { device_id: {} } } } },
  { type: 'function', function: { name: 'okm_run_project', description: '拉起原神或星铁代肝脚本', parameters: { type: 'object', properties: { project: {} } } } },
  { type: 'function', function: { name: 'web_search', description: '联网搜索攻略信息', parameters: { type: 'object', properties: { query: {} } } } },
  { type: 'function', function: { name: 'qq_manage_blacklist', description: '管理QQ屏蔽黑名单', parameters: { type: 'object', properties: { action: {}, userId: {} } } } },
]

describe('qq-tool-catalog', () => {
  it('filters active tools down to minimal core plus unlocked tools', () => {
    expect(QQ_CORE_TOOL_NAMES.has('qq_send_message')).toBe(true)
    expect(QQ_CORE_TOOL_NAMES.has('qq_tool_index')).toBe(true)

    const initial = selectActiveQqTools(SAMPLE_TOOLS)
    expect(initial.map(t => t.function.name)).toEqual(['qq_send_message', 'qq_stay_silent', 'qq_tool_index'])

    const unlocked = selectActiveQqTools(SAMPLE_TOOLS, ['web_search', 'smarthome_control'])
    expect(unlocked.map(t => t.function.name)).toEqual([
      'qq_send_message',
      'qq_stay_silent',
      'qq_tool_index',
      'smarthome_control',
      'web_search',
    ])
  })

  it('matches aliases cleanly and attaches domain safety notes on demand', () => {
    const home = queryQqToolCatalog(SAMPLE_TOOLS, { query: '家居' })
    expect(home.ok).toBe(true)
    expect(home.matchedNames).toContain('smarthome_list_devices')
    expect(home.matchedNames).toContain('smarthome_control')
    expect(Array.isArray(home.usageNotes)).toBe(true)
    expect((home.usageNotes as string[])[0]).toContain('智能家居')

    const web = queryQqToolCatalog(SAMPLE_TOOLS, { query: '攻略' })
    expect(web.matchedNames).toContain('web_search')

    const bl = queryQqToolCatalog(SAMPLE_TOOLS, { query: '黑名单' })
    expect(bl.matchedNames).toContain('qq_manage_blacklist')
  })
})
