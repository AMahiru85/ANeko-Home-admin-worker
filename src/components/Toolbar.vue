<script setup lang="ts" generic="T extends string | boolean | null">
import { Search, ArrowDown } from '@lucide/vue';

defineProps<{ title: string; search: string; filters: { label: string; value: T }[]; sort: string }>();
const term = defineModel<string>('term', { required: true });
const filter = defineModel<T>('filter', { required: true });
const reverse = defineModel<boolean>('reverse', { required: true });
</script>

<template>
  <header>
    <h1>{{ title }}</h1>
    <div class="actions">
      <label class="search"><Search /><input type="search" v-model.trim="term" :placeholder="search" :aria-label="search"></label>
      <slot />
    </div>
  </header>
  <div class="filters">
    <button v-for="item in filters" :key="item.value === null ? 0 : String(item.value)" :aria-pressed="filter === item.value" @click="filter = item.value">{{ item.label }}</button>
    <button class="sort" v-if="sort" :class="{ reverse }" :aria-label="`${sort}，点击反转顺序`" @click="reverse = !reverse">{{ sort }}<ArrowDown /></button>
  </div>
</template>
