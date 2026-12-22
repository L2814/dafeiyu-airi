<script setup lang="ts">
import type { ElectronGameCenterExecutorRole } from '../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { electronGameCenterGetStatus, electronGameCenterSetExecutorModel, electronStardewLaunch } from '../../shared/eventa'
import { useStardewPlayStore } from '../stores/stardew-play'

const { t } = useI18n()
const getStatus = useElectronEventaInvoke(electronGameCenterGetStatus)
const setExecutorModel = useElectronEventaInvoke(electronGameCenterSetExecutorModel)
const launchStardew = useElectronEventaInvoke(electronStardewLaunch)
const play = useStardewPlayStore()
const status = ref<Awaited<ReturnType<typeof getStatus>>>()
const busy = ref(false)
const executorBusy = ref(false)
const modelBusy = ref(false)
const error = ref('')
const plannedGames = computed(() => status.value?.supportedGames.filter(game => game.status === 'planned') ?? [])
const gameOn = computed(() => status.value?.stardew.mcpPortListening === true)
const bridgeOn = computed(() => status.value?.stardew.mcpReady === true)
const executorOn = computed(() => play.active || play.state === 'starting')
const executorTone = computed(() => {
  if (play.state === 'error')
    return 'danger'
  if (executorOn.value)
    return 'success'
  return 'idle'
})
const hint = computed(() => {
  if (!status.value)
    return t('tamagotchi.stage.games.loading')
  if (!bridgeOn.value)
    return t('tamagotchi.stage.games.hint-launch')
  if (!executorOn.value)
    return t('tamagotchi.stage.games.hint-executor')
  return t('tamagotchi.stage.games.hint-running')
})
let timer: ReturnType<typeof setInterval> | undefined

async function refresh() {
  try {
    status.value = await getStatus()
    error.value = ''
    if (status.value.stardew.mcpReady)
      await play.poll()
  }
  catch {
    status.value = undefined
    error.value = t('tamagotchi.stage.games.errors.status')
  }
}

async function startGame() {
  busy.value = true
  error.value = ''
  try {
    const result = await launchStardew()
    if (!result.mcpReady)
      error.value = result.error || t('tamagotchi.stage.games.errors.launch')
    await refresh()
  }
  catch {
    error.value = t('tamagotchi.stage.games.errors.launch')
  }
  finally {
    busy.value = false
  }
}

async function toggleExecutor() {
  if (!bridgeOn.value || executorBusy.value)
    return
  executorBusy.value = true
  try {
    if (executorOn.value) {
      await play.stop()
      return
    }
    const result = await play.start()
    if (!result.ok)
      error.value = result.error || t('tamagotchi.stage.games.errors.executor')
  }
  finally {
    executorBusy.value = false
  }
}

async function onModelChange(role: ElectronGameCenterExecutorRole, model: string) {
  const current = role === 'planner' ? status.value?.executor.plannerModel : status.value?.executor.model
  if (!model || model === current || modelBusy.value)
    return
  modelBusy.value = true
  error.value = ''
  try {
    status.value = await setExecutorModel({ role, model })
  }
  catch {
    error.value = t('tamagotchi.stage.games.errors.status')
  }
  finally {
    modelBusy.value = false
  }
}

onMounted(() => {
  void refresh()
  timer = setInterval(() => void refresh(), 4000)
})
onUnmounted(() => {
  if (timer)
    clearInterval(timer)
})
</script>

