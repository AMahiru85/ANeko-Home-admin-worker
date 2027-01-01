import test from 'node:test';
import assert from 'node:assert/strict';
import { deletePhotos, savePhotos } from '../src/features/files/files.ts';
import { PART_BYTES } from '../shared/contracts.ts';

const photo = (name, published = false) => ({
  id: '', name, published, folder: '旅行', src: 'blob:preview', file: new File([name], `${name}.jpg`),
});

test('gallery limits parallel uploads and retries only failed originals with their own metadata', async t => {
  const photos = Array.from({ length: 7 }, (_, i) => photo(String(i), i === 1));
  const calls = [];
  let active = 0, peak = 0, processed = 0;
  t.mock.method(globalThis, 'fetch', async (path, { method, headers, body }) => {
    const meta = JSON.parse(decodeURIComponent(headers['X-File-Meta']));
    calls.push({ path, method, meta, body });
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return meta.name === '1' ? Response.json({ error: '请重试' }, { status: 502 }) : new Response(null, { status: 201 });
  });
  const failed = await savePhotos(photos, () => processed++);
  assert.equal(peak, 3);
  assert.equal(processed, photos.length);
  assert.deepEqual(failed, [photos[1]]);
  assert.equal(failed[0].error, '请重试');
  failed[0].name = '晚霞';
  assert.deepEqual(await savePhotos(failed, () => processed++), []);
  assert.equal(calls.length, photos.length + 1);
  assert.deepEqual(calls.at(-1), {
    path: '/api/admin/files', method: 'POST', body: photos[1].file,
    meta: { kind: 'gallery', name: '晚霞', folder: '旅行', published: true },
  });
});

test('editing photos sends only their individual fields and isolates invalid rows', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
    calls.push({ path, method, data: JSON.parse(body) });
    return new Response(null, { status: 204 });
  });
  const photos = [
    { ...photo('海边', true), id: 'a' },
    { ...photo('冬天'), id: 'b', folder: '  ' },
    { ...photo(' 春天 '), id: 'c', folder: '随拍' },
  ];
  assert.deepEqual(await savePhotos(photos, () => {}), [photos[1]]);
  assert.match(photos[1].error, /分类/);
  assert.deepEqual(calls, [
    { path: '/api/admin/files/a', method: 'PUT', data: { name: '海边', folder: '旅行', published: true } },
    { path: '/api/admin/files/c', method: 'PUT', data: { name: '春天', folder: '随拍', published: false } },
  ]);
});

test('a gallery batch rejects empty and oversized photos without sending them', async t => {
  const send = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  const photos = [
    { ...photo('空'), file: new File([], 'empty.jpg') },
    { ...photo('大'), file: { size: PART_BYTES + 1 } },
  ];
  assert.deepEqual(await savePhotos(photos, () => {}), photos);
  assert.match(photos[0].error, /非空/);
  assert.match(photos[1].error, /96 MiB/);
  assert.equal(send.mock.callCount(), 0);
});

test('deleting selected photos limits concurrent requests and retries only the failed originals', async t => {
  const photos = Array.from({ length: 8 }, (_, i) => ({ ...photo('同名'), id: String(i) }));
  const calls = [];
  let active = 0, peak = 0, processed = 0, fail = true;
  t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
    calls.push({ path, method, body });
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (fail && path.endsWith('/2')) return Response.json({ error: '存储暂不可用' }, { status: 503 });
    if (fail && path.endsWith('/5')) throw new Error('网络中断');
    return new Response(null, { status: 204 });
  });
  const progress = () => processed++;
  const selected = photos.slice(1, 7);
  const failed = await deletePhotos(selected, progress);
  assert.equal(peak, 3);
  assert.equal(processed, selected.length);
  assert.deepEqual(calls, selected.map(p => ({ path: '/api/admin/files/' + p.id, method: 'DELETE', body: undefined })));
  assert.deepEqual(failed.map(p => [p.id, p.error]), [['2', '存储暂不可用'], ['5', '网络中断']]);
  fail = false;
  assert.deepEqual(await deletePhotos(failed, progress), []);
  assert.deepEqual(calls.slice(selected.length).map(c => c.path), ['/api/admin/files/2', '/api/admin/files/5']);
  assert.equal(processed, 8);
});
