import { imageSize } from 'image-size';
import { check, flag, input, text } from './http.js';

const types = new Map([['jpg', 'image/jpeg'], ['png', 'image/png'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif']]);
const key = id => `files/${id}`;

function metadata(data, kind) {
  const name = text(data.name, 200);
  const nameEn = text(data.name_en ?? '', 200, true);
  const folder = text(data.folder ?? '', 80, kind === 'drive');
  const folderEn = text(data.folder_en ?? '', 80, true);
  check(!/[\x00-\x1f\\/]/.test(name + nameEn + folder + folderEn), 400, '名称不能包含斜杠或换行');
  return [name, nameEn, folder, folderEn, flag(data.published ?? false)];
}

async function inspect(bucket, id, size) {
  const object = await bucket.get(key(id), { range: { offset: 0, length: Math.min(size, 262144) } });
  const header = new Uint8Array(await object.arrayBuffer());
  try {
    const { type, width, height, orientation } = imageSize(header);
    if (types.has(type) && width > 0 && height > 0) {
      const dims = orientation >= 5 ? [height, width] : [width, height];
      return [types.get(type), ...dims];
    }
  } catch {
    // Non-image drive objects are served only as downloads.
  }
  return ['application/octet-stream', null, null];
}

export async function upload(c) {
  const { DB, BUCKET } = c.env;
  const size = Number(c.req.header('Content-Length'));
  check(size > 0 && c.req.raw.body, 400, '请选择非空文件');
  check(size <= 96 * 1024 * 1024, 413, '单个文件不能超过 96 MiB');
  let data;
  try {
    data = JSON.parse(decodeURIComponent(c.req.header('X-File-Meta')));
  } catch {
    check(false, 400, '文件信息无效');
  }
  check(['gallery', 'drive'].includes(data?.kind));
  const fields = metadata(data, data.kind);
  const id = crypto.randomUUID();
  const object = await BUCKET.put(key(id), c.req.raw.body);
  try {
    const info = await inspect(BUCKET, id, object.size);
    check(data.kind === 'drive' || info[1], 415, '相册仅支持 JPEG、PNG、WebP、GIF 和 AVIF 图片');
    await DB.prepare(`INSERT INTO files (id,kind,name,name_en,folder,folder_en,published,bytes,mime,width,height,created)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, data.kind, ...fields, object.size, ...info, Date.now()).run();
  } catch (error) {
    await BUCKET.delete(key(id));
    throw error;
  }
  return c.json({ id }, 201);
}

async function lookup(c, admin) {
  const query = 'SELECT * FROM files WHERE id = ?' + (admin ? '' : ' AND published = 1');
  const row = await c.env.DB.prepare(query).bind(c.req.param('id')).first();
  check(row, 404, '文件不存在');
  return row;
}

export async function editFile(c) {
  const row = await lookup(c, true);
  const fields = metadata(await input(c), row.kind);
  const result = await c.env.DB.prepare('UPDATE files SET name=?, name_en=?, folder=?, folder_en=?, published=? WHERE id=?')
    .bind(...fields, row.id).run();
  check(result.meta.changes, 404, '文件不存在');
  return c.body(null, 204);
}

export async function removeFile(c) {
  const row = await lookup(c, true);
  // Hide the entry before removing its object. A failed R2 delete remains retryable.
  await c.env.DB.prepare('UPDATE files SET published=0 WHERE id=?').bind(row.id).run();
  await c.env.BUCKET.delete(key(row.id));
  await c.env.DB.prepare('DELETE FROM files WHERE id=?').bind(row.id).run();
  return c.body(null, 204);
}

export function serveFile(admin) {
  return async c => {
    const row = await lookup(c, admin);
    const preview = c.req.query('preview') === '1';
    check(!preview || row.width, 404, '该文件没有预览');
    const object = await c.env.BUCKET.get(key(row.id));
    check(object, 404, '原件不存在');
    const name = c.req.query('lang') === 'en' && row.name_en || row.name;
    const encoded = encodeURIComponent(name).replace(/['()*]/g, s => '%' + s.charCodeAt(0).toString(16));
    c.header('Content-Disposition', preview ? 'inline' : `attachment; filename*=UTF-8''${encoded}`);
    c.header('Content-Type', preview ? row.mime : 'application/octet-stream');
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    c.header('Content-Length', String(object.size));
    return c.body(object.body);
  };
}

export async function adminFiles(c) {
  const kind = c.req.query('kind');
  check(['gallery', 'drive'].includes(kind));
  const { results } = await c.env.DB.prepare('SELECT * FROM files WHERE kind=? ORDER BY created DESC').bind(kind).all();
  return c.json(results.map(row => ({ ...row, published: !!row.published })));
}

export function publicFiles(kind) {
  return async c => {
    const { results } = await c.env.DB.prepare('SELECT * FROM files WHERE kind=? AND published=1 ORDER BY created DESC').bind(kind).all();
    const english = c.req.query('lang') === 'en';
    const base = new URL(c.req.url).origin + '/api/files/';
    const gallery = [], files = [], folders = new Map();
    for (const row of results) {
      const name = english && row.name_en || row.name;
      const folder = english && row.folder_en || row.folder;
      const url = base + row.id + (english ? '?lang=en' : '');
      const preview = row.width ? base + row.id + '?preview=1' : undefined;
      if (kind === 'gallery') {
        gallery.push({ title: name, src: preview, width: row.width, height: row.height, collection: folder });
      } else {
        const item = { name, url, bytes: row.bytes, preview };
        if (!folder) files.push(item);
        else {
          if (!folders.has(folder)) folders.set(folder, { name: folder, files: [] });
          folders.get(folder).files.push(item);
        }
      }
    }
    return c.json(kind === 'gallery' ? gallery : { folders: [...folders.values()], files });
  };
}
