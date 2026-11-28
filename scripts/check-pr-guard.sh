#!/usr/bin/env bash
# PR 防复发门禁（HELE-87）：
#   1. PR 描述必须有「## 防复发」章节，且有实质内容（只留模板注释不算）；
#   2. PR 分支不得落后基线分支（R5-2：落后分支合并后可能编译失败）。
# 由 .github/workflows/quality.yml 的 pr-guard job 调用；
# 规则自测见 scripts/test-check-pr-guard.sh。
set -euo pipefail

MIN_VISIBLE_CHARS=6 # 至少写清一句原因，例如「不适用：本次只改文档」

fail() {
	printf '::error::%s\n' "$1" >&2
	exit 1
}

event_file="${1:-${GITHUB_EVENT_PATH:-}}"
if [[ -z "$event_file" || ! -r "$event_file" ]]; then
	fail "找不到 GitHub 事件文件（GITHUB_EVENT_PATH）；本脚本只由 CI 的 pr-guard job 调用。"
fi

body="$(jq -r '.pull_request.body // ""' "$event_file")"

# 只认准确的二级标题「## 防复发」，允许尾随空格与 Markdown 闭合井号（如「## 防复发 ##」）。
# 不能写成前缀匹配：那会把「## 防复发说明」也算作已填写。
heading_re='^##[[:space:]]+防复发([[:space:]]+#+)?[[:space:]]*$'
grep -qE "$heading_re" <<<"$body" ||
	fail "PR 描述缺少「## 防复发」章节：请按 .github/PULL_REQUEST_TEMPLATE.md 补上——写明本次新增了哪条 Lint / 静态检查 / 回归测试；不适合静态化的写「不适用」并说明原因。"

# 取标题行到下一个二级标题之间的正文。
section="$(awk -v re="$heading_re" '$0 ~ re { inside = 1; next } inside && /^##[[:space:]]/ { exit } inside { print }' <<<"$body")"

# 去掉 HTML 注释（含模板里的多行提示）、行首列表符号和所有空白后统计可见字符。
visible="$(printf '%s' "$section" | jq -Rrs '
  def strip_comments:
    split("<!--") as $p
    | $p[0] + ([$p[1:][] | sub("^[\\s\\S]*?-->"; "")] | join(""));
  strip_comments
  | split("\n")
  | map(sub("^[\\s>*+-]+"; ""))
  | join("\n")
  | gsub("\\s+"; "")')"
visible_chars="$(printf '%s' "$visible" | jq -Rrs 'length')"
if ((visible_chars < MIN_VISIBLE_CHARS)); then
	fail "「## 防复发」只有标题、没有实质内容（去空白后 ${visible_chars} 字，至少 ${MIN_VISIBLE_CHARS} 字）：请写明本次新增的 Lint / 静态检查 / 回归测试；确实不适合静态化的，写「不适用」并说明原因。"
fi

# 分支新鲜度（R5-2）：落后基线分支时，合并后的结果没有被任何 CI 跑过。
repo="${GITHUB_REPOSITORY:-}"
base_ref="${GITHUB_BASE_REF:-main}"
[[ -n "$repo" ]] || fail "缺少 GITHUB_REPOSITORY；本脚本只由 CI 的 pr-guard job 调用。"
[[ -n "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ]] || fail "缺少 GH_TOKEN / GITHUB_TOKEN，无法确认分支是否落后于 ${base_ref}。"
base_sha="$(jq -r '.pull_request.base.sha // ""' "$event_file")"
head_sha="$(jq -r '.pull_request.head.sha // ""' "$event_file")"
[[ -n "$base_sha" && -n "$head_sha" ]] ||
	fail "事件里没有 pull_request.base.sha / head.sha；本脚本只适用于 pull_request 事件。"

retry_delay="${PR_GUARD_RETRY_DELAY:-2}" # 自测里设为 0，省掉重试等待
behind=""
for attempt in 1 2 3; do
	if behind="$(gh api "repos/${repo}/compare/${base_sha}...${head_sha}" --jq '.behind_by')"; then
		break
	fi
	behind=""
	if ((attempt < 3)); then sleep "$retry_delay"; fi
done
[[ "$behind" =~ ^[0-9]+$ ]] ||
	fail "无法确认分支是否落后于 ${base_ref}（GitHub API 调用失败）；请稍后重跑 pr-guard，不允许在无法确认时放行。"
if ((behind > 0)); then
	fail "当前分支落后 ${base_ref} ${behind} 个提交（R5-2：落后分支合并后可能编译失败）；请合入 ${base_ref} 或变基后推送，pr-guard 会自动重跑。"
fi

echo "pr-guard 通过：防复发章节已填写，分支未落后 ${base_ref}。"
