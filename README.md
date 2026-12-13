# ANeko Admin

与个人主页采用相同的 Astro 7、Vue 3、严格模式 TypeScript、Lucide 和原生 CSS，独立维护、构建和部署。无需检出前端仓库。

- `src/pages/admin.astro`：后台入口 `/admin/`。`src/components/` 中的 Vue 组件在浏览器加载后请求数据。
- `src/styles/`、`public/`：样式、字体、图标和响应头。Astro 构建时生成脚本和样式的 CSP 哈希，`public/_headers` 保留禁止嵌入等响应头。
- `src/lib/`：管理 API 客户端、列表与编辑状态、页面和 Worker 共用的数据类型。
- `worker/index.ts`：Cloudflare Worker 入口。Hono 仅用于 `/api/*` 路由，其他静态资源从 `dist/` 提供，邮件走 Worker 的 `email` 入口。

| 绑定 | 用途 |
| --- | --- |
| D1 `DB` | 中英文文章、发布状态、相册分类、云盘目录和文件信息、收件箱、草稿、登录会话摘要 |
| R2 `BUCKET` | `files/` 存原图和云盘原件，`mail/` 存私人邮件原件及其附件。桶必须保持私有。 |
| `EMAIL`（可选） | Cloudflare Email Sending 发信绑定 |

## 本地运行

使用 Node.js 24、pnpm 11，所有命令在本仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

首次启动会在 `.dev.vars` 不存在时创建它。登录时使用其中的 `ADMIN` 值，不要输入变量名。已有配置不会被覆盖。仅在 `127.0.0.1`、`localhost` 或 `[::1]` 上且两项 Turnstile 配置均为空时，本地开发可以离线使用密钥登录。

`pnpm dev` 应用本地 D1 迁移并同时启动 Astro 和 Wrangler。打开 `http://127.0.0.1:8787/admin/`，页面支持热更新，`/api` 代理至本地 Worker 的 `8788` 端口。开发、预览、测试和迁移使用 `wrangler.storage.jsonc`，不要用它部署。修改绑定后重启开发服务。本地数据只在 `.wrangler/state/` 持久化，不会随部署上传。

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 检查 Astro、Vue 和 Worker 的类型。按 Wrangler 的兼容日期生成 `worker/runtime.d.ts`，首次开发或更新配置后执行。 |
| `pnpm test` | 在独立的临时 D1/R2 环境中运行接口测试。 |
| `pnpm build` | Astro 静态构建和 Wrangler 部署预检，不上传。 |
| `pnpm preview` | 停止开发服务后，用本地 Worker 在 `8787` 端口同时预览构建产物和 API。 |
| `pnpm preview:site` | 先 `pnpm build`，再运行此命令。由前端代理到本地 Worker，统一从 `http://127.0.0.1:4321/admin/` 登录。 |

## 首次部署

**先部署 Worker，再在 Cloudflare 控制台绑定资源。** 生产配置 `wrangler.jsonc` 不指定数据库 ID 或桶名，不会在部署时创建 D1 或 R2。

1. 在 Workers Builds 连接本仓库，Worker 名称 `aneko-home-admin-worker`，根目录 `/`，构建命令 `pnpm build`，部署命令 `npx wrangler deploy`。也可在本地登录 Wrangler 后执行 `pnpm run deploy`。未绑定时登录页和 `GET /api/health` 可访问，数据接口返回 503。
2. 打开该 Worker 的「绑定」页面，添加已有或新建的 D1 数据库，变量名填 `DB`。数据库和桶的实际名称可自选，**绑定变量名区分大小写**。
3. 按下文配置 **管理密钥和 Turnstile**，或启用 **Cloudflare Access**。两种方式可以并用。保存并部署后打开 `/admin/`，后台自动初始化 D1，即可登录和管理博客。同域名时不需要设置 `SITE_ORIGIN`；只有跨域访问时才设置为允许的精确来源。
4. 需要上传、预览、下载、删除文件或收信时，在「绑定」添加 R2 存储桶，变量名填 `BUCKET`，保存并部署。桶必须保持私有，不要开通公共访问或绑定公共域名。

