import { HTTPException } from 'hono/http-exception';
import schema from '../migrations/0001_storage.sql';
import uploads from '../migrations/0002_drive_uploads.sql';
import sizes from '../migrations/0003_drive_upload_sizes.sql';
import drafts from '../migrations/0004_mail_drafts.sql';
import mailSettings from '../migrations/0005_mail_settings.sql';

// Migrations contain only idempotent CREATE statements with line-ending semicolons.
const statements = [schema, uploads, sizes, drafts, mailSettings].flatMap(sql => sql.split(/;\s*$/m)).map(sql => sql.trim()).filter(Boolean);
const objects = statements.map(sql => {
  const match = /^CREATE (TABLE|INDEX) IF NOT EXISTS (\w+)\b/im.exec(sql);
  if (!match) throw new Error('Storage setup expects idempotent table and index definitions');
  return { type: match[1].toLowerCase(), name: match[2] };
});
const tables = objects.filter(item => item.type === 'table').map(item => item.name);
const indexes = objects.filter(item => item.type === 'index').map(item => item.name);
const missingTable = new RegExp(`no such table: (${tables.join('|')})\\b`, 'i');
const placeholders = (names: string[]) => names.map(() => '?').join(',');

export const isMissingTable = (error: Error) => missingTable.test(error.message);

const initializations = new WeakMap<D1Database, Promise<void>>();

async function initialize(db: D1Database) {
  const count = await db.prepare(`SELECT count(*) AS total FROM sqlite_schema
    WHERE (type = 'table' AND name IN (${placeholders(tables)}))
       OR (type = 'index' AND name IN (${placeholders(indexes)}))`)
    .bind(...tables, ...indexes).first<number>('total');
  // Other Worker instances can still initialize the same database concurrently.
  if (count !== statements.length) await db.batch(statements.map(sql => db.prepare(sql)));
}

export function ensureStorage(db: D1Database) {
  const existing = initializations.get(db);
  if (existing) return existing;
  const ready = initialize(db).catch(error => {
    initializations.delete(db);
    console.error('D1 initialization failed', error);
    throw new HTTPException(503, { message: 'D1 自动初始化失败，请检查数据库绑定后刷新重试' });
  });
  initializations.set(db, ready);
  return ready;
}
