import { apiUrl, errorMessage, write, writeBlob, type BlobTransfer } from '../../lib/api.ts';
import { PART_BYTES, type FileFields, type FileKind, type FileMeta } from '../../../shared/contracts.ts';

export const FILES = 'admin/files';
const filePath = (id: string) => FILES + '/' + id;
export const fileUrl = (id: string) => apiUrl(filePath(id));
export const preview = (id: string) => fileUrl(id) + '?preview=1';

export function fileMeta(kind: FileKind, { name, folder, published }: FileMeta): FileMeta {
  name = name.trim();
  folder = folder.trim();
  if (!name || (kind === 'gallery' && !folder)) throw new Error(kind === 'gallery' ? '请填写标题和分类' : '请填写文件名');
  return { name, folder, published };
}

export function editFile(kind: FileKind, fields: FileFields) {
  return write(filePath(fields.id), 'PUT', fileMeta(kind, fields));
}

export const deleteFile = (id: string) => write(filePath(id), 'DELETE');

export function uploadFile(kind: FileKind, fields: FileMeta, file: File, transfer?: BlobTransfer) {
  return writeBlob(FILES, 'POST', file, { kind, ...fields }, transfer);
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return Math.ceil(bytes) + ' B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

function savePhoto(photo: Photo) {
  if (photo.id) return editFile('gallery', photo);
  const fields = fileMeta('gallery', photo);
  const file = photo.file;
  if (!file?.size) throw new Error('请选择非空文件');
  if (file.size > PART_BYTES) throw new Error('单张照片不能超过 96 MiB');
  return uploadFile('gallery', fields, file);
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
  return runBatch(photos, savePhoto, progress);
}

export function deletePhotos(photos: Photo[], progress: () => void) {
  return runBatch(photos, photo => deleteFile(photo.id), progress);
}
