import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, formatBytes, uploadError, validateDriveFile } from '../src/features/files/uploads.ts';
import { saveFile } from '../src/features/files/files.ts';
import { MAX_DRIVE_BYTES, PART_BYTES, SMALL_PART_BYTES, partBytes, partCount, smallPartSize } from '../shared/contracts.ts';

const details = { id: '', name: '  备份.zip  ', folder: ' 存档 ', published: false };
const metadata = { kind: 'drive', name: '备份.zip', folder: '存档', published: false };

test('drive errors keep user actions visible without exposing service details', () => {
  const remote = status => Object.assign(new Error('R2 / D1: 96 MiB'), { status });
  assert.equal(uploadError(remote(503)), '上传失败，请稍后重试');
  assert.equal(uploadError(remote(502), '文件未能保存，请重试'), '文件未能保存，请重试');
  assert.match(uploadError(remote(410)), /重新选择文件/);
  assert.match(uploadError(remote(413)), /文件过大/);
  assert.match(uploadError(new TypeError('Failed to fetch')), /检查网络/);
  assert.match(uploadError(new DOMException('not readable')), /重新选择/);
  assert.equal(uploadError(new Error('请填写文件名')), '请填写文件名');
});

// Record slice boundaries without allocating multi-gigabyte fixtures.
function source(size) {
  return {
    name: 'source.zip', lastModified: 123, size,
    slice(start, end) {
      if (start < 0 || end - start === 65536) return new Blob(['sample']);
      return { start, size: Math.min(end, size) - start };
    },
  };
}

test('small drive files use a single request without changing the drive or gallery size limits', async t => {
  assert.equal(PART_BYTES, 96 * 1024 ** 2);
  assert.equal(MAX_DRIVE_BYTES, 937.5 * 1024 ** 3);
  assert.equal(partCount(MAX_DRIVE_BYTES), 10000);
  assert.equal(partBytes(MAX_DRIVE_BYTES, 10000), PART_BYTES);
  assert.equal(partBytes(PART_BYTES + 1, 2), 1);
  assert.equal(partCount(MAX_DRIVE_BYTES, smallPartSize(MAX_DRIVE_BYTES)), 10000);
  assert.ok(partCount(MAX_DRIVE_BYTES - PART_BYTES * 1000, smallPartSize(MAX_DRIVE_BYTES - PART_BYTES * 1000)) <= 10000);
  assert.equal(formatBytes(2 * 1024 ** 3), '2.00 GB');
  const file = source(SMALL_PART_BYTES);
  const send = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  await saveFile('drive', details, file);
  const [path, { method, body, headers }] = send.mock.calls[0].arguments;
  assert.equal(path, '/api/admin/files');
  assert.equal(method, 'POST');
  assert.equal(body, file);
  assert.deepEqual(JSON.parse(decodeURIComponent(headers['X-File-Meta'])), metadata);
  validateDriveFile(source(MAX_DRIVE_BYTES));
  await assert.rejects(saveFile('drive', details, source(MAX_DRIVE_BYTES + 1)), /文件过大/);
  assert.throws(() => saveFile('gallery', details, source(PART_BYTES + 1)), /96 MiB/);
  assert.equal(send.mock.callCount(), 1);
});

test('source fingerprint checks sampled content, not only filename and date', async () => {
  const bytes = Buffer.alloc(256 * 1024);
  const file = () => new File([bytes], 'backup.zip', { lastModified: 123 });
  const first = await fingerprint(file());
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, await fingerprint(file()));
  for (const index of [0, bytes.length / 2, bytes.length - 1]) {
    bytes[index]++;
    assert.notEqual(first, await fingerprint(file()));
    bytes[index]--;
  }
});

test('multipart drive sends one slice at a time and retries a transient server error before starting the next part', async t => {
  const file = source(PART_BYTES * 4 + 17);
  const sent = [];
  let active = 0, peak = 0, merged = 0;
  t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
    if (path === '/api/admin/uploads') {
      const { fingerprint, bytes, compact, ...fields } = JSON.parse(body);
      assert.deepEqual(fields, metadata);
      assert.match(fingerprint, /^[a-f0-9]{64}$/);
      assert.equal(bytes, file.size);
      assert.equal(compact, false);
      return Response.json({ id: 'task', parts: [], partSize: PART_BYTES });
    }
    if (path.endsWith('/complete')) {
      assert.equal(active, 0);
      assert.equal(sent.length, 6);
      merged++;
      return Response.json({ id: 'task' });
    }
    assert.equal(method, 'PUT');
    const part = Number(path.split('/').at(-1));
    assert.equal(path, '/api/admin/uploads/task/' + part);
    assert.equal(body.start, PART_BYTES * (part - 1));
    assert.equal(body.size, part === 5 ? 17 : PART_BYTES);
    sent.push(part);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (part === 2 && sent.filter(n => n === part).length === 1) return Response.json({ error: '稍后重试' }, { status: 503 });
    return new Response(null, { status: 204 });
  });
  await saveFile('drive', details, file);
  assert.equal(peak, 1);
  assert.deepEqual(sent, [1, 2, 2, 3, 4, 5]);
  assert.equal(merged, 1);
});

