# 前端认证与密码找回

本文对应当前 React + Go 实现。旧版 FastAPI 路径和 MD5 示例不再是运行契约。

## 登录与注册

认证页是一张单焦点卡片（桌面居中，最大宽 400px；移动端整宽 + 16px 边距），只有一条主路径，**不再有堆叠的分段 Tab**：

- **登录态（默认）**：标题「登录 PaperSage」。主路径是**邮箱验证码**——填邮箱、取 6 位码，未注册的邮箱核销后自动建号（`isNewUser`），因此主按钮文案是「登录或注册」。`使用密码登录` / `使用邮箱验证码登录` 是主按钮下方的轻文字切换，不是第二层分段控件。
- **注册态**：由卡片底部「还没有账号？使用邮箱注册」进入，标题「创建 PaperSage 账号」，只填邮箱、验证码、设置密码三项。提交时先用验证码换到会话，再调 `POST /api/v1/auth/password` 落密码；若该邮箱已有密码，后端返回 400，页面按「密码保持不变、已登录」处理，不会覆盖旧密码。密码保存失败不阻断登录，提示可稍后在「设置 → 账号与安全」中补设。
- **忘记密码**：密码框标签右侧的轻文字链接进入 `/auth/forgot-password`。
- 登录方式切换、进出注册态都会**带入已输入的邮箱**，不会清空用户刚填写的内容。
- 验证码邮件服务故障（5xx）时提示「验证码服务暂时不可用，请改用密码登录或稍后重试。」，不把邮件服务故障说成网络断开。
- 登录与邮箱注册的密码沿用现有 `multipart/form-data` 契约。浏览器先对密码做 SHA-256，Go 后端再用 bcrypt 保存；登录和注册契约为兼容已有账号保留。
- 邮箱注册（邮件链接验证）仍由后端保留：`POST /api/v1/auth/register` 只服务历史未验证账号与 API 调用方，认证页已无入口；未验证账号走密码登录仍被拦截，登录页提供限速重发验证邮件的入口。
- 本机/桌面后端未接 SMTP 时（`getApiTarget() === 'local'`），验证码与注册入口隐藏，只保留密码登录与游客入口。
- Access token 与 refresh token 保存在 session store 的 localStorage；API client 自动注入 access token，并在适用的 401 响应后刷新会话。
- 认证页以缓慢漂移的 Aurora 光色作为背景；系统开启减少动态效果时停用背景动画。游客入口在细分割线「或」下方作为描边次级按钮，点击后原地准备浏览器存储并直接进入项目列表。
- 卡片下方的「后端 在线/本地」选择器只在开发/联调构建出现，生产构建不展示。选择在线目标使用部署时注入的 API 地址，选择本地目标使用 `VITE_LOCAL_API_BASE_URL`（默认 `http://localhost:5478`）；切换后整页刷新以清理旧后端签发的会话和缓存。

认证入口的信息层级参考 [Linear 登录页](https://linear.app/docs/login-methods)、[Notion 登录页](https://www.notion.so/login) 与 [Overleaf 登录页](https://www.overleaf.com/login) 的单焦点卡片刻意做法：一张卡片、一个主按钮、次要路径用轻文字或次级按钮承载。本项目只展示已实现的邮箱验证码、邮箱密码与游客入口，不展示未接入的第三方认证。

## 密码找回

1. 登录页的“忘记密码？”进入 `/auth/forgot-password`。前端提交邮箱到 `POST /api/v1/auth/password-reset/request`，无论邮箱是否存在，都显示相同的提示。
2. 只有活跃且已验证邮箱的账号会收到重置邮件。邮件使用一次性 256-bit 随机 token，有效期 15 分钟；数据库只保存 SHA-256 token hash。
3. 邮件链接将 token 放在 URL fragment（`/auth/reset-password#token=...`），不随页面请求发送到 Web 服务器。SPA 读取后立即移除地址栏 token；整个站点设置 `Referrer-Policy: no-referrer`。
4. `/auth/reset-password` 检查至少 8 位密码及重复输入，再提交到 `POST /api/v1/auth/password-reset/confirm`。密码仍使用现有 SHA-256 + bcrypt 存储兼容契约。
5. 后端在事务中单次消费 token、更新密码、作废此账号其他未用 token，并递增认证版本。旧 access token 立即失效，旧 refresh token 也不能续期；用户重新登录。系统会另发密码变更提醒邮件。

密码找回不向游客工作区开放。无效、过期和已消费的 token 均提示重新申请，不改变密码。页面在 320px 手机视口起支持纵向滚动，操作按钮不小于 44px。

## 邮件验证与接口

| 接口 | 方法 | 作用 |
|---|---|---|
| `/api/v1/auth/email-code/send` | POST JSON | 发送 6 位邮箱验证码（5 分钟有效，60s 冷却） |
| `/api/v1/auth/email-code/verify` | POST JSON | 核销验证码并登录；未知邮箱自动建号（返回 `isNewUser`） |
| `/api/v1/auth/password` | POST JSON | 已登录用户设置/修改密码；无密码账号免旧密码（注册页用它落密码） |
| `/api/v1/auth/register` | POST 表单 | 链接式注册并发送邮箱验证邮件（认证页已无入口，保留兼容） |
| `/api/v1/auth/verify-email?token=...` | GET | 消费邮箱验证 token |
| `/api/v1/auth/resend-verification` | POST JSON | 限速重发验证邮件 |
| `/api/v1/auth/password-reset/request` | POST JSON | 防枚举地申请密码重置 |
| `/api/v1/auth/password-reset/confirm` | POST JSON | 消费重置 token 并更新密码 |

验证邮件和密码重置共用 `verification_tokens`，通过 `purpose` 值隔离两种操作；无需另建 token 表。重置申请按进程内 IP 和邮箱限速。多实例部署时须将此限速器迁到 Redis 或边缘网关等共享组件。

注册或重发时，验证 token 必须先成功写入数据库，邮件 Provider 也必须接受发送请求，API 才返回成功。邮件失败返回 `503`，注册账号会保留；用户重试注册时会对未验证账号限速重发。未配置邮件服务的 `noop` sender 会返回错误，不会伪装成投递成功。Resend 的 `delivered` 表示收件方邮件服务器已接收，不保证进入收件箱；未看到邮件时应检查垃圾邮件、隔离区和邮件规则。

## 相关代码和测试

- API 路由与 SHA-256：`frontend/src/services/api-routes.ts`、`frontend/src/services/auth-api.ts`
- 页面路由：`frontend/src/views/auth/auth-page.tsx`、`forgot-password-page.tsx`、`reset-password-page.tsx`
- 服务端实现：`server/internal/auth/email_flow.go`、`password_reset.go`
- 安全方案及迁移：`docs/backend/password-recovery.md`、`server/migrations/mysql/0016_email_password_recovery.up.sql`、`server/migrations/postgres/0016_email_password_recovery.up.sql`
- 自动化覆盖：`server/internal/auth/password_reset_test.go`、`frontend/src/views/auth/*password-page.test.tsx`、`frontend/tests/e2e/password-recovery.spec.ts`
