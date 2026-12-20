<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Check, CloudUpload, Download, File, ListChecks, LockKeyhole, Save, Trash2, X } from '@lucide/vue';
import { deleteFile, preview, saveFile } from '../lib/files';
import { useEditableList } from '../lib/list';
import type { FileDetails, FileKind, StoredFile } from '../lib/types';
import Toolbar from './Toolbar.vue';
import ListStatus from './ListStatus.vue';
import EditorHeader from './EditorHeader.vue';
import PhotoBatch from './PhotoBatch.vue';
import PhotoDelete from './PhotoDelete.vue';

const { kind } = defineProps<{ kind: FileKind }>();
const gallery = kind === 'gallery';
const { items, loading, error, reload, term, filter, reverse, matches, filtered,
  editor, current, busy, problem, show, persist } =
  useEditableList<StoredFile, string, FileDetails>(kind, `admin/files?kind=${kind}`);
const folders = computed(() => [...new Set(items.value.map(item => item.folder))]);
const filters = computed(() => [{ label: '全部', value: null }, ...folders.value.map(value => ({ value, label: value || '根目录' }))]);
const collator = new Intl.Collator('zh', { numeric: true });
const sorted = computed(() => gallery ? items.value : items.value.toSorted((a, b) => collator.compare(a.name, b.name)));
const rows = computed(() => filtered(item => (filter.value === null || item.folder === filter.value)
  && matches(item.name, item.folder), sorted.value));
const lightbox = ref<HTMLDialogElement>(), picker = ref<HTMLInputElement>();
const selected = ref<StoredFile | null>(null);
const checked = ref<Set<string> | null>(null);
const batch = ref<StoredFile[] | null>(null);
const deleting = ref<StoredFile[] | null>(null);
const chosen = computed(() => {
  const ids = checked.value;
  return ids ? items.value.filter(row => ids.has(row.id)) : [];
});
const hiddenCount = computed(() => chosen.value.length - rows.value.filter(row => checked.value?.has(row.id)).length);
const allChecked = computed(() => rows.value.length > 0 && rows.value.every(row => checked.value?.has(row.id)));
const bytes = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : `${Math.ceil(n / 1024)} KiB`;
watch(items, () => {
  if (filter.value !== null && !folders.value.includes(filter.value)) filter.value = null;
  if (checked.value?.size && checked.value.size !== chosen.value.length) {
    checked.value = chosen.value.length ? new Set(chosen.value.map(item => item.id)) : null;
  }
});
watch(rows, list => {
  selected.value = list.find(row => row.id === selected.value?.id) ?? (innerWidth > 800 ? list[0] ?? null : null);
});
function select(item: StoredFile) {
  const ids = checked.value;
  if (!ids) selected.value = item;
  else if (!ids.delete(item.id)) ids.add(item.id);
}
function toggleAll() {
  const ids = checked.value;
  if (!ids) return;
  const remove = allChecked.value;
  for (const { id } of rows.value) {
    if (remove) ids.delete(id);
    else ids.add(id);
  }
}
function open(item?: StoredFile) {
  if (gallery && !item) {
    batch.value = chosen.value;
    return;
  }
  const { id = '', name = '', folder = filter.value ?? '', published = false } = item ?? {};
  return show({ id, name, folder, published });
}
function closeBatch(changed: boolean) {
  batch.value = null;
  if (!changed) return;
  checked.value = null;
  filter.value = null;
  term.value = '';
  void reload();
}
function closeDelete(failed?: string[]) {
  const targets = deleting.value;
  deleting.value = null;
  if (!targets || !failed) return;
  const remaining = new Set(failed);
  if (checked.value) checked.value = remaining.size ? remaining : null;
  const removed = new Set(targets.filter(item => !remaining.has(item.id)).map(item => item.id));
  if (removed.size) {
    editor.value?.close();
    items.value = items.value.filter(item => !removed.has(item.id));
  }
  // The Worker may have hidden an original before R2 failed. Refresh its visibility.
  if (failed.length) void reload();
}
function pick() {
  const file = picker.value?.files?.[0];
  if (file && current.value) current.value.name = file.name;
}
function save() {
  const data = current.value;
  if (data) return persist(() => saveFile(kind, data, picker.value?.files?.[0]));
}
function removeCurrent() {
  const item = items.value.find(row => row.id === current.value?.id);
  if (!item || busy.value) return;
  if (gallery) deleting.value = [item];
  else if (confirm(`永久删除「${item.name}」及其原件？`)) return persist(() => deleteFile(item.id));
}
</script>

