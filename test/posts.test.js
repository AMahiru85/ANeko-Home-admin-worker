import test from 'node:test';
import assert from 'node:assert/strict';
import { importMarkdown } from '../src/features/posts/markdown.ts';
import { POST_BODY_LIMIT } from '../shared/contracts.ts';

const read = (source, name = 'Note.md') => importMarkdown(new File([source], name));

test('Fuwari front matter fills editable fields but cannot publish or identify an existing post', async () => {
  const body = '::github{repo="saicaca/fuwari"}\n\n```js\n  const n = 1;\n\n\n```\n\n末行  \n';
  const header = ['---', 'title: "日记: 春"', 'published: 2026-04-03', 'category: 旅行', 'slug: spring-trip',
    'tags: [春, 云]', 'draft: false', 'id: existing', '---', '', '# 日记: 春', ''].join('\n');
  const file = '\uFEFF' + (header + '\n' + body).replaceAll('\n', '\r\n');
  assert.deepEqual(await read(file, '日记.MARKDOWN'), {
    id: '', title: '日记: 春', date: '2026-04-03', category: '旅行', slug: 'spring-trip', published: false, body,
  });
});

test('imports a leading H1 or falls back to the filename without stripping Markdown whitespace', async () => {
  const body = '    indented code\n\nline  \nnext\n\n# 后面的标题\n';
  const withHeading = await read('# 文章标题 #\n\n' + body, 'My-post.MD');
  assert.equal(withHeading.title, '文章标题');
  assert.equal(withHeading.slug, 'my-post');
  assert.equal(withHeading.body, body);
  const plain = await read(body, '我的笔记.md');
  assert.equal(plain.title, '我的笔记');
  assert.equal(plain.slug, '');
  assert.equal(plain.body, body);
  assert.equal(plain.category, '随笔');
  assert.equal(plain.published, false);
  const rules = '---\n普通段落\nhttps://example.org/\n---\n正文';
  assert.equal((await read(rules)).body, rules);
});

test('explicit dates keep the authored day and a distinct heading stays in the body', async () => {
  const post = await read('---\ntitle: 父标题\ndate: 2026-05-03T23:00:00-07:00\npublished: true\ncategories: [随想, 笔记]\n---\n# 章节\n正文');
  assert.equal(post.date, '2026-05-03');
  assert.equal(post.category, '随想');
  assert.equal(post.published, false);
  assert.equal(post.body, '# 章节\n正文');
});

test('shared post limits keep invalid slugs and oversized fields out of imported forms', async () => {
  const { slug, date } = await read('---\nslug: has spaces\ndate: 2024-02-29\n---\n正文');
  assert.equal(slug, '');
  assert.equal(date, '2024-02-29');
  await assert.rejects(read('---\ncategory: ' + '甲'.repeat(49) + '\n---\n正文'), /分类不能超过 48 个字符/);
  await assert.rejects(read('# ' + '甲'.repeat(181) + '\n\n正文'), /标题不能超过 180 个字符/);
});

test('rejects unsupported, empty, malformed or oversized imports instead of truncating them', async () => {
  await assert.rejects(read('正文', 'note.txt'), /\.md/);
  await assert.rejects(read(' \n\t '), /正文/);
  await assert.rejects(read(new Uint8Array([0xff, 0xfe])), /UTF-8/);
  await assert.rejects(read('text\0binary'), /UTF-8/);
  await assert.rejects(read('---\ntitle: [oops\n---\n正文'), /YAML/);
  await assert.rejects(read('---\ndate: 2026-02-29\n---\n正文'), /日期/);
  await assert.rejects(read('a'.repeat(1024 * 1024 + 1)), /1 MiB/);
  await assert.rejects(read('a'.repeat(POST_BODY_LIMIT + 1)), /120000/);
  assert.equal((await read('文'.repeat(POST_BODY_LIMIT))).body.length, POST_BODY_LIMIT);
});
