<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef } from 'vue';
import { CloudUpload, FileUp, Pause, Play, Plus, X } from '@lucide/vue';
import { get } from '../lib/api';
import { cancelUpload, fingerprint, finishUpload, formatBytes, uploadError, uploadPath, validateDriveFile } from '../lib/drive';
import { saveFile } from '../lib/files';
import { SMALL_PART_BYTES, type FileDetails, type PendingUpload } from '../lib/types';
import EditorHeader from './EditorHeader.vue';

type QueueEntry = {
  key: number;
  file: File;
  name: string;
  source: string;
  task?: FileDetails;
  loaded: number;
  confirmed: number;
  done: boolean;
  error: string;
};

const { folders, folder } = defineProps<{ folders: string[]; folder: string }>();
const emit = defineEmits<{ close: [changed: boolean] }>();
const dialog = ref<HTMLDialogElement>(), picker = ref<HTMLInputElement>();
const entries = ref<QueueEntry[]>([]);
const pending = ref<PendingUpload[]>([]);
const targetFolder = ref(folder), published = ref(false);
const operation = ref<'loading' | 'reading' | 'uploading' | 'saving' | 'cancelling' | null>('loading');
const started = ref(false), pauseRequested = ref(false);
const current = shallowRef<QueueEntry>();
const stage = ref<'starting' | 'sending' | 'saving'>('starting');
const problem = ref(''), speed = ref(0);
const locked = computed(() => operation.value === 'uploading' || operation.value === 'saving' || operation.value === 'cancelling');
const newFiles = computed(() => entries.value.some(entry => !entry.task));
const resuming = computed(() => entries.value.some(entry => entry.task));
const totals = computed(() => {
  const result = { bytes: 0, loaded: 0, remaining: 0, done: 0, failed: 0 };
  for (const entry of entries.value) {
    result.bytes += entry.file.size;
    result.loaded += entry.loaded;
    if (entry.done) result.done++;
    else if (entry.error) result.failed++;
    else result.remaining += entry.file.size - entry.loaded;
  }
  return result;
});
const title = computed(() => {
  if (operation.value === 'cancelling') return '正在取消';
  if (operation.value === 'saving') return '正在保存';
  if (operation.value === 'reading') return '正在读取文件';
  if (operation.value === 'uploading') return pauseRequested.value ? '正在暂停' : '正在上传';
  if (!started.value) return '上传文件';
  return pauseRequested.value ? '已暂停' : '上传结果';
});
const eta = computed(() => {
  const seconds = Math.ceil(totals.value.remaining / speed.value);
  if (seconds < 60) return seconds + ' 秒';
  if (seconds < 3600) return Math.ceil(seconds / 60) + ' 分钟';
  return (seconds / 3600).toFixed(1) + ' 小时';
});

const lifetime = new AbortController();
const network = { compact: false }; // Reuse a working upload mode for the rest of the batch.
let transfer: AbortController | undefined, batch: Promise<void> | undefined;
let expected: PendingUpload | undefined;
let nextKey = 0, changed = false;

function percent(bytes: number, size: number) {
  if (bytes && bytes < size / 100) return '<1%';
  return (size ? Math.floor(100 * bytes / size) : 0) + '%';
}

onMounted(async () => {
  dialog.value?.showModal();
  try {
    pending.value = await get<PendingUpload[]>(uploadPath, lifetime.signal);
  } catch (err) {
    if (!lifetime.signal.aborted) problem.value = uploadError(err, '暂时无法查看未完成的上传');
  } finally {
    operation.value = null;
  }
});
onScopeDispose(() => {
  lifetime.abort();
  transfer?.abort();
});

function choose(task?: PendingUpload) {
  expected = task;
  picker.value?.click();
}

function pick() {
  if (!picker.value) return;
  const task = expected;
  expected = undefined;
  const added = add(picker.value.files, task);
  picker.value.value = '';
  return added;
}

