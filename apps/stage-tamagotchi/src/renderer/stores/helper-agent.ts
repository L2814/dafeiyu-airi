import type { PresenceBubbleState } from '@proj-airi/stage-shared'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { useEmotionContractStore } from '@proj-airi/stage-ui/stores/modules/emotion-contract'
import { useHelperCapabilityStore } from '@proj-airi/stage-ui/stores/modules/helper-capability'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { electronMcpCallTool } from '../../shared/eventa'

/**
 * Delegated helper-agent bridge (OpenAmika-style "paper doll" worker).
 *
 * The heavy lifting runs in a separate MCP stdio process (`helper-agent.mjs`)
 * that drives a bounded DeepSeek loop. This store only asks for jobs, polls
 * their state, and exposes a reactive surface the on-stage doll reacts to.
 * Nothing here runs a model itself — it talks to the worker over MCP.
 */

export type HelperJobState = 'running' | 'waiting' | 'done' | 'error' | 'stopped'

/** The doll's mood, derived from the most recent job state (OpenAmika motion map). */
export type DollMood = 'idle' | 'think' | 'talk' | 'happy' | 'worried' | 'surprise'

export interface HelperEvent {
  seq: number
  type: string
  text?: string
  tool?: string
  at?: string
}

export interface HelperJob {
  id: string
  task: string
  state: HelperJobState
  cursor: number
  events: HelperEvent[]
  result?: string
  error?: string
  pending?: { kind: string, text: string } | null
  usage?: { prompt_tokens?: number, completion_tokens?: number }
}

const SERVER = 'helper-agent'
const POLL_MS = 2500

function parseToolText(result: any): any {
  // MCP tools return their payload as a JSON string inside content[0].text.
  try {
    const text = result?.content?.[0]?.text
    if (typeof text === 'string')
      return JSON.parse(text)
  }
  catch { /* fall through */ }
  return result?.structuredContent ?? result ?? {}
}

