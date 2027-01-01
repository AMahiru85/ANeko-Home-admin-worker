import { HTTPException } from 'hono/http-exception';
import { IMAP_DEFAULT_PORT, SMTP_DEFAULT_PORT, type MailSettingsFields, type MailSettingsView } from '../../shared/contracts.ts';
import { check, input, isRecord, text, type ApiContext } from '../http.ts';
import { canSendMail, emailAddress, mailHost, mailPort, type MailConfig } from './config.ts';

const encoder = new TextEncoder();
const context = encoder.encode('aneko-mail-settings/v1');
const needsKey = '请先在后台 Worker 设置 MAIL_CONFIG_KEY';
const locked = '无法读取后台邮箱设置，请恢复原 MAIL_CONFIG_KEY，或清除设置后重新填写';
const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const encode = (value: Uint8Array) => btoa(Array.from(value, byte => String.fromCharCode(byte)).join(''))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function keyFor(c: ApiContext) {
  const value = c.env.MAIL_CONFIG_KEY?.trim() ?? '';
  if (/^[a-z0-9_-]{43}$/i.test(value)) return crypto.subtle.importKey('raw', decode(value), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const stored = (c: ApiContext) => c.get('db').prepare('SELECT payload FROM mail_settings WHERE id=1').first<string>('payload');

async function decrypt(payload: string, key: CryptoKey | undefined): Promise<MailConfig> {
  check(key, 503, locked);
  try {
    const [version, nonce, ciphertext, rest] = payload.split('.');
    check(version === 'v1' && nonce.length === 16 && ciphertext && rest === undefined);
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(nonce), additionalData: context }, key, decode(ciphertext));
    const values: unknown = JSON.parse(new TextDecoder().decode(clear));
    check(isRecord(values) && Object.values(values).every(value => typeof value === 'string'));
    return values;
  } catch { throw new HTTPException(503, { message: locked }); }
}

export async function effectiveMailConfig(c: ApiContext): Promise<MailConfig> {
  const payload = await stored(c);
  // The dashboard profile replaces the legacy connection settings as a whole.
  return payload === null ? c.env : { ...await decrypt(payload, await keyFor(c)), EMAIL: c.env.EMAIL };
}

export async function mailCanSend(c: ApiContext) {
  try { return canSendMail(await effectiveMailConfig(c)); }
  catch (error) {
    if (error instanceof HTTPException && error.status === 503) return false;
    throw error;
  }
}

const separateSmtpPassword = (values: MailConfig) => values.SMTP_PASSWORD ?? (!values.IMAP_HOST ? values.IMAP_PASSWORD : undefined);

function view(values: MailConfig, source: MailSettingsView['source'], state: MailSettingsView['state']): MailSettingsView {
  return {
    fields: {
      imapHost: values.IMAP_HOST ?? '', imapPort: values.IMAP_PORT || String(IMAP_DEFAULT_PORT), imapUser: values.IMAP_USER ?? '',
      smtpHost: values.SMTP_HOST ?? '', smtpPort: values.SMTP_PORT || String(SMTP_DEFAULT_PORT),
      smtpUser: values.SMTP_USER?.trim() || (!values.IMAP_HOST && values.SMTP_HOST ? values.IMAP_USER ?? '' : ''),
      from: values.MAIL_FROM ?? '', archiveFolder: values.IMAP_ARCHIVE ?? '', trashFolder: values.IMAP_TRASH ?? '',
    }, source, state,
    hasImapPassword: !!(values.IMAP_HOST && values.IMAP_PASSWORD),
    hasSmtpPassword: !!(values.SMTP_HOST && separateSmtpPassword(values)),
    canSend: canSendMail(values),
  };
}

export async function adminMailSettings(c: ApiContext) {
  const [payload, key] = await Promise.all([stored(c), keyFor(c)]);
  if (payload === null) return c.json(view(c.env, 'worker', key ? 'ready' : 'needs-key'));
  try { return c.json(view({ ...await decrypt(payload, key), EMAIL: c.env.EMAIL }, 'admin', 'ready')); }
  catch { return c.json(view({}, 'admin', 'locked')); }
}