<template>
  <Toolbar :title="gallery ? '相册' : '云盘'" :search="gallery ? '搜索图片' : '搜索文件'" :sort="gallery ? '' : '文件名'"
    :filters="filters" v-model:term="term" v-model:filter="filter" v-model:reverse="reverse">
    <button v-if="gallery && items.length" class="primary multi" :aria-label="checked ? '取消' : '批量管理'" @click="checked = checked ? null : new Set()">
      <X v-if="checked" /><ListChecks v-else /><span>{{ checked ? '取消' : '批量管理' }}</span>
    </button>
    <button v-if="!checked" class="primary" @click="open()"><CloudUpload />上传</button>
  </Toolbar>
  <div v-if="checked" class="selection">
    <button :disabled="!rows.length" @click="toggleAll">{{ allChecked ? '取消全选' : '全选当前' }}</button>
    <small>已选 {{ checked.size }} 张</small>
    <div>
      <button class="remove" :disabled="loading || !chosen.length" @click="deleting = chosen"><Trash2 />删除所选</button>
      <button class="primary" :disabled="loading || !chosen.length" @click="open()">编辑所选</button>
    </div>
  </div>
  <ListStatus :loading="loading" :error="error" :empty="!rows.length" @retry="reload" />
  <div class="inspector" :class="{ selected: selected && !checked }">
    <TransitionGroup tag="div" class="items" :class="{ gallery }" name="item" :css="!checked">
      <button v-for="item in rows" :key="item.id" :aria-pressed="checked ? checked.has(item.id) : selected?.id === item.id" @click="select(item)">
        <img v-if="item.width" loading="lazy" :src="preview(item.id)" alt=""><File v-else />
        <i v-if="checked" class="mark" aria-hidden="true"><Check v-if="checked.has(item.id)" /></i>
        <span><LockKeyhole v-if="!item.published" aria-label="私密" />{{ item.name }}</span>
        <small v-if="!gallery">{{ bytes(item.bytes) }}</small>
      </button>
    </TransitionGroup>
    <aside v-if="selected && !checked" :key="selected.id">
      <h2>{{ gallery ? '图片详情' : '文件详情' }}<button title="收起详情" aria-label="收起详情" @click="selected = null"><X /></button></h2>
      <button v-if="selected.width" class="enlarge" title="放大" @click="lightbox?.showModal()"><img :src="preview(selected.id)" :alt="selected.name"></button>
      <h3>{{ selected.name }}</h3>
      <dl>
        <dt>{{ gallery ? '分类' : '文件夹' }}</dt><dd>{{ selected.folder || '根目录' }}</dd>
        <dt v-if="selected.width">尺寸</dt><dd v-if="selected.width">{{ selected.width }} × {{ selected.height }}</dd>
        <dt>大小</dt><dd>{{ bytes(selected.bytes) }}</dd>
        <dt>可见范围</dt><dd>{{ selected.published ? '公开' : '私密' }}</dd>
      </dl>
      <footer>
        <button v-if="gallery" class="remove" aria-label="删除照片" :disabled="loading" @click="deleting = [selected]"><Trash2 />删除</button>
        <a :href="`/api/admin/files/${selected.id}`" title="下载原件" aria-label="下载原件"><Download /></a>
        <button class="primary" @click="open(selected)">编辑</button>
      </footer>
      <dialog v-if="selected.width" ref="lightbox" @click="lightbox?.close()"><img loading="lazy" :src="preview(selected.id)" :alt="selected.name"></dialog>
    </aside>
  </div>
  <PhotoBatch v-if="batch" :items="batch" :folders="folders" :folder="filter ?? '未分类'" @close="closeBatch" />
  <PhotoDelete v-if="deleting" :items="deleting" :hidden-count="hiddenCount" @close="closeDelete" />
  <dialog ref="editor" @close="current = null" @cancel="busy && $event.preventDefault()">
    <form v-if="current" class="editor file-form" @submit.prevent="save()">
      <EditorHeader :busy="busy" :title="(current.id ? '编辑' : '上传') + (gallery ? '图片' : '文件')" @close="editor?.close()" />
      <input v-if="!current.id" ref="picker" aria-label="选择文件" type="file" required @change="pick">
      <label>{{ gallery ? '标题' : '文件名' }}
        <input v-model="current.name" required maxlength="200">
      </label>
      <label>{{ gallery ? '分类' : '文件夹' }}
        <input v-model="current.folder" list="folders" :placeholder="gallery ? '未分类' : '根目录'" :required="gallery" maxlength="80">
      </label>
      <datalist id="folders"><option v-for="folder in folders" :key="folder" :value="folder" /></datalist>
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
      <footer>
        <button type="button" class="danger" v-if="current.id" :title="gallery ? '删除照片' : '删除文件'" :aria-label="gallery ? '删除照片' : '删除文件'" :disabled="busy" @click="removeCurrent"><Trash2 /></button>
        <label class="check"><input type="checkbox" v-model="current.published">公开</label>
        <button class="primary" :disabled="busy"><Save />{{ busy ? '处理中…' : '保存' }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.selection, .selection > div { display: flex; align-items: center; gap: 6px 14px; }
.selection {
  position: sticky; top: 0; z-index: 1; flex-wrap: wrap; padding: 6px 0; margin-bottom: 12px;
  font-size: 14px; background: var(--paper);
}
.selection > button { min-height: 40px; }
.selection > div { margin-left: auto; }
.remove { color: #9a5043; min-height: 40px; padding: 0 10px; font-size: 14px; gap: 6px; }
.remove:enabled:hover { color: #834337; background: rgb(154 80 67 / .07); }
aside .remove { margin-right: auto; }
.gallery button { position: relative; }
.gallery .mark {
  position: absolute; top: 14px; right: 14px; display: grid; place-items: center;
  width: 23px; height: 23px; border-radius: 50%; border: 2px solid white; background: rgb(41 41 41 / .2);
}
[aria-pressed=true] .mark { background: var(--text); color: white; }
@media (prefers-reduced-motion: no-preference) { .selection, .mark { animation: rise .2s var(--ease); } }
@media (max-width: 420px) {
  .selection, .selection > div { justify-content: space-between; }
  .selection > div { width: 100%; }
}
@media (380px < width <= 480px) { .multi :deep(svg) { display: none; } }
@media (max-width: 380px) { .multi span { display: none; } }
@media (max-width: 360px) { .multi + button :deep(svg) { display: none; } }
</style>
