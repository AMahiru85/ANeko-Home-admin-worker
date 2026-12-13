import { computed, onMounted, onScopeDispose, ref, shallowRef, watchEffect, type Ref } from 'vue';
import { errorMessage, get, summary } from './api';
import type { Section } from './types';

export function useList<T>(section: Section, path: string, count = (rows: T[]) => rows.length) {
  const items = ref([]) as Ref<T[]>;
  const loading = ref(true), error = ref('');
  const term = ref(''), reverse = ref(false);
  const query = computed(() => term.value.toLowerCase());
  const matches = (...fields: string[]) => !query.value || fields.join(' ').toLowerCase().includes(query.value);

  let request: AbortController | undefined;
  async function reload() {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    loading.value = true;
    error.value = '';
    try {
      const rows = await get<T[]>(path, signal);
      if (!Array.isArray(rows)) throw new Error('返回的数据格式有误');
      if (!signal.aborted) items.value = rows;
    } catch (err) {
      if (!signal.aborted) error.value = errorMessage(err);
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }
  onMounted(reload);
  onScopeDispose(() => request?.abort());
  watchEffect(() => {
    if (summary.value && !loading.value && !error.value) summary.value.counts[section] = count(items.value);
  });
  return { items, loading, error, reload, term, reverse, matches };
}

export function useEditableList<T, F extends string | boolean>(section: Exclude<Section, 'mail'>, path: string) {
  const list = useList<T>(section, path);
  const filter = shallowRef<F | null>(null);
  const editor = ref<HTMLDialogElement>();
  const busy = ref(false), problem = ref('');
  async function persist(action: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    problem.value = '';
    try {
      await action();
      if (!editor.value) return;
      editor.value.close();
      filter.value = null;
      list.term.value = '';
      await list.reload();
    } catch (err) { problem.value = errorMessage(err); }
    finally { busy.value = false; }
  }
  return { ...list, filter, editor, busy, problem, persist };
}
