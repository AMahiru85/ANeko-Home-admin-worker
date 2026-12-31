import { apiUrl, errorMessage, write } from '../../lib/api.ts';
import { uploadDrive, type DriveTransfer } from './uploads.ts';
import { PART_BYTES, type FileFields, type FileKind } from '../../../shared/contracts.ts';

export const FILES = 'admin/files';
const filePath = (id: string) => FILES + '/' + id;
export const fileUrl = (id: string) => apiUrl(filePath(id));
export const preview = (id: string) => fileUrl(id) + '?preview=1';

export function saveFile(kind: FileKind, { id, name, folder, published }: FileFields, file?: File, transfer?: DriveTransfer) {
  name = name.trim();
  folder = folder.trim();
  if (!name || (kind === 'gallery' && !folder)) throw new Error(kind === 'gallery' ? '请填写标题和分类' : '请填写文件名');
  if (id) return write(filePath(id), 'PUT', { name, folder, published });
  if (!file?.size) throw new Error('请选择非空文件');
  if (kind === 'drive') return uploadDrive(file, { name, folder, published }, transfer);
  if (file.size > PART_BYTES) throw new Error('单张照片不能超过 96 MiB');
  return write(FILES, 'POST', { kind, name, folder, published }, file);
}

export type Photo = FileFields & { src: string; file?: File; error?: string };

export function photoItem({ id, name, folder, published }: FileFields): Photo {
  return { id, name, folder, published, src: preview(id) };
}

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
  return photos.filter(photo => photo.error);
}

export function savePhotos(photos: Photo[], progress: () => void) {
  return runBatch(photos, photo => saveFile('gallery', photo, photo.file), progress);
}

export const deleteFile = (id: string) => write(filePath(id), 'DELETE');

export function deletePhotos(photos: Photo[], progress: () => void) {
  return runBatch(photos, photo => deleteFile(photo.id), progress);
}
