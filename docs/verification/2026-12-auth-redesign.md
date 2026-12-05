# 登录/注册页重构验证记录（HELE-100）

> 目标：把 `/auth` 从「两组分段 Tab 堆叠 + 三面板」收敛为**单焦点卡片**，
> 对齐 Linear / Notion / Overleaf 的登录页做法。
> 记录的是实际跑出来的结果，截图与命令都来自 2026-12-05 本机实测。

## 一、改了什么（看得见的部分）

| 位置 | 之前 | 之后 |
|---|---|---|
| 卡片布局 | lg 双栏（左品牌 aside + 右侧卡片），窄屏退回单栏 | 单一居中卡片，最大宽 400px；品牌 lockup 在卡片上方 |
| 模式切换 | 顶部两组分段控件（账号登录/注册新账号 + 验证码登录/密码登录） | 全部删除，改为主按钮下方的**轻文字**切换；注册由卡片底部轻文案进出 |
| 登录主路径 | 验证码登录（默认）/ 密码登录 两个面板并列 | 默认邮箱验证码（未注册自动建号，CTA「登录或注册」）；「使用密码登录」切到账号+密码 |
| 注册 | 学校邮箱 + 密码 + 确认密码（邮件链接验证） | 邮箱 + 验证码 + 设置密码（验证码核销建号 + `/auth/password` 落密码），CTA「创建账号」 |
| 游客入口 | 卡片内文内链接样式 | 细分割线「或」下方描边次级按钮，保留说明「项目仅保存在此设备，可稍后导入账号」 |
| 控件尺寸 | 混用 `h-10`/`h-12` | 输入框、验证码行、主/次按钮统一 **44px**，字段间距 16px |
| 密码找回 | 面板内链接 | 密码标签右侧轻文字「忘记密码？」（`/auth/forgot-password`） |

同时删掉了页面内 `Tabs` 与 `SmoothHeight` 依赖（`frontend/src/components/shared/smooth-height.tsx` 已无调用方，随本次删除）。

## 二、前后对比截图

图片目录：`docs/verification/images/2026-12-auth/`。
「before」为生产站在改动发布前的实拍；「after」为本次分支 `pnpm build` 的构建输出，用本地静态服务托管后实拍。

| 场景 | Before | After |
|---|---|---|
| 桌面 1440×900 登录态 | `before-login-1440.png` | `after-login-1440.png` |
| 移动 390×844 登录态 | `before-login-390.png` | `after-login-390.png` |
| 移动 320×640 登录态 | — | `after-login-320.png` |
| 桌面 1440×900 密码登录态 | — | `after-password-1440.png` |
| 桌面/移动 注册态 | — | `after-register-1440.png`、`after-register-390.png` |
| 桌面 1440×900 暗色 | — | `after-login-dark-1440.png` |

肉眼可核对的变化：堆叠的两组 Tab 消失；卡片居中且宽度收窄；主按钮由「登录 / 自动注册」变为「登录或注册」；注册面板只剩三个字段。

## 三、验收项与证据

| 验收项 | 结果 | 证据 |
|---|---|---|
| 两组堆叠 Tab 彻底移除 | 通过 | `auth-flow.spec.ts`「login page is a single-focus card without stacked tab groups」断言 `getByRole('tab')` 计数为 0；单测同断言 |
| 登录/注册/密码/验证码切换保留已输入邮箱 | 通过 | 单测「keeps the typed email when switching login methods」「carries the typed email between login and register」；E2E 同名用例 |
| 邮箱验证码登录（未注册自动建号） | 通过 | E2E `email-code-login.spec.ts`「new email logs in, auto-registers and the code cannot be replayed」（真后端 + fakesmtp 收信，含一次性核销 401 断言） |
| 注册＝验证码 + 设置密码，注册完即可用密码登录 | 通过 | E2E「registering with a code sets the password and the account works right away」「registering from the code form saves a password in one pass」 |
| 已有账号走验证码登录不会重复注册 | 通过 | E2E「code login logs an existing account in instead of registering again」（种子账号邮箱） |
| 邮箱已有密码时注册页不覆盖旧密码 | 通过（单测） | 单测「still logs in when the email already has a password」断言 400 分支文案与仍登录；真机未构造该状态 |
| 验证码服务 5xx 文案 | 通过（单测） | 单测「never reports a broken network when the code service is down」断言固定文案且页面无「网络」字样 |
| 44px 触控尺寸 / 无横向溢出 / 焦点与 aria | 通过 | E2E `navigation/auth-responsive.spec.ts`：320/390/768/1024/1440 五档视口无横向溢出、主按钮与验证码行 ≥44px、游客入口可达；`register-button-clip.spec.ts` 像素级断言提交按钮不被卡片裁掉 |
| 减少动态效果时背景静止 | 通过 | E2E「auth aurora is animated by default and quiet for reduced-motion preference」 |
| 密码找回入口与页面 | 通过 | E2E `password-recovery.spec.ts`（4 档视口） |

## 四、执行的命令（原始输出摘要）

```text
# 静态检查（frontend/）
pnpm typecheck          # tsc -b 无输出
pnpm lint               # eslint . 通过；文案检查通过：15 个禁用词
pnpm test               # Test Files 111 passed (111) / Tests 938 passed (938)，241.82s
pnpm build              # ✓ built（无 error）
pnpm size-limit         # entry 1.17 MB ≤ 1.19 MB；all js 3.03 MB ≤ 3.14 MB

# 真实链路 E2E（本机起真后端 :5478 + fakesmtp :2525/:2526 + fakes3 :9000 + 种子）
pnpm exec playwright test auth navigation/auth-responsive.spec.ts password-recovery.spec.ts
#   → 20 passed (2.2m)
```

E2E 默认登录态由 `helpers.loginAs` 走真实表单（已跟随新文案：`使用密码登录` → `登录`），
验证码取信统一走 `helpers.waitForEmailCode`。

## 五、本轮验证中发现并修掉的问题

1. **控件高度差 2.75px，够不到 44px 触控门槛**（E2E 抓出，`Received 41.25`）。
   本仓 `html` 字号是 **15px**，Tailwind 的 `h-11` 只有 41.25px。改成 `h-[44px]`
   （写死像素，不随根字号漂移），输入框/验证码行/按钮统一 44px。
   这是本次唯一 1 处「代码看起来对、实测不对」的地方。
2. **注册流程的两个请求之间会被「已登录跳转」打断**：注册要先用验证码换到登录态、
   再调 `/auth/password` 落密码，而「已登录 → 跳项目列表」的副作用会在拿到
   token 时立刻卸载页面，设密请求可能跟着表单一起丢。改为设密期间挂起该跳转。
3. **注册页「目前支持的邮箱域」提示失败会弹错误 toast**：装饰性提示拉不到时
   不应打扰用户，`getEmailDomains` 改为静默失败。
4. **验证码接口按邮箱 60s 冷却**：同一邮箱在一次用例里连发两次码拿不到第二个
   （服务端设计如此），因此「已有账号走验证码登录」的用例改用种子账号邮箱单次发码。

## 六、残留风险 / 未覆盖

- 「邮箱已有密码 + 走注册页」只在单测覆盖，真机未构造（需要先有密码再加验证码注册）。
- 未做真机走查（本次为本地完整栈 E2E + 构建输出截图）；生产站需在合并发布后由体验官复核。
- 生产部署若配置了邮箱域名白名单，`/auth/email-domains` 的提示才会出现，本地为空所以截图里看不到。
