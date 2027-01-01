import { check, type Bindings } from '../http.ts';
import { IMAP_DEFAULT_PORT, SMTP_DEFAULT_PORT } from '../../shared/contracts.ts';

export type MailConfig = Pick<Bindings, 'EMAIL' | 'MAIL_FROM' |
  'IMAP_HOST' | 'IMAP_PORT' | 'IMAP_USER' | 'IMAP_PASSWORD' | 'IMAP_ARCHIVE' | 'IMAP_TRASH' |
  'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_USER' | 'SMTP_PASSWORD'>;

export const emailAddress = (value: string) => value.length <= 254 && !/\s/.test(value) &&
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(value);

export const mailHost = (host: string) => host.length <= 253 &&
  /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(host);
export const mailPort = (port: number) => Number.isInteger(port) && port > 0 && port <= 65535 && port !== 25;

function service(hostValue: string, portValue: string | undefined, standardPort: number, user?: string, pass?: string) {
  const host = hostValue.trim().toLowerCase(), port = Number(portValue?.trim() || standardPort);
  if (!mailHost(host) || !mailPort(port) || !user || !pass) return;
  return { host, port, auth: { user, pass } };
}

export function imapSettings(env: MailConfig) {
  if (!env.IMAP_HOST) return;
  const config = service(env.IMAP_HOST, env.IMAP_PORT, IMAP_DEFAULT_PORT, env.IMAP_USER?.trim(), env.IMAP_PASSWORD);
  check(config, 503, 'IMAP 未配置完整，请检查后台邮箱设置');
  return config;
}

export function smtpSettings(env: MailConfig) {
  if (!env.SMTP_HOST) return;
  const config = service(env.SMTP_HOST, env.SMTP_PORT, SMTP_DEFAULT_PORT,
    env.SMTP_USER?.trim() || env.IMAP_USER?.trim(), env.SMTP_PASSWORD ?? env.IMAP_PASSWORD);
  const from = env.MAIL_FROM?.trim() || config?.auth.user;
  if (!config || !from || !emailAddress(from)) return;
  return { ...config, from };
}

export const canSendMail = (env: MailConfig) => env.SMTP_HOST ? !!smtpSettings(env) : !!(env.EMAIL && env.MAIL_FROM);
