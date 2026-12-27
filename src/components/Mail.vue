<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue';
import { Archive, ArchiveRestore, Download, Mail, MailOpen, PencilLine, RefreshCw, Save, SendHorizontal, Settings, Star, Trash2, X } from '@lucide/vue';
import { errorMessage, get, summary, write } from '../lib/api';
import { useList } from '../lib/list';
import type { MailItem, MailPatch } from '../lib/types';
import Toolbar from './Toolbar.vue';
import ListStatus from './ListStatus.vue';
import EditorHeader from './EditorHeader.vue';
import MailSettings from './MailSettings.vue';

type Filter = MailItem['folder'] | 'starred' | 'draft';
defineProps<{ canSend: boolean }>();
const { filtered, loading, error, reload, term, reverse, matches } =
  useList<MailItem>('mail', 'mail/messages', rows => rows.filter(row => row.folder === 'inbox').length);
const filter = ref<Filter>('inbox');
const filters: { value: Filter; label: string }[] = [
  { value: 'inbox', label: '收件箱' }, { value: 'starred', label: '星标' }, { value: 'draft', label: '草稿' },
  { value: 'archive', label: '归档' }, { value: 'trash', label: '回收站' },
];
const rows = computed(() => {
  const selected = filter.value;
  return filtered(m => {
    const visible = selected === 'starred' || selected === 'draft'
      ? m.folder !== 'trash' && !!m[selected] : m.folder === selected;
    return visible && matches(m.subject, m.sender, m.address, m.body, m.draft);
  });
});
const active = ref<MailItem | null>(null), draft = ref(''), busy = ref(false), problem = ref(''), status = ref('');
const bodyLoading = ref(false), readProblem = ref('');
const composer = ref<HTMLDialogElement>(), sending = ref(false), composeError = ref(''), notice = ref('');
const settings = ref<InstanceType<typeof MailSettings>>();
const compose = ref({ to: '', subject: '', text: '' });
let reader: AbortController | undefined;
onScopeDispose(() => reader?.abort());
function canLeave() {
  return !busy.value && !sending.value && (!active.value || draft.value === active.value.draft || confirm('放弃未保存的回复？'));
}
defineExpose({ canLeave: () => canLeave() && (!Object.values(compose.value).some(Boolean) || confirm('放弃未发送的新邮件？')) });
function select(row: MailItem | null) {
  if (row === active.value || (row && loading.value) || !canLeave()) return;
  reader?.abort();
  bodyLoading.value = false;
  active.value = row;
  draft.value = row?.draft ?? '';
  problem.value = status.value = readProblem.value = '';
  if (row) void read(row);
}
async function read(row: MailItem) {
  if (row.bodyPending) {
    reader?.abort();
    const { signal } = reader = new AbortController();
    bodyLoading.value = true;
    readProblem.value = '';
    try {
      const { body } = await get<{ body: string }>(`mail/messages/${row.id}`, signal);
      if (signal.aborted) return;
      row.body = body;
      row.bodyPending = false;
    } catch (err) {
      if (!signal.aborted) readProblem.value = errorMessage(err);
      return;
    } finally { if (!signal.aborted) bodyLoading.value = false; }
  }
  if (active.value === row && row.unread) void update({ unread: false });
}
function switchFilter(value: Filter) {
  if (filter.value === value) return;
  select(null);
  if (!active.value) filter.value = value;
}
function refresh() {
  if (busy.value || loading.value) return;
  select(null);
  if (!active.value) void reload();
}
function openSettings() {
  select(null);
  if (!active.value) settings.value?.open();
}
function settingsSaved(canSend: boolean, reset: boolean) {
  if (summary.value) summary.value.canSend = canSend;
  notice.value = reset ? '已清除后台邮箱设置' : '邮箱设置已保存';
  void reload();
}
async function sendNew() {
  if (sending.value) return;
  sending.value = true;
  composeError.value = notice.value = '';
  try {
    await write('mail/compose', 'POST', compose.value);
    compose.value = { to: '', subject: '', text: '' };
    composer.value?.close();
    notice.value = '邮件已发送';
  } catch (err) { composeError.value = errorMessage(err); }
  finally { sending.value = false; }
}
async function update(patch: MailPatch, send = false) {
  const row = active.value;
  if (!row || busy.value || (patch.folder && !canLeave())) return;
  busy.value = true;
  problem.value = status.value = '';
  try {
    const path = `mail/messages/${row.id}`;
    if (!send || draft.value !== row.draft) {
      await write(path, 'PATCH', patch);
      if (!patch.folder) Object.assign(row, patch);
    }
    if (send) {
      await write(path + '/reply', 'POST', { text: draft.value });
      row.draft = draft.value = '';
      status.value = '已发送';
    } else if ('draft' in patch) status.value = '草稿已保存';
    if (patch.folder) {
      reader?.abort();
      bodyLoading.value = false;
      active.value = null;
      await reload();
    }
  } catch (err) { problem.value = errorMessage(err); }
  finally { busy.value = false; }
}
</script>