生产配置通过 `unsafe.metadata.keep_bindings` 请求在后续部署中沿用控制台的 D1、R2、变量和密钥。Wrangler 会提示 `unsafe` 是实验性字段；预检显示 `No bindings found` 表示本地生产配置未声明资源，不代表远端没有绑定。升级 Wrangler 后请复核绑定。

会话最长有效 12 小时，使用 HttpOnly、Secure、SameSite=Strict 的主机 Cookie。退出会撤销当前会话，轮换密钥会使全部旧会话失效。建议在 Cloudflare 侧对 `POST /api/session` 配置速率限制。

### 管理密钥登录与 Turnstile

在 Cloudflare 控制台的 Turnstile 中创建 **Managed（托管）** 组件。主机名填访问后台所用的域名，例如 `example.com`，不带协议或 `/admin/` 路径。将以下三项添加到**后台 Worker** 的「设置 → 变量和机密」，保存并部署。前台仓库和构建环境无需配置。

| 名称 | 类型 | 值 |
| --- | --- | --- |
| `ADMIN` | Secret | 管理密钥，8 到 256 个字符，建议至少 32 位随机字符，勿复用本地密钥 |
| `TURNSTILE_SITE_KEY` | 文本 | 组件的 Site Key，可公开 |
| `TURNSTILE_SECRET_KEY` | Secret | 同一组件的 Secret Key，仅供 Worker 验证 |

**线上缺少任一 Turnstile 配置，管理密钥登录将不可用。** 已配置的 Cloudflare Access 可独立登录，不需要 Turnstile。Worker 先通过 Siteverify 校验一次性令牌、请求主机名和 `admin_login` 操作，再比对管理密钥。登录失败后页面会重新获取令牌。

### Cloudflare Access 登录（可选）

1. 在 Cloudflare 控制台打开「Zero Trust → Access controls → Applications」，创建单独的「Self-hosted and private」应用，添加公共主机名。域名填实际站点域名，路径只填 `api/session/access/callback`，组合后为 `example.com/api/session/access/callback`。沿用已有的 `/api/*` Worker 路由。请勿用这条 Access 策略覆盖整个站点、`/admin/*` 或 `/api/*`，以免拦截登录页、密钥登录和公开接口。
2. 添加 **Allow** 策略，用 **Emails** 只允许管理员邮箱，并选择登录方式。**获准通过该应用登录的用户都拥有完整后台权限，包括私人邮箱。**
3. 在后台 Worker 的「设置 → 变量和机密」添加两个文本变量并部署。`ACCESS_TEAM` 填团队名，例如团队域名 `aneko.cloudflareaccess.com` 填 `aneko`。`ACCESS_AUD` 填 Access 应用「Edit → Additional settings」里的 **Application Audience (AUD) Tag**。前台无需配置。
4. 从 `/admin/` 点击「使用 Cloudflare Access 登录」。完成身份验证后自动返回后台。配置前点击会提示未启用。若希望仅允许 Access，先确认能正常登录，再移除 `ADMIN`。

Worker 校验本次登录请求和 Access 签发的应用凭证，包括签名、团队、AUD、有效期及用户身份。本站会话不超过该凭证的剩余有效期。退出仅撤销本站会话，浏览器中的 Cloudflare 单点登录可能仍有效。变更 Access 策略不会立即撤销已签发的本站会话。移除 `ACCESS_AUD` 可停用 Access 登录及相应会话。

### D1 自动初始化

绑定 `DB` 后，无需手动执行 SQL。首次打开 `/admin/` 时，页面请求 `GET /api/session`，Worker 自动补齐 [0001_storage.sql](migrations/0001_storage.sql) 中缺少的 4 张表和 3 个索引，保留已有数据。未登录时返回 `null`，直接访问 `/api/admin/*` 仍返回 401。直接调用 `POST /api/session` 时，管理密钥验证通过后也会检查初始化状态。

公开页面、健康检查和邮件收取不会触发建表。新库上线或更换绑定后，请先打开一次后台。初始化失败时，检查 `DB` 绑定和 Worker 日志，刷新后台即可重试。

