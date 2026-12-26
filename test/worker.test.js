import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { sign } from 'hono/jwt';
import { getPlatformProxy, unstable_readConfig } from 'wrangler';
import { MAX_DRIVE_BYTES, PART_BYTES, SMALL_PART_BYTES } from '../src/lib/types.ts';

// Match Wrangler's SQL text modules when running the Worker directly in Node.
const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.sql')) return next(url, context);
    const sql = readFileSync(new URL(url), 'utf8');
    return { format: 'module', source: `export default ${JSON.stringify(sql)}`, shortCircuit: true };
  },
});
const { default: worker } = await import('../worker/index.ts');
hooks.deregister();

// Unrelated storage tests run offline. Authentication tests also use a non-loopback origin.
const origin = 'https://localhost';
const deployed = 'https://admin.example.org';
const turnstile = { TURNSTILE_SITE_KEY: 'test-site', TURNSTILE_SECRET_KEY: 'test-secret' };
const verified = { success: true, hostname: new URL(deployed).hostname, action: 'admin_login' };
const frontend = 'https://www.example.org';
const key = randomBytes(32).toString('hex');
const storage = { configPath: 'wrangler.storage.jsonc', persist: false, remoteBindings: false, envFiles: [] };
let proxy, env, cookie;

function call(path, method = 'GET', data, headers = {}, bindings = env) {
  const url = new URL(path, `${origin}/api/`);
  const options = { method, headers: { Origin: url.origin, ...headers } };
  if (data instanceof Uint8Array) {
    options.headers['Content-Length'] = String(data.length);
    options.body = data;
  } else if (data) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  return worker.fetch(new Request(url, options), bindings);
}
const admin = (path, method, data, headers) => call(path, method, data, { cookie, ...headers });
const upload = (meta, file) => admin('admin/files', 'POST', file, { 'X-File-Meta': encodeURIComponent(JSON.stringify(meta)) });

before(async () => {
  proxy = await getPlatformProxy(storage);
  const bucket = proxy.env.BUCKET;
  // Node streams lose their length across the Wrangler proxy, unlike native Worker requests.
  const BUCKET = {
    put: async (name, bytes) => bucket.put(name, bytes instanceof ReadableStream ? await new Response(bytes).arrayBuffer() : bytes),
    head: name => bucket.head(name),
    createMultipartUpload: name => bucket.createMultipartUpload(name),
    resumeMultipartUpload(name, id) {
      const upload = bucket.resumeMultipartUpload(name, id);
      return {
        uploadPart: async (part, stream) => upload.uploadPart(part, await new Response(stream).arrayBuffer()),
        complete: parts => upload.complete(parts),
        abort: () => upload.abort(),
      };
    },
    get: (...args) => bucket.get(...args),
    delete: name => bucket.delete(name),
  };
  env = { DB: proxy.env.DB, BUCKET, ADMIN: key, SITE_ORIGIN: frontend, MAIL_TO: 'me@example.org' };
  // A direct login must work even if the admin page hasn't been opened yet.
  const response = await call('session', 'POST', { key });
  assert.equal(response.status, 204);
  cookie = response.headers.get('set-cookie').split(';')[0];
});
after(async () => { await proxy?.dispose(); });

test('both Workers configurations support redirect: error for Turnstile and Access', () => {
  // Node's mocked fetch accepts this option even when workerd would reject it.
  for (const config of ['wrangler.jsonc', storage.configPath]) {
    const { compatibility_date: date, compatibility_flags: flags } = unstable_readConfig({ config }, { hideWarnings: true });
    assert.ok(!flags.includes('no_fetch_redirect_error') && (date >= '2026-12-22' || flags.includes('fetch_redirect_error')), config);
  }
});

test('Turnstile settings are private, same-origin and required on a deployed hostname', async () => {
  const path = `${deployed}/api/session/turnstile`;
  const configured = { ...env, ...turnstile };
  const response = await call(path, 'GET', null, {}, configured);
  assert.deepEqual(await response.json(), { siteKey: turnstile.TURNSTILE_SITE_KEY });
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal((await call(path, 'GET', null, { Origin: frontend }, configured)).status, 403);
  assert.equal((await call(path)).status, 503);
  assert.equal((await call(path, 'GET', null, {}, { ...configured, TURNSTILE_SECRET_KEY: '' })).status, 503);
  assert.equal((await call(path, 'GET', null, {}, { ...configured, TURNSTILE_SITE_KEY: ' ' })).status, 503);
  assert.deepEqual(await (await call('session/turnstile')).json(), { siteKey: null });
  assert.equal((await call('session/turnstile', 'GET', null, {}, { ...env, TURNSTILE_SITE_KEY: 'site' })).status, 503);
  assert.equal((await call('session', 'POST', { key }, {}, configured)).status, 400);
});

