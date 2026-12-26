import { errorMessage, write } from './api.ts';
import { uploadDrive, type DriveTransfer } from './drive.ts';
import { PART_BYTES, type FileDetails, type FileKind } from './types.ts';

export const preview = (id: string) => `/api/admin/files/${id}?preview=1`;

export function saveFile(kind: FileKind, { id, name, folder, published }: FileDetails, file?: File, transfer?: DriveTransfer) {
  name = name.trim();
  folder = folder.trim();
  if (!name || (kind === 'gallery' && !folder)) throw new Error(kind === 'gallery' ? '请填写标题和分类' : '请填写文件名');
  if (id) return write(`admin/files/${id}`, 'PUT', { name, folder, published });
  if (!file?.size) throw new Error('请选择非空文件');
  if (kind === 'drive') return uploadDrive(file, { name, folder, published }, transfer);
  if (file.size > PART_BYTES) throw new Error('单张照片不能超过 96 MiB');
  return write('admin/files', 'POST', { kind, name, folder, published }, file);
}

export type Photo = FileDetails & { preview: string; file?: File; error?: string };

async function runBatch(photos: Photo[], action: (photo: Photo) => Promise<void>, progress: () => void) {
  // Share the iterator so at most three file operations are in flight at once.
  const queue = photos.values();
  async function run() {
    for (const photo of queue) {
      photo.error = '';
      try { await action(photo); }
      catch (err) { photo.error = errorMessage(err); }
      progress();
    }
  }
  await Promise.all([run(), run(), run()]);
  return photos.filter(p => p.error);
}

export function savePhotos(photos: Photo[], progress: () => void) {
  return runBatch(photos, photo => saveFile('gallery', photo, photo.file), progress);
}

export const deleteFile = (id: string) => write(`admin/files/${id}`, 'DELETE');

export function deletePhotos(photos: Photo[], progress: () => void) {
  return runBatch(photos, photo => deleteFile(photo.id), progress);
}
