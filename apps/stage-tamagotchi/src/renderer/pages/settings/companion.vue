<route lang="yaml">
meta:
  layout: settings
  title: 伴侣
  subtitle: 设置
  description: 她怎么过日子：住在哪、记什么、花多少、什么时候换新窗口
  icon: i-solar:heart-bold-duotone
  settingsEntry: true
  order: 2
  stageTransition:
    name: slide
    pageSpecificAvailable: true
</route>

<script setup lang="ts">
import { useLocalStorage } from '@vueuse/core'
import { computed, onMounted, ref } from 'vue'

import { useModelRolesStore } from '@proj-airi/stage-ui/stores/model-roles'
import { useMemoryStore } from '@proj-airi/stage-ui/stores/memory'
import { useProviderStore } from '@proj-airi/stage-ui/stores/providers/provider'

/**
 * 「伴侣」分区。
 *
 * 这个页面不新造状态：每一格都直接读写那些 store / composable 已经在用的 localStorage 键，
 * 所以在这里改等同于在代码里改，重启后保持。写进 localStorage 的键名必须和读取方完全一致，
 * 否则会出现「界面上是开的，实际没生效」——这类错我在这个项目里踩过不止一次。
 */

// Merged groups and their undo. The log is what makes 「合并」 a reversible edit instead of a
// one-way compression: it holds the description/body/time of every entry the merge absorbed.
const memory = useMemoryStore()
const mergedGroups = computed(() => memory.mergeLog ?? [])
const splitNote = ref('')

async function splitMergedGroup(mergedId: string) {
  const result = await memory.split(mergedId)
  splitNote.value = result.ok ? `拆回去了：${result.restored} 条` : `没拆：${result.reason}`
}

/**
 * 模型分工。
 *
 * `settings/model-roles` 一直是 `{}`：代码里 surface/memoryWrite/ops 三个角色一直都在用，
 * 却没有任何地方能选，所以在界面上只能看到一个开不了的开关。这里补上选择本身。
 */
const modelRoles = useModelRolesStore()
const providerStore = useProviderStore()
const chatProviders = computed(() => providerStore.configuredChatProvidersMetadata ?? [])

interface RoleRow {
  id: 'surface' | 'memoryWrite' | 'ops'
  label: string
  hint: string
  providerId: string
  model: string
}

const roleRows = ref<RoleRow[]>([])

function modelsOf(providerId: string) {
  if (!providerId)
    return []
  return providerStore.getModelsForProvider(providerId) ?? []
}

function readRoles() {
  const current = modelRoles.sanitized()
  roleRows.value = ([
    { id: 'surface', label: '先开口', hint: '说那句话要快，所以别选最大的' },
    { id: 'memoryWrite', label: '记笔记', hint: '把聊天整理成记忆' },
    { id: 'ops', label: '看时机', hint: '判断该不该主动找你' },
  ] as const).map(row => ({
    ...row,
    providerId: current[row.id]?.providerId ?? '',
    model: current[row.id]?.model ?? '',
  }))
}

function applyRole(row: RoleRow) {
  // 选了一半不算：provider 换了但模型还没选时，保留旧角色，避免写到一半的配置被当成真的。
  if (row.providerId && row.model)
    modelRoles.setRole(row.id, { providerId: row.providerId, model: row.model })
  else
    modelRoles.setRole(row.id, null)
}

function onRoleProviderChange(row: RoleRow) {
  row.model = ''
  modelRoles.setRole(row.id, null)
}

onMounted(readRoles)

const worldEnabled = useLocalStorage('settings/world/enabled', false)
const worldCity = useLocalStorage('settings/world/city', '')
const worldOwnerName = useLocalStorage('settings/world/owner-name', '主人')

const extractionEnabled = useLocalStorage('settings/memory-extraction/enabled', true)
const qqSoak = useLocalStorage('settings/memory/qq/enabled', false)
const imageMemory = useLocalStorage('settings/memory/images', true)

const slimTools = useLocalStorage('settings/tools/slim', true)
const digestTools = useLocalStorage('settings/tools/digest', true)

const turnoverEnabled = useLocalStorage('settings/session-turnover/enabled', false)
const turnoverMaxMessages = useLocalStorage('settings/session-turnover/max-messages', 200)
const turnoverMaxAgeHours = useLocalStorage('settings/session-turnover/max-age-hours', 8)

