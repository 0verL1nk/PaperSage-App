# 固定评价用例冻结记录

| 项 | 值 |
|---|---|
| 冻结日期 | 2026-12-05 |
| 冻结范围 | 本目录全部内容：30 项固定提示评价任务、两种固定 prompt、素材、rubric、系统/检索用例、离线校验器 |
| 集合版本 | `rw-fixtures-v2`（`manifest.json` → `set_version`） |
| `manifest.json` SHA-256 | `69e269722ad0d831cb598cb7ef51ce37a36c48d30683a4dd13e65d71b874fdea` |
| 冻结时提交 | PaperSage-App `8447e10` |
| 冻结来源 | HELE-5「冻结中期答辩演示范围与验收用例」 |
| 配套演示脚本 | `docs/verification/2026-12-scenario-demo.md` |

素材或 prompt 的任何改动都是更改冻结版本，需要明确审核并重新冻结；不能只更新摘要来掩盖变动。

## 冻结时的离线校验记录

```console
$ python3 -B server/scripts/research_writing_eval/validate.py
DRY-RUN: validation passed; no model/API/DB calls
  intro_paper/prepare: 5
  intro_paper/review: 5
  intro_paper/write: 5
  undergraduate_thesis/prepare: 5
  undergraduate_thesis/review: 5
  undergraduate_thesis/write: 5
Plan: 30 paired eval tasks / 2 prompt variants = 60 potential model calls; development tasks: 1, excluded
Independent system cases: 10; retrieval supported: 5, unsupported: 3 (separate denominators)
BLOCKED: actual execution entry, authorized account/model, sampling, budget and environment not implemented or confirmed; zero calls made
exit=0

$ python3 -B server/scripts/research_writing_eval/test_validate.py
................
----------------------------------------------------------------------
Ran 16 tests in 3.293s

OK
exit=0
```

以上只证明清单结构与配对、ID、引用、情景/阶段覆盖、素材摘要与独立分母通过离线校验，
**不是**模型质量分数、系统通过率或真实执行记录。

## 未达成项

真实执行入口、预算检查/批准、授权测试账号与隔离项目、凭据引用、实际模型及采样参数选择、
版本守卫集成、输出脱敏与存档均未实现；因此没有可引用的真实运行记录。
本 issue 验收项「连同测试记录一起入库」目前只有上面的离线结构校验记录。
口径与 `README.md`「未实现与后续前提」一致，不得放宽。
