import { ref } from 'vue';
import type { Summary } from './types';

export const summary = ref<Summary>();

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message || `请求失败 (${status})`);
    this.status = status;
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '请求失败';
}

async function request(path: string, init: RequestInit) {
  const response = await fetch('/api/' + path, { cache: 'no-store', ...init });
  if (response.ok) return response;
  if (response.status === 401 && !init.signal?.aborted) summary.value = undefined;
  const result = await response.json().catch(() => null);
  throw new ApiError(response.status, result?.error);
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await request(path, { signal });
  return response.json().catch(() => { throw new Error('返回的数据格式有误'); });
}

export async function signInWithAccess() {
  const response = await request('session/access', { method: 'POST' });
  const { state } = await response.json();
  location.assign(`/api/session/access/callback?state=${encodeURIComponent(state)}`);
}

export async function write(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', data?: object, file?: File) {
  const headers: Record<string, string> = {};
  const json = data && JSON.stringify(data);
  if (file && json) headers['X-File-Meta'] = encodeURIComponent(json);
  else if (json) headers['Content-Type'] = 'application/json';
  await request(path, { method, headers, body: file ?? json });
}
