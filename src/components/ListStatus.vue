<script setup lang="ts">
defineProps<{ loading: boolean; error: string; empty: boolean }>();
defineEmits<{ retry: [] }>();
</script>
<template>
  <div v-if="error" class="empty error" role="alert">{{ error }} <button @click="$emit('retry')">重试</button></div>
  <div v-else-if="empty" class="empty" :class="{ loading }" role="status">{{ loading ? '读取中…' : '暂无内容' }}</div>
</template>
