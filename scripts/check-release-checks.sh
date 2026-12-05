#!/usr/bin/env bash
# 发布门禁：按 check-run name 归并后，判断某提交的 GitHub check-runs 是否可放行发布（HELE-104）。
#
# 输入（stdin）：每行 name <TAB> state <TAB> id。state 取 `conclusion // status`，
# 由 release.yml 用 `gh api .../check-runs | jq` 生成；拆成独立脚本是为了能单测。
#
# 安全失败为底线：
#   - 每个 name 只看最新一次运行（重跑会生成更大的 id，所以按 id 取最大）。
#   - 最新 success / skipped / neutral → 通过；queued / in_progress 等 → 等待；
#     其余（failure / cancelled / timed_out …）→ 阻断。
#   - 历史失败只有被同名更晚的成功运行取代才不再拦截；没重跑过就仍然阻断。
#   - 一个 success 都没有视为「必要检查缺失」，继续等待直到超时，不静默放行。
#
# 退出码：0=可放行；1=最新结果失败/取消；2=仍在进行或尚无成功检查。
# 规则自测见 scripts/test-check-release-checks.sh。
set -euo pipefail

awk -F'\t' '
  NF < 3 { next } # 忽略空行/列数不足的异常行
  {
    name = $1
    state = $2
    id = $3 + 0
    if (!(name in seen)) {
      seen[name] = 1
      names[++count] = name
    }
    # 重跑的 id 更大；同 id 重复出现时保留先到的那条。
    if (!(name in latest) || id > latest[name]) {
      latest[name] = id
      state_of[name] = state
    }
  }
  END {
    for (i = 1; i <= count; i++) {
      name = names[i]
      state = state_of[name]
      if (state == "success" || state == "skipped" || state == "neutral") {
        ok++
        if (state == "success") success++
      } else if (state ~ /^(queued|in_progress|waiting|requested|pending)$/) {
        pending++
        waiting = waiting (waiting == "" ? "" : ", ") name " (" state ")"
      } else {
        bad++
        printf "::error::latest run of %s is not green: %s\n", name, state
      }
    }
    if (bad > 0) exit 1
    if (pending > 0) {
      printf "waiting for %d check(s): %s\n", pending, waiting
      exit 2
    }
    if (success == 0) {
      print "no successful check-run yet"
      exit 2
    }
    printf "all %d checks green on their latest run (%d success)\n", ok, success
    exit 0
  }
'