async function add(selection?: FileList | null, task?: PendingUpload) {
  if (!selection?.length || operation.value || started.value) return;
  // A dropped FileList is readable only during the drop event.
  const files = Array.from(selection);
  operation.value = 'reading';
  problem.value = '';
  const incoming: QueueEntry[] = [], errors: string[] = [];
  const knownSources = new Set(entries.value.map(entry => entry.source));
  const pendingBySource = new Map(pending.value.map(item => [item.fingerprint, item]));
  let matched = !task;
  try {
    for (const file of files) {
      try {
        validateDriveFile(file);
        const source = file.size > SMALL_PART_BYTES ? await fingerprint(file) : '';
        if (lifetime.signal.aborted) return;
        if (task && source === task.fingerprint) matched = true;
        if (source && knownSources.has(source)) {
          errors.push('「' + file.name + '」已在列表中');
          continue;
        }
        knownSources.add(source);
        const resume = pendingBySource.get(source);
        const loaded = resume?.uploaded ?? 0;
        incoming.push({
          key: nextKey++, file, source, name: resume?.name ?? file.name.slice(0, 200),
          task: resume, loaded, confirmed: loaded, done: false, error: '',
        });
      } catch (err) {
        errors.push('未添加「' + file.name + '」，' + uploadError(err));
      }
    }
    if (!matched) {
      problem.value = '文件不匹配，请选择上次上传的原文件';
      return;
    }
    entries.value = entries.value.concat(incoming);
    if (errors.length) problem.value = errors[0] + (errors.length > 1 ? '。另有 ' + (errors.length - 1) + ' 个文件未添加' : '');
  } finally {
    operation.value = null;
  }
}

function remove(key: number) {
  entries.value = entries.value.filter(entry => entry.key !== key);
  problem.value = '';
}

function forget(id: string) {
  pending.value = pending.value.filter(task => task.id !== id);
}

async function finishPending(task: PendingUpload) {
  operation.value = 'saving';
  problem.value = '';
  try {
    await finishUpload(task.id);
    changed = true;
    forget(task.id);
    if (!pending.value.length) dialog.value?.close();
  } catch (err) {
    problem.value = uploadError(err, '文件未能保存，请重试');
  } finally {
    operation.value = null;
  }
}

async function cancelPending(task: PendingUpload) {
  if (!confirm('取消「' + task.name + '」的上传？已上传的进度将丢失。')) return;
  operation.value = 'cancelling';
  problem.value = '';
  try {
    await cancelUpload(task.id);
    forget(task.id);
  } catch (err) {
    problem.value = uploadError(err, '取消失败，请稍后重试');
  } finally {
    operation.value = null;
  }
}

async function upload(entry: QueueEntry) {
  current.value = entry;
  entry.error = '';
  speed.value = 0;
  const controller = new AbortController();
  transfer = controller;
  const { signal } = controller;
  const { name, folder, published: visible } = entry.task ?? {
    name: entry.name.trim(), folder: targetFolder.value.trim(), published: published.value,
  };
  let start = performance.now(), base: number | undefined;
  stage.value = entry.source ? 'starting' : 'sending';
  try {
    if (entry.task && entry.confirmed === entry.file.size) {
      stage.value = 'saving';
      await finishUpload(entry.task.id);
    } else {
      await saveFile('drive', { id: '', name, folder, published: visible }, entry.file, {
        signal, fingerprint: entry.source, network,
        started(id) {
          entry.task = { id, name, folder, published: visible };
          stage.value = 'sending';
          start = performance.now();
          base = undefined;
          if (pauseRequested.value) controller.abort();
        },
        progress(loaded, confirmed) {
          if (signal.aborted) return;
          base ??= confirmed;
          entry.loaded = loaded;
          entry.confirmed = confirmed;
          const seconds = (performance.now() - start) / 1000;
          if (seconds >= .25) speed.value = Math.max(0, (loaded - base) / seconds);
        },
        finishing() { stage.value = 'saving'; },
      });
    }
    entry.loaded = entry.confirmed = entry.file.size;
    entry.done = true;
    changed = true;
    if (entry.task) forget(entry.task.id);
  } catch (err) {
    entry.loaded = entry.confirmed;
    if (!signal.aborted) entry.error = uploadError(err, stage.value === 'saving' ? '文件未能保存，请重试' : undefined);
  } finally {
    current.value = undefined;
    transfer = undefined;
  }
}

async function run() {
  for (const entry of entries.value) {
    if (pauseRequested.value || lifetime.signal.aborted) break;
    if (!entry.done) await upload(entry);
  }
  if (operation.value === 'uploading') {
    operation.value = null;
    if (totals.value.done === entries.value.length) dialog.value?.close();
  }
}

