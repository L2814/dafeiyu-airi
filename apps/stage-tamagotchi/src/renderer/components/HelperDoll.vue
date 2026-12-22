<script setup lang="ts">
import type { DollMood } from '../stores/helper-agent'

import { createLive2D, Live2DScene } from '@proj-airi/stage-ui-live2d'
import { useSettings } from '@proj-airi/stage-ui/stores/settings'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'

import { useHelperAgentStore } from '../stores/helper-agent'

/**
 * The "paper doll" — a second, small Live2D presence seated at the corner of the
 * stage that embodies the delegated helper agent (OpenAmika's Host doll).
 *
 * It owns an isolated Live2D context so it never fights the main stage for the
 * speech bus or emotion driver. Its mood is read straight from the helper-agent
 * store's job state; its dialogue line is the worker's latest spoken event.
 */
const helper = useHelperAgentStore()
const { dollMood, bubble, bubbleText, serverAvailable, focusJob } = storeToRefs(helper)

const settings = useSettings()
const modelSrc = computed(() => settings.stageModelSelectedUrl)

// One isolated runtime: its own expression/motion registry, no shared speech bus.
const context = createLive2D()

const MOOD_GROUPS: Record<DollMood, string[]> = {
  idle: ['Idle'],
  think: ['Think', 'Curious', 'Idle'],
  talk: ['Idle', 'Happy'],
  happy: ['Happy', 'Celebrate', 'Idle'],
  worried: ['Awkward', 'Sad', 'Idle'],
  surprise: ['Surprise', 'Question', 'Idle'],
}

function playMood(mood: DollMood) {
  const enabled = context.motions.enabled.value
  for (const group of MOOD_GROUPS[mood]) {
    const motion = enabled.find(m => m.group === group)
    if (motion) {
      void context.motions.execute(motion.fileName)
      return
    }
  }
}

// Play the current mood once the model has registered its motions, then on change.
watch(() => context.motions.enabled.value.length, (n) => {
  if (n > 0)
    playMood(dollMood.value)
})
watch(dollMood, mood => playMood(mood))

// --- compact delegate / answer panel -------------------------------------
const panelOpen = ref(false)
const taskDraft = ref('')
const answerDraft = ref('')
const busy = ref(false)
const note = ref('')

const stateLabel = computed(() => {
  const job = focusJob.value
  if (!job)
    return '待命'
  switch (job.state) {
    case 'running': return '干活中'
    case 'waiting': return '等你回话'
    case 'done': return '干完了'
    case 'error': return '出错了'
    default: return '已停'
  }
})

async function submitTask() {
  const task = taskDraft.value.trim()
  if (!task || busy.value)
    return
  busy.value = true
  note.value = ''
  try {
    await helper.delegate(task)
    taskDraft.value = ''
  }
  catch (error) {
    note.value = error instanceof Error ? error.message : String(error)
  }
  finally {
    busy.value = false
  }
}

async function submitAnswer() {
  const job = focusJob.value
  const text = answerDraft.value.trim()
  if (!job || !text || busy.value)
    return
  busy.value = true
  try {
    await helper.answer(job.id, text)
    answerDraft.value = ''
  }
  catch (error) {
    note.value = error instanceof Error ? error.message : String(error)
  }
  finally {
    busy.value = false
  }
}

async function stopJob() {
  const job = focusJob.value
  if (!job)
    return
  await helper.stop(job.id)
}

onMounted(() => {
  void helper.checkHealth()
})
</script>

<template>
  <div v-if="serverAvailable" class="helper-doll">
    <!-- the worker's latest spoken line -->
    <Transition name="doll-bubble">
      <div v-if="bubbleText" class="helper-doll__bubble">
        {{ bubbleText }}
      </div>
    </Transition>

    <Transition name="doll-bubble">
      <div v-if="panelOpen" class="helper-doll__panel">
        <!-- the doll lives inside the opened panel, mounted on demand: idle, the helper is just a
             tidy chip below, never a blank canvas box sitting on the stage. -->
        <div class="helper-doll__doll">
          <Live2DScene
            :context="context"
            :model-src="modelSrc"
            :presence="bubble"
            :paused="false"
            :ambient-light="false"
            class="helper-doll__canvas"
          />
        </div>
        <template v-if="focusJob && focusJob.state === 'waiting' && focusJob.pending">
          <p class="helper-doll__q">
            {{ focusJob.pending.text }}
          </p>
          <div class="helper-doll__row">
            <input v-model="answerDraft" class="helper-doll__input" placeholder="回它一句…" @keyup.enter="submitAnswer">
            <button class="helper-doll__btn" type="button" :disabled="busy" @click="submitAnswer">
              回
            </button>
          </div>
        </template>
        <template v-else>
          <div class="helper-doll__row">
            <input v-model="taskDraft" class="helper-doll__input" placeholder="派个活给帮手…" @keyup.enter="submitTask">
            <button class="helper-doll__btn" type="button" :disabled="busy" @click="submitTask">
              派活
            </button>
          </div>
        </template>
        <div class="helper-doll__row helper-doll__row--meta">
          <button
            v-if="focusJob && (focusJob.state === 'running' || focusJob.state === 'waiting')"
            class="helper-doll__link"
            type="button"
            @click="stopJob"
          >
            停下
          </button>
          <span v-if="focusJob?.result" class="helper-doll__result">{{ focusJob.result }}</span>
          <span v-else-if="focusJob?.error" class="helper-doll__error">{{ focusJob.error }}</span>
        </div>
        <p v-if="note" class="helper-doll__error">
          {{ note }}
        </p>
      </div>
    </Transition>

    <button
      class="helper-doll__chip"
      type="button"
      :title="panelOpen ? '收起帮手' : '派个活给帮手 Agent'"
      @click="panelOpen = !panelOpen"
    >
      <span class="helper-doll__chip-dot" :data-state="focusJob?.state || 'idle'" aria-hidden="true" />
      <span class="helper-doll__chip-label">帮手</span>
      <span class="helper-doll__chip-state">{{ stateLabel }}</span>
    </button>
  </div>
