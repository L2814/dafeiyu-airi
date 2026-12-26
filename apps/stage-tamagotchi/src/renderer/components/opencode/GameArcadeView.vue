<script setup lang="ts">
import type { AgentOpenCodeWindowSource } from '../../../shared/eventa'
import type { BrainDailyLedger, BrainGameMilestoneState, BrainGameStatus } from '../../utils/brainClient'
import type { CapturedGameWindow } from './types'

import { computed, onMounted, ref } from 'vue'

import { brainApi } from '../../utils/brainClient'

const props = defineProps<{
  games: BrainGameStatus[]
  windows: AgentOpenCodeWindowSource[]
  loadingWindows: boolean
  capturedGames: CapturedGameWindow[]
  fleetNotice?: string
}>()

const emit = defineEmits<{
  refreshFleet: []
  refreshWindows: []
  toggleCapture: [AgentOpenCodeWindowSource]
  toggleExecutor: [BrainGameStatus['id'], 'start' | 'stop' | 'restart']
  launchClient: [BrainGameStatus['id']]
  quickMission: [string]
  jumpLiveStudio: []
}>()

const GAME_META: Record<string, { badge: string, mission: string }> = {
  stardew: {
    badge: '端口 18080',
    mission: '帮我查一下星露谷现在体力和农场情况，然后决定今天要不要下矿或浇水！',
  },
  rimworld: {
    badge: '端口 18087',
    mission: '检查一下环世界殖民地现在的小人状态、食物和威胁警报。',
  },
  factorio: {
    badge: '端口 18084',
    mission: '查看异星工厂当前的产线、库存和科研进度！',
  },
  minecraft: {
    badge: '端口 18083',
    mission: '看看我的世界当前在线状态。',
  },
}

const expandedLogsGameId = ref<string | null>(null)
const daily = ref<BrainDailyLedger | null>(null)
const milestones = ref<Record<string, BrainGameMilestoneState>>({})
const offlineGameCount = computed(() => props.games.filter(g => !g.online).length)

function isCaptured(windowId: string): boolean {
  return props.capturedGames.some(c => c.id === windowId)
}

function toggleLogs(gameId: string) {
  expandedLogsGameId.value = expandedLogsGameId.value === gameId ? null : gameId
}

function latestLogLine(game: BrainGameStatus): string {
  const logs = game.recentLogs || []
  if (!logs.length)
    return game.executorRunning ? '正在等待下一轮动作输出…' : ''
  return String(logs[logs.length - 1] || '').replace(/^\[\d{2}:\d{2}:\d{2}\]\s*\[[^\]]+\]\s*/, '').slice(0, 96)
}

function readableGameSubtitle(game: BrainGameStatus): string {
  if (game.executorRunning)
    return `托管运行中 · PID ${game.executorPid ?? '-'}`
  if (game.online)
    return `MCP 已在线 · ${GAME_META[game.id]?.badge || `端口 ${game.port}`}`
  return `未连接 · ${GAME_META[game.id]?.badge || `端口 ${game.port}`}`
}

async function refreshDaily() {
  try {
    daily.value = await brainApi.dailyGrindStatus()
  }
  catch {}
}

async function refreshMilestones() {
  try {
    const res = await brainApi.gameMilestones()
    if (res?.milestones)
      milestones.value = res.milestones
  }
  catch {}
}

async function handleAdvanceMilestone(gameId: string) {
  try {
    await brainApi.advanceMilestone(gameId, '主人在游戏库手动确认该阶段达标')
    await refreshMilestones()
  }
  catch {}
}

onMounted(() => {
  void refreshDaily()
  void refreshMilestones()
})
</script>

