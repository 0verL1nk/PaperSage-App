# 中期答辩演示脚本（本科毕业论文 / 入门级学术小论文）

本文件是中期答辩（2027-02）演示范围与验收用例的**冻结版本**，同时是一份可复现的操作脚本。

| 项 | 值 |
|---|---|
| 冻结日期 | 2026-12-05 |
| 冻结来源 | HELE-5「冻结中期答辩演示范围与验收用例」 |
| 冻结时提交 | PaperSage-App `8447e10` |
| 冻结内容 | 两场景 × 三阶段演示路径、两个固定案例、失败恢复用例、证据对应关系、未完成项 |
| 变更规则 | 改动要先在 issue 里写明原因并重新冻结；未完成项只能补记，不能为了让脚本「跑得通」而删条目 |

`make seed` 写入两套固定案例，全部为合成内容，不含真实论文、学校或人名。
案例只提供**项目、文件、章节计划与已采用的规范**；检查报告不预置，语义结论必须由真实模型跑出。

| 案例 | 项目 ID | 场景 | 文件 | 已采用计划 | 已采用规范 |
|---|---|---|---|---|---|
| 本科毕业论文 | `44444444-4444-4444-4444-444444444444` | `undergraduate_thesis` | 10 | 8 节 | 3 条 |
| 入门级学术小论文 | `66666666-6666-6666-6666-666666666666` | `intro_paper` | 7 | 5 节 | 3 条 |

## 一、复现环境（换一台机器按本节执行即可复现）

前置：Node + pnpm、Go、Python ≥ 3.9（仅离线评价校验需要）。

```bash
# 0) 前端依赖
cd frontend && pnpm install --prefer-offline && cd ..

# 1) 本地 S3（纯 Go，免 Docker，默认 :9000）
cd server && go build -o bin/devs3 ./cmd/devs3 && ./bin/devs3 &

# 2) server/.env —— seed 与后端必须读同一份
cat > .env <<'ENV'
DATABASE_URL=sqlite:///./e2e-go.db
SECRET_KEY=local-secret-not-for-prod
REDIS_URL=
LATEX_CLSI_ENABLED=false
S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY=dev-access
S3_SECRET_KEY=dev-secret
S3_BUCKET=papersage
S3_REGION=us-east-1
S3_PUBLIC_URL=http://localhost:9000
ENV

# 3) 固定案例：幂等，连跑两次，第二次应全部 unchanged/skipping 或 already exists
go run ./cmd/seed
go run ./cmd/seed

# 4) 后端（:5478）
go build -o bin/papersage ./cmd/papersage && ./bin/papersage &

# 5) 前端（:5173）
cd ../frontend && pnpm dev --host 127.0.0.1 --port 5173
```

登录账号 `e2euser`。**接口或脚本登录时 `password` 要填 `sha256("e2epass1")` 的十六进制**——前端登录页会先做一次 SHA-256，seed 存的是 `HashPassword(sha256("e2epass1"))`：

```bash
printf 'e2epass1' | sha256sum | cut -d' ' -f1   # e6f354aa9bfb9b24ab9e538f9368661918a01e45b1abfe25e382a74f099a49ac
```

两个实测坑：

- **别用 `make dev` 起后端**：它内联 `DATABASE_URL=sqlite:///./papersage.db`，与 `.env` 不是同一个库（环境变量优先于 `.env`），seed 写的固定案例在那里不存在（实测：该库登录 `e2euser` 返回 401）。要一键起服务就用本节第 4、5 步，或把 `.env` 的库名与 `make dev` 对齐。
- `make dev-s3` 与第 1 步等价（同为 `:9000`），二者选一，别同时起两个。

### 本机复现记录（2026-12-05，linux/arm64，go1.24.4，Python 3.13）

