import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Next } from 'hono';
import { check, input, text, type ApiContext } from './http.ts';
import { ensureStorage } from './storage.ts';

const lifetime = 12 * 60 * 60;
const minKeyLength = 8;
const encode = new TextEncoder();

async function hash(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', encode.encode(value));
  return new Uint8Array(bytes);
}

async function digest(c: ApiContext, token: string) {
  // Rotating ADMIN also revokes existing sessions.
  return btoa(String.fromCharCode(...await hash(`${c.env.ADMIN}:${token}`)));
}

function cookieName(c: ApiContext) {
  const url = c.get('url');
  if (url.protocol === 'https:') return '__Host-aneko';
  check(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 403, '请使用 HTTPS');
  return 'aneko-local';
}

export async function login(c: ApiContext) {
  const { ADMIN } = c.env;
  const DB = c.get('db');
  check(ADMIN && ADMIN.length >= minKeyLength, 503, '尚未配置管理员密钥');
  const name = cookieName(c);
  const key = text((await input(c)).key, 256);
  const expected = await hash(ADMIN);
  const supplied = await hash(key);
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= expected[i] ^ supplied[i];
  check(different === 0, 401, '管理密钥不正确');
  await ensureStorage(DB);
  const token = crypto.randomUUID() + crypto.randomUUID();
  await DB.batch([
    DB.prepare('DELETE FROM sessions WHERE expires <= unixepoch()'),
    DB.prepare('INSERT INTO sessions VALUES (?, unixepoch() + ?)').bind(await digest(c, token), lifetime),
  ]);
  setCookie(c, name, token, { path: '/', maxAge: lifetime, httpOnly: true, sameSite: 'Strict', secure: name.startsWith('__Host-') });
  return c.body(null, 204);
}

export async function requireAdmin(c: ApiContext, next: Next) {
  const token = getCookie(c, cookieName(c));
  check(c.env.ADMIN && c.env.ADMIN.length >= minKeyLength && token, 401, '请先登录');
  const id = await digest(c, token);
  const valid = await c.get('db').prepare('SELECT 1 FROM sessions WHERE digest = ? AND expires > unixepoch()').bind(id).first();
  check(valid, 401, '登录已过期');
  c.set('session', id);
  return next();
}

export async function logout(c: ApiContext) {
  await c.get('db').prepare('DELETE FROM sessions WHERE digest = ?').bind(c.get('session')).run();
  const name = cookieName(c);
  deleteCookie(c, name, { path: '/', secure: name.startsWith('__Host-') });
  return c.body(null, 204);
}