test('Siteverify receives only the challenge data and its successful response permits a session', async t => {
  const verify = t.mock.method(globalThis, 'fetch', async () => Response.json(verified));
  const remoteip = '192.0.2.1';
  const data = { key, turnstileToken: 'test-token' };
  const response = await call(`${deployed}/api/session`, 'POST', data, { 'CF-Connecting-IP': remoteip }, { ...env, ...turnstile });
  assert.equal(response.status, 204);
  assert.match(response.headers.get('set-cookie'), /^__Host-aneko=/);
  assert.equal(verify.mock.callCount(), 1);
  const [url, init] = verify.mock.calls[0].arguments;
  assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(JSON.parse(init.body), { secret: turnstile.TURNSTILE_SECRET_KEY, response: data.turnstileToken, remoteip });
});

test('the Worker checks the Turnstile proof before comparing the admin key', async t => {
  const verify = t.mock.method(globalThis, 'fetch', async () => Response.json(verified));
  const data = { key: 'incorrect', turnstileToken: 'test-token' };
  const submit = () => call(`${deployed}/api/session`, 'POST', data, {}, { ...env, ...turnstile });
  verify.mock.mockImplementationOnce(async () => Response.json({ success: false }));
  assert.equal((await submit()).status, 403);
  const rejected = await submit();
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.has('set-cookie'), false);
  assert.equal(verify.mock.callCount(), 2);
});

test('key authentication requires a configured, valid Turnstile result for this host and action', async t => {
  const verify = t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false }));
  const configured = { ...env, ...turnstile };
  async function denied(status, token, bindings = configured) {
    const response = await call(`${deployed}/api/session`, 'POST', { key, turnstileToken: token }, {}, bindings);
    assert.equal(response.status, status);
    assert.equal(response.headers.has('set-cookie'), false);
  }
  await denied(503, undefined, env);
  await denied(503, undefined, { ...configured, TURNSTILE_SITE_KEY: '' });
  await denied(503, undefined, { ...configured, TURNSTILE_SECRET_KEY: '' });
  for (const token of [undefined, null, 12, {}, '', '  ', 'x'.repeat(2049)]) await denied(400, token);
  assert.equal(verify.mock.callCount(), 0);
  for (const result of [{ success: false, 'error-codes': ['timeout-or-duplicate'] }, { ...verified, hostname: 'other.example.org' },
    { ...verified, action: 'other' }, { success: true }]) {
    verify.mock.mockImplementationOnce(async () => Response.json(result));
    await denied(403, 'test-token');
  }
  for (const failure of [() => Response.json({ success: 'yes' }), () => new Response(null, { status: 502 }),
    () => new Response('not JSON'), () => { throw new Error('offline'); }]) {
    verify.mock.mockImplementationOnce(async () => failure());
    await denied(503, 'test-token');
  }
});

test('fresh deployment serves health and reports missing D1 before login', async () => {
  const unbound = {};
  const health = await call('health', 'GET', null, {}, unbound);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  for (const [path, method] of [['admin/summary'], ['posts'], ['session'], ['session', 'POST']]) {
    const response = await call(path, method, null, {}, unbound);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /D1.*DB/);
  }
});

