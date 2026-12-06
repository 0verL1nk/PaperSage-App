#!/usr/bin/env bash
# 公开仓边界门禁（HELE-86 / HELE-57 / HELE-81）：
#   1. 被 git 跟踪的本地工具缓存、环境文件、数据库文件（git add -f 绕过 .gitignore 也拦得住）；
#   2. 被跟踪文本里的本机绝对路径（/Users/、/home/<user>/、C:\Users\）；
#   3. PRIVATE_DENYLIST（GitHub Secret 注入，逗号分隔）里的机构标识与生产域名。
# 由 .github/workflows/quality.yml 的 boundary job 调用；规则自测见 scripts/test-check-public-boundary.sh。
#
# 敏感词表绝不写进本脚本：脚本本身在公开仓，硬编码学校名/域名等于二次泄露。
# 命中敏感词时只输出「文件:行」，不回显词或整行内容——公开仓的 Actions 日志是公开的。
set -euo pipefail

require_denylist=0
for arg in "$@"; do
	case "$arg" in
		--require-denylist) require_denylist=1 ;;
		-h | --help)
			sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
			exit 0
			;;
		*)
			printf '未知参数：%s（支持 --require-denylist）\n' "$arg" >&2
			exit 2
			;;
	esac
done

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
	printf '::error::当前目录不是 git 仓库；本脚本只应在仓库内运行。\n' >&2
	exit 1
fi
root="$(git rev-parse --show-toplevel)"
cd "$root"

failed=0
leak_hits=0
conflict_hits=0
hit() {
	printf '  %s\n' "$1"
	failed=1
}

# ── 1. 被跟踪的禁止路径 ──────────────────────────────────────────
# 按任意层级路径段匹配（sub/.playwright-mcp/ 也要拦），不只看仓库根。
# .env.example / .env.sample / .env.template 是文档模板，不算泄露。
forbidden_path_re='(^|/)(\.firecrawl|\.playwright-mcp|\.claude|\.serena|node_modules)/|(^|/)\.env($|\.)|\.(db|sqlite)$'
env_template_re='(^|/)\.env\.(example|sample|template)$'
while IFS= read -r -d '' path; do
	[[ "$path" =~ $forbidden_path_re ]] || continue
	[[ "$path" =~ $env_template_re ]] && continue
	hit "$path（禁止跟踪的路径）"
done < <(git ls-files -z)

# ── 2. 被跟踪文本里的本机绝对路径 ────────────────────────────────
# 显式文件白名单：只收「内容不是本机真实路径」的文件，不按目录名批量放行；
# 新增条目必须在 PR 里说明为什么它不是泄露。
abs_path_allowlist=(
	'scripts/check-public-boundary.sh'                                       # 门禁自身的规则文本（正则与注释里的示例路径）
	'scripts/test-check-public-boundary.sh'                                  # 自测里的合成违例样例
	'frontend/src/lib/project-import.test.ts'                                # 路径归一化测试的合成输入（/home/u、C:\Users\u）
	'frontend/public/latex-engines/wasmtex-dvipdfmx-2026/wasmtex-dvipdfm.js' # Emscripten 虚拟 FS 固定使用 /home/web_user
	'frontend/public/latex-engines/wasmtex-bibtex-2026-9147f5703951082b/wasmtex-bibtex.js'
	'frontend/public/latex-engines/swiftlatexxetex.js'
	'frontend/public/latex-engines/swiftlatexpdftex.js'
)
exclude_args=()
for path in "${abs_path_allowlist[@]}"; do
	exclude_args+=(":(exclude)${path}")
done

# git grep -I 跳过二进制；输出原始 文件:行:内容，命中的就是待修的本机路径。
abs_path_re='/Users/|/home/[^/[:space:]]+/|C:[\\]+Users'
while IFS= read -r line; do
	hit "$line（本机绝对路径）"
done < <(git -c core.quotePath=false grep -nIE "$abs_path_re" -- . "${exclude_args[@]}" || true)

# ── 3. PRIVATE_DENYLIST 敏感词 ───────────────────────────────────
terms=()
if [[ -n "${PRIVATE_DENYLIST:-}" ]]; then
	while IFS= read -r term; do
		[[ -n "$term" ]] && terms+=("$term")
	done < <(printf '%s' "$PRIVATE_DENYLIST" | tr ',，' '\n' |
		sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | grep -v '^$' || true)
fi

