<script setup lang="ts">
import type { BrainFleetSnapshot, BrainHealth, BrainSessionMeta } from '../../utils/brainClient'
import type { ConductorRole, ConductorTrack, ConductorWorkerSnapshot, TranscriptEntry } from './types'

import { useLocalStorage } from '@vueuse/core'
import { computed, nextTick, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  health: BrainHealth
  sseConnected: boolean
  sessionID: string | null
  sessions: BrainSessionMeta[]
  entries: TranscriptEntry[]
  selectedModel: string
  availableModels: string[]
  tokenStats: { input: number, output: number, cacheRead: number }
  ops: BrainFleetSnapshot
  draft: string
  busy: boolean
  teamTarget: 'engineer' | 'resident-1' | 'resident-2' | 'all'
  teamDraft: string
  teamFeedback?: string
  workers?: ConductorWorkerSnapshot[]
  conductorDispatching?: boolean
  conductorError?: string
}>()

const emit = defineEmits<{
  'update:selectedModel': [string]
  'update:draft': [string]
  'update:teamTarget': ['engineer' | 'resident-1' | 'resident-2' | 'all']
  'update:teamDraft': [string]
  'modelChange': []
  'switchSession': [string]
  'resetSession': []
  'refreshSessions': []
  'send': []
  'stop': []
  'triggerWatchdog': [{ enabled?: boolean, runNow?: boolean }]
  'dispatchTeam': []
  'dispatchConductor': [{
    role?: ConductorRole
    title: string
    goal: string
    editableScope?: string
    forbiddenScope?: string
    acceptanceCmd?: string
    track?: 'auto' | ConductorTrack
    target?: string
  }]
  'sendConductor': [{ workerId: string, message: string }]
  'abortConductor': [string]
  'refreshConductors': []
}>()

// 主人要求：历史对话收起来，主视野留给「工作窗口」；展开态与原来一致
const historyOpen = useLocalStorage('airi.opencode.historyOpen', false)
const rightRailOpen = useLocalStorage('airi.opencode.rightRailOpen', true)
const showEmptySessions = useLocalStorage('airi.opencode.showEmptySessions', false)
const expandedDshMsgIds = ref<Record<string, boolean>>({})
const conductorOpen = ref(false)
const showDispatchForm = ref(false)
const expandedWorkerId = ref<string | null>(null)
const dispatchRole = ref<ConductorRole>('implementer')
const dispatchTrack = ref<'auto' | ConductorTrack>('auto')
const dispatchTitle = ref('')
const dispatchGoal = ref('')
const dispatchScope = ref('')
const dispatchCmd = ref('')
const followupMap = ref<Record<string, string>>({})

// Safe structured filter: only hides 0-turn sessions when NOT selected and NOT running
const visibleSessions = computed(() => {
  if (showEmptySessions.value)
    return props.sessions
  return props.sessions.filter(s => s.turns > 0 || s.id === props.sessionID || (s as { pinned?: boolean }).pinned === true)
})
const hiddenEmptySessionCount = computed(() => Math.max(0, props.sessions.length - visibleSessions.value.length))

function toggleDshMsg(id: string | number) {
  const k = String(id)
  expandedDshMsgIds.value = { ...expandedDshMsgIds.value, [k]: !expandedDshMsgIds.value[k] }
}

function isDshMsgAlert(text: string): boolean {
  const cleaned = String(text || '').replace(/\b0\s*errors?\b|无异常|未发现失败|无阻塞|已修复此前/gi, '')
  return /\bfailed\b|失败|阻塞|\bblocked\b|\berror\b|异常|等待授权|需要确认|未通过/i.test(cleaned)
}

const workerList = computed(() => props.workers || [])
const runningWorkerCount = computed(() => workerList.value.filter(w => w.status === 'queued' || w.status === 'running').length)

