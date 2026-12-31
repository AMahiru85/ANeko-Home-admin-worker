import PostalMime from 'postal-mime';
import nodemailer from 'nodemailer';
import { bucket, check, flag, input, text, type ApiContext, type Bindings, type DbRow } from '../http.ts';
import { MAIL_BODY_LIMIT, MAIL_RAW_LIMIT, MAIL_SUBJECT_LIMIT, MAIL_TEXT_LIMIT, type MailItem, type MailPatch } from '../../shared/contracts.ts';
import { imapBody, imapOriginal, imapRecipient, isImapId, listImap, patchImap } from './imap.ts';
import { canSendMail, emailAddress, smtpSettings, type MailConfig } from './config.ts';
import { effectiveMailConfig, mailCanSend } from './settings.ts';

const mailKey = (id: string) => `mail/${id}.eml`;

export async function receive(message: ForwardableEmailMessage, env: Bindings) {
  if (!env.MAIL_TO || message.to.toLowerCase() !== env.MAIL_TO.toLowerCase()) {
    return message.setReject('Unknown recipient');
  }
  if (message.rawSize > MAIL_RAW_LIMIT) return message.setReject('Message too large');
  if (!env.DB?.prepare || !env.BUCKET?.put) return message.setReject('Mail storage unavailable');
  const raw = await new Response(message.raw).arrayBuffer();
  const mail = await PostalMime.parse(raw);
  const address = mail.from?.address || message.from;
  const sender = mail.from?.name || address;
  const id = crypto.randomUUID();
  const key = mailKey(id);
  await env.BUCKET.put(key, raw);
  try {
    await env.DB.prepare('INSERT INTO messages (id,sender,address,date,subject,body) VALUES (?,?,?,?,?,?)')
      .bind(id, sender.slice(0, 256), address.slice(0, 320), new Date().toISOString(),
        (mail.subject || '（无主题）').slice(0, MAIL_SUBJECT_LIMIT), (mail.text || '（无纯文本正文）').slice(0, MAIL_BODY_LIMIT)).run();
  } catch (error) {
    await env.BUCKET.delete(key);
    throw error;
  }
}

export async function listMail(c: ApiContext) {
  const settings = await effectiveMailConfig(c);
  const { results } = await c.get('db').prepare('SELECT * FROM messages').all<DbRow<MailItem>>();
  const rows: MailItem[] = results.map(row => ({ ...row, starred: !!row.starred, unread: !!row.unread }));
  if (settings.IMAP_HOST) rows.push(...await listImap(c, settings));
  return c.json(rows.sort((a, b) => b.date.localeCompare(a.date)));
}

export const mailSettings = async (c: ApiContext) => c.json({ canSend: await mailCanSend(c) });

export async function readMail(c: ApiContext) {
  const id = c.req.param('id')!;
  if (isImapId(id)) return c.json({ body: await imapBody(await effectiveMailConfig(c), id) });
  const row = await c.get('db').prepare('SELECT body FROM messages WHERE id=?').bind(id).first<{ body: string }>();
  check(row, 404, '邮件不存在');
  return c.json(row);
}

export async function updateMail(c: ApiContext) {
  const patch = await input(c);
  const keys = Object.keys(patch);
  const id = c.req.param('id')!;
  check(keys.length && keys.every(k => ['draft', 'folder', 'starred', 'unread'].includes(k)));
  const values = keys.map(k => {
    const value = patch[k];
    if (k === 'draft') {
      check(typeof value === 'string' && value.length <= MAIL_TEXT_LIMIT);
      return value;
    }
    if (k === 'folder') {
      check(value === 'inbox' || value === 'archive' || value === 'trash');
      return value;
    }
    return flag(value);
  });
  if (isImapId(id)) {
    await patchImap(c, await effectiveMailConfig(c), id, patch as MailPatch);
    return c.body(null, 204);
  }
  const fields = keys.map(k => `${k}=?`).join(',');
  const result = await c.get('db').prepare(`UPDATE messages SET ${fields} WHERE id=?`).bind(...values, id).run();
  check(result.meta.changes, 404, '邮件不存在');
  return c.body(null, 204);
}