if ((${#terms[@]} == 0)); then
	if ((require_denylist)); then
		printf '%s\n' \
			'::error::PRIVATE_DENYLIST 未配置或为空：请在公开仓 Settings → Secrets and variables → Actions 配置该 secret（逗号分隔的学校标识、生产域名、私有仓路径等）后重跑 boundary。未配置时不允许放行。' >&2
		exit 1
	fi
	printf '提示：未设置 PRIVATE_DENYLIST，跳过敏感词检查（CI 会用 --require-denylist 强制要求）。\n'
else
	# 最小校验：防止过短的泛词把正常正文判红。纯 ASCII 词要求像域名/仓库路径那样带分隔符。
	valid_terms=()
	term_index=0
	for term in "${terms[@]}"; do
		term_index=$((term_index + 1))
		if printf '%s' "$term" | LC_ALL=C grep -q '[^ -~]'; then
			if ((${#term} < 2)); then
				printf '::error::PRIVATE_DENYLIST 第 %d 项不满足最小校验：非 ASCII 词至少 2 个字。\n' "$term_index" >&2
				exit 1
			fi
		elif ((${#term} < 4)) || [[ ! "$term" =~ [./@] ]]; then
			printf '::error::PRIVATE_DENYLIST 第 %d 项不满足最小校验：纯 ASCII 词至少 4 个字符且包含 . / @ 之一（例如域名或仓库路径），避免短词误伤英文正文。\n' "$term_index" >&2
			exit 1
		fi
		valid_terms+=("$term")
	done
	printf 'PRIVATE_DENYLIST 已加载 %d 个词。\n' "${#valid_terms[@]}"

	# 仓库自身的 Go 模块路径是公开的构建标识。词表项若与它重合，命中的必然是
	# 自己的 import 行（必然误报），单独点名词表配置冲突，免得把日志读成真实泄漏。
	module_paths="$(git grep -hE '^[[:space:]]*module[[:space:]]+' -- '*go.mod' 2>/dev/null |
		sed -E 's/^[[:space:]]*module[[:space:]]+//' || true)"

	# 按词报数：只给序号与命中处数，不回显词本身（公开日志）。
	# 与模块路径重合的词单列计数：这类命中在公开仓里本来就存在，不是待清理的泄漏。
	for idx in "${!valid_terms[@]}"; do
		term="${valid_terms[$idx]}"
		term_no=$((idx + 1))
		# 只保留 文件:行，丢掉 grep 的匹配内容，避免日志二次泄露。
		locations=()
		while IFS= read -r location; do
			if [[ -n "$location" ]]; then
				locations+=("$location")
			fi
		done < <(git -c core.quotePath=false grep -InF -i -e "$term" -- . | cut -d: -f1,2 || true)
		# 文件名用 bash 大小写折叠比较：部分 GNU grep 构建（Windows Git Bash 3.0）的
		# `grep -iF` 会 abort，配合 `|| true` 就成了静默放行。
		names=()
		while IFS= read -r path; do
			if [[ -n "$path" && "${path,,}" == *"${term,,}"* ]]; then
				names+=("$path")
			fi
		done < <(git ls-files -z | tr '\0' '\n')
		if ((${#locations[@]} + ${#names[@]} == 0)); then
			continue
		fi
		if [[ -n "$module_paths" && "$module_paths" == *"$term"* ]]; then
			matching_modules="$(grep -F -e "$term" <<<"$module_paths" | tr '\n' ' ' || true)"
			conflict_hits=$((conflict_hits + ${#locations[@]} + ${#names[@]}))
			printf '::error::PRIVATE_DENYLIST 第 %d 项与本仓库 go.mod 的模块路径重合（%s）：仓库里每个 import 都会命中，属词表配置冲突而非内容泄露。请改用学校标识、生产域名等具体词；要彻底清掉模块路径需单独安排改名。\n' \
				"$term_no" "${matching_modules% }" >&2
		else
			leak_hits=$((leak_hits + ${#locations[@]} + ${#names[@]}))
		fi
		printf '  敏感词 #%d 命中 %d 处：\n' "$term_no" "$((${#locations[@]} + ${#names[@]}))"
		for location in "${locations[@]}"; do
			hit "$location（命中敏感词）"
		done
		for path in "${names[@]}"; do
			hit "$path（文件名命中敏感词）"
		done
	done
fi

if ((failed)); then
	if ((leak_hits == 0 && conflict_hits > 0)); then
		printf '::error::公开仓边界检查未通过：0 处待清理命中；%d 处命中全部来自词表配置冲突（词表项与本仓库 go.mod 模块路径重合，这些内容本来就公开）。请在 PRIVATE_DENYLIST 中删除或替换该词，而不是清理仓库。\n' "$conflict_hits" >&2
	else
		printf '::error::公开仓边界检查未通过：%d 处待清理命中（需修复或按显式白名单说明原因）、%d 处词表配置冲突，见上。\n' "$leak_hits" "$conflict_hits" >&2
	fi
	exit 1
fi
printf '公开仓边界检查通过（跟踪路径 / 本机绝对路径 / 敏感词）。\n'
