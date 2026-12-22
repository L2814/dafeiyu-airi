<script setup lang="ts">
import { useCompanionIntroStore } from '@proj-airi/stage-ui/stores/companion-intro'
import { useWorldStore } from '@proj-airi/stage-ui/stores/modules/world'
import { computed, ref } from 'vue'

/**
 * The one-time introduction: where she lives and what to call her human.
 *
 * A card in the stage window rather than a separate widget window, because this is the only window
 * that is guaranteed to be on screen at first run and the widget path kept failing to load its page.
 */
const world = useWorldStore()
const intro = useCompanionIntroStore()

const city = ref(world.city)
const ownerName = ref(world.ownerName || '主人')
const saved = ref(false)

const canSave = computed(() => city.value.trim().length > 0 || ownerName.value.trim().length > 0)

function save() {
  world.city = city.value.trim()
  world.ownerName = ownerName.value.trim() || '主人'
  // Asking where she is implies wanting her to know it.
  world.enabled = true
  intro.finish()
  saved.value = true
  console.info('[intro] introduced', { city: world.city, ownerName: world.ownerName })
}

function later() {
  intro.finish()
}
</script>

<template>
  <div class="pointer-events-auto fixed inset-0 z-[60] flex items-center justify-center bg-black/35">
    <div class="w-[380px] flex flex-col gap-3.5 rounded-2xl border border-white/15 bg-[rgba(26,26,32,0.97)] p-5 text-neutral-100 shadow-[0_20px_60px_rgba(0,0,0,0.6)]">
      <template v-if="!saved">
        <div class="flex flex-col gap-1">
          <div class="text-sm font-medium">
            第一次见面
          </div>
          <div class="text-[11px] leading-relaxed text-neutral-400">
            她还不知道自己在哪座城市，也不知道该怎么叫你。填一次就好，只存在这台电脑上。
          </div>
        </div>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-neutral-400">你在哪座城市</span>
          <input
            v-model="city"
            class="rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-[12px] outline-none focus:border-white/30"
            placeholder="例如：杭州"
            @keydown.enter.prevent="canSave && save()"
          >
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-neutral-400">她该怎么叫你</span>
          <input
            v-model="ownerName"
            class="rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-[12px] outline-none focus:border-white/30"
            placeholder="主人"
            @keydown.enter.prevent="canSave && save()"
          >
        </label>

        <div class="mt-1 flex items-center justify-between">
          <button
            class="rounded px-2 py-1 text-[11px] text-neutral-500 transition hover:bg-white/10 hover:text-neutral-300"
            @click="later"
          >
            以后再说
          </button>
          <button
            class="rounded-md bg-white/12 px-3 py-1.5 text-[12px] transition hover:bg-white/20 disabled:opacity-40"
            :disabled="!canSave"
            @click="save"
          >
            记下了
          </button>
        </div>
      </template>

      <template v-else>
        <div class="text-sm">
          记住了。
        </div>
        <div class="text-[11px] leading-relaxed text-neutral-400">
          她以后会说「{{ city || '不知道的地方' }}」的时间，
          也会叫你「{{ ownerName || '主人' }}」。
        </div>
        <button
          class="mt-1 rounded-md bg-white/12 px-3 py-1.5 text-[12px] transition hover:bg-white/20"
          @click="saved = false"
        >
          好
        </button>
      </template>
    </div>
  </div>
</template>
