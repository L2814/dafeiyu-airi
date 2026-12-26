<script setup lang="ts">
import type { BrainQqMessage, BrainQqSession } from '../../utils/brainClient'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'

import { electronOpenCodeQqQuiet } from '../../../shared/eventa'
import { brainApi } from '../../utils/brainClient'

const invokeQqQuiet = useElectronEventaInvoke(electronOpenCodeQqQuiet)
const quietEnabled = ref(true)
const quietDetail = ref<string>()
const onebotInfo = ref<{ httpUrl: string, wsUrl: string, selfId: number, mode?: string, wsConnected?: boolean }>({
  httpUrl: '',
  wsUrl: '',
  selfId: 0,
})
const sessions = ref<BrainQqSession[]>([])
const activeConvo = ref<string>('')
const messages = ref<BrainQqMessage[]>([])
const selfAvatar = ref('')
const failedImageUrls = ref<Record<string, true>>({})
const draft = ref('')
const sending = ref(false)
const loading = ref(false)
const sessionsLoading = ref(false)
const feedback = ref<string>()
const msgContainer = ref<HTMLDivElement>()
const stickToBottom = ref(true)
const pendingNewCount = ref(0)
let loadedConvo = ''
let lastLoadedKey = ''
let pollTimer: ReturnType<typeof setInterval> | undefined

interface ReadMark {
  tsMs: number
  count: number
}
interface ReadState {
  initialized: boolean
  marks: Record<string, ReadMark>
}
const READ_STATE_KEY = 'airi:qq-read-state:v1'
const readState = ref<ReadState>(loadReadState())

function loadReadState(): ReadState {
  try {
    const raw = localStorage.getItem(READ_STATE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && parsed.marks && typeof parsed.marks === 'object') {
        return {
          initialized: Boolean(parsed.initialized),
          marks: parsed.marks,
        }
      }
    }
  }
  catch {}
  return { initialized: false, marks: {} }
}

function saveReadState() {
  try {
    localStorage.setItem(READ_STATE_KEY, JSON.stringify(readState.value))
  }
  catch {}
}

function markRead(convo: string, tsMs: number, count?: number) {
  if (!convo)
    return
  const prev = readState.value.marks[convo]
  const nextTs = Math.max(prev?.tsMs || 0, tsMs || 0)
  const nextCount = typeof count === 'number' ? count : (prev?.count || 0)
  if (prev && prev.tsMs === nextTs && prev.count === nextCount && readState.value.initialized)
    return
  readState.value = {
    initialized: true,
    marks: {
      ...readState.value.marks,
      [convo]: { tsMs: nextTs, count: nextCount },
    },
  }
  saveReadState()
}

function markSessionRead(s: BrainQqSession, minTsMs = 0) {
  markRead(s.convo, Math.max(Number(s.lastTsMs) || 0, minTsMs), Number(s.count) || 0)
}

function unreadLabelOf(s: BrainQqSession): string {
  if (!readState.value.initialized)
    return ''
  const total = Number(s.count) || 0
  const lastTs = Number(s.lastTsMs) || 0
  if (total <= 0 || lastTs <= 0)
    return ''
  const mark = readState.value.marks[s.convo]
  if (!mark)
    return total > 99 ? '99+' : String(total)
  if (lastTs <= mark.tsMs)
    return ''
  const delta = total - mark.count
  if (delta <= 0)
    return '新'
  return delta > 99 ? '99+' : String(delta)
}

function msgFingerprint(m: BrainQqMessage): string {
  return `${Number(m.tsMs) || 0}|${m.userId || 0}|${m.text || ''}`
}

function listFingerprint(list: BrainQqMessage[]): string {
  const last = list[list.length - 1]
  return `${list.length}:${last ? msgFingerprint(last) : ''}`
}

