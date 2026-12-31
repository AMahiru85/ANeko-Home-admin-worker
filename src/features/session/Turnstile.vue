<script lang="ts">
declare const turnstile: {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
};

let scriptReady: Promise<void> | undefined;
function loadScript() {
  return scriptReady ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const fail = () => {
      script.remove();
      scriptReady = undefined;
      reject(new Error('人机验证加载失败'));
    };
    script.onload = () => typeof turnstile === 'undefined' ? fail() : resolve();
    script.onerror = fail;
    document.head.append(script);
  });
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { errorMessage, get } from '../../lib/api';

const host = ref<HTMLDivElement>();
const local = ref(false), loading = ref(true), error = ref('');
const token = ref<string>();
const ready = computed(() => !error.value && (local.value || !!token.value));
let widget: string | undefined;
let observer: ResizeObserver | undefined;

function clearToken() { token.value = undefined; }
function reset() {
  clearToken();
  if (widget) turnstile.reset(widget);
}
function remove() {
  clearToken();
  if (widget) turnstile.remove(widget);
  widget = undefined;
}
function failed() {
  clearToken();
  error.value = '人机验证失败';
  return true;
}
async function load() {
  observer?.disconnect();
  remove();
  error.value = '';
  loading.value = true;
  try {
    const { siteKey } = await get<{ siteKey: string | null }>('session/turnstile');
    if (!host.value) return;
    if (siteKey === null) { local.value = true; return; }
    await loadScript();
    if (!host.value) return;
    let size = '';
    observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width < 300 ? 'compact' : 'flexible';
      if (!host.value || error.value || next === size) return;
      size = next;
      remove();
      try {
        widget = turnstile.render(host.value, {
          sitekey: siteKey, action: 'admin_login', size, theme: 'light', language: 'zh-cn',
          'response-field': false, retry: 'never',
          callback: (value: string) => { token.value = value; },
          'expired-callback': clearToken, 'timeout-callback': clearToken,
          'error-callback': failed, 'unsupported-callback': failed,
        });
      } catch { failed(); }
      loading.value = false;
    });
    observer.observe(host.value);
  } catch (err) { error.value = errorMessage(err); }
}

onMounted(load);
onBeforeUnmount(() => { observer?.disconnect(); remove(); });
defineExpose({ ready, token, reset });
</script>

<template>
  <div v-if="!local" class="challenge">
    <div ref="host" v-show="!error" class="challenge-widget"></div>
    <p v-if="error" role="alert">{{ error }} <button type="button" @click="load">重试</button></p>
    <small v-else-if="loading" role="status">正在加载人机验证…</small>
  </div>
</template>
