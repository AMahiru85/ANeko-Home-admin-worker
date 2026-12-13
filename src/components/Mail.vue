<script setup lang="ts">
import { computed, ref } from 'vue';
import { Archive, ArchiveRestore, Download, Mail, MailOpen, Save, SendHorizontal, Star, Trash2, X } from '@lucide/vue';
import { errorMessage, write } from '../lib/api';
import { useList } from '../lib/list';
import type { MailItem, MailPatch } from '../lib/types';
import Toolbar from './Toolbar.vue';
import ListStatus from './ListStatus.vue';

type Filter = MailItem['folder'] | 'starred' | 'draft';
defineProps<{ canSend: boolean }>();
const { items, loading, error, reload, term, reverse, matches } =
  useList<MailItem>('mail', 'mail/messages', rows => rows.filter(row => row.folder === 'inbox').length);
const filter = ref<Filter>('inbox');
const filters: { value: Filter; label: string }[] = [
  { value: 'inbox', label: '收件箱' }, { value: 'starred', label: '星标' }, { value: 'draft', label: '草稿' },
  { value: 'archive', label: '归档' }, { value: 'trash', label: '回收站' },
];
const rows = computed(() => {
  const selected = filter.value;
  const result = items.value.filter(m => {
    const visible = selected === 'starred' || selected === 'draft'
      ? m.folder !== 'trash' && m[selected] : m.folder === selected;
    return visible && matches(m.subject, m.sender, m.address, m.body, m.draft);
  });
  return reverse.value ? result.reverse() : result;
});
const active = ref<MailItem | null>(null), draft = ref(''), busy = ref(false), problem = ref(''), status = ref('');
function canLeave() {
  return !busy.value && (!active.value || draft.value === active.value.draft || confirm('放弃未保存的回复？'));
}
defineExpose({ canLeave });
function select(row: MailItem | null) {
  if (row === active.value || !canLeave()) return;
  active.value = row;
  draft.value = row?.draft ?? '';
  problem.value = status.value = '';
  if (row?.unread) update({ unread: false });
}
function switchFilter(value: Filter) {
  if (filter.value === value) return;
  select(null);
  if (!active.value) filter.value = value;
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
      Object.assign(row, patch);
    }
    if (send) {
      await write(path + '/reply', 'POST', { text: draft.value });
      row.draft = draft.value = '';
      status.value = '已发送';
    } else if ('draft' in patch) status.value = '草稿已保存';
    if (patch.folder) active.value = null;
  } catch (err) { problem.value = errorMessage(err); }
  finally { busy.value = false; }
}
</script>

<template>
  <Toolbar title="邮箱" search="搜索邮件" sort="日期" :filters="filters" v-model:term="term" :filter="filter"
    @update:filter="switchFilter" v-model:reverse="reverse" />
  <ListStatus :loading="loading" :error="error" :empty="!rows.length && !active" @retry="reload" />
  <div class="inspector mailbox" :class="{ selected: active }">
    <div class="items" :key="filter + reverse">
      <button v-for="row in rows" :key="row.id" :aria-pressed="active === row" @click="select(row)">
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
      <p>{{ active.body }}</p>
      <textarea v-model="draft" :disabled="busy" maxlength="30000" rows="4" placeholder="回复…" aria-label="回复" @input="status = ''" />
      <p v-if="problem" role="alert" class="error">{{ problem }}</p>
      <footer>
        <small role="status">{{ status }}</small>
        <button :disabled="busy || draft === active.draft" @click="update({ draft })"><Save />存草稿</button>
        <button class="primary" :disabled="busy || !canSend || !draft.trim()" :title="canSend ? '发送回复' : '尚未配置发信服务'" @click="update({ draft }, true)"><SendHorizontal />发送</button>
      </footer>
    </aside>
  </div>
</template>
