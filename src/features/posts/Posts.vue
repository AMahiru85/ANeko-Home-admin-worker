<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue';
import { ChevronRight, FileUp, Plus, Save, Trash2 } from '@lucide/vue';
import { errorMessage, get, write } from '../../lib/api';
import { useEditableList } from '../../lib/list';
import { importMarkdown, newPost } from './markdown';
import { POST_CATEGORY_LIMIT, POST_SLUG_LIMIT, POST_TITLE_LIMIT, type Post, type PostSummary } from '../../../shared/contracts';
import Toolbar from '../../components/Toolbar.vue';
import ListStatus from '../../components/ListStatus.vue';
import EditorHeader from '../../components/EditorHeader.vue';
import MarkdownEditor from './MarkdownEditor.vue';

const POSTS = 'admin/posts';
const postPath = (id: string) => id ? POSTS + '/' + id : POSTS;
const { loading, error, reload, term, filter, reverse, matches, filtered,
  editor, form: post, busy, problem, show, persist } =
  useEditableList<PostSummary, boolean, Post>('blog', POSTS);
const filters = [{ label: '全部', value: null }, { label: '已发布', value: true }, { label: '草稿', value: false }];
const years = computed(() => {
  const rows = filtered(p => (filter.value === null || p.published === filter.value)
    && matches(p.title, p.slug, p.category));
  return Map.groupBy(rows, row => row.date.slice(0, 4));
});

const lifetime = new AbortController();
onScopeDispose(() => lifetime.abort());
const editorTitle = computed(() => post.value?.id ? '编辑文章' : '写文章');
const picker = ref<HTMLInputElement>();
const uploadError = ref('');
const revision = ref(0);
const dragging = ref(false);
let original: string;
const unchanged = () => original === JSON.stringify(post.value);

async function edit(id?: string) {
  if (busy.value || post.value) return;
  uploadError.value = '';
  dragging.value = false;
  busy.value = true;
  try {
    const data = id ? await get<Post>(postPath(id), lifetime.signal) : newPost();
    if (lifetime.signal.aborted) return;
    original = JSON.stringify(data);
    await show(data);
  } catch (err) {
    if (!lifetime.signal.aborted) error.value = errorMessage(err);
  } finally { busy.value = false; }
}
async function upload(files?: FileList | null) {
  if (!files?.length || busy.value || !post.value || post.value.id) return;
  if (files.length !== 1) {
    uploadError.value = '一次只能上传一篇 Markdown 文章';
    return;
  }
  const file = files[0];
  const input = picker.value;
  if (input) input.value = '';
  busy.value = true;
  uploadError.value = '';
  try {
    const data = await importMarkdown(file);
    if (lifetime.signal.aborted || (!unchanged() && !confirm('导入将替换当前文章的标题、正文和其他设置，继续吗？'))) return;
    post.value = data;
    problem.value = '';
    revision.value++;
  } catch (err) {
    uploadError.value = errorMessage(err);
  } finally { busy.value = false; }
}
function dragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragging.value = !busy.value && !post.value?.id;
  event.dataTransfer.dropEffect = dragging.value ? 'copy' : 'none';
}
function dragLeave(event: DragEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) dragging.value = false;
}
function drop(event: DragEvent) {
  dragging.value = false;
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  event.preventDefault();
  void upload(files);
}
function close() {
  if (!busy.value && (unchanged() || confirm('放弃未保存的修改？'))) editor.value?.close();
}
function save(remove = false) {
  const draft = post.value;
  if (!draft || busy.value || (remove && !confirm(`永久删除「${draft.title}」？`))) return;
  if (!remove && (!draft.title.trim() || !draft.category.trim() || (draft.published && !draft.body.trim()))) {
    problem.value = '请填写标题和分类，发布时还需要正文';
    return;
  }
  const { id, ...fields } = draft;
  const path = postPath(id);
  if (remove) return persist(() => write(path, 'DELETE'));
  fields.slug ||= crypto.randomUUID();
  return persist(() => write(path, id ? 'PUT' : 'POST', fields));
}
</script>

<template>
  <Toolbar title="博客" search="搜索文章" sort="日期" :filters="filters" v-model:term="term" v-model:filter="filter" v-model:reverse="reverse">
    <button class="primary" :disabled="busy" @click="edit()"><Plus />写文章</button>
  </Toolbar>
  <ListStatus :loading="loading" :error="error" :empty="!years.size" @retry="reload" />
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
  <dialog ref="editor" @cancel.prevent="close" @close="post = null" :aria-label="editorTitle">
    <form class="editor" v-if="post" @submit.prevent="save()" @dragover="dragOver" @dragleave="dragLeave" @drop="drop">
      <EditorHeader :busy="busy" :title="editorTitle" @close="close">
        <template v-if="!post.id">
          <input type="file" hidden ref="picker" accept=".md,.markdown,text/markdown" @change="upload(picker?.files)">
          <button type="button" class="primary upload" :disabled="busy" aria-label="上传 Markdown" @click="picker?.click()">
            <FileUp />上传<span>Markdown</span>
          </button>
        </template>
      </EditorHeader>
      <p v-if="uploadError" class="error upload-error" role="alert">{{ uploadError }}</p>
      <div class="properties">
        <label>日期<input type="date" v-model="post.date" required></label>
        <label>分类<input v-model="post.category" placeholder="例如：随笔" :maxlength="POST_CATEGORY_LIMIT" required></label>
        <label>短地址<input v-model.trim="post.slug" placeholder="自动生成" :required="!!post.id" :maxlength="POST_SLUG_LIMIT"></label>
      </div>
      <input class="headline" v-model="post.title" placeholder="文章标题" aria-label="文章标题" :maxlength="POST_TITLE_LIMIT" required>
      <MarkdownEditor :key="revision" v-model="post.body" />
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
      <footer>
        <button type="button" class="danger" v-if="post.id" title="删除文章" aria-label="删除文章" :disabled="busy" @click="save(true)"><Trash2 /></button>
        <label class="check"><input type="checkbox" v-model="post.published">发布</label>
        <button class="primary" :disabled="busy"><Save />{{ post.published ? '保存并发布' : '保存草稿' }}</button>
      </footer>
      <div v-if="dragging" class="drop-hint"><FileUp />松开以导入 Markdown</div>
    </form>
  </dialog>
</template>

<style scoped>
.editor { position: relative; }
.editor .upload {
  margin-left: auto; width: auto; min-height: 40px; padding: 0 12px; gap: 6px;
  border-radius: var(--radius); font-size: 14px;
}
.upload-error { margin: 0 0 14px; }
.drop-hint {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 10px;
  pointer-events: none; background: rgb(246 246 246 / .93); color: var(--prose);
  border: 1px dashed var(--quiet); border-radius: var(--dialog-radius);
}
@media (max-width: 380px) { .upload span { display: none; } }
</style>
