<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { NotebookPen, Images, FolderClosed, Inbox, LogOut, ArrowRight } from '@lucide/vue';
import { ApiError, errorMessage, get, summary, write } from '../lib/api';
import type { Summary } from '../lib/types';
import Posts from './Posts.vue';
import Files from './Files.vue';
import Mail from './Mail.vue';

const sections = [
  ['blog', '博客', NotebookPen], ['gallery', '相册', Images], ['drive', '云盘', FolderClosed], ['mail', '邮箱', Inbox],
] as const;
const active = ref(0), backward = ref(false);
const section = computed(() => sections[active.value][0]);
const key = ref(''), pending = ref(true), error = ref('');
const panel = ref<InstanceType<typeof Mail> | null>(null);

async function start(login = false) {
  error.value = '';
  pending.value = true;
  try {
    if (login) await write('session', 'POST', { key: key.value });
    summary.value = await get<Summary>('admin/summary');
    key.value = '';
  } catch (err) {
    if (login || !(err instanceof ApiError && err.status === 401)) error.value = errorMessage(err);
  } finally { pending.value = false; }
}
async function logout() {
  if (pending.value || panel.value?.canLeave() === false) return;
  pending.value = true;
  try {
    await write('session', 'DELETE');
    active.value = 0;
    summary.value = undefined;
    error.value = '';
  } catch (err) { error.value = errorMessage(err); }
  finally { pending.value = false; }
}
function go(index: number) {
  if (active.value === index || panel.value?.canLeave() === false) return;
  backward.value = index < active.value;
  active.value = index;
  window.scrollTo(0, 0);
}
onMounted(() => start());
</script>

<template>
  <Transition name="access" mode="out-in">
    <div v-if="summary" class="shell">
      <nav aria-label="内容管理">
        <button class="brand" title="返回博客" @click="go(0)"><img src="/admin/favicon.ico" alt=""><span>ANeko</span></button>
        <div class="sections" :style="{ '--active': active }">
          <button v-for="([id, label, icon], index) in sections" :key="id" :aria-label="label" :title="label" :aria-current="section === id" @click="go(index)">
            <component :is="icon" /><span>{{ label }}</span><small>{{ summary.counts[id] }}</small>
          </button>
        </div>
        <button class="logout" title="退出登录" aria-label="退出登录" :disabled="pending" @click="logout">
          <LogOut /><span>退出登录</span>
        </button>
      </nav>
      <div class="workspace" :class="{ backward }">
        <Transition name="page">
          <main :key="section">
            <p v-if="error" role="alert" class="error">{{ error }}</p>
            <Posts v-if="section === 'blog'" />
            <Mail v-else-if="section === 'mail'" ref="panel" :can-send="summary.canSend" />
            <Files v-else :kind="section" />
          </main>
        </Transition>
      </div>
    </div>
    <div v-else-if="!pending || key" class="gate">
      <form @submit.prevent="start(true)">
        <h1 class="brand"><img src="/admin/favicon.ico" alt="">ANeko</h1>
        <label>管理密钥<input v-model.trim="key" type="password" :readonly="pending" autocomplete="current-password" autofocus required minlength="8" maxlength="256"></label>
        <p class="error" v-if="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="pending">{{ pending ? '登录中' : '登录' }}<ArrowRight /></button>
      </form>
    </div>
  </Transition>
</template>
