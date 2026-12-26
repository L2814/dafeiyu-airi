<script setup lang="ts">
import { createLive2D, Live2DScene } from '@proj-airi/stage-ui-live2d'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createLive2DPerformanceController } from './lib/live2d-performance'
import {
  abortChat,
  fetchSessions,
  fetchState,
  getCompanionBrainUrl,
  newSession,
  renameSession,
  sendChat,
  subscribeEvents,
  useSession,
  type BrainEvent,
  type ChatMessage,
  type SessionMeta,
} from './lib/brain'
import {
  fetchQqMessages,
  fetchQqSessions,
  sendQqMessage,
  type QqMessage,
  type QqSession,
} from './lib/qq'
import {
  mouthLevel,
  setVoiceVolume,
  speak,
  speaking,
  stopSpeaking,
  transcribe,
  voiceError,
  voicePhase,
  voiceProgress,
  voiceVolume,
} from './lib/voice'

const modelSrc = 'models/deepseek-chan/大肥鱼.model3.json'
const live2d = createLive2D()
const live2dPerformer = createLive2DPerformanceController(live2d)
let lastPerformedQqMsgId = ''

type Tab = 'chat' | 'qq'

const tab = ref<Tab>('chat')

// ---- chat ----
const sessions = ref<SessionMeta[]>([])
const sessionID = ref<string | null>(null)
const model = ref('')
const messages = ref<ChatMessage[]>([])
const draft = ref('')
const streaming = ref(false)
const busy = ref(false)
const error = ref('')
const transcript = ref<HTMLElement | null>(null)

// Voice is opt-in: a companion that starts talking at full volume the first
// time it is launched is a bug, not a feature.
const voiceOn = ref(localStorage.getItem('companion/voice') === 'on')
const compactMode = ref(localStorage.getItem('companion/compact-mode') === 'on')
const statusOpen = ref(false)
const healthSnap = ref<{ brainOk: boolean | null, ttsOk: boolean | null, checkedAt: string }>({ brainOk: null, ttsOk: null, checkedAt: '' })
const copiedId = ref('')
const lastSpokenText = ref('')
const chatInput = ref<HTMLTextAreaElement | null>(null)
const recording = ref(false)
const micHint = ref('')

const companionStatus = computed(() => {
  if (recording.value) return { label: '正在听你说话', tone: 'listen' }
  if (voicePhase.value === 'synthesizing') return { label: '准备开口…', tone: 'voice' }
  if (speaking.value) return { label: '正在说话', tone: 'voice' }
  if (streaming.value) return { label: '让我想想…', tone: 'think' }
  if (voicePhase.value === 'error') return { label: '声音暂时出了点问题', tone: 'warn' }
  return { label: '在陪你', tone: 'idle' }
})

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const voiceProgressLabel = computed(() => {
  const cur = voiceProgress.value.currentSec
  const dur = voiceProgress.value.durationSec
  return dur > 0 ? `${fmtSec(cur)} / ${fmtSec(dur)}` : fmtSec(cur)
})

function toggleCompactMode() {
  compactMode.value = !compactMode.value
  try {
    localStorage.setItem('companion/compact-mode', compactMode.value ? 'on' : 'off')
  }
  catch {}
}

async function refreshHealthPopover() {
  const base = getCompanionBrainUrl()
  const nowStr = qqTimeFmt.format(new Date())
  const [brainOk, ttsOk] = await Promise.all([
    fetch(`${base}/health`, { signal: AbortSignal.timeout(2500) }).then(r => r.ok).catch(() => false),
    fetch(`${base}/tts/status`, { signal: AbortSignal.timeout(2500) }).then(r => r.ok).catch(() => false),
  ])
  healthSnap.value = { brainOk, ttsOk, checkedAt: nowStr }
}

function toggleStatusPopover() {
  statusOpen.value = !statusOpen.value
  if (statusOpen.value) void refreshHealthPopover()
}

async function readMessageAloud(text: string) {
  const clean = text.trim()
  if (!clean) return
  lastSpokenText.value = clean
  error.value = ''
  try {
    await speak(clean)
  }
  catch (err) {
    error.value = `语音失败：${String(err)}`
    live2dPerformer.onSpeakingChange(false)
  }
}

