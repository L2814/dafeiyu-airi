<script setup lang="ts">
import type { QqBridgeAvatarRef, QqBridgeConversation, QqBridgeForwardNode, QqBridgeMedia, QqBridgeMessage } from '../../../../shared/eventa/qq-bridge'

import { useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import QqAvatar from './QqAvatar.vue'
import { avatarKey, collectAvatarRefs, conversationAvatarRef, isSafeAvatarDataUrl } from '../avatar'
import { pokeSentence } from '../poke-line'

import { qqBridgeAvatar, qqBridgeForward, qqBridgeGetConversations, qqBridgeGetRecent, qqBridgeMedia } from '../../../../shared/eventa/qq-bridge'

const props = withDefaults(defineProps<{
  id?: string
  title?: string
  size?: 's' | 'm' | 'l' | { cols?: number, rows?: number }
}>(), {
  size: 'm',
})

const context = useElectronEventaContext()
const getConversations = useElectronEventaInvoke(qqBridgeGetConversations)
const getRecent = useElectronEventaInvoke(qqBridgeGetRecent)
const getMedia = useElectronEventaInvoke(qqBridgeMedia)
const getAvatars = useElectronEventaInvoke(qqBridgeAvatar)
const getForward = useElectronEventaInvoke(qqBridgeForward)

/** Expanded merged forwards, by message seq. */
const forwards = ref<Record<string, QqBridgeForwardNode[]>>({})
const forwardErrors = ref<Record<string, string>>({})
const forwardBusy = ref<Record<string, boolean>>({})

async function expandForward(message: QqBridgeMessage) {
  const id = message.forwardIds?.[0]
  const key = selectedKey.value
  if (!id || !key)
    return
  const slot = String(message.seq ?? id)
  if (forwards.value[slot] || forwardBusy.value[slot])
    return
  forwardBusy.value = { ...forwardBusy.value, [slot]: true }
  try {
    const result = await getForward({ key, id })
    if (result?.ok)
      forwards.value = { ...forwards.value, [slot]: result.messages ?? [] }
    else
      forwardErrors.value = { ...forwardErrors.value, [slot]: result?.error || '读不到这条转发' }
  }
  catch (caught) {
    forwardErrors.value = { ...forwardErrors.value, [slot]: caught instanceof Error ? caught.message : String(caught) }
  }
  finally {
    forwardBusy.value = { ...forwardBusy.value, [slot]: false }
  }
}

/** data: URLs by picture reference, so each picture is fetched once per window. */
const mediaUrls = ref<Record<string, string>>({})
const mediaMissing = ref<Record<string, true>>({})
const avatarUrls = ref<Record<string, string>>({})
const avatarMissing = ref<Record<string, true>>({})
let avatarGeneration = 0

const conversations = ref<QqBridgeConversation[]>([])
const messages = ref<QqBridgeMessage[]>([])
const selectedKey = ref<string>()
// The conversation list can fold away so the messages get the whole pane on a narrow window.
const listCollapsed = ref(false)
const loadingList = ref(false)
const loadingMessages = ref(false)
const error = ref<string>()
const conversationQuery = ref('')
const unreadOnly = ref(false)
const previewUrl = ref<string>()

const selectedConversation = computed(() => conversations.value.find(item => item.key === selectedKey.value))
const totalUnread = computed(() => conversations.value.reduce((sum, item) => sum + (item.unreadCount || 0), 0))
const filteredConversations = computed(() => {
  const query = conversationQuery.value.trim().toLocaleLowerCase()
  return [...conversations.value]
    .filter((item) => {
      if (unreadOnly.value && !item.unreadCount)
        return false
      return !query || `${item.label} ${item.key} ${item.lastMessage?.text ?? ''}`.toLocaleLowerCase().includes(query)
    })
    .sort((a, b) => (toDate(b.lastMessage?.at)?.getTime() ?? 0) - (toDate(a.lastMessage?.at)?.getTime() ?? 0))
})

/** The same two-minute window the send path uses: whoever last spoke is the one answering. */
const OWNER_QUIET_MS = 2 * 60_000
const ownerPresent = computed(() => {
  let latest = 0
  for (const message of messages.value) {
    if (!message.isOwner || message.isSelf || typeof message.at !== 'number')
      continue
    // The bridge reports seconds; tolerate milliseconds from newer builds.
    const ms = message.at < 1e12 ? message.at * 1000 : message.at
    if (ms > latest)
      latest = ms
  }
  return latest > 0 && Date.now() - latest <= OWNER_QUIET_MS
})

/** The bridge reports seconds; tolerate milliseconds from newer builds. */
function toDate(at?: number) {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0)
    return undefined
  return new Date(at < 1e12 ? at * 1000 : at)
}

