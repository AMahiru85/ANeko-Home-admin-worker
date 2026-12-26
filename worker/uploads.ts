import { MAX_DRIVE_BYTES, PART_BYTES, partBytes, partCount, type PendingUpload } from '../src/lib/types.ts';
import { fileKey, fileRecord, metadata } from './files.ts';
import { bucket, check, input, type ApiContext, type DbRow } from './http.ts';

type Upload = Omit<DbRow<PendingUpload>, 'uploaded'> & {
  upload_id: string; state: 'open' | 'finishing' | 'cancelling';
};

const find = (c: ApiContext) => c.get('db').prepare('SELECT * FROM drive_uploads WHERE id=?')
  .bind(c.req.param('id')).first<Upload>();
const resume = (c: ApiContext, task: Upload) => bucket(c).resumeMultipartUpload(fileKey(task.id), task.upload_id);
const forget = (db: D1Database, id: string) => db.prepare('DELETE FROM drive_uploads WHERE id=?').bind(id);
const expired = (error: unknown) => error instanceof Error && /\(10024\)|NoSuchUpload/.test(error.message);

export async function pendingUploads(c: ApiContext) {
  const db = c.get('db');
  // Match R2's default seven-day lifecycle, but keep completed objects recoverable after a D1 outage.
  await db.prepare("DELETE FROM drive_uploads WHERE state != 'finishing' AND created <= unixepoch()-604800").run();
  const { results } = await db.prepare(`SELECT id, name, folder, published, bytes, fingerprint,
    (SELECT coalesce(sum(min(?1, bytes - (part - 1) * ?1)), 0) FROM drive_parts WHERE upload=id) AS uploaded
    FROM drive_uploads ORDER BY created DESC`).bind(PART_BYTES).all<DbRow<PendingUpload>>();
  return c.json(results.map(row => ({ ...row, published: !!row.published })));
}

export async function startUpload(c: ApiContext) {
  const db = c.get('db'), store = bucket(c);
  const data = await input(c);
  const { bytes, fingerprint } = data;
  check(data.kind === 'drive' && typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > PART_BYTES);
  check(bytes <= MAX_DRIVE_BYTES, 413, '文件过大，请选择较小的文件');
  check(typeof fingerprint === 'string' && /^[a-f0-9]{64}$/.test(fingerprint));
  const fields = metadata(data, 'drive');
  const task = await db.prepare('SELECT * FROM drive_uploads WHERE fingerprint=?').bind(fingerprint).first<Upload>();
  if (task) {
    check(task.state !== 'cancelling' && task.bytes === bytes && task.name === fields[0] &&
      task.folder === fields[1] && task.published === fields[2], 409, '已有同一文件的上传任务，请重新打开上传窗口');
    const { results } = await db.prepare('SELECT part FROM drive_parts WHERE upload=?').bind(task.id).all<{ part: number }>();
    return c.json({ id: task.id, parts: results.map(row => row.part) });
  }

  const id = crypto.randomUUID();
  const upload = await store.createMultipartUpload(fileKey(id));
  try {
    await db.prepare(`INSERT INTO drive_uploads (id,upload_id,fingerprint,bytes,name,folder,published)
      VALUES (?,?,?,?,?,?,?)`).bind(id, upload.uploadId, fingerprint, bytes, ...fields).run();
  } catch (err) {
    await upload.abort();
    throw err;
  }
  return c.json({ id, parts: [] }, 201);
}

export async function uploadPart(c: ApiContext) {
  const db = c.get('db'), task = await find(c);
  check(task, 404, '上传任务已失效，请重新选择文件');
  check(task.state === 'open', 409, '任务状态已变化，请重新打开上传窗口');
  const part = Number(c.req.param('part'));
  check(Number.isInteger(part) && part >= 1 && part <= partCount(task.bytes), 400, '上传请求无效');
  const size = Number(c.req.header('Content-Length'));
  check(size <= PART_BYTES, 413, '上传请求过大');
  check(c.req.raw.body && size === partBytes(task.bytes, part), 400, '文件大小不正确，请重新选择原文件');
  if (await db.prepare('SELECT 1 FROM drive_parts WHERE upload=? AND part=?').bind(task.id, part).first()) {
    return c.body(null, 204);
  }
  // Preserve the incoming stream's known length; buffering even one 96 MiB part risks exhausting the isolate.
  try {
    const { etag } = await resume(c, task).uploadPart(part, c.req.raw.body);
    await db.prepare(`INSERT INTO drive_parts (upload,part,etag) VALUES (?,?,?)
      ON CONFLICT(upload,part) DO UPDATE SET etag=excluded.etag`).bind(task.id, part, etag).run();
  } catch (err) {
    check(!expired(err), 410, '上传已过期，请取消任务并重新上传');
    throw err;
  }
  return c.body(null, 204);
}

export async function finishUpload(c: ApiContext) {
  const db = c.get('db'), task = await find(c);
  if (!task) {
    // The browser may have lost the response after the previous completion committed.
    const id = c.req.param('id');
    check(await db.prepare("SELECT 1 FROM files WHERE id=? AND kind='drive'").bind(id).first(), 404, '上传任务不存在');
    return c.json({ id });
  }
  const { id, bytes } = task;
  const { results: parts } = await db.prepare('SELECT part AS partNumber, etag FROM drive_parts WHERE upload=? ORDER BY part')
    .bind(id).all<R2UploadedPart>();
  check(parts.length === partCount(bytes) && parts.every((item, i) => item.partNumber === i + 1), 409, '文件尚未上传完整，请继续上传');
  const lock = await db.prepare("UPDATE drive_uploads SET state='finishing' WHERE id=? AND state!='cancelling'").bind(id).run();
  check(lock.meta.changes, 409, '任务已取消或已完成');

  const store = bucket(c);
  let object = task.state === 'finishing' ? await store.head(fileKey(id)) : null;
  if (!object) {
    try {
      object = await resume(c, task).complete(parts);
    } catch (err) {
      object = await store.head(fileKey(id));
      if (!object) {
        await db.prepare("UPDATE drive_uploads SET state='open' WHERE id=?").bind(id).run();
        check(!expired(err), 410, '上传已过期，请取消任务并重新上传');
        throw err;
      }
    }
  }
  check(object.size === bytes, 502, '文件大小不一致，未能保存');
  const record = await fileRecord(c, id, 'drive', [task.name, task.folder, task.published], bytes);
  await db.batch([record, forget(db, id)]);
  return c.json({ id }, 201);
}

export async function abortUpload(c: ApiContext) {
  const db = c.get('db'), task = await find(c);
  if (!task) return c.body(null, 204);
  const lock = await db.prepare("UPDATE drive_uploads SET state='cancelling' WHERE id=? AND state!='finishing'").bind(task.id).run();
  check(lock.meta.changes, 409, '正在保存文件，请稍后重试');
  try {
    await resume(c, task).abort();
  } catch (err) {
    if (!expired(err)) throw err;
  }
  await forget(db, task.id).run();
  return c.body(null, 204);
}
