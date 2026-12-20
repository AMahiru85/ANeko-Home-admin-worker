import { errorMessage, write } from './api.ts';
import type { FileDetails, FileKind } from './types.ts';

export const preview = (id: string) => `/api/admin/files/${id}?preview=1`;

export function saveFile(kind: FileKind, { id, name, folder, published }: FileDetails, file?: File) {
  name = name.trim();
  folder = folder.trim();
  if (!name || (kind === 'gallery' && !folder)) throw new Error(kind === 'gallery' ? '请填写标题和分类' : '请填写文件名');
  if (id) return write(`admin/files/${id}`, 'PUT', { name, folder, published });
  if (!file?.size) throw new Error('请选择非空文件');
  if (file.size > 96 * 1024 * 1024) throw new Error('单个文件不能超过 96 MiB');
  return write('admin/files', 'POST', { kind, name, folder, published }, file);
}

export type Photo = FileDetails & { preview: string; file?: File; error?: string };

export async function savePhotos(photos: Photo[], progress: () => void) {
  // Share the iterator so at most three originals are in flight at once.
  const queue = photos.values();
  async function run() {
    for (const photo of queue) {
      photo.error = '';
      try { await saveFile('gallery', photo, photo.file); }
      catch (err) { photo.error = errorMessage(err); }
      progress();
    }
  }
  await Promise.all([run(), run(), run()]);
  return photos.filter(p => p.error);
}
