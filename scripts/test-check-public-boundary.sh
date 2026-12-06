#!/usr/bin/env bash
# check-public-boundary.sh 的自测：每类违例必须红、合法与白名单样例必须绿。
# 由 .github/workflows/quality.yml 的 boundary job 在真实检查前执行；也可本地直接运行。
set -euo pipefail
cd "$(dirname "$0")/.."
gate="$(pwd)/scripts/check-public-boundary.sh"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
repo="$work/repo"

new_repo() {
	rm -rf "$repo"
	git init -q "$repo"
	git -C "$repo" config user.email selftest@example.invalid
	git -C "$repo" config user.name selftest
	git -C "$repo" config commit.gpgsign false
	mkdir -p "$repo/docs"
	cat >"$repo/.gitignore" <<'EOF'
.firecrawl/
.playwright-mcp/
.claude/
.serena/
node_modules/
.env
*.db
*.sqlite
EOF
	printf '普通项目文档。\n' >"$repo/docs/readme.md"
	printf 'API_KEY=replace-me\n' >"$repo/.env.example"
	git -C "$repo" add -A
	git -C "$repo" commit -qm selftest
}

# 模拟 git add -f：这些路径都被 .gitignore 忽略，必须强制加才能跟踪。
add_file() {
	mkdir -p "$repo/$(dirname "$1")"
	printf '%s\n' "$2" >"$repo/$1"
	git -C "$repo" add -Af -- "$1"
	git -C "$repo" commit -qm "case: $1"
}

run_gate() {
	(cd "$repo" && PRIVATE_DENYLIST="${DENYLIST:-}" bash "$gate" "$@") >"$work/out" 2>&1
}

expect_fail() {
	local desc="$1"
	shift
	if run_gate "$@"; then
		printf '自测失败：%s 应当被拦下却通过了\n' "$desc" >&2
		cat "$work/out" >&2
		exit 1
	fi
	echo "ok：$desc → 红"
}

expect_pass() {
	local desc="$1"
	shift
	if ! run_gate "$@"; then
		printf '自测失败：%s 应当通过却被拦下\n' "$desc" >&2
		cat "$work/out" >&2
		exit 1
	fi
	echo "ok：$desc → 绿"
}

expect_output() {
	if ! grep -qF -- "$1" "$work/out"; then
		printf '自测失败：输出缺少「%s」\n' "$1" >&2
		cat "$work/out" >&2
		exit 1
	fi
}

new_repo
expect_pass "干净仓库（含 .env.example 模板）"

add_file '.firecrawl/cache.json' '{}'
expect_fail "git add -f 的 .firecrawl 缓存"
expect_output '.firecrawl/cache.json'

new_repo
add_file 'sub/.playwright-mcp/state.json' '{}'
expect_fail "任意层级的 .playwright-mcp"
expect_output 'sub/.playwright-mcp/state.json'

new_repo
add_file 'node_modules/dep/index.js' 'x'
expect_fail "被跟踪的 node_modules"
expect_output 'node_modules/dep/index.js'

new_repo
add_file '.env' 'SECRET=1'
expect_fail "被跟踪的 .env"
expect_output '.env（禁止跟踪的路径）'

new_repo
add_file 'data.sqlite' 'x'
expect_fail "被跟踪的 sqlite 数据库"
expect_output 'data.sqlite'

new_repo
add_file 'docs/home-path.md' 'cd /home/someuser/project'
expect_fail "本机 home 绝对路径"
expect_output 'docs/home-path.md:1'

new_repo
add_file 'docs/windows-path.md' 'C:\Users\someuser\thesis.tex'
expect_fail "Windows 用户目录（单反斜杠）"
expect_output 'docs/windows-path.md:1'

new_repo
add_file 'docs/windows-escaped.md' 'C:\\Users\\someuser\\thesis.tex'
expect_fail "Windows 用户目录（字符串里的双反斜杠）"
expect_output 'docs/windows-escaped.md:1'

new_repo
add_file 'docs/denied.md' 'prefix EXAMPLE-SCHOOL.EDU suffix'
DENYLIST='example-school.edu' expect_fail "敏感词命中（大小写不敏感）"
expect_output 'docs/denied.md:1'
if grep -qi 'example-school.edu' "$work/out"; then
	echo "自测失败：公开日志里回显了命中的敏感词" >&2
	cat "$work/out" >&2
	exit 1
fi
echo "ok：命中敏感词时不回显词与行内容"

new_repo
add_file 'docs/example-school.edu.md' '课程材料'
DENYLIST='example-school.edu' expect_fail "文件名命中敏感词"
expect_output 'docs/example-school.edu.md'

new_repo
expect_fail "--require-denylist 在未配置 secret 时必须失败" --require-denylist
expect_output 'PRIVATE_DENYLIST 未配置'

new_repo
expect_pass "本地未配置 secret 时只跳过敏感词（其余检查照跑）"

new_repo
DENYLIST='hit' expect_fail "过短的纯 ASCII 词被最小校验拒绝"
expect_output '最小校验'

new_repo
add_file 'docs/denied-cn.md' '某学校课程材料'
DENYLIST='example-school.edu，某学校' expect_fail "中文逗号分隔与非 ASCII 词"
expect_output 'docs/denied-cn.md:1'

new_repo
mkdir -p "$repo/server"
printf 'module example.com/team/private-repo/server\n\ngo 1.24\n' >"$repo/server/go.mod"
git -C "$repo" add -A
git -C "$repo" commit -qm "case: go.mod"
add_file 'server/main.go' 'package main

import _ "example.com/team/private-repo/server/internal/store"'
DENYLIST='example.com/team/private-repo' expect_fail "词表项与仓库自身模块路径重合时点名配置冲突"
expect_output '与本仓库 go.mod 的模块路径重合'
expect_output '敏感词 #1 命中'
expect_output '0 处待清理命中'

new_repo
add_file 'frontend/src/lib/project-import.test.ts' "const a = '/home/u/thesis/thesis.tex'"
expect_pass "路径归一化测试 fixture 在显式白名单内"

new_repo
add_file 'frontend/public/latex-engines/swiftlatexxetex.js' 'var home = "/home/web_user/bin";'
expect_pass "Emscripten 引擎的 /home/web_user 在显式白名单内"

new_repo
add_file 'frontend/public/latex-engines/other.js' 'var home = "/home/realuser/x";'
expect_fail "白名单只覆盖列出的文件，不按目录放行"
expect_output 'frontend/public/latex-engines/other.js:1'

echo "check-public-boundary 自测全部通过"