const autoSend = useLocalStorage('settings/hearing/auto-send-enabled', true)
const voiceId = useLocalStorage('settings/speech/voice', '')

// 语音双轨：她偶尔先出声说一句短的，再把想说的打出来。
// 键名必须和 surface-opening-voice.ts 里读的完全一致（settings/surface-opening/enabled），
// 否则界面是开的、实际没生效——这个项目里踩过不止一次。
const surfaceOpening = useLocalStorage('settings/surface-opening/enabled', false)

const verdict = ref<string>('')
const checking = ref(false)

async function checkTurnover() {
  checking.value = true
  try {
    const check = (globalThis as Record<string, unknown>).__airiTurnoverCheck as undefined | (() => Promise<unknown>)
    if (typeof check !== 'function') {
      verdict.value = '应用还没跑起来这套检查（新手窗口里没有这个钩子）。'
      return
    }
    const out = await check()
    verdict.value = JSON.stringify(out)
  }
  catch (error) {
    verdict.value = String(error)
  }
  finally {
    checking.value = false
  }
}

onMounted(() => { void checkTurnover() })

const worldSummary = computed(() => worldEnabled.value ? `住在 ${worldCity.value || '（未填城市）'}，叫你 ${worldOwnerName.value || '主人'}` : '世界层关闭：她没有「现在几点、在哪」的概念')
</script>

