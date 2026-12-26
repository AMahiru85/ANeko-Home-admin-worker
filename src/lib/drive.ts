import { post, write } from './api.ts';
import { MAX_DRIVE_BYTES, PART_BYTES, partBytes, partCount, type FileDetails } from './types.ts';

export const uploadPath = 'admin/uploads';

export function uploadError(error: unknown, fallback = '上传失败，请稍后重试') {
  const status = error instanceof Error && 'status' in error ? error.status : undefined;
  if (status === 0 || error instanceof TypeError) return '网络连接中断，请检查网络后重试';
  if (error instanceof DOMException) return '无法读取文件，请重新选择';
  if (status === 404 || status === 410) return '上传已失效，请重新选择文件';
  if (status === 409) return '上传状态已变化，请重新打开上传窗口';
  if (status === 413) return '文件过大，请选择较小的文件';
  // Keep local input feedback, not the storage service's response or HTTP status.
  return status === undefined && error instanceof Error ? error.message : fallback;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return Math.ceil(bytes) + ' B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

export function validateDriveFile(file: File) {
  if (!file.size) throw new Error('请选择非空文件');
  if (file.size > MAX_DRIVE_BYTES) throw new Error('文件过大，请选择较小的文件');
}

// Match a reselected source without loading a large file into memory or storing it in the browser.
export async function fingerprint(file: File) {
  const sample = 64 * 1024;
  const mid = Math.floor((file.size - sample) / 2);
  const identity = new Blob([JSON.stringify([file.name, file.size, file.lastModified]),
    file.slice(0, sample), file.slice(mid, mid + sample), file.slice(-sample)]);
  const digest = await crypto.subtle.digest('SHA-256', await identity.arrayBuffer());
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

export type DriveTransfer = {
  signal: AbortSignal;
  fingerprint: string;
  started: (id: string) => void;
  progress: (loaded: number, saved: number) => void;
  finishing: () => void;
};

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    function abort() { clearTimeout(timer); reject(signal.reason); }
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function sendParts(file: File, id: string, parts: number[], transfer?: DriveTransfer) {
  const done = new Set(parts), total = partCount(file.size);
  const queue = Array.from({ length: total }, (_, i) => i + 1).filter(part => !done.has(part)).values();
  const active = new Map<number, number>();
  const signal = transfer?.signal ?? new AbortController().signal;
  let saved = parts.reduce((sum, part) => sum + partBytes(file.size, part), 0);
  let failure: unknown;
  function report() {
    let loaded = saved;
    for (const bytes of active.values()) loaded += bytes;
    transfer?.progress(loaded, saved);
  }
  async function run() {
    for (const part of queue) {
      if (failure || signal.aborted) return;
      const slice = file.slice((part - 1) * PART_BYTES, part * PART_BYTES);
      for (let attempt = 0; ; attempt++) {
        try {
          await write(`${uploadPath}/${id}/${part}`, 'PUT', undefined, slice, transfer && {
            signal, progress: loaded => { active.set(part, loaded); report(); },
          });
          saved += slice.size;
          break;
        } catch (err) {
          if (signal.aborted) return;
          const status = (err as { status?: number }).status;
          if (attempt >= 2 || (status && status < 500 && status !== 408 && status !== 429)) {
            failure ??= err;
            return;
          }
        } finally {
          active.delete(part);
          report();
        }
        await delay(500 * 2 ** attempt, signal);
      }
    }
  }
  report();
  // A failed part stops new work, but other in-flight successes still become resumable.
  await Promise.all([run(), run(), run()]);
  signal.throwIfAborted();
  if (failure) throw failure;
}

export const finishUpload = (id: string) => write(`${uploadPath}/${id}/complete`, 'POST');
export const cancelUpload = (id: string) => write(`${uploadPath}/${id}`, 'DELETE');

export async function uploadDrive(file: File, fields: Omit<FileDetails, 'id'>, transfer?: DriveTransfer) {
  validateDriveFile(file);
  const data = { kind: 'drive', ...fields };
  if (file.size <= PART_BYTES) {
    return write('admin/files', 'POST', data, file, transfer && {
      signal: transfer.signal, progress: loaded => transfer.progress(loaded, 0),
    });
  }

  const source = transfer?.fingerprint || await fingerprint(file);
  const { id, parts } = await post<{ id: string; parts: number[] }>(uploadPath,
    { ...data, bytes: file.size, fingerprint: source }, transfer?.signal);
  transfer?.started(id);
  await sendParts(file, id, parts, transfer);
  transfer?.finishing();
  await finishUpload(id);
}
