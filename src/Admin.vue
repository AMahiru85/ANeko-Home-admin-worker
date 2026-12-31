<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { NotebookPen, Images, FolderClosed, Inbox, LogOut, ArrowRight, Cloud, House } from '@lucide/vue';
import { errorMessage, get, signInWithAccess, summary, write } from './lib/api';
import type { Summary } from '../shared/contracts';
import Posts from './features/posts/Posts.vue';
import Files from './features/files/Files.vue';
import Mailbox from './features/mail/Mailbox.vue';
import Turnstile from './features/session/Turnstile.vue';

const sections = [
  ['blog', '博客', NotebookPen], ['gallery', '相册', Images], ['drive', '云盘', FolderClosed], ['mail', '邮箱', Inbox],
] as const;
const active = ref(0), backward = ref(false);
const section = computed(() => sections[active.value][0]);
type LoginMethod = 'key' | 'access';
const key = ref(''), error = ref('');
const pending = ref<LoginMethod | 'init' | 'logout' | null>('init');
const challenge = ref<InstanceType<typeof Turnstile> | null>(null);
const mailbox = ref<InstanceType<typeof Mailbox> | null>(null);

async function start(method: LoginMethod | 'init') {
  if (method === 'key' && (pending.value || !challenge.value?.ready)) return;
  error.value = '';
  pending.value = method;
  try {
    if (method === 'access') return await signInWithAccess();
    if (method === 'init') {
      summary.value = await get<Summary | null>('session');
      return;
    }
    await write('session', 'POST', { key: key.value, turnstileToken: challenge.value?.token });
    key.value = '';
    summary.value = await get<Summary>('admin/summary');
  } catch (err) {
    if (method === 'key') challenge.value?.reset();
    error.value = errorMessage(err);
  } finally { pending.value = null; }
}
async function logout() {
  if (pending.value || mailbox.value?.canLeave() === false) return;
  pending.value = 'logout';
  try {
    await write('session', 'DELETE');
    active.value = 0;
    summary.value = null;
    error.value = '';
  } catch (err) { error.value = errorMessage(err); }
  finally { pending.value = null; }
}
function go(index: number) {
  if (active.value === index || mailbox.value?.canLeave() === false) return;
  backward.value = index < active.value;
  active.value = index;
  window.scrollTo(0, 0);
}
onMounted(async () => {
  const failed = location.hash === '#access-error';
  if (failed) history.replaceState(null, '', location.pathname + location.search);
  await start('init');
  if (failed && !summary.value && !error.value) error.value = 'Cloudflare Access 验证未完成，请重新登录';
});
</script>

<template>
  <p v-if="pending === 'init'" class="boot-status" role="status">正在加载…</p>
  <Transition name="access" mode="out-in">
    <div v-if="summary" class="shell">
      <nav aria-label="内容管理">
        <button class="brand" title="返回博客" @click="go(0)"><img src="/admin/favicon.ico" alt=""><span>ANeko</span></button>
        <div class="sections" :style="{ '--active': active }">
          <button v-for="([id, label, icon], index) in sections" :key="id" :aria-label="label" :title="label" :aria-current="section === id" @click="go(index)">
            <component :is="icon" /><span>{{ label }}</span><small>{{ summary.counts[id] }}</small>
          </button>
        </div>
        <div class="nav-actions">
          <a class="home-link" href="/" target="_blank" rel="noopener"
            title="返回主页（在新标签页打开）" aria-label="返回主页（在新标签页打开）">
            <House /><span>返回主页</span>
          </a>
          <button class="logout" title="退出登录" aria-label="退出登录" :disabled="!!pending" @click="logout">
            <LogOut /><span>退出登录</span>
          </button>
        </div>
      </nav>
      <div class="workspace" :class="{ backward }">
        <Transition name="page">
          <main :key="section">
            <p v-if="error" role="alert" class="error">{{ error }}</p>
            <Posts v-if="section === 'blog'" />
            <Mailbox v-else-if="section === 'mail'" ref="mailbox" :can-send="summary.canSend" />
            <Files v-else :kind="section" />
          </main>
        </Transition>
      </div>
    </div>
    <div v-else-if="pending !== 'init'" class="gate">
      <form @submit.prevent="start('key')">
        <h1 class="brand"><img src="/admin/favicon.ico" alt="">ANeko Home</h1>
        <label>管理密钥<input v-model.trim="key" type="password" placeholder="输入管理密钥"
          :readonly="!!pending" autocomplete="current-password" autofocus required minlength="8" maxlength="256"></label>
        <Turnstile ref="challenge" />
        <p class="error" v-if="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="!!pending || !challenge?.ready">{{ pending === 'key' ? '登录中' : '登录' }}<ArrowRight /></button>
        <button type="button" class="cloud-login" :disabled="!!pending" @click="start('access')">
          <Cloud aria-hidden="true" />{{ pending === 'access' ? '正在跳转…' : '使用 Cloudflare Access 登录' }}
        </button>
      </form>
    </div>
  </Transition>
</template>