<template>
  <div :class="['flex flex-col gap-4 pb-8']">
    <p :class="['text-sm text-neutral-500 dark:text-neutral-400']">
      这里的开关就是她在用的那些开关，改完立刻生效，不需要重启。
    </p>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-1 text-base font-medium']">她住在哪</h2>
      <p :class="['mb-3 text-xs text-neutral-500 dark:text-neutral-400']">{{ worldSummary }}</p>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>知道现在是几点、自己在哪</span>
        <input v-model="worldEnabled" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>城市</span>
        <input v-model="worldCity" type="text" placeholder="例如 上海" :class="['w-40 rounded-lg bg-white px-3 py-1.5 text-right dark:bg-neutral-900']">
      </label>
      <label :class="['flex items-center justify-between gap-3']">
        <span>她怎么叫你</span>
        <input v-model="worldOwnerName" type="text" placeholder="主人" :class="['w-40 rounded-lg bg-white px-3 py-1.5 text-right dark:bg-neutral-900']">
      </label>
    </section>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-3 text-base font-medium']">她记什么</h2>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>聊完自己归档值得记的事</span>
        <input v-model="extractionEnabled" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>把 QQ 群里你说过的事也记下来</span>
        <input v-model="qqSoak" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <label :class="['flex items-center justify-between gap-3']">
        <span>看过的图记住内容（同一张不再重看）</span>
        <input v-model="imageMemory" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
    </section>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-1 text-base font-medium']">她怎么说话</h2>
      <p :class="['mb-3 text-xs text-neutral-500 dark:text-neutral-400']">
        开了之后她会先出声说一句（不超过 24 字），再把想说的打出来。那句最多等 2.5 秒，等不到就不出声、直接打字。
      </p>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>偶尔先出声说一句</span>
        <input v-model="surfaceOpening" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        她得用另一个模型来说这句，否则同一句话要问两遍、还要等两遍。下面给她自己挑一个：
      </p>
      <div :class="['mt-3 space-y-2']">
        <label
          v-for="row in roleRows"
          :key="row.id"
          :class="['flex flex-wrap items-center gap-2 text-sm']"
        >
          <span :class="['w-16 shrink-0 text-neutral-500 dark:text-neutral-400']">{{ row.label }}</span>
          <select
            v-model="row.providerId"
            :class="['min-w-0 flex-1 rounded-lg bg-white px-2 py-1.5 text-sm dark:bg-neutral-900']"
            @change="onRoleProviderChange(row)"
          >
            <option value="">跟主模型一样</option>
            <option v-for="provider in chatProviders" :key="provider.id" :value="provider.id">
              {{ provider.name ?? provider.id }}
            </option>
          </select>
          <select
            v-model="row.model"
            :disabled="!row.providerId"
            :class="['min-w-0 flex-1 rounded-lg bg-white px-2 py-1.5 text-sm disabled:opacity-50 dark:bg-neutral-900']"
            @change="applyRole(row)"
          >
            <option value="">选模型</option>
            <option v-for="model in modelsOf(row.providerId)" :key="model.id" :value="model.id">
              {{ model.name ?? model.id }}
            </option>
          </select>
        </label>
        <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
          {{ roleRows.find(row => row.id === 'surface')?.hint }}。空着就是跟主模型一样，也就是不开口。
        </p>
      </div>
    </section>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-1 text-base font-medium']">合并过的记忆</h2>
      <p :class="['mb-3 text-xs text-neutral-500 dark:text-neutral-400']">
        同一件事的几条会被合成一句。合成是可以拆的——拆回去就是原来那几条，原文和时间都不变。
      </p>
      <p v-if="!mergedGroups.length" :class="['text-sm text-neutral-500 dark:text-neutral-400']">还没有合并过。</p>
      <ul v-else :class="['space-y-2']">
        <li v-for="group in mergedGroups" :key="group.mergedId" :class="['flex items-start justify-between gap-3']">
          <div>
            <p :class="['text-sm']">{{ group.description }}</p>
            <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
              由 {{ group.sources.length }} 条合成 · {{ new Date(group.at).toLocaleString() }}
            </p>
          </div>
          <button
            :class="['shrink-0 rounded-lg bg-white px-3 py-1.5 text-sm dark:bg-neutral-900']"
            @click="splitMergedGroup(group.mergedId)"
          >
            拆回去
          </button>
        </li>
      </ul>
      <p v-if="splitNote" :class="['mt-2 text-xs text-neutral-500 dark:text-neutral-400']">{{ splitNote }}</p>
    </section>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-1 text-base font-medium']">每轮花多少</h2>
      <p :class="['mb-3 text-xs text-neutral-500 dark:text-neutral-400']">关掉会更聪明一点、也更贵；开着省 token，但她可能少知道几个冷门工具。</p>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>只带常用工具（瘦身）</span>
        <input v-model="slimTools" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <label :class="['flex items-center justify-between gap-3']">
        <span>工具说明只留第一句</span>
        <input v-model="digestTools" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
    </section>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-1 text-base font-medium']">聊太长就换个窗口</h2>
      <p :class="['mb-3 text-xs text-neutral-500 dark:text-neutral-400']">换的时候她会写一张交接条带过去，旧窗口不再说话。</p>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>允许她自己换</span>
        <input v-model="turnoverEnabled" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>消息超过</span>
        <input v-model.number="turnoverMaxMessages" type="number" min="20" step="10" :class="['w-24 rounded-lg bg-white px-3 py-1.5 text-right dark:bg-neutral-900']">
      </label>
      <label :class="['flex items-center justify-between gap-3']">
        <span>或者聊了超过（小时）</span>
        <input v-model.number="turnoverMaxAgeHours" type="number" min="1" step="1" :class="['w-24 rounded-lg bg-white px-3 py-1.5 text-right dark:bg-neutral-900']">
      </label>
      <div :class="['mt-3 flex items-center gap-3']">
        <button
          :class="['rounded-lg bg-pink-500 px-3 py-1.5 text-sm text-white disabled:opacity-50']"
          :disabled="checking"
          @click="checkTurnover"
        >
          {{ checking ? '检查中…' : '现在检查一次' }}
        </button>
        <code :class="['text-xs text-neutral-500 dark:text-neutral-400']">{{ verdict }}</code>
      </div>
    </section>

    <section :class="['rounded-xl bg-neutral-100/70 p-4 dark:bg-neutral-800/50']">
      <h2 :class="['mb-3 text-base font-medium']">说话</h2>
      <label :class="['mb-2 flex items-center justify-between gap-3']">
        <span>说完直接发出去（不用再按回车）</span>
        <input v-model="autoSend" type="checkbox" :class="['size-5 accent-pink-500']">
      </label>
      <div :class="['flex items-center justify-between gap-3']">
        <span>音色</span>
        <code :class="['text-xs text-neutral-500 dark:text-neutral-400']">{{ voiceId || '（默认）' }}</code>
      </div>
      <p :class="['mt-2 text-xs text-neutral-500 dark:text-neutral-400']">换音色要重选语音来源，这里只读——避免出现「界面上换了、实际没换」。</p>
    </section>
  </div>
</template>