</template>

<style scoped>
.helper-doll {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  width: 168px;
  pointer-events: none;
}
.helper-doll > * {
  pointer-events: auto;
}
.helper-doll__bubble {
  max-width: 168px;
  padding: 6px 9px;
  border: 1px solid #e7dbc7;
  border-radius: 12px;
  background: #fffdf7;
  color: #5c5142;
  font-size: 11.5px;
  line-height: 1.45;
  box-shadow: 0 2px 8px rgb(120 100 70 / 0.12);
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.helper-doll__chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid #e7dbc7;
  border-radius: 999px;
  background: rgb(255 253 247 / 0.92);
  backdrop-filter: blur(8px);
  color: #5c5142;
  font-size: 12px;
  cursor: pointer;
  box-shadow: 0 3px 10px rgb(120 100 70 / 0.16);
  transition: background 0.2s ease, transform 0.2s ease;
}
.helper-doll__chip:hover {
  background: #f6ded2;
}
.helper-doll__chip:active {
  transform: scale(0.96);
}
.helper-doll__chip-label {
  font-weight: 500;
  color: #443a2d;
}
.helper-doll__chip-state {
  color: #bf5330;
  font-size: 11px;
}
.helper-doll__chip-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #b8a888;
}
.helper-doll__chip-dot[data-state='running'] {
  background: #d9a441;
  box-shadow: 0 0 0 3px rgb(217 164 65 / 18%);
}
.helper-doll__chip-dot[data-state='waiting'] {
  background: #bf5330;
  box-shadow: 0 0 0 3px rgb(191 83 48 / 16%);
}
.helper-doll__chip-dot[data-state='done'] {
  background: #4f7a4f;
}
.helper-doll__chip-dot[data-state='error'] {
  background: #b04a3a;
}
.helper-doll__doll {
  width: 100%;
  height: 120px;
  overflow: hidden;
  border: 1px solid #e7dbc7;
  border-radius: 10px;
  background: radial-gradient(circle at 50% 38%, #fffdf7 0%, #f6efe1 100%);
}
.helper-doll__canvas {
  width: 100%;
  height: 100%;
}
.helper-doll__panel {
  width: 168px;
  padding: 8px;
  border: 1px solid #e7dbc7;
  border-radius: 12px;
  background: #fffdf7;
  box-shadow: 0 3px 12px rgb(120 100 70 / 0.16);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.helper-doll__q {
  margin: 0;
  font-size: 11.5px;
  color: #5c5142;
  line-height: 1.45;
}
.helper-doll__row {
  display: flex;
  gap: 5px;
  align-items: center;
}
.helper-doll__row--meta {
  flex-wrap: wrap;
}
.helper-doll__input {
  flex: 1;
  min-width: 0;
  padding: 4px 7px;
  border: 1px solid #e7dbc7;
  border-radius: 8px;
  background: #fff;
  font-size: 11.5px;
  color: #5c5142;
}
.helper-doll__btn {
  padding: 4px 9px;
  border: 1px solid #e7dbc7;
  border-radius: 8px;
  background: #f6ded2;
  color: #bf5330;
  font-size: 11.5px;
  cursor: pointer;
}
.helper-doll__btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.helper-doll__link {
  border: none;
  background: none;
  color: #bf5330;
  font-size: 11px;
  cursor: pointer;
  text-decoration: underline;
}
.helper-doll__result {
  font-size: 11px;
  color: #4f7a4f;
  word-break: break-word;
}
.helper-doll__error {
  margin: 0;
  font-size: 11px;
  color: #b04a3a;
  word-break: break-word;
}
.doll-bubble-enter-active,
.doll-bubble-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.doll-bubble-enter-from,
.doll-bubble-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
</style>