test('a rejected part never triggers a merge; reselecting the file skips all confirmed parts', async t => {
  const file = source(PART_BYTES * 2);
  let fail = true;
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (path, { method }) => {
    if (path === '/api/admin/uploads') return Response.json({ id: 'task', parts: fail ? [] : [2], partSize: PART_BYTES });
    sent.push(path.split('/').at(-1));
    if (fail && path.endsWith('/1')) return Response.json({ error: '没有权限' }, { status: 403 });
    return new Response(null, { status: method === 'PUT' ? 204 : 201 });
  });
  await assert.rejects(saveFile('drive', details, file), /没有权限/);
  assert.deepEqual(sent, ['1']);
  fail = false;
  await saveFile('drive', details, file);
  assert.deepEqual(sent, ['1', '1', 'complete']);
});

test('medium drive files start with smaller multipart requests', async t => {
  const file = source(SMALL_PART_BYTES + 1);
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
    if (path === '/api/admin/uploads') {
      assert.equal(JSON.parse(body).compact, true);
      return Response.json({ id: 'task', parts: [], partSize: SMALL_PART_BYTES });
    }
    sent.push([path, body?.size]);
    return new Response(null, { status: method === 'PUT' ? 204 : 201 });
  });
  await saveFile('drive', details, file);
  assert.deepEqual(sent, [
    [`/api/admin/uploads/task/1?partSize=${SMALL_PART_BYTES}`, SMALL_PART_BYTES],
    [`/api/admin/uploads/task/2?partSize=${SMALL_PART_BYTES}`, 1], ['/api/admin/uploads/task/complete', undefined],
  ]);
});

for (const status of [0, 413]) {
  test(`multipart drive renegotiates the layout after ${status || 'a lost connection'} before uploading smaller slices`, async t => {
    const file = source(PART_BYTES + 17), starts = [], sent = [];
    t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
      if (path === '/api/admin/uploads') {
        const { compact, fingerprint } = JSON.parse(body);
        starts.push([compact, fingerprint]);
        return Response.json({ id: 'task', parts: [], partSize: compact ? SMALL_PART_BYTES : PART_BYTES });
      }
      if (method === 'PUT') {
        const [, part] = path.match(/task\/(\d+)/);
        sent.push([Number(part), body.start, body.size]);
        if (!path.includes('?')) {
          if (!status) throw new TypeError('Failed to fetch');
          return new Response(null, { status });
        }
        return new Response(null, { status: 204 });
      }
      assert.equal(path, '/api/admin/uploads/task/complete');
      assert.equal(sent.length, 5);
      return new Response(null, { status: 201 });
    });
    await saveFile('drive', details, file);
    assert.deepEqual(starts, [[false, starts[0][1]], [true, starts[0][1]]]);
    assert.deepEqual(sent, [[1, 0, PART_BYTES], [1, 0, SMALL_PART_BYTES], [2, SMALL_PART_BYTES, SMALL_PART_BYTES],
      [3, SMALL_PART_BYTES * 2, SMALL_PART_BYTES], [4, PART_BYTES, 17]]);
  });
}

test('renegotiation resumes the original layout if a lost response actually saved the first part', async t => {
  const file = source(PART_BYTES + 17), sent = [];
  t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
    if (path === '/api/admin/uploads') {
      return Response.json({ id: 'task', parts: JSON.parse(body).compact ? [1] : [], partSize: PART_BYTES });
    }
    sent.push(path.split('/').at(-1));
    if (path.endsWith('/1')) throw new TypeError('Failed to fetch');
    if (path.endsWith('/2')) assert.deepEqual(body, { start: PART_BYTES, size: 17 });
    return new Response(null, { status: method === 'PUT' ? 204 : 201 });
  });
  await saveFile('drive', details, file);
  assert.deepEqual(sent, ['1', '2', 'complete']);
});
