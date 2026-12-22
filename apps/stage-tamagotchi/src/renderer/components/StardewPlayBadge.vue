<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed } from 'vue'

import { useStardewPlayStore } from '../stores/stardew-play'

const store = useStardewPlayStore()
const { active, turns, totalActions, currentAction, lastVoice, state } = storeToRefs(store)

const visible = computed(() => active.value || state.value === 'running')
const actionLabel = computed(() => currentAction.value || '准备中')

async function stop() {
  await store.stop('主人让她停下')
}
</script>

<template>
  <Transition name="badge-fade">
    <div v-if="visible" class="stardew-play-badge" role="status" aria-live="polite">
      <div class="stardew-play-badge__row">
        <span class="stardew-play-badge__dot" />
        <span class="stardew-play-badge__title">星露谷 · 第 {{ turns }} 轮 · {{ totalActions }} 动作</span>
        <button class="stardew-play-badge__stop" title="停止游玩" @click="stop">
          停止
        </button>
      </div>
      <div class="stardew-play-badge__action">
        正在：{{ actionLabel }}
      </div>
      <div v-if="lastVoice" class="stardew-play-badge__voice">
        {{ lastVoice }}
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.stardew-play-badge {
  position: absolute;
  left: 14px;
  bottom: 14px;
  z-index: 30;
  max-width: 280px;
  padding: 10px 12px;
  border-radius: 16px;
  border: 1px solid #e7dbc7;
  background: rgba(255, 253, 247, 0.92);
  backdrop-filter: blur(10px);
  box-shadow: 0 6px 20px rgba(94, 72, 46, 0.14);
  color: #443a2d;
  font-size: 12px;
  line-height: 1.4;
}
.stardew-play-badge__row {
  display: flex;
  align-items: center;
  gap: 7px;
}
.stardew-play-badge__dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #4f7a4f;
  box-shadow: 0 0 0 3px rgba(79, 122, 79, 0.18);
  animation: play-pulse 1.6s ease-in-out infinite;
}
.stardew-play-badge__title {
  font-weight: 600;
  flex: 1;
}
.stardew-play-badge__stop {
  border: 1px solid #e7dbc7;
  background: #fffdf7;
  color: #bf5330;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  cursor: pointer;
  transition: background 0.15s ease;
}
.stardew-play-badge__stop:hover {
  background: #f6ded2;
}
.stardew-play-badge__action {
  margin-top: 5px;
  color: #7f7260;
}
.stardew-play-badge__voice {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px dashed #e7dbc7;
  color: #5c5142;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
@keyframes play-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
.badge-fade-enter-active,
.badge-fade-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.badge-fade-enter-from,
.badge-fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