function formatClock(at?: number) {
  const date = toDate(at)
  if (!date)
    return ''
  const today = new Date()
  const sameDay = date.toDateString() === today.toDateString()
  if (sameDay)
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return date.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })
}

function formatSnippet(conversation: QqBridgeConversation) {
  const last = conversation.lastMessage
  if (!last?.text)
    return '暂无消息'
  // The bridge writes media as "[图片]" style placeholders; the list reads better with a glyph.
  const text = last.text
    .replace(/\[图片\]/g, '🖼 图片')
    .replace(/\[表情\]/g, '😀 表情')
    .replace(/\[语音\]/g, '🎤 语音')
    .replace(/\[视频\]/g, '🎬 视频')
    .replace(/\[文件\]/g, '📎 文件')
    .replace(/\s+/g, ' ')
    .trim()
  const clipped = text.length > 42 ? `${text.slice(0, 42)}…` : text
  return last.sender ? `${last.sender}：${clipped}` : clipped
}

/** Short videos and forwards come through as text; a notice reads better as a line, not a bubble. */
const NOTICE_PATTERNS = [
  /^\[(?:语音|视频|文件|合并转发|闪照|位置|名片|红包|音乐|小程序)\]/,
  /拍了拍/,
  /^\[拍一拍\]/,
]

/** The bridge leaves "[图片]" placeholders in the text; the picture itself says it better. */
const PLACEHOLDER_RE = /\[图片\d*\]|\[表情(?::[^\]]*)?\]|\[闪照\]/g

/** Kinds the bridge only names in the text (voice, files) still read better with a glyph. */
const TEXT_KIND_LABELS: Record<string, string> = {
  '[语音]': '🎤 语音消息',
  '[文件]': '📎 文件',
  '[视频]': '🎬 视频',
  '[地图]': '📍 位置',
  '[名片]': '👤 名片',
}

function displayText(message: QqBridgeMessage) {
  let body = message.media?.length ? message.text.replace(PLACEHOLDER_RE, '').trim() : message.text.trim()
  for (const [token, label] of Object.entries(TEXT_KIND_LABELS))
    body = body.split(token).join(label)
  return body.trim()
}

const URL_RE = /https?:\/\/[^\s）)」】]+/g

/** Splits a line into plain runs and links so a pasted bilibili URL is clickable. */
function segmentsOf(text: string): { text: string, href?: string }[] {
  const parts: { text: string, href?: string }[] = []
  let last = 0
  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0
    if (start > last)
      parts.push({ text: text.slice(last, start) })
    parts.push({ text: match[0], href: match[0] })
    last = start + match[0].length
  }
  if (last < text.length)
    parts.push({ text: text.slice(last) })
  return parts.length ? parts : [{ text }]
}

function isNotice(message: QqBridgeMessage) {
  if (message.kind === 'poke' || message.kind === 'system')
    return true
  if (message.media?.length || message.quoted)
    return false
  const body = displayText(message)
  if (!body)
    return true
  return NOTICE_PATTERNS.some(pattern => pattern.test(body))
}

function mediaRef(media: QqBridgeMedia) {
  return media.file || media.url || ''
}