async function send(env: MailConfig, message: { to: string; subject: string; text: string; inReplyTo?: string }) {
  check(canSendMail(env), 503, '尚未完整配置发信服务');
  if (env.SMTP_HOST) {
    const smtp = smtpSettings(env)!;
    const secure = smtp.port === 465;
    const transport = nodemailer.createTransport({ host: smtp.host, port: smtp.port, auth: smtp.auth,
      secure, requireTLS: !secure, tls: { servername: smtp.host, rejectUnauthorized: true }, forceAuth: true,
      disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
      connectionTimeout: 6000, greetingTimeout: 5000, socketTimeout: 10000, dnsTimeout: 5000 });
    try {
      await transport.sendMail({ ...message, from: smtp.from, ...(message.inReplyTo && { references: message.inReplyTo }) });
    } catch {
      check(false, 502, '未能确认 SMTP 已发送，请先到邮箱检查，避免重复发送');
    } finally { transport.close(); }
  } else {
    try {
      await env.EMAIL!.send({ from: env.MAIL_FROM!, to: message.to, subject: message.subject, text: message.text });
    } catch { check(false, 502, '发送失败，草稿已保留'); }
  }
}

export async function composeMail(c: ApiContext) {
  const data = await input(c);
  const to = text(data.to, 254), subject = text(data.subject, MAIL_SUBJECT_LIMIT);
  check(emailAddress(to), 400, '收件地址无效');
  check(!/[\x00-\x1f\x7f]/.test(subject), 400, '主题不能包含换行或控制字符');
  await send(await effectiveMailConfig(c), { to, subject, text: text(data.text, MAIL_TEXT_LIMIT) });
  return c.body(null, 204);
}

export async function reply(c: ApiContext) {
  const settings = await effectiveMailConfig(c);
  check(canSendMail(settings), 503, '尚未完整配置发信服务');
  const body = text((await input(c)).text, MAIL_TEXT_LIMIT);
  const db = c.get('db'), id = c.req.param('id')!;
  let to: string, subject: string, inReplyTo: string | undefined, clear: D1PreparedStatement;
  if (isImapId(id)) {
    ({ to, subject, inReplyTo } = await imapRecipient(settings, id));
    const draft = await db.prepare('SELECT draft FROM mail_drafts WHERE id=?').bind(id).first<string>('draft');
    clear = db.prepare('DELETE FROM mail_drafts WHERE id=? AND draft=?').bind(id, draft);
  } else {
    const row = await db.prepare('SELECT address,subject,draft FROM messages WHERE id=?').bind(id)
      .first<Pick<MailItem, 'address' | 'subject' | 'draft'>>();
    check(row, 404, '邮件不存在');
    ({ address: to, subject } = row);
    clear = db.prepare("UPDATE messages SET draft='' WHERE id=? AND draft=?").bind(id, row.draft);
  }
  check(emailAddress(to), 400, '收件地址无效');
  const title = subject.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, MAIL_SUBJECT_LIMIT);
  await send(settings, { to, subject: /^Re:/i.test(title) ? title : `Re: ${title}`, text: body, inReplyTo });
  // The provider accepted the message; a failed D1 cleanup must not imply it should be sent again.
  try { await clear.run(); } catch { console.warn('Could not clear the sent reply draft'); }
  return c.body(null, 204);
}

export async function original(c: ApiContext) {
  const id = c.req.param('id')!;
  if (isImapId(id)) {
    const data = await imapOriginal(await effectiveMailConfig(c), id);
    return c.body(data, 200, { 'Content-Disposition': 'attachment; filename="message.eml"', 'Content-Type': 'application/octet-stream' });
  }
  check(/^[a-f0-9-]{36}$/.test(id), 404, '原件不存在');
  const file = await bucket(c).get(mailKey(id));
  check(file, 404, '原件不存在');
  c.header('Content-Disposition', `attachment; filename="${id}.eml"`);
  c.header('Content-Type', 'application/octet-stream');
  return c.body(file.body);
}
