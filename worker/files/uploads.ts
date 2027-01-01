import { MAX_DRIVE_BYTES, PART_BYTES, SMALL_PART_BYTES, partBytes, partCount, smallPartSize,
  type PendingUpload, type UploadPlan } from '../../shared/contracts.ts';
import { fileKey, insertFile, fileFields } from './index.ts';
import { bucket, check, input, withPublished, type ApiContext, type DbRow } from '../http.ts';

type Upload = Omit<DbRow<PendingUpload>, 'uploaded'> & {
  upload_id: string; state: 'open' | 'finishing' | 'cancelling'; part_bytes: number | null;
};
type UploadWithParts = Upload & { parts: string };

const UPLOAD_TABLE = 'FROM drive_uploads AS task LEFT JOIN drive_upload_sizes AS size ON size.upload=task.id';
const UPLOAD_FIELDS = 'task.*, size.part_bytes';
const find = (c: ApiContext) => c.get('db').prepare(`SELECT ${UPLOAD_FIELDS} ${UPLOAD_TABLE} WHERE task.id=?`)
  .bind(c.req.param('id')).first<Upload>();
const resume = (c: ApiContext, task: Pick<Upload, 'id' | 'upload_id'>) => bucket(c).resumeMultipartUpload(fileKey(task.id), task.upload_id);
const forget = (db: D1Database, id: string) => db.prepare('DELETE FROM drive_uploads WHERE id=?').bind(id);
const expired = (error: unknown) => error instanceof Error && /\(10024\)|NoSuchUpload/.test(error.message);
const sizeOf = (task: Upload) => task.part_bytes ?? PART_BYTES;
const stateChanged = '上传状态已变化，请重新打开上传窗口';

async function discard(upload: R2MultipartUpload) {
  try { await upload.abort(); }
  catch (error) { if (!expired(error)) console.warn('Could not discard an unused multipart upload', error); }
}

export async function pendingUploads(c: ApiContext) {
  const db = c.get('db');
  // Match R2's default seven-day lifecycle, but keep completed objects recoverable after a D1 outage.
  await db.prepare("DELETE FROM drive_uploads WHERE state != 'finishing' AND created <= unixepoch()-604800").run();
  const { results } = await db.prepare(`SELECT task.id, task.name, task.folder, task.published, task.bytes, task.fingerprint,
    (SELECT coalesce(sum(min(coalesce(size.part_bytes, ?1), task.bytes - (part - 1) * coalesce(size.part_bytes, ?1))), 0)
      FROM drive_parts WHERE upload=task.id) AS uploaded
    ${UPLOAD_TABLE} ORDER BY task.created DESC`).bind(PART_BYTES).all<DbRow<PendingUpload>>();
  return c.json(results.map(withPublished));
}

export async function startUpload(c: ApiContext) {
  const db = c.get('db'), store = bucket(c);
  const data = await input(c);
  const { bytes, fingerprint, compact } = data;
  check(data.kind === 'drive' && typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > SMALL_PART_BYTES);
  check(bytes <= MAX_DRIVE_BYTES, 413, '文件过大，请选择较小的文件');
  check(typeof fingerprint === 'string' && /^[a-f0-9]{64}$/.test(fingerprint));
  check(compact === undefined || typeof compact === 'boolean');
  const partSize = compact ? smallPartSize(bytes) : PART_BYTES;
  check(bytes > partSize);
  const fields = fileFields(data, 'drive');
  const [name, folder, published] = fields;
  const findByFingerprint = () => db.prepare(`SELECT ${UPLOAD_FIELDS},
      (SELECT json_group_array(part) FROM drive_parts WHERE upload=task.id) AS parts
    ${UPLOAD_TABLE} WHERE task.fingerprint=?`).bind(fingerprint).first<UploadWithParts>();
  function describe(existing: UploadWithParts): UploadPlan {
    check(existing.state !== 'cancelling' && existing.bytes === bytes && existing.name === name &&
      existing.folder === folder && existing.published === published, 409, '已有同一文件的上传任务，请重新打开上传窗口');
    check(existing.part_bytes === null || compact !== undefined, 409, '请刷新后台后继续上传');
    return { id: existing.id, parts: JSON.parse(existing.parts), partSize: sizeOf(existing) };
  }
  const task = await findByFingerprint();
  if (task) {
    const plan = describe(task);
    if (partSize >= plan.partSize || plan.parts.length || task.state !== 'open') return c.json(plan);
  }

  const id = task?.id ?? crypto.randomUUID();
  const upload = await store.createMultipartUpload(fileKey(id));
  // Switch the R2 session but keep the task ID. Do not replace any recorded progress.
  const save = task
    ? db.prepare(`UPDATE drive_uploads SET upload_id=?, created=unixepoch()
        WHERE id=? AND upload_id=? AND state='open' AND NOT EXISTS (SELECT 1 FROM drive_parts WHERE upload=?)`)
      .bind(upload.uploadId, id, task.upload_id, id)
    : db.prepare(`INSERT INTO drive_uploads (id,upload_id,fingerprint,bytes,name,folder,published)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(fingerprint) DO NOTHING`).bind(id, upload.uploadId, fingerprint, bytes, ...fields);
  const statements = [save];
  if (partSize !== PART_BYTES) statements.push(db.prepare(`INSERT INTO drive_upload_sizes (upload,part_bytes)
      SELECT id,? FROM drive_uploads WHERE id=? AND upload_id=?`).bind(partSize, id, upload.uploadId));
  let recorded: boolean;
  try {
    const [result] = await db.batch(statements);
    recorded = !!result.meta.changes;
  } catch (err) {
    await discard(upload);
    throw err;
  }
  if (!recorded) {
    await discard(upload);
    const current = await findByFingerprint();
    check(current, 409, stateChanged);
    return c.json(describe(current));
  }
  if (task) await discard(resume(c, task));
  return c.json({ id, parts: [], partSize } satisfies UploadPlan, task ? 200 : 201);
}

