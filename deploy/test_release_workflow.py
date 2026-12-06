"""release.yml 部署传输链路的契约测试（HELE-98）。

两类检查：
1. 静态契约：把单次硬超时、rsync 硬前置、有限重试、激活校验和钉在 workflow 文本上；
2. 脚本仿真：抽出 Deploy verified binaries 的 shell，用 stub ssh/rsync 真跑，覆盖
   「传输挂起 → 硬超时 → 重试成功 / 有界失败」与「远端缺 rsync 直接失败」。
"""
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "release.yml"
JOBS = re.compile(r"^  ([a-z][a-z0-9-]*):\n(.*?)(?=^  [a-z][a-z0-9-]*:\n|\Z)", re.MULTILINE | re.DOTALL)
STEP_NAME = "- name: Deploy verified binaries"
TIMEOUT_LINE = "transfer_timeout=225"


def deploy_script():
    """按 YAML 缩进抽出 Deploy verified binaries 的 run 脚本，避免依赖 PyYAML。"""
    lines = WORKFLOW.read_text(encoding="utf-8").splitlines()
    start = next(i for i, line in enumerate(lines) if line.strip() == STEP_NAME)
    while "run: |" not in lines[start]:
        start += 1
    start += 1
    body = []
    while start < len(lines) and (not lines[start].strip() or lines[start].startswith(" " * 10)):
        body.append(lines[start][10:])
        start += 1
    return "\n".join(body) + "\n"


class DeployJobContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.assertTrue(WORKFLOW.is_file(), f"workflow not found: {WORKFLOW}")
        cls.workflow = WORKFLOW.read_text(encoding="utf-8")
        cls.deploy = dict(JOBS.findall(cls.workflow))["deploy"]

    def test_slow_cross_border_upload_gets_twenty_minutes(self):
        self.assertIn("timeout-minutes: 20", self.deploy)

    def test_ssh_keepalive_surfaces_silent_disconnects(self):
        self.assertIn("ServerAliveInterval=30", self.deploy)
        self.assertIn("ServerAliveCountMax=6", self.deploy)

    def test_each_transfer_attempt_has_a_hard_timeout(self):
        # 没有 timeout 包裹时，挂起的传输永远不返回失败，重试根本不会触发（v0.13.1）。
        self.assertIn(TIMEOUT_LINE, self.deploy)
        self.assertIn('timeout --signal=TERM --kill-after=15 "$transfer_timeout"', self.deploy)
        # 4 次 × (225s + 15s 强杀) + 105s 退避 = 1065s，必须留在 20 分钟 job 以内。
        self.assertLess(4 * (225 + 15) + 105, 20 * 60)

    def test_transfer_uses_resumable_rsync_only(self):
        for flag in ("rsync -avz", "--partial", "--timeout=120"):
            with self.subTest(flag=flag):
                self.assertIn(flag, self.deploy)
        # 7 次生产发布都因缺 rsync 静默退回 scp，续传从未生效；回退路径已删除。
        self.assertNotIn("scp -C", self.deploy)
        self.assertNotIn("using scp", self.deploy)

    def test_missing_remote_rsync_fails_fast(self):
        # 远端没有 rsync 是硬前置缺失，必须直接失败，不能再降级成无续传的 scp。
        self.assertIn("1|127)", self.deploy)
        self.assertIn("release host has no rsync", self.deploy)

    def test_transfer_retries_are_bounded_with_backoff(self):
        self.assertIn("max_retries=3", self.deploy)
        self.assertIn("backoff=$((15 * 2 ** (attempt - 1)))", self.deploy)
        self.assertIn('sleep "$backoff"', self.deploy)

    def test_activation_keeps_checksum_contract(self):
        self.assertIn("/var/lib/papersage-deploy/uploads/", self.deploy)
        self.assertIn("papersage-release activate", self.deploy)
        self.assertIn("ARCHIVE_CHECKSUM", self.deploy)

    def test_workflow_contains_no_server_addresses_or_private_keys(self):
        self.assertNotRegex(self.workflow, r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
        self.assertNotIn("PRIVATE KEY", self.workflow)


@unittest.skipIf(sys.platform == "win32", "deploy step is a bash script")
class DeployScriptSimulation(unittest.TestCase):
    """真跑抽出的 shell：stub 掉 ssh/rsync/scp/sleep，只把单次超时压到 1s。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        (self.root / "home").mkdir()
        bundle = self.root / "bundle"
        bundle.mkdir()
        (bundle / "papersage_0.0.0_linux_amd64.tar.gz").write_bytes(b"fixture")
        self.calls = self.root / "calls.log"
        self.calls.write_text("", encoding="utf-8")
        self.rsync_count = self.root / "rsync.count"
        self.rsync_count.write_text("0", encoding="utf-8")
        self._stub("ssh", """#!/usr/bin/env bash
echo "ssh $*" >> "$CALLS"
case "$*" in
  *"command -v rsync"*) exit "${PROBE_STATUS:-0}" ;;
  *) exit 0 ;;