async function copyMessage(message: ChatMessage) {
  try {
    await navigator.clipboard.writeText(message.text)
    copiedId.value = message.id
    window.setTimeout(() => {
      if (copiedId.value === message.id) copiedId.value = ''
    }, 1500)
  }
  catch {}
}

function quoteMessage(message: ChatMessage) {
  const snippet = message.text.replace(/\s+/g, ' ').trim().slice(0, 120)
  draft.value = `「${snippet}」\n${draft.value}`
  void nextTick(() => chatInput.value?.focus())
}

function onVolumeInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value)
  setVoiceVolume(val / 100)
}

// ---- QQ ----
const qqSessions = ref<QqSession[]>([])
const qqConvo = ref('')
const qqMessages = ref<QqMessage[]>([])
const qqDraft = ref('')
const qqError = ref('')
const qqSending = ref(false)
const qqLoading = ref(false)
const qqThread = ref<HTMLElement | null>(null)

/** bug2：brain 的 ts 是 UTC ISO。显式用上海时区格式化，避免 UI 显示 UTC 的 14:xx。 */
const qqTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  hourCycle: 'h23',
})

function formatQqTime(message: QqMessage): string {
  const ms = Number(message.tsMs) || Date.parse(message.ts)
  if (!Number.isFinite(ms) || ms <= 0)
    return ''
  return qqTimeFmt.format(new Date(ms))
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

let recorder: MediaRecorder | null = null
let chunks: Blob[] = []
let disposeEvents: (() => void) | null = null
let qqTimer: number | null = null

const title = computed(() => sessions.value.find(s => s.id === sessionID.value)?.title || '新会话')
const canSend = computed(() => draft.value.trim().length > 0 && !streaming.value && !busy.value)
const qqTitle = computed(() => qqSessions.value.find(s => s.convo === qqConvo.value)?.title || 'QQ')
const canSendQq = computed(() => qqDraft.value.trim().length > 0 && !qqSending.value)

function scrollToEnd() {
  const el = transcript.value
  if (el)
    el.scrollTop = el.scrollHeight
}

function scrollQqToEnd() {
  const el = qqThread.value
  if (el)
    el.scrollTop = el.scrollHeight
}

function appendAssistantDelta(text: string) {
  const last = messages.value[messages.value.length - 1]
  if (last && last.role === 'assistant' && last.id.startsWith('live-'))
    last.text += text
  else
    messages.value.push({ id: `live-${Date.now()}`, role: 'assistant', text })
  void nextTick(scrollToEnd)
}

function lastAssistantText(): string {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const m = messages.value[i]
    if (m.role === 'assistant' && m.text.trim())
      return m.text
  }
  return ''
}

function onEvent(event: BrainEvent) {
  switch (event.type) {
    case 'text':
      streaming.value = true
      appendAssistantDelta(event.text ?? '')
      break
    case 'status':
      streaming.value = true
      error.value = event.text ?? ''
      break
    case 'error':
      error.value = event.message ?? '出错了'
      streaming.value = false
      break
    case 'done': {
      streaming.value = false
      if (event.model)
        model.value = event.model
      void refreshState()
      const reply = lastAssistantText()
      if (reply)
        void live2dPerformer.performReply(reply, voiceOn.value)
      if (voiceOn.value && reply) {
        lastSpokenText.value = reply
        void speak(reply).catch((err) => {
          error.value = `语音失败：${String(err)}`
          live2dPerformer.onSpeakingChange(false)
        })
      }
      break
    }
  }
}

async function refreshState(retry = true) {
  if (!sessionID.value)
    return
  try {
    const state = await fetchState(sessionID.value)
    messages.value = state.messages
    if (state.model)
      model.value = state.model
    if (state.sessionReset) {
      // Keep the rebound id: otherwise the next refresh 404s again and spawns
      // another empty session, losing one more session per refresh.
      if (state.sessionID)
        sessionID.value = state.sessionID
      connectEvents()
      error.value = '会话已重置：大脑进程重启过，之前的对话上下文已丢失（旧会话 ID 已失效）'
    }
    void nextTick(scrollToEnd)
  }
  catch (err) {
    const message = String(err)
    // A session from an earlier brain process is gone after a restart: start a
    // fresh one instead of leaving the panel stuck on an error.
    if (retry && message.includes('500')) {
      try {
        sessionID.value = await newSession('大肥鱼 OpenCode')
        messages.value = []
        connectEvents()
        await loadSessions()
        return
      }
      catch {}
    }
    error.value = message
  }
}