自动初始化只负责初始表和索引，不修改已有表结构，也不写入 Wrangler 的迁移记录。若以后需要应用新增迁移，先确认 `wrangler.storage.jsonc` 中的 `database_name` 与线上实际库名一致，再执行 `pnpm exec wrangler login` 和 `pnpm db:remote`。初始迁移可重复执行。

## 对接前台

两个仓库仍然独立部署。将 `example.com` 换成开启 Cloudflare 代理的实际域名，在各自 Worker 的「设置 → 域和路由」添加以下 **路由**，保留路径前缀：

| 路由 | Worker |
| --- | --- |
| `example.com/*` | `aneko-home` |
| `example.com/admin/*` | `aneko-home-admin-worker` |
| `example.com/api/*` | `aneko-home-admin-worker` |

`/admin/` 的页面和全部静态资源都在 `dist/admin/`，接口仍使用 `/api/*`。前端处理 `/admin` 到 `/admin/` 的跳转。前端构建变量 `API_URL` 默认 `/api`，若以前配置了独立域名，请移除旧值并重新构建。登录后同源的 `/mail/` 会携带会话 Cookie。不要把 `ADMIN` 放到前端。

本地联调时不要同时启动 `pnpm dev` 和 `pnpm preview:site`。在后台运行 `pnpm build`、`pnpm preview:site`，在前端仓库运行 `pnpm dev`，统一使用 `http://127.0.0.1:4321` 访问。`preview:site` 将本地 Worker 看到的来源设为此地址，以便正确校验登录来源及生成媒体链接。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/posts`、`GET /api/posts/:slug` | 仅已发布的文章，详情按空行分段 |
| `GET /api/gallery`、`GET /api/drive` | 仅公开项目，返回完整媒体地址，云盘支持根目录与一级文件夹 |
| `GET /api/files/:id` | 每次核对 D1 发布状态；默认下载，图片 `?preview=1` 允许预览 |
| `GET /api/mail/messages`、`PATCH /api/mail/messages/:id` | 需要登录；读取来信，修改未读、星标、文件夹、草稿 |
| `POST /api/mail/messages/:id/reply` | 需要登录，正文 `{"text":"…"}`。只有发送成功后才清空相应草稿 |
| `GET /api/session` | 同源检查会话，未登录或已过期返回 `null`，已登录返回后台概览 |
| `GET /api/session/turnstile` | 同源读取公开的 `siteKey`，本地离线模式返回 `null` |
| `POST /api/session` | 同源密钥登录，JSON 字段为 `key` 和 `turnstileToken`，本地离线模式可省略令牌 |
| `POST /api/session/access` | 同源发起 Access 登录，登录请求 10 分钟内有效 |
| `GET /api/session/access/callback` | Access 保护的回调路径，验证成功后建立会话并返回 `/admin/` |
| `/api/admin/*`、`/api/session` | 仅限后台同源操作。管理接口需要有效登录会话 |

公开列表和文章详情支持 `lang=zh-CN` 或 `lang=en`，缺少翻译时显示中文。上传默认私密，单文件上限 96 MiB。相册支持 JPEG、PNG、WebP、GIF、AVIF。无图片预览的云盘文件仅以附件下载。

## 私人邮件（可选）

- **收信**：先绑定 D1 和 R2 并打开一次后台，再开启 Cloudflare Email Routing，在 Worker 控制台添加文本变量 `MAIL_TO`，只将这个地址的规则路由到本 Worker。其他收件地址和超过 8 MiB 的来信会被拒收。D1 保存纯文本摘要和状态，R2 保存完整 `.eml` 供下载。
- **发信**：在 Cloudflare Email Service 开通 Email Sending 并验证发信域名。取消 `wrangler.jsonc` 中 `send_email` 绑定的注释，在 Worker 控制台设置文本变量 `MAIL_FROM` 为已授权的发件地址，重新部署。未配置时发送按钮禁用，回复接口返回 503，草稿仍可读写。收发能力需要分别配置，D1 和 R2 本身不负责投递。
