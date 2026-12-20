<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Trash2 } from '@lucide/vue';
import { deletePhotos, preview, type Photo } from '../lib/files';
import type { StoredFile } from '../lib/types';

const { items, hiddenCount } = defineProps<{ items: StoredFile[]; hiddenCount: number }>();
const emit = defineEmits<{ close: [failed?: string[]] }>();
const dialog = ref<HTMLDialogElement>();
const busy = ref(false), processed = ref(0);
const pending = ref<Photo[]>(items.map(item => ({ ...item, preview: preview(item.id) })));

onMounted(() => dialog.value?.showModal());
function close() {
  emit('close', processed.value ? pending.value.map(photo => photo.id) : undefined);
}
async function submit() {
  if (busy.value || !pending.value.length) return;
  busy.value = true;
  processed.value = 0;
  pending.value = await deletePhotos(pending.value, () => processed.value++);
  busy.value = false;
  if (!pending.value.length) dialog.value?.close();
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="delete-title" aria-describedby="delete-warning"
    @cancel="busy && $event.preventDefault()" @close="close">
    <div class="editor file-form">
      <h2 id="delete-title">{{ pending.length > 1 ? '删除 ' + pending.length + ' 张照片' : '删除照片' }}</h2>
      <p id="delete-warning">照片和原图将被永久删除，无法恢复。
        <span v-if="hiddenCount && !processed && !busy">其中 {{ hiddenCount }} 张不在当前筛选结果中。</span>
      </p>
      <ul>
        <li v-for="photo in pending" :key="photo.id">
          <img v-if="items.length <= 6" :src="photo.preview" alt="">
          <div>{{ photo.name }}<small>{{ photo.folder }}</small>
            <p v-if="photo.error" class="error">{{ photo.error }}</p>
          </div>
        </li>
      </ul>
      <p v-if="processed && !busy && pending.length" class="error" role="alert">已删除 {{ items.length - pending.length }} 张，{{ pending.length }} 张失败。仅重试失败项。</p>
      <footer>
        <button autofocus :disabled="busy" @click="dialog?.close()">{{ processed && !busy ? '关闭' : '取消' }}</button>
        <button class="primary" :disabled="busy" @click="submit" aria-live="polite">
          <Trash2 />{{ busy ? processed + ' / ' + pending.length : processed ? '重试删除' : '确认删除' }}
        </button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
#delete-warning { margin: 12px 0 16px; color: var(--prose); font-size: 14px; }
#delete-warning span { display: block; color: #9a5043; }
ul { max-height: min(40svh, 320px); overflow: auto; scrollbar-width: thin; margin: 0; padding: 0; }
li { display: flex; align-items: center; gap: 12px; padding: 10px 0; overflow-wrap: anywhere; }
li + li { border-top: var(--divider); }
li img { width: 54px; height: 54px; border-radius: var(--radius); flex: none; }
li small { display: block; }
li .error { margin-top: 4px; }
footer button:first-child { min-height: 40px; padding: 0 12px; }
footer button:first-child:hover { background: var(--selection); }
.primary { background: #9a5043; }
.primary:enabled:hover { background: #834337; }
</style>