| 步骤 | 命令 | 原始结果 |
|---|---|---|
| 建栈 | `devs3` + `.env` + `go build ./cmd/papersage` | `BUILD OK`；`GET /health` → `{"status":"healthy","retrievalMode":"keyword"}` |
| 种子第 1 次 | `go run ./cmd/seed` | 两个固定案例各写入 10 / 7 个 LaTeX 文件与 S3 对象、各采用 3 条规范 |
| 种子第 2 次 | `go run ./cmd/seed` | 全部 `unchanged, skipping` / `already exists, skipping`（幂等成立） |
| 固定案例存在 | `GET /api/v1/projects/44444444…`、`…/66666666…` | 均 `code 200`，`scenario` 为 `undergraduate_thesis` / `intro_paper` |
| 场景档案挂载 | `GET /api/v1/projects/{id}/review/options` | 均 `code 200`；本科 10 文件 / 8 单元 / 8 节计划，小论文 7 / 5 / 5；`warnings: []` |
| 骨架同源回归 | `go test ./cmd/seed/... ./internal/review/... ./internal/rag/...` | `ok cmd/seed 0.046s`、`ok internal/review 16.559s`、`ok internal/rag 0.986s` |
| 场景自检规则 | `pnpm exec vitest run src/lib/latex/preflight.test.ts src/lib/latex/compile-error.test.ts --maxWorkers=1` | `Test Files 2 passed`，`Tests 45 passed` |

## 二、演示路径

主路径定为**账号模式下的两个固定案例**（本地 seed 栈）。游客模式见路径三，本轮不作为主路径。

**冻结的可演示范围**只包含**不依赖真实模型**的步骤：准备（打开固定案例）、撰写（编译出 PDF）、检查（格式与结构自检）。两条路径的第 3 步（跨章节 AI 检查）依赖真实模型可用，**本轮拿不到任何成功路径证据，因此不在冻结的可演示范围内**，下面标为「条件性步骤」：模型可用才现场展示，否则现场跳过（研究顾问同理）。理由、证据与待决事项见第四节第 1 条。

### 路径一：本科毕业论文（桌面 1440×900）

1. 打开「跨章节检查固定案例（本科毕设）」→ 检查页。
2. **格式与结构自检**（不需要模型）：
   - 通过「必需章节」「设计—实现—测试交付链」两项。
   - 出现 1 条严重项：`\cite{missing2024}` 找不到对应文献。
   - 出现 1 条建议：致谢里还留着提示文字。
   - 不出现「小论文体例」——这是小论文专属规则。
3. **条件性步骤（不在冻结的可演示范围内，模型可用时才展示）**：配置模型后运行全部可用维度。
   - 出现 `thesis_engineering_closure`（设计—实现—测试—结论闭环）至少 1 条：
     设计章声明三种角色，实现章只有两种，测试章未覆盖教师角色，结论章仍称三个目标全部完成。
   - 出现 `cross_section`：测试章写 120 份样本、结论章写 200 份；绪论与结论重复同一句话。
   - 出现 `evidence_support`：测试章 92% 准确率没有原始记录。
   - 不出现 `paper_contribution_closure`——这是小论文专属维度。
4. 刷新页面后报告仍在，结论带章节/文件定位与逐字引文。

证据：准备步 `frontend/tests/e2e/projects/project-lifecycle.spec.ts`；自检规则 `frontend/src/lib/latex/preflight.test.ts`（`scenario structure rules` 组，本轮 45 passed）与 `docs/verification/images/2026-12-scenario/thesis-1440.png`；第 3 步是条件性步骤，本轮没有成功路径证据（2026-12-05 生产复测仍为模型额度耗尽，见未完成项 1）。

### 路径二：入门级学术小论文（桌面 1440×900 + 手机 390×844）

1. 打开「跨章节检查固定案例（学术小论文）」→ 检查页。
2. **格式与结构自检**（不需要模型）：
   - 通过「小论文体例」：一级章节 4 个（≤ 6）、摘要/关键词/参考文献齐全。
   - 出现 1 条严重项：`\cite{missing2024}` 找不到对应文献。
   - 不出现「设计—实现—测试交付链」——这是本科专属规则。
