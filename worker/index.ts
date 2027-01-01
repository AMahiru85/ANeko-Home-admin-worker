import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { check, jsonLimit, requestPolicy, type ApiContext, type ApiEnv, type Bindings } from './http.ts';
import { ensureStorage, isMissingTable } from './storage.ts';
import { beginAccess, findSession, finishAccess, login, loginChallenge, logout, requireAdmin } from './auth.ts';
import { adminPosts, adminPost, savePost, deletePost, listPosts, article } from './posts.ts';
import { adminFiles, upload, editFile, deleteFile, publicFiles, serveFile } from './files/index.ts';
import { abortUpload, finishUpload, pendingUploads, startUpload, uploadPart } from './files/uploads.ts';
import { receive, listMail, readMail, composeMail, updateMail, reply, original } from './mail/index.ts';
import { adminMailSettings, mailCanSend, resetMailSettings, saveMailSettings } from './mail/settings.ts';
import type { Summary } from '../shared/contracts.ts';

const app = new Hono<ApiEnv>();
const api = app.basePath('/api');
const admin = api.basePath('/admin');
const mail = api.basePath('/mail');
const initStorage: MiddlewareHandler<ApiEnv> = async (c, next) => {
  await ensureStorage(c.get('db'));
  return next();
};
app.use('*', requestPolicy);
api.get('/health', c => c.json({ service: 'aneko-admin', ok: true }));
api.all('/health', c => c.json({ error: 'Method not allowed' }, 405, { Allow: 'GET, HEAD' }));
api.use('*', async (c, next) => {
  const db = c.env.DB;
  check(db?.prepare, 503, '尚未绑定 D1 数据库（DB）');
  if (c.req.method === 'GET' && (c.req.path === '/api/session' || c.req.path === '/api/admin/summary')) {
    await ensureStorage(db);
  }
  c.set('db', db);
  return next();
});
api.get('/posts', listPosts);
api.get('/posts/:slug', article);
api.get('/gallery', publicFiles('gallery'));
api.get('/drive', publicFiles('drive'));
api.get('/files/:id', serveFile(false));
api.get('/session', async c => await findSession(c) ? getSummary(c) : c.json(null));
api.get('/session/turnstile', loginChallenge);
api.post('/session', jsonLimit, login);
api.post('/session/access', beginAccess);
api.get('/session/access/callback', finishAccess);
api.delete('/session', requireAdmin, logout);

mail.use('/*', requireAdmin, initStorage);
mail.get('/settings', async c => c.json({ canSend: await mailCanSend(c) }));
mail.post('/compose', jsonLimit, composeMail);
mail.get('/messages', listMail);
mail.get('/messages/:id', readMail);
mail.patch('/messages/:id', jsonLimit, updateMail);
mail.post('/messages/:id/reply', jsonLimit, reply);

admin.use('/*', requireAdmin);
admin.get('/summary', getSummary);
admin.use('/mail/*', initStorage);
admin.get('/mail/settings', adminMailSettings);
admin.post('/mail/settings', jsonLimit, saveMailSettings);
admin.post('/mail/settings/reset', resetMailSettings);
admin.get('/posts', adminPosts);
admin.get('/posts/:id', adminPost);
admin.post('/posts', jsonLimit, savePost);
admin.put('/posts/:id', jsonLimit, savePost);
admin.delete('/posts/:id', deletePost);
admin.get('/files', adminFiles);
admin.get('/files/:id', serveFile(true));
admin.post('/files', upload);
admin.put('/files/:id', jsonLimit, editFile);
admin.delete('/files/:id', deleteFile);
admin.use('/uploads/*', initStorage);
admin.get('/uploads', pendingUploads);
admin.post('/uploads', jsonLimit, startUpload);
admin.put('/uploads/:id/:part', uploadPart);
admin.post('/uploads/:id/complete', finishUpload);
admin.delete('/uploads/:id', abortUpload);
admin.get('/original/:id', initStorage, original);

async function getSummary(c: ApiContext) {
  const counts = await c.get('db').prepare(`SELECT (SELECT count(*) FROM posts) AS blog,
    (SELECT count(*) FROM files WHERE kind='gallery') AS gallery,
    (SELECT count(*) FROM files WHERE kind='drive') AS drive,
    (SELECT count(*) FROM messages WHERE folder='inbox') AS mail`).first<Summary['counts']>();
  return c.json({ counts, canSend: await mailCanSend(c) });
}

app.notFound(c => c.json({ error: 'Not found' }, 404));
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (isMissingTable(error)) {
    return c.json({ error: 'D1 数据表尚未初始化，请先打开管理后台' }, 503);
  }
  console.error('Worker request failed', error.name, error.message);
  return c.json({ error: '暂时无法完成操作，请稍后重试' }, 500);
});

export default { fetch: app.fetch, email: receive } satisfies ExportedHandler<Bindings>;
