import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watchEffect, type Ref } from 'vue';
import { errorMessage, get, summary } from './api';
import type { Section } from './types';

export function useList<T>(section: Section, path: string, count = (rows: T[]) => rows.length) {
  const items = ref([]) as Ref<T[]>;
  const loading = ref(true), error = ref('');
  const term = ref(''), reverse = ref(false);
  const query = computed(() => term.value.toLowerCase());
  const matches = (...fields: string[]) => !query.value || fields.some(field => field.toLowerCase().includes(query.value));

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
  function filtered(predicate: (item: T) => boolean, source = items.value) {
    const rows = source.filter(predicate);
    return reverse.value ? rows.reverse() : rows;
  }
  return { items, loading, error, reload, term, reverse, matches, filtered };
}

export function useEditableList<T, F extends string | boolean, Form>(section: Exclude<Section, 'mail'>, path: string) {
  const list = useList<T>(section, path);
  const filter = shallowRef<F | null>(null);
  const editor = ref<HTMLDialogElement>();
  const current = ref(null) as Ref<Form | null>;
  const english = ref(false);
  const busy = ref(false), problem = ref('');
  async function show(form: Form) {
    current.value = form;
    english.value = false;
    problem.value = '';
    await nextTick();
    editor.value?.showModal();
  }
  function invalid(message: string, inEnglish = false) {
    english.value = inEnglish;
    problem.value = message;
  }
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
  return { ...list, filter, editor, current, english, busy, problem, show, invalid, persist };
}