function mediaUrl(media: QqBridgeMedia) {
  const ref = mediaRef(media)
  return ref ? mediaUrls.value[ref] : undefined
}

function mediaFailed(media: QqBridgeMedia) {
  const ref = mediaRef(media)
  return Boolean(ref && mediaMissing.value[ref])
}

function avatarUrl(kind: 'group' | 'user', id?: string) {
  return id ? avatarUrls.value[avatarKey(kind, id)] : undefined
}

function messageAvatar(message: QqBridgeMessage) {
  return message.userId ? avatarUrl('user', message.userId) : undefined
}

function conversationAvatarForKey(key: string) {
  const ref = conversationAvatarRef(key)
  return ref ? avatarUrl(ref.kind, ref.id) : undefined
}

function conversationAvatar(item?: QqBridgeConversation) {
  return item ? conversationAvatarForKey(item.key) : undefined
}

/** Loads only IDs present in the visible conversation, in one bounded IPC batch. */
async function hydrateAvatars(key: string, rows: QqBridgeMessage[], retryFailures = false) {
  const generation = ++avatarGeneration
  const refs = collectAvatarRefs(key, rows, filteredConversations.value.slice(0, 20))

  const missing = [...refs.entries()]
    .filter(([id]) => !avatarUrls.value[id] && (retryFailures || !avatarMissing.value[id]))
    .slice(0, 80)
  if (!missing.length)
    return
  if (retryFailures) {
    const failed = { ...avatarMissing.value }
    for (const [id] of missing)
      delete failed[id]
    avatarMissing.value = failed
  }

  const fail = (entries: Array<[string, QqBridgeAvatarRef]>) => {
    if (generation !== avatarGeneration)
      return
    const failed = { ...avatarMissing.value }
    for (const [id] of entries)
      failed[id] = true
    avatarMissing.value = failed
  }
  for (let offset = 0; offset < missing.length; offset += 48) {
    const batches = Array.from({ length: Math.min(4, Math.ceil((missing.length - offset) / 12)) }, (_, index) =>
      missing.slice(offset + index * 12, offset + (index + 1) * 12),
    )
    await Promise.all(batches.map(async (batch) => {
      try {
        const result = await getAvatars({ refs: batch.map(([, ref]) => ref) })
        if (generation !== avatarGeneration)
          return
        const next = { ...avatarUrls.value }
        const failed = { ...avatarMissing.value }
        for (const [id] of batch) {
          const dataUrl = result?.avatars?.[id]
          if (isSafeAvatarDataUrl(dataUrl))
            next[id] = dataUrl
          else
            failed[id] = true
        }
        avatarUrls.value = next
        avatarMissing.value = failed
      }
      catch {
        fail(batch)
      }
    }))
    if (generation !== avatarGeneration)
      return
  }
}

function previewMedia(media: QqBridgeMedia) {
  const url = mediaUrl(media)
  if (url && media.kind !== 'voice')
    previewUrl.value = url
}

function closePreview(event: KeyboardEvent) {
  if (event.key === 'Escape')
    previewUrl.value = undefined
}

const GENERIC_SUMMARY_RE = /^\[(?:图片|表情|动图表情|动画表情|短视频|闪照)\]$/

/** "[图片]" under a picture is noise; only a real description earns a caption. */
function captionOf(media: QqBridgeMedia) {
  const summary = media.summary?.trim()
  if (!summary || GENERIC_SUMMARY_RE.test(summary))
    return ''
  return summary
}

function mediaLabel(media: QqBridgeMedia) {
  if (media.summary)
    return media.summary.replace(/^\[|\]$/g, '')
  if (media.kind === 'face')
    return '表情'
  if (media.kind === 'sticker')
    return '收藏表情'
  if (media.kind === 'video-file')
    return '短视频'
  return '图片'
}