function submit() {
  if (operation.value || !entries.value.length) return;
  if (entries.value.some(entry => !entry.task && !entry.name.trim())) {
    problem.value = '请填写文件名';
    return;
  }
  const invalid = /[\x00-\x1f\\/]/;
  if (newFiles.value && (invalid.test(targetFolder.value) || entries.value.some(entry => !entry.task && invalid.test(entry.name)))) {
    problem.value = '文件名和文件夹名称不能包含斜杠或换行';
    return;
  }
  problem.value = '';
  for (const entry of entries.value) entry.error = '';
  started.value = true;
  pauseRequested.value = false;
  operation.value = 'uploading';
  batch = run();
}

function pause() {
  pauseRequested.value = true;
  // Let an ordinary upload or a file being saved finish before stopping the queue.
  if (current.value?.task && stage.value === 'sending') transfer?.abort();
}

async function cancelBatch() {
  if (!confirm('取消剩余文件的上传？已上传完成的文件会保留。')) return;
  operation.value = 'cancelling';
  problem.value = '';
  pause();
  // An ordinary upload can still be interrupted while its bytes are being sent.
  const entry = current.value;
  if (entry && !entry.task && stage.value === 'sending' && entry.loaded < entry.file.size) transfer?.abort();
  await batch;
  const remaining: QueueEntry[] = [];
  for (const entry of entries.value) {
    if (entry.done) {
      remaining.push(entry);
    } else if (entry.task) {
      try {
        await cancelUpload(entry.task.id);
        forget(entry.task.id);
      } catch (err) {
        entry.error = uploadError(err, '取消失败，请稍后重试');
        remaining.push(entry);
      }
    }
  }
  entries.value = remaining;
  operation.value = null;
  if (!remaining.some(entry => !entry.done)) dialog.value?.close();
}
</script>

<template>
  <dialog ref="dialog" aria-label="上传文件" @cancel="locked && $event.preventDefault()" @close="emit('close', changed)">
    <form class="editor file-form" @submit.prevent="submit" @dragover.prevent @drop.prevent="add($event.dataTransfer?.files)">
      <EditorHeader :title="title" :busy="locked" @close="dialog?.close()" />
      <input ref="picker" hidden type="file" multiple aria-label="选择文件" @change="pick">
      <template v-if="!entries.length">
        <button class="pick" type="button" :disabled="!!operation" @click="choose()">
          <FileUp />选择文件或拖到这里，可多选
        </button>
        <div v-if="pending.length" class="pending">
          <p>未完成的上传</p>
          <div v-for="task in pending" :key="task.id" class="lineup">
            <button type="button" :disabled="!!operation" @click="task.uploaded === task.bytes ? finishPending(task) : choose(task)">
              <span>{{ task.name }}</span>
              <small>{{ percent(task.uploaded, task.bytes) }} · {{ task.uploaded === task.bytes ? '完成上传' : '选择原文件继续' }}</small>
            </button>
            <button class="danger" type="button" :aria-label="'取消上传 ' + task.name" title="取消上传" :disabled="!!operation" @click="cancelPending(task)"><X /></button>
          </div>
        </div>
      </template>
      <template v-else>
        <div v-if="started" class="transfer">
          <div class="lineup">
            <span role="status">已上传 {{ totals.done }} / {{ entries.length }} 个</span>
            <span>{{ percent(totals.loaded, totals.bytes) }}</span>
          </div>
          <progress aria-label="总上传进度" :value="totals.loaded" :max="totals.bytes" />
          <div class="lineup detail">
            <small>{{ formatBytes(totals.loaded) }} / {{ formatBytes(totals.bytes) }}</small>
            <small v-if="operation === 'uploading' && stage === 'sending' && !pauseRequested && speed && totals.remaining">{{ formatBytes(speed) }}/s · 剩余约 {{ eta }}</small>
          </div>
        </div>
        <div v-else class="lineup">
          <small>已选 {{ entries.length }} 个文件 · {{ formatBytes(totals.bytes) }}</small>
          <button type="button" class="add" :disabled="!!operation" @click="choose()"><Plus />继续添加</button>
        </div>
        <ul class="queue" aria-label="上传列表" tabindex="0">
          <li v-for="entry in entries" :key="entry.key">
            <input v-if="!started && !entry.task" v-model="entry.name" :aria-label="entries.length === 1 ? '文件名' : entry.file.name + ' 的文件名'"
              placeholder="文件名" required maxlength="200" :disabled="!!operation">
            <span v-else class="filename" :title="entry.name">{{ entry.name }}</span>
            <template v-if="started">
              <small v-if="entry.done">已上传</small>
              <small v-else-if="entry === current">{{ stage === 'saving' ? '正在保存' : percent(entry.loaded, entry.file.size) }}</small>
              <small v-else-if="!entry.error">{{ entry.confirmed ? percent(entry.confirmed, entry.file.size) : '等待上传' }}</small>
              <p v-if="entry.error" class="error" role="alert">{{ entry.error }}</p>
            </template>
            <template v-else>
              <small>{{ formatBytes(entry.file.size) }}</small>
              <button class="danger" type="button" :aria-label="'移除 ' + entry.name" title="移除" :disabled="!!operation" @click="remove(entry.key)"><X /></button>
              <small v-if="entry.task" class="resume">{{ entry.task.folder || '根目录' }} · {{ entry.task.published ? '公开' : '私密' }} · 继续上传</small>
            </template>
          </li>
        </ul>
        <template v-if="!started">
          <label v-if="newFiles">{{ resuming ? '新文件的文件夹' : '文件夹' }}
            <input v-model="targetFolder" list="drive-folders" placeholder="根目录" maxlength="80" :disabled="!!operation">
          </label>
          <datalist id="drive-folders"><option v-for="name in folders" :key="name" :value="name" /></datalist>
          <footer>
            <label v-if="newFiles" class="check"><input type="checkbox" v-model="published" :disabled="!!operation">{{ resuming ? '新文件公开' : '公开' }}</label>
            <button class="primary" :disabled="!!operation"><CloudUpload />{{ newFiles ? '上传' : '继续上传' }}</button>
          </footer>
        </template>
        <template v-else>
          <p v-if="!operation && totals.failed && !pauseRequested" class="result" role="status">{{ totals.failed }} 个文件上传失败</p>
          <footer>
            <button type="button" class="cancel" :disabled="operation === 'cancelling'" @click="cancelBatch">取消上传</button>
            <button v-if="operation === 'uploading' && (entries.length > 1 || current?.task)" class="primary" type="button" :disabled="pauseRequested" @click="pause"><Pause />暂停</button>
            <button v-else-if="!operation" class="primary"><Play />{{ pauseRequested ? '继续上传' : '重试失败项' }}</button>
          </footer>
        </template>
      </template>
      <p v-if="problem" class="error problem" role="alert">{{ problem }}</p>
    </form>
  </dialog>
