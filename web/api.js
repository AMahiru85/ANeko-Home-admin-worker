import { ref } from 'vue';

export const signedIn = ref(false);

export async function api(path, method = 'GET', data, file) {
  const headers = {};
  if (file) headers['X-File-Meta'] = encodeURIComponent(JSON.stringify(data));
  else if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    method, headers, credentials: 'same-origin', cache: 'no-store',
    body: file ?? (data && JSON.stringify(data)),
  });
  if (response.status === 204) return;
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) signedIn.value = false;
    throw new Error(result?.error || `请求失败 (${response.status})`);
  }
  return result;
}

export function matches(term, ...values) {
  return values.join(' ').toLowerCase().includes(term.toLowerCase());
}

export function useList(path) {
  const items = ref([]), loading = ref(false), error = ref('');
  async function reload() {
    loading.value = true;
    error.value = '';
    try { items.value = await api(path); }
    catch (err) { error.value = err.message; }
    finally { loading.value = false; }
  }
  reload();
  return { items, loading, error, reload };
}
