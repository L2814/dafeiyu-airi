import type { Tool } from '@xsai/shared-chat'

import { useLlmToolsStore } from '@proj-airi/stage-ui/stores/ai/chat-llm/tools'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

function executableTool(name: string): Tool {
  return {
    type: 'function',
    function: {
      name,
      parameters: { type: 'object', properties: {} },
    },
    execute: vi.fn(),
  }
}

vi.mock('./builtin/image-journal', () => ({
  imageJournalTools: vi.fn(async () => [executableTool('image_journal')]),
}))
vi.mock('./builtin/weather', () => ({
  weatherTools: vi.fn(async () => [executableTool('get_weather')]),
}))
vi.mock('./builtin/widgets', () => ({
  widgetsTools: vi.fn(async () => [executableTool('stage_widgets')]),
}))

// The companion tools (QQ, screen, camera) are wired into the same registry. They are mocked empty
// here so this test keeps describing the upstream five and does not have to know their names.
vi.mock('./builtin/qq-bridge', () => ({
  qqBridgeTools: vi.fn(async () => []),
}))
vi.mock('./builtin/screen-look', () => ({
  screenLookTools: vi.fn(async () => []),
}))
vi.mock('./builtin/camera-look', () => ({
  cameraLookTools: vi.fn(async () => []),
}))
// One tool, so the registry test can prove the snapshot is registered and stays behind explicit
// selection instead of quietly joining the always-on set.
vi.mock('./builtin/desktop-snapshot', () => ({
  desktopSnapshotTools: vi.fn(async () => [{
    type: 'function',
    function: { name: 'desktop_snapshot', description: 'look at the desktop', parameters: { type: 'object', properties: {} } },
  }]),
}))
// Stardew's launch tool is deliberately default-on (the whole point of "say a sentence and she
// plays"), so it is mocked empty here to keep this test describing the opt-in upstream set. Its
// default-on behaviour and the requestTools wiring are covered live and in selection.browser.test.ts.
vi.mock('./builtin/stardew', () => ({
  STARDEW_LAUNCH_TOOL_NAME: 'stardew_launch',
  STARDEW_STOP_TOOL_NAME: 'stardew_stop',
  stardewTools: vi.fn(async () => []),
}))

describe('useTamagotchiBuiltinToolsStore', async () => {
  const { useTamagotchiBuiltinToolsStore } = await import('./built-in')

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('registers built-in executors as request-selected tools', async () => {
    const toolsStore = useLlmToolsStore()

    await useTamagotchiBuiltinToolsStore().refresh()

    expect(toolsStore.activeTools.map(tool => tool.function.name)).toEqual(['get_weather'])
    expect(toolsStore.tools.map(tool => ({
      id: tool.id,
      defaultActive: tool.defaultActive,
    }))).toEqual([
      { id: 'tamagotchi:image_journal', defaultActive: false },
      { id: 'tamagotchi:stage_widgets', defaultActive: false },
      { id: 'tamagotchi:get_weather', defaultActive: true },
      { id: 'tamagotchi:computer_use', defaultActive: false },
      { id: 'tamagotchi:computer_use_read_image', defaultActive: false },
      { id: 'tamagotchi:desktop_snapshot', defaultActive: false },
    ])
    expect(toolsStore.tools.filter(tool => tool.requiresExplicitSelection).map(tool => tool.function.name)).toEqual(['computer_use', 'computer_use_read_image', 'desktop_snapshot'])
    expect(toolsStore.getToolsByNames('get_weather')[0]?.function.name).toBe('get_weather')
  })
})
