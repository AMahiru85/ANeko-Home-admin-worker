<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from 'vue';
import { CloudUpload, Eye, ImagePlus, LockKeyhole, Save, X } from '@lucide/vue';
import { preview, savePhotos, type Photo } from '../lib/files';
import type { StoredFile } from '../lib/types';
import EditorHeader from './EditorHeader.vue';

const { items, folders, folder } = defineProps<{ items: StoredFile[]; folders: string[]; folder: string }>();
defineEmits<{ close: [changed: boolean] }>();
const dialog = ref<HTMLDialogElement>(), picker = ref<HTMLInputElement>();
const uploading = !items.length;
const title = uploading ? '上传照片' : '批量编辑';
const originals = new Map(items.map(item => [item.id, item]));
const photos = ref<Photo[]>(items.map(({ id, name, folder, published }) => ({ id, name, folder, published, preview: preview(id) })));
const busy = ref(false), processed = ref(0), saved = ref(0);
const prefix = ref<string | null>(null);
const pending = computed(() => photos.value.filter(p => {
  const original = originals.get(p.id);
  return !original || original.name !== p.name.trim() || original.folder !== p.folder.trim() || original.published !== p.published;
}));
const failures = computed(() => pending.value.filter(p => p.error).length);
const action = computed(() => {
  if (busy.value) return `${processed.value} / ${pending.value.length}`;
  if (failures.value && failures.value === pending.value.length) return '重试';
  return uploading ? '上传' : '保存修改';
});

// Show a shared value only when all photos agree. Mixed values stay untouched until explicitly changed.
function common<K extends 'folder' | 'published'>(field: K) {
  const value = photos.value[0]?.[field];
  return photos.value.every(p => p[field] === value) ? value : undefined;
}
const commonFolder = computed({
  get: () => common('folder') ?? '',
  set: (value: string) => { for (const p of photos.value) p.folder = value; },
});
const visibility = computed(() => common('published'));
function setVisibility(value: boolean) {
  for (const p of photos.value) p.published = value;
}
function rename() {
  const name = prefix.value?.trim();
  if (!name || busy.value) return;
  const digits = Math.max(2, String(photos.value.length).length);
  photos.value.forEach((p, i) => { p.name = name + ' ' + String(i + 1).padStart(digits, '0'); });
  prefix.value = null;
}
function add(files?: FileList | null) {
  if (!uploading || busy.value || !files?.length) return;
  const defaults = { folder: commonFolder.value || folder, published: visibility.value ?? false };
  for (const file of files) {
    const name = file.name.replace(/\.[^.]+$/, '').slice(0, 200);
    photos.value.push({ id: '', file, name, ...defaults, preview: URL.createObjectURL(file) });
  }
  const input = picker.value;
  if (input) input.value = '';
}
function release(photo: Photo) {
  if (photo.file) URL.revokeObjectURL(photo.preview);
}
function remove(index: number) {
  release(photos.value[index]);
  photos.value.splice(index, 1);
  if (photos.value.length < 2) prefix.value = null;
}
onMounted(() => dialog.value?.showModal());
onScopeDispose(() => photos.value.forEach(release));

async function submit() {
  if (busy.value || prefix.value !== null || !pending.value.length) return;
  busy.value = true;
  processed.value = 0;
  const changes = pending.value;
  const failed = await savePhotos(changes, () => processed.value++);
  busy.value = false;
  saved.value += changes.length - failed.length;
  if (!failed.length) return dialog.value?.close();
  // Never resubmit successful uploads when retrying a partial batch.
  for (const p of photos.value) if (!p.error) release(p);
  photos.value = failed;
}
</script>

