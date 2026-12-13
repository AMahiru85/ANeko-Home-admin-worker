<script setup lang="ts">
import { computed } from 'vue';
import { Languages, X } from '@lucide/vue';

defineProps<{ title: string; englishTitle: string; busy: boolean }>();
defineEmits<{ close: [] }>();
const english = defineModel<boolean>({ required: true });
const switchLabel = computed(() => english.value ? '切换到简体中文' : '切换到英文');
</script>

<template>
  <header>
    <h2 :key="String(english)">{{ english ? englishTitle : title }}</h2>
    <div class="actions">
      <button type="button" class="language-trigger" :title="switchLabel" :aria-label="switchLabel" :disabled="busy" @click="english = !english">
        <Languages aria-hidden="true" />
      </button>
      <button type="button" title="关闭" aria-label="关闭" :disabled="busy" @click="$emit('close')"><X /></button>
    </div>
  </header>
</template>