function connectEvents() {
  disposeEvents?.()
  disposeEvents = subscribeEvents(onEvent, sessionID.value)
}

async function loadSessions() {
  try {
    const data = await fetchSessions()
    sessions.value = data.sessions
    sessionID.value = data.currentSession ?? data.sessions[0]?.id ?? null
    connectEvents()
    await refreshState()
  }
  catch (err) {
    error.value = `大脑未连接：${String(err)}`
  }
}

async function pickSession(id: string) {
  sessionID.value = id
  busy.value = true
  try {
    await useSession(id)
    connectEvents()
    await refreshState()
  }
  finally {
    busy.value = false
  }
}

async function startSession() {
  busy.value = true
  try {
    const id = await newSession('大肥鱼 OpenCode')
    sessionID.value = id
    messages.value = []
    connectEvents()
    await loadSessions()
  }
  finally {
    busy.value = false
  }
}

async function send() {
  const text = draft.value.trim()
  if (!text || streaming.value || busy.value)
    return
  draft.value = ''
  const first = messages.value.length === 0
  messages.value.push({ id: `local-${Date.now()}`, role: 'user', text })
  void nextTick(scrollToEnd)
  streaming.value = true
  if (first && sessionID.value)
    void nameSession(text)
  try {
    await sendChat(text)
  }
  catch (err) {
    error.value = String(err)
    streaming.value = false
  }
}

async function nameSession(text: string) {
  const id = sessionID.value
  if (!id)
    return
  const title = text.replace(/\s+/g, ' ').slice(0, 18)
  try {
    await renameSession(id, title)
    const item = sessions.value.find(s => s.id === id)
    if (item)
      item.title = title
    else
      sessions.value.unshift({ id, title })
  }
  catch {}
}

async function stop() {
  stopSpeaking()
  try {
    await abortChat()
  }
  catch {}
  streaming.value = false
}

function toggleVoice() {
  voiceOn.value = !voiceOn.value
  localStorage.setItem('companion/voice', voiceOn.value ? 'on' : 'off')
  if (!voiceOn.value)
    stopSpeaking()
}

async function toggleMic() {
  if (recording.value) {
    recorder?.stop()
    return
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    chunks = []
    recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' })
    recorder.ondataavailable = e => e.data.size && chunks.push(e.data)
    recorder.onstop = async () => {
      recording.value = false
      stream.getTracks().forEach(t => t.stop())
      if (!chunks.length) {
        micHint.value = '没录到声音'
        return
      }
      micHint.value = '识别中…'
      try {
        const text = await transcribe(new Blob(chunks, { type: 'audio/webm' }))
        if (text) {
          draft.value = text
          micHint.value = ''
        }
        else { micHint.value = '没听清' }
      }
      catch (err) {
        micHint.value = String(err).slice(0, 80)
      }
    }
    recorder.start()
    recording.value = true
    micHint.value = '录音中，再点一次结束'
  }
  catch (err) {
    micHint.value = `麦克风不可用：${String(err).slice(0, 60)}`
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void send()
  }
}

// ---- QQ actions ----

async function loadQqSessions() {
  // bug3：首次打开 QQ 栏时 brain 可能刚启动/正忙，不能失败一次就留空白。
  // 立即拉一次；失败或结果为空时自动重试 2 次（间隔 800ms），期间显示加载占位。
  qqLoading.value = true
  try {
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        const data = await fetchQqSessions()
        qqSessions.value = data.sessions
        qqError.value = ''
        if (!qqConvo.value && data.sessions.length)
          await pickConvo(data.sessions[0].convo)
        if (!data.sessions.length && attempt < 2) {
          await sleep(800)
          continue
        }
        break
      }
      catch (err) {
        qqError.value = `QQ 未连接：${String(err)}`
        if (attempt < 2) {
          await sleep(800)
          continue
        }
      }
    }
  }
  finally {
    qqLoading.value = false
  }
}

