import test from 'node:test';
import assert from 'node:assert/strict';
import { get, post, summary, write, writeBlob } from '../src/lib/api.ts';

test('JSON requests share encoding and handle empty write responses', async t => {
  const send = t.mock.method(globalThis, 'fetch', async (_, { method }) =>
    method === 'POST' ? Response.json({ id: 'task' }) : new Response(null, { status: 204 }));
  const { signal } = new AbortController();
  const data = { name: '文章' };
  assert.deepEqual(await post('admin/uploads', data, signal), { id: 'task' });
  await write('admin/files/id', 'PUT', data);
  await write('session', 'DELETE');
  const [[startPath, start], [editPath, edit], [logoutPath, logout]] = send.mock.calls.map(call => call.arguments);
  assert.deepEqual([startPath, editPath, logoutPath], ['/api/admin/uploads', '/api/admin/files/id', '/api/session']);
  assert.deepEqual([start.method, edit.method, logout.method], ['POST', 'PUT', 'DELETE']);
  for (const request of [start, edit]) {
    assert.equal(request.cache, 'no-store');
    assert.equal(request.headers['Content-Type'], 'application/json');
    assert.equal(request.body, JSON.stringify(data));
  }
  assert.equal(start.signal, signal);
  assert.equal(logout.body, undefined);
});

test('fetch keeps the server error, invalidates expired sessions, and reports malformed JSON', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '会话失效' }, { status: 401 }));
  summary.value = { counts: {}, canSend: false };
  await assert.rejects(get('admin/summary'), { status: 401, message: '会话失效' });
  assert.equal(summary.value, null);
  send.mock.mockImplementationOnce(async () => new Response('not JSON'));
  await assert.rejects(get('admin/summary'), { message: '返回的数据格式有误' });
  send.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  await assert.rejects(write('admin/files/id', 'DELETE'), { status: 503, message: '请求失败 (503)' });
});

test('a cancelled fetch does not clear the session even if its response was unauthorized', async t => {
  const controller = new AbortController();
  const session = { counts: {}, canSend: false };
  summary.value = session;
  t.after(() => { summary.value = null; });
  t.mock.method(globalThis, 'fetch', async () => ({
    status: 401, ok: false,
    async json() { controller.abort(); return { error: '会话失效' }; },
  }));
  await assert.rejects(get('admin/summary', controller.signal), { name: 'AbortError' });
  assert.deepEqual(summary.value, session);
});

function mockXhr(t) {
  let xhr;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: class {
    upload = {};
    headers = {};
    constructor() { xhr = this; }
    open(method, path) { this.method = method; this.path = path; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(file) { this.file = file; }
    abort() { this.aborts = (this.aborts ?? 0) + 1; this.onabort(); this.onloadend(); }
    respond(status, response) {
      Object.assign(this, { status, response });
      this.onload();
      this.onloadend();
    }
  } });
  t.after(() => original ? Object.defineProperty(globalThis, 'XMLHttpRequest', original) : delete globalThis.XMLHttpRequest);
  return () => xhr;
}

test('XHR reports upload progress and keeps file metadata separate from bytes', async t => {
  const xhr = mockXhr(t);
  const controller = new AbortController();
  const loaded = [];
  const file = new Blob(['test']);
  const meta = { kind: 'drive', name: '课件.pdf' };
  const sending = writeBlob('admin/files', 'POST', file, meta, { signal: controller.signal, progress: n => loaded.push(n) });
  const request = xhr();
  assert.equal(request.path, '/api/admin/files');
  assert.equal(request.method, 'POST');
  assert.equal(request.responseType, 'json');
  assert.deepEqual(request.headers, { 'X-File-Meta': encodeURIComponent(JSON.stringify(meta)) });
  assert.equal(request.file, file);
  request.upload.onprogress({ loaded: 4 });
  request.respond(201);
  await sending;
  controller.abort();
  assert.deepEqual(loaded, [4]);
  assert.equal(request.aborts, undefined);
});

test('XHR preserves abort reasons, network errors and expired login handling', async t => {
  const xhr = mockXhr(t);
  const controller = new AbortController();
  const file = new Blob(['part']);
  const send = (signal = new AbortController().signal) =>
    writeBlob('admin/uploads/task/1', 'PUT', file, undefined, { signal, progress() {} });
  const pending = send(controller.signal);
  const interrupted = xhr();
  const reason = new Error('已暂停');
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(send(controller.signal), error => error === reason);
  assert.equal(xhr(), interrupted);
  assert.equal(interrupted.aborts, 1);

  const disconnected = send();
  xhr().onerror();
  xhr().onloadend();
  await assert.rejects(disconnected, { status: 0, message: '网络连接中断，请重试' });
  const oversized = send();
  xhr().respond(413);
  await assert.rejects(oversized, { status: 413, message: '文件超过了站点的上传限制' });
  summary.value = { counts: {}, canSend: false };
  const unauthorized = send();
  xhr().respond(401, { error: '请登录' });
  await assert.rejects(unauthorized, { status: 401, message: '请登录' });
  assert.equal(summary.value, null);
});
