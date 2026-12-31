import { imageSize } from 'image-size';
import { bucket as getBucket, check, flag, input, isRecord, text, type ApiContext, type DbRow } from '../http.ts';
import { PART_BYTES, type FileKind, type StoredFile } from '../../shared/contracts.ts';

type PublicFile = Pick<StoredFile, 'id' | 'name' | 'folder' | 'width' | 'height' | 'bytes'>;
type Download = Pick<StoredFile, 'name' | 'width'> & { mime: string };

const MIME = new Map([['jpg', 'image/jpeg'], ['png', 'image/png'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif']]);
export const fileKey = (id: string) => `files/${id}`;

export function fileFields(data: Record<string, unknown>, kind: FileKind) {
  const name = text(data.name, 200);
  const folder = text(data.folder ?? '', 80, kind === 'drive');
  check(!/[\x00-\x1f\\/]/.test(name + folder), 400, '名称不能包含斜杠或换行');
  return [name, folder, flag(data.published ?? false)] as const;
}

async function inspect(bucket: R2Bucket, id: string, size: number) {
  const object = await bucket.get(fileKey(id), { range: { offset: 0, length: Math.min(size, 262144) } });
  check(object, 502, '无法读取上传的文件');
  const header = new Uint8Array(await object.arrayBuffer());
  try {
    const { type, width, height, orientation } = imageSize(header);
    const mime = type && MIME.get(type);
    if (mime && width > 0 && height > 0) {
      return (orientation ?? 1) >= 5 ? [mime, height, width] : [mime, width, height];
    }
  } catch {
    // Non-image drive objects are served only as downloads.
  }
  return ['application/octet-stream', null, null];
}

export async function insertFile(c: ApiContext, id: string, kind: FileKind, fields: ReturnType<typeof fileFields>, size: number) {
  const info = await inspect(getBucket(c), id, size);
  check(kind === 'drive' || info[1], 415, '相册仅支持 JPEG、PNG、WebP、GIF 和 AVIF 图片');
  return c.get('db').prepare(`INSERT INTO files (id,kind,name,folder,published,bytes,mime,width,height,created)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(id, kind, ...fields, size, ...info, Date.now());
}

export async function upload(c: ApiContext) {
  const store = getBucket(c);
  const size = Number(c.req.header('Content-Length'));
  check(size > 0 && c.req.raw.body, 400, '请选择非空文件');
  check(size <= PART_BYTES, 413, '文件过大，请重新选择');
  let data: unknown;
  try {
    data = JSON.parse(decodeURIComponent(c.req.header('X-File-Meta') ?? ''));
  } catch {
    check(false, 400, '文件信息无效');
  }
  check(isRecord(data) && (data.kind === 'gallery' || data.kind === 'drive'));
  const fields = fileFields(data, data.kind);
  const id = crypto.randomUUID();
  const object = await store.put(fileKey(id), c.req.raw.body);
  check(object, 502, '文件上传失败');
  try {
    await (await insertFile(c, id, data.kind, fields, object.size)).run();
  } catch (error) {
    await store.delete(fileKey(id));
    throw error;
  }
  return c.json({ id }, 201);
}

export async function editFile(c: ApiContext) {
  const id = c.req.param('id');
  const kind = await c.get('db').prepare('SELECT kind FROM files WHERE id=?').bind(id).first<FileKind>('kind');
  check(kind, 404, '文件不存在');
  const fields = fileFields(await input(c), kind);
  const result = await c.get('db').prepare('UPDATE files SET name=?, folder=?, published=? WHERE id=?')
    .bind(...fields, id).run();
  check(result.meta.changes, 404, '文件不存在');
  return c.body(null, 204);
}

export async function deleteFile(c: ApiContext) {
  const id = c.req.param('id')!;
  const store = getBucket(c);
  // Hide the entry before removing its object. A failed R2 delete remains retryable.
  const result = await c.get('db').prepare('UPDATE files SET published=0 WHERE id=?').bind(id).run();
  check(result.meta.changes, 404, '文件不存在');
  await store.delete(fileKey(id));
  await c.get('db').prepare('DELETE FROM files WHERE id=?').bind(id).run();
  return c.body(null, 204);
}

export function serveFile(admin: boolean) {
  return async (c: ApiContext) => {
    const id = c.req.param('id')!;
    const query = 'SELECT name, mime, width FROM files WHERE id=?' + (admin ? '' : ' AND published=1');
    const row = await c.get('db').prepare(query).bind(id).first<Download>();
    check(row, 404, '文件不存在');
    const preview = c.req.query('preview') === '1';
    check(!preview || row.width, 404, '该文件没有预览');
    const object = await getBucket(c).get(fileKey(id));
    check(object, 404, '原件不存在');
    const encoded = encodeURIComponent(row.name).replace(/['()*]/g, s => '%' + s.charCodeAt(0).toString(16));
    c.header('Content-Disposition', preview ? 'inline' : `attachment; filename*=UTF-8''${encoded}`);
    c.header('Content-Type', preview ? row.mime : 'application/octet-stream');
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    c.header('Content-Length', String(object.size));
    return c.body(object.body);
  };
}

export async function adminFiles(c: ApiContext) {
  const kind = c.req.query('kind');
  check(kind === 'gallery' || kind === 'drive');
  const { results } = await c.get('db').prepare(`SELECT id, name, folder, published, bytes, width, height
    FROM files WHERE kind=? ORDER BY created DESC`).bind(kind).all<DbRow<StoredFile>>();
  return c.json(results.map(row => ({ ...row, published: !!row.published })));
}

export function publicFiles(kind: FileKind) {
  return async (c: ApiContext) => {
    const { results } = await c.get('db').prepare(`SELECT id, name, folder, width, height, bytes FROM files
      WHERE kind=? AND published=1 ORDER BY created DESC`).bind(kind).all<PublicFile>();
    const base = c.get('url').origin + '/api/files/';
    const preview = (id: string) => `${base}${id}?preview=1`;
    if (kind === 'gallery') {
      return c.json(results.map(({ id, name, folder, width, height }) =>
        ({ title: name, src: preview(id), width, height, collection: folder })));
    }
    function driveFile({ id, name, bytes, width }: PublicFile) {
      return { name, bytes, url: base + id, preview: width ? preview(id) : undefined };
    }
    const groups = Map.groupBy(results, row => row.folder);
    const files = (groups.get('') ?? []).map(driveFile);
    groups.delete('');
    return c.json({ files, folders: Array.from(groups, ([name, rows]) => ({ name, files: rows.map(driveFile) })) });
  };
}
