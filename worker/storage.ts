import { HTTPException } from 'hono/http-exception';
import schema from '../migrations/0001_storage.sql';

// Only split the initial schema's CREATE statements at line-ending semicolons.
const statements = schema.split(/;\s*$/m).map(sql => sql.trim()).filter(Boolean);
const ready = new WeakSet<D1Database>();

export async function ensureStorage(db: D1Database) {
  if (ready.has(db)) return;
  try {
    const count = await db.prepare(`SELECT count(*) AS total FROM sqlite_schema
      WHERE (type = 'table' AND name IN ('sessions', 'posts', 'files', 'messages'))
         OR (type = 'index' AND name IN ('posts_by_date', 'files_by_kind', 'messages_by_date'))`)
      .first<number>('total');
    if (count !== statements.length) {
      // Concurrent first visits can reach different Workers. Each batch is atomic and idempotent.
      await db.batch(statements.map(sql => db.prepare(sql)));
    }
    ready.add(db);
  } catch (error) {
    console.error('D1 initialization failed', error);
    throw new HTTPException(503, { message: 'D1 自动初始化失败，请检查数据库绑定后刷新重试' });
  }
}