async function pickConvo(convo: string) {
  qqConvo.value = convo
  await refreshQq()
}

async function refreshQq() {
  if (!qqConvo.value)
    return
  try {
    const nextMessages = await fetchQqMessages(qqConvo.value)
    qqMessages.value = nextMessages
    const latest = nextMessages[nextMessages.length - 1]
    const latestKey = latest ? `${qqConvo.value}:${latest.tsMs ?? latest.ts}:${latest.text.slice(0, 24)}` : ''
    if (latest && latest.isSelf && latestKey && latestKey !== lastPerformedQqMsgId) {
      const hadPrev = lastPerformedQqMsgId !== ''
      lastPerformedQqMsgId = latestKey
      if (hadPrev && !speaking.value)
        void live2dPerformer.performReply(latest.text, false)
    }
    qqError.value = ''
    void nextTick(scrollQqToEnd)
  }
  catch (err) {
    qqError.value = String(err)
  }
}

async function sendQq() {
  const text = qqDraft.value.trim()
  if (!text || !qqConvo.value || qqSending.value)
    return
  qqSending.value = true
  try {
    await sendQqMessage(qqConvo.value, text)
    qqDraft.value = ''
    await refreshQq()
  }
  catch (err) {
    qqError.value = String(err)
  }
  finally {
    qqSending.value = false
  }
}

function onQqKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void sendQq()
  }
}

function switchTab(next: Tab) {
  tab.value = next
  if (next === 'qq')
    void loadQqSessions()
}

onMounted(() => {
  void loadSessions()
  // bug3：挂载即预取 QQ 会话（不等用户点 QQ tab），首开就有数据。
  void loadQqSessions()
  qqTimer = window.setInterval(() => {
    if (tab.value === 'qq')
      void refreshQq()
  }, 5000)
})

watch(speaking, (val) => {
  live2dPerformer.onSpeakingChange(val)
})

onBeforeUnmount(() => {
  disposeEvents?.()
  if (qqTimer)
    window.clearInterval(qqTimer)
  live2dPerformer.dispose()
  stopSpeaking()
})
</script>

