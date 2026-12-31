import { post, write } from '../../lib/api.ts';
import { MAX_DRIVE_BYTES, PART_BYTES, SMALL_PART_BYTES, partBytes, partCount, smallPartSize, type FileFields, type UploadPlan } from '../../../shared/contracts.ts';

export const UPLOADS = 'admin/uploads';
const statusOf = (error: unknown) => error instanceof Error && 'status' in error ? error.status : undefined;
const connectionLost = (error: unknown) => statusOf(error) === 0 || error instanceof TypeError;

export function uploadError(error: unknown, fallback = '上传失败，请稍后重试') {
  const status = statusOf(error);
  if (connectionLost(error)) return '网络连接中断，请检查网络后重试';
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
  network: { compact: boolean };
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

async function sendParts(file: File, { id, parts, partSize }: UploadPlan, mayShrink: boolean, signal: AbortSignal, transfer?: DriveTransfer) {
  const done = new Set(parts), total = partCount(file.size, partSize);
  const layout = partSize === PART_BYTES ? '' : `?partSize=${partSize}`;
  let saved = parts.reduce((sum, part) => sum + partBytes(file.size, part, partSize), 0);
  transfer?.progress(saved, saved);
  for (let part = 1; part <= total; part++) {
    signal.throwIfAborted();
    if (done.has(part)) continue;
    const slice = file.slice((part - 1) * partSize, part * partSize);
    for (let attempt = 0; ; attempt++) {
      try {
        await write(`${UPLOADS}/${id}/${part}${layout}`, 'PUT', undefined, slice, transfer && {
          signal, progress: loaded => transfer.progress(saved + loaded, saved),
        });
        saved += slice.size;
        break;
      } catch (err) {
        signal.throwIfAborted();
        const status = statusOf(err), lost = connectionLost(err);
        // A lost response may still have saved a part; the Worker checks before changing the layout.
        if (mayShrink && !saved && slice.size > smallPartSize(file.size) && (lost || status === 413)) return false;
        const retry = lost || status === 408 || status === 429 || (typeof status === 'number' && status >= 500);
        if (attempt >= 2 || !retry) throw err;
      } finally {
        transfer?.progress(saved, saved);
      }
      await delay(500 * 2 ** attempt, signal);
    }
  }
  signal.throwIfAborted();
  return true;
}

export const finishUpload = (id: string) => write(`${UPLOADS}/${id}/complete`, 'POST');
export const cancelUpload = (id: string) => write(`${UPLOADS}/${id}`, 'DELETE');

export async function uploadDrive(file: File, fields: Omit<FileFields, 'id'>, transfer?: DriveTransfer) {
  validateDriveFile(file);
  const data = { kind: 'drive', ...fields };
  if (file.size <= SMALL_PART_BYTES) {
    return write('admin/files', 'POST', data, file, transfer && {
      signal: transfer.signal, progress: loaded => transfer.progress(loaded, 0),
    });
  }

  const signal = transfer?.signal ?? new AbortController().signal;
  const source = transfer?.fingerprint || await fingerprint(file);
  const start = async (compact: boolean) => {
    const plan = await post<UploadPlan>(UPLOADS, { ...data, bytes: file.size, fingerprint: source, compact }, signal);
    transfer?.started(plan.id);
    return plan;
  };
  const network = transfer?.network ?? { compact: false };
  let plan = await start(network.compact || file.size <= PART_BYTES);
  if (!await sendParts(file, plan, true, signal, transfer)) {
    network.compact = true;
    await delay(500, signal);
    plan = await start(true);
    await sendParts(file, plan, false, signal, transfer);
  }
  transfer?.finishing();
  await finishUpload(plan.id);
}
