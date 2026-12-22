<script setup lang="ts">
import type { AgentOpenCodeChunk, AgentOpenCodeStatus } from '../../../shared/eventa'

import { errorMessageFrom } from '@moeru/std'
import { getElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { GhostButton } from '@proj-airi/ui'
import { onScopeDispose, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  electronOpenCodeAbort,
  electronOpenCodeChunk,
  electronOpenCodeConfigure,
  electronOpenCodePrompt,
  electronOpenCodeStatus,
} from '../../../shared/eventa'

/**
 * OpenCode slice: one provider, one session, one streamed answer.
 *
 * This page is the first visible step of moving the desktop conversation onto OpenCode. It stays inside the
 * existing app on purpose: the stable chat path keeps running until the slice answers as well as it does.
 * The provider key goes to the main process only. It is never stored on disk, and this page does not keep it
 * after a reload.
 */
const { t } = useI18n()
const context = getElectronEventaContext()

const readStatus = useElectronEventaInvoke(electronOpenCodeStatus)
const configure = useElectronEventaInvoke(electronOpenCodeConfigure)
const prompt = useElectronEventaInvoke(electronOpenCodePrompt)
const abort = useElectronEventaInvoke(electronOpenCodeAbort)

const settings = reactive({
  baseURL: 'http://127.0.0.1:7863/v1',
  apiKey: '',
  modelId: 'hy4flash-free',
})

const status = ref<AgentOpenCodeStatus>({ ready: false, workspace: '' })
const input = ref('')
const answer = ref('')
const reasoning = ref('')
const error = ref<string>()
const busy = ref(false)
let activeStream: string | undefined

function reset() {
  answer.value = ''
  reasoning.value = ''
  error.value = undefined
}

function onChunk(event: { body?: AgentOpenCodeChunk }) {
  const chunk = event.body
  if (!chunk || chunk.streamId !== activeStream)
    return
  if (chunk.kind === 'text')
    answer.value += chunk.text ?? ''
  else if (chunk.kind === 'reasoning')
    reasoning.value += chunk.text ?? ''
  else if (chunk.kind === 'error')
    error.value = chunk.text || 'OpenCode 报错'
}

const stopChunks = context.on(electronOpenCodeChunk, onChunk)
onScopeDispose(() => stopChunks())

async function save() {
  error.value = undefined
  try {
    status.value = await configure({ baseURL: settings.baseURL.trim(), apiKey: settings.apiKey.trim(), modelId: settings.modelId.trim() })
  }
  catch (caught) {
    error.value = errorMessageFrom(caught) ?? t('settings.pages.opencode.configureFailed')
  }
}

async function send() {
  const text = input.value.trim()
  if (!text || busy.value)
    return
  reset()
  busy.value = true
  activeStream = `oc-${Date.now().toString(36)}`
  input.value = ''
  try {
    const result = await prompt({ text, streamId: activeStream })
    if (!answer.value)
      answer.value = result.answer
    status.value = await readStatus()
  }
  catch (caught) {
    error.value = errorMessageFrom(caught) ?? t('settings.pages.opencode.sendFailed')
  }
  finally {
    busy.value = false
    activeStream = undefined
  }
}

async function stop() {
  try {
    await abort()
  }
  finally {
    busy.value = false
    activeStream = undefined
  }
}

void readStatus().then((value) => {
  status.value = value
})
</script>

<template>
  <div :class="['flex flex-col gap-4 p-4']">
    <section :class="['flex flex-col gap-3 rounded-lg bg-neutral-100/60 p-4 dark:bg-neutral-800/60']">
      <div :class="['text-sm font-medium']">
        {{ t('settings.pages.opencode.providerTitle') }}
      </div>
      <label :class="['flex flex-col gap-1 text-xs']">
        <span>{{ t('settings.pages.opencode.baseURL') }}</span>
        <input
          v-model="settings.baseURL"
          type="text"
          :class="['rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm dark:border-neutral-600 dark:bg-neutral-900']"
        >
      </label>
      <label :class="['flex flex-col gap-1 text-xs']">
        <span>{{ t('settings.pages.opencode.apiKey') }}</span>
        <input
          v-model="settings.apiKey"
          type="password"
          :class="['rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm dark:border-neutral-600 dark:bg-neutral-900']"
        >
      </label>
      <label :class="['flex flex-col gap-1 text-xs']">
        <span>{{ t('settings.pages.opencode.modelId') }}</span>
        <input
          v-model="settings.modelId"
          type="text"
          :class="['rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm dark:border-neutral-600 dark:bg-neutral-900']"
        >
      </label>
      <div :class="['flex items-center gap-3']">
        <GhostButton @click="save">
          {{ t('settings.pages.opencode.save') }}
        </GhostButton>
        <span :class="['text-xs text-neutral-500 dark:text-neutral-400']">
          {{ status.ready ? t('settings.pages.opencode.ready') : t('settings.pages.opencode.notReady') }}
          <template v-if="status.modelId">
            · {{ status.modelId }}
          </template>
        </span>
      </div>
      <div v-if="status.workspace" :class="['text-[11px] text-neutral-500 dark:text-neutral-400']">
        {{ status.workspace }}
      </div>
    </section>

    <section :class="['flex flex-col gap-3 rounded-lg bg-neutral-100/60 p-4 dark:bg-neutral-800/60']">
      <div :class="['text-sm font-medium']">
        {{ t('settings.pages.opencode.chatTitle') }}
      </div>
      <div :class="['min-h-24 whitespace-pre-wrap rounded-md bg-white p-3 text-sm dark:bg-neutral-900']">
        {{ answer || t('settings.pages.opencode.empty') }}
      </div>
      <details v-if="reasoning" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        <summary :class="['cursor-pointer']">
          {{ t('settings.pages.opencode.reasoning') }}
        </summary>
        <div :class="['mt-2 whitespace-pre-wrap']">
          {{ reasoning }}
        </div>
      </details>
      <div :class="['flex gap-2']">
        <input
          v-model="input"
          type="text"
          :placeholder="t('settings.pages.opencode.placeholder')"
          :class="['flex-1 rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm dark:border-neutral-600 dark:bg-neutral-900']"
          @keydown.enter="send"
        >
        <GhostButton :disabled="busy" @click="send">
          {{ busy ? t('settings.pages.opencode.running') : t('settings.pages.opencode.send') }}
        </GhostButton>
        <GhostButton v-if="busy" @click="stop">
          {{ t('settings.pages.opencode.stop') }}
        </GhostButton>
      </div>
      <div v-if="error" :class="['text-xs text-red-500']">
        {{ error }}
      </div>
    </section>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.opencode.title
  subtitleKey: settings.title
  descriptionKey: settings.pages.opencode.subtitle
  icon: i-solar:code-square-bold-duotone
  settingsEntry: true
  order: 6
</route>
