import { check, flag, input, text, type ApiContext, type DbRow } from './http.ts';
import type { Post, PostSummary } from '../src/lib/types.ts';

type Listing = Pick<Post, 'slug' | 'date' | 'title' | 'category'> & { minutes: number };
const summaryFields = 'id, title, title_en, slug, date, category, published';

function publicFields(c: ApiContext, detail = false) {
  if (c.req.query('lang') !== 'en') return 'slug, date, title, category, minutes' + (detail ? ', body' : '');
  // Check for a complete translation without loading the full body into the list.
  const translated = "title_en <> '' AND octet_length(body_en) > 0";
  return `slug, date,
    iif(${translated}, title_en, title) AS title,
    iif(${translated} AND category_en <> '', category_en, category) AS category,
    iif(${translated}, minutes_en, minutes) AS minutes`
    + (detail ? `, iif(${translated}, body_en, body) AS body` : '');
}

export async function listPosts(c: ApiContext) {
  const { results } = await c.get('db').prepare(`SELECT ${publicFields(c)} FROM posts
    WHERE published = 1 ORDER BY date DESC, rowid DESC`).all<Listing>();
  return c.json(results);
}

export async function article(c: ApiContext) {
  const row = await c.get('db').prepare(`SELECT ${publicFields(c, true)} FROM posts WHERE slug = ? AND published = 1`)
    .bind(c.req.param('slug')).first<Listing & { body: string }>();
  check(row, 404, '文章不存在');
  const { body, ...summary } = row;
  return c.json({ ...summary, paragraphs: body.split(/\r?\n\s*\r?\n/).filter(Boolean) });
}

export async function adminPosts(c: ApiContext) {
  const { results } = await c.get('db').prepare(`SELECT ${summaryFields} FROM posts ORDER BY date DESC, rowid DESC`).all<DbRow<PostSummary>>();
  return c.json(results.map(row => ({ ...row, published: !!row.published })));
}

export async function adminPost(c: ApiContext) {
  const row = await c.get('db').prepare(`SELECT ${summaryFields}, body, body_en, category_en FROM posts WHERE id = ?`)
    .bind(c.req.param('id')).first<DbRow<Post>>();
  check(row, 404, '文章不存在');
  return c.json({ ...row, published: !!row.published });
}

export async function savePost(c: ApiContext) {
  const p = await input(c);
  const id = c.req.param('id');
  const slug = text(p.slug, 100);
  check(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug), 400, '短地址请用小写字母、数字和连接符');
  const date = text(p.date, 10);
  check(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date), 400, '日期无效');
  const published = flag(p.published);
  const body = text(p.body, 120000, !published);
  const en = text(p.body_en ?? '', 120000, true);
  const titleEn = text(p.title_en ?? '', 180, true);
  check(!published || !!titleEn === !!en, 400, '请补全英文标题和正文，或将两者留空');
  const fields = [slug, date, published, text(p.title, 180), text(p.category, 48), body, titleEn,
    text(p.category_en ?? '', 48, true), en, Math.max(1, Math.ceil(body.length / 400)), Math.max(1, Math.ceil(en.split(/\s+/).length / 220))];
  const sql = id
    ? `UPDATE posts SET slug=?, date=?, published=?, title=?, category=?, body=?, title_en=?, category_en=?, body_en=?, minutes=?, minutes_en=? WHERE id=?`
    : `INSERT INTO posts (slug,date,published,title,category,body,title_en,category_en,body_en,minutes,minutes_en,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`;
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