export async function uploadPart(c: ApiContext) {
  const db = c.get('db'), task = await find(c);
  check(task, 404, '上传任务已失效，请重新选择文件');
  check(task.state === 'open', 409, stateChanged);
  const part = Number(c.req.param('part'));
  const partSize = sizeOf(task), layout = c.req.query('partSize');
  check((partSize === PART_BYTES && layout === undefined) || layout === String(partSize), 409, stateChanged);
  check(Number.isInteger(part) && part >= 1 && part <= partCount(task.bytes, partSize), 400, '上传请求无效');
  const size = Number(c.req.header('Content-Length'));
  check(Number.isSafeInteger(size) && size > 0, 411, '无法读取上传大小');
  check(size <= partSize, 413, '上传请求过大');
  check(c.req.raw.body && size === partBytes(task.bytes, part, partSize), 400, '文件大小不正确，请重新选择原文件');
  if (await db.prepare(`SELECT 1 FROM drive_parts AS p JOIN drive_uploads AS t ON t.id=p.upload
      WHERE p.upload=? AND p.part=? AND t.upload_id=?`).bind(task.id, part, task.upload_id).first()) {
    return c.body(null, 204);
  }
  // Preserve the incoming stream's known length; buffering even one 96 MiB part risks exhausting the isolate.
  try {
    const { etag } = await resume(c, task).uploadPart(part, c.req.raw.body);
    const saved = await db.prepare(`INSERT INTO drive_parts (upload,part,etag)
      SELECT id,?,? FROM drive_uploads WHERE id=? AND upload_id=? AND state='open'
      ON CONFLICT(upload,part) DO UPDATE SET etag=excluded.etag`).bind(part, etag, task.id, task.upload_id).run();
    check(saved.meta.changes, 409, stateChanged);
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
  check(parts.length === partCount(bytes, sizeOf(task)) && parts.every((item, i) => item.partNumber === i + 1), 409, '文件尚未上传完整，请继续上传');
  const lock = await db.prepare("UPDATE drive_uploads SET state='finishing' WHERE id=? AND upload_id=? AND state!='cancelling'")
    .bind(id, task.upload_id).run();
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
  const record = await insertFile(c, id, 'drive', [task.name, task.folder, task.published], bytes);
  await db.batch([record, forget(db, id)]);
  return c.json({ id }, 201);
}

export async function abortUpload(c: ApiContext) {
  const db = c.get('db'), id = c.req.param('id')!;
  const uploadId = await db.prepare("UPDATE drive_uploads SET state='cancelling' WHERE id=? AND state!='finishing' RETURNING upload_id")
    .bind(id).first<string>('upload_id');
  if (!uploadId) {
    check(!await find(c), 409, '正在保存文件，请稍后重试');
    return c.body(null, 204);
  }
  try {
    await resume(c, { id, upload_id: uploadId }).abort();
  } catch (err) {
    if (!expired(err)) throw err;
  }
  await forget(db, id).run();
  return c.body(null, 204);
}
