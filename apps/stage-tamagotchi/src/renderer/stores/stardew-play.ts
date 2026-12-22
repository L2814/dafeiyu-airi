import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { electronMcpCallTool } from '../../shared/eventa'

/**
 * The fast, continuous Stardew play engine.
 *
 * Instead of routing each play turn through the full chat orchestrator (reasoning model +
 * the whole growing conversation ≈ minutes per turn), this drives the `stardew-play` MCP
 * worker: a tight loop that keeps a compact rolling context and asks a fast model
 * (deepseek-flash) for the next batch of actions, executing them back-to-back. This store
 * is the renderer-side handle: it starts/stops the worker and polls its progress so the
 * stage can show she is playing and what she is doing right now.
 */
export interface StardewPlayEvent {
  seq: number
  type: string
  text: string
  at: string
  tool?: string
}

const WORKER = 'stardew-play'

function parseWorkerResult(result: { content?: Array<Record<string, unknown>>, isError?: boolean }): any {
  const text = (result.content ?? []).filter(c => c.type === 'text').map(c => String(c.text ?? '')).join('\n')
  try { return JSON.parse(text) }
  catch { return { error: text || 'empty worker result', isError: result.isError } }
}

export const useStardewPlayStore = defineStore('stardew-play', () => {
  const callMcpTool = useElectronEventaInvoke(electronMcpCallTool)

  const active = ref(false)
  const state = ref<'idle' | 'running' | 'done' | 'error' | 'stopped'>('idle')
  const turns = ref(0)
  const totalActions = ref(0)
  const currentAction = ref('')
  const lastVoice = ref('')
  const stopReason = ref('')
  const lastError = ref('')
  const startedAt = ref(0)
  let cursor = 0
  let sessionId = ''

  async function callWorker(tool: string, args: Record<string, unknown> = {}) {
    const result = await callMcpTool({ name: `${WORKER}::${tool}`, arguments: args })
    return parseWorkerResult(result as any)
  }

  async function start() {
    if (active.value)
      return { ok: true, alreadyRunning: true }
    try {
      const r = await callWorker('play')
      if (r?.error) {
        lastError.value = String(r.error)
        return { ok: false, error: lastError.value }
      }
      sessionId = r?.session ?? ''
      cursor = 0
      active.value = true
      state.value = 'running'
      turns.value = 0
      totalActions.value = 0
      currentAction.value = ''
      lastVoice.value = ''
      stopReason.value = ''
      lastError.value = ''
      startedAt.value = Date.now()
      console.info('[stardew-play] fast play session started', sessionId)
      return { ok: true, session: sessionId }
    }
    catch (error) {
      lastError.value = String(error)
      console.warn('[stardew-play] start failed:', error)
      return { ok: false, error: lastError.value }
    }
  }

  async function stop(reason = '停下') {
    try { await callWorker('stop') }
    catch (error) { console.warn('[stardew-play] stop failed:', error) }
    active.value = false
    state.value = 'stopped'
    stopReason.value = reason
    console.info('[stardew-play] fast play session stopped:', reason)
  }

  async function poll() {
    // Always reflect the worker's real state — do NOT gate on `active`. A session can
    // be (re)started outside this store (e.g. a relaunch script calling the worker
    // directly); gating on active once froze the badge on stale data while she played.
    try {
      const r = await callWorker('status', { cursor })
      if (!r || r.error)
        return
      if (r.session && r.session !== sessionId) {
        sessionId = r.session
        cursor = 0
        lastError.value = ''
        stopReason.value = ''
        startedAt.value = Date.now()
      }
      cursor = r.cursor ?? cursor
      turns.value = r.turns ?? turns.value
      totalActions.value = r.totalActions ?? totalActions.value
      for (const e of (r.events ?? []) as StardewPlayEvent[]) {
        if (e.type === 'action')
          currentAction.value = e.tool || e.text
        else if (e.type === 'voice')
          lastVoice.value = e.text
        else if (e.type === 'error')
          lastError.value = e.text
      }
      const running = r.state === 'running'
      active.value = running
      state.value = r.state || 'idle'
      if (running) {
        stopReason.value = ''
      }
      else if (r.state && r.state !== 'idle') {
        stopReason.value = r.state === 'error' ? (r.error || '出错') : (r.state === 'stopped' ? '已停止' : '玩到这里')
        console.info('[stardew-play] session ended:', r.state, 'turns', r.turns, 'actions', r.totalActions)
      }
    }
    catch (error) {
      console.warn('[stardew-play] poll failed:', error)
    }
  }

  const elapsedMinutes = computed(() => (startedAt.value ? (Date.now() - startedAt.value) / 60_000 : 0))

  return { active, state, turns, totalActions, currentAction, lastVoice, stopReason, lastError, startedAt, elapsedMinutes, start, stop, poll }
})