/** Fetches every picture the window has not seen yet, one IPC call per reference. */
async function hydrateMedia() {
  const wanted = new Set<string>()
  for (const message of messages.value) {
    for (const media of message.media ?? []) {
      const ref = mediaRef(media)
      if (ref && !mediaUrls.value[ref] && !mediaMissing.value[ref])
        wanted.add(ref)
    }
  }
  await Promise.all([...wanted].slice(0, 12).map(async (ref) => {
    const alt = messages.value.flatMap(m => m.media ?? []).find(m => mediaRef(m) === ref && m.url && m.url !== ref)?.url
    try {
      const result = await getMedia({ file: ref, alt })
      if (result?.ok && result.dataUrl)
        mediaUrls.value = { ...mediaUrls.value, [ref]: result.dataUrl }
      else
        mediaMissing.value = { ...mediaMissing.value, [ref]: true }
    }
    catch {
      mediaMissing.value = { ...mediaMissing.value, [ref]: true }
    }
  }))
}

async function loadConversations() {
  loadingList.value = true
  error.value = undefined
  try {
    const result = await getConversations()
    conversations.value = result?.conversations ?? []
    if (!selectedKey.value && conversations.value.length)
      await select(conversations.value[0].key)
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    loadingList.value = false
  }
}

async function loadMessages(key: string) {
  loadingMessages.value = true
  try {
    const result = await getRecent({ key, limit: 40 })
    messages.value = result?.messages ?? []
    void hydrateMedia()
    void hydrateAvatars(key, messages.value)
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
    messages.value = []
  }
  finally {
    loadingMessages.value = false
  }
}

async function select(key: string) {
  selectedKey.value = key
  await loadMessages(key)
}

async function refresh() {
  await loadConversations()
  if (selectedKey.value) {
    await loadMessages(selectedKey.value)
    await hydrateAvatars(selectedKey.value, messages.value, true)
  }
}

watch(filteredConversations, (visible) => {
  if (selectedKey.value)
    void hydrateAvatars(selectedKey.value, messages.value)
  else if (visible.length)
    void hydrateAvatars(visible[0]!.key, [])
})

onMounted(() => {
  window.addEventListener('keydown', closePreview)
  if (!context)
    error.value = '这个窗口没有连上主进程，读不到 QQ 消息。'
  void loadConversations()
})

onBeforeUnmount(() => window.removeEventListener('keydown', closePreview))
</script>