<template>
  <div class="shell" :class="{ compact: compactMode }">
    <main class="stage">
      <Live2DScene :context="live2d" :model-src="modelSrc" :mouth-open-size="mouthLevel" :now-speaking="speaking" />
      <div class="stage-hud">
        <button class="status-pill" :class="companionStatus.tone" @click="toggleStatusPopover">
          <span class="status-dot" />
          <span>{{ companionStatus.label }}</span>
        </button>
        <button class="stage-toggle" :title="compactMode ? '展开聊天面板' : '纯陪伴模式'" @click="toggleCompactMode">
          {{ compactMode ? '展开' : '收起' }}
        </button>
      </div>
      <div v-if="statusOpen" class="status-popover">
        <div class="pop-row"><span>对话服务</span><strong :class="{ ok: healthSnap.brainOk === true, bad: healthSnap.brainOk === false }">{{ healthSnap.brainOk === null ? '检测中' : (healthSnap.brainOk ? '正常' : '未连接') }}</strong></div>
        <div class="pop-row"><span>语音服务</span><strong :class="{ ok: healthSnap.ttsOk === true, bad: healthSnap.ttsOk === false }">{{ healthSnap.ttsOk === null ? '检测中' : (healthSnap.ttsOk ? '可用' : '异常') }}</strong></div>
        <div class="pop-row"><span>QQ 会话</span><strong>{{ qqSessions.length ? `${qqSessions.length} 个已就绪` : '未加载' }}</strong></div>
        <div class="pop-row"><span>当前模型</span><strong>{{ model || '—' }}</strong></div>
        <div v-if="healthSnap.checkedAt" class="pop-foot">更新于 {{ healthSnap.checkedAt }} · 仅显示真实状态</div>
      </div>
    </main>

    <aside v-show="!compactMode" class="panel">
      <header class="panel-head">
        <div class="who">
          <span class="dot" :class="{ live: streaming }" />
          <strong>{{ tab === 'chat' ? title : qqTitle }}</strong>
        </div>
        <div class="tabs">
          <button class="tab" :class="{ on: tab === 'chat' }" @click="switchTab('chat')">
            对话
          </button>
          <button class="tab" :class="{ on: tab === 'qq' }" @click="switchTab('qq')">
            QQ
          </button>
        </div>
        <div class="actions">
          <button v-if="tab === 'chat'" class="ghost" :class="{ on: voiceOn }" :title="voiceOn ? '关掉她的声音' : '让她出声'" @click="toggleVoice">
            {{ voiceOn ? '有声' : '静音' }}
          </button>
          <button v-if="tab === 'chat'" class="ghost" title="新建会话" @click="startSession">
            新
          </button>
          <button v-else class="ghost" title="刷新" @click="refreshQq">
            刷新
          </button>
        </div>
      </header>

      <!-- 对话 -->
      <div v-if="tab === 'chat'" class="body">
        <nav class="list">
          <button
            v-for="item in sessions"
            :key="item.id"
            class="session"
            :class="{ active: item.id === sessionID }"
            @click="pickSession(item.id)"
          >
            <span class="session-title">{{ item.title || '大肥鱼 OpenCode' }}</span>
            <span class="session-model">{{ item.model || model }}</span>
          </button>
          <p v-if="!sessions.length" class="empty">
            还没有会话
          </p>
        </nav>

        <section class="content">
          <div ref="transcript" class="transcript">
            <div v-if="!messages.length" class="empty">
              <p>她在等你说第一句话。</p>
              <p class="hint">Enter 发送 · Shift+Enter 换行</p>
            </div>
            <div
              v-for="message in messages"
              :key="message.id"
              class="bubble-wrap"
              :class="message.role"
            >
              <div class="bubble" :class="message.role">
                {{ message.text }}
              </div>
              <div v-if="message.role === 'assistant'" class="msg-actions">
                <button class="mini-btn" title="直接朗读这条消息" @click="readMessageAloud(message.text)">
                  朗读
                </button>
                <button class="mini-btn" title="复制正文" @click="copyMessage(message)">
                  {{ copiedId === message.id ? '已复制' : '复制' }}
                </button>
                <button class="mini-btn" title="引用到输入框" @click="quoteMessage(message)">
                  引用
                </button>
              </div>
            </div>
          </div>

          <p v-if="error" class="error">{{ error }}</p>

          <div v-if="voicePhase !== 'idle'" class="voice-bar" :class="voicePhase">
            <span class="voice-bar-text">
              <template v-if="voicePhase === 'synthesizing'">正在准备语音…</template>
              <template v-else-if="voicePhase === 'playing'">正在朗读 {{ voiceProgressLabel }}</template>
              <template v-else>语音没生成成功（文字照常保留）</template>
            </span>
            <button v-if="voicePhase === 'error' && lastSpokenText" class="mini-btn" @click="readMessageAloud(lastSpokenText)">
              重试
            </button>
            <button v-if="voicePhase === 'playing' || voicePhase === 'synthesizing'" class="mini-btn danger" @click="stopSpeaking('cancel')">
              停止
            </button>
            <span v-else-if="voiceError" class="voice-err-detail" :title="voiceError">{{ voiceError }}</span>
          </div>

          <footer class="composer">
            <textarea
              ref="chatInput"
              v-model="draft"
              rows="2"
              placeholder="和她说点什么…"
              @keydown="onKeydown"
            />
            <div class="composer-actions">
              <span class="model-chip">{{ model || '—' }}</span>
              <label class="vol-ctrl" :title="`音量 ${Math.round(voiceVolume * 100)}%`">
                <span>音</span>
                <input type="range" min="0" max="100" :value="Math.round(voiceVolume * 100)" @input="onVolumeInput">
              </label>
              <span v-if="micHint" class="mic-hint">{{ micHint }}</span>
              <button class="ghost" :class="{ on: recording }" title="说话给她听" @click="toggleMic">
                {{ recording ? '停录' : '说话' }}
              </button>
              <button v-if="streaming" class="stop" @click="stop">
                停
              </button>
              <button v-else class="send" :disabled="!canSend" @click="send">
                发送
              </button>
            </div>
          </footer>
        </section>
      </div>

      <!-- QQ -->
      <div v-else class="body">
        <nav class="list">
          <button
            v-for="item in qqSessions"
            :key="item.convo"
            class="session"
            :class="{ active: item.convo === qqConvo }"
            @click="pickConvo(item.convo)"
          >
            <span class="session-title">
              {{ item.title }}
              <em v-if="item.count" class="badge">{{ item.count }}</em>
            </span>
            <span class="session-model">{{ item.lastText || '暂无消息' }}</span>
          </button>
          <p v-if="qqLoading && !qqSessions.length" class="empty">
            正在加载 QQ 会话…
          </p>
          <p v-else-if="!qqSessions.length" class="empty">
            没有 QQ 会话
            <button class="ghost" @click="loadQqSessions">
              重试
            </button>
          </p>
        </nav>

        <section class="content">
          <div ref="qqThread" class="transcript qq">
            <div v-if="qqLoading && !qqMessages.length" class="empty">
              <p>正在拉取聊天记录…</p>
            </div>
            <div v-else-if="!qqMessages.length" class="empty">
              <p>这段会话还没有聊天记录。</p>
            </div>
            <div
              v-for="(message, index) in qqMessages"
              :key="`${message.ts}-${index}`"
              class="qq-line"
              :class="{ self: message.isSelf }"
            >
              <span class="qq-meta">{{ message.isSelf ? '我' : message.nick }} · {{ formatQqTime(message) }}</span>
              <p class="qq-text">
                {{ message.text }}
              </p>
            </div>
          </div>

          <p v-if="qqError" class="error">{{ qqError }}</p>

          <footer class="composer">
            <textarea
              v-model="qqDraft"
              rows="2"
              placeholder="以她的身份回这条 QQ…"
              @keydown="onQqKeydown"
            />
            <div class="composer-actions">
              <span class="model-chip">{{ qqConvo || '选择一个会话' }}</span>
              <button class="send" :disabled="!canSendQq" @click="sendQq">
                发送
              </button>
            </div>
          </footer>
        </section>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  height: 100%;
  background: #f8fafc;
  color: #0f172a;
  font-family: ui-sans-serif, system-ui, 'Microsoft YaHei', sans-serif;
}

