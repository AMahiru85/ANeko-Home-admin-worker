<script setup>
import { Search, ArrowDown, ArrowUp } from '@lucide/vue';

defineProps({ title: String, search: String, filters: Array, sort: String });
const term = defineModel('term');
const filter = defineModel('filter');
const reverse = defineModel('reverse');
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
    <button v-for="item in filters" :key="item.value" :aria-pressed="filter === item.value" @click="filter = item.value">{{ item.label }}</button>
    <button class="sort" v-if="sort" @click="reverse = !reverse">{{ sort }}<ArrowUp v-if="reverse" /><ArrowDown v-else /></button>
  </div>
</template>
