import type { QqBridgeAttention } from '../../shared/eventa/qq-bridge'

import { QQ_BRIDGE_ATTENTION_CHANNEL } from '../../shared/eventa/qq-bridge'

/**
 * Lets a new QQ message reach the companion without the human asking.
 *
 * The main process decides that a message is worth attention (unread grew, it is
 * not the companion's own, the owner is not answering in that conversation) and
 * shows an OS notification when the app is in the background. This side only
 * runs a turn when somebody is actually looking at the window: a companion that
 * talks to an empty room burns tokens and speaks to nobody.
 *
 * The turn is a notice, not a user message: the model sees where it came from
 * and is told not to reply in the group on its own — sending still needs the
 * confirmation dialog.
 */
/**
 * Read the tail of a conversation through the typed IPC the QQ panel already uses. Kept next to the
 * composer because it exists only to answer "would a person speak here?".
 */
async function recentOf(key: string, qqBridgeGetRecent: unknown) {
  const [{ createContext }, { defineInvoke }] = await Promise.all([
    import('@moeru/eventa/adapters/electron/renderer'),
    import('@moeru/eventa'),
  ])
  const context = createContext((window as unknown as { electron: { ipcRenderer: unknown } }).electron.ipcRenderer as never)
  // `createContext` hands back the scope plus its context; the invoker needs the inner one.
  const invoke = defineInvoke(context.context as never, qqBridgeGetRecent as never) as never as (input: { key: string, limit?: number }) => Promise<{ messages?: unknown[] } | undefined>
  return invoke({ key, limit: 15 })
}

interface AttentionBridge {
  on: (channel: string, listener: (event: unknown, payload: QqBridgeAttention) => void) => unknown
  removeListener: (channel: string, listener: (event: unknown, payload: QqBridgeAttention) => void) => unknown
}

export function useQqAttention() {
  const handled = new Set<string>()
  const ipc = (window as unknown as { electron?: { ipcRenderer?: AttentionBridge } }).electron?.ipcRenderer
  if (!ipc)
    return { stop: () => {} }

  const listener = (_event: unknown, body: QqBridgeAttention) => {
    if (!body)
      return
    if (document.visibilityState !== 'visible' || !document.hasFocus()) {
      // The main process already showed a desktop notification for this one.
      console.info('[qq-attention] held back: nobody is looking at the window')
      return
    }

    // The same message can arrive twice if a poll overlaps a reconnect.
    const id = `${body.key}@${body.at}:${body.count}`
    if (handled.has(id))
      return
    handled.add(id)
    if (handled.size > 200)
      handled.clear()

    void (async () => {
      try {
        const [{ useChatStore }, { useChatSessionStore }] = await Promise.all([
          import('@proj-airi/stage-ui/stores/chat'),
          import('@proj-airi/stage-ui/stores/chat/session-store'),
        ])
        const chat = useChatStore()
        const sessions = useChatSessionStore()
        const sessionId = sessions.activeSessionId
        if (!sessionId || chat.sending)
          return

        // Is this her moment? The turn machine upstream already said *why* she noticed; this asks the
        // harder question — whether a person would say anything at all. It needs the recent lines, so
        // it costs one read-only round trip, and it degrades to the plain notice when the bridge is
        // unreachable.
        let verdict: Awaited<ReturnType<typeof import('@proj-airi/stage-ui/stores/modules/group-presence')['judgePresence']>> | undefined
        try {
          const [{ judgePresence }, { qqBridgeGetRecent }] = await Promise.all([
            import('@proj-airi/stage-ui/stores/modules/group-presence'),
            import('../../shared/eventa/qq-bridge'),
          ])
          const { useAiriCardStore } = await import('@proj-airi/stage-ui/stores/modules/airi-card')
          const card = useAiriCardStore().activeCard
          const recent = await Promise.race([
            recentOf(body.key, qqBridgeGetRecent),
            new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 2500)),
          ])
          if (recent?.messages?.length) {
            verdict = judgePresence({
              messages: recent.messages as never,
              myNames: [card?.name ?? '', '伊喵'].filter(Boolean) as string[],
              now: Date.now(),
            })
            console.info('[qq-attention] presence:', verdict.reason, '—', verdict.note)
          }
        }
        catch (error) {
          console.warn('[qq-attention] could not judge the moment, using the plain notice:', error)
        }

        // No spoken opener here: a QQ line is the group talking, not the owner at the desk. The reply
        // goes back to QQ as text (the turn is marked a scene, so the desktop stays quiet). Speaking an
        // opener aloud would read the group's conversation into the room, which is exactly what the
        // owner asked to stop. The notice below still triggers the deep reply.
        const { composeAttentionNotice } = await import('@proj-airi/stage-ui/stores/modules/group-presence')
        console.info('[qq-attention] raising a notice:', body.key)
        await chat.notifyConversation(sessionId, {
          source: 'qq',
          text: composeAttentionNotice(body, verdict),
        })
      }
      catch (error) {
        console.warn('[qq-attention] failed to raise the notice:', error)
      }
    })()
  }

  ipc.on(QQ_BRIDGE_ATTENTION_CHANNEL, listener)

  return {
    stop: () => ipc.removeListener(QQ_BRIDGE_ATTENTION_CHANNEL, listener),
  }
}
