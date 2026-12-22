<script setup lang="ts">
import { useUsageStore } from '@proj-airi/stage-ui/stores/usage'
import { computed } from 'vue'

const usage = useUsageStore()

const today = computed(() => usage.today)
const all = computed(() => usage.summary)

/** Newest rounds first, with the model that answered and what it cost. */
const recent = computed(() => usage.records.slice(0, 12))

function money(value: number) {
  if (!value)
    return '$0'
  if (value < 0.01)
    return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

function tokens(value: number | undefined) {
  if (value == null)
    return '—'
  if (value < 1000)
    return String(value)
  if (value < 1_000_000)
    return `${(value / 1000).toFixed(1)}k`
  return `${(value / 1_000_000).toFixed(2)}M`
}

function clock(at: number) {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const models = computed(() => Object.entries(all.value.byModel)
  .sort((a, b) => (b[1].inputTokens + b[1].outputTokens) - (a[1].inputTokens + a[1].outputTokens))
  .slice(0, 6))
</script>

<template>
  <div class="h-full w-full flex flex-col gap-3 rounded-xl bg-[rgba(24,24,28,0.82)] p-3 text-neutral-100 backdrop-blur-md">
    <div class="flex items-baseline justify-between">
      <div class="text-sm font-medium">
        用量台账
      </div>
      <button
        class="rounded px-2 py-0.5 text-[11px] text-neutral-400 transition hover:bg-white/10 hover:text-neutral-200"
        @click="usage.clear()"
      >
        清空
      </button>
    </div>

    <div class="grid grid-cols-3 gap-2 text-center">
      <div class="rounded-lg bg-white/5 p-2">
        <div class="text-[10px] text-neutral-400">
          今天
        </div>
        <div class="text-sm font-medium">
          {{ money(today.costUsd) }}
        </div>
        <div class="text-[10px] text-neutral-500">
          {{ today.rounds }} 轮
        </div>
      </div>
      <div class="rounded-lg bg-white/5 p-2">
        <div class="text-[10px] text-neutral-400">
          累计
        </div>
        <div class="text-sm font-medium">
          {{ money(all.costUsd) }}
        </div>
        <div class="text-[10px] text-neutral-500">
          {{ all.rounds }} 轮
        </div>
      </div>
      <div class="rounded-lg bg-white/5 p-2">
        <div class="text-[10px] text-neutral-400">
          Token
        </div>
        <div class="text-sm font-medium">
          {{ tokens(all.totalTokens) }}
        </div>
        <div class="text-[10px] text-neutral-500">
          入 {{ tokens(all.inputTokens) }} / 出 {{ tokens(all.outputTokens) }}
        </div>
      </div>
    </div>

    <div v-if="models.length" class="flex flex-col gap-1">
      <div class="text-[11px] text-neutral-400">
        按模型
      </div>
      <div
        v-for="[model, stat] in models"
        :key="model"
        class="rounded-md bg-white/5 px-2 py-1 text-[11px]"
      >
        <div class="flex justify-between">
          <span class="truncate opacity-90">{{ model }}</span>
          <span class="ml-2 shrink-0 text-neutral-400">{{ money(stat.costUsd) }}</span>
        </div>
        <div class="text-[10px] text-neutral-500">
          {{ stat.rounds }} 轮 · 入 {{ tokens(stat.inputTokens) }} · 出 {{ tokens(stat.outputTokens) }}
        </div>
      </div>
    </div>

    <div class="min-h-0 flex-1 flex flex-col gap-1 overflow-auto">
      <div class="text-[11px] text-neutral-400">
        最近
      </div>
      <div v-if="!recent.length" class="text-[11px] text-neutral-500">
        还没有记录。和她聊一句就会出现在这里。
      </div>
      <div
        v-for="(record, index) in recent"
        :key="`${record.at}-${index}`"
        class="flex items-baseline justify-between rounded-md px-2 py-1 text-[11px] odd:bg-white/5"
      >
        <span class="truncate opacity-80">{{ clock(record.at) }} · {{ record.model }}</span>
        <span class="ml-2 shrink-0 text-neutral-400">
          {{ tokens(record.totalTokens ?? ((record.inputTokens ?? 0) + (record.outputTokens ?? 0))) }}
        </span>
      </div>
    </div>

    <div class="text-[10px] leading-tight text-neutral-500">
      花费是按单价表估的，token 数是模型报的。单价表在 stores/usage.ts 里改。
    </div>
  </div>
</template>
