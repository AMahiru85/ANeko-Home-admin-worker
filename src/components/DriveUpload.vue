<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef } from 'vue';
import { CloudUpload, FileUp, Pause, Play, X } from '@lucide/vue';
import { get } from '../lib/api';
import { cancelUpload, fingerprint, finishUpload, formatBytes, uploadError, uploadPath, validateDriveFile } from '../lib/drive';
import { saveFile } from '../lib/files';
import { PART_BYTES, type FileDetails, type PendingUpload } from '../lib/types';
import EditorHeader from './EditorHeader.vue';

const { folders, folder } = defineProps<{ folders: string[]; folder: string }>();
const emit = defineEmits<{ close: [changed: boolean] }>();
const dialog = ref<HTMLDialogElement>(), picker = ref<HTMLInputElement>();
const pending = ref<PendingUpload[]>([]);
const file = shallowRef<File>();
const form = ref<FileDetails>({ id: '', name: '', folder, published: false });
const phase = ref<'loading' | 'ready' | 'starting' | 'sending' | 'paused' | 'finishing' | 'cancelling'>('loading');
const problem = ref(''), taskId = ref('');
const loaded = ref(0), saved = ref(0), speed = ref(0);
const busy = computed(() => phase.value !== 'ready' && phase.value !== 'paused');
const total = computed(() => file.value?.size ?? 0);
const complete = computed(() => !!taskId.value && saved.value === total.value);
const status = computed(() => ({
  loading: '上传文件', ready: '上传文件', starting: '正在上传', sending: '正在上传',
  paused: !problem.value ? '已暂停' : complete.value ? '保存失败' : '上传中断',
  finishing: '正在保存', cancelling: '正在取消',
})[phase.value]);
const eta = computed(() => {
  const seconds = Math.ceil((total.value - loaded.value) / speed.value);
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} 分钟`;
  return `${(seconds / 3600).toFixed(1)} 小时`;
});
let controller = new AbortController();
let expected: PendingUpload | undefined, source = '';
let changed = false;

function percent(bytes: number, size: number) {
  if (bytes && bytes < size / 100) return '<1%';
  return `${Math.floor(100 * bytes / size)}%`;
}

onMounted(async () => {
  dialog.value?.showModal();
  try { pending.value = await get<PendingUpload[]>(uploadPath, controller.signal); }
  catch (err) { problem.value = uploadError(err, '暂时无法查看未完成的上传'); }
  finally { phase.value = 'ready'; }
});
onScopeDispose(() => controller.abort());

function choose(task?: PendingUpload) {
  expected = task;
  picker.value?.click();
}
async function pick(input?: File, task?: PendingUpload) {
  if (!input || busy.value || taskId.value) return;
  if (picker.value) picker.value.value = '';
  problem.value = '';
  phase.value = 'loading';
  try {
    validateDriveFile(input);
    const signature = input.size > PART_BYTES ? await fingerprint(input) : '';
    if (task && signature !== task.fingerprint) throw new Error('文件不匹配，请选择上次上传的原文件');
    const match = pending.value.find(item => item.fingerprint === signature);
    taskId.value = match?.id ?? '';
    form.value = { id: '', name: match?.name ?? input.name.slice(0, 200), folder: match?.folder ?? folder, published: match?.published ?? false };
    source = signature;
    file.value = input;
    loaded.value = saved.value = match?.uploaded ?? 0;
  } catch (err) { problem.value = uploadError(err); }
  finally { phase.value = taskId.value ? 'paused' : 'ready'; }
}
function success() {
  changed = true;
  dialog.value?.close();
}
async function finish(id: string) {
  phase.value = 'finishing';
  problem.value = '';
  try { await finishUpload(id); success(); }
  catch (err) {
    problem.value = uploadError(err, '文件未能保存，请重试');
    phase.value = file.value ? 'paused' : 'ready';
  }
}
async function submit() {
  if (!file.value || busy.value) return;
  if (complete.value) return finish(taskId.value);
  if (/[\\/]/.test(form.value.name + form.value.folder)) {
    problem.value = '文件名和文件夹名称不能包含斜杠';
    return;
  }
  problem.value = '';
  controller = new AbortController();
  const { signal } = controller;
  phase.value = file.value.size > PART_BYTES ? 'starting' : 'sending';
  loaded.value = saved.value;
  speed.value = 0;
  let start = performance.now(), base: number | undefined;
  try {
    await saveFile('drive', form.value, file.value, {
      signal, fingerprint: source,
      started(id) {
        taskId.value = id;
        phase.value = 'sending';
        start = performance.now();
      },
      progress(bytes, confirmed) {
        if (signal.aborted) return;
        base ??= confirmed;
        loaded.value = bytes;
        saved.value = confirmed;
        const seconds = (performance.now() - start) / 1000;
        if (seconds >= .25) speed.value = Math.max(0, (bytes - base) / seconds);
      },
      finishing() { phase.value = 'finishing'; },
    });
    success();
  } catch (err) {
    if (signal.aborted) return;
    problem.value = uploadError(err, complete.value ? '文件未能保存，请重试' : undefined);
    phase.value = taskId.value ? 'paused' : 'ready';
  }
}
function pause() {
  controller.abort();
  loaded.value = saved.value;
  phase.value = 'paused';
}
async function cancel(id: string, name: string) {
  if (!confirm(`取消「${name}」的上传？已上传的进度将丢失。`)) return;
  if (phase.value === 'sending') pause();
  phase.value = 'cancelling';
  problem.value = '';
  try {
    if (id) await cancelUpload(id);
    pending.value = pending.value.filter(task => task.id !== id);
    if (file.value) dialog.value?.close();
  } catch (err) { problem.value = uploadError(err, '取消失败，请稍后重试'); }
  finally { phase.value = file.value ? 'paused' : 'ready'; }
}
</script>

<template>
  <dialog ref="dialog" aria-label="上传文件" @cancel="busy && phase !== 'loading' && $event.preventDefault()" @close="emit('close', changed)">
    <form class="editor file-form" @submit.prevent="submit" @dragover.prevent @drop.prevent="pick($event.dataTransfer?.files[0])">
      <EditorHeader :title="status" :busy="busy && phase !== 'loading'" @close="dialog?.close()" />
      <input hidden type="file" ref="picker" aria-label="选择文件" @change="pick(picker?.files?.[0], expected)">
      <template v-if="!file">
        <button class="pick" type="button" :disabled="busy" @click="choose()">
          <FileUp />选择文件或拖到这里
        </button>
        <div v-if="pending.length" class="pending">
          <p>未完成的上传</p>
          <div v-for="task in pending" :key="task.id">
            <button type="button" :disabled="busy" @click="task.uploaded === task.bytes ? finish(task.id) : choose(task)">
              <span>{{ task.name }}</span>
              <small>{{ percent(task.uploaded, task.bytes) }} · {{ task.uploaded === task.bytes ? '完成上传' : '选择原文件继续' }}</small>
            </button>
            <button class="danger" type="button" :aria-label="`取消上传 ${task.name}`" title="取消上传" :disabled="busy" @click="cancel(task.id, task.name)"><X /></button>
          </div>
        </div>
      </template>
      <template v-else-if="phase === 'ready' || phase === 'loading'">
        <div class="lineup">
          <small>{{ formatBytes(total) }}</small>
          <button type="button" :disabled="busy" @click="choose()">重新选择</button>
        </div>
        <label>文件名<input v-model="form.name" required maxlength="200"></label>
        <label>文件夹<input v-model="form.folder" list="drive-folders" placeholder="根目录" maxlength="80"></label>
        <datalist id="drive-folders"><option v-for="name in folders" :key="name" :value="name" /></datalist>
        <footer>
          <label class="check"><input type="checkbox" v-model="form.published">公开</label>
          <button class="primary" :disabled="busy"><CloudUpload />上传</button>
        </footer>
      </template>
      <template v-else>
        <div class="transfer">
          <div class="lineup">
            <span :title="form.name">{{ form.name }}</span>
            <span>{{ percent(loaded, total) }}</span>
          </div>
          <progress aria-label="上传进度" :value="loaded" :max="total" />
          <div class="lineup detail">
            <small>{{ formatBytes(loaded) }} / {{ formatBytes(total) }}</small>
            <small v-if="phase === 'sending' && speed && loaded < total">{{ formatBytes(speed) }}/s · 剩余约 {{ eta }}</small>
          </div>
        </div>
        <footer>
          <button type="button" class="cancel" :disabled="busy && phase !== 'sending'" @click="cancel(taskId, form.name)">取消上传</button>
          <button v-if="taskId && phase === 'sending'" class="primary" type="button" @click="pause"><Pause />暂停</button>
          <button v-else-if="!busy" class="primary"><Play />{{ problem ? '重试' : complete ? '完成上传' : '继续上传' }}</button>
        </footer>
      </template>
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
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
.lineup, .pending > div { display: flex; align-items: center; justify-content: space-between; gap: 4px 12px; }
.lineup button, .cancel { min-height: 40px; font-size: 14px; }
.lineup span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail { flex-wrap: wrap; }
.transfer { font-variant-numeric: tabular-nums; }
progress { display: block; appearance: none; width: 100%; height: 6px; margin: 14px 0 10px; border: 0; background: var(--selection); border-radius: 6px; }
progress::-webkit-progress-bar { background: transparent; }
progress::-webkit-progress-value { background: var(--text); border-radius: 6px; transition: width .2s var(--ease); }
progress::-moz-progress-bar { background: var(--text); border-radius: 6px; }
.pending { margin-top: 18px; max-height: 38svh; overflow-y: auto; scrollbar-width: thin; }
.pending > div + div { border-top: var(--divider); }
.pending button:first-child { padding: 10px 0; align-items: start; flex-direction: column; gap: 4px; flex: 1; text-align: left; overflow-wrap: anywhere; }
.cancel { color: #9a5043; }
@media (prefers-reduced-motion: no-preference) { .transfer, .pending { animation: rise .22s var(--ease); } }
</style>