</template>

<style scoped>
.pick {
  width: 100%; padding: 40px 12px; flex-direction: column; justify-content: center;
  border: 1px dashed rgb(41 41 41 / .25); border-radius: 20px;
}
.pick:hover { background: var(--selection); }
.pick svg { width: 28px; height: 28px; }
.lineup { display: flex; align-items: center; justify-content: space-between; gap: 4px 12px; }
.add, .cancel { min-height: 40px; font-size: 14px; white-space: nowrap; }
.add svg { width: 16px; height: 16px; }
.detail { flex-wrap: wrap; }
.transfer { font-variant-numeric: tabular-nums; }
progress { display: block; appearance: none; width: 100%; height: 6px; margin: 14px 0 10px; border: 0; background: var(--selection); border-radius: 6px; }
progress::-webkit-progress-bar { background: transparent; }
progress::-webkit-progress-value { background: var(--text); border-radius: 6px; transition: width .2s var(--ease); }
progress::-moz-progress-bar { background: var(--text); border-radius: 6px; }
.pending, .queue { max-height: 36svh; overflow-y: auto; scrollbar-width: thin; }
.pending { margin-top: 18px; }
.pending > div + div, .queue > li + li { border-top: var(--divider); }
.pending button:first-child { padding: 10px 0; align-items: start; flex-direction: column; gap: 4px; flex: 1; text-align: left; overflow-wrap: anywhere; }
.queue { list-style: none; padding: 0 2px; margin: 10px 0 0; }
.queue li { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; padding: 8px 0; }
.queue input, .filename { flex: 1; min-width: 0; }
.queue input {
  width: 0; min-height: 40px; padding: 6px 10px; font-size: 14px;
  background: var(--surface); border-radius: var(--radius); outline-offset: -2px;
}
.filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.queue small:not(.resume) { white-space: nowrap; }
.queue .danger { width: 36px; height: 36px; }
.queue .resume, .queue .error { width: 100%; overflow-wrap: anywhere; margin: 0; }
.problem { overflow-wrap: anywhere; }
.result { color: var(--quiet); font-size: 14px; margin: 12px 0 0; }
.cancel { color: #9a5043; margin-right: auto; }
footer { justify-content: end; }
@media (prefers-reduced-motion: no-preference) { .transfer, .pending { animation: rise .22s var(--ease); } }
</style>
