#!/usr/bin/env bash
# check-pr-guard.sh 的自测：违例必须红、合法必须绿，防止门禁误杀正常 PR。
# 由 .github/workflows/quality.yml 的 pr-guard job 在真实校验前执行；也可本地直接运行。
set -euo pipefail
cd "$(dirname "$0")/.."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

# 假 gh：FAKE_BEHIND 控制 behind_by，FAKE_GH_FAIL=1 模拟 API 失败。
cat >"$work/bin/gh" <<'FAKE'
#!/usr/bin/env bash
if [[ "${FAKE_GH_FAIL:-0}" == "1" ]]; then
	echo "fake gh: API unavailable" >&2
	exit 1
fi
printf '%s\n' "${FAKE_BEHIND:-0}"
FAKE
chmod +x "$work/bin/gh"

export PATH="$work/bin:$PATH"
export GITHUB_REPOSITORY="example/repo" GH_TOKEN="fake" GITHUB_BASE_REF="main"
export PR_GUARD_RETRY_DELAY=0 # 自测不等待重试

write_event() {
	jq -n --arg body "$1" \
		'{pull_request: {body: $body, base: {sha: "base-sha"}, head: {sha: "head-sha"}}}' \
		>"$work/event.json"
}

run_guard() {
	GITHUB_EVENT_PATH="$work/event.json" bash scripts/check-pr-guard.sh >"$work/out" 2>&1
}

expect_fail() {
	if run_guard; then
		echo "自测失败：$1 应当被拦下却通过了" >&2
		cat "$work/out" >&2
		exit 1
	fi
	echo "ok：$1 → 红"
}

expect_pass() {
	if ! run_guard; then
		echo "自测失败：$1 应当通过却被拦下" >&2
		cat "$work/out" >&2
		exit 1
	fi
	echo "ok：$1 → 绿"
}

write_event '## 改了什么
随便写点内容。'
expect_fail "缺少「## 防复发」章节"

write_event '## 防复发

<!-- 只留模板注释，没有填写 -->'
expect_fail "只留标题和模板注释"

write_event '## 防复发

无'
expect_fail "只写「无」不讲原因"

write_event '## 防复发说明

新增了回归测试。'
expect_fail "「## 防复发说明」不是指定标题"

write_event '## 防复发

不适用：本次只改 CI 配置，没有可静态化的业务规则。

## 自检

- [x] 跑过检查'
FAKE_BEHIND=0 expect_pass "填写了原因（后面还有下一个章节）"

write_event '## 防复发 ##

新增了回归测试。'
FAKE_BEHIND=0 expect_pass "二级标题带 Markdown 闭合井号"

write_event '## 防复发

新增 scripts/check-pr-guard.sh 及其自测。'
export FAKE_BEHIND=3
expect_fail "分支落后基线"
unset FAKE_BEHIND

export FAKE_GH_FAIL=1
expect_fail "无法确认分支状态"
unset FAKE_GH_FAIL

echo "check-pr-guard 自测全部通过"