esac
""")
        self._stub("rsync", """#!/usr/bin/env bash
n=$(cat "$RSYNC_COUNT" 2>/dev/null); n=$(( ${n:-0} + 1 ))
echo "$n" > "$RSYNC_COUNT"
echo "rsync start $n" >> "$CALLS"
if [ "$n" -le "${HANG_ATTEMPTS:-0}" ]; then exec /bin/sleep 300; fi
exit 0
""")
        self._stub("scp", """#!/usr/bin/env bash
echo "scp $*" >> "$CALLS"
exit 0
""")
        # 退避等待在测试里直接跳过；挂起用 /bin/sleep 绝对路径，不会被这里遮住。
        self._stub("sleep", """#!/usr/bin/env bash
echo "sleep $1" >> "$CALLS"
""")

    def _stub(self, name, body):
        path = self.bin / name
        path.write_text(body, encoding="utf-8")
        path.chmod(0o755)

    def _run(self, hang_attempts=0, probe_status=0):
        script = deploy_script()
        self.assertIn(TIMEOUT_LINE, script, "simulation must target the real timeout line")
        # 只把单次超时压到 1s，其余逻辑与生产完全一致。
        script = script.replace(TIMEOUT_LINE, "transfer_timeout=1")
        script_path = self.root / "deploy-step.sh"
        script_path.write_text(script, encoding="utf-8")
        env = {
            "PATH": f"{self.bin}:/usr/bin:/bin",
            "HOME": str(self.root / "home"),
            "SERVER_HOST": "example.test",
            "SERVER_USER": "deploy",
            "SERVER_SSH_KEY": "fake-key",
            "SERVER_KNOWN_HOSTS": "fake-host-key",
            "RELEASE_TAG": "v0.0.0",
            "RELEASE_COMMIT": "0123456789abcdef0123456789abcdef01234567",
            "ARCHIVE_CHECKSUM": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "HANG_ATTEMPTS": str(hang_attempts),
            "PROBE_STATUS": str(probe_status),
            "CALLS": str(self.calls),
            "RSYNC_COUNT": str(self.rsync_count),
        }
        completed = subprocess.run(
            ["bash", "-e", str(script_path)],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        return completed, self.calls.read_text(encoding="utf-8")

    def test_hung_transfer_is_killed_and_retried_to_success(self):
        completed, calls = self._run(hang_attempts=2)
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
        self.assertEqual(calls.count("rsync start"), 3)
        self.assertIn("transfer attempt 1 failed", completed.stdout)
        self.assertIn("transfer attempt 2 failed", completed.stdout)
        self.assertIn("transfer succeeded on attempt 3", completed.stdout)
        self.assertIn("sudo -n", calls)  # 只有传输成功后才 activate

    def test_hung_transfer_exhausts_attempts_without_activating(self):
        completed, calls = self._run(hang_attempts=99)
        self.assertNotEqual(completed.returncode, 0)
        self.assertEqual(calls.count("rsync start"), 4)  # 首次 + 3 次重试
        self.assertIn("transfer failed after 4 attempts", completed.stdout)
        self.assertNotIn("sudo -n", calls)

    def test_missing_remote_rsync_fails_before_any_transfer(self):
        completed, calls = self._run(probe_status=127)
        self.assertNotEqual(completed.returncode, 0)
        self.assertIn("release host has no rsync", completed.stdout)
        self.assertEqual(calls.count("rsync start"), 0)
        self.assertNotIn("scp", calls)


if __name__ == "__main__":
    unittest.main()