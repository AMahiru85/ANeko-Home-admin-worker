import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { check, jsonLimit, requestPolicy, type ApiContext, type ApiEnv, type Bindings } from './http.ts';
import { ensureStorage } from './storage.ts';
import { beginAccess, findSession, finishAccess, login, loginChallenge, logout, requireAdmin } from './auth.ts';
import { adminPosts, adminPost, savePost, deletePost, listPosts, article } from './posts.ts';
import { adminFiles, upload, editFile, removeFile, publicFiles, serveFile } from './files.ts';
import { abortUpload, finishUpload, pendingUploads, startUpload, uploadPart } from './uploads.ts';
import { receive, listMail, readMail, mailSettings, composeMail, updateMail, reply, original } from './mail.ts';
import { adminMailSettings, mailCanSend, resetMailSettings, saveMailSettings } from './mail-settings.ts';
import type { Summary } from '../src/lib/types.ts';

const app = new Hono<ApiEnv>();
const readyStorage: MiddlewareHandler<ApiEnv> = async (c, next) => {
  await ensureStorage(c.get('db'));
  return next();
};
app.use('*', requestPolicy);
app.get('/api/health', c => c.json({ service: 'aneko-admin', ok: true }));
app.all('/api/health', c => c.json({ error: 'Method not allowed' }, 405, { Allow: 'GET, HEAD' }));
app.use('/api/*', async (c, next) => {
  check(c.env.DB?.prepare, 503, '尚未绑定 D1 数据库（DB）');
  if (c.req.method === 'GET' && (c.req.path === '/api/session' || c.req.path === '/api/admin/summary')) {
    await ensureStorage(c.env.DB);
  }
  c.set('db', c.env.DB);
  return next();
});
app.get('/api/posts', listPosts);
app.get('/api/posts/:slug', article);
app.get('/api/gallery', publicFiles('gallery'));
app.get('/api/drive', publicFiles('drive'));
app.get('/api/files/:id', serveFile(false));
app.get('/api/session', async c => await findSession(c) ? adminSummary(c) : c.json(null));
app.get('/api/session/turnstile', loginChallenge);
app.post('/api/session', jsonLimit, login);
app.post('/api/session/access', beginAccess);
app.get('/api/session/access/callback', finishAccess);
app.delete('/api/session', requireAdmin, logout);

app.use('/api/mail/*', requireAdmin, readyStorage);
app.get('/api/mail/settings', mailSettings);
app.post('/api/mail/compose', jsonLimit, composeMail);
app.get('/api/mail/messages', listMail);
app.get('/api/mail/messages/:id', readMail);
app.patch('/api/mail/messages/:id', jsonLimit, updateMail);
app.post('/api/mail/messages/:id/reply', jsonLimit, reply);

app.use('/api/admin/*', requireAdmin);
app.get('/api/admin/summary', adminSummary);
app.use('/api/admin/mail/*', readyStorage);
app.get('/api/admin/mail/settings', adminMailSettings);
app.post('/api/admin/mail/settings', jsonLimit, saveMailSettings);
app.post('/api/admin/mail/settings/reset', resetMailSettings);
app.get('/api/admin/posts', adminPosts);
app.get('/api/admin/posts/:id', adminPost);
app.post('/api/admin/posts', jsonLimit, savePost);
app.put('/api/admin/posts/:id', jsonLimit, savePost);
app.delete('/api/admin/posts/:id', deletePost);
app.get('/api/admin/files', adminFiles);
app.get('/api/admin/files/:id', serveFile(true));
app.post('/api/admin/files', upload);
app.put('/api/admin/files/:id', jsonLimit, editFile);
app.delete('/api/admin/files/:id', removeFile);
app.use('/api/admin/uploads/*', readyStorage);
app.get('/api/admin/uploads', pendingUploads);
app.post('/api/admin/uploads', jsonLimit, startUpload);
app.put('/api/admin/uploads/:id/:part', uploadPart);
app.post('/api/admin/uploads/:id/complete', finishUpload);
app.delete('/api/admin/uploads/:id', abortUpload);
app.get('/api/admin/original/:id', readyStorage, original);

async function adminSummary(c: ApiContext) {
  const counts = await c.get('db').prepare(`SELECT (SELECT count(*) FROM posts) AS blog,
    (SELECT count(*) FROM files WHERE kind='gallery') AS gallery,
    (SELECT count(*) FROM files WHERE kind='drive') AS drive,
    (SELECT count(*) FROM messages WHERE folder='inbox') AS mail`).first<Summary['counts']>();
  return c.json({ counts, canSend: await mailCanSend(c) });
}

app.notFound(c => c.json({ error: 'Not found' }, 404));
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (/no such table: (sessions|posts|files|messages|drive_uploads|drive_parts|drive_upload_sizes|mail_drafts|mail_settings)\b/i.test(error.message)) {
    return c.json({ error: 'D1 数据表尚未初始化，请先打开管理后台' }, 503);
  }
  console.error('Worker request failed', error.name, error.message);
  return c.json({ error: '暂时无法完成操作，请稍后重试' }, 500);
});

export default { fetch: app.fetch, email: receive } satisfies ExportedHandler<Bindings>;
