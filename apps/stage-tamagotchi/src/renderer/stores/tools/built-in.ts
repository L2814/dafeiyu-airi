import type { ExecutableTool } from '@proj-airi/stage-ui/stores/ai/chat-llm/tools'
import type { ChatToolReference } from '@proj-airi/stage-ui/types/chat'

import { useLlmToolsStore } from '@proj-airi/stage-ui/stores/ai/chat-llm/tools'
import { TOOL_ICONS } from '@proj-airi/stage-ui/tools/icons'
import { defineStore } from 'pinia'

import { cameraLookTools } from './builtin/camera-look'
import { computerUseTools } from './builtin/computer-use'
import { desktopSnapshotTools } from './builtin/desktop-snapshot'
import { imageJournalTools } from './builtin/image-journal'
import { qqBridgeTools } from './builtin/qq-bridge'
import { screenLookTools } from './builtin/screen-look'
import { STARDEW_LAUNCH_TOOL_NAME, STARDEW_STOP_TOOL_NAME, stardewTools } from './builtin/stardew'
import { weatherTools } from './builtin/weather'
import { widgetsTools } from './builtin/widgets'

/**
 * Screen Q&A needs no opt-in toggle: every capture asks the human through a native dialog first.
 * QQ reads are read-only projections of the local bridge.
 */
export const companionToolReferences = [
  { name: 'screen_look' },
  { name: 'camera_look' },
  { name: 'qq_list_conversations' },
  { name: 'qq_get_recent_messages' },
  { name: 'qq_send_message' },
  { name: 'qq_speak' },
] satisfies ChatToolReference[]

export const computerUseToolReferences = [
  { name: 'computer_use' },
  { name: 'computer_use_read_image' },
] satisfies ChatToolReference[]

/**
 * A snapshot lists the titles of every visible window, which is as private as the screen. Like
 * `computer_use`, the tool stays off until the user picks it.
 */
export const desktopSnapshotToolReferences = [
  { name: 'desktop_snapshot' },
] satisfies ChatToolReference[]

export const widgetToolReferences = [
  { name: 'stage_widgets' },
  { name: 'get_weather' },
] satisfies ChatToolReference[]

export const artistryToolReferences = [
  { name: 'image_journal' },
  ...widgetToolReferences,
] satisfies ChatToolReference[]

/**
 * Stardew Valley rides along on every turn so "say a sentence and she plays" needs no
 * tools-panel opt-in: the launch tool starts the game the owner installed, and the MCP
 * proxy (list/call) is how she reaches the in-game tools once the mod's server is up.
 * The proxy is generic — the capability prompt and the clerk keep her from double-dispatching.
 */
export const stardewToolReferences = [
  { name: STARDEW_LAUNCH_TOOL_NAME },
  { name: STARDEW_STOP_TOOL_NAME },
  { name: 'builtIn_mcpListTools' },
  { name: 'builtIn_mcpCallTool' },
] satisfies ChatToolReference[]

export const useTamagotchiBuiltinToolsStore = defineStore('tamagotchi-builtin-tools', () => {
  const llmToolsStore = useLlmToolsStore()
  const toolIdPrefix = 'tamagotchi:'

  function registeredToolIds() {
    return llmToolsStore.tools
      .filter(tool => tool.id.startsWith(toolIdPrefix))
      .map(tool => tool.id)
  }

  async function refresh() {
    // Each module declares one icon that the chat shows on every call of its tools.
    const groups = await Promise.all([
      imageJournalTools().then(tools => ({ tools, icon: TOOL_ICONS.imageJournal })),
      qqBridgeTools().then(tools => ({ tools, icon: TOOL_ICONS.widgets })),
      screenLookTools().then(tools => ({ tools, icon: TOOL_ICONS.widgets })),
      cameraLookTools().then(tools => ({ tools, icon: TOOL_ICONS.widgets })),
      widgetsTools().then(tools => ({ tools, icon: TOOL_ICONS.widgets })),
      weatherTools().then(tools => ({ tools, icon: TOOL_ICONS.weather })),
      computerUseTools().then(tools => ({ tools, icon: TOOL_ICONS.computerUse })),
      desktopSnapshotTools().then(tools => ({ tools, icon: TOOL_ICONS.computerUse })),
      stardewTools().then(tools => ({ tools, icon: TOOL_ICONS.widgets })),
    ])

    llmToolsStore.removeToolsByIds(...registeredToolIds())
    llmToolsStore.addTools(...groups.flatMap(({ tools, icon }) => tools.map(tool => ({
      ...tool,
      icon,
      // Launching the game the owner installed is safe and is the whole point of "say a
      // sentence and she plays", so the launch tool is on by default; the play tools ride
      // the MCP proxy (already active once connected). Everything else stays opt-in.
      defaultActive: tool.function.name === STARDEW_LAUNCH_TOOL_NAME || tool.function.name === STARDEW_STOP_TOOL_NAME || tool.function.name === 'get_weather',
      requiresExplicitSelection: [...computerUseToolReferences, ...desktopSnapshotToolReferences, { name: 'qq_list_conversations' }, { name: 'qq_get_recent_messages' }].some(reference => reference.name === tool.function.name),
      id: `${toolIdPrefix}${tool.function.name}`,
    } satisfies ExecutableTool))))
  }

  return { refresh }
}, {
  synced: {
    actions: ['refresh'],
    state: false,
  },
})
