import { ref } from 'vue';
import type { Summary } from '../../shared/contracts';

export const summary = ref<Summary | null>(null);
export const apiUrl = (path: string) => '/api/' + path;

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '请求失败';
}

function failure(status: number, message?: string) {
  if (status === 401) summary.value = null;
  return Object.assign(new Error(message || `请求失败 (${status})`), { status });
}

async function request(path: string, init: RequestInit) {
  const response = await fetch(apiUrl(path), { cache: 'no-store', ...init });
  if (response.ok) return response;
  const result = await response.json().catch(() => null);
  init.signal?.throwIfAborted();
  throw failure(response.status, result?.error);
}

async function readJson<T>(response: Response): Promise<T> {
  try { return await response.json(); }
  catch { throw new Error('返回的数据格式有误'); }
}

type WriteMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const json = (data: object) => ({
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

export async function get<T>(path: string, signal?: AbortSignal) {
  return readJson<T>(await request(path, { signal }));
}

export async function signInWithAccess() {
  const response = await request('session/access', { method: 'POST' });
  const { state } = await response.json();
  location.assign(apiUrl(`session/access/callback?state=${encodeURIComponent(state)}`));
}

export async function post<T>(path: string, data: object, signal?: AbortSignal): Promise<T> {
  return readJson<T>(await request(path, { method: 'POST', signal, ...json(data) }));
}

export async function write(path: string, method: WriteMethod, data?: object) {
  await request(path, { method, ...(data && json(data)) });
}

export type BlobTransfer = { signal: AbortSignal; progress: (loaded: number) => void };
type UploadMethod = 'POST' | 'PUT';

export async function writeBlob(path: string, method: UploadMethod, file: Blob, meta?: object, transfer?: BlobTransfer) {
  const headers: Record<string, string> = meta ? { 'X-File-Meta': encodeURIComponent(JSON.stringify(meta)) } : {};
  if (transfer) return sendBlob(path, method, headers, file, transfer);
  await request(path, { method, headers, body: file });
}

// XHR exposes browser upload progress without reading the Blob into JS memory.
function sendBlob(path: string, method: UploadMethod, headers: Record<string, string>, file: Blob, { signal, progress }: BlobTransfer) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open(method, apiUrl(path));
    xhr.responseType = 'json';
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => progress(event.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(failure(xhr.status, xhr.response?.error || (xhr.status === 413 ? '文件超过了站点的上传限制' : '上传失败，请稍后重试')));
    };
    xhr.onerror = () => reject(failure(0, '网络连接中断，请重试'));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}
