# ANeko Admin

与个人主页采用相同的 Astro 7、Vue 3、严格模式 TypeScript、Lucide 和原生 CSS，独立维护、构建和部署。无需检出前端仓库。

- `src/pages/index.astro`：后台入口。`src/components/` 中的 Vue 组件在浏览器加载后请求数据。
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

首次启动会在 `.dev.vars` 不存在时创建它。登录时使用其中的 `ADMIN` 值，不要输入变量名。已有配置不会被覆盖。

`pnpm dev` 应用本地 D1 迁移并同时启动 Astro 和 Wrangler。打开 `http://127.0.0.1:8787/`，页面支持热更新，`/api` 代理至本地 Worker 的 `8788` 端口。修改绑定后重启开发服务。本地数据只在 `.wrangler/state/` 持久化，不会随部署上传。新建数据库为空。

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 检查 Astro、Vue 和 Worker 的类型。按 Wrangler 的兼容日期生成 `worker/runtime.d.ts`，首次开发或更新配置后执行。 |
| `pnpm test` | 在独立的临时 D1/R2 环境中运行接口测试。 |
| `pnpm build` | Astro 静态构建和 Wrangler 部署预检，不上传。 |
| `pnpm preview` | 停止开发服务后，用本地 Worker 在 `8787` 端口同时预览构建产物和 API。 |

## 首次部署

1. 登录目标 Cloudflare 账户，确认 R2 已启用。使用已有资源时直接填入相应名称和 ID；新建时执行：

   ```sh
   pnpm exec wrangler login
   pnpm exec wrangler d1 create aneko-admin-db
   pnpm exec wrangler r2 bucket create aneko-admin-files
   ```

2. 在 `wrangler.jsonc` 将全零 `database_id` 替换为实际 D1 UUID，核对 `database_name`、`bucket_name`。保留唯一的 `DB` 和 `BUCKET` 绑定，`preview_database_id` 只用于本地开发。不要给桶开启公开访问或绑定公共域名。
3. 将 `vars.SITE_ORIGIN` 设置为个人主页的精确来源（例如 `https://www.example.com`，不带路径和末尾斜杠），留空时不接受其他来源。不要使用 `*`。
4. 执行迁移、部署并设置密钥。`ADMIN` 长度为 8 到 256 个字符，线上建议使用密码管理器生成至少 32 个字符的随机密钥。**不要复用本地密钥**。未配置密钥时无法登录，私有接口关闭。

   ```sh
   pnpm db:remote
   pnpm run deploy
   pnpm exec wrangler secret put ADMIN
   ```

5. 访问 Worker 的 HTTPS 地址登录。会话有效期 12 小时，使用 HttpOnly、Secure、SameSite=Strict 的主机 Cookie。退出会撤销当前会话，轮换密钥会使全部旧会话失效。

使用 Workers Builds 时只连接本仓库，根目录 `/`，构建命令 `pnpm build`，部署命令 `pnpm exec wrangler deploy`。后续有新的 SQL 迁移时先运行 `pnpm db:remote`，再发布对应代码。建议在 Cloudflare 侧对 `POST /api/session` 配置速率限制。

## 对接前台

在**个人主页项目**的构建环境设置 `API_URL=https://admin.example.com/api`，然后重新构建主页。本地使用 `API_URL=http://127.0.0.1:8787/api`，对应默认的前台来源 `http://127.0.0.1:4321`。不要把管理密钥放在前台。为让私人邮箱共享登录会话，线上推荐使用同一主域名下的 HTTPS 子域名，先在后台登录。不同站点的请求不会携带 Strict Cookie。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/posts`、`GET /api/posts/:slug` | 仅已发布的文章，详情按空行分段 |
| `GET /api/gallery`、`GET /api/drive` | 仅公开项目，返回完整媒体地址，云盘支持根目录与一级文件夹 |
| `GET /api/files/:id` | 每次核对 D1 发布状态；默认下载，图片 `?preview=1` 允许预览 |
| `GET /api/mail/messages`、`PATCH /api/mail/messages/:id` | 需要登录；读取来信，修改未读、星标、文件夹、草稿 |
| `POST /api/mail/messages/:id/reply` | 需要登录，正文 `{"text":"…"}`。只有发送成功后才清空相应草稿 |
| `/api/admin/*`、`/api/session` | 仅限后台同源操作。管理接口需要有效登录会话 |

公开列表和文章详情支持 `lang=zh-CN` 或 `lang=en`，缺少翻译时显示中文。上传默认私密，单文件上限 96 MiB。相册支持 JPEG、PNG、WebP、GIF、AVIF。无图片预览的云盘文件仅以附件下载。

## 私人邮件（可选）

- **收信**：开启 Cloudflare Email Routing，在 `wrangler.jsonc` 的 `vars` 中添加 `MAIL_TO`，只将这个地址的规则路由到本 Worker。其他收件地址和超过 8 MiB 的来信会被拒收。D1 保存纯文本摘要和状态，R2 保存完整 `.eml` 供下载。
- **发信**：在 Cloudflare Email Service 开通 Email Sending 并验证发信域名。取消 `send_email` 绑定注释，在 `vars` 设置 `MAIL_FROM` 为已授权的发件地址，重新部署。未配置时发送按钮禁用，回复接口返回 503，草稿仍可读写。收发能力需要分别配置，D1 和 R2 本身不负责投递。
