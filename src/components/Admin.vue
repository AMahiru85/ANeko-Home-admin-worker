<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { NotebookPen, Images, FolderClosed, Inbox, LogOut, ArrowRight } from '@lucide/vue';
import { ApiError, errorMessage, get, summary, write } from '../lib/api';
import type { Section, Summary } from '../lib/types';
import Posts from './Posts.vue';
import Files from './Files.vue';
import Mail from './Mail.vue';

const sections = [
  ['blog', '博客', NotebookPen], ['gallery', '相册', Images], ['drive', '云盘', FolderClosed], ['mail', '邮箱', Inbox],
] as const;
const section = ref<Section>('blog');
const key = ref(''), pending = ref(true), error = ref('');
const panel = ref<InstanceType<typeof Mail> | null>(null);

async function start(login = false) {
  error.value = '';
  pending.value = true;
  try {
    if (login) await write('session', 'POST', { key: key.value });
    key.value = '';
    summary.value = await get<Summary>('admin/summary');
  } catch (err) {
    if (login || !(err instanceof ApiError && err.status === 401)) error.value = errorMessage(err);
  } finally { pending.value = false; }
}
async function logout() {
  if (panel.value?.canLeave() === false) return;
  try {
    await write('session', 'DELETE');
    section.value = 'blog';
    summary.value = undefined;
    error.value = '';
  } catch (err) { error.value = errorMessage(err); }
}
function go(id: Section) {
  if (section.value === id || panel.value?.canLeave() === false) return;
  section.value = id;
  window.scrollTo(0, 0);
}
onMounted(() => start());
</script>

<template>
  <div v-if="!summary" class="gate">
    <form v-if="!pending || key" @submit.prevent="start(true)">
      <h1 class="brand"><img src="/admin/favicon.ico" alt="">ANeko</h1>
      <label>管理密钥<input v-model.trim="key" type="password" autocomplete="current-password" autofocus required minlength="8" maxlength="256"></label>
      <p class="error" v-if="error" role="alert">{{ error }}</p>
      <button class="primary" :disabled="pending">{{ pending ? '登录中' : '登录' }}<ArrowRight /></button>
    </form>
  </div>
  <div v-else class="shell">
    <nav aria-label="内容管理">
      <button class="brand" title="返回博客" @click="go('blog')"><img src="/admin/favicon.ico" alt=""><span>ANeko</span></button>
      <div class="sections">
        <button v-for="[id, label, icon] in sections" :key="id" :aria-label="label" :title="label" :aria-current="section === id" @click="go(id)">
          <component :is="icon" /><span>{{ label }}</span><small>{{ summary.counts[id] }}</small>
        </button>
      </div>
      <button class="identity" title="退出登录" aria-label="退出登录" @click="logout"><span class="avatar">A</span><span>AMahiru</span><LogOut /></button>
    </nav>
    <main :key="section">
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <Posts v-if="section === 'blog'" />
      <Mail v-else-if="section === 'mail'" ref="panel" :can-send="summary.canSend" />
      <Files v-else :kind="section" />
    </main>
  </div>
</template>
