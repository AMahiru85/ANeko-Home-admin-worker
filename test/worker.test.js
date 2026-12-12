import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../src/index.js';

const origin = 'https://admin.example.org';
const frontend = 'https://www.example.org';
const key = randomBytes(32).toString('hex');
let proxy, env, cookie;

function call(path, method = 'GET', data, headers = {}, bindings = env) {
  const options = { method, headers: { Origin: origin, ...headers } };
  if (data instanceof Uint8Array) {
    options.headers['Content-Length'] = String(data.length);
    options.body = data;
  } else if (data) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  return worker.fetch(new Request(new URL(path, `${origin}/api/`), options), bindings);
}
const admin = (path, method, data, headers) => call(path, method, data, { cookie, ...headers });
const upload = (meta, file) => admin('admin/files', 'POST', file, { 'X-File-Meta': encodeURIComponent(JSON.stringify(meta)) });

before(async () => {
  proxy = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [] });
  const bucket = proxy.env.BUCKET;
  // Node streams lose their length across the Wrangler proxy, unlike native Worker requests.
  const BUCKET = {
    put: async (name, bytes) => bucket.put(name, bytes instanceof ReadableStream ? await new Response(bytes).arrayBuffer() : bytes),
    get: (...args) => bucket.get(...args),
    delete: name => bucket.delete(name),
  };
  env = { DB: proxy.env.DB, BUCKET, ADMIN_KEY: key, SITE_ORIGIN: frontend, MAIL_TO: 'me@example.org' };
  for (const name of (await readdir('migrations')).filter(s => s.endsWith('.sql')).sort()) {
    const sql = await readFile(`migrations/${name}`, 'utf8');
    await env.DB.exec(sql.replace(/^--.*$/gm, '').replace(/\s+/g, ' ').replaceAll(';', ';\n').trim());
  }
  const response = await call('session', 'POST', { key });
  assert.equal(response.status, 204);
  cookie = response.headers.get('set-cookie').split(';')[0];
});
after(async () => { await proxy?.dispose(); });

test('anonymous, allowed origins and session lifetime', async () => {
  assert.equal((await call('admin/summary')).status, 401);
  assert.equal((await call('mail/messages')).status, 401);
  assert.equal((await call('session', 'POST', { key }, {}, { ...env, ADMIN_KEY: '' })).status, 503);
  assert.equal((await call('session', 'POST', { key: 'invalid' })).status, 401);
  assert.equal((await call('posts', 'GET', null, { Origin: 'https://other.example.org' })).status, 403);
  assert.equal((await admin('admin/posts', 'GET', null, { Origin: frontend })).status, 403);
  const preflight = await call('mail/messages', 'OPTIONS', null, { Origin: frontend });
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), frontend);
  assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true');
  const session = await call('session', 'POST', { key });
  assert.match(session.headers.get('set-cookie'), /HttpOnly/i);
  const headers = { cookie: session.headers.get('set-cookie').split(';')[0] };
  assert.equal((await call('session', 'DELETE', null, headers)).status, 204);
  assert.equal((await call('admin/summary', 'GET', null, headers)).status, 401);
});

test('bilingual blog: draft, publish, withdraw and delete', async () => {
  const post = { slug: 'paper', title: '纸', body: '第一段\n\n第二段', category: '随笔', date: '2026-12-12',
    published: false, title_en: 'Paper', body_en: 'One.\n\nTwo.', category_en: 'Notes' };
  const { id } = await (await admin('admin/posts', 'POST', post)).json();
  const path = `admin/posts/${id}`;
  assert.equal((await admin('admin/posts', 'POST', post)).status, 409);
  assert.deepEqual(await (await call('posts')).json(), []);
  assert.equal((await call('posts/paper')).status, 404);
  assert.equal((await admin(path, 'PUT', { ...post, published: true })).status, 200);
  assert.deepEqual(await (await call('posts?lang=en')).json(), [{ slug: 'paper', title: 'Paper', date: post.date, category: 'Notes', minutes: 1 }]);
  assert.deepEqual((await (await call('posts/paper?lang=zh-CN')).json()).paragraphs, ['第一段', '第二段']);
  assert.equal((await admin(path, 'PUT', post)).status, 200);
  assert.equal((await call('posts/paper')).status, 404);
  assert.equal((await admin(path, 'DELETE')).status, 204);
  assert.equal((await admin(path)).status, 404);
});