<template>
  <Toolbar title="邮箱" search="搜索邮件" sort="日期" :filters="filters" v-model:term="term" :filter="filter"
    @update:filter="switchFilter" v-model:reverse="reverse">
    <button type="button" aria-label="刷新邮件" title="刷新邮件" :disabled="busy || loading" @click="refresh"><RefreshCw /></button>
    <button type="button" class="settings-trigger" aria-label="邮箱设置" title="邮箱设置" :disabled="busy || sending" @click="openSettings"><Settings /></button>
    <button class="primary" :disabled="!canSend" :title="canSend ? '写邮件' : '尚未配置发信服务'" @click="composer?.showModal()"><PencilLine />写邮件</button>
  </Toolbar>
  <p v-if="notice" role="status">{{ notice }}</p>
  <ListStatus :loading="loading" :error="error" :empty="!rows.length && !active" @retry="reload" />
  <div class="inspector mailbox" :class="{ selected: active }">
    <div class="items" :key="filter + reverse">
      <button v-for="row in rows" :key="row.id" :aria-pressed="active === row" :disabled="busy || loading" @click="select(row)">
        <span><small>{{ row.sender }} · {{ row.date.slice(0, 10) }}</small>{{ row.subject }}</span>
        <Star v-if="row.starred" class="star" /><i v-if="row.unread" aria-label="未读" />
      </button>
    </div>
    <aside v-if="active" :key="active.id">
      <h2>来信<button title="收起详情" aria-label="收起详情" @click="select(null)"><X /></button></h2>
      <div class="actions">
        <button title="星标" aria-label="星标" :aria-pressed="active.starred" @click="update({ starred: !active.starred })"><Star :class="{ star: active.starred }" /></button>
        <button :title="active.unread ? '标为已读' : '标为未读'" @click="update({ unread: !active.unread })"><MailOpen v-if="active.unread" /><Mail v-else /></button>
        <button v-if="active.folder === 'inbox'" title="归档" @click="update({ folder: 'archive' })"><Archive /></button>
        <button v-else title="恢复到收件箱" @click="update({ folder: 'inbox' })"><ArchiveRestore /></button>
        <button v-if="active.folder !== 'trash'" title="移入回收站" @click="update({ folder: 'trash' })"><Trash2 /></button>
        <a :href="`/api/admin/original/${active.id}`" title="下载邮件原件"><Download /></a>
      </div>
      <h3>{{ active.subject }}</h3>
      <small>{{ active.sender }} · {{ active.address }}<br>{{ new Date(active.date).toLocaleString() }}</small>
      <p v-if="bodyLoading" role="status">正在读取邮件…</p>
      <p v-else-if="readProblem" role="alert" class="error">{{ readProblem }} <button @click="read(active)">重试</button></p>
      <p v-else>{{ active.body }}</p>
      <textarea v-model="draft" :disabled="busy" maxlength="30000" rows="4" placeholder="回复…" aria-label="回复" @input="status = ''" />
      <p v-if="problem" role="alert" class="error">{{ problem }}</p>
      <footer>
        <small role="status">{{ status }}</small>
        <button :disabled="busy || draft === active.draft" @click="update({ draft })"><Save />存草稿</button>
        <button class="primary" :disabled="busy || !canSend || !draft.trim()" :title="canSend ? '发送回复' : '尚未配置发信服务'" @click="update({ draft }, true)"><SendHorizontal />发送</button>
      </footer>
    </aside>
  </div>
  <dialog ref="composer" aria-label="写邮件" @cancel="sending && $event.preventDefault()">
    <form class="editor compose" @submit.prevent="sendNew">
      <EditorHeader title="写邮件" :busy="sending" @close="composer?.close()" />
      <label>收件人<input v-model.trim="compose.to" type="email" placeholder="name@example.com"
        autocomplete="off" required maxlength="254" :readonly="sending" autofocus></label>
      <label>主题<input v-model.trim="compose.subject" placeholder="输入邮件主题" required maxlength="512" :readonly="sending"></label>
      <label>正文<textarea v-model="compose.text" placeholder="写下邮件内容…" required maxlength="30000" rows="7" :readonly="sending" /></label>
      <p v-if="composeError" role="alert" class="error">{{ composeError }}</p>
      <footer><button class="primary" :disabled="!canSend || sending || !compose.text.trim()"><SendHorizontal />{{ sending ? '正在发送…' : '发送' }}</button></footer>
    </form>
  </dialog>
  <MailSettings ref="settings" @saved="settingsSaved" />
</template>

<style scoped>
.settings-trigger { width: 40px; height: 40px; justify-content: center; flex: none }
.settings-trigger:enabled:hover { background: var(--selection) }
.compose label { display: grid; gap: 6px; margin-bottom: 14px }
.compose :is(input, textarea) { width: 100%; padding: 10px 12px; border-radius: var(--radius); background: var(--surface); color: inherit }
.compose textarea { resize: vertical }
</style>