.stage {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
}

.stage :deep(live2dscene) {
  display: block;
  height: 100%;
  width: 100%;
}

.panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 620px;
  flex: 0 0 620px;
  height: 100%;
  border-left: 1px solid #e2e8f0;
  background: #fff;
}

.panel-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid #eef2f7;
}

.who {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.who strong {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #cbd5e1;
  flex: none;
}

.dot.live {
  background: #22c55e;
}

.tabs {
  display: flex;
  gap: 4px;
  background: #f1f5f9;
  border-radius: 8px;
  padding: 2px;
  flex: none;
}

.tab {
  border: 0;
  background: transparent;
  color: #64748b;
  font-size: 12px;
  padding: 3px 12px;
  border-radius: 6px;
  cursor: pointer;
}

.tab.on {
  background: #fff;
  color: #0f172a;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
}

.actions {
  display: flex;
  gap: 6px;
  flex: none;
}

.ghost {
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
  font-size: 12px;
  padding: 4px 9px;
  border-radius: 7px;
  cursor: pointer;
}

.ghost:hover {
  background: #f1f5f9;
}

.ghost.on {
  border-color: #93c5fd;
  background: #eff6ff;
  color: #1d4ed8;
}

.body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.list {
  width: 196px;
  flex: 0 0 196px;
  overflow-y: auto;
  border-right: 1px solid #eef2f7;
  padding: 6px;
  background: #fbfdff;
}

.content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.session {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 8px 9px;
  border-radius: 8px;
  cursor: pointer;
}

.session:hover {
  background: #f1f5f9;
}

.session.active {
  background: #eff6ff;
}

.session-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-model {
  font-size: 11px;
  color: #94a3b8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  font-style: normal;
  font-size: 10px;
  color: #1d4ed8;
  background: #dbeafe;
  border-radius: 999px;
  padding: 0 6px;
}

.transcript {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bubble {
  max-width: 92%;
  padding: 9px 11px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.bubble.user {
  align-self: flex-end;
  background: #0f172a;
  color: #fff;
  border-bottom-right-radius: 4px;
}

.bubble.assistant {
  align-self: flex-start;
  background: #f1f5f9;
  color: #0f172a;
  border-bottom-left-radius: 4px;
}

.transcript.qq {
  gap: 12px;
}

.qq-line {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.qq-meta {
  font-size: 11px;
  color: #94a3b8;
}

.qq-text {
  margin: 0;
  padding: 8px 11px;
  background: #f1f5f9;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.qq-line.self .qq-text {
  background: #dbeafe;
}

.qq-line.self .qq-meta {
  color: #2563eb;
}

.empty {
  color: #94a3b8;
  font-size: 12px;
  padding: 8px 2px;
}

.hint {
  color: #cbd5e1;
}

.error {
  margin: 0;
  padding: 6px 12px;
  font-size: 11px;
  color: #b91c1c;
  background: #fef2f2;
  border-top: 1px solid #fee2e2;
}

.composer {
  border-top: 1px solid #eef2f7;
  padding: 8px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.composer textarea {
  width: 100%;
  resize: none;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 8px 10px;
  font: inherit;
  font-size: 13px;
  outline: none;
  background: #fff;
}

.composer textarea:focus {
  border-color: #93c5fd;
}

.composer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.model-chip {
  font-size: 11px;
  color: #94a3b8;
  margin-right: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mic-hint {
  font-size: 11px;
  color: #64748b;
}

.send,
.stop {
  border: 0;
  border-radius: 9px;
  padding: 6px 14px;
  font-size: 12px;
  cursor: pointer;
}

.send {
  background: #2563eb;
  color: #fff;
}

.send:disabled {
  background: #e2e8f0;
  color: #94a3b8;
  cursor: default;
}

.stop {
  background: #fee2e2;
  color: #b91c1c;
}

/* UI-UX-01: Stage status capsule, popover, message quick actions, voice control bar */
.stage-hud {
  position: absolute;
  top: 12px;
  left: 12px;
  right: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  pointer-events: none;
  z-index: 5;
}

.status-pill,
.stage-toggle {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid rgba(226, 232, 240, 0.9);
  background: rgba(255, 255, 255, 0.84);
  backdrop-filter: blur(8px);
  color: #334155;
  font-size: 12px;
  padding: 5px 11px;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #94a3b8;
}

.status-pill.idle .status-dot { background: #818cf8; }
.status-pill.think .status-dot { background: #3b82f6; }
.status-pill.listen .status-dot { background: #10b981; }
.status-pill.voice .status-dot { background: #8b5cf6; }
.status-pill.warn .status-dot { background: #f59e0b; }

.status-popover {
  position: absolute;
  top: 48px;
  left: 12px;
  width: 220px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid #e2e8f0;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(10px);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 6px;
  z-index: 6;
  font-size: 12px;
}

.pop-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: #64748b;
}

.pop-row strong { color: #0f172a; font-weight: 500; }
.pop-row strong.ok { color: #059669; }
.pop-row strong.bad { color: #b91c1c; }

.pop-foot {
  margin-top: 2px;
  padding-top: 6px;
  border-top: 1px solid #f1f5f9;
  font-size: 10px;
  color: #94a3b8;
}

.bubble-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.bubble-wrap.user { align-items: flex-end; }
.bubble-wrap.assistant { align-items: flex-start; }

.msg-actions {
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.15s ease;
  padding-left: 2px;
}

.bubble-wrap:hover .msg-actions,
.msg-actions:focus-within {
  opacity: 1;
}

.mini-btn {
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 6px;
  cursor: pointer;
}

.mini-btn:hover { background: #f1f5f9; color: #0f172a; }
.mini-btn.danger { border-color: #fecaca; color: #b91c1c; background: #fef2f2; }

.voice-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  font-size: 11px;
  border-top: 1px solid #eef2f7;
  background: #f5f3ff;
  color: #5b21b6;
}

.voice-bar.error {
  background: #fffbeb;
  color: #92400e;
}

.voice-bar-text { font-weight: 500; flex: none; }
.voice-err-detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.75; }

.vol-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #64748b;
}

.vol-ctrl input[type="range"] {
  width: 58px;
  accent-color: #6366f1;
}
</style>
