import { POST_BODY_LIMIT, POST_CATEGORY_LIMIT, POST_SLUG_LIMIT, POST_TITLE_LIMIT, validDay, validSlug, type Post } from '../../../shared/contracts.ts';

export function newPost(): Post {
  return {
    id: '', slug: '', date: new Date().toLocaleDateString('sv-SE'), title: '', category: '随笔', body: '', published: false,
  };
}

function field(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

async function metadata(source: string): Promise<Record<string, unknown>> {
  const { parse } = await import('yaml');
  try {
    const data: unknown = parse(source, { maxAliasCount: 0, logLevel: 'error' });
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // Do not include the document excerpt from the parser error in the list view.
  }
  throw new Error('请检查 Markdown 文件开头的 YAML 格式');
}

export async function importMarkdown(file: File): Promise<Post> {
  const stem = file.name.replace(/\.(?:md|markdown)$/i, '');
  if (stem === file.name) throw new Error('请选择 .md 或 .markdown 文件');
  if (file.size > 1024 * 1024) throw new Error('Markdown 文件不能超过 1 MiB');

  const bytes = await file.arrayBuffer();
  let body: string;
  try {
    body = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  } catch {
    throw new Error('请将 Markdown 文件保存为 UTF-8 编码');
  }
  if (body.includes('\0')) throw new Error('请选择 UTF-8 编码的 Markdown 文本文件');

  // A pair of horizontal rules without a YAML mapping is ordinary Markdown.
  const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n\n?|$)/.exec(body);
  let meta: Record<string, unknown> = {};
  if (header && /^[\w-]+[ \t]*:(?:[ \t]|$)/m.test(header[1])) {
    meta = await metadata(header[1]);
    body = body.slice(header[0].length);
  }
  if (!body.trim()) throw new Error('Markdown 文件没有正文');

  // Only promote a leading H1. Preserve later headings, code indentation and hard breaks.
  const heading = /^(?:[ \t]*\n)* {0,3}#[ \t]+([^\n]+)(?:\n\n?|$)/.exec(body);
  const firstTitle = heading?.[1].trim().replace(/[ \t]+#+$/, '');
  const post = newPost();
  post.title = field(meta.title) || firstTitle || stem.trim();
  if (heading && firstTitle === post.title) body = body.slice(heading[0].length);
  if (body.length > POST_BODY_LIMIT) throw new Error('文章正文不能超过 ' + POST_BODY_LIMIT + ' 个字符');
  post.body = body;

  const category = meta.category ?? meta.categories;
  post.category = field(Array.isArray(category) ? category[0] : category) || post.category;
  if (post.title.length > POST_TITLE_LIMIT || post.category.length > POST_CATEGORY_LIMIT) {
    throw new Error(`标题不能超过 ${POST_TITLE_LIMIT} 个字符，分类不能超过 ${POST_CATEGORY_LIMIT} 个字符`);
  }
  const slug = (field(meta.slug) || stem).toLowerCase();
  if (slug.length <= POST_SLUG_LIMIT && validSlug(slug)) post.slug = slug;

  // Fuwari uses "published" for a date, not permission to publish.
  const date = field(meta.date) || field(meta.published);
  if (date) {
    const day = /^\d{4}-\d{2}-\d{2}(?=$|[T ])/.exec(date)?.[0];
    if (!day || !validDay(day)) {
      throw new Error('请检查 Markdown 文件中的日期，格式为 YYYY-MM-DD');
    }
    post.date = day;
  }
  return post;
}
