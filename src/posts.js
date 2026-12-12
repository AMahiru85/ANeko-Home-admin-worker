import { check, flag, input, text } from './http.js';

function publicPost(row, english, detail = false) {
  const en = english && row.title_en && row.body_en;
  const { slug, date } = row;
  const item = {
    slug, date,
    title: en ? row.title_en : row.title,
    category: en && row.category_en || row.category,
    minutes: en ? row.minutes_en : row.minutes,
  };
  if (detail) item.paragraphs = (en ? row.body_en : row.body).split(/\r?\n\s*\r?\n/).filter(Boolean);
  return item;
}

export async function listPosts(c) {
  const { results } = await c.env.DB.prepare(`SELECT slug, date, title, category, minutes, title_en,
    category_en, minutes_en, length(body_en) AS body_en FROM posts WHERE published = 1 ORDER BY date DESC, rowid DESC`).all();
  return c.json(results.map(row => publicPost(row, c.req.query('lang') === 'en')));
}

export async function article(c) {
  const row = await c.env.DB.prepare('SELECT * FROM posts WHERE slug = ? AND published = 1').bind(c.req.param('slug')).first();
  check(row, 404, '文章不存在');
  return c.json(publicPost(row, c.req.query('lang') === 'en', true));
}

export async function adminPosts(c) {
  const { results } = await c.env.DB.prepare('SELECT id, title, title_en, slug, date, category, published FROM posts ORDER BY date DESC, rowid DESC').all();
  return c.json(results.map(row => ({ ...row, published: !!row.published })));
}

export async function adminPost(c) {
  const row = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(c.req.param('id')).first();
  check(row, 404, '文章不存在');
  return c.json({ ...row, published: !!row.published });
}

export async function savePost(c) {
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
    const result = await c.env.DB.prepare(sql).bind(...fields, key).run();
    check(result.meta.changes, 404, '文章不存在');
  } catch (error) {
    check(!error.message.includes('UNIQUE constraint failed: posts.slug'), 409, '短地址已使用');
    throw error;
  }
  return c.json({ id: key }, id ? 200 : 201);
}

export async function deletePost(c) {
  const result = await c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(c.req.param('id')).run();
  check(result.meta.changes, 404, '文章不存在');
  return c.body(null, 204);
}
