import type { Context, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';

export type Bindings = {
  DB?: D1Database;
  BUCKET?: R2Bucket;
  ADMIN?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  ACCESS_TEAM?: string;
  ACCESS_AUD?: string;
  SITE_ORIGIN?: string;
  MAIL_TO?: string;
  MAIL_FROM?: string;
  MAIL_CONFIG_KEY?: string;
  EMAIL?: SendEmail;
  IMAP_HOST?: string;
  IMAP_PORT?: string;
  IMAP_USER?: string;
  IMAP_PASSWORD?: string;
  IMAP_ARCHIVE?: string;
  IMAP_TRASH?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
};
export type ApiEnv = { Bindings: Bindings; Variables: { db: D1Database; session: string; url: URL } };
export type ApiContext = Context<ApiEnv>;
export type DbRow<T> = { [K in keyof T]: T[K] extends boolean ? 0 | 1 : T[K] };
export const withPublished = <T extends { published: 0 | 1 }>(row: T): Omit<T, 'published'> & { published: boolean } =>
  ({ ...row, published: !!row.published });

export function check(condition: unknown, status: HTTPException['status'] = 400, message = '请检查输入内容'): asserts condition {
  if (!condition) throw new HTTPException(status, { message });
}

export function bucket(c: ApiContext) {
  check(c.env.BUCKET?.get, 503, '尚未绑定 R2 存储桶（BUCKET）');
  return c.env.BUCKET;
}

export function text(value: unknown, length: number, optional = false) {
  check(typeof value === 'string' && value.length <= length);
  const trimmed = value.trim();
  check(optional || trimmed);
  return trimmed;
}

export function flag(value: unknown) {
  check(typeof value === 'boolean');
  return value ? 1 : 0;
}

export const jsonLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: () => { throw new HTTPException(413, { message: '请求内容过长' }); },
});

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function input(c: ApiContext) {
  check(c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() === 'application/json', 415, '需要 JSON 格式');
  const data = await c.req.json<unknown>().catch(() => null);
  check(isRecord(data));
  return data;
}

export async function requestPolicy(c: ApiContext, next: Next) {
  const origin = c.req.header('Origin');
  const url = new URL(c.req.url);
  c.set('url', url);
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Vary', 'Origin');
  if (origin && origin !== url.origin) {
    const privateRoute = /^\/api\/(admin|session)(\/|$)/.test(c.req.path);
    check(origin !== 'null' && origin === c.env.SITE_ORIGIN && !privateRoute, 403, '来源未获授权');
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Allow-Credentials', 'true');
  }
  if (c.req.method === 'OPTIONS') {
    c.header('Access-Control-Allow-Headers', 'Content-Type');
    c.header('Access-Control-Allow-Methods', 'GET, HEAD, POST, PATCH, OPTIONS');
    return c.body(null, 204);
  }
  if (!['GET', 'HEAD'].includes(c.req.method)) check(origin, 403, '缺少请求来源');
  return next();
}