function countNewMessages(prev: BrainQqMessage[], next: BrainQqMessage[]): number {
  if (!next.length)
    return 0
  if (!prev.length)
    return next.length
  const anchor = msgFingerprint(prev[prev.length - 1])
  for (let i = next.length - 1; i >= 0; i--) {
    if (msgFingerprint(next[i]) === anchor)
      return next.length - 1 - i
  }
  const prevLastTs = Number(prev[prev.length - 1].tsMs) || 0
  const newer = next.filter(m => (Number(m.tsMs) || 0) > prevLastTs).length
  return newer > 0 ? newer : Math.max(1, next.length - prev.length)
}

function isNearBottom(threshold = 80): boolean {
  const el = msgContainer.value
  if (!el)
    return true
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold
}

function onMsgScroll() {
  const near = isNearBottom()
  stickToBottom.value = near
  if (near && pendingNewCount.value > 0) {
    pendingNewCount.value = 0
    const s = sessions.value.find(item => item.convo === activeConvo.value)
    if (s)
      markSessionRead(s, Number(messages.value[messages.value.length - 1]?.tsMs) || 0)
  }
}

function jumpToBottom() {
  pendingNewCount.value = 0
  stickToBottom.value = true
  const s = sessions.value.find(item => item.convo === activeConvo.value)
  if (s)
    markSessionRead(s, Number(messages.value[messages.value.length - 1]?.tsMs) || 0)
  scrollBottom()
}

/** bug2：brain 的 ts 是 UTC ISO。以前直接 slice 会显示 UTC（14:xx），必须显式按上海时区格式化。 */
const qqTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  hourCycle: 'h23',
})

function formatTime(m: BrainQqMessage): string {
  const ms = Number(m.tsMs) || Date.parse(String(m.ts || ''))
  if (!Number.isFinite(ms) || ms <= 0)
    return ''
  return qqTimeFmt.format(new Date(ms))
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function scrollBottom() {
  void nextTick(() => {
    if (msgContainer.value) {
      msgContainer.value.scrollTop = msgContainer.value.scrollHeight
      stickToBottom.value = true
    }
  })
}

async function loadSessions() {
  // bug3：首次打开时 brain 可能刚起/正忙，失败不能留空白。
  // 立即拉一次；失败或结果为空时自动重试 2 次（间隔 800ms），期间显示加载占位。
  sessionsLoading.value = true
  try {
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        const res = await brainApi.qqSessions()
        // 首次启用已读水位时，把历史累计消息数全部作为已读基线，避免把旧总数 648/118/0 当未读。
        if (!readState.value.initialized && res.sessions.length > 0) {
          const marks: Record<string, ReadMark> = {}
          for (const s of res.sessions) {
            marks[s.convo] = {
              tsMs: Number(s.lastTsMs) || 0,
              count: Number(s.count) || 0,
            }
          }
          readState.value = { initialized: true, marks }
          saveReadState()
        }
        else if (readState.value.initialized) {
          // 历史日志发生裁剪时同步下调基线，防止 count 回落后卡死。
          let changed = false
          const nextMarks = { ...readState.value.marks }
          for (const s of res.sessions) {
            const mark = nextMarks[s.convo]
            const total = Number(s.count) || 0
            const lastTs = Number(s.lastTsMs) || 0
            if (mark && lastTs <= mark.tsMs && total < mark.count) {
              nextMarks[s.convo] = { tsMs: mark.tsMs, count: total }
              changed = true
            }
          }
          if (changed) {
            readState.value = { initialized: true, marks: nextMarks }
            saveReadState()
          }
        }
        sessions.value = res.sessions
        onebotInfo.value = {
          httpUrl: res.httpUrl || res.status?.httpUrl || '',
          wsUrl: res.wsUrl || res.status?.wsUrl || '',
          selfId: res.selfId || 0,
          mode: res.status?.mode,
          wsConnected: res.status?.wsConnected,
        }
        if (typeof res.quietAll === 'boolean')
          quietEnabled.value = res.quietAll
        if (res.selfId)
          selfAvatar.value = 'https://q.qlogo.cn/headimg_dl?dst_uin=' + res.selfId + '&spec=100'
        if (!activeConvo.value && res.sessions.length > 0)
          activeConvo.value = res.sessions[0].convo
        // 当前会话若停留在底部，新消息自动视为已读。
        if (activeConvo.value && stickToBottom.value) {
          const cur = res.sessions.find(item => item.convo === activeConvo.value)
          if (cur)
            markSessionRead(cur)
        }
        if (!res.sessions.length && attempt < 2) {
          await sleep(800)
          continue
        }
        feedback.value = undefined
        return
      }
      catch (err) {
        feedback.value = errorMessageFrom(err) ?? '读取 QQ 会话失败'
        if (attempt < 2) {
          await sleep(800)
          continue
        }
      }
    }
  }
  finally {
    sessionsLoading.value = false
  }
}