3. **条件性步骤（不在冻结的可演示范围内，模型可用时才展示）**：配置模型后运行全部可用维度。
   - 出现 `paper_contribution_closure`（贡献—方法—结果—结论一致性）至少 1 条：
     引言声称三项贡献，方法只对应两项。
   - 出现 `cross_section`：摘要写提升 15%、结果写 8%；结论称「全面优于现有方法」而结果只比较了 1 个基线。
   - 不出现 `thesis_engineering_closure`。
4. 刷新页面后报告仍在。

证据：同路径一（`paper-1440.png`、`paper-390.png`）；手机端 320–390px 无横向溢出与四阶段 tab 可达见本轮生产走查截图。

### 路径三：游客试用（不作为主路径）

新建项目（按场景写入完整章节骨架）→ 论文撰写 → 编译成功出 PDF → 检查完善本地自检可用。无法跑模型；选中改写需要账号，工具条会直接说明并给出登录入口。

**补记（2026-12-06，HELE-101）**：切换场景、场景自检与多文件骨架已在游客路径修复，游客不再出现「入口在、点了没反应」。主路径仍为账号模式，演示时无需展开这四个入口。

证据：`frontend/tests/e2e/guest-local-workspace.spec.ts`、`frontend/tests/e2e/guest-scenario-capabilities.spec.ts`。

## 三、失败恢复用例

要求：失败时给出**明确的失败状态**，不允许把失败或降级伪装成正常结果、实时调用或「全部通过」。

| 故障 | 期望的用户可见表现 | 覆盖方式 / 证据 | 本轮状态 |
|---|---|---|---|
| 模型不可用（未配置 / 额度耗尽 / 调用失败） | 跨章节检查明确「检查没能跑完」并列出失败单元数；研究顾问给出失败与「重试回答」；不显示未经验证的通过结论 | `server/internal/review/orchestrator.go:435` 汇总「所有检查单元都失败了（N 个）：…」，`orchestrator_test.go:393` 断言；前端 `ReviewPage.tsx:279`；截图 `docs/verification/research-writing/local-2026-11-15/H1-rate-limit.png`、`H1-invalid-key.png` | ✅ 有自动化断言 + 截图；成功路径未验证 |
| 编译失败 | 错误面板给出章节/行定位与可操作提示；取消或中断编译不留僵尸任务 | `frontend/src/lib/latex/compile-error.test.ts`（本轮 45 passed 含此文件）；`frontend/tests/e2e/writing/compile-error-navigation.spec.ts`、`.../browser-compile-recovery.spec.ts`；截图 `ux-audit-2026-11-08/fixed-compile-error.png`、`ux-21-compile-error.png` | ✅ 有单元测试 + e2e 用例；e2e 本轮未执行。已知缺陷见未完成项 2 |
| 编译耗时远超文案 | 文案与实测一致，或给出进度与预估剩余时间 | 文案固定写死在 `frontend/src/views/projects/compile-progress.tsx:102` 与 `frontend/src/views/projects/empty-preview.tsx:11`（「1–3 分钟 / 几秒」，并被 `__tests__/compile-progress.test.tsx:87` 锁定）；实测冷编译 14–15 分钟、二次编译约 9 分钟 | ❌ 不满足，见未完成项 2 |
| 索引失败（资料入库 / 嵌入失败） | 明确失败状态，不把空检索结果说成「没有资料」 | `server/internal/rag/register.go:9` 明确「索引失败只记日志不阻断入库」；`docs/verification/research-writing/no-arbitrary-limits-audit.md` 第 22、46 行把它列为未解决；未配置嵌入模型时 `/health` 的 `retrievalMode` 为 `keyword`（本机实测），工具描述已如实标注为词袋降级 | ❌ 不满足「明确失败状态」，见未完成项 4 |
| 未配置模型 | 自检照常可用；内容审阅提示「配置模型后可以运行」；场景专属维度显示为不可用，不是「通过」 | 同第一行代码路径 | ✅ |

## 四、未完成项与原因

冻结决定：**中期答辩主路径 = 账号模式 + 本地 seed 栈**。以下未完成项不写进可演示范围，也不从脚本里删掉。