export const useHelperAgentStore = defineStore('helper-agent', () => {
  const callMcpTool = useElectronEventaInvoke(electronMcpCallTool)

  const jobs = ref<Record<string, HelperJob>>({})
  const serverAvailable = ref(false)
  const serverDetail = ref('')
  /** The job the doll is currently embodying (most recent active, else last finished). */
  const focusJobId = ref<string | null>(null)
  /** A short-lived "talking" pulse when a fresh dialogue line lands. */
  const talkPulse = ref(0)

  let pollTimer: ReturnType<typeof setInterval> | undefined
  let talkTimer: ReturnType<typeof setTimeout> | undefined

  async function callHelper(tool: string, args: Record<string, unknown> = {}) {
    const raw = await callMcpTool({ name: `${SERVER}::${tool}`, arguments: args })
    if (raw?.isError)
      throw new Error(parseToolText(raw)?.error ?? `helper-agent ${tool} failed`)
    return parseToolText(raw)
  }

  async function checkHealth() {
    try {
      const h = await callHelper('health')
      serverAvailable.value = !!h?.ok
      serverDetail.value = h?.detail ?? ''
    }
    catch {
      serverAvailable.value = false
      serverDetail.value = 'unreachable'
    }
    // Mirror availability into the conversation layer so a chat turn knows it may
    // delegate (the capability block rides at the prompt tail, not the cached head).
    useHelperCapabilityStore().set({ available: serverAvailable.value, detail: serverDetail.value })
    return serverAvailable.value
  }

  const focusJob = computed<HelperJob | null>(() => {
    const id = focusJobId.value
    return id ? jobs.value[id] ?? null : null
  })

  const dollMood = computed<DollMood>(() => {
    const job = focusJob.value
    if (!job)
      return 'idle'
    if (talkPulse.value > 0 && (job.state === 'running' || job.state === 'waiting'))
      return 'talk'
    switch (job.state) {
      case 'running': return 'think'
      case 'waiting': return 'surprise'
      case 'done': return 'happy'
      case 'error': return 'worried'
      default: return 'idle'
    }
  })

  /** Drives the Live2D thinking-dots bubble: a turn is running while the job is active. */
  const bubble = computed<PresenceBubbleState>(() => {
    const job = focusJob.value
    const thinking = !!job && (job.state === 'running' || job.state === 'waiting')
    return { thinking, unreadCount: 0 }
  })

  /** The dialogue line for the doll's own text bubble (latest spoken event, not internal steps). */
  const bubbleText = computed<string>(() => {
    const job = focusJob.value
    return job?.events?.filter(e => e.text && e.type !== 'started' && e.type !== 'sent').at(-1)?.text ?? ''
  })

  function pulseTalk() {
    talkPulse.value += 1
    if (talkTimer)
      clearTimeout(talkTimer)
    talkTimer = setTimeout(() => { talkPulse.value = 0 }, 1800)
  }

  function applyStatus(job: HelperJob, status: any) {
    const prevState = job.state
    job.state = status.state ?? job.state
    job.result = status.result ?? job.result
    job.error = status.error ?? job.error
    job.pending = status.pending ?? null
    job.usage = status.usage ?? job.usage
    // The emotion contract: a job finishing is a small win or a small setback for
    // her, felt once on the transition (not on every poll while it stays done).
    if (job.state !== prevState) {
      if (job.state === 'done')
        useEmotionContractStore().apply('task_done')
      else if (job.state === 'error')
        useEmotionContractStore().apply('task_fail')
    }
    const incoming: HelperEvent[] = Array.isArray(status.events) ? status.events : []
    if (incoming.length) {
      job.events.push(...incoming)
      job.cursor += incoming.length
      // A fresh result/question/progress line is "dialogue" → the doll speaks.
      if (incoming.some(e => e.text && (e.type === 'result' || e.type === 'question' || e.type === 'progress')))
        pulseTalk()
    }
  }

  async function pollJob(id: string) {
    const job = jobs.value[id]
    if (!job || job.state === 'done' || job.state === 'error' || job.state === 'stopped')
      return
    try {
      const status = await callHelper('status', { job: id, cursor: job.cursor })
      applyStatus(job, status)
    }
    catch {
      // A transient poll failure should not kill the job; try again next tick.
    }
  }

  function ensurePolling() {
    if (pollTimer)
      return
    pollTimer = setInterval(() => {
      const active = Object.values(jobs.value).filter(j => j.state === 'running' || j.state === 'waiting')
      if (active.length === 0) {
        if (pollTimer) {
          clearInterval(pollTimer)
          pollTimer = undefined
        }
        return
      }
      for (const job of active)
        void pollJob(job.id)
    }, POLL_MS)
  }

  /** Delegate a task to the helper agent. Returns the new job id. */
  async function delegate(task: string, context?: string) {
    const res = await callHelper('ask', context ? { task, context } : { task })
    const id = res.job as string
    jobs.value[id] = {
      id,
      task,
      state: (res.state as HelperJobState) ?? 'running',
      cursor: 0,
      events: [],
    }
    focusJobId.value = id
    ensurePolling()
    void pollJob(id)
    return id
  }

  async function answer(id: string, text: string) {
    await callHelper('answer', { job: id, text })
    const job = jobs.value[id]
    if (job)
      job.state = 'running'
    ensurePolling()
  }

  async function stop(id: string) {
    await callHelper('stop', { job: id })
    const job = jobs.value[id]
    if (job)
      job.state = 'stopped'
  }

  function dispose() {
    if (pollTimer)
      clearInterval(pollTimer)
    if (talkTimer)
      clearTimeout(talkTimer)
    pollTimer = undefined
    talkTimer = undefined
  }

  return {
    jobs,
    serverAvailable,
    serverDetail,
    focusJobId,
    focusJob,
    dollMood,
    bubble,
    bubbleText,
    checkHealth,
    delegate,
    answer,
    stop,
    dispose,
  }
})