async function loadMessages(opts: { forceScroll?: boolean, silent?: boolean } = {}) {
  const { forceScroll = false, silent = false } = opts
  const requestedConvo = activeConvo.value
  if (!requestedConvo)
    return
  if (!silent || messages.value.length === 0)
    loading.value = true
  try {
    const res = await brainApi.qqMessages(requestedConvo, 90)
    if (activeConvo.value !== requestedConvo)
      return
    const nextList = res.messages || []
    const sameConvo = loadedConvo === requestedConvo
    const nextKey = listFingerprint(nextList)
    if (sameConvo && nextKey === lastLoadedKey && !forceScroll)
      return

    const shouldStick = forceScroll || !sameConvo || isNearBottom()
    const addedCount = sameConvo ? countNewMessages(messages.value, nextList) : 0
    messages.value = nextList
    loadedConvo = requestedConvo
    lastLoadedKey = nextKey

    if (shouldStick) {
      pendingNewCount.value = 0
      scrollBottom()
      const cur = sessions.value.find(item => item.convo === requestedConvo)
      const lastMsgTs = Number(nextList[nextList.length - 1]?.tsMs) || 0
      if (cur)
        markSessionRead(cur, lastMsgTs)
      else if (lastMsgTs > 0)
        markRead(requestedConvo, lastMsgTs)
    }
    else if (addedCount > 0) {
      stickToBottom.value = false
      pendingNewCount.value += addedCount
    }
  }
  catch {}
  finally {
    loading.value = false
  }
}

async function selectConvo(convo: string) {
  feedback.value = undefined
  pendingNewCount.value = 0
  stickToBottom.value = true
  const s = sessions.value.find(item => item.convo === convo)
  if (s)
    markSessionRead(s)
  if (activeConvo.value === convo) {
    await loadMessages({ forceScroll: true })
    return
  }
  activeConvo.value = convo
}

async function sendQq() {
  const text = draft.value.trim()
  if (!text || !activeConvo.value || sending.value)
    return
  sending.value = true
  feedback.value = undefined
  try {
    const res = await brainApi.qqSend(activeConvo.value, text)
    if (res.ok) {
      draft.value = ''
      await Promise.all([loadMessages({ forceScroll: true }), loadSessions()])
    }
    else {
      feedback.value = res.error || '发送失败，请确认 OneBot 服务已连接并配置'
    }
  }
  catch (err) {
    feedback.value = errorMessageFrom(err) ?? 'OneBot 发送失败'
  }
  finally {
    sending.value = false
  }
}

watch(activeConvo, (convo) => {
  if (!convo)
    return
  pendingNewCount.value = 0
  stickToBottom.value = true
  const s = sessions.value.find(item => item.convo === convo)
  if (s)
    markSessionRead(s)
  void loadMessages({ forceScroll: true })
})

async function toggleQuietMode() {
  const next = !quietEnabled.value
  try {
    const res = await invokeQqQuiet({ enabled: next })
    quietEnabled.value = res.enabled
    quietDetail.value = res.detail
    return
  }
  catch {}
  try {
    const res = await brainApi.qqQuiet(next)
    quietEnabled.value = res.enabled
    quietDetail.value = res.detail
  }
  catch {}
}

