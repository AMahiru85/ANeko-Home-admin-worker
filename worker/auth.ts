import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { verifyWithJwks } from 'hono/jwt';
import type { Next } from 'hono';
import { check, input, isRecord, text, type ApiContext, type Bindings } from './http.ts';
import { ensureStorage } from './storage.ts';

const lifetime = 12 * 60 * 60;
const minKeyLength = 8;
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
const encode = new TextEncoder();

function accessConfig(env: Bindings) {
  const team = env.ACCESS_TEAM?.trim().toLowerCase().match(/^(?:https:\/\/)?([a-z0-9][a-z0-9-]{0,62})(?:\.cloudflareaccess\.com)?\/?$/)?.[1];
  const aud = env.ACCESS_AUD?.trim();
  if (team && aud) return { iss: `https://${team}.cloudflareaccess.com`, aud };
}

async function hash(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', encode.encode(value));
  return new Uint8Array(bytes);
}

async function digest(c: ApiContext, token: string) {
  // Preserve key sessions and invalidate Access sessions when the trusted app changes.
  let scope = c.env.ADMIN;
  if (token.startsWith('access.')) {
    const config = accessConfig(c.env);
    if (!config) return null;
    scope = JSON.stringify([scope, config.iss, config.aud]);
  } else if (!scope || scope.length < minKeyLength) return null;
  return btoa(String.fromCharCode(...await hash(`${scope}:${token}`)));
}

function cookieName(c: ApiContext) {
  const url = c.get('url');
  if (url.protocol === 'https:') return '__Host-aneko';
  check(loopback.has(url.hostname), 403, '请使用 HTTPS');
  return 'aneko-local';
}

async function createSession(c: ApiContext, accessExpiry?: number) {
  const name = cookieName(c);
  const DB = c.get('db');
  await ensureStorage(DB);
  const now = Math.floor(Date.now() / 1000);
  const expires = Math.min(now + lifetime, accessExpiry ?? Infinity);
  check(expires > now, 401, '登录已过期');
  const token = (accessExpiry ? 'access.' : '') + crypto.randomUUID() + crypto.randomUUID();
  const id = await digest(c, token);
  check(id, 401, '请先登录');
  await DB.batch([
    DB.prepare('DELETE FROM sessions WHERE expires <= unixepoch()'),
    DB.prepare('INSERT INTO sessions VALUES (?, ?)').bind(id, expires),
  ]);
  setCookie(c, name, token, { path: '/', maxAge: expires - now, httpOnly: true, sameSite: 'Strict', secure: name.startsWith('__Host-') });
}

function turnstileConfig(c: ApiContext) {
  const siteKey = c.env.TURNSTILE_SITE_KEY?.trim();
  const secret = c.env.TURNSTILE_SECRET_KEY?.trim();
  // Keep local development offline unless a widget is explicitly configured.
  if (!siteKey && !secret && loopback.has(c.get('url').hostname)) return null;
  check(siteKey && secret, 503, '管理密钥登录需要配置 Turnstile');
  return { siteKey, secret };
}

export function loginChallenge(c: ApiContext) {
  return c.json({ siteKey: turnstileConfig(c)?.siteKey ?? null });
}

async function verifyTurnstile(c: ApiContext, token: unknown) {
  const config = turnstileConfig(c);
  if (!config) return;
  check(typeof token === 'string' && token.length <= 2048 && token.trim(), 400, '请先完成人机验证');
  const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: config.secret, response: token, remoteip: c.req.header('CF-Connecting-IP') }),
  }).then(response => response.ok ? response.json<unknown>() : null).catch(() => null);
  check(isRecord(result) && typeof result.success === 'boolean', 503, '人机验证服务暂不可用，请重试');
  check(result.success && result.hostname === c.get('url').hostname && result.action === 'admin_login',
    403, '人机验证未通过或已过期，请重试');
}

export async function login(c: ApiContext) {
  const { ADMIN } = c.env;
  check(ADMIN && ADMIN.length >= minKeyLength, 503, '尚未配置管理员密钥');
  const data = await input(c);
  await verifyTurnstile(c, data.turnstileToken);
  const key = text(data.key, 256);
  const expected = await hash(ADMIN);
  const supplied = await hash(key);
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= expected[i] ^ supplied[i];
  check(different === 0, 401, '管理密钥不正确');
  await createSession(c);
  return c.body(null, 204);
}

export function beginAccess(c: ApiContext) {
  check(accessConfig(c.env), 503, '尚未启用 Cloudflare Access');
  const state = crypto.randomUUID();
  const name = `${cookieName(c)}-access`;
  // The browser returns from the identity provider in a top-level navigation.
  setCookie(c, name, state, { path: '/', maxAge: 600, httpOnly: true, sameSite: 'Lax', secure: name.startsWith('__Host-') });
  return c.json({ state });
}

export async function finishAccess(c: ApiContext) {
  const name = `${cookieName(c)}-access`;
  const state = getCookie(c, name);
  const failed = () => c.redirect('/admin/#access-error', 303);
  if (c.req.method !== 'GET' || !state || state !== c.req.query('state')) return failed();
  deleteCookie(c, name, { path: '/', secure: name.startsWith('__Host-') });
  const config = accessConfig(c.env);
  const assertion = c.req.header('Cf-Access-Jwt-Assertion');
  if (!config || !assertion) return failed();

  const claims = await verifyWithJwks(assertion, {
    jwks_uri: `${config.iss}/cdn-cgi/access/certs`, allowedAlgorithms: ['RS256'], verification: config,
  }, { redirect: 'error' }).catch(() => null);
  if (claims?.type !== 'app' || typeof claims.email !== 'string' || !claims.email.trim()
    || typeof claims.sub !== 'string' || !claims.sub || !Number.isSafeInteger(claims.exp) || !claims.exp) return failed();
  await createSession(c, claims.exp);
  return c.redirect('/admin/', 303);
}

export async function findSession(c: ApiContext) {
  const token = getCookie(c, cookieName(c));
  const id = token && await digest(c, token);
  if (!id) return null;
  return c.get('db').prepare('SELECT digest FROM sessions WHERE digest = ? AND expires > unixepoch()')
    .bind(id).first<string>('digest');
}

export async function requireAdmin(c: ApiContext, next: Next) {
  const id = await findSession(c);
  check(id, 401, '请先登录');
  c.set('session', id);
  return next();
}

export async function logout(c: ApiContext) {
  await c.get('db').prepare('DELETE FROM sessions WHERE digest = ?').bind(c.get('session')).run();
  const name = cookieName(c);
  deleteCookie(c, name, { path: '/', secure: name.startsWith('__Host-') });
  return c.body(null, 204);
}