test('concurrent first admin visits initialize D1 without granting access', async t => {
  const empty = await getPlatformProxy(storage);
  t.after(() => empty.dispose());
  let checks = 0;
  const DB = {
    prepare(sql) {
      if (sql.includes('FROM sqlite_schema')) checks++;
      return empty.env.DB.prepare(sql);
    },
    batch: statements => empty.env.DB.batch(statements),
  };
  const bindings = { ADMIN: key, DB };
  const visit = () => call('session', 'GET', null, {}, bindings);
  assert.equal((await call('health', 'GET', null, {}, bindings)).status, 200);
  assert.equal((await call('session', 'POST', { key: 'wrong' }, {}, bindings)).status, 401);
  const posts = () => call('posts', 'GET', null, {}, bindings);
  assert.equal((await posts()).status, 503);
  const visits = await Promise.all([visit(), visit()]);
  for (const response of visits) {
    assert.equal(response.status, 200);
    assert.equal(await response.json(), null);
  }
  assert.equal((await call('admin/summary', 'GET', null, {}, bindings)).status, 401);
  assert.equal(checks, 1, 'concurrent and subsequent visits share a single schema check');
  const { results } = await bindings.DB.prepare(`SELECT name FROM sqlite_schema
    WHERE name NOT GLOB '_*' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
  assert.deepEqual(results.map(row => row.name), [
    'drive_parts', 'drive_upload_sizes', 'drive_uploads', 'files', 'files_by_kind', 'messages', 'messages_by_date', 'posts', 'posts_by_date', 'sessions',
  ]);
  assert.deepEqual(await (await posts()).json(), []);
  const session = await call('session', 'POST', { key }, {}, bindings);
  assert.equal(session.status, 204);
  const headers = { cookie: session.headers.get('set-cookie').split(';')[0] };
  const summary = await call('admin/summary', 'GET', null, headers, bindings);
  assert.deepEqual((await summary.json()).counts, { blog: 0, gallery: 0, drive: 0, mail: 0 });
});

test('initialization can retry and fill missing tables without overwriting existing records', async t => {
  const partial = await getPlatformProxy(storage);
  t.after(() => partial.dispose());
  const db = partial.env.DB;
  await db.prepare('CREATE TABLE sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT').run();
  await db.prepare("INSERT INTO sessions VALUES ('existing', 123)").run();
  let batches = 0;
  const DB = {
    prepare: sql => db.prepare(sql),
    batch(statements) {
      if (++batches === 1) throw new Error('temporary SQL error');
      return db.batch(statements);
    },
  };
  const visit = binding => call('session', 'GET', null, {}, { DB: binding });
  t.mock.method(console, 'error', () => {});
  for (const failed of await Promise.all([visit(DB), visit(DB)])) {
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error, /^D1 自动初始化失败/);
  }
  assert.equal((await visit(DB)).status, 200);
  assert.equal((await visit({ ...DB })).status, 200);
  assert.equal(batches, 2);
  assert.equal(await db.prepare("SELECT expires FROM sessions WHERE digest = 'existing'").first('expires'), 123);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM posts').first('n'), 0);
});

test('D1 alone supports login and posts; missing R2 blocks file changes and incoming mail', async () => {
  const dbOnly = { ...env, BUCKET: undefined };
  assert.equal((await call('session', 'POST', { key }, {}, dbOnly)).status, 204);
  assert.equal((await call('admin/posts', 'GET', null, { cookie }, dbOnly)).status, 200);
  const failed = await call('admin/files', 'POST', Buffer.from('file'), { cookie }, dbOnly);
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).error, /R2.*BUCKET/);
  const { id } = await (await upload({ kind: 'drive', name: 'file', published: true }, Buffer.from('file'))).json();
  assert.equal((await call(`admin/files/${id}`, 'DELETE', null, { cookie }, dbOnly)).status, 503);
  assert.equal((await call(`files/${id}`, 'GET', null, {}, dbOnly)).status, 503);
  assert.equal((await call(`files/${id}`)).status, 200);
  await admin(`admin/files/${id}`, 'DELETE');
  for (const bindings of [dbOnly, { ...env, DB: undefined }]) {
    let reason;
    await worker.email({ to: env.MAIL_TO, rawSize: 20, setReject: message => { reason = message; } }, bindings);
    assert.match(reason, /storage unavailable/);
  }
});

test('same-origin admin and mailbox share a session without SITE_ORIGIN', async () => {
  const local = { ...env, SITE_ORIGIN: undefined };
  const login = await call('session', 'POST', { key }, {}, local);
  assert.equal(login.status, 204);
  const session = login.headers.get('set-cookie');
  assert.match(session, /Path=\/;/i);
  const headers = { cookie: session.split(';')[0] };
  for (const path of ['admin/summary', 'mail/messages']) {
    assert.equal((await call(path, 'GET', null, headers, local)).status, 200);
  }
  assert.equal((await call('session', 'POST', { key }, { Origin: frontend }, local)).status, 403);
  assert.equal((await call('session', 'DELETE', null, headers, local)).status, 204);
});

test('session probe is private and returns the summary only for a valid session', async () => {
  const probe = await admin('session');
  assert.equal(probe.status, 200);
  assert.match(probe.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await probe.json(), await (await admin('admin/summary')).json());
  assert.equal((await admin('session', 'GET', null, { Origin: frontend })).status, 403);
  const rotated = await call('session', 'GET', null, { cookie }, { ...env, ADMIN: undefined });
  assert.equal(rotated.status, 200);
  assert.equal(await rotated.json(), null);
});

test('session lookup errors are not mistaken for anonymous visits', async t => {
  t.mock.method(console, 'error', () => {});
  const DB = {
    prepare(sql) {
      if (sql.includes('FROM sessions')) throw new Error('database unavailable');
      return env.DB.prepare(sql);
    },
  };
  const response = await call('session', 'GET', null, { cookie }, { ...env, DB });
  assert.equal(response.status, 500);
});

test('anonymous, allowed origins and session lifetime', async () => {
  assert.equal((await call('admin/summary')).status, 401);
  assert.equal((await call('mail/messages')).status, 401);
  assert.equal((await call('session', 'POST', { key }, {}, { ...env, ADMIN: '' })).status, 503);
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
  const revoked = await call('session', 'GET', null, headers);
  assert.equal(revoked.status, 200);
  assert.equal(await revoked.json(), null);
  assert.equal((await call('admin/summary', 'GET', null, headers)).status, 401);
});

test('ADMIN requires at least 8 characters for login and authenticated requests', async () => {
  const short = key.slice(0, 7);
  assert.equal((await call('session', 'POST', { key: short }, {}, { ...env, ADMIN: short })).status, 503);
  const bindings = { ...env, ADMIN: key.slice(0, 8) };
  const session = await call('session', 'POST', { key: bindings.ADMIN }, {}, bindings);
  assert.equal(session.status, 204);
  const headers = { cookie: session.headers.get('set-cookie').split(';')[0] };
  assert.equal((await call('admin/summary', 'GET', null, headers, bindings)).status, 200);
});

test('Access is opt-in and its login flow must start on the admin origin', async () => {
  const start = (bindings, headers) => call('session/access', 'POST', null, headers, bindings);
  const configured = { ...env, ACCESS_TEAM: 'aneko', ACCESS_AUD: 'admin' };
  for (const bindings of [env, { ...configured, ACCESS_AUD: '' }, { ...configured, ACCESS_TEAM: 'invalid.example.org' }]) {
    const response = await start(bindings);
    assert.equal(response.status, 503);
    assert.equal(response.headers.has('set-cookie'), false);
  }
  assert.equal((await start(configured, { Origin: frontend })).status, 403);
  assert.equal((await call('admin/summary', 'GET', null, { cookie }, configured)).status, 200);
});

test('Access validates the signed application identity and shares a time-limited admin session with mail', async t => {
  const iss = 'https://aneko.cloudflareaccess.com';
  const bindings = { DB: env.DB, ACCESS_TEAM: `${iss}/`, ACCESS_AUD: 'admin' };
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = key => ({ ...key.export({ format: 'jwk' }), alg: 'RS256', kid: 'test' });
  const certs = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, `${iss}/cdn-cgi/access/certs`);
    assert.equal(init.redirect, 'error');
    return Response.json({ keys: [jwk(publicKey)] });
  });
  const now = Math.floor(Date.now() / 1000);
  const identity = { iss, aud: ['admin'], type: 'app', sub: 'user', email: 'owner@example.org', exp: now + 600 };
  async function callback(claims, validState = true) {
    const start = await call(`${deployed}/api/session/access`, 'POST', null, {}, bindings);
    assert.equal(start.status, 200);
    const challenge = start.headers.get('set-cookie');
    assert.match(challenge, /HttpOnly.*Secure.*SameSite=Lax/i);
    const { state } = await start.json();
    const headers = { cookie: challenge.split(';')[0] };
    if (claims) headers['Cf-Access-Jwt-Assertion'] = await sign({ ...identity, ...claims }, jwk(privateKey));
    return call(`${deployed}/api/session/access/callback?state=${validState ? state : ''}`, 'GET', null, headers, bindings);
  }
  const failed = response => {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/admin/#access-error');
    assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /__Host-aneko=/);
  };
  failed(await callback({}, false));
  failed(await callback(null));
  assert.equal(certs.mock.callCount(), 0);
  for (const claims of [{ aud: ['other'] }, { iss: 'https://other.cloudflareaccess.com' }, { exp: now - 1 },
    { exp: undefined }, { nbf: now + 600 }, { type: 'org' }, { email: undefined }, { sub: '' }]) {
    failed(await callback(claims));
  }
  const response = await callback({});
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/admin/');
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.some(value => value.startsWith('__Host-aneko-access=') && value.includes('Max-Age=0')));
  const session = cookies.find(value => value.startsWith('__Host-aneko='));
  assert.match(session, /HttpOnly.*Secure.*SameSite=Strict/i);
  const lifetime = Number(session.match(/Max-Age=(\d+)/)[1]);
  assert.ok(lifetime > 0 && lifetime <= 600);
  const headers = { cookie: session.split(';')[0] };
  for (const path of ['admin/summary', 'mail/messages']) {
    assert.equal((await call(`${deployed}/api/${path}`, 'GET', null, headers, bindings)).status, 200);
  }
  assert.equal((await call(`${deployed}/api/admin/summary`, 'GET', null, headers, { ...bindings, ACCESS_AUD: 'new' })).status, 401);
  assert.equal((await call(`${deployed}/api/session`, 'DELETE', null, headers, bindings)).status, 204);
  assert.equal((await call(`${deployed}/api/admin/summary`, 'GET', null, headers, bindings)).status, 401);
});

test('JSON size limit does not apply to streamed file uploads', async () => {
  const size = 1024 * 1024 + 1;
  assert.equal((await admin('admin/posts', 'POST', { body: 'x'.repeat(size) })).status, 413);
  const response = await upload({ kind: 'drive', name: 'sample.bin' }, Buffer.alloc(size));
  assert.equal(response.status, 201);
  const { id } = await response.json();
  const [file] = await (await admin('admin/files?kind=drive')).json();
  assert.equal(file.bytes, size);
  assert.equal((await admin(`admin/files/${id}`, 'DELETE')).status, 204);
  assert.equal((await admin(`admin/files/${id}`, 'DELETE')).status, 404);
});

const uploadMeta = { kind: 'drive', bytes: PART_BYTES + 7, name: '分片.zip', folder: '大文件', published: true, fingerprint: '1'.repeat(64) };

test('only admins can manage multipart uploads, with validated drive metadata and layout', async () => {
  for (const [path, method] of [['', 'GET'], ['', 'POST'], ['/a/1', 'PUT'], ['/a/complete', 'POST'], ['/a', 'DELETE']]) {
    assert.equal((await call('admin/uploads' + path, method)).status, 401);
    assert.equal((await admin('admin/uploads' + path, method, null, { Origin: frontend })).status, 403);
  }
  const start = data => admin('admin/uploads', 'POST', { ...uploadMeta, ...data });
  for (const invalid of [{ kind: 'gallery' }, { name: '  ' }, { folder: 'a/b' }, { published: 1 },
    { fingerprint: '' }, { bytes: PART_BYTES }, { bytes: PART_BYTES + .5 }, { compact: 1 }, { compact: true, bytes: SMALL_PART_BYTES }]) {
    assert.equal((await start(invalid)).status, 400);
  }
  assert.equal((await start({ bytes: MAX_DRIVE_BYTES + 1 })).status, 413);
  assert.equal((await call('admin/uploads', 'POST', uploadMeta, { cookie }, { ...env, BUCKET: undefined })).status, 503);
  assert.deepEqual(await (await admin('admin/uploads')).json(), []);
});

test('partial uploads are resumable, private, ordered by the server, and cancellable in R2 and D1', async () => {
  const start = () => admin('admin/uploads', 'POST', uploadMeta);
  const response = await start();
  assert.equal(response.status, 201);
  const { id, parts, partSize } = await response.json();
  assert.deepEqual(parts, []);
  assert.equal(partSize, PART_BYTES);
  const path = 'admin/uploads/' + id;
  const tail = Buffer.from('partial');
  for (const part of [0, 1, 3, 1.5, 'x']) assert.equal((await admin(path + '/' + part, 'PUT', tail)).status, 400);
  assert.equal((await admin(path + '/2', 'PUT', Buffer.from('bad'))).status, 400);
  assert.equal((await admin(path + '/2', 'PUT', tail)).status, 204);
  assert.equal((await admin(path + '/2', 'PUT', tail)).status, 204);
  assert.equal((await admin(path + '/complete', 'POST')).status, 409);
  assert.deepEqual(await (await start()).json(), { id, parts: [2], partSize: PART_BYTES });
  assert.deepEqual(await (await admin('admin/uploads', 'POST', { ...uploadMeta, compact: true })).json(),
    { id, parts: [2], partSize: PART_BYTES });
  assert.equal((await admin('admin/uploads', 'POST', { ...uploadMeta, published: false })).status, 409);
  const { kind, ...fields } = uploadMeta;
  assert.deepEqual(await (await admin('admin/uploads')).json(), [{ ...fields, id, uploaded: tail.length }]);
  assert.deepEqual(await (await admin('admin/files?kind=' + kind)).json(), []);
  assert.equal((await (await admin('admin/summary')).json()).counts.drive, 0);
  assert.equal((await call('files/' + id)).status, 404);
  const uploadId = await env.DB.prepare('SELECT upload_id FROM drive_uploads WHERE id=?').bind(id).first('upload_id');
  assert.equal((await admin(path, 'DELETE')).status, 204);
  assert.equal((await admin(path, 'DELETE')).status, 204);
  assert.equal((await admin(path + '/2', 'PUT', tail)).status, 404);
  assert.equal((await admin(path + '/complete', 'POST')).status, 404);
  assert.deepEqual(await (await admin('admin/uploads')).json(), []);
  assert.equal(await env.DB.prepare('SELECT count(*) AS n FROM drive_parts WHERE upload=?').bind(id).first('n'), 0);
  const job = proxy.env.BUCKET.resumeMultipartUpload('files/' + id, uploadId);
  await assert.rejects(job.uploadPart(2, tail), /does not exist/);
});

// Produce full-size streams in bounded memory, including on CI.
function putStream(bindings, path, size, value = 0) {
  const chunk = Buffer.alloc(256 * 1024, value);
  let left = size;
  const body = new ReadableStream({
    pull(controller) {
      if (!left) return controller.close();
      const next = chunk.subarray(0, left);
      controller.enqueue(next);
      left -= next.length;
    },
  });
  return worker.fetch(new Request(origin + '/api/' + path, {
    method: 'PUT', headers: { Origin: origin, cookie, 'Content-Length': String(size) }, duplex: 'half', body,
  }), bindings);
}

test('an empty upload switches layouts in place and R2 merges the smaller parts without changing any bytes', async t => {
  const start = options => admin('admin/uploads', 'POST', { ...uploadMeta, ...options });
  const { id } = await (await start()).json();
  const path = `admin/uploads/${id}`, key = `files/${id}`;
  t.after(async () => {
    await admin(path, 'DELETE');
    await admin(`admin/files/${id}`, 'DELETE');
  });
  const r2Id = () => env.DB.prepare('SELECT upload_id FROM drive_uploads WHERE id=?').bind(id).first('upload_id');
  const old = await r2Id();
  const compact = await start({ compact: true });
  assert.equal(compact.status, 200);
  assert.deepEqual(await compact.json(), { id, parts: [], partSize: SMALL_PART_BYTES });
  assert.notEqual(await r2Id(), old);
  await assert.rejects(proxy.env.BUCKET.resumeMultipartUpload(key, old).uploadPart(2, Buffer.from('partial')), /does not exist/);
  assert.equal((await start()).status, 409, 'an older client cannot resume with the wrong layout');
  assert.equal((await admin(path + '/2', 'PUT', Buffer.from('partial'))).status, 409);

  const part = number => `${path}/${number}?partSize=${SMALL_PART_BYTES}`;
  assert.equal((await putStream(env, part(2), SMALL_PART_BYTES, 2)).status, 204);
  assert.equal((await admin(part(4), 'PUT', Buffer.alloc(7, 4))).status, 204);
  const [pending] = await (await admin('admin/uploads')).json();
  assert.equal(pending.uploaded, SMALL_PART_BYTES + 7);
  assert.deepEqual(await (await start({ compact: false })).json(), { id, parts: [2, 4], partSize: SMALL_PART_BYTES });
  assert.equal((await admin(path + '/complete', 'POST')).status, 409);
  for (const number of [1, 3]) assert.equal((await putStream(env, part(number), SMALL_PART_BYTES, number)).status, 204);
  assert.equal((await admin(path + '/complete', 'POST')).status, 201);
  assert.equal(await env.DB.prepare('SELECT count(*) AS n FROM drive_upload_sizes WHERE upload=?').bind(id).first('n'), 0);

  const expected = createHash('sha256');
  for (const number of [1, 2, 3]) {
    const chunk = Buffer.alloc(256 * 1024, number);
    for (let offset = 0; offset < SMALL_PART_BYTES; offset += chunk.length) expected.update(chunk);
  }
  expected.update(Buffer.alloc(7, 4));
  const download = await call(key);
  assert.equal(download.status, 200);
  assert.equal(Number(download.headers.get('Content-Length')), uploadMeta.bytes);
  const actual = createHash('sha256');
  for await (const chunk of download.body) actual.update(chunk);
  assert.equal(actual.digest('hex'), expected.digest('hex'));
});

test('a late response from a replaced upload cannot be recorded in the new layout', async t => {
  const start = () => admin('admin/uploads', 'POST', uploadMeta);
  const { id } = await (await start()).json();
  const path = `admin/uploads/${id}`;
  t.after(() => admin(path, 'DELETE'));
  const writing = Promise.withResolvers(), result = Promise.withResolvers();
  const bindings = { ...env, BUCKET: { ...env.BUCKET, resumeMultipartUpload: () => ({
    uploadPart() { writing.resolve(); return result.promise; },
  }) } };
  const late = call(path + '/2', 'PUT', Buffer.from('partial'), { cookie }, bindings);
  await writing.promise;
  try {
    const response = await admin('admin/uploads', 'POST', { ...uploadMeta, compact: true });
    assert.deepEqual(await response.json(), { id, parts: [], partSize: SMALL_PART_BYTES });
  } finally { result.resolve({ partNumber: 2, etag: 'discarded' }); }
  assert.equal((await late).status, 409);
  const [pending] = await (await admin('admin/uploads')).json();
  assert.equal(pending.uploaded, 0);
});

test('streamed drive parts merge in order and finalization recovers without repeating the R2 merge', async t => {
  const uploaded = [];
  let object, merges = 0, inspections = 0;
  const bindings = { ...env, BUCKET: {
    async createMultipartUpload() { return { uploadId: 'server-only' }; },
    resumeMultipartUpload(key, id) {
      assert.equal(key, 'files/' + fileId);
      assert.equal(id, 'server-only');
      return {
        async uploadPart(number, stream) {
          assert.ok(stream instanceof ReadableStream);
          let bytes = 0;
          for await (const chunk of stream) bytes += chunk.length;
          uploaded.push([number, bytes]);
          return { partNumber: number, etag: 'r2-' + number };
        },
        async complete(parts) {
          merges++;
          assert.deepEqual(parts, [{ partNumber: 1, etag: 'r2-1' }, { partNumber: 2, etag: 'r2-2' }]);
          return object = { size: uploadMeta.bytes };
        },
      };
    },
    async head() { return object; },
    async get(key, options) {
      assert.equal(key, 'files/' + fileId);
      assert.equal(options.range.length, 262144);
      if (!inspections++) return null;
      return new Response('archive');
    },
  } };
  const start = await call('admin/uploads', 'POST', uploadMeta, { cookie }, bindings);
  const { id: fileId } = await start.json();
  const path = 'admin/uploads/' + fileId;
  t.after(() => admin('admin/files/' + fileId, 'DELETE'));
  assert.equal((await putStream(bindings, path + '/1', PART_BYTES + 1)).status, 413);
  assert.equal((await putStream(bindings, path + '/2', 7)).status, 204);
  assert.equal((await putStream(bindings, path + '/1', PART_BYTES)).status, 204);
  assert.deepEqual(uploaded, [[2, 7], [1, PART_BYTES]]);
  const finish = () => call(path + '/complete', 'POST', null, { cookie }, bindings);
  assert.equal((await finish()).status, 502);
  assert.equal((await admin(path, 'DELETE')).status, 409);
  assert.deepEqual(await (await admin('admin/files?kind=drive')).json(), []);
  assert.equal((await finish()).status, 201);
  assert.equal((await finish()).status, 200);
  assert.equal(merges, 1);
  assert.deepEqual(await (await admin('admin/uploads')).json(), []);
  assert.equal(await env.DB.prepare('SELECT count(*) AS n FROM drive_parts').first('n'), 0);
  const files = await (await admin('admin/files?kind=drive')).json();
  assert.deepEqual(files, [{ id: fileId, name: uploadMeta.name, folder: uploadMeta.folder, published: true,
    bytes: uploadMeta.bytes, width: null, height: null }]);
  assert.equal((await (await call('drive')).json()).folders[0].files[0].bytes, uploadMeta.bytes);
});

test('blog: draft, publish, withdraw and delete', async () => {
  const post = { slug: 'paper', title: '纸', body: '第一段\n\n第二段', category: '随笔', date: '2026-12-12', published: false };
  const { id } = await (await admin('admin/posts', 'POST', post)).json();
  const path = `admin/posts/${id}`;
  assert.deepEqual(await (await admin(path)).json(), { ...post, id });
  assert.equal((await admin('admin/posts', 'POST', post)).status, 409);
  assert.deepEqual(await (await call('posts')).json(), []);
  assert.equal((await call('posts/paper')).status, 404);
  assert.equal((await admin(path, 'PUT', { ...post, published: true })).status, 200);
  assert.deepEqual(await (await call('posts')).json(), [{ slug: 'paper', title: '纸', date: post.date, category: '随笔', minutes: 1 }]);
  assert.deepEqual((await (await call('posts/paper')).json()).paragraphs, ['第一段', '第二段']);
  assert.equal((await admin(path, 'PUT', post)).status, 200);
  assert.equal((await call('posts/paper')).status, 404);
  assert.equal((await admin(path, 'DELETE')).status, 204);
  assert.equal((await admin(path)).status, 404);
});

test('blog: Markdown preserves indentation, empty lines and hard breaks without exposing drafts', async () => {
  const body = '    indented\n\n```js\nlet n = 1;\n\n\nn++;\n```\n\n::github{repo="saicaca/fuwari"}\n\nend  \n';
  const post = { slug: 'markdown', title: 'Markdown', body, date: '2026-12-12', category: '随笔', published: false };
  const { id } = await (await admin('admin/posts', 'POST', post)).json();
  const path = `admin/posts/${id}`;
  const article = 'posts/markdown?lang=zh-CN&format=markdown';
  assert.equal((await call(article)).status, 404);
  assert.equal((await (await admin(path)).json()).body, body);
  for (const invalid of ['  \n', 'x'.repeat(120001), 123]) {
    assert.equal((await admin(path, 'PUT', { ...post, body: invalid, published: true })).status, 400);
  }
  assert.equal((await admin(path, 'PUT', { ...post, published: true })).status, 200);
  const { published, ...content } = post;
  assert.deepEqual(await (await call(article)).json(), { ...content, minutes: 1 });
  assert.equal((await admin(path, 'DELETE')).status, 204);
});

test('editing a post uses one set of fields and leaves legacy values untouched', async () => {
  const post = { slug: 'sky', date: '2026-12-12', title: '天', category: '随笔', body: '云', published: true };
  const { id } = await (await admin('admin/posts', 'POST', post)).json();
  await env.DB.prepare("UPDATE posts SET title_en='Sky', body_en='Cloud' WHERE id=?").bind(id).run();
  const path = `admin/posts/${id}`;
  assert.equal((await admin(path, 'PUT', { ...post, body: '彩云', title_en: 'Ignored' })).status, 200);
  assert.deepEqual(await (await admin(path)).json(), { ...post, id, body: '彩云' });
  assert.deepEqual(await env.DB.prepare('SELECT title_en, body_en FROM posts WHERE id=?').bind(id).first(),
    { title_en: 'Sky', body_en: 'Cloud' });
  const summary = { slug: post.slug, date: post.date, title: post.title, category: post.category, minutes: 1 };
  assert.deepEqual(await (await call('posts?lang=en')).json(), [summary]);
  assert.deepEqual(await (await call('posts/sky?lang=en')).json(), { ...summary, paragraphs: ['彩云'] });
  await admin(path, 'DELETE');
});

test('image bytes determine dimensions; private photos cannot be read via public URLs', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2xoAAAAASUVORK5CYII=', 'base64');
  const data = { name: '像素', kind: 'gallery', folder: '小图' };
  assert.equal((await upload(data, Buffer.from('plain text'))).status, 415);
  assert.equal((await proxy.env.BUCKET.list({ prefix: 'files/' })).objects.length, 0);
  const { id } = await (await upload(data, png)).json();
  const path = `admin/files/${id}`;
  await env.DB.prepare("UPDATE files SET name_en='Pixel', folder_en='Tiny' WHERE id=?").bind(id).run();
  assert.equal((await call(`files/${id}?preview=1`)).status, 404);
  assert.equal((await admin(path + '?preview=1')).headers.get('Content-Type'), 'image/png');
  assert.equal((await admin(path, 'PUT', { ...data, published: true })).status, 204);
  const [item] = await (await call('gallery?lang=en')).json();
  assert.deepEqual(item, { title: data.name, collection: data.folder, src: `${origin}/api/files/${id}?preview=1`, width: 1, height: 1 });
  assert.deepEqual(await (await admin('admin/files?kind=gallery')).json(),
    [{ id, name: data.name, folder: data.folder, published: true, bytes: png.length, width: 1, height: 1 }]);
  assert.deepEqual(await env.DB.prepare('SELECT name_en, folder_en FROM files WHERE id=?').bind(id).first(),
    { name_en: 'Pixel', folder_en: 'Tiny' });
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
  assert.deepEqual(await (await call('drive?lang=en')).json(), drive);
  const [file] = drive.folders[0].files;
  assert.equal(file.name, data.name);
  assert.equal(file.url, `${origin}/api/files/${id}`);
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
  const unavailable = { ...env, MAIL_FROM: env.MAIL_TO, EMAIL: { async send() { throw new Error('Offline'); } } };
  assert.equal((await call(path + '/reply', 'POST', { text: patch.draft }, { cookie }, unavailable)).status, 502);
  assert.deepEqual((await messages())[0], { ...message, ...patch });
  let sent;
  const email = { ...env, MAIL_FROM: env.MAIL_TO, EMAIL: { async send(data) { sent = data; } } };
  const response = await call(path + '/reply', 'POST', { text: patch.draft }, { cookie }, email);
  assert.equal(response.status, 204);
  assert.equal(sent.to, 'lin@example.org');
  assert.equal((await messages())[0].draft, '');
});
