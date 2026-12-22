<script setup lang="ts">
import { ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  src?: string
  kind: 'group' | 'user'
  size?: 'sm' | 'md'
}>(), {
  size: 'md',
})

const failed = ref(false)
watch(() => props.src, () => { failed.value = false })
</script>

<template>
  <span :class="['relative inline-flex shrink-0 items-center justify-center overflow-hidden text-white', size === 'sm' ? 'size-8 rounded-lg' : 'size-11 rounded-xl', kind === 'group' ? 'bg-sky-600' : 'bg-emerald-600']" aria-hidden="true">
    <img v-if="src && !failed" :src="src" alt="" class="absolute inset-0 size-full object-cover" loading="lazy" @error="failed = true">
    <span v-else :class="[kind === 'group' ? 'i-lucide-users-round' : 'i-lucide-user-round', size === 'sm' ? 'size-4' : 'size-5']" />
  </span>
</template>