<template>
  <dialog ref="dialog" :aria-label="title" @cancel="busy && $event.preventDefault()" @close="$emit('close', saved > 0)">
    <form class="editor photos" @submit.prevent="submit" @dragover.prevent @drop.prevent="add($event.dataTransfer?.files)">
      <EditorHeader :title="photos.length ? title + ' · ' + photos.length + ' 张' : title" :busy="busy" @close="dialog?.close()">
        <button v-if="photos.length > 1" type="button" class="rename" :disabled="busy" :aria-expanded="prefix !== null"
          @click="prefix = prefix === null ? '' : null">{{ prefix === null ? '批量命名' : '取消命名' }}</button>
      </EditorHeader>
      <fieldset :disabled="busy">
        <input v-if="uploading" ref="picker" hidden type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
          aria-label="选择照片" @change="add(picker?.files)">
        <button v-if="!photos.length" class="pick" type="button" @click="picker?.click()">
          <ImagePlus />选择照片或拖到这里，可多选
          <small>JPEG、PNG、WebP、GIF、AVIF · 每张不超过 96 MiB</small>
        </button>
        <div v-if="prefix !== null" class="settings">
          <label>标题前缀<input v-model="prefix" maxlength="180" placeholder="例如：旅行" @keydown.enter.prevent="rename"></label>
          <button class="primary" type="button" :disabled="!prefix.trim()" @click="rename">按序命名</button>
        </div>
        <div v-else-if="photos.length > 1" class="settings">
          <label>统一分类<input list="photo-folders" v-model="commonFolder" maxlength="80" placeholder="保留各自分类"></label>
          <div class="visibility">统一可见范围
            <div role="group" aria-label="统一可见范围">
              <button type="button" :aria-pressed="visibility === false" @click="setVisibility(false)">私密</button>
              <button type="button" :aria-pressed="visibility === true" @click="setVisibility(true)">公开</button>
            </div>
          </div>
        </div>
        <div class="queue" v-if="photos.length">
          <div class="photo" v-for="(p, i) in photos" :key="p.preview">
            <img :src="p.preview" loading="lazy" decoding="async" alt="">
            <div class="fields">
              <label>标题<input required v-model="p.name" maxlength="200" :aria-label="`第 ${i + 1} 张标题`" placeholder="照片标题"></label>
              <label>分类<input required v-model="p.folder" list="photo-folders" maxlength="80" placeholder="输入或选择分类"
                :aria-label="`第 ${i + 1} 张分类`"></label>
            </div>
            <div class="options">
              <button type="button" :aria-pressed="p.published" :aria-label="`第 ${i + 1} 张公开`" @click="p.published = !p.published">
                <Eye v-if="p.published" /><LockKeyhole v-else />{{ p.published ? '公开' : '私密' }}
              </button>
              <button v-if="uploading" type="button" :aria-label="`移除第 ${i + 1} 张`" title="移除" @click="remove(i)"><X /></button>
            </div>
            <p class="error" role="alert" v-if="p.error">{{ p.error }}</p>
          </div>
        </div>
        <datalist id="photo-folders"><option v-for="name in folders" :key="name" :value="name" /></datalist>
      </fieldset>
      <p class="error" role="status" v-if="!busy && failures">已成功 {{ saved }} 张，{{ failures }} 张失败。请检查后重试。</p>
      <footer v-if="photos.length">
        <button v-if="uploading" type="button" :disabled="busy" @click="picker?.click()"><ImagePlus />继续添加</button>
        <button class="primary" :disabled="busy || !pending.length || prefix !== null" aria-live="polite">
          <CloudUpload v-if="uploading" /><Save v-else />{{ action }}
        </button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.photos { width: min(680px, 92vw); }
.photos .rename { width: auto; margin-left: auto; padding: 0 8px; border-radius: var(--radius); font-size: 14px; color: var(--prose); }
fieldset { border: 0; min-width: 0; padding: 0; margin: 0; }
.pick {
  width: 100%; min-height: 200px; border: 1px dashed rgb(41 41 41 / .25); border-radius: var(--dialog-radius);
  flex-direction: column; justify-content: center; padding: 20px; color: var(--prose);
}
.pick:hover, .options button:hover { background: var(--selection); }
.pick svg { width: 28px; height: 28px; margin-bottom: 6px; }
.settings, .photo, .options, .visibility div { display: flex; align-items: center; gap: 12px; }
.settings { padding-bottom: 18px; border-bottom: var(--divider); }
.settings label { flex: 1; }
.settings > button { align-self: end; min-height: 44px; }
.visibility { color: var(--quiet); font-size: 14px; }
.visibility div { margin-top: 8px; background: var(--selection); border-radius: var(--radius); padding: 4px; gap: 0; }
.visibility button { min-height: 36px; padding: 0 16px; border-radius: calc(var(--radius) - 4px); }
.visibility [aria-pressed=true] { color: var(--ink); background: var(--surface); }
.queue { max-height: min(46svh, 440px); overflow: auto; scrollbar-width: thin; margin-inline: -4px; padding: 4px; }
.photo { flex-wrap: wrap; padding: 14px 0; }
.photo + .photo { border-top: var(--divider); }
.photo img { width: 70px; height: 70px; border-radius: var(--radius); }
.fields { flex: 1; min-width: 0; display: grid; grid-template-columns: 3fr 2fr; gap: 10px; }
.options { gap: 2px; }
.options button { min-height: 40px; padding: 0 8px; font-size: 14px; gap: 6px; color: var(--quiet); }
.options [aria-pressed=true] { color: var(--ink); background: var(--surface); }
.photo .error { width: 100%; margin: 0; }
footer .primary { margin-left: auto; }
@media (prefers-reduced-motion: no-preference) { .settings, .queue { animation: rise .22s var(--ease); } }
@media (max-width: 380px) { .photos :deep(h2) { font-size: 16px; } }
@media (max-width: 590px) {
  .photo, .settings { gap: 8px; }
  .photo img { width: 52px; height: 72px; }
  .fields { grid-template-columns: minmax(0,1fr); gap: 6px; }
  .fields label { display: flex; align-items: center; white-space: nowrap; font-size: 13px; }
  .fields label input { padding-inline: 8px; }
  .options { flex-direction: column; }
  .options button { padding: 0 4px; gap: 3px; }
  .visibility button { padding: 0 10px; }
  footer { font-size: 14px; }
}
</style>
