import { check, flag, input, text, type ApiContext, type DbRow } from './http.ts';
import { POST_BODY_LIMIT, type Post, type PostSummary } from '../shared/contracts.ts';

type Listing = Pick<Post, 'slug' | 'date' | 'title' | 'category'> & { minutes: number };
const SUMMARY_FIELDS = 'id, title, slug, date, category, published';
const PUBLIC_FIELDS = 'slug, date, title, category, minutes';

export async function listPosts(c: ApiContext) {
  const { results } = await c.get('db').prepare(`SELECT ${PUBLIC_FIELDS} FROM posts
    WHERE published = 1 ORDER BY date DESC, rowid DESC`).all<Listing>();
  return c.json(results);
}

export async function article(c: ApiContext) {
  const row = await c.get('db').prepare(`SELECT ${PUBLIC_FIELDS}, body FROM posts WHERE slug = ? AND published = 1`)
    .bind(c.req.param('slug')).first<Listing & { body: string }>();
  check(row, 404, '文章不存在');
  // Keep older blog clients working while the two Workers roll out independently.
  if (c.req.query('format') === 'markdown') return c.json(row);
  const { body, ...summary } = row;
  return c.json({ ...summary, paragraphs: body.split(/\r?\n\s*\r?\n/).filter(Boolean) });
}

export async function adminPosts(c: ApiContext) {
  const { results } = await c.get('db').prepare(`SELECT ${SUMMARY_FIELDS} FROM posts ORDER BY date DESC, rowid DESC`).all<DbRow<PostSummary>>();
  return c.json(results.map(row => ({ ...row, published: !!row.published })));
}

export async function adminPost(c: ApiContext) {
  const row = await c.get('db').prepare(`SELECT ${SUMMARY_FIELDS}, body FROM posts WHERE id = ?`)
    .bind(c.req.param('id')).first<DbRow<Post>>();
  check(row, 404, '文章不存在');
  return c.json({ ...row, published: !!row.published });
}

export async function savePost(c: ApiContext) {
  const post = await input(c);
  const id = c.req.param('id');
  const slug = text(post.slug, 100);
  check(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug), 400, '短地址请用小写字母、数字和连接符');
  const date = text(post.date, 10);
  check(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date), 400, '日期无效');
  const published = flag(post.published);
  // Indentation and trailing spaces are significant in Markdown.
  const body = post.body;
  check(typeof body === 'string' && body.length <= POST_BODY_LIMIT && (!published || body.trim()));
  const fields = [slug, date, published, text(post.title, 180), text(post.category, 48), body, Math.max(1, Math.ceil(body.length / 400))];
  // Existing D1 tables require minutes_en on insert but have no default for it.
  const sql = id
    ? 'UPDATE posts SET slug=?, date=?, published=?, title=?, category=?, body=?, minutes=? WHERE id=?'
    : 'INSERT INTO posts (slug,date,published,title,category,body,minutes,id,minutes_en) VALUES (?,?,?,?,?,?,?,?,1)';
  const key = id ?? crypto.randomUUID();
  try {
    const result = await c.get('db').prepare(sql).bind(...fields, key).run();
    check(result.meta.changes, 404, '文章不存在');
  } catch (error) {
    check(!(error instanceof Error && error.message.includes('UNIQUE constraint failed: posts.slug')), 409, '短地址已使用');
    throw error;
  }
  return c.json({ id: key }, id ? 200 : 201);
}

export async function deletePost(c: ApiContext) {
  const result = await c.get('db').prepare('DELETE FROM posts WHERE id = ?').bind(c.req.param('id')).run();
  check(result.meta.changes, 404, '文章不存在');
  return c.body(null, 204);
}
