<script setup lang="ts">
import { X } from '@lucide/vue';

defineProps<{ title: string; busy: boolean }>();
defineEmits<{ close: [] }>();
</script>

<template>
  <header>
    <h2>{{ title }}</h2>
    <slot />
    <button type="button" title="关闭" aria-label="关闭" :disabled="busy" @click="$emit('close')"><X /></button>
  </header>
</template>