test('image bytes determine dimensions; private photos cannot be read via public URLs', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2xoAAAAASUVORK5CYII=', 'base64');
  const data = { name: '像素', kind: 'gallery', folder: '小图', name_en: 'Pixel', folder_en: 'Tiny' };
  assert.equal((await upload(data, Buffer.from('plain text'))).status, 415);
  assert.equal((await proxy.env.BUCKET.list({ prefix: 'files/' })).objects.length, 0);
  const { id } = await (await upload(data, png)).json();
  const path = `admin/files/${id}`;
  assert.equal((await call(`files/${id}?preview=1`)).status, 404);
  assert.equal((await admin(path + '?preview=1')).headers.get('Content-Type'), 'image/png');
  assert.equal((await admin(path, 'PUT', { ...data, published: true })).status, 204);
  const [item] = await (await call('gallery?lang=en')).json();
  assert.deepEqual(item, { title: 'Pixel', collection: 'Tiny', src: `${origin}/api/files/${id}?preview=1`, width: 1, height: 1 });
  assert.deepEqual(Buffer.from(await (await call(item.src)).arrayBuffer()), png);
  await admin(path, 'PUT', data);
  assert.equal((await call(item.src)).status, 404);
  assert.equal((await admin(path, 'DELETE')).status, 204);
  assert.equal(await proxy.env.BUCKET.head(`files/${id}`), null);
});

test('drive names, root folders and attachment downloads', async () => {
  const data = { name: '笔记.txt', kind: 'drive', folder: '随笔', published: true };
  const content = Buffer.from('a short note');
  const { id } = await (await upload(data, content)).json();
  const drive = await (await call('drive')).json();
  assert.equal(drive.folders[0].name, data.folder);
  const [file] = drive.folders[0].files;
  assert.equal(file.bytes, content.length);
  assert.equal(file.preview, undefined);
  const download = await call(file.url);
  assert.match(download.headers.get('Content-Disposition'), /^attachment;/);
  assert.equal(await download.text(), content.toString());
  await admin(`admin/files/${id}`, 'PUT', { ...data, folder: '' });
  assert.deepEqual((await (await call('drive')).json()).files, [file]);
  await admin(`admin/files/${id}`, 'DELETE');
  assert.equal((await call(file.url)).status, 404);
});

test('private inbox: receive, archive, draft and optional sending binding', async () => {
  const raw = 'From: Lin <lin@example.org>\r\nSubject: Notes\r\n\r\nHello';
  await worker.email({ from: 'lin@example.org', to: env.MAIL_TO, raw, rawSize: raw.length }, env);
  const messages = () => admin('mail/messages', 'GET', null, { Origin: frontend }).then(r => r.json());
  const [message] = await messages();
  const path = `mail/messages/${message.id}`;
  assert.equal(message.unread, true);
  assert.equal((await call(`admin/original/${message.id}`)).status, 401);
  assert.equal(await (await admin(`admin/original/${message.id}`)).text(), raw);
  assert.equal((await call(`files/${message.id}`)).status, 404);
  assert.equal((await admin(path, 'PATCH', { body: 'change' })).status, 400);
  const patch = { draft: 'Thanks!', starred: true, unread: false, folder: 'archive' };
  assert.equal((await admin(path, 'PATCH', patch, { Origin: frontend })).status, 204);
  assert.equal((await admin(path + '/reply', 'POST', { text: patch.draft })).status, 503);
  assert.deepEqual((await messages())[0], { ...message, ...patch });
  let sent;
  const email = { ...env, MAIL_FROM: env.MAIL_TO, EMAIL: { async send(data) { sent = data; } } };
  const response = await call(path + '/reply', 'POST', { text: patch.draft }, { cookie }, email);
  assert.equal(response.status, 204);
  assert.equal(sent.to, 'lin@example.org');
  assert.equal((await messages())[0].draft, '');
});