function submitConductorDispatch() {
  const title = dispatchTitle.value.trim()
  const goal = dispatchGoal.value.trim()
  if (!title || !goal)
    return
  emit('dispatchConductor', {
    role: dispatchRole.value,
    title,
    goal,
    editableScope: dispatchScope.value.trim() || undefined,
    acceptanceCmd: dispatchCmd.value.trim() || undefined,
    track: dispatchTrack.value,
  })
  dispatchTitle.value = ''
  dispatchGoal.value = ''
  dispatchScope.value = ''
  dispatchCmd.value = ''
  showDispatchForm.value = false
  conductorOpen.value = true
}

function submitFollowup(workerId: string) {
  const text = (followupMap.value[workerId] || '').trim()
  if (!text)
    return
  emit('sendConductor', { workerId, message: text })
  followupMap.value[workerId] = ''
}

watch(
  () => workerList.value.length,
  (len, prev) => {
    if (len > 0 && prev === 0)
      conductorOpen.value = true
    if (len > 0 && !expandedWorkerId.value)
      expandedWorkerId.value = workerList.value[0].id
  },
  { immediate: true },
)

const currentSession = computed(() => props.sessions.find(s => s.id === props.sessionID))
const turnCount = computed(() => currentSession.value?.turns ?? props.entries.filter(e => e.role === 'user').length)

// 主人要求：打开工作舱就落在最近一次对话的底部
const transcriptPane = ref<HTMLElement | null>(null)

function scrollTranscriptToEnd() {
  const el = transcriptPane.value
  if (el)
    el.scrollTop = el.scrollHeight
}

onMounted(() => {
  void nextTick(scrollTranscriptToEnd)
})

watch(
  () => [props.sessionID, props.entries.length] as const,
  () => { void nextTick(scrollTranscriptToEnd) },
)
</script>