onMounted(async () => {
  try {
    const q = await invokeQqQuiet(undefined)
    quietEnabled.value = q.enabled
    quietDetail.value = q.detail
  }
  catch {
    try {
      const q = await brainApi.qqQuiet()
      quietEnabled.value = q.enabled
      quietDetail.value = q.detail
    }
    catch {}
  }
  await loadSessions()
  pollTimer = setInterval(() => {
    void loadSessions()
    void loadMessages({ silent: true })
  }, 8000)
})

onScopeDispose(() => {
  if (pollTimer)
    clearInterval(pollTimer)
})

function avatarOf(m: BrainQqMessage): string {
  if (m.avatar)
    return m.avatar
  if (m.isSelf)
    return selfAvatar.value
  return m.userId ? `https://q.qlogo.cn/headimg_dl?dst_uin=${m.userId}&spec=100` : ''
}

// Older rows baked the quoted text into the body as
// `（对方在回复 X 的这条：「…」）`; lift it into the quote box so history looks
// the same as newly recorded messages.
function quoteOf(m: BrainQqMessage): string {
  if (m.quote)
    return m.quote
  const hit = String(m.text || '').match(/^（对方在回复 (.+?) 的这条：「([\s\S]*?)」）\n?/)
  if (!hit)
    return ''
  return `${hit[1]}：${hit[2].replace(/^\[引用\]/, '').trim()}`.slice(0, 200)
}

const IMAGE_PLACEHOLDER_RE = /\[(?:图片\d*|表情|动画表情|动图表情|闪照)\]/g
const IMAGE_DESC_RE = /\[图片\d*内容\][：:\s]*[^\n]*/g

function onImageError(src: string, event: Event) {
  const el = event.target as HTMLImageElement | null
  if (el)
    el.style.display = 'none'
  if (src && !failedImageUrls.value[src])
    failedImageUrls.value = { ...failedImageUrls.value, [src]: true }
}

function hasVisibleImage(m: BrainQqMessage): boolean {
  return Boolean(m.images?.some(src => src && !failedImageUrls.value[src]))
}