<template>
  <div :class="['mx-auto max-w-4xl', 'text-neutral-800']">
    <header :class="['mb-5 flex flex-wrap items-start justify-between gap-4', 'border-b border-neutral-200 pb-5']">
      <div>
        <h1 class="text-2xl font-semibold">
          {{ t('tamagotchi.stage.games.title') }}
        </h1>
        <p :class="['mt-2 max-w-xl text-sm', 'text-neutral-600']">
          {{ t('tamagotchi.stage.games.description') }}
        </p>
      </div>
      <div :class="['flex flex-wrap gap-2']">
        <button
          :class="['rounded-lg px-4 py-2 text-sm font-medium', 'bg-primary-600 text-white hover:bg-primary-700', 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600', 'disabled:cursor-not-allowed disabled:opacity-50']"
          type="button"
          :disabled="busy || gameOn"
          @click="startGame"
        >
          {{ busy ? t('tamagotchi.stage.games.starting') : gameOn ? t('tamagotchi.stage.games.game-running') : t('tamagotchi.stage.games.start-game') }}
        </button>
        <button
          :class="['rounded-lg px-4 py-2 text-sm font-medium', 'border border-neutral-300 bg-white text-neutral-800 hover:bg-neutral-50', 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600', 'disabled:cursor-not-allowed disabled:opacity-50']"
          type="button"
          :disabled="!bridgeOn || executorBusy"
          @click="toggleExecutor"
        >
          {{ executorOn ? t('tamagotchi.stage.games.stop-executor') : t('tamagotchi.stage.games.start-executor') }}
        </button>
      </div>
    </header>

    <p :class="['mb-4 rounded-lg px-3 py-2 text-sm', 'bg-neutral-100 text-neutral-700']" role="status">
      <span class="font-medium">{{ t('tamagotchi.stage.games.next-step') }}</span>
      <span class="mx-1">·</span>
      <span>{{ hint }}</span>
    </p>

    <p v-if="error" :class="['mb-4 rounded-lg px-3 py-2 text-sm', 'bg-red-50 text-red-800']" role="alert">
      {{ error }}
    </p>
    <p v-if="play.lastError" :class="['mb-4 rounded-lg px-3 py-2 text-sm', 'bg-red-50 text-red-800']" role="status">
      {{ play.lastError }}
    </p>

    <section :class="['rounded-xl bg-white p-5', 'shadow-sm']" :aria-label="t('tamagotchi.stage.games.stardew.title')">
      <div :class="['flex flex-wrap items-center justify-between gap-3']">
        <div>
          <h2 class="text-lg font-medium">
            {{ t('tamagotchi.stage.games.stardew.title') }}
          </h2>
          <p :class="['mt-1 max-w-xl text-sm', 'text-neutral-600']">
            {{ t('tamagotchi.stage.games.stardew.description') }}
          </p>
        </div>
        <span
          :class="[
            'rounded-full px-2.5 py-1 text-xs font-medium',
            bridgeOn ? 'bg-green-100 text-green-800' : 'bg-neutral-100 text-neutral-700',
          ]"
        >
          {{ bridgeOn ? t('tamagotchi.stage.games.connected') : t('tamagotchi.stage.games.disconnected') }}
        </span>
      </div>

      <dl :class="['mt-5 grid grid-cols-2 gap-x-5 gap-y-4 text-sm', 'sm:grid-cols-3']">
        <div>
          <dt :class="['flex items-center gap-2', 'text-neutral-600']">
            <span
              :class="[
                'inline-block h-2 w-2 rounded-full',
                gameOn ? 'bg-green-500' : 'bg-neutral-300',
              ]"
              aria-hidden="true"
            />
            {{ t('tamagotchi.stage.games.mcp-port') }}
          </dt>
          <dd class="mt-1 font-medium">
            {{ status ? (gameOn ? t('tamagotchi.stage.games.listening') : t('tamagotchi.stage.games.not-listening')) : t('tamagotchi.stage.games.loading') }}
          </dd>
        </div>
        <div>
          <dt :class="['flex items-center gap-2', 'text-neutral-600']">
            <span
              :class="[
                'inline-block h-2 w-2 rounded-full',
                bridgeOn ? 'bg-green-500' : 'bg-neutral-300',
              ]"
              aria-hidden="true"
            />
            {{ t('tamagotchi.stage.games.mcp-session') }}
          </dt>
          <dd class="mt-1 font-medium">
            {{ status ? (bridgeOn ? t('tamagotchi.stage.games.connected') : t('tamagotchi.stage.games.disconnected')) : t('tamagotchi.stage.games.loading') }}
          </dd>
        </div>
        <div>
          <dt :class="['flex items-center gap-2', 'text-neutral-600']">
            <span
              :class="[
                'inline-block h-2 w-2 rounded-full',
                executorTone === 'danger' ? 'bg-red-500' : executorTone === 'success' ? 'bg-green-500' : 'bg-neutral-300',
              ]"
              aria-hidden="true"
            />
            {{ t('tamagotchi.stage.games.executor') }}
          </dt>
          <dd class="mt-1 font-medium">
            {{ t(`tamagotchi.stage.games.executor-state.${play.state}`) }}
          </dd>
        </div>
        <div :class="['col-span-2 min-w-0', 'sm:col-span-3']">
          <dt class="text-neutral-600">
            {{ t('tamagotchi.stage.games.current-action') }}
          </dt>
          <dd class="mt-1 truncate font-medium" :title="play.currentAction || t('tamagotchi.stage.games.none')">
            {{ play.currentAction || t('tamagotchi.stage.games.none') }}
          </dd>
        </div>
        <div :class="['col-span-2 min-w-0', 'sm:col-span-3']">
          <dt class="text-neutral-600">
            <label for="executor-model">{{ t('tamagotchi.stage.games.executor-model') }}</label>
          </dt>
          <dd class="mt-1 flex flex-wrap items-center gap-3">
            <select
              id="executor-model"
              :class="['rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm', 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600', 'disabled:cursor-not-allowed disabled:opacity-50']"
              :value="status?.executor.model ?? ''"
              :disabled="modelBusy || play.state === 'starting'"
              @change="onModelChange('executor', ($event.target as HTMLSelectElement).value)"
            >
              <option v-if="!status?.executor.model" value="" disabled>
                {{ t('tamagotchi.stage.games.loading') }}
              </option>
              <option v-for="model in status?.executor.models ?? []" :key="model" :value="model">
                {{ model }}
              </option>
            </select>
            <span :class="['text-xs', 'text-neutral-600']">{{ t('tamagotchi.stage.games.executor-model-hint') }}</span>
          </dd>
        </div>
        <div :class="['col-span-2 min-w-0', 'sm:col-span-3']">
          <dt class="text-neutral-600">
            <label for="planner-model">{{ t('tamagotchi.stage.games.planner-model') }}</label>
          </dt>
          <dd class="mt-1 flex flex-wrap items-center gap-3">
            <select
              id="planner-model"
              :class="['rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm', 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600', 'disabled:cursor-not-allowed disabled:opacity-50']"
              :value="status?.executor.plannerModel ?? ''"
              :disabled="modelBusy || play.state === 'starting'"
              @change="onModelChange('planner', ($event.target as HTMLSelectElement).value)"
            >
              <option v-if="!status?.executor.plannerModel" value="" disabled>
                {{ t('tamagotchi.stage.games.loading') }}
              </option>
              <option v-for="model in status?.executor.plannerModels ?? []" :key="model" :value="model">
                {{ model }}
              </option>
            </select>
            <span :class="['text-xs', 'text-neutral-600']">{{ t('tamagotchi.stage.games.planner-model-hint') }}</span>
          </dd>
        </div>
      </dl>
    </section>

    <section :class="['mt-8 border-t border-neutral-200 pt-5']" :aria-label="t('tamagotchi.stage.games.planned-title')">
      <h2 class="text-lg font-medium">
        {{ t('tamagotchi.stage.games.planned-title') }}
      </h2>
      <ul :class="['mt-3 divide-y divide-neutral-200']">
        <li v-for="game in plannedGames" :key="game.id" :class="['flex items-center justify-between gap-4 py-3']">
          <span class="font-medium">{{ game.name }}</span>
          <span class="text-sm text-neutral-600">{{ t('tamagotchi.stage.games.planned') }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>
