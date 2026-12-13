<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { CloudUpload, Download, File, LockKeyhole, Save, Trash2, X } from '@lucide/vue';
import { write } from '../lib/api';
import { useEditableList } from '../lib/list';
import type { FileDetails, FileKind, StoredFile } from '../lib/types';
import Toolbar from './Toolbar.vue';
import ListStatus from './ListStatus.vue';
import EditorHeader from './EditorHeader.vue';

const { kind } = defineProps<{ kind: FileKind }>();
const gallery = kind === 'gallery';
const { items, loading, error, reload, term, filter, reverse, matches, editor, busy, problem, persist } =
  useEditableList<StoredFile, string>(kind, `admin/files?kind=${kind}`);
const folders = computed(() => [...new Set(items.value.map(item => item.folder))]);
const filters = computed(() => [{ label: '全部', value: null }, ...folders.value.map(value => ({ value, label: value || '根目录' }))]);
const collator = new Intl.Collator('zh', { numeric: true });
const sorted = computed(() => gallery ? items.value : items.value.toSorted((a, b) => collator.compare(a.name, b.name)));
const rows = computed(() => {
  const result = sorted.value.filter(item => (filter.value === null || item.folder === filter.value)
    && matches(item.name, item.name_en, item.folder, item.folder_en));
  return reverse.value ? result.reverse() : result;
});
const lightbox = ref<HTMLDialogElement>(), picker = ref<HTMLInputElement>();
const selected = ref<StoredFile | null>(null), current = ref<FileDetails | null>(null);
const english = ref(false);
const src = (id: string) => `/api/admin/files/${id}?preview=1`;
const bytes = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : `${Math.ceil(n / 1024)} KiB`;
watch(rows, list => {
  selected.value = list.find(row => row.id === selected.value?.id) ?? (innerWidth > 800 ? list[0] ?? null : null);
});
async function open(item?: StoredFile) {
  const { id = '', name = '', name_en = '', folder = filter.value ?? (gallery ? '未分类' : ''), folder_en = '', published = false } = item ?? {};
  current.value = { id, name, name_en, folder, folder_en, published };
  english.value = false;
  problem.value = '';
  await nextTick();
  editor.value?.showModal();
}
function pick() {
  const file = picker.value?.files?.[0];
  if (file && current.value) current.value.name = gallery ? file.name.replace(/\.[^.]+$/, '') : file.name;
}
function save(remove = false) {
  const data = current.value;
  if (!data || busy.value || (remove && !confirm(`永久删除「${data.name}」及其原件？`))) return;
  if (!remove && (!data.name.trim() || (gallery && !data.folder.trim()))) {
    english.value = false;
    problem.value = gallery ? '请填写标题和分类' : '请填写文件名';
    return;
  }
  const { id, ...fields } = data;
  return persist(() => {
    if (remove) return write(`admin/files/${id}`, 'DELETE');
    if (id) return write(`admin/files/${id}`, 'PUT', fields);
    const file = picker.value?.files?.[0];
    if (!file?.size) throw new Error('请选择非空文件');
    if (file.size > 96 * 1024 * 1024) throw new Error('单个文件不能超过 96 MiB');
    return write('admin/files', 'POST', { kind, ...fields }, file);
  });
}
</script>

<template>
  <Toolbar :title="gallery ? '相册' : '云盘'" :search="gallery ? '搜索图片' : '搜索文件'" :sort="gallery ? '' : '文件名'"
    :filters="filters" v-model:term="term" v-model:filter="filter" v-model:reverse="reverse">
    <button class="primary" @click="open()"><CloudUpload />上传</button>
  </Toolbar>
  <ListStatus :loading="loading" :error="error" :empty="!rows.length" @retry="reload" />
  <div class="inspector" :class="{ selected }">
    <TransitionGroup tag="div" class="items" :class="{ gallery }" name="item">
      <button v-for="item in rows" :key="item.id" :aria-pressed="selected?.id === item.id" @click="selected = item">
        <img v-if="item.width" loading="lazy" :src="src(item.id)" alt=""><File v-else />
        <span><LockKeyhole v-if="!item.published" aria-label="私密" />{{ item.name }}</span>
        <small v-if="!gallery">{{ bytes(item.bytes) }}</small>
      </button>
    </TransitionGroup>
    <aside v-if="selected" :key="selected.id">
      <h2>{{ gallery ? '图片详情' : '文件详情' }}<button title="收起详情" aria-label="收起详情" @click="selected = null"><X /></button></h2>
      <button v-if="selected.width" class="enlarge" title="放大" @click="lightbox?.showModal()"><img :src="src(selected.id)" :alt="selected.name"></button>
      <h3>{{ selected.name }}</h3>
      <dl>
        <dt>{{ gallery ? '分类' : '文件夹' }}</dt><dd>{{ selected.folder || '根目录' }}</dd>
        <dt v-if="selected.width">尺寸</dt><dd v-if="selected.width">{{ selected.width }} × {{ selected.height }}</dd>
        <dt>大小</dt><dd>{{ bytes(selected.bytes) }}</dd>
        <dt>可见范围</dt><dd>{{ selected.published ? '公开' : '私密' }}</dd>
      </dl>
      <footer><a :href="`/api/admin/files/${selected.id}`" title="下载原件" aria-label="下载原件"><Download /></a>
        <button class="primary" @click="open(selected)">编辑</button></footer>
      <dialog v-if="selected.width" ref="lightbox" @click="lightbox?.close()"><img loading="lazy" :src="src(selected.id)" :alt="selected.name"></dialog>
    </aside>
  </div>
  <dialog ref="editor" @close="current = null" @cancel="busy && $event.preventDefault()">
    <form v-if="current" class="editor file-form" @submit.prevent="save()">
      <EditorHeader v-model="english" :busy="busy" :title="(current.id ? '编辑' : '上传') + (gallery ? '图片' : '文件')"
        :english-title="(current.id ? 'Edit ' : 'Upload ') + (gallery ? 'image' : 'file')" @close="editor?.close()" />
      <input v-if="!current.id" ref="picker" aria-label="选择文件" type="file" :accept="gallery ? 'image/jpeg,image/png,image/webp,image/gif,image/avif' : undefined" required @change="pick">
      <div class="copy" :key="String(english)" :lang="english ? 'en' : 'zh-CN'">
        <label>{{ english ? (gallery ? 'Title' : 'File name') : (gallery ? '标题' : '文件名') }}
          <input v-model="current[english ? 'name_en' : 'name']" :placeholder="english ? current.name : ''" :required="!english" maxlength="200">
        </label>
        <label>{{ english ? (gallery ? 'Collection' : 'Folder') : (gallery ? '分类' : '文件夹') }}
          <input v-model="current[english ? 'folder_en' : 'folder']" :list="english ? undefined : 'folders'"
            :placeholder="english ? current.folder || 'Home' : gallery ? '未分类' : '根目录'" :required="gallery && !english" maxlength="80">
        </label>
      </div>
      <datalist id="folders"><option v-for="folder in folders" :key="folder" :value="folder" /></datalist>
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
      <footer>
        <button type="button" class="danger" v-if="current.id" title="删除文件" aria-label="删除文件" :disabled="busy" @click="save(true)"><Trash2 /></button>
        <label class="check"><input type="checkbox" v-model="current.published">公开</label>
        <button class="primary" :disabled="busy"><Save />{{ busy ? '处理中…' : '保存' }}</button>
      </footer>
    </form>
  </dialog>
</template>