<template>
  <div data-airi-page="workspace" class="h-full min-h-0 w-full flex flex-1 overflow-hidden bg-[#f9fbfe] text-[#243b53]">
    <!-- Left Column: OpenCode Conversation Archive (collapsible, structured empty-session filter) -->
    <aside
      class="shrink-0 overflow-hidden transition-[width] duration-200 ease-out"
      :class="historyOpen ? 'w-60 border-r border-[#e1e9f4]' : 'w-0'"
    >
      <div class="h-full w-60 flex flex-col bg-white">
      <div class="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#edf2f8] px-3 py-2.5">
        <span class="text-xs text-slate-800 font-semibold">历史会话</span>
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="border border-[#d5e1f0] rounded-md px-1.5 py-0.5 text-[10px] transition"
            :class="showEmptySessions ? 'bg-[#eaf2fc] text-[#1d5fb8] font-medium' : 'bg-white text-slate-500 hover:bg-[#f0f5fa]'"
            :title="hiddenEmptySessionCount > 0 ? `已折叠 ${hiddenEmptySessionCount} 个空会话` : '切换是否显示 0 轮空会话'"
            @click="showEmptySessions = !showEmptySessions"
          >
            {{ showEmptySessions ? '隐空' : `空(${hiddenEmptySessionCount})` }}
          </button>
          <button
            class="border border-[#d5e1f0] rounded-md bg-[#f0f5fa] px-2 py-0.5 text-[10px] text-[#1d5fb8] font-medium hover:bg-[#eaf2fc]"
            @click="emit('resetSession')"
          >
            + 新建
          </button>
          <button
            class="border border-[#d5e1f0] rounded-md bg-white px-2 py-0.5 text-[10px] text-slate-600 hover:bg-[#f0f5fa]"
            @click="emit('refreshSessions')"
          >
            ↻
          </button>
        </div>
      </div>

      <div class="flex-1 overflow-y-auto p-2.5 space-y-1.5">
        <button
          v-for="s in visibleSessions"
          :key="s.id"
          class="w-full border rounded-[10px] p-2.5 text-left transition"
          :class="sessionID === s.id
            ? 'border-[#aac8f0] bg-[#eaf2fc] text-[#193152]'
            : 'border-transparent hover:bg-[#f5f8fd]'"
          @click="emit('switchSession', s.id)"
        >
          <div class="flex items-center justify-between gap-1 text-[11px] text-slate-800 font-semibold">
            <span class="truncate">{{ s.title }}</span>
            <span class="shrink-0 rounded-full bg-sky-100/70 px-1.5 text-[9px] text-sky-700">{{ s.turns }} 轮</span>
          </div>
          <p class="mt-1 truncate text-[10px] text-slate-500">
            {{ s.lastPreview || s.id.slice(0, 14) }}
          </p>
          <div class="mt-1 flex items-center justify-between text-[9px] text-slate-400">
            <span>{{ s.model }}</span>
            <span>{{ s.updatedAt.slice(5, 16).replace('T', ' ') }}</span>
          </div>
        </button>

        <div v-if="sessions.length === 0" class="border border-slate-200 rounded-xl border-dashed p-4 text-center text-[11px] text-slate-400">
          当前会话：{{ sessionID?.slice(0, 12) || '待建链' }}
        </div>
      </div>

      <div class="border-t border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-[10px] text-slate-500">
        <div>OpenCode {{ health.version || '2.3.0' }} · {{ sseConnected ? 'SSE 在线' : '重连中' }}</div>
        <div class="mt-0.5 truncate text-slate-400">
          {{ health.ws || 'C:/tmp/oc-brain/ws' }}
        </div>
      </div>
      </div>
    </aside>

    <!-- Center Column: DSH-style Clean Execution Stream -->
    <section class="min-w-0 flex flex-1 flex-col border-r border-sky-100 from-[#FFF9FC] via-[#FFFFFF] to-[#F3F8FF] bg-gradient-to-b">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-sky-100 bg-white/85 px-5 py-2.5 text-xs backdrop-blur-md">
        <div class="flex min-w-0 items-center gap-3">
          <button
            type="button"
            class="flex shrink-0 items-center gap-1.5 border rounded-full px-2.5 py-1 text-[11px] transition-colors"
            :class="historyOpen
              ? 'border-sky-300 bg-sky-50 text-sky-700'
              : 'border-slate-200 bg-white text-slate-600 hover:border-sky-200 hover:text-sky-700'"
            :title="historyOpen ? '收起历史对话' : '展开历史对话'"
            @click="historyOpen = !historyOpen"
          >
            <span class="text-[9px]" :class="historyOpen ? 'text-sky-500' : 'text-slate-400'">{{ historyOpen ? '▼' : '▶' }}</span>
            <span class="font-semibold">历史对话</span>
            <span class="text-[10px] text-slate-400">{{ sessions.length }} 段 · {{ turnCount }} 轮</span>
          </button>

          <div class="min-w-0 leading-tight">
            <div class="flex items-center gap-1.5">
              <span class="text-[13px] text-slate-800 font-semibold">工作窗口</span>
              <span
                class="border rounded-full px-2 py-0.5 text-[10px] font-medium"
                :class="busy ? 'border-pink-200 bg-pink-50 text-pink-600' : 'border-emerald-200 bg-emerald-50 text-emerald-600'"
              >
                {{ busy ? 'AIRI 干活中' : '空闲待命' }}
              </span>
              <span class="border border-sky-200/70 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700">
                {{ turnCount }} 轮
              </span>
            </div>
            <div class="mt-0.5 truncate text-[10px] text-slate-400">
              当前模型 {{ selectedModel }} · 记忆 {{ ops.memoryCount ?? 0 }} 条 · Token {{ tokenStats.input }}/{{ tokenStats.output }}
            </div>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <select
            :value="selectedModel"
            class="border border-[#d5e1f0] rounded-lg bg-white px-2.5 py-1 text-xs text-slate-700 outline-none focus:border-[#1d5fb8]"
            @change="(e) => { emit('update:selectedModel', (e.target as HTMLSelectElement).value); emit('modelChange') }"
          >
            <option v-for="m in availableModels" :key="m" :value="m">
              {{ m }}
            </option>
          </select>
          <button
            type="button"
            class="border border-[#d5e1f0] rounded-lg px-2.5 py-1 text-[11px] transition"
            :class="rightRailOpen ? 'bg-white text-slate-600 hover:bg-[#f0f5fa]' : 'bg-[#eaf2fc] text-[#1d5fb8] font-semibold'"
            @click="rightRailOpen = !rightRailOpen"
          >
            {{ rightRailOpen ? '收起总线 ›' : '展开总线 ‹' }}
          </button>
        </div>
      </div>

      <!-- Dual-Track Conductor Subsession Pool (calm white surface) -->
      <div
        data-testid="conductor-deck"
        data-airi-section="subagents"
        class="border-b border-[#e1e9f4] bg-white px-4 py-2"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            class="flex items-center gap-2 text-left text-xs text-slate-800 font-semibold"
            @click="conductorOpen = !conductorOpen"
          >
            <span class="h-2 w-2 rounded-full" :class="runningWorkerCount > 0 ? 'animate-pulse bg-sky-500' : 'bg-pink-400'" />
            <span>总指挥下属工作窗口</span>
            <span class="border border-sky-200 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700 font-medium">
              运行 {{ runningWorkerCount }} · 共 {{ workerList.length }}
            </span>
            <span class="text-[10px] text-slate-400 font-normal">
              {{ conductorOpen ? '收起 ▴' : '展开 ▾' }}
            </span>
          </button>

          <div class="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="conductor-new-btn"
              class="border border-pink-200 rounded-lg bg-pink-50 px-2.5 py-1 text-[11px] text-pink-600 font-medium transition hover:bg-pink-100"
              @click="showDispatchForm = !showDispatchForm; conductorOpen = true"
            >
              {{ showDispatchForm ? '取消新建' : '+ 派发子窗口' }}
            </button>
            <button
              type="button"
              class="border border-slate-200 rounded-lg bg-white px-2 py-1 text-[11px] text-slate-600 transition hover:bg-slate-50"
              @click="emit('refreshConductors')"
            >
              刷新
            </button>
          </div>
        </div>

        <div v-if="conductorError" class="mt-2 rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] text-rose-700">
          {{ conductorError }}
        </div>

        <!-- Structured Task Pack Builder -->
        <div
          v-if="showDispatchForm"
          data-testid="conductor-dispatch-form"
          class="mt-2.5 border border-sky-200/80 rounded-xl bg-white p-3 text-xs shadow-xs space-y-2"
        >
          <div class="flex flex-wrap items-center gap-2">
            <select
              v-model="dispatchRole"
              class="border border-slate-200 rounded-lg bg-slate-50 px-2 py-1 text-[11px] text-slate-700 outline-none focus:border-sky-300"
            >
              <option value="architect">
                架构师 (Architect)
              </option>
              <option value="implementer">
                实施员 (Implementer)
              </option>
              <option value="reviewer">
                独立审阅 (Reviewer)
              </option>
              <option value="qa">
                QA 验收 (QA)
              </option>
            </select>
            <select
              v-model="dispatchTrack"
              class="border border-slate-200 rounded-lg bg-slate-50 px-2 py-1 text-[11px] text-slate-700 outline-none focus:border-sky-300"
            >
              <option value="auto">
                轨道 1 · 内置 OpenCode 独立子窗口
              </option>
              <option value="lite">
                轨道 1b · 轻量独立工具子窗口
              </option>
              <option value="dsh-bus">
                轨道 2 · 外派 DSH 协同总线 (lead)
              </option>
            </select>
            <input
              v-model="dispatchTitle"
              data-testid="conductor-title-input"
              type="text"
              class="min-w-44 flex-1 border border-slate-200 rounded-lg bg-slate-50/80 px-2.5 py-1 text-[11px] text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
              placeholder="任务标题（如：核查 QQ 模块离线重连）"
            >
          </div>
          <textarea
            v-model="dispatchGoal"
            data-testid="conductor-goal-input"
            rows="2"
            class="w-full resize-none border border-slate-200 rounded-lg bg-slate-50/80 px-2.5 py-1.5 text-[11px] text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
            placeholder="明确目标、预期产物或限制要求（支持 9 字段任务包自动补全）"
          />
          <div class="flex flex-wrap items-center gap-2">
            <input
              v-model="dispatchScope"
              type="text"
              class="min-w-40 flex-1 border border-slate-200 rounded-lg bg-slate-50/70 px-2.5 py-1 text-[11px] text-slate-700 outline-none focus:border-sky-300"
              placeholder="可改边界（可选，例如 apps/headless-server/src/）"
            >
            <input
              v-model="dispatchCmd"
              type="text"
              class="min-w-40 flex-1 border border-slate-200 rounded-lg bg-slate-50/70 px-2.5 py-1 text-[11px] text-slate-700 outline-none focus:border-sky-300"
              placeholder="验收命令（可选，例如 vitest run）"
            >
            <button
              type="button"
              data-testid="conductor-submit-btn"
              class="rounded-lg from-pink-400 to-sky-400 bg-gradient-to-r px-3.5 py-1 text-[11px] text-white font-semibold shadow-xs transition disabled:opacity-40 hover:brightness-105"
              :disabled="conductorDispatching || !dispatchTitle.trim() || !dispatchGoal.trim()"
              @click="submitConductorDispatch"
            >
              {{ conductorDispatching ? '派发中…' : '立即派发' }}
            </button>
          </div>
        </div>

        <!-- Expandable Worker Sub-Windows Grid -->
        <div v-if="conductorOpen" class="mt-2.5 max-h-72 overflow-y-auto pr-0.5">
          <div
            v-if="workerList.length === 0"
            class="border border-sky-200/60 rounded-xl border-dashed bg-white/80 px-3 py-2 text-[11px] text-slate-500"
          >
            总指挥子窗口池已就绪：可让大肥鱼自动调派，或点击右上「+ 派发子窗口」开启独立 OpenCode / DSH 协同窗口（支持 8192+ 长输出与全工具）。
          </div>

          <div v-else class="grid grid-cols-1 gap-2 xl:grid-cols-2">
            <div
              v-for="w in workerList"
              :key="w.id"
              :data-testid="`conductor-worker-${w.id}`"
              class="border rounded-xl bg-white p-2.5 text-[11px] shadow-2xs transition"
              :class="w.status === 'running' || w.status === 'queued'
                ? 'border-sky-300/90 ring-1 ring-sky-200/70'
                : w.status === 'failed'
                  ? 'border-rose-200/90'
                  : 'border-slate-200/80'"
            >
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="rounded-md bg-pink-50 px-1.5 py-0.5 text-[10px] text-pink-600 font-semibold">
                      {{ w.roleLabel }}
                    </span>
                    <span class="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                      {{ w.track === 'dsh-bus' ? 'DSH总线' : w.track === 'opencode' ? 'OpenCode' : 'Lite' }}
                    </span>
                    <span
                      class="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                      :class="w.status === 'completed'
                        ? 'bg-emerald-50 text-emerald-700'
                        : w.status === 'running' || w.status === 'queued'
                          ? 'bg-sky-50 text-sky-700'
                          : w.status === 'failed'
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-slate-100 text-slate-500'"
                    >
                      {{ w.status === 'running' ? '执行中' : w.status === 'completed' ? '已完成' : w.status === 'failed' ? '失败' : w.status === 'aborted' ? '已中止' : '排队中' }}
                    </span>
                  </div>
                  <div class="mt-1 truncate text-slate-800 font-semibold" :title="w.title">
                    {{ w.title }}
                  </div>
                  <div v-if="w.summary && expandedWorkerId !== w.id" class="mt-0.5 truncate text-[10px] text-slate-500">
                    {{ w.summary }}
                  </div>
                </div>

                <div class="flex shrink-0 items-center gap-1">
                  <button
                    v-if="w.status === 'running' || w.status === 'queued'"
                    type="button"
                    class="border border-rose-200 rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-600 hover:bg-rose-100"
                    @click="emit('abortConductor', w.id)"
                  >
                    中止
                  </button>
                  <button
                    type="button"
                    class="border border-slate-200 rounded-md bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                    @click="expandedWorkerId = expandedWorkerId === w.id ? null : w.id"
                  >
                    {{ expandedWorkerId === w.id ? '收起' : '子窗口' }}
                  </button>
                </div>
              </div>

              <!-- Expanded Live Sub-Window Console -->
              <div v-if="expandedWorkerId === w.id" class="mt-2 border-t border-slate-100 pt-2 space-y-1.5">
                <div class="text-[10px] text-slate-500">
                  目标: {{ w.goal }}
                </div>
                <div v-if="w.tools?.length" class="flex flex-wrap gap-1">
                  <span
                    v-for="(tool, ti) in w.tools.slice(-6)"
                    :key="tool.id || ti"
                    class="border rounded px-1.5 py-0.5 text-[9px] font-mono"
                    :class="tool.status === 'running' ? 'border-sky-200 bg-sky-50 text-sky-700' : tool.status === 'error' ? 'border-rose-200 bg-rose-50 text-rose-600' : 'border-slate-200 bg-slate-50 text-slate-600'"
                  >
                    {{ tool.name }}
                  </span>
                </div>
                <div v-if="w.error" class="rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-700">
                  {{ w.error }}
                </div>
                <pre class="max-h-36 overflow-auto whitespace-pre-wrap break-words border border-slate-100 rounded-lg bg-slate-50/90 p-2 text-[10px] text-slate-700 font-mono leading-relaxed">{{ w.outputText || '（等待子窗口输出…）' }}</pre>
                <div class="flex gap-1.5">
                  <input
                    v-model="followupMap[w.id]"
                    type="text"
                    class="min-w-0 flex-1 border border-slate-200 rounded-lg bg-slate-50 px-2 py-1 text-[10px] text-slate-800 outline-none focus:border-sky-300 focus:bg-white"
                    placeholder="向该子窗口追加指令或补充条件…"
                    @keydown.enter.prevent="submitFollowup(w.id)"
                  >
                  <button
                    type="button"
                    class="rounded-lg bg-sky-500 px-2.5 py-1 text-[10px] text-white font-medium hover:bg-sky-400 disabled:opacity-40"
                    :disabled="!(followupMap[w.id] || '').trim()"
                    @click="submitFollowup(w.id)"
                  >
                    追问
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div ref="transcriptPane" class="flex-1 overflow-y-auto p-5 text-xs space-y-3">
        <div v-if="entries.length === 0" class="border border-sky-200/70 rounded-2xl border-dashed bg-white/85 p-6 text-center">
          <div class="text-[13px] text-slate-700 font-semibold">工作窗口已就绪</div>
          <p class="mt-1 text-[11px] text-slate-500">在下面输入框里向 AIRI 下达工作指令，它会在这里汇报进度。</p>
        </div>
        <div
          v-for="item in entries"
          :key="`ws-${item.id}`"
          class="border rounded-2xl p-3.5 shadow-[0_2px_10px_rgba(148,163,184,0.06)]"
          :class="item.role === 'user'
            ? 'border-sky-200/80 bg-sky-50/75'
            : item.role === 'gift'
              ? 'border-pink-200/80 bg-pink-50/75'
              : 'border-slate-200/75 bg-white'"
        >
          <div class="mb-1.5 flex items-center justify-between text-[11px] font-semibold">
            <span :class="item.role === 'user' ? 'text-sky-700' : 'text-pink-600'">
              {{ item.role === 'user' ? '我' : item.role === 'gift' ? `${item.giftEmoji} 礼物互动` : item.sender }}
            </span>
            <button
              v-if="item.reasoning"
              class="border border-slate-200 rounded-md bg-slate-50 px-2 py-0.5 text-[10px] text-slate-500 font-normal hover:bg-slate-100"
              @click="item.showReasoning = !item.showReasoning"
            >
              {{ item.showReasoning ? '收起思考' : '查看思考' }}
            </button>
          </div>

          <pre v-if="item.showReasoning && item.reasoning" class="mb-2 max-h-40 overflow-auto whitespace-pre-wrap border border-slate-100 rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-600">{{ item.reasoning }}</pre>

          <div v-if="item.tools?.length" class="mb-2 space-y-1.5">
            <div
              v-for="(t, ti) in item.tools"
              :key="t.id || ti"
              class="border border-slate-200/70 rounded-xl bg-slate-50/80 p-2 text-[11px]"
            >
              <button
                class="w-full flex items-center justify-between text-left"
                @click="t.expanded = !t.expanded"
              >
                <span class="text-slate-700 font-mono">
                  {{ t.status === 'running' ? '运行中 ·' : t.status === 'done' ? '完成 ·' : '失败 ·' }} {{ t.displayName || t.name }}
                </span>
                <span class="text-[10px] text-sky-600">{{ t.expanded ? '收起' : '详情' }}</span>
              </button>
              <div v-if="t.expanded" class="mt-2 text-[10px] text-slate-600 font-mono space-y-1">
                <pre v-if="t.args" class="max-h-28 overflow-auto whitespace-pre-wrap border border-slate-200/60 rounded bg-white p-2">{{ t.args }}</pre>
                <pre v-if="t.output" class="max-h-36 overflow-auto whitespace-pre-wrap border border-sky-100 rounded bg-sky-50/40 p-2 text-slate-700">{{ t.output }}</pre>
              </div>
            </div>
          </div>

          <div class="whitespace-pre-wrap break-words text-slate-700 leading-relaxed">
            {{ item.text }}
          </div>
        </div>
      </div>

      <div class="border-t border-sky-100 bg-white/90 px-3.5 pb-3.5 pt-2.5">
        <div class="mb-1.5 flex items-center justify-between text-[10px]">
          <span class="text-slate-600 font-semibold">向 AIRI 下达工作指令</span>
          <span class="text-slate-400">Ctrl+Enter 发送</span>
        </div>
        <div class="flex items-end gap-2">
          <textarea
            :value="draft"
            rows="2"
            class="min-w-0 flex-1 resize-none border border-slate-200 rounded-xl bg-slate-50/70 px-3.5 py-2 text-xs text-slate-800 outline-none transition focus:border-sky-300 focus:bg-white placeholder-slate-400"
            placeholder="向 AIRI 下达工作指令…（Ctrl+Enter 发送）"
            @input="emit('update:draft', ($event.target as HTMLTextAreaElement).value)"
            @keydown.ctrl.enter.prevent="emit('send')"
          />
          <button
            v-if="busy"
            class="h-10 rounded-xl bg-rose-500 px-4 text-xs text-white font-semibold"
            @click="emit('stop')"
          >
            停止
          </button>
          <button
            v-else
            class="h-10 rounded-xl from-pink-400 to-sky-400 bg-gradient-to-r px-5 text-xs text-white font-semibold shadow-sm disabled:opacity-40 hover:brightness-105"
            :disabled="!draft.trim()"
            @click="emit('send')"
          >
            执行
          </button>
        </div>
      </div>
    </section>

    <!-- Right Column: Watchdog + DSH Team Bus (collapsible with deterministic summaries) -->
    <aside v-show="rightRailOpen" class="w-72 flex shrink-0 flex-col bg-white">
      <div class="border-b border-slate-100 p-3.5">
        <div class="flex items-center justify-between text-xs text-slate-800 font-semibold">
          <span>90秒自动哨兵</span>
          <div class="flex gap-1.5">
            <button
              class="border border-slate-200 rounded-lg bg-white px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50"
              @click="emit('triggerWatchdog', { enabled: !ops.watchdog?.enabled })"
            >
              {{ ops.watchdog?.enabled ? '暂停' : '开启' }}
            </button>
            <button
              class="border border-sky-200 rounded-lg bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700 hover:bg-sky-100"
              @click="emit('triggerWatchdog', { runNow: true })"
            >
              立即巡检
            </button>
          </div>
        </div>
        <p class="mt-2 rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-600 leading-relaxed">
          {{ ops.watchdog?.summary || '内置一体化引擎运行中' }}
        </p>
      </div>

      <div class="border-b border-slate-100 p-3.5 space-y-2">
        <div class="flex items-center justify-between text-xs text-slate-800 font-semibold">
          <span>DSH 协同总线</span>
          <span class="rounded-full bg-pink-50 px-2 py-0.5 text-[10px] text-pink-600 font-normal">待处理 {{ ops.pendingJobs ?? 0 }}</span>
        </div>
        <div class="flex gap-1.5">
          <select
            :value="teamTarget"
            class="flex-1 border border-slate-200 rounded-xl bg-white px-2 py-1 text-[11px] text-slate-700 outline-none focus:border-sky-300"
            @change="emit('update:teamTarget', ($event.target as HTMLSelectElement).value as 'engineer' | 'resident-1' | 'resident-2' | 'all')"
          >
            <option value="engineer">
              DSH 主工程组
            </option>
            <option value="resident-1">
              异星工厂常驻 (HY4)
            </option>
            <option value="resident-2">
              环世界常驻 (HY4)
            </option>
            <option value="all">
              全队广播
            </option>
          </select>
          <button
            class="rounded-xl bg-sky-500 px-3 py-1 text-[11px] text-white font-semibold hover:bg-sky-400 disabled:opacity-40"
            :disabled="!teamDraft.trim()"
            @click="emit('dispatchTeam')"
          >
            派单
          </button>
        </div>
        <input
          :value="teamDraft"
          type="text"
          class="w-full border border-slate-200 rounded-xl bg-slate-50/70 px-3 py-1.5 text-[11px] text-slate-800 outline-none focus:border-sky-300 focus:bg-white placeholder-slate-400"
          placeholder="给 DSH 团队派发任务或报障…"
          @input="emit('update:teamDraft', ($event.target as HTMLInputElement).value)"
          @keydown.enter.prevent="emit('dispatchTeam')"
        >
        <div v-if="teamFeedback" class="text-[10px] text-sky-600">
          {{ teamFeedback }}
        </div>
      </div>

      <div class="flex-1 overflow-y-auto p-3 text-[11px] space-y-2">
        <div
          v-for="m in (ops.teamMessages || [])"
          :key="m.id"
          class="border rounded-[10px] bg-white p-2.5 transition"
          :class="isDshMsgAlert(m.message) ? 'border-l-[3px] border-[#d5e1f0] border-l-amber-500 bg-[#fffcf5]' : 'border-[#e1e9f4]'"
        >
          <div class="flex items-center justify-between text-[10px] text-slate-400">
            <span class="truncate text-slate-600 font-semibold">#{{ m.id }} {{ m.from }} → {{ m.to || 'all' }}</span>
            <span class="shrink-0">{{ m.ts.slice(11, 19) }}</span>
          </div>
          <p class="mt-1 break-words text-slate-600 leading-relaxed" :class="expandedDshMsgIds[String(m.id)] ? 'whitespace-pre-wrap' : 'line-clamp-2'">
            {{ m.message }}
          </p>
          <button
            v-if="(m.message || '').length > 60"
            type="button"
            class="mt-1 text-[10.5px] text-[#1d5fb8] font-medium hover:underline"
            @click="toggleDshMsg(m.id)"
          >
            {{ expandedDshMsgIds[String(m.id)] ? '收起' : '展开全文' }}
          </button>
        </div>
      </div>
    </aside>
  </div>
</template>
