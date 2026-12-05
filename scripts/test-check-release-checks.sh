#!/usr/bin/env bash
# scripts/check-release-checks.sh 的自测（HELE-104）。
# 四类边界必须按预期放行/等待/阻断：既不误杀重跑转绿的提交，也不放过没重跑的失败。
# 由 release.yml 的 validate 与 quality.yml 的 release-checks 在真实校验前执行；
# 也可本地直接运行（只依赖 awk，不需要 jq / 网络）。
set -euo pipefail
cd "$(dirname "$0")/.."

gate="scripts/check-release-checks.sh"

# expect <期望退出码> <说明> <TSV 内容> [输出必须包含的文字]
expect() {
	local wanted="$1" label="$2" body="$3" want_text="${4:-}" actual=0 out
	out="$(printf '%b' "$body" | bash "$gate" 2>&1)" || actual=$?
	if [[ "$actual" -ne "$wanted" || ( -n "$want_text" && "$out" != *"$want_text"* ) ]]; then
		printf '自测失败：%s（期望 exit %s 并包含「%s」）\n实际 exit %s，输出：\n%s\n' \
			"$label" "$wanted" "$want_text" "$actual" "$out" >&2
		exit 1
	fi
	printf 'ok：%s → exit %s\n' "$label" "$actual"
}

# —— issue 要求的四类边界 ——
# 1) 先 fail 后 rerun success：历史失败被同名成功取代，放行。
expect 0 "先失败后重跑成功 → 放行" \
	'test (linux)\tfailure\t101
test (linux)\tsuccess\t102
' 'green on their latest run (1 success)'

# 2) 先 success 后 rerun fail：最新一次是失败，阻断。
expect 1 "先成功后重跑失败 → 阻断" \
	'test (linux)\tsuccess\t101
test (linux)\tfailure\t102
' 'latest run of test (linux) is not green: failure'

# 3) 同名存在 in_progress：最新一次还没跑完，等待并点名。
expect 2 "同名最新为 in_progress → 等待" \
	'test (linux)\tsuccess\t101
test (linux)\tin_progress\t102
' 'waiting for 1 check(s): test (linux) (in_progress)'

# 4) 没重跑的 failure / cancelled：阻断。
expect 1 "未重跑的 failure → 阻断" \
	'test (linux)\tfailure\t101
'
expect 1 "未重跑的 cancelled → 阻断" \
	'Windows build\tcancelled\t101
'

# —— 线上两次卡死的真实形状 ——
# v0.16.0：test (windows-latest) 先失败、重跑通过，其余同名重跑也都成功 → 放行。
expect 0 "v0.16.0 形状：失败已被重跑成功取代 → 放行" \
	'test (windows-latest)\tfailure\t145578451233
test (windows-latest)\tsuccess\t145584713447
test (ubuntu-latest)\tsuccess\t145578451293
test (ubuntu-latest)\tsuccess\t145584715525
Windows build\tsuccess\t145578482400
' 'all 3 checks green on their latest run (3 success)'

# v0.15.1：两项 cancelled 后从未重跑 → 仍然阻断（安全失败）。
expect 1 "v0.15.1 形状：cancelled 后没有重跑 → 阻断" \
	'Playwright E2E\tcancelled\t145577591695
Windows build\tcancelled\t145577591736
Test\tsuccess\t145577592311
' 'latest run of Windows build is not green: cancelled'

# —— 其它边界 ——
expect 0 "cancelled 后被成功重跑取代 → 放行" \
	'Windows build\tcancelled\t101
Windows build\tsuccess\t102
'

# 归并依据是 id 而不是输入顺序。
expect 1 "按 id 取最新（乱序输入，新失败）→ 阻断" \
	'test (linux)\tfailure\t200
test (linux)\tsuccess\t100
'
expect 0 "按 id 取最新（乱序输入，新成功）→ 放行" \
	'test (linux)\tsuccess\t200
test (linux)\tfailure\t100
'

# 多个不同 name：任一最新失败就阻断（不等其它检查跑完）；全绿才放行。
expect 1 "一项失败 + 一项进行中 → 立即阻断" \
	'test (linux)\tfailure\t101
Windows build\tin_progress\t102
'
expect 0 "多检查项全绿（含 skipped/neutral）→ 放行" \
	'test (linux)\tsuccess\t101
Windows build\tskipped\t102
optional\tneutral\t103
'

# 无检查 / 全在跑 / 只有 skipped：不能静默放行，继续等待。
expect 2 "空输入 → 等待" ''
expect 2 "只有 in_progress → 等待" \
	'test (linux)\tin_progress\t101
'
expect 2 "只有 skipped 没有 success → 等待" \
	'test (linux)\tskipped\t101
'

# 未知/异常结论按失败处理。
expect 1 "timed_out → 阻断" \
	'test (linux)\ttimed_out\t101
'

echo "check-release-checks 自测全部通过"