<template>
  <div class="qq-window flex h-full min-h-0 w-full flex-col overflow-hidden bg-neutral-100 text-neutral-900 antialiased dark:bg-neutral-950 dark:text-neutral-100">
    <header class="flex h-12 shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4 pr-20 dark:border-neutral-800 dark:bg-neutral-900">
      <span class="i-lucide-message-circle-more size-5 text-sky-600" aria-hidden="true" />
      <span class="text-sm font-semibold">QQ</span>
      <span class="hidden text-xs text-neutral-500 dark:text-neutral-400 min-[520px]:inline">消息</span>
      <span v-if="totalUnread" class="hidden rounded-full bg-rose-100 px-2 py-0.5 text-xs font-medium tabular-nums text-rose-700 dark:bg-rose-500/20 dark:text-rose-200 min-[520px]:inline">{{ totalUnread }} 条未读</span>
      <span class="flex-1" />
      <span class="hidden items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400 min-[520px]:flex"><span class="size-2 rounded-full bg-emerald-500" />只读查看</span>
      <button class="flex size-8 items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-sky-600 disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800" :disabled="loadingList" aria-label="刷新会话" title="刷新" @click="refresh">
        <span :class="['i-lucide-refresh-cw size-4', loadingList ? 'animate-spin' : '']" aria-hidden="true" />
      </button>
    </header>

    <div v-if="error" class="shrink-0 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100">
      <div class="font-medium">{{ error }}</div>
      <div class="mt-1 text-xs opacity-80">确认 AIRI 启动环境已设置 QDB_CONSOLE_TOKEN，且 QQ 桥接服务运行在 127.0.0.1:3100。</div>
    </div>

    <div class="flex min-h-0 flex-1">
      <aside :class="['min-h-0 shrink-0 flex-col border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900', selectedKey ? (listCollapsed ? 'hidden' : 'hidden sm:flex') : 'flex w-full sm:flex']" :style="{ width: selectedKey && !listCollapsed ? '264px' : undefined, maxWidth: '100%' }">
        <div class="shrink-0 px-4 pb-3 pt-4">
          <div class="mb-3 flex items-center gap-2">
            <h1 class="text-base font-semibold">消息</h1>
            <span class="rounded bg-neutral-100 px-1.5 py-0.5 text-xs tabular-nums text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{{ conversations.length }}</span>
          </div>
          <label class="flex h-9 items-center gap-2 rounded-md bg-neutral-100 px-2.5 text-neutral-500 focus-within:ring-2 focus-within:ring-sky-500/50 dark:bg-neutral-800 dark:text-neutral-400">
            <span class="i-lucide-search size-4 shrink-0" aria-hidden="true" />
            <input v-model="conversationQuery" class="min-w-0 flex-1 bg-transparent text-sm text-neutral-900 outline-none placeholder:text-neutral-500 dark:text-neutral-100" type="search" placeholder="搜索会话" aria-label="搜索会话">
          </label>
          <button :aria-pressed="unreadOnly" :class="['mt-2 flex h-8 items-center gap-2 rounded px-2 text-xs focus-visible:outline-2 focus-visible:outline-sky-600', unreadOnly ? 'bg-sky-100 font-medium text-sky-800 dark:bg-sky-500/20 dark:text-sky-200' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800']" @click="unreadOnly = !unreadOnly">
            <span :class="['i-lucide-list-filter size-4', unreadOnly ? 'text-sky-700 dark:text-sky-200' : '']" aria-hidden="true" />只看未读
          </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <button v-for="item in filteredConversations" :key="item.key" :class="['flex min-h-[76px] w-full items-center gap-3 px-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-sky-600', item.key === selectedKey ? 'bg-sky-50 dark:bg-sky-950/50' : 'hover:bg-neutral-50 dark:hover:bg-neutral-800/70']" @click="select(item.key)">
            <QqAvatar :kind="item.key.startsWith('group:') ? 'group' : 'user'" :src="conversationAvatarForKey(item.key)" />
            <span class="min-w-0 flex-1 py-3">
              <span class="flex items-center gap-2">
                <span class="truncate text-sm font-medium">{{ item.label }}</span>
                <span class="ml-auto shrink-0 text-xs tabular-nums text-neutral-500 dark:text-neutral-400">{{ formatClock(item.lastMessage?.at) }}</span>
              </span>
              <span class="mt-1 flex items-center gap-2">
                <span class="truncate text-xs text-neutral-600 dark:text-neutral-400">{{ formatSnippet(item) }}</span>
                <span v-if="item.unreadCount" class="ml-auto shrink-0 rounded-full bg-rose-600 px-1.5 text-[11px] font-medium leading-[18px] tabular-nums text-white">{{ item.unreadCount > 99 ? '99+' : item.unreadCount }}</span>
              </span>
            </span>
          </button>
          <div v-if="!filteredConversations.length && !loadingList" class="px-4 py-10 text-center text-sm text-neutral-500 dark:text-neutral-400">
            {{ conversations.length ? '没有匹配的会话' : '桥接里还没有同步到会话' }}
          </div>
          <div v-if="loadingList && !conversations.length" class="px-4 py-5 text-sm text-neutral-500 dark:text-neutral-400">正在读取会话…</div>
        </div>
      </aside>

      <section class="flex min-h-0 min-w-0 flex-1 flex-col bg-neutral-100 dark:bg-neutral-950">
        <template v-if="selectedConversation">
          <header class="flex min-h-[68px] shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4 dark:border-neutral-800 dark:bg-neutral-900">
            <button class="hidden size-8 shrink-0 items-center justify-center rounded text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-sky-600 sm:flex dark:text-neutral-300 dark:hover:bg-neutral-800" :aria-pressed="listCollapsed" :aria-label="listCollapsed ? '展开会话列表' : '收起会话列表'" :title="listCollapsed ? '展开会话列表' : '收起会话列表'" @click="listCollapsed = !listCollapsed"><span :class="['size-4', listCollapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close']" /></button>
            <button class="flex size-8 shrink-0 items-center justify-center rounded text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-sky-600 sm:hidden dark:text-neutral-300 dark:hover:bg-neutral-800" aria-label="返回会话列表" @click="selectedKey = undefined"><span class="i-lucide-arrow-left size-4" /></button>
            <QqAvatar :kind="selectedConversation.key.startsWith('group:') ? 'group' : 'user'" :src="conversationAvatar(selectedConversation)" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-base font-semibold">{{ selectedConversation.label }}</span>
              <span class="mt-0.5 block truncate text-xs text-neutral-500 dark:text-neutral-400">{{ selectedConversation.key }}</span>
            </span>
            <span v-if="ownerPresent" class="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs text-emerald-800 sm:flex dark:bg-emerald-500/10 dark:text-emerald-200" title="主人刚在这个会话里发言，伊喵会留出空间"><span class="size-1.5 rounded-full bg-emerald-500" />主人在场</span>
            <button class="flex size-8 items-center justify-center rounded text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-sky-600 dark:text-neutral-300 dark:hover:bg-neutral-800" aria-label="刷新当前会话" title="刷新当前会话" @click="refresh"><span :class="['i-lucide-rotate-cw size-4', loadingMessages ? 'animate-spin' : '']" /></button>
          </header>

          <div class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-5 py-5 sm:px-8">
            <div v-if="loadingMessages && !messages.length" class="py-8 text-center text-sm text-neutral-500 dark:text-neutral-400">正在读取消息…</div>
            <div v-else-if="!messages.length" class="py-12 text-center text-sm text-neutral-500 dark:text-neutral-400">这个会话还没有可读的消息。</div>
            <div v-else class="mx-auto flex max-w-3xl flex-col gap-4">
              <template v-for="(message, index) in messages" :key="message.seq ?? index">
                <div v-if="isNotice(message)" class="flex justify-center py-1">
                  <span class="max-w-[92%] rounded-md bg-neutral-200/80 px-3 py-1.5 text-center text-xs leading-relaxed text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{{ message.kind === 'poke' ? pokeSentence(message) : (displayText(message) || '（空消息）') }}</span>
                </div>
                <div v-else :class="['flex max-w-[86%] flex-col gap-1.5', message.isSelf ? 'self-end items-end' : 'self-start items-start']">
                  <span class="flex items-center gap-2 px-1 text-xs text-neutral-600 dark:text-neutral-400"><QqAvatar kind="user" size="sm" :src="messageAvatar(message)" /><span class="font-medium">{{ message.sender || (message.isSelf ? '我' : '未知') }}</span><span class="tabular-nums">{{ formatClock(message.at) }}</span></span>
                  <div :class="['flex flex-col gap-2 rounded-xl px-3.5 py-2.5 shadow-sm', message.isSelf ? 'bg-sky-700 text-white' : 'bg-white text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100']">
                    <div v-if="message.quoted" :class="['rounded-md px-2.5 py-2 text-xs leading-relaxed', message.isSelf ? 'bg-sky-800/70 text-sky-50' : 'bg-neutral-100 text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300']">
                      <span class="font-medium">{{ message.quoted.sender || '某人' }}：</span><span>{{ message.quoted.text || '' }}</span><span v-if="message.quoted.mediaCount" class="opacity-75"> [图 ×{{ message.quoted.mediaCount }}]</span>
                    </div>
                    <span v-if="displayText(message)" class="whitespace-pre-wrap break-words text-sm leading-[1.65]"><template v-for="(part, partIndex) in segmentsOf(displayText(message))" :key="partIndex"><a v-if="part.href" :href="part.href" target="_blank" rel="noreferrer" :class="['underline underline-offset-2 decoration-dotted', message.isSelf ? 'text-sky-100' : 'text-sky-700 dark:text-sky-300']">{{ part.text }}</a><template v-else>{{ part.text }}</template></template></span>
                    <div v-if="message.media?.length" class="flex flex-wrap gap-2">
                      <figure v-for="(media, mediaIndex) in message.media" :key="mediaIndex" class="flex min-w-0 flex-col items-start gap-1">
                        <audio v-if="media.kind === 'voice' && mediaUrl(media)" :src="mediaUrl(media)" controls class="h-10 max-w-full" />
                        <button v-else-if="mediaUrl(media)" class="max-w-full cursor-zoom-in rounded-md text-left focus-visible:outline-2 focus-visible:outline-sky-500" :aria-label="`查看${mediaLabel(media)}`" @click="previewMedia(media)"><img :src="mediaUrl(media)" :alt="mediaLabel(media)" class="max-h-[260px] max-w-[300px] rounded-md object-contain" loading="lazy"></button>
                        <span v-else class="rounded-md bg-neutral-200 px-3 py-2 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300">{{ mediaFailed(media) ? `${mediaLabel(media)}（已无法读取）` : `${mediaLabel(media)}载入中…` }}</span>
                        <figcaption v-if="captionOf(media)" :class="['max-w-[300px] text-xs', message.isSelf ? 'text-sky-100/85' : 'text-neutral-600 dark:text-neutral-400']">{{ captionOf(media) }}</figcaption>
                      </figure>
                    </div>
                    <div v-if="message.forwardCount" class="flex flex-col gap-2">
                      <button class="self-start rounded-md bg-black/10 px-2.5 py-1.5 text-xs font-medium hover:bg-black/15 focus-visible:outline-2 focus-visible:outline-sky-500 dark:bg-white/10 dark:hover:bg-white/15" :disabled="forwardBusy[String(message.seq ?? '')]" @click="expandForward(message)">合并转发 · {{ message.forwardCount }} 条{{ forwards[String(message.seq ?? '')] ? '（已展开）' : ' · 点击展开' }}</button>
                      <div v-if="forwards[String(message.seq ?? '')]?.length" class="max-h-64 space-y-1 overflow-y-auto rounded-lg bg-black/5 p-3 text-sm dark:bg-black/20"><div v-for="(node, nodeIndex) in forwards[String(message.seq ?? '')]" :key="nodeIndex" class="leading-relaxed"><span class="font-medium opacity-70">{{ node.sender || '某人' }}：</span><span>{{ node.text }}</span></div></div>
                      <span v-if="forwardErrors[String(message.seq ?? '')]" class="text-xs text-amber-700 dark:text-amber-300">{{ forwardErrors[String(message.seq ?? '')] }}</span>
                    </div>
                  </div>
                  <span v-if="message.isSelf" class="px-1 text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400">{{ formatClock(message.at) }}</span>
                </div>
              </template>
            </div>
          </div>
          <footer class="flex min-h-11 shrink-0 items-center gap-2 border-t border-neutral-200 bg-white px-4 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400"><span class="i-lucide-lock-keyhole size-4 shrink-0" aria-hidden="true" /><span>只读历史 · 不会发送消息，也不会把会话标成已读</span><span class="ml-auto hidden tabular-nums text-neutral-500 sm:inline">最近 {{ messages.length }} 条</span></footer>
        </template>
        <div v-else class="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm text-neutral-500 dark:text-neutral-400">从左侧选择会话，查看最近消息。</div>
      </section>
    </div>

    <div v-if="previewUrl" class="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6" role="dialog" aria-modal="true" aria-label="图片预览" @click.self="previewUrl = undefined">
      <button class="absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white" aria-label="关闭图片预览" @click="previewUrl = undefined"><span class="i-lucide-x size-5" /></button>
      <img :src="previewUrl" alt="消息图片预览" class="max-h-full max-w-full object-contain" @click="previewUrl = undefined">
    </div>
  </div>
</template>
