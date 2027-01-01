import { ImapFlow, createSocketsTransport, type FetchMessageObject, type FetchQueryObject } from 'imapflow';
import { HTTPException } from 'hono/http-exception';
import PostalMime from 'postal-mime';
import { convert } from 'html-to-text';
import { MAIL_BODY_LIMIT, MAIL_RAW_LIMIT, MAIL_SUBJECT_LIMIT, type MailItem, type MailPatch } from '../../shared/contracts.ts';
import { check, type ApiContext } from '../http.ts';
import { emailAddress, imapSettings, type MailConfig } from './config.ts';

type Folder = MailItem['folder'];
type Mailboxes = Partial<Record<Folder, string>>;
type Account = NonNullable<ReturnType<typeof imapSettings>>;
const RECENT = 50;
const PREVIEW_LIMIT = 1024 * 1024;
const BY_UID = { uid: true };
const NOT_FOUND = '邮件已移动或不存在，请刷新列表';
const MAX_UID = 4294967295;

async function connect<T>(settings: MailConfig, run: (client: ImapFlow, config: Account) => Promise<T>) {
  const config = imapSettings(settings);
  check(config, 503, '尚未配置 IMAP');
  // ImapFlow's native Worker transport validates TLS certificates via Cloudflare's trust store.
  const socketConnect = 'WebSocketPair' in globalThis ? (await import('cloudflare:sockets')).connect : undefined;
  const transport = socketConnect && createSocketsTransport((address, options) =>
    socketConnect(address, { allowHalfOpen: options?.allowHalfOpen ?? false, secureTransport: options?.secureTransport ?? 'off' }));
  const client = new ImapFlow({ ...config, transport, secure: true, logger: false, disableAutoIdle: true,
    disableCompression: true, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 7000,
    maxLineLength: 65536, maxLiteralSize: MAIL_RAW_LIMIT, maxResponseSize: MAIL_RAW_LIMIT + 131072, maxResponseTokens: 8192,
    clientInfo: { name: 'ANeko Home' } });
  // Socket errors also reject active commands; do not let EventEmitter throw a second error.
  client.on('error', () => {});
  const timer = setTimeout(() => client.close(), 18000);
  try {
    await client.connect();
    return await run(client, config);
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(502, { message: '无法读取邮箱，请检查 IMAP 设置或稍后重试' });
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

async function mailboxes(settings: MailConfig, client: ImapFlow): Promise<Mailboxes> {
  const archive = settings.IMAP_ARCHIVE?.trim() || undefined, trash = settings.IMAP_TRASH?.trim() || undefined;
  // ImapFlow resolves special-use folders after its list-only fast path.
  const available = (await client.list({ specialUseHints: { archive, trash } }))
    .filter(box => !box.flags.has('\\Noselect') && !box.flags.has('\\NonExistent') && box.path.toUpperCase() !== 'INBOX');
  const path = (configured: string | undefined, special: string) => available
    .find(box => configured ? box.path === configured : box.specialUse === special)?.path;
  const archivePath = path(archive, '\\Archive'), trashPath = path(trash, '\\Trash');
  return { inbox: 'INBOX', archive: archivePath === trashPath ? undefined : archivePath, trash: trashPath };
}

async function idPrefix(config: Account, folder: Folder, path: string) {
  const scope = new TextEncoder().encode(JSON.stringify([config.host, config.port, config.auth.user, path]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', scope));
  const tag = Array.from(hash.subarray(0, 12), byte => byte.toString(16).padStart(2, '0')).join('');
  return `imap.${folder}.${tag}`;
}

export const isImapId = (id: string) => id.startsWith('imap.');

async function select(settings: MailConfig, client: ImapFlow, config: Account, id: string, writable: boolean, boxes?: Mailboxes) {
  const match = /^imap\.(inbox|archive|trash)\.([a-f0-9]{24})\.([1-9]\d{0,9})\.([1-9]\d{0,9})$/.exec(id);
  check(match && Number(match[3]) <= MAX_UID && Number(match[4]) <= MAX_UID, 404, NOT_FOUND);
  const folder = match[1] as Folder;
  const path = folder === 'inbox' ? 'INBOX' : (boxes ?? await mailboxes(settings, client))[folder];
  check(path && id.startsWith(await idPrefix(config, folder, path) + '.'), 404, NOT_FOUND);
  const mailbox = await client.mailboxOpen(path, { readOnly: !writable });
  check(String(mailbox.uidValidity) === match[3], 404, NOT_FOUND);
  return { uid: match[4], folder, path };
}

async function fetchMessage(client: ImapFlow, uid: string, query: FetchQueryObject) {
  const message = await client.fetchOne(uid, { ...query, flags: true }, BY_UID);
  check(message && !message.flags?.has('\\Deleted'), 404, NOT_FOUND);
  return message;
}

function readMessage<T>(settings: MailConfig, id: string, query: FetchQueryObject,
  read: (message: FetchMessageObject, client: ImapFlow, uid: string) => T | Promise<T>) {
  return connect(settings, async (client, config) => {
    const { uid } = await select(settings, client, config, id, false);
    return read(await fetchMessage(client, uid, query), client, uid);
  });
}

function summary(message: FetchMessageObject, id: string, folder: Folder): MailItem {
  const { envelope, flags } = message;
  const from = envelope?.from?.[0] ?? envelope?.sender?.[0], address = from?.address || '';
  const sent = new Date(envelope?.date ?? message.internalDate ?? 0);
  const received = new Date(message.internalDate ?? 0);
  const date = Number.isFinite(sent.valueOf()) ? sent : Number.isFinite(received.valueOf()) ? received : new Date(0);
  return { id, folder, address: address.slice(0, 320), sender: (from?.name || address || '未知发件人').slice(0, 256),
    date: date.toISOString(), subject: (envelope?.subject || '（无主题）').slice(0, MAIL_SUBJECT_LIMIT),
    body: '', bodyPending: true, draft: '', unread: !flags?.has('\\Seen'), starred: !!flags?.has('\\Flagged') };
}

export async function listImap(c: ApiContext, settings: MailConfig) {
  const rows = await connect(settings, async (client, config) => {
    const result: MailItem[] = [];
    for (const [key, path] of Object.entries(await mailboxes(settings, client))) {
      if (!path) continue;
      const folder = key as Folder;
      const { exists, uidValidity } = await client.mailboxOpen(path, { readOnly: true });
      if (!exists) continue;
      const prefix = `${await idPrefix(config, folder, path)}.${uidValidity}`;
      const range = `${Math.max(1, exists - RECENT + 1)}:${exists}`;
      for await (const message of client.fetch(range, { uid: true, flags: true, envelope: true, internalDate: true })) {
        if (!message.flags?.has('\\Deleted')) result.push(summary(message, `${prefix}.${message.uid}`, folder));
      }
    }
    return result;
  });
  if (!rows.length) return rows;
  const { results } = await c.get('db').prepare('SELECT id,draft FROM mail_drafts WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(rows.map(row => row.id))).all<Pick<MailItem, 'id' | 'draft'>>();
  const drafts = new Map(results.map(row => [row.id, row.draft]));
  for (const row of rows) row.draft = drafts.get(row.id) ?? '';
  return rows;
}

export async function imapBody(settings: MailConfig, id: string) {
  const source = await readMessage(settings, id, { source: { start: 0, maxLength: PREVIEW_LIMIT } }, message => {
    check(message.source, 502, '无法读取邮件正文');
    return message.source;
  });
  try {
    const { text, html } = await PostalMime.parse(source, { maxNestingDepth: 32, maxHeadersSize: 131072, maxPartCount: 256 });
    const body = text?.trim() || (html ? convert(html, { wordwrap: false,
      selectors: [{ selector: 'a', options: { ignoreHref: true } }, { selector: 'img', format: 'skip' }] }).trim() : '');
    return body.slice(0, MAIL_BODY_LIMIT) || '（无可显示的正文）';
  } catch {
    throw new HTTPException(422, { message: '无法解析邮件正文，可尝试下载原件' });
  }
}

export function imapOriginal(settings: MailConfig, id: string) {
  return readMessage(settings, id, { size: true }, async (info, client, uid) => {
    check(info.size && info.size <= MAIL_RAW_LIMIT, 413, '邮件原件太大，请到邮箱服务商处下载');
    const message = await client.fetchOne(uid, { source: true }, BY_UID);
    check(message && message.source?.length === info.size, 502, '未能读取完整的邮件原件');
    return Uint8Array.from(message.source);
  });
}

export function imapRecipient(settings: MailConfig, id: string) {
  return readMessage(settings, id, { envelope: true }, message => {
    const to = message.envelope?.replyTo?.[0]?.address || message.envelope?.from?.[0]?.address || '';
    check(emailAddress(to), 400, '收件地址无效');
    const messageId = message.envelope?.messageId;
    return { to, subject: message.envelope?.subject || '（无主题）',
      inReplyTo: messageId && !/\s/.test(messageId) && /^<[^@<>\x00-\x1f]+@[^@<>\x00-\x1f]+>$/.test(messageId) &&
        messageId.length <= 998 ? messageId : undefined };
  });
}

export async function patchImap(c: ApiContext, settings: MailConfig, id: string, patch: MailPatch) {
  const newId = await connect(settings, async (client, config) => {
    const boxes = patch.folder ? await mailboxes(settings, client) : undefined;
    const { uid, folder, path } = await select(settings, client, config, id, !!patch.folder || 'unread' in patch || 'starred' in patch, boxes);
    await fetchMessage(client, uid, {});
    const target = patch.folder && boxes?.[patch.folder];
    if (patch.folder && patch.folder !== folder) {
      check(target && target !== path, 409, '邮箱服务商没有对应文件夹');
      // Never use a fallback that would also expunge unrelated mail marked as deleted.
      const rev2 = client.enabled.has('IMAP4REV2') || client.capabilities.has('IMAP4rev2') && !client.capabilities.has('IMAP4rev1');
      check(client.capabilities.has('MOVE') || rev2 || client.capabilities.has('UIDPLUS'),
        409, '邮箱服务商不支持安全移动邮件');
    }
    const add: string[] = [], remove: string[] = [];
    if ('unread' in patch) (patch.unread ? remove : add).push('\\Seen');
    if ('starred' in patch) (patch.starred ? add : remove).push('\\Flagged');
    if (add.length) check(await client.messageFlagsAdd(uid, add, BY_UID), 502, '未能更新邮件状态');
    if (remove.length) check(await client.messageFlagsRemove(uid, remove, BY_UID), 502, '未能更新邮件状态');
    if (!patch.folder || !target || target === path) return id;
    const result = await client.messageMove(uid, target, BY_UID);
    check(result, 502, '未能移动邮件，请刷新列表');
    const newUid = result.uidMap?.get(Number(uid));
    return newUid && result.uidValidity ? `${await idPrefix(config, patch.folder, target)}.${result.uidValidity}.${newUid}` : id;
  });

  const db = c.get('db');
  const actions: D1PreparedStatement[] = [];
  if (newId !== id) actions.push(db.prepare(`INSERT INTO mail_drafts (id,draft) SELECT ?,draft FROM mail_drafts
    WHERE id=? ON CONFLICT(id) DO NOTHING`).bind(newId, id), db.prepare('DELETE FROM mail_drafts WHERE id=?').bind(id));
  if ('draft' in patch) actions.push(patch.draft
    ? db.prepare('INSERT INTO mail_drafts VALUES (?,?) ON CONFLICT(id) DO UPDATE SET draft=excluded.draft').bind(newId, patch.draft)
    : db.prepare('DELETE FROM mail_drafts WHERE id=?').bind(newId));
  if (actions.length) await db.batch(actions);
}
