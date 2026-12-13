<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref } from 'vue';
import { ChevronRight, Plus, Save, Trash2, X } from '@lucide/vue';
import { errorMessage, get, write } from '../lib/api';
import { useEditableList } from '../lib/list';
import type { Post, PostSummary } from '../lib/types';
import Toolbar from './Toolbar.vue';
import ListStatus from './ListStatus.vue';

const { items, loading, error, reload, term, filter, reverse, matches, editor, busy, problem, persist } =
  useEditableList<PostSummary, boolean>('blog', 'admin/posts');
const filters = [{ label: '全部', value: null }, { label: '已发布', value: true }, { label: '草稿', value: false }];
const years = computed(() => {
  const rows = items.value.filter(p => (filter.value === null || p.published === filter.value)
    && matches(p.title, p.title_en, p.slug, p.category));
  return Map.groupBy(reverse.value ? rows.reverse() : rows, row => row.date.slice(0, 4));
});

const post = ref<Post | null>(null), english = ref(false);
const details = new AbortController();
onScopeDispose(() => details.abort());
let original: string;
async function edit(id?: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    post.value = id ? await get<Post>(`admin/posts/${id}`, details.signal) : {
      id: '', slug: '', date: new Date().toLocaleDateString('sv-SE'), title: '', category: '随笔', body: '',
      title_en: '', category_en: '', body_en: '', published: false,
    };
    original = JSON.stringify(post.value);
    problem.value = '';
    english.value = false;
    await nextTick();
    editor.value?.showModal();
  } catch (err) { error.value = errorMessage(err); }
  finally { busy.value = false; }
}
function close() {
  if (!busy.value && (original === JSON.stringify(post.value) || confirm('放弃未保存的修改？'))) editor.value?.close();
}
function save(remove = false) {
  const p = post.value;
  if (!p || busy.value || (remove && !confirm(`永久删除「${p.title}」？`))) return;
  if (!remove && (!p.title.trim() || !p.category.trim() || (p.published && !p.body.trim()))) {
    english.value = false;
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
  <Toolbar title="博客" search="搜索文章" sort="日期" :filters="filters" v-model:term="term" v-model:filter="filter" v-model:reverse="reverse">
    <button class="primary" @click="edit()"><Plus />写文章</button>
  </Toolbar>
  <ListStatus :loading="loading" :error="error" :empty="!years.size" @retry="reload" />
  <section class="year" v-for="[year, entries] in years" :key="year">
    <h2>{{ year }}</h2>
    <div>
      <button class="line" v-for="entry in entries" :key="entry.id" @click="edit(entry.id)">
        <span>{{ entry.title }}</span>
        <span class="state" :class="{ draft: !entry.published }">{{ entry.published ? '已发布' : '草稿' }}</span>
        <time :datetime="entry.date">{{ entry.date.slice(5).replace('-', ' / ') }}</time><ChevronRight />
      </button>
    </div>
  </section>
  <dialog ref="editor" @cancel.prevent="close" @close="post = null" aria-label="编辑文章">
    <form class="editor" v-if="post" @submit.prevent="save()">
      <header>
        <div class="actions">
          <button type="button" :aria-pressed="!english" @click="english = false">中文</button>
          <button type="button" :aria-pressed="english" @click="english = true">English</button>
        </div>
        <button type="button" title="关闭" aria-label="关闭" @click="close"><X /></button>
      </header>
      <div class="properties">
        <label>日期<input type="date" v-model="post.date" required></label>
        <label>短地址<input v-model.trim="post.slug" placeholder="自动生成" :required="!!post.id" maxlength="100"></label>
        <label v-if="english">英文分类<input v-model="post.category_en" :placeholder="post.category" maxlength="48"></label>
        <label v-else>分类<input v-model="post.category" maxlength="48" required></label>
      </div>
      <template v-if="english">
        <input class="headline" v-model="post.title_en" placeholder="Title" aria-label="英文标题" maxlength="180">
        <textarea v-model="post.body_en" placeholder="Write here…" aria-label="英文正文" maxlength="120000" />
      </template>
      <template v-else>
        <input class="headline" v-model="post.title" placeholder="文章标题" aria-label="文章标题" maxlength="180" required>
        <textarea v-model="post.body" placeholder="写点什么…" aria-label="正文" maxlength="120000" />
      </template>
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
      <footer>
        <button type="button" class="danger" v-if="post.id" title="删除文章" aria-label="删除文章" :disabled="busy" @click="save(true)"><Trash2 /></button>
        <label class="check"><input type="checkbox" v-model="post.published">发布</label>
        <button class="primary" :disabled="busy"><Save />{{ post.published ? '保存并发布' : '保存草稿' }}</button>
      </footer>
    </form>
  </dialog>
</template>
