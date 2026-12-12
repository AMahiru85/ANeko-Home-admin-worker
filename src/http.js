import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';

export function check(condition, status = 400, message = '请检查输入内容') {
  if (!condition) throw new HTTPException(status, { message });
}

export function text(value, length, optional = false) {
  check(typeof value === 'string' && value.length <= length && (optional || value.trim()));
  return value.trim();
}

export function flag(value) {
  check(typeof value === 'boolean');
  return Number(value);
}

const limit = bodyLimit({ maxSize: 1024 * 1024, onError: () => check(false, 413, '请求内容过长') });

export async function input(c) {
  check(c.req.header('Content-Type')?.split(';')[0] === 'application/json', 415, '需要 JSON 格式');
  await limit(c, async () => {});
  const data = await c.req.json().catch(() => null);
  check(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}

export async function requestPolicy(c, next) {
  const origin = c.req.header('Origin');
  const same = new URL(c.req.url).origin;
  const frontend = origin && origin === c.env.SITE_ORIGIN && origin !== 'null';
  const privateRoute = /^\/api\/(admin|session)(\/|$)/.test(c.req.path);
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Vary', 'Origin');
  if (origin && origin !== same) {
    check(frontend && !privateRoute, 403, '来源未获授权');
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
