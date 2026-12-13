import PostalMime from 'postal-mime';
import { bucket, check, flag, input, text, type ApiContext, type Bindings, type DbRow } from './http.ts';
import type { MailItem } from '../src/lib/types.ts';

export async function receive(message: ForwardableEmailMessage, env: Bindings) {
  if (!env.MAIL_TO || message.to.toLowerCase() !== env.MAIL_TO.toLowerCase()) {
    return message.setReject('Unknown recipient');
  }
  if (message.rawSize > 8 * 1024 * 1024) return message.setReject('Message too large');
  if (!env.DB?.prepare || !env.BUCKET?.put) return message.setReject('Mail storage unavailable');
  const raw = await new Response(message.raw).arrayBuffer();
  const mail = await PostalMime.parse(raw);
  const address = mail.from?.address || message.from;
  const sender = mail.from?.name || address;
  const id = crypto.randomUUID();
  const key = `mail/${id}.eml`;
  await env.BUCKET.put(key, raw);
  try {
    await env.DB.prepare('INSERT INTO messages (id,sender,address,date,subject,body) VALUES (?,?,?,?,?,?)')
      .bind(id, sender.slice(0, 256), address.slice(0, 320), new Date().toISOString(),
        (mail.subject || '（无主题）').slice(0, 512), (mail.text || '（无纯文本正文）').slice(0, 120000)).run();
  } catch (error) {
    await env.BUCKET.delete(key);
    throw error;
  }
}

export async function listMail(c: ApiContext) {
  const { results } = await c.get('db').prepare('SELECT * FROM messages ORDER BY date DESC').all<DbRow<MailItem>>();
  return c.json(results.map(row => ({ ...row, starred: !!row.starred, unread: !!row.unread })));
}

export async function updateMail(c: ApiContext) {
  const patch = await input(c);
  const keys = Object.keys(patch);
  check(keys.length && keys.every(k => ['draft', 'folder', 'starred', 'unread'].includes(k)));
  const values = keys.map(k => {
    const value = patch[k];
    if (k === 'draft') {
      check(typeof value === 'string' && value.length <= 30000);
      return value;
    }
    if (k === 'folder') {
      check(value === 'inbox' || value === 'archive' || value === 'trash');
      return value;
    }
    return flag(value);
  });
  const fields = keys.map(k => `${k}=?`).join(',');
  const result = await c.get('db').prepare(`UPDATE messages SET ${fields} WHERE id=?`).bind(...values, c.req.param('id')).run();
  check(result.meta.changes, 404, '邮件不存在');
  return c.body(null, 204);
}

export async function reply(c: ApiContext) {
  const { EMAIL, MAIL_FROM } = c.env;
  const DB = c.get('db');
  const body = text((await input(c)).text, 30000);
  const row = await DB.prepare('SELECT id,address,subject,draft FROM messages WHERE id=?').bind(c.req.param('id'))
    .first<Pick<MailItem, 'id' | 'address' | 'subject' | 'draft'>>();
  check(row, 404, '邮件不存在');
  check(EMAIL && MAIL_FROM, 503, '尚未配置发信服务');
  check(/^[^@\s,<>]+@[^@\s,<>]+$/.test(row.address), 400, '收件地址无效');
  try {
    await EMAIL.send({ from: MAIL_FROM, to: row.address, subject: `Re: ${row.subject.replace(/[\r\n]/g, ' ')}`, text: body });
  } catch {
    check(false, 502, '发送失败，草稿已保留');
  }
  await DB.prepare("UPDATE messages SET draft='' WHERE id=? AND draft=?").bind(row.id, row.draft).run();
  return c.body(null, 204);
}

export async function original(c: ApiContext) {
  const id = c.req.param('id');
  check(id && /^[a-f0-9-]{36}$/.test(id), 404, '原件不存在');
  const file = await bucket(c).get(`mail/${id}.eml`);
  check(file, 404, '原件不存在');
  c.header('Content-Disposition', `attachment; filename="${id}.eml"`);
  c.header('Content-Type', 'application/octet-stream');
  return c.body(file.body);
}