function bubbleText(m: BrainQqMessage): string {
  let raw = String(m.text || '')
  raw = raw.replace(/^（对方在回复 (.+?) 的这条：「[\s\S]*?」）\n?/, '')
  raw = raw
    .split('\n')
    .filter(line => !/^\s*(\[引用\]|｜引用|\[引用\])/.test(line))
    .join('\n')
  if (!hasVisibleImage(m))
    return raw.trim()
  // Image is already visible: strip placeholder tokens and injected image descriptions,
  // keeping only real accompanying chat text if the sender wrote any.
  const caption = raw
    .replace(IMAGE_DESC_RE, '')
    .replace(IMAGE_PLACEHOLDER_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
  return caption.length > 80 ? `${caption.slice(0, 80)}…` : caption
}
</script>

<template>
  <div data-airi-page="qq" class="h-full min-h-0 w-full flex flex-1 overflow-hidden bg-[#F7FAFF] text-slate-800">
    <!-- Left Frosted Conversation List -->
    <aside class="w-72 flex shrink-0 flex-col border-r border-sky-100 bg-white/90">
      <div class="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <span class="text-xs text-slate-800 font-semibold">QQ 会话列表 ({{ sessions.length }})</span>
        <button
          class="border border-slate-200 rounded-full bg-white px-2.5 py-0.5 text-[11px] text-slate-600 transition hover:border-sky-300 hover:text-sky-600"
          @click="loadSessions"
        >
          刷新
        </button>
      </div>
      <div class="flex-1 overflow-y-auto p-2.5 space-y-1.5">
        <button
          v-for="s in sessions"
          :key="s.convo"
          class="w-full border rounded-xl p-2.5 text-left transition"
          :class="activeConvo === s.convo
            ? 'border-sky-200 bg-gradient-to-r from-pink-50/90 to-sky-50/90 shadow-xs'
            : 'border-transparent bg-transparent hover:bg-slate-50'"
          @click="selectConvo(s.convo)"
        >
          <div class="flex items-center gap-2">
            <img
              v-if="s.avatar"
              :src="s.avatar"
              class="h-8 w-8 shrink-0 border border-white rounded-lg object-cover shadow-sm"
              referrerpolicy="no-referrer"
              @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
            >
            <div v-else class="h-8 w-8 shrink-0 border border-white rounded-lg bg-slate-100" />
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-1">
                <span class="truncate text-xs text-slate-800 font-semibold">
                  {{ s.type === 'group' ? '群 · ' : '' }}{{ s.name || s.title }}
                </span>
                <span
                  v-if="unreadLabelOf(s)"
                  data-testid="qq-unread-badge"
                  class="shrink-0 rounded-full bg-[#1d5fb8] px-1.5 py-0.5 text-[9px] text-white font-semibold leading-none"
                >{{ unreadLabelOf(s) }}</span>
              </div>
              <p class="mt-0.5 truncate text-[10px] text-slate-400">
                {{ s.type === 'group' ? s.id : '' }}
              </p>
            </div>
          </div>
          <p class="mt-1 truncate text-[11px] text-slate-500">
            {{ s.lastText }}
          </p>
        </button>
        <div v-if="sessionsLoading && sessions.length === 0" class="py-8 text-center text-[11px] text-slate-400">
          正在加载 QQ 会话…
        </div>
        <div v-else-if="sessions.length === 0" class="py-8 text-center text-[11px] text-slate-400">
          没有 QQ 会话，点右上角刷新重试
        </div>
      </div>
    </aside>

    <!-- Right Message Timeline -->
    <section class="min-w-0 flex flex-1 flex-col from-[#FFF9FC] via-[#FFFFFF] to-[#F3F8FF] bg-gradient-to-b">
      <div class="flex items-center justify-between border-b border-sky-100 bg-white/85 px-5 py-3 backdrop-blur-md">
        <div>
          <div class="text-xs text-slate-800 font-semibold">
            {{ sessions.find(s => s.convo === activeConvo)?.title || activeConvo || '请选择 QQ 会话' }}
          </div>
          <div class="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
            <span>OneBot11 实时通道 · 发送消息与统一长期记忆同步</span>
            <span
              class="rounded-full px-1.5 py-0.5 text-[9px] font-medium"
              :class="onebotInfo.httpUrl
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-700'"
            >
              {{ onebotInfo.httpUrl ? `OneBot 就绪${onebotInfo.selfId ? ` (${onebotInfo.selfId})` : ''}` : '未配置 OneBot（可在百宝箱填入）' }}
            </span>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button
            class="border rounded-full px-3 py-1 text-[11px] font-medium transition"
            :class="quietEnabled
              ? 'border-pink-200 bg-pink-50 text-pink-700'
              : 'border-sky-200 bg-sky-50 text-sky-700'"
            :title="quietDetail || '切换群聊免打扰状态'"
            @click="void toggleQuietMode()"
          >
            {{ quietEnabled ? '群免打扰：开' : '群自动接梗：开' }}
          </button>
          <button
            class="border border-slate-200 rounded-full bg-white px-3 py-1 text-[11px] text-slate-600 hover:border-sky-300 hover:text-sky-600"
            @click="loadMessages({ silent: false })"
          >
            同步消息
          </button>
        </div>
      </div>

      <div class="relative min-h-0 flex flex-1 flex-col">
      <div
        ref="msgContainer"
        data-testid="qq-msg-container"
        class="flex-1 overflow-y-auto p-5 text-xs space-y-3"
        @scroll="onMsgScroll"
      >
        <div v-if="loading && messages.length === 0" class="py-10 text-center text-slate-400">
          正在拉取聊天记录…
        </div>
        <div v-else-if="messages.length === 0" class="py-10 text-center text-slate-400">
          该会话暂无历史消息记录，在下方发送第一条消息吧。
        </div>
        <div
          v-for="(m, idx) in messages"
          :key="`${m.tsMs}-${idx}`"
          class="flex items-start gap-2"
          :class="m.isSelf ? 'flex-row-reverse justify-start' : 'justify-start'"
        >
          <img
            v-if="avatarOf(m)"
            :src="avatarOf(m)"
            class="mt-1 h-7 w-7 shrink-0 border border-white rounded-full object-cover shadow-sm"
            referrerpolicy="no-referrer"
            @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
          >
          <div v-else class="mt-1 h-7 w-7 shrink-0 rounded-full bg-slate-100" />
          <div
            class="max-w-[72%] border rounded-2xl px-3.5 py-2.5 leading-relaxed shadow-[0_2px_8px_rgba(148,163,184,0.08)]"
            :class="m.isSelf
              ? 'border-sky-200 bg-gradient-to-br from-sky-500 to-sky-400 text-white'
              : 'border-pink-100 bg-white text-slate-800'"
          >
            <div class="mb-0.5 flex items-center gap-2 text-[10px]" :class="m.isSelf ? 'text-sky-50/90' : 'text-slate-400'">
              <span class="font-semibold">{{ m.nick }}</span>
              <span>{{ formatTime(m) }}</span>
            </div>
            <div
              v-if="m.quote"
              class="mb-1.5 border-l-2 rounded-r-md px-2 py-1 text-[10px] leading-snug"
              :class="m.isSelf ? 'border-white/50 bg-white/15 text-sky-50/90' : 'border-slate-300 bg-slate-50 text-slate-500'"
            >
              {{ m.quote }}
            </div>
            <div
              v-if="hasVisibleImage(m)"
              class="flex flex-wrap gap-1.5"
              :class="bubbleText(m) ? 'mb-1.5' : ''"
            >
              <img
                v-for="(src, imgIdx) in m.images"
                :key="imgIdx"
                :src="src"
                class="max-h-52 max-w-[220px] border border-white/60 rounded-lg object-cover"
                referrerpolicy="no-referrer"
                @error="onImageError(src, $event)"
              >
            </div>
            <div v-if="bubbleText(m)" class="whitespace-pre-wrap break-words">
              {{ bubbleText(m) }}
            </div>
          </div>
        </div>
      </div>
      <button
        v-if="pendingNewCount > 0"
        type="button"
        data-testid="qq-new-msg-pill"
        class="absolute bottom-3 right-5 z-10 flex items-center gap-1 border border-[#cfe0f7] rounded-full bg-[#1d5fb8] px-3 py-1.5 text-[11px] text-white font-medium shadow-[0_6px_16px_rgba(29,95,184,0.28)] transition hover:bg-[#174fa0]"
        @click="jumpToBottom"
      >
        <span>↓</span>
        <span>{{ pendingNewCount }} 条新消息</span>
      </button>
      </div>

      <div v-if="feedback" class="border-t border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-700">
        {{ feedback }}
      </div>

      <div class="flex items-center gap-2 border-t border-sky-100 bg-white/90 p-3.5">
        <input
          v-model="draft"
          type="text"
          class="h-10 min-w-0 flex-1 border border-slate-200 rounded-xl bg-slate-50/70 px-3.5 text-xs text-slate-800 outline-none transition focus:border-sky-300 focus:bg-white placeholder-slate-400"
          placeholder="以大肥鱼小姐身份回复当前 QQ 会话 (Enter 发送)…"
          @keydown.enter.prevent="sendQq"
        >
        <button
          class="h-10 shrink-0 rounded-xl from-pink-400 to-sky-400 bg-gradient-to-r px-5 text-xs text-white font-semibold shadow-sm transition disabled:opacity-40 hover:brightness-105"
          :disabled="!draft.trim() || sending || !activeConvo"
          @click="sendQq"
        >
          {{ sending ? '发送中…' : '发送到 QQ' }}
        </button>
      </div>
    </section>
  </div>
</template>
