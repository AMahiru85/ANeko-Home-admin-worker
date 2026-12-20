<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue';
import { ChevronRight, FileUp, Plus, Save, Trash2 } from '@lucide/vue';
import { errorMessage, get, write } from '../lib/api';
import { useEditableList } from '../lib/list';
import { importMarkdown, newPost } from '../lib/posts';
import type { Post, PostSummary } from '../lib/types';
import Toolbar from './Toolbar.vue';
import ListStatus from './ListStatus.vue';
import EditorHeader from './EditorHeader.vue';
import MarkdownEditor from './MarkdownEditor.vue';

const { loading, error, reload, term, filter, reverse, matches, filtered,
  editor, current: post, busy, problem, show, persist } =
  useEditableList<PostSummary, boolean, Post>('blog', 'admin/posts');
const filters = [{ label: '全部', value: null }, { label: '已发布', value: true }, { label: '草稿', value: false }];
const years = computed(() => {
  const rows = filtered(p => (filter.value === null || p.published === filter.value)
    && matches(p.title, p.slug, p.category));
  return Map.groupBy(rows, row => row.date.slice(0, 4));
});

const details = new AbortController();
onScopeDispose(() => details.abort());
const picker = ref<HTMLInputElement>();
const uploadError = ref('');
const dragging = ref(false);
let original: string;
async function edit(source?: string | File) {
  if (busy.value || post.value) return;
  uploadError.value = '';
  busy.value = true;
  const importing = source instanceof File;
  try {
    const data = importing ? await importMarkdown(source)
      : source ? await get<Post>(`admin/posts/${source}`, details.signal) : newPost();
    if (details.signal.aborted) return;
    original = importing ? '' : JSON.stringify(data);
    await show(data);
  } catch (err) {
    if (!details.signal.aborted) {
      if (importing) uploadError.value = errorMessage(err);
      else error.value = errorMessage(err);
    }
  } finally { busy.value = false; }
}
function pick() {
  const input = picker.value;
  const file = input?.files?.[0];
  if (!input || !file) return;
  input.value = '';
  void edit(file);
}
function dragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragging.value = !busy.value && !post.value;
  event.dataTransfer.dropEffect = dragging.value ? 'copy' : 'none';
}
function dragLeave(event: DragEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) dragging.value = false;
}
function drop(event: DragEvent) {
  dragging.value = false;
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  if (files.length !== 1) uploadError.value = '一次只能上传一篇 Markdown 文章';
  else void edit(files[0]);
}
function close() {
  if (!busy.value && (original === JSON.stringify(post.value) || confirm('放弃未保存的修改？'))) editor.value?.close();
}
function save(remove = false) {
  const p = post.value;
  if (!p || busy.value || (remove && !confirm(`永久删除「${p.title}」？`))) return;
  if (!remove && (!p.title.trim() || !p.category.trim() || (p.published && !p.body.trim()))) {
    problem.value = '请填写标题和分类，发布时还需要正文';
    return;
  }
  const { id, ...fields } = p;
  const path = id ? `admin/posts/${id}` : 'admin/posts';
  if (remove) return persist(() => write(path, 'DELETE'));
  fields.slug ||= crypto.randomUUID();
  return persist(() => write(path, id ? 'PUT' : 'POST', fields));
}
</script>

<template>
  <div class="post-list" @dragover="dragOver" @dragleave="dragLeave" @drop.prevent="drop">
    <Toolbar title="博客" search="搜索文章" sort="日期" :filters="filters" v-model:term="term" v-model:filter="filter" v-model:reverse="reverse">
      <input type="file" hidden ref="picker" accept=".md,.markdown,text/markdown" @change="pick">
      <button class="primary upload" :disabled="busy" title="上传 Markdown" aria-label="上传 Markdown" @click="picker?.click()">
        <FileUp /><span>上传<span> Markdown</span></span>
      </button>
      <button class="primary" :disabled="busy" @click="edit()"><Plus />写文章</button>
    </Toolbar>
    <p v-if="uploadError" class="error" role="alert">{{ uploadError }}</p>
    <ListStatus :loading="loading" :error="error" :empty="!years.size && !uploadError" @retry="reload" />
    <section class="year" v-for="[year, entries] in years" :key="`${year}-${filter}-${reverse}`">
      <h2>{{ year }}</h2>
      <div>
        <button class="line" v-for="entry in entries" :key="entry.id" @click="edit(entry.id)">
          <span>{{ entry.title }}</span>
          <span class="state" :class="{ draft: !entry.published }">{{ entry.published ? '已发布' : '草稿' }}</span>
          <time :datetime="entry.date">{{ entry.date.slice(5).replace('-', ' / ') }}</time><ChevronRight />
        </button>
      </div>
    </section>
    <div v-if="dragging" class="drop-hint"><FileUp />松开以导入 Markdown</div>
  </div>
  <dialog ref="editor" @cancel.prevent="close" @close="post = null" aria-label="编辑文章">
    <form class="editor" v-if="post" @submit.prevent="save()">
      <EditorHeader :busy="busy" :title="post.id ? '编辑文章' : '写文章'" @close="close" />
      <div class="properties">
        <label>日期<input type="date" v-model="post.date" required></label>
        <label>短地址<input v-model.trim="post.slug" placeholder="自动生成" :required="!!post.id" maxlength="100"></label>
        <label>分类<input v-model="post.category" maxlength="48" required></label>
      </div>
      <input class="headline" v-model="post.title" placeholder="文章标题" aria-label="文章标题" maxlength="180" required>
      <MarkdownEditor v-model="post.body" />
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
      <footer>
        <button type="button" class="danger" v-if="post.id" title="删除文章" aria-label="删除文章" :disabled="busy" @click="save(true)"><Trash2 /></button>
        <label class="check"><input type="checkbox" v-model="post.published">发布</label>
        <button class="primary" :disabled="busy"><Save />{{ post.published ? '保存并发布' : '保存草稿' }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.post-list { position: relative; min-height: 50svh; }
.drop-hint {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 10px;
  pointer-events: none; background: rgb(246 246 246 / .93); color: var(--prose);
  border: 1px dashed var(--quiet); border-radius: var(--dialog-radius);
}
@media (max-width: 540px) { .upload span span { display: none; } }
@media (max-width: 380px) {
  .upload { width: 40px; padding: 0; flex: none; }
  .upload span { display: none; }
}
@media (max-width: 350px) { .post-list :deep(.search svg) { display: none; } }
</style>