1. **真实模型成功路径本轮零验证**（跨章节检查结论、研究顾问对话）。原因：模型不可用——2026-12-05 用临时账号在生产站按场景新建项目后实跑一次跨章节检查，运行以 `所有检查单元都失败了（1 个）：模型调用达到限额，请稍后重试` 结束（`modelName: deepseek-v4.1-flash`），与当日体验走查的 18/18 单元失败同一原因；本地未配置模型。影响：没有成功路径证据，「AI 检查 + 研究顾问」两段就不能算可演示——已按此把它从冻结的可演示范围移出（见第二节）。**待决**：要把它放回可演示范围，需要先恢复授权模型额度，再按本脚本各跑一次并留结果；在此之前该演示点的验收范围就是「不演示」，不能标为可演示。
2. **编译耗时文案与实测不符**（已立案 HELE-102）：文案称冷编译 1–3 分钟、后续几秒，实测冷编译 14–15 分钟、二次编译约 9 分钟。影响：现场超时风险。缓解：答辩机提前做一次冷编译预热并保持项目打开。错误面板自相矛盾与暴露内部编号见 HELE-103。
3. **生产站没有固定案例**：`cmd/seed` 只被 `.github/workflows/e2e.yml`、`nightly.yml` 调用，部署流水线不含 seed，生产站点 `/project/44444444…` 报「项目不存在或无权访问」。冻结决定：固定案例路径只在本地 seed 栈演示；若要在生产演示，需单独解决 seed 上线，不在本 issue 内改部署。
4. **索引失败没有用户可见状态**：失败只写日志，没有逐文档状态或重试入口；未配置嵌入模型时整体降级为 `keyword` 检索。影响：「资料入库 / 检索」这一段只能讲结构，不能声称语义检索已验证。
5. **评价集的真实执行未实现**：执行入口、预算批准、授权账号、模型与采样锁定、输出脱敏与存档均未实现（`server/scripts/research_writing_eval/README.md`），而该目录自身规定真实执行必须先获得授权与预算确认。本轮入库的只有离线结构校验记录，见 `server/scripts/research_writing_eval/FREEZE.md`。**待决**：本 issue 范围里的「连同测试记录一起入库」若要包含真实评测记录，需要先给出授权与预算；否则该项验收口径应收窄为「离线结构校验记录入库」。
6. **游客模式四个入口不可用**（已立案 HELE-101）：切换场景空下拉、自检静默跳过场景规则、选中改写无反馈、新建项目只有单文件骨架。三条立案 issue（HELE-101 / HELE-102 / HELE-103）均为 `backlog`、尚未派活；修好前不纳入演示主路径。**补记（2026-12-06）**：HELE-101 四项已修复——切换场景下拉可用、自检执行场景规则、选中改写给出登录提示、新建项目写入场景骨架；主路径仍保持账号模式。

## 五、冻结的固定评价用例

`server/scripts/research_writing_eval/` 的 30 项固定提示评价任务、两种固定 prompt、素材与评分配置随本脚本一同冻结，冻结日期 2026-12-05，记录与原始校验输出见 `server/scripts/research_writing_eval/FREEZE.md`。
该目录只有离线结构校验，不产生任何模型质量分数；不得把 validator 通过说成系统或模型效果已验证。

## 截图

本地栈（SQLite + fakes3 + seed + Vite）实测，均停在「格式与结构自检」卡片：

- 本科 1440×900：`images/2026-12-scenario/thesis-1440.png`
- 本科 390×844：`images/2026-12-scenario/thesis-390.png`
- 小论文 1440×900：`images/2026-12-scenario/paper-1440.png`
- 小论文 390×844：`images/2026-12-scenario/paper-390.png`

本科卡片显示「必需章节 / 设计—实现—测试交付链 / 章节计划对齐」，不出现「小论文体例」；
小论文卡片显示「必需章节 / 小论文体例 / 章节计划对齐」，不出现交付链。

## 旧项目

由单文件骨架创建的旧项目不会按新骨架逐条报缺失：场景规则整体标为「不适用」，
只提示一条「当前项目是单文件结构」，通用检查照常执行。
