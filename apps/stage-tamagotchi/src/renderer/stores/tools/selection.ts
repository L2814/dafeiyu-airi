import type { ChatToolReference } from '@proj-airi/stage-ui/types/chat'

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { artistryToolReferences, companionToolReferences, computerUseToolReferences, stardewToolReferences } from './built-in'

/**
 * The tools that the user grants to new chat turns.
 *
 * The chat window composer owns the control. Turns from other sources read the same choice: the main window sends
 * spoken turns with {@link requestTools}, so a wake word reaches the same tools as typed text.
 *
 * Replicated rather than persisted. The control is in the chat window and spoken turns start in the main window,
 * so the value has to cross windows. A restart returns to the default, as the composer did before.
 */
export const useToolSelectionStore = defineStore('tamagotchi-tool-selection', () => {
  const computerUseEnabled = ref(true)

  /** Tool references of a new turn. Retries and tool reruns build their own lists from {@link computerUseEnabled}. */
  // The companion's own tools ride along: without them the model cannot look at the screen, the
  // camera, or QQ at all. Screen and camera each ask the owner through a native dialog first, so
  // being in the list is not the same as being allowed.
  const requestTools = computed<ChatToolReference[]>(() => computerUseEnabled.value
    ? [...artistryToolReferences, ...companionToolReferences, ...stardewToolReferences, ...computerUseToolReferences]
    : [...artistryToolReferences, ...companionToolReferences, ...stardewToolReferences])

  return { computerUseEnabled, requestTools }
}, {
  synced: {
    state: true,
  },
})