<template>
  <div data-airi-page="game-library" class="relative h-full min-h-0 w-full flex flex-1 flex-col gap-3 overflow-y-auto bg-[#f9fbfe] px-5 py-4 text-[#16243b]">
    <!-- Clean Header -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-[16px] text-[#122645] font-bold">
          游戏库与托管
        </h2>
        <p class="mt-0.5 text-xs text-[#677d99]">
          实时展示托管状态与最近活动；仅在线游戏高亮主要操作。
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button
          v-if="capturedGames.length > 0"
          class="h-8 rounded-[9px] bg-[#1d5fb8] px-3.5 text-xs text-white font-semibold shadow-[0_2px_8px_rgba(29,95,184,0.22)] transition hover:bg-[#1953a1]"
          @click="emit('jumpLiveStudio')"
        >
          回到直播间 ({{ capturedGames.length }})
        </button>
        <button
          class="h-8 border border-[#d5e1f0] rounded-[9px] bg-white px-3.5 text-xs text-[#365070] font-medium transition hover:border-[#9ec5f7] hover:text-[#1d5fb8]"
          @click="emit('refreshFleet')"
        >
          ↻ 刷新状态
        </button>
      </div>
    </div>

    <!-- Shared reactive offline notice (replaces 4 repeated grey boxes) -->
    <div
      v-if="offlineGameCount > 0"
      class="border border-[#d5e1f0] rounded-[9px] bg-[#f0f5fa] px-3 py-1.5 text-[12px] text-[#475569]"
    >
      当前 {{ offlineGameCount }} / {{ games.length }} 款托管游戏未启动 — 请先点「启动游戏」，连接后再启用自动执行器（保留独立授权边界）。
    </div>

    <!-- Playable Games Grid -->
    <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
      <article
        v-for="game in games"
        :key="game.id"
        class="flex flex-col justify-between border rounded-[10px] transition"
        :class="game.online
          ? 'border-[#9ec5f7] bg-white p-4 shadow-[0_6px_20px_rgba(29,95,184,0.08)]'
          : 'border-[#d5e1f0] bg-white px-3.5 py-2.5'"
      >
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-[15px] font-bold" :class="game.online ? 'text-[#122645]' : 'text-[#3e536e]'">
                {{ game.name }}
              </div>
              <div class="mt-0.5 text-[11.5px] text-[#7c90aa]">
                {{ readableGameSubtitle(game) }}
              </div>
            </div>
            <span
              class="inline-flex shrink-0 items-center gap-1.5 border rounded-full px-2.5 py-1 text-[11px] font-semibold"
              :class="game.executorRunning
                ? 'border-[#b5ebd6] bg-[#e6f8f1] text-[#0e7c5a]'
                : game.online
                  ? 'border-[#cfe0f7] bg-[#eef5ff] text-[#1a4f96]'
                  : 'border-[#e2e8f0] bg-[#f1f5f9] text-[#7a8da6]'"
            >
              <span
                class="h-1.5 w-1.5 rounded-full"
                :class="game.executorRunning ? 'bg-[#14b886]' : game.online ? 'bg-[#1d5fb8]' : 'hidden'"
              />
              {{ game.executorRunning ? '运行中' : game.online ? '在线' : '离线' }}
            </span>
          </div>

          <!-- Human-readable live summary vs clean offline placeholder -->
          <div
            v-if="game.online"
            class="border border-[#e1ecfa] rounded-[11px] bg-[#f4f8fe] px-3 py-2.5 text-[12px] text-[#2b4567]"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="truncate font-medium">
                {{ game.executorRunning ? latestLogLine(game) : (game.healthNote || 'MCP 桥已就绪，可随时启动托管') }}
              </span>
              <button
                class="shrink-0 text-[11px] text-[#1d5fb8] font-medium hover:underline"
                @click="emit('quickMission', GAME_META[game.id]?.mission || `汇报一下${game.name}当前状态`)"
              >
                汇报实况
              </button>
            </div>
          </div>

          <!-- Inline expandable live logs when user clicks 查看实况日志 -->
          <div
            v-if="expandedLogsGameId === game.id && game.recentLogs?.length"
            class="max-h-36 overflow-y-auto border border-[#d5e1f0] rounded-xl bg-[#0f1a2d] p-2.5 font-mono text-[10.5px] text-[#cfe2f7] leading-relaxed space-y-0.5"
          >
            <div v-for="(line, idx) in game.recentLogs" :key="idx" class="break-all">
              {{ line }}
            </div>
          </div>

          <!-- 6-Stage Milestone Progress Bar (dimmed & disabled offline) -->
          <div
            v-if="milestones[game.id]?.current"
            class="border rounded-[11px] px-3 py-2.5"
            :class="game.online ? 'border-[#e3ecf7] bg-[#f7faff]' : 'border-[#e6ecf3] bg-[#f7f9fc] opacity-65'"
          >
            <div class="mb-1.5 flex items-center justify-between gap-2 text-[11.5px]">
              <span class="truncate font-bold" :class="game.online ? 'text-[#1d5fb8]' : 'text-[#647b99]'">
                阶段 {{ milestones[game.id].current.stage }}/{{ milestones[game.id].dag?.length || milestones[game.id].totalStages || 6 }} · {{ milestones[game.id].current.title }}
              </span>
              <button
                v-if="game.online"
                class="shrink-0 text-[11px] text-[#1d5fb8] font-semibold hover:underline"
                title="确认当前阶段已达标并推进至下一阶段"
                @click="void handleAdvanceMilestone(game.id)"
              >
                晋升阶段 →
              </button>
              <span v-else class="shrink-0 text-[10.5px] text-[#93a4ba]">
                离线禁用
              </span>
            </div>
            <div v-if="milestones[game.id].dag?.length" class="grid grid-cols-6 gap-1.5">
              <span
                v-for="st in milestones[game.id].dag"
                :key="st.id"
                class="h-[5px] rounded-full transition-all"
                :class="st.stage < milestones[game.id].current.stage
                  ? (game.online ? 'bg-[#1d5fb8]' : 'bg-[#90a9c9]')
                  : st.stage === milestones[game.id].current.stage
                    ? (game.online ? 'bg-[#64a5f5]' : 'bg-[#bfd0e6]')
                    : 'bg-[#e1eaf5]'"
                :title="`${st.id}: ${st.title}`"
              />
            </div>
          </div>
        </div>

        <!-- Clear single primary action, no contradictory "启动执行器" when running -->
        <div class="mt-3.5 flex items-center gap-2">
          <template v-if="game.executorRunning">
            <button
              class="h-9 flex-1 rounded-[10px] bg-[#1d5fb8] px-3.5 text-[12.5px] text-white font-semibold shadow-[0_2px_8px_rgba(29,95,184,0.22)] transition hover:bg-[#1953a1]"
              @click="toggleLogs(game.id)"
            >
              {{ expandedLogsGameId === game.id ? '收起实况日志' : '查看实况日志' }}
            </button>
            <button
              class="h-9 border border-[#d5e1f0] rounded-[10px] bg-white px-3.5 text-[12.5px] text-[#314b6e] font-semibold transition hover:bg-[#f4f7fc]"
              @click="emit('toggleExecutor', game.id, 'restart')"
            >
              重启
            </button>
            <button
              class="h-9 border border-[#f5c6cb] rounded-[10px] bg-[#fff5f5] px-3.5 text-[12.5px] text-[#b83244] font-semibold transition hover:bg-[#ffe8eb]"
              @click="emit('toggleExecutor', game.id, 'stop')"
            >
              停止
            </button>
          </template>
          <template v-else-if="game.online">
            <button
              class="h-9 flex-1 rounded-[10px] bg-[#1d5fb8] px-3.5 text-[12.5px] text-white font-semibold shadow-[0_2px_8px_rgba(29,95,184,0.22)] transition hover:bg-[#1953a1]"
              @click="emit('toggleExecutor', game.id, 'start')"
            >
              启动执行器
            </button>
            <button
              class="h-9 border border-[#d5e1f0] rounded-[10px] bg-white px-3.5 text-[12.5px] text-[#314b6e] font-medium transition hover:bg-[#f4f7fc]"
              @click="emit('launchClient', game.id)"
            >
              切到游戏
            </button>
          </template>
          <template v-else>
            <button
              class="h-9 flex-1 border border-[#dfe7f1] rounded-[10px] bg-[#eef2f7] px-3.5 text-[12.5px] text-[#627896] font-medium transition hover:bg-[#e4ebf4]"
              @click="emit('launchClient', game.id)"
            >
              启动游戏
            </button>
            <button
              class="h-9 border border-[#d5e1f0] rounded-[10px] bg-white px-3.5 text-[12.5px] text-[#677d99] font-medium opacity-65 transition hover:opacity-100"
              @click="emit('toggleExecutor', game.id, 'start')"
            >
              启动执行器
            </button>
          </template>
        </div>
      </article>
    </div>

    <!-- Daily Grind Module -->
    <div v-if="daily" class="border border-[#e1e9f4] rounded-2xl bg-white p-4 shadow-[0_2px_10px_rgba(17,58,125,0.04)]">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-xs text-[#122645] font-semibold">
            每日代肝模块（原神 · 崩坏：星穹铁道）
          </h3>
          <p class="mt-0.5 text-[11px] text-[#677d99]">
            BetterGI 引擎：{{ daily.betterGiReady ? `已就绪 (${daily.betterGiRoot || 'C:\\Program Files\\BetterGI'})` : '未检测到本地可执行文件（可记录台账）' }}
            <span v-if="daily.betterGiReady && daily.gameExeExists === false" class="text-amber-600">
              · 原神路径待校准
            </span>
            <span v-else-if="daily.betterGiReady && daily.gameExeExists" class="text-[#1d5fb8]">
              · 原神已关联
            </span>
          </p>
        </div>
        <div class="flex gap-2">
          <button
            class="border border-[#cfe0f7] rounded-full bg-[#eef5ff] px-3 py-1 text-[11px] text-[#1d5fb8] font-medium hover:bg-[#e1eeff]"
            @click="emit('quickMission', '先查看今日原神代肝台账并对 BetterGI 做一次只读体检（daily_status + bgi_doctor），根据就绪情况汇报或决定下一步。')"
          >
            一键代肝巡检
          </button>
          <button
            class="border border-[#d5e1f0] rounded-full bg-white px-2.5 py-1 text-[11px] text-[#4f6380] hover:bg-[#f4f7fc]"
            @click="void refreshDaily()"
          >
            刷新
          </button>
        </div>
      </div>
      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div
          v-for="(info, key) in daily.ledger"
          :key="key"
          class="border border-[#e4ecf7] rounded-xl bg-[#f7faff] p-3 text-[11px]"
        >
          <div class="flex items-center justify-between text-[#122645] font-semibold">
            <span>{{ key === 'genshin' ? '原神 Genshin' : '崩坏：星穹铁道' }}</span>
            <span class="border border-[#cfe0f7] rounded-full bg-white px-2 py-0.5 text-[10px] text-[#1d5fb8] font-normal">
              {{ info.status }} · {{ info.lastRunDate || '未运行' }}
            </span>
          </div>
          <p class="mt-1 text-[#4c6280]">
            {{ info.summary }}
          </p>
          <div class="mt-2 flex flex-wrap gap-1">
            <span
              v-for="t in info.tasks"
              :key="t"
              class="border border-[#e1e9f4] rounded-md bg-white px-2 py-0.5 text-[10px] text-[#647b99]"
            >
              {{ t }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- Window Capture Picker -->
    <div class="border border-[#e1e9f4] rounded-2xl bg-white p-4 shadow-[0_2px_10px_rgba(17,58,125,0.04)]">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-xs text-[#122645] font-semibold">
            桌面窗口一键投屏（支持多开并排）
          </h3>
          <p class="mt-0.5 text-[11px] text-[#677d99]">
            点击任意运行中的游戏窗口即可推流到直播间主屏；再次点击取消投屏。
          </p>
        </div>
        <button
          class="border border-[#cfe0f7] rounded-full bg-[#eef5ff] px-3.5 py-1 text-xs text-[#1d5fb8] font-medium transition hover:bg-[#e1eeff] disabled:opacity-50"
          :disabled="loadingWindows"
          @click="emit('refreshWindows')"
        >
          {{ loadingWindows ? '扫描中…' : '扫描桌面窗口' }}
        </button>
      </div>

      <div v-if="windows.length === 0" class="border border-[#dde5f0] rounded-xl border-dashed bg-[#f7f9fc] p-6 text-center text-xs text-[#7c90aa]">
        暂未扫描到窗口，点击右侧「扫描桌面窗口」列出当前可见窗口。
      </div>

      <div v-else class="grid grid-cols-2 gap-3 lg:grid-cols-4 sm:grid-cols-3">
        <button
          v-for="win in windows"
          :key="win.id"
          class="group flex flex-col overflow-hidden border rounded-xl text-left transition"
          :class="isCaptured(win.id)
            ? 'border-[#1d5fb8] bg-[#eef5ff] ring-2 ring-[#bfdbfe]'
            : win.gameHint
              ? 'border-[#9ec5f7] bg-[#f7faff] hover:border-[#1d5fb8]'
              : 'border-[#e1e9f4] bg-white hover:border-[#9ec5f7]'"
          @click="emit('toggleCapture', win)"
        >
          <div class="relative aspect-video w-full overflow-hidden bg-slate-100">
            <img :src="win.thumbnailDataUrl" :alt="win.name" class="h-full w-full object-cover transition group-hover:scale-105">
            <span
              v-if="win.gameHint"
              class="absolute left-2 top-2 rounded-full bg-[#1d5fb8]/90 px-2 py-0.5 text-[9px] text-white font-medium"
            >
              {{ win.gameHint }}
            </span>
            <span
              v-if="isCaptured(win.id)"
              class="absolute right-2 top-2 rounded-full bg-[#14b886] px-2 py-0.5 text-[9px] text-white font-medium"
            >
              投屏中
            </span>
          </div>
          <div class="truncate px-2.5 py-2 text-[11px] text-[#314b6e] font-medium">
            {{ win.name }}
          </div>
        </button>
      </div>
    </div>

    <!-- Floating ephemeral Toast (auto-clears in 3.5s) -->
    <Transition name="toast-pop">
      <div
        v-if="fleetNotice"
        class="pointer-events-none fixed bottom-5 left-1/2 z-50 flex items-center gap-2 rounded-full bg-[#102a4e] px-4 py-2 text-xs text-white font-medium shadow-[0_10px_28px_rgba(16,42,78,0.28)] -translate-x-1/2"
      >
        <span class="text-[#38e0a7] font-bold">✓</span>
        <span>{{ fleetNotice }}</span>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.toast-pop-enter-active,
.toast-pop-leave-active {
  transition: all 0.22s ease;
}
.toast-pop-enter-from,
.toast-pop-leave-to {
  opacity: 0;
  transform: translate(-50%, 10px);
}
</style>
