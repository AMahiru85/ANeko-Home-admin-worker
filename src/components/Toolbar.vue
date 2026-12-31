<script setup lang="ts" generic="T extends string | boolean | null">
import { Search, ArrowDown } from '@lucide/vue';

defineProps<{ title: string; search: string; filters: { label: string; value: T }[]; sort: string }>();
const term = defineModel<string>('term', { required: true });
const filter = defineModel<T>('filter', { required: true });
const reverse = defineModel<boolean>('reverse', { required: true });
</script>

<template>
  <header class="toolbar">
    <h1>{{ title }}</h1>
    <div class="actions">
      <label class="search"><Search /><input type="search" v-model.trim="term" :placeholder="search" :aria-label="search"></label>
      <slot />
    </div>
  </header>
  <div class="filters">
    <div class="filter-tabs" role="group" aria-label="筛选">
      <button v-for="item in filters" :key="item.value === null ? 0 : String(item.value)" :title="item.label"
        :aria-pressed="filter === item.value" @click="filter = item.value"><span>{{ item.label }}</span></button>
    </div>
    <button class="sort" v-if="sort" :class="{ reverse }" :aria-label="`${sort}，点击反转顺序`" @click="reverse = !reverse">{{ sort }}<ArrowDown /></button>
  </div>
</template>
