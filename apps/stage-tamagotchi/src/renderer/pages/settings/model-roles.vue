<script setup lang="ts">
import type { AgentModelRole, AgentModelRoleMap } from '../../../shared/eventa'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { Alert, GhostButton } from '@proj-airi/ui'
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  electronModelRolesList,
  electronModelRolesSet,
} from '../../../shared/eventa'

interface RoleDraft {
  model: string
  provider: string
  applyToQQ: boolean
  applyToExecutor: boolean
}

const ROLES: AgentModelRole[] = ['surface', 'deep', 'reflection', 'memoryWrite', 'ops']

const { t } = useI18n()
const listRoles = useElectronEventaInvoke(electronModelRolesList)
const setRole = useElectronEventaInvoke(electronModelRolesSet)

const draft = reactive<Record<AgentModelRole, RoleDraft>>({
  surface: { model: '', provider: '', applyToQQ: false, applyToExecutor: false },
  deep: { model: '', provider: '', applyToQQ: false, applyToExecutor: false },
  reflection: { model: '', provider: '', applyToQQ: false, applyToExecutor: false },
  memoryWrite: { model: '', provider: '', applyToQQ: false, applyToExecutor: false },
  ops: { model: '', provider: '', applyToQQ: false, applyToExecutor: false },
})

const saved = ref<AgentModelRoleMap>({})
const error = ref<string>()
const status = ref<string>()

const dirty = computed(() =>
  ROLES.some((role) => {
    const binding = saved.value[role]
    const current = draft[role]
    return (binding?.model ?? '') !== current.model.trim()
      || (binding?.provider ?? '') !== current.provider.trim()
      || (binding?.applyToQQ ?? false) !== current.applyToQQ
      || (binding?.applyToExecutor ?? false) !== current.applyToExecutor
  }),
)

function fillDraft(roles: AgentModelRoleMap) {
  saved.value = roles
  for (const role of ROLES) {
    const binding = roles[role]
    draft[role] = {
      model: binding?.model ?? '',
      provider: binding?.provider ?? '',
      applyToQQ: binding?.applyToQQ ?? false,
      applyToExecutor: binding?.applyToExecutor ?? false,
    }
  }
}

async function refresh() {
  try {
    fillDraft((await listRoles()).roles)
    error.value = undefined
  }
  catch (caught) {
    error.value = errorMessageFrom(caught) ?? 'Failed to read or save the model roles.'
  }
}

async function saveAll() {
  status.value = undefined
  try {
    let roles: AgentModelRoleMap = saved.value
    for (const role of ROLES) {
      const current = draft[role]
      const model = current.model.trim()
      const provider = current.provider.trim()
      roles = (await setRole({
        role,
        binding: model
          ? {
              model,
              provider: provider || undefined,
              applyToQQ: role === 'surface' ? current.applyToQQ : undefined,
              applyToExecutor: role === 'ops' ? current.applyToExecutor : undefined,
            }
          : null,
      })).roles
    }
    fillDraft(roles)
    error.value = undefined
    status.value = t('settings.pages.model-roles.saved')
  }
  catch (caught) {
    error.value = errorMessageFrom(caught) ?? 'Failed to read or save the model roles.'
  }
}

onMounted(refresh)
</script>

<template>
  <div :class="['flex flex-col gap-4', 'w-full max-w-6xl', 'mx-auto p-4']">
    <Alert v-if="error" tone="danger" :title="t('settings.pages.model-roles.error')">
      {{ error }}
    </Alert>

    <div :class="['text-sm text-neutral-600 dark:text-neutral-400']">
      {{ t('settings.pages.model-roles.description') }}
    </div>

    <div
      v-for="role in ROLES"
      :key="role"
      :class="[
        'flex flex-col gap-3',
        'rounded-xl bg-neutral-100 p-4 dark:bg-neutral-800',
      ]"
    >
      <div :class="['flex flex-wrap items-center gap-2']">
        <span :class="['text-base font-medium']">{{ t(`settings.pages.model-roles.roles.${role}.label`) }}</span>
        <span
          v-if="saved[role]"
          :class="['rounded-full px-2 py-0.5 text-xs', 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400']"
        >
          {{ t('settings.pages.model-roles.state.active') }}
        </span>
        <span
          v-else
          :class="['rounded-full px-2 py-0.5 text-xs', 'bg-neutral-500/15 text-neutral-500 dark:text-neutral-400']"
        >
          {{ t('settings.pages.model-roles.state.fallback') }}
        </span>
      </div>

      <div :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        {{ t(`settings.pages.model-roles.roles.${role}.description`) }}
      </div>

      <div :class="['flex flex-wrap items-center gap-2']">
        <input
          v-model="draft[role].model"
          :placeholder="t('settings.pages.model-roles.modelPlaceholder')"
          :class="[
            'min-w-48 flex-1',
            'rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900',
          ]"
        >
        <input
          v-model="draft[role].provider"
          :placeholder="t('settings.pages.model-roles.providerPlaceholder')"
          :class="[
            'min-w-32 flex-1',
            'rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900',
          ]"
        >
      </div>

      <div v-if="role === 'surface'" :class="['flex items-center gap-2 text-xs']">
        <input id="model-role-apply-qq" v-model="draft[role].applyToQQ" type="checkbox">
        <label for="model-role-apply-qq">{{ t('settings.pages.model-roles.applyToQQ') }}</label>
      </div>

      <div v-if="role === 'ops'" :class="['flex items-center gap-2 text-xs']">
        <input id="model-role-apply-executor" v-model="draft[role].applyToExecutor" type="checkbox">
        <label for="model-role-apply-executor">{{ t('settings.pages.model-roles.applyToExecutor') }}</label>
      </div>
    </div>

    <div :class="['flex flex-wrap items-center gap-3']">
      <GhostButton :disabled="!dirty" @click="saveAll">
        {{ t('settings.pages.model-roles.save') }}
      </GhostButton>
      <GhostButton :disabled="!dirty" @click="refresh">
        {{ t('settings.pages.model-roles.reset') }}
      </GhostButton>
      <span v-if="status" :class="['text-xs text-emerald-600 dark:text-emerald-400']">{{ status }}</span>
    </div>

    <div :class="['text-xs text-neutral-500 dark:text-neutral-400']">
      {{ t('settings.pages.model-roles.hint') }}
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.model-roles.title
  subtitleKey: settings.title
  descriptionKey: settings.pages.model-roles.subtitle
  icon: i-solar:cpu-bolt-bold-duotone
  settingsEntry: true
  order: 5
</route>