function normalize(data: Record<string, unknown>, previous: MailConfig): MailConfig {
  function field(name: keyof MailSettingsFields, max = 320) {
    const value = text(data[name] ?? '', max, true);
    check(!/[\x00-\x1f\x7f]/.test(value));
    return value;
  }
  function host(protocol: 'imap' | 'smtp') {
    const value = field(`${protocol}Host`, 253).toLowerCase();
    check(!value || (mailHost(value) && !/\.(?:\d+|local|localhost|internal|home\.arpa)$/.test(value)),
      400, `${protocol.toUpperCase()} 请填写邮件服务器的域名`);
    return value;
  }
  function port(protocol: 'imap' | 'smtp', fallback: number) {
    const value = field(`${protocol}Port`, 5) || String(fallback);
    check(/^\d+$/.test(value) && mailPort(Number(value)), 400, `${protocol.toUpperCase()} 端口无效`);
    return String(Number(value));
  }
  function password(name: 'imapPassword' | 'smtpPassword') {
    const value = data[name] ?? '';
    check(typeof value === 'string' && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value), 400, '授权码格式无效');
    return value.trim() ? value : '';
  }

  const result: MailConfig = {};
  const imapHost = host('imap'), smtpHost = host('smtp'), from = field('from', 254);
  const newImapPassword = imapHost ? password('imapPassword') : '';
  if (from) {
    check(emailAddress(from), 400, '发件邮箱地址无效');
    result.MAIL_FROM = from;
  }
  if (imapHost) {
    const imapPort = port('imap', IMAP_DEFAULT_PORT), imapUser = field('imapUser');
    check(imapUser, 400, '请填写 IMAP 登录账号');
    const sameLogin = imapHost === previous.IMAP_HOST?.trim().toLowerCase() &&
      Number(imapPort) === Number(previous.IMAP_PORT?.trim() || IMAP_DEFAULT_PORT) && imapUser === previous.IMAP_USER?.trim();
    const pass = newImapPassword || (sameLogin ? previous.IMAP_PASSWORD : undefined);
    check(pass, 400, '请填写 IMAP 授权码；修改服务器、端口或账号后需要重新填写');
    Object.assign(result, { IMAP_HOST: imapHost, IMAP_PORT: imapPort, IMAP_USER: imapUser, IMAP_PASSWORD: pass });
    const archive = field('archiveFolder'), trash = field('trashFolder');
    if (archive) result.IMAP_ARCHIVE = archive;
    if (trash) result.IMAP_TRASH = trash;
  }
  if (smtpHost) {
    const smtpPort = port('smtp', SMTP_DEFAULT_PORT), smtpUser = field('smtpUser'), login = smtpUser || result.IMAP_USER;
    check(login, 400, '请填写 SMTP 登录账号');
    check(emailAddress(from || login), 400, '请填写有效的发件邮箱地址');
    const sameLogin = smtpHost === previous.SMTP_HOST?.trim().toLowerCase() &&
      Number(smtpPort) === Number(previous.SMTP_PORT?.trim() || SMTP_DEFAULT_PORT) &&
      login === (previous.SMTP_USER?.trim() || previous.IMAP_USER?.trim());
    if (data.smtpPassword === null) {
      check(result.IMAP_PASSWORD, 400, '未配置 IMAP 授权码，请单独填写 SMTP 授权码');
      check(sameLogin || newImapPassword, 400, '更换 SMTP 服务器、端口或账号后，请重新填写共用的 IMAP 授权码');
    } else {
      const pass = password('smtpPassword') || (sameLogin ? separateSmtpPassword(previous) : undefined);
      check(pass, 400, '请填写 SMTP 授权码；修改服务器、端口或账号后需要重新填写');
      result.SMTP_PASSWORD = pass;
    }
    result.SMTP_HOST = smtpHost;
    result.SMTP_PORT = smtpPort;
    if (smtpUser) result.SMTP_USER = smtpUser;
  }
  return result;
}

export async function saveMailSettings(c: ApiContext) {
  const key = await keyFor(c);
  check(key, 503, needsKey);
  const [data, payload] = await Promise.all([input(c), stored(c)]);
  const values = normalize(data, payload === null ? c.env : await decrypt(payload, key));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context }, key, encoder.encode(JSON.stringify(values)));
  await c.get('db').prepare('INSERT INTO mail_settings (id,payload) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
    .bind(`v1.${encode(iv)}.${encode(new Uint8Array(sealed))}`).run();
  return c.json(view({ ...values, EMAIL: c.env.EMAIL }, 'admin', 'ready'));
}

export async function resetMailSettings(c: ApiContext) {
  await c.get('db').prepare('DELETE FROM mail_settings WHERE id=1').run();
  return c.json(view(c.env, 'worker', await keyFor(c) ? 'ready' : 'needs-key'));
}
