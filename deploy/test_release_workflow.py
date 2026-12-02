"""release.yml 部署传输链路的静态契约（HELE-98）。

跨境断连与慢速上传只在真实发布时暴露，CI 里演练不了；把关键属性钉成静态检查，
谁删掉超时、保活、断点续传或有限重试，Deployment contract 都会立刻变红。
"""
import re
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "release.yml"
JOBS = re.compile(r"^  ([a-z][a-z0-9-]*):\n(.*?)(?=^  [a-z][a-z0-9-]*:\n|\Z)", re.MULTILINE | re.DOTALL)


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

    def test_transfer_resumes_with_rsync_and_falls_back_to_scp(self):
        for flag in ("rsync -avz", "--partial", "--timeout=120", "scp -C"):
            with self.subTest(flag=flag):
                self.assertIn(flag, self.deploy)
        # 探测远端能力后才决定传输方式，不能无条件假定远端装了 rsync
        self.assertIn("command -v rsync", self.deploy)

    def test_transfer_retries_are_bounded_with_backoff(self):
        self.assertIn("max_retries=3", self.deploy)
        self.assertIn("backoff=$((15 * 2 ** (attempt - 1)))", self.deploy)
        self.assertIn('sleep "$backoff"', self.deploy)

    def test_activation_keeps_checksum_contract(self):
        # 传输方式可以换，但激活前必须落到约定路径并携带 CI 计算的校验和。
        self.assertIn("/var/lib/papersage-deploy/uploads/", self.deploy)
        self.assertIn("papersage-release activate", self.deploy)
        self.assertIn("ARCHIVE_CHECKSUM", self.deploy)

    def test_workflow_contains_no_server_addresses_or_private_keys(self):
        self.assertNotRegex(self.workflow, r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
        self.assertNotIn("PRIVATE KEY", self.workflow)


if __name__ == "__main__":
    unittest.main()